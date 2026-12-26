import { NextRequest, NextResponse } from "next/server";
import { getPlatformSupabase, getTenantDoc, putTenantDoc } from "@/lib/erp/supabase-server";
import { getPlatformSecretsMap, getTenantBySlug } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = ((await req.json().catch(() => ({}))) || {}) as Record<string, any>;
    const topic = String(
      body.type || body.topic || req.nextUrl.searchParams.get("type") || req.nextUrl.searchParams.get("topic") || ""
    );
    const dataId = String(
      body.data?.id || req.nextUrl.searchParams.get("data.id") || body.id || ""
    );
    const sourceParam = String(req.nextUrl.searchParams.get("source") || "");
    const tenantParam = String(req.nextUrl.searchParams.get("tenant") || "").trim().toLowerCase();
    const orderIdParam = String(req.nextUrl.searchParams.get("orderId") || "").trim();

    // 1) Notificaciones de pagos de Compras Web (Checkout Pro de comercios)
    if (dataId && (topic.includes("payment") || sourceParam === "web_order") && tenantParam) {
      const tenant = await getTenantBySlug(tenantParam);
      if (!tenant) {
        return NextResponse.json({ ok: true, tenantNotFound: true });
      }
      const { payload: mpDb } = await getTenantDoc<Record<string, any>>(tenant, "mp_point_db", {
        access_token: "",
      });
      const tenantMpToken = String(mpDb?.access_token || mpDb?.accessToken || "").trim();
      if (!tenantMpToken) {
        return NextResponse.json({ ok: true, mode: "tenant_no_mp_token" });
      }
      const payRes = await fetch(
        `https://api.mercadopago.com/v1/payments/${encodeURIComponent(dataId)}`,
        {
          headers: { Authorization: `Bearer ${tenantMpToken}` },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (!payRes.ok) {
        return NextResponse.json({ ok: true, paymentLookupFailed: true });
      }
      const payData = (await payRes.json()) as Record<string, any>;
      const extRef = String(payData.external_reference || "");
      let resolvedOrderId = orderIdParam;
      if (!resolvedOrderId && extRef.startsWith("web_order|")) {
        resolvedOrderId = String(extRef.split("|")[2] || "").trim();
      }
      if (!resolvedOrderId) {
        return NextResponse.json({ ok: true, ignored: true });
      }
      const { payload: clientesDb } = await getTenantDoc<Record<string, any>>(
        tenant,
        "clientes_db",
        { clientes: [], pedidosWeb: [] },
        { bypassTrustWindow: true }
      );
      if (Array.isArray(clientesDb.pedidosWeb)) {
        const order = clientesDb.pedidosWeb.find(
          (o: Record<string, any>) =>
            String(o?.id ?? "") === resolvedOrderId || String(o?.nroPedido ?? "") === resolvedOrderId
        );
        if (order) {
          const mpStatus = String(payData.status || "").toLowerCase();
          if (mpStatus === "approved" || mpStatus === "accredited") {
            order.estadoPago = "PAGADO";
            order.mpPaymentStatus = "approved";
            order.mpPaymentId = String(payData.id || dataId);
            order.mpPaidAmount = Number(payData.transaction_amount || order.total || 0);
            order.mpPaidAt = order.mpPaidAt || new Date().toISOString();
          } else if (mpStatus === "rejected" || mpStatus === "cancelled") {
            if (order.estadoPago !== "PAGADO") order.estadoPago = "RECHAZADO";
            order.mpPaymentStatus = mpStatus;
            order.mpPaymentId = String(payData.id || dataId);
          }
          order.updatedAt = new Date().toISOString();
          await putTenantDoc(tenant, "clientes_db", clientesDb, "mp_webhook", "web_order_mp_webhook");
        }
      }
      return NextResponse.json({ ok: true, handled: "web_order", orderId: resolvedOrderId });
    }

    if (!dataId || !topic.includes("preapproval")) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const secrets = await getPlatformSecretsMap();
    if (!secrets.mp_access_token) {
      return NextResponse.json(
        { ok: false, error: "mp_access_token_not_configured" },
        { status: 503 }
      );
    }

    const mpRes = await fetch(
      `https://api.mercadopago.com/preapproval/${encodeURIComponent(dataId)}`,
      {
        headers: {
          Authorization: `Bearer ${secrets.mp_access_token}`,
        },
      }
    );

    if (!mpRes.ok) {
      return NextResponse.json({ ok: false }, { status: 502 });
    }

    const preapproval = (await mpRes.json()) as Record<string, any>;
    const sb = await getPlatformSupabase();
    let slug = String(preapproval.external_reference || "").trim().toLowerCase();
    let tenant = slug ? await getTenantBySlug(slug) : null;

    if (!tenant && preapproval.preapproval_plan_id) {
      const planId = String(preapproval.preapproval_plan_id).trim();
      const { data: matchedRows } = await sb
        .from("erp_tenants")
        .select("*")
        .or(
          `subscription->>mpPreapprovalPlanId.eq.${planId},subscription->>mpPreapprovalId.eq.${planId}`
        )
        .limit(1);
      if (Array.isArray(matchedRows) && matchedRows[0]) {
        tenant = matchedRows[0] as typeof tenant;
        slug = String(matchedRows[0].slug || "").trim().toLowerCase();
      }
    }

    if (!tenant || !slug) {
      return NextResponse.json({ ok: true, tenantNotFound: true });
    }

    const rawStatus = String(preapproval.status || "pending");
    const mappedStatus =
      rawStatus === "authorized"
        ? "authorized"
        : rawStatus === "paused"
          ? "paused"
          : rawStatus === "cancelled"
            ? "cancelled"
            : "pending";

    const realPayerEmail = String(
      preapproval.payer_email || preapproval.payer?.email || ""
    )
      .trim()
      .toLowerCase();

    const nextSub = {
      ...tenant.subscription,
      ...(realPayerEmail ? { payerEmail: realPayerEmail } : {}),
      mpPreapprovalPlanId:
        String(
          preapproval.preapproval_plan_id ||
            tenant.subscription.mpPreapprovalPlanId ||
            ""
        ).trim() || null,
      mpPreapprovalId: String(preapproval.id || dataId),
      mpStatus: mappedStatus,
      lastSyncAt: new Date().toISOString(),
    };

    await sb
      .from("erp_tenants")
      .update({
        subscription: nextSub,
        updated_at: new Date().toISOString(),
      })
      .eq("slug", slug);

    await sb.from("erp_subscription_events").insert({
      tenant_slug: slug,
      event_type: `MP_WEBHOOK_${rawStatus.toUpperCase()}`,
      mp_preapproval_id: String(preapproval.id || dataId),
      amount: Number(preapproval.auto_recurring?.transaction_amount || tenant.subscription.activeMonthlyAmount || 0),
      payload: preapproval,
    });

    return NextResponse.json({ ok: true, status: mappedStatus });
  } catch (err) {
    console.error("[MP Webhook Error]", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
