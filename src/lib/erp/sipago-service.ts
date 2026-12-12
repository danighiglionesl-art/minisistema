import { getTenantDoc } from "@/lib/erp/supabase-server";
import type { ErpTenantRecord } from "@/lib/erp/types";

type AnyObj = Record<string, any>;

export interface TenantSipagoConfig {
  enabled: boolean;
  mode: "live" | "staging";
  authUrl: string;
  checkoutApiUrl: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  defaultCajaId: string;
}

const tokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

function round2(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function parseJwtExpMs(jwt: string): number {
  try {
    const parts = jwt.split(".");
    if (parts.length < 2) return 0;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as AnyObj;
    const expSec = Number(payload?.exp || 0);
    if (Number.isFinite(expSec) && expSec > 1_000_000_000) {
      return expSec * 1000;
    }
  } catch {
    // ignore malformed JWT payload
  }
  return 0;
}

export async function resolveTenantSipagoConfig(
  tenant: ErpTenantRecord
): Promise<TenantSipagoConfig> {
  try {
    const { payload: db } = await getTenantDoc<AnyObj>(tenant, "sipago_config_db", {
      checkout_enabled: false,
      client_id: "",
      client_secret: "",
    });
    const mode: "live" | "staging" =
      String(db?.mode || "live").toLowerCase() === "staging" ? "staging" : "live";
    const clientId = String(db?.client_id || db?.clientId || "").trim();
    const clientSecret = String(db?.client_secret || db?.clientSecret || "").trim();
    const enabled =
      Boolean(db?.checkout_enabled ?? db?.enabled ?? false) &&
      Boolean(clientId) &&
      Boolean(clientSecret);
    const defaultAuthUrl =
      mode === "staging"
        ? "https://auth.stg.geopagos.io/oauth/token"
        : "https://auth.prd.geopagos.io/oauth/token";
    const defaultCheckoutApiUrl =
      mode === "staging"
        ? "https://api-cabal.preprod.geopagos.com"
        : "https://api.sipago.coop";

    const rawCaja = String(db?.default_caja_id || "caja1").trim().toLowerCase();
    const defaultCajaId = /^caja\d+$/.test(rawCaja) ? rawCaja : "caja1";

    return {
      enabled,
      mode,
      authUrl: String(db?.auth_url || defaultAuthUrl).trim().replace(/\/+$/, ""),
      checkoutApiUrl: String(db?.checkout_api_url || defaultCheckoutApiUrl)
        .trim()
        .replace(/\/+$/, ""),
      clientId,
      clientSecret,
      webhookSecret: String(db?.webhook_secret || "").trim(),
      defaultCajaId,
    };
  } catch {
    return {
      enabled: false,
      mode: "live",
      authUrl: "https://auth.prd.geopagos.io/oauth/token",
      checkoutApiUrl: "https://api.sipago.coop",
      clientId: "",
      clientSecret: "",
      webhookSecret: "",
      defaultCajaId: "caja1",
    };
  }
}

export async function getSipagoAccessToken(
  tenant: ErpTenantRecord,
  cfg?: TenantSipagoConfig,
  forceRefresh = false
): Promise<{ ok: boolean; accessToken?: string; error?: string }> {
  const resolved = cfg || (await resolveTenantSipagoConfig(tenant));
  if (!resolved.enabled || !resolved.clientId || !resolved.clientSecret) {
    return {
      ok: false,
      error: "SiPago aún no tiene credenciales configuradas en el comercio.",
    };
  }

  const cacheKey = `${tenant.slug}::${resolved.mode}::${resolved.clientId}`;
  if (!forceRefresh) {
    const hit = tokenCache.get(cacheKey);
    if (hit && hit.expiresAtMs - Date.now() > 60_000) {
      return { ok: true, accessToken: hit.accessToken };
    }
  }

  try {
    const res = await fetch(resolved.authUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: resolved.clientId,
        client_secret: resolved.clientSecret,
        scope: "*",
      }),
      signal: AbortSignal.timeout(9000),
    });
    const data = ((await res.json().catch(() => ({}))) || {}) as AnyObj;
    const token = String(data?.access_token || "").trim();
    if (!res.ok || !token) {
      return {
        ok: false,
        error: String(
          data?.error_description ||
            data?.message ||
            data?.error ||
            `Error autenticando en SiPago (HTTP ${res.status})`
        ),
      };
    }

    const jwtExpMs = parseJwtExpMs(token);
    const rawExpiresIn = Number(data?.expires_in || 0);
    const fallbackExpMs =
      rawExpiresIn > 1_000_000_000
        ? rawExpiresIn * 1000
        : rawExpiresIn > 0
          ? Date.now() + rawExpiresIn * 1000
          : Date.now() + 14 * 60 * 1000;
    tokenCache.set(cacheKey, {
      accessToken: token,
      expiresAtMs: jwtExpMs > Date.now() ? jwtExpMs : fallbackExpMs,
    });

    return { ok: true, accessToken: token };
  } catch (err: any) {
    return {
      ok: false,
      error: `No se pudo conectar con el servidor de autenticación de SiPago (${err?.message || "timeout"}).`,
    };
  }
}

export async function createSipagoCheckoutOrderForWebOrder(
  tenant: ErpTenantRecord,
  order: AnyObj,
  returnUrlRaw: string,
  originRaw: string
): Promise<{
  ok: boolean;
  sipagoConfigured: boolean;
  orderUuid?: string;
  sipagoOrderNumber?: string;
  checkoutUrl?: string;
  defaultCajaId?: string;
  error?: string;
}> {
  const cfg = await resolveTenantSipagoConfig(tenant);
  if (!cfg.enabled) {
    return {
      ok: false,
      sipagoConfigured: false,
      error: "SiPago Checkout aún no está habilitado en este comercio.",
    };
  }

  const totalNum = round2(order?.total || 0);
  const totalCents = Math.round(totalNum * 100);
  if (totalCents <= 0) {
    return {
      ok: false,
      sipagoConfigured: true,
      error: "El importe del pedido debe ser mayor a $0.",
    };
  }

  let tokRes = await getSipagoAccessToken(tenant, cfg, false);
  if (!tokRes.ok || !tokRes.accessToken) {
    return {
      ok: false,
      sipagoConfigured: true,
      error: tokRes.error || "No se pudo obtener token de SiPago.",
    };
  }

  const orderNum = String(
    order?.numero || `WEB-${String(order?.id || 1).padStart(5, "0")}`
  );
  const brandName = tenant.fantasy_name || tenant.business_name || "Tienda Online";
  const isEnvio =
    String(order?.modalidadEntrega || "").trim().toUpperCase() === "ENVIO_DOMICILIO";
  const shipCents = isEnvio ? Math.max(0, Math.round(round2(order?.costoEnvio || 0) * 100)) : 0;

  const rawItems = Array.isArray(order?.items) ? order.items : [];
  const builtItems: AnyObj[] = [];
  let itemsSumCents = 0;

  for (const it of rawItems) {
    const qtyRaw = Number(it?.qty ?? it?.q ?? it?.cantidad ?? 1);
    const puRaw = Number(it?.pu ?? it?.p ?? it?.precioFinal ?? 0);
    const subRaw = round2(it?.sub ?? it?.subtotal ?? qtyRaw * puRaw);
    const subCents = Math.round(subRaw * 100);
    if (subCents <= 0) continue;

    const titleBase = String(it?.no || it?.n || it?.nombre || "Producto")
      .trim()
      .slice(0, 120);
    const numId = Number(it?.artId ?? it?.id ?? 0);
    const safeIntId =
      Number.isInteger(numId) && numId > 0 && numId <= 2_147_483_647 ? numId : undefined;
    const isIntQty = Number.isInteger(qtyRaw) && qtyRaw >= 1;
    const unitCents = isIntQty ? Math.round(subCents / qtyRaw) : subCents;

    if (isIntQty && unitCents > 0 && unitCents * qtyRaw === subCents) {
      const entry: AnyObj = {
        name: titleBase || "Producto",
        unitPrice: { currency: "032", amount: unitCents },
        quantity: qtyRaw,
      };
      if (safeIntId !== undefined) entry.id = safeIntId;
      builtItems.push(entry);
      itemsSumCents += unitCents * qtyRaw;
    } else {
      const entry: AnyObj = {
        name: `${titleBase || "Producto"} (${qtyRaw})`.slice(0, 120),
        unitPrice: { currency: "032", amount: subCents },
        quantity: 1,
      };
      if (safeIntId !== undefined) entry.id = safeIntId;
      builtItems.push(entry);
      itemsSumCents += subCents;
    }
  }

  let finalItems = builtItems;
  let finalShipping: AnyObj | undefined =
    shipCents > 0
      ? {
          name: "Envío a Domicilio",
          price: { currency: "032", amount: shipCents },
        }
      : undefined;

  if (finalItems.length === 0 || itemsSumCents + shipCents !== totalCents) {
    const prodNetCents = totalCents - shipCents;
    if (prodNetCents > 0 && shipCents > 0) {
      finalItems = [
        {
          name: `Pedido Web ${orderNum} - ${brandName}`.slice(0, 120),
          unitPrice: { currency: "032", amount: prodNetCents },
          quantity: 1,
        },
      ];
    } else {
      finalItems = [
        {
          name: `Pedido Web ${orderNum} - ${brandName}`.slice(0, 120),
          unitPrice: { currency: "032", amount: totalCents },
          quantity: 1,
        },
      ];
      finalShipping = undefined;
    }
  }

  const cleanOrigin = String(originRaw || "").replace(/\/+$/, "");
  let cleanBackBase = String(returnUrlRaw || "").trim();
  if (!cleanBackBase && cleanOrigin) {
    cleanBackBase =
      tenant.option_type === 2 && !tenant.is_base
        ? `${cleanOrigin}/c/${tenant.slug}/carrito`
        : `${cleanOrigin}/carrito`;
  }

  const attributes: AnyObj = {
    currency: "032",
    items: finalItems,
  };
  if (finalShipping) {
    attributes.shipping = finalShipping;
  }

  if (cleanBackBase) {
    try {
      const u = new URL(cleanBackBase);
      if (u.protocol === "https:") {
        [
          "sp_web_order",
          "sp_status",
          "mp_web_order",
          "mp_status",
          "payment_id",
          "status",
          "collection_id",
          "collection_status",
          "preference_id",
          "external_reference",
        ].forEach((k) => u.searchParams.delete(k));
        const baseClean = u.toString();
        const sep = baseClean.includes("?") ? "&" : "?";
        attributes.redirect_urls = {
          success: `${baseClean}${sep}sp_web_order=${encodeURIComponent(String(order.id))}&sp_status=success`,
          failed: `${baseClean}${sep}sp_web_order=${encodeURIComponent(String(order.id))}&sp_status=failed`,
        };
      }
    } catch {
      // omit invalid returnUrl
    }
  }

  if (cleanOrigin.startsWith("https://")) {
    const whParams = new URLSearchParams({
      tenant: tenant.slug,
      orderId: String(order.id),
    });
    if (cfg.webhookSecret) {
      whParams.set("token", cfg.webhookSecret);
    }
    const candidateWh = `${cleanOrigin}/api/sipago/webhook?${whParams.toString()}`;
    if (candidateWh.length <= 255) {
      attributes.webhookUrl = candidateWh;
    }
  }

  const doPostOrder = async (bearerToken: string) =>
    fetch(`${cfg.checkoutApiUrl}/api/v2/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/vnd.api+json",
      },
      body: JSON.stringify({ data: { attributes } }),
      signal: AbortSignal.timeout(11000),
    });

  try {
    let spRes = await doPostOrder(tokRes.accessToken);
    if (spRes.status === 401) {
      tokRes = await getSipagoAccessToken(tenant, cfg, true);
      if (tokRes.ok && tokRes.accessToken) {
        spRes = await doPostOrder(tokRes.accessToken);
      }
    }
    const spData = ((await spRes.json().catch(() => ({}))) || {}) as AnyObj;
    const attrs = (spData?.data?.attributes || {}) as AnyObj;
    const uuid = String(attrs?.uuid || "").trim();
    const checkoutUrl = String(
      attrs?.links?.checkout ||
        (uuid ? `https://checkout.sipago.coop/orders/${uuid}` : "")
    ).trim();

    if (!spRes.ok || !uuid || !checkoutUrl) {
      const errDetail = String(
        spData?.detail ||
          spData?.violations?.[0]?.message ||
          spData?.title ||
          spData?.message ||
          `SiPago rechazó la creación de la orden (HTTP ${spRes.status})`
      );
      return {
        ok: false,
        sipagoConfigured: true,
        error: errDetail,
      };
    }

    return {
      ok: true,
      sipagoConfigured: true,
      orderUuid: uuid,
      sipagoOrderNumber: String(attrs?.orderNumber || ""),
      checkoutUrl,
      defaultCajaId: cfg.defaultCajaId,
    };
  } catch (err: any) {
    return {
      ok: false,
      sipagoConfigured: true,
      error: `No se pudo conectar con SiPago Checkout (${err?.message || "timeout"}).`,
    };
  }
}

export async function fetchSipagoCheckoutOrderStatus(
  tenant: ErpTenantRecord,
  orderUuidRaw: string
): Promise<{
  ok: boolean;
  sipagoConfigured: boolean;
  orderStatus: string;
  isPaid: boolean;
  isFailed: boolean;
  hasPendingPayment: boolean;
  paidAmountArs: number;
  paymentId: string;
  authorizationCode: string;
  referenceNumber: string;
  paymentStatus: string;
  checkoutUrl: string;
  error?: string;
}> {
  const cfg = await resolveTenantSipagoConfig(tenant);
  if (!cfg.enabled) {
    return {
      ok: false,
      sipagoConfigured: false,
      orderStatus: "NOT_CONFIGURED",
      isPaid: false,
      isFailed: false,
      hasPendingPayment: false,
      paidAmountArs: 0,
      paymentId: "",
      authorizationCode: "",
      referenceNumber: "",
      paymentStatus: "",
      checkoutUrl: "",
      error: "SiPago no está configurado en este comercio.",
    };
  }

  const cleanUuid = String(orderUuidRaw || "").trim();
  if (!cleanUuid) {
    return {
      ok: false,
      sipagoConfigured: true,
      orderStatus: "MISSING_UUID",
      isPaid: false,
      isFailed: false,
      hasPendingPayment: false,
      paidAmountArs: 0,
      paymentId: "",
      authorizationCode: "",
      referenceNumber: "",
      paymentStatus: "",
      checkoutUrl: "",
      error: "El pedido aún no tiene una orden generada en SiPago.",
    };
  }

  let tokRes = await getSipagoAccessToken(tenant, cfg, false);
  if (!tokRes.ok || !tokRes.accessToken) {
    return {
      ok: false,
      sipagoConfigured: true,
      orderStatus: "AUTH_ERROR",
      isPaid: false,
      isFailed: false,
      hasPendingPayment: false,
      paidAmountArs: 0,
      paymentId: "",
      authorizationCode: "",
      referenceNumber: "",
      paymentStatus: "",
      checkoutUrl: "",
      error: tokRes.error || "No se pudo autenticar en SiPago.",
    };
  }

  const doGetOrder = async (bearerToken: string) =>
    fetch(`${cfg.checkoutApiUrl}/api/v2/orders/${encodeURIComponent(cleanUuid)}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/vnd.api+json",
      },
      signal: AbortSignal.timeout(9000),
    });

  try {
    let spRes = await doGetOrder(tokRes.accessToken);
    if (spRes.status === 401) {
      tokRes = await getSipagoAccessToken(tenant, cfg, true);
      if (tokRes.ok && tokRes.accessToken) {
        spRes = await doGetOrder(tokRes.accessToken);
      }
    }
    const spData = ((await spRes.json().catch(() => ({}))) || {}) as AnyObj;
    const attrs = (spData?.data?.attributes || {}) as AnyObj;
    if (!spRes.ok || !attrs?.uuid) {
      return {
        ok: false,
        sipagoConfigured: true,
        orderStatus: "LOOKUP_FAILED",
        isPaid: false,
        isFailed: false,
        hasPendingPayment: false,
        paidAmountArs: 0,
        paymentId: "",
        authorizationCode: "",
        referenceNumber: "",
        paymentStatus: "",
        checkoutUrl: "",
        error: String(
          spData?.detail ||
            spData?.message ||
            `No se pudo consultar la orden en SiPago (HTTP ${spRes.status}).`
        ),
      };
    }

    const orderStatus = String(attrs.status || "PENDING").trim().toUpperCase();
    const payObj = (attrs.payment ||
      (Array.isArray(attrs.payments) && attrs.payments.length > 0
        ? attrs.payments[attrs.payments.length - 1]
        : null) ||
      {}) as AnyObj;
    const paymentStatus = String(payObj.status || "").trim().toUpperCase();
    const isPaid = orderStatus === "SUCCESS" || paymentStatus === "APPROVED";
    const isFailed =
      !isPaid &&
      (orderStatus === "EXPIRED" ||
        orderStatus === "FAILED" ||
        orderStatus === "FAILED_CHECKOUT" ||
        paymentStatus === "DENIED" ||
        paymentStatus === "REJECTED");

    const rawPriceCents = Number(attrs?.price?.amount || 0);
    return {
      ok: true,
      sipagoConfigured: true,
      orderStatus,
      isPaid,
      isFailed,
      hasPendingPayment: Boolean(attrs.hasPendingPayment),
      paidAmountArs: rawPriceCents > 0 ? round2(rawPriceCents / 100) : 0,
      paymentId: payObj.id !== undefined && payObj.id !== null ? String(payObj.id) : "",
      authorizationCode: String(payObj.authorization_code || payObj.authorizationCode || ""),
      referenceNumber: String(payObj.reference_number || payObj.refNumber || ""),
      paymentStatus,
      checkoutUrl: String(attrs?.links?.checkout || ""),
    };
  } catch (err: any) {
    return {
      ok: false,
      sipagoConfigured: true,
      orderStatus: "NETWORK_ERROR",
      isPaid: false,
      isFailed: false,
      hasPendingPayment: false,
      paidAmountArs: 0,
      paymentId: "",
      authorizationCode: "",
      referenceNumber: "",
      paymentStatus: "",
      checkoutUrl: "",
      error: `Error de red consultando SiPago (${err?.message || "timeout"}).`,
    };
  }
}
