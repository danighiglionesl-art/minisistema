import { NextRequest, NextResponse } from "next/server";
import {
  getTenantDoc,
  patchTenantDocKeys,
} from "@/lib/erp/supabase-server";
import { getTenantBySlug } from "@/lib/erp/tenant-service";
import {
  fetchSipagoCheckoutOrderStatus,
  resolveTenantSipagoConfig,
} from "@/lib/erp/sipago-service";

export const dynamic = "force-dynamic";
export const preferredRegion = "gru1";

function getArNowFmt(): { fmt: string; hora: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Cordoba",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hh = map.hour === "24" ? "00" : map.hour || "00";
  return {
    fmt: `${map.day || "01"}/${map.month || "01"}/${map.year || "2026"}`,
    hora: `${hh}:${map.minute || "00"}`,
  };
}

export async function POST(req: NextRequest) {
  try {
    const tenantSlug = String(req.nextUrl.searchParams.get("tenant") || "")
      .trim()
      .toLowerCase();
    const orderIdParam = String(req.nextUrl.searchParams.get("orderId") || "").trim();
    const tokenParam = String(req.nextUrl.searchParams.get("token") || "").trim();

    if (!tenantSlug) {
      return NextResponse.json({ ok: true, ignored: "missing_tenant" });
    }

    const tenant = await getTenantBySlug(tenantSlug);
    if (!tenant) {
      return NextResponse.json({ ok: true, tenantNotFound: true });
    }

    const cfg = await resolveTenantSipagoConfig(tenant);
    if (!cfg.enabled) {
      return NextResponse.json({ ok: true, mode: "sipago_disabled" });
    }

    if (cfg.webhookSecret && tokenParam !== cfg.webhookSecret) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = ((await req.json().catch(() => ({}))) || {}) as Record<string, any>;
    const webhookUuid = String(
      body?.data?.order?.uuid || body?.order?.uuid || body?.uuid || ""
    ).trim();

    const { payload: clientesDb } = await getTenantDoc<Record<string, any>>(
      tenant,
      "clientes_db",
      { clientes: [], pedidosWeb: [] },
      { bypassTrustWindow: true }
    );

    if (!Array.isArray(clientesDb.pedidosWeb)) {
      return NextResponse.json({ ok: true, ignored: "no_web_orders" });
    }

    const order = clientesDb.pedidosWeb.find((o: Record<string, any>) => {
      if (webhookUuid && String(o?.sipagoOrderUuid || "").trim() === webhookUuid) {
        return true;
      }
      if (orderIdParam) {
        return (
          String(o?.id ?? "") === orderIdParam ||
          String(o?.nroPedido ?? "") === orderIdParam
        );
      }
      return false;
    });

    if (!order) {
      return NextResponse.json({ ok: true, orderNotFound: true });
    }

    const targetUuid = String(webhookUuid || order.sipagoOrderUuid || "").trim();
    if (!targetUuid) {
      return NextResponse.json({ ok: true, missingOrderUuid: true });
    }

    // Confirmar siempre el estado real contra GET /api/v2/orders/{uuid} (recomendación de seguridad de SiPago)
    const verified = await fetchSipagoCheckoutOrderStatus(tenant, targetUuid);
    if (!verified.ok) {
      return NextResponse.json(
        { ok: false, lookupFailed: true },
        { status: 502 }
      );
    }

    const prevEstadoPago = String(order.estadoPago || "PENDIENTE").toUpperCase();
    const { fmt: todayFmt, hora } = getArNowFmt();
    let changed = false;

    order.sipagoOrderUuid = targetUuid;
    order.sipagoOrderStatus = verified.orderStatus;

    if (verified.isPaid) {
      if (prevEstadoPago !== "PAGADO") {
        changed = true;
      }
      order.estadoPago = "PAGADO";
      order.plataformaPago = "SiPago";
      order.cajaAsignada = String(order.cajaAsignada || cfg.defaultCajaId || "caja1");
      if (verified.paymentId) order.sipagoPaymentId = verified.paymentId;
      if (verified.referenceNumber) order.sipagoPaymentRef = verified.referenceNumber;
      if (verified.authorizationCode) order.sipagoAuthCode = verified.authorizationCode;
      if (verified.paidAmountArs > 0) order.sipagoPaidAmount = verified.paidAmountArs;
      order.sipagoPaidAt = order.sipagoPaidAt || new Date().toISOString();

      if (!Array.isArray(order.historialEstados)) order.historialEstados = [];
      const refTag = verified.referenceNumber || verified.paymentId || targetUuid.slice(0, 8);
      const alreadyLogged = order.historialEstados.some(
        (h: Record<string, any>) =>
          String(h?.por || "") === "SiPago" && String(h?.nota || "").includes("aprobado")
      );
      if (!alreadyLogged) {
        order.historialEstados.push({
          estado: order.estado || "PENDIENTE",
          fechaHora: `${todayFmt} ${hora}`,
          at: new Date().toISOString(),
          por: "SiPago",
          nota: `Pago aprobado en SiPago Checkout (Ref. ${refTag}${verified.authorizationCode ? ` · Aut. ${verified.authorizationCode}` : ""})`,
        });
        changed = true;
      }
    } else if (verified.isFailed && prevEstadoPago !== "PAGADO") {
      const whPayStatus = String(body?.data?.payment?.status || verified.paymentStatus || "");
      if (prevEstadoPago !== "RECHAZADO") {
        order.estadoPago = "RECHAZADO";
        changed = true;
      }
      if (verified.paymentId) order.sipagoPaymentId = verified.paymentId;
      if (verified.referenceNumber) order.sipagoPaymentRef = verified.referenceNumber;
      if (!Array.isArray(order.historialEstados)) order.historialEstados = [];
      order.historialEstados.push({
        estado: order.estado || "PENDIENTE",
        fechaHora: `${todayFmt} ${hora}`,
        at: new Date().toISOString(),
        por: "SiPago",
        nota: `Intento de pago en SiPago no aprobado (${whPayStatus || verified.orderStatus})`,
      });
      changed = true;
    }

    if (changed) {
      const nowIso = new Date().toISOString();
      order.updatedAt = nowIso;
      clientesDb.updatedAt = nowIso;
      clientesDb.lastModifiedBy = "sipago_webhook";
      clientesDb.lastAction = "web_order_sipago_webhook";
      await patchTenantDocKeys(
        tenant,
        "clientes_db",
        {
          updatedAt: nowIso,
          lastModifiedBy: "sipago_webhook",
          lastAction: "web_order_sipago_webhook",
          pedidosWeb: clientesDb.pedidosWeb,
        },
        clientesDb,
        "sipago_webhook",
        "web_order_sipago_webhook"
      );
    }

    return NextResponse.json({
      ok: true,
      handled: "web_order",
      orderId: order.id,
      status: verified.orderStatus,
      estadoPago: order.estadoPago,
    });
  } catch (err) {
    console.error("[SiPago Webhook Error]", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
