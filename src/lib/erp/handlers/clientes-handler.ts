import crypto from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import { jsonResponseMaybeGzip } from "../json-response";
import { buildCleanTenantSeed } from "../seed-clean-tenant";
import {
  canSessionAccessTenantModuleAsync,
  getTenantDoc,
  getTenantDocGzippedSnapshot,
  getTenantDocMeta,
  listCatalogDeltas,
  listPendingPosEvents,
  patchTenantDocKeys,
  putTenantDoc,
  upsertCatalogDeltas,
} from "../supabase-server";
import type { ErpTenantRecord } from "../types";
import {
  applyCatalogDeltas,
  applyPendingStockDeltas,
  CATALOG_META_DELTA_ID,
} from "./catalog-handler";
import {
  buildAlcoholicArticleIdsSet,
  extractClientBirthDateRaw,
  isAlcoholicArticleOrPremio,
  isAlcoholRestrictedByBirthDate,
  isMinorFromBirthDate,
  parseBirthDateYmd,
  todayArgentinaIsoDate,
} from "../alcohol-age-guard";
import {
  buildClientCumpleanosEstado,
  findCumpleanosUsoForYear,
  isCigarrillosArticleBackend,
  normalizeCumpleanosConfig,
  type CumpleanosUsoRecord,
} from "../cumpleanos-utils";
import {
  createSipagoCheckoutOrderForWebOrder,
  fetchSipagoCheckoutOrderStatus,
  resolveTenantSipagoConfig,
} from "../sipago-service";

type AnyObj = Record<string, any>;

function round2(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function toUpperUtf8(val: unknown): string {
  return String(val ?? "").trim().toUpperCase();
}

function normalizeGeoAsciiUpper(val: unknown): string {
  return String(val ?? "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

/**
 * Guard estricto de instancia: devuelve true ÚNICAMENTE para Casa Nueva ERP (`casanueva`).
 * Excluye MiniSistema base, Paseo Alberdi y cualquier otro comercio habilitado.
 */
function isCasaNuevaOnlyTenant(tenant: ErpTenantRecord): boolean {
  const slug = String(tenant?.slug || "").trim().toLowerCase();
  return !tenant?.is_base && (slug === "casanueva" || slug === "casa-nueva");
}

/**
 * Regla exclusiva Casa Nueva ERP:
 * Código Postal 5800 (5800 / X5800 / X5800AAA) O domicilio en la ciudad de Río Cuarto, Córdoba.
 */
function isCasaNuevaRioCuartoOrCp5800(
  tenant: ErpTenantRecord,
  cli: AnyObj
): boolean {
  if (!isCasaNuevaOnlyTenant(tenant)) return false;

  for (const cpField of ["cp", "cpFiscal"]) {
    const cpNorm = normalizeGeoAsciiUpper(cli?.[cpField]);
    if (cpNorm && /^(?:[A-Z]\s*)?5800(?:\s*[A-Z]{3})?$/.test(cpNorm)) {
      return true;
    }
  }

  for (const [locField, provField] of [
    ["localidad", "provincia"],
    ["localidadFiscal", "provinciaFiscal"],
  ] as const) {
    const locNorm = normalizeGeoAsciiUpper(cli?.[locField]);
    const provNorm = normalizeGeoAsciiUpper(cli?.[provField]);
    if (!locNorm) continue;
    if (/\bCP\s*:?\s*5800\b/.test(locNorm)) return true;
    if (/\bRIO\s+(?:CUARTO|IV|4TO|4)\b/.test(locNorm)) {
      if (!provNorm || /\b(?:CORDOBA|CBA)\b/.test(provNorm)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Asigna automáticamente Lista Mayorista (ID 2) cuando el cliente se registra o completa su perfil
 * en la App de Clientes de Casa Nueva ERP con CP 5800 o domicilio en Río Cuarto, Córdoba.
 * Nunca degrada a Minorista a quien ya tenga Mayorista ni modifica cuentas genéricas #1/#2/#3.
 */
function applyCasaNuevaAutoMayoristaIfEligible(
  tenant: ErpTenantRecord,
  cli: AnyObj
): boolean {
  if (!cli || typeof cli !== "object") return false;
  const code = Number(cli.codigo || 0);
  const nomUpper = toUpperUtf8(cli.nombre);
  if (
    code === 1 ||
    code === 2 ||
    code === 3 ||
    nomUpper === "CONSUMIDOR FINAL" ||
    nomUpper === "CLIENTE OCASIONAL" ||
    nomUpper === "CLIENTE MAYORISTA"
  ) {
    return false;
  }
  if (!isCasaNuevaRioCuartoOrCp5800(tenant, cli)) {
    return false;
  }
  cli.listaPrecios = 2;
  cli.listaPrecioId = 2;
  cli.listaPrecio = "MAYORISTA";
  cli.listaPreciosSecundaria = 2;
  cli.listaPrecioSecId = 2;
  cli.listaPrecioSec = "MAYORISTA";
  return true;
}

function cleanDocDigits(raw: unknown): string {
  return String(raw || "").replace(/\D/g, "");
}

function extractDocKeys(raw: unknown): string[] {
  const digits = cleanDocDigits(raw).replace(/^0+/, "");
  if (digits.length < 6) return [];
  const keys = new Set<string>([digits]);
  if (digits.length === 11 && /^(20|23|24|27|30|33|34)/.test(digits)) {
    const innerDni = digits.slice(2, 10).replace(/^0+/, "");
    if (innerDni.length >= 6) keys.add(innerDni);
  }
  return Array.from(keys);
}

function hasDocIntersection(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  return a.some((k) => b.includes(k));
}

function getArDateParts(dateInput?: Date | string | number): {
  iso: string;
  fmt: string;
  hora: string;
} {
  const dt = dateInput ? new Date(dateInput) : new Date();
  const safeDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Cordoba",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(safeDt);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const y = map.year || "2026";
  const m = map.month || "01";
  const d = map.day || "01";
  const hh = map.hour === "24" ? "00" : map.hour || "00";
  const mm = map.minute || "00";
  return {
    iso: `${y}-${m}-${d}`,
    fmt: `${d}/${m}/${y}`,
    hora: `${hh}:${mm}`,
  };
}

async function resolveTenantMpAccessToken(tenant: ErpTenantRecord): Promise<string> {
  try {
    const { payload: mpDb } = await getTenantDoc<AnyObj>(tenant, "mp_point_db", {
      access_token: "",
    });
    return String(mpDb?.access_token || mpDb?.accessToken || "").trim();
  } catch {
    return "";
  }
}

async function createMpCheckoutPreferenceForWebOrder(
  tenant: ErpTenantRecord,
  order: AnyObj,
  returnUrlRaw: string,
  originRaw: string
): Promise<{
  ok: boolean;
  mpConfigured: boolean;
  preferenceId?: string;
  checkoutUrl?: string;
  error?: string;
}> {
  const accessToken = await resolveTenantMpAccessToken(tenant);
  if (!accessToken) {
    return {
      ok: false,
      mpConfigured: false,
      error: "Mercado Pago aún no tiene Access Token configurado en el comercio.",
    };
  }

  const totalNum = round2(order?.total || 0);
  if (totalNum <= 0) {
    return {
      ok: false,
      mpConfigured: true,
      error: "El importe del pedido debe ser mayor a $0.",
    };
  }

  const orderNum = String(order?.numero || `WEB-${String(order?.id || 1).padStart(5, "0")}`);
  const brandName = tenant.fantasy_name || tenant.business_name || "Tienda Online";
  const rawItems = Array.isArray(order?.items) ? order.items : [];
  const mpItems: AnyObj[] = [];

  for (const it of rawItems) {
    const qtyRaw = Number(it?.qty ?? it?.q ?? it?.cantidad ?? 1);
    const puRaw = Number(it?.pu ?? it?.p ?? it?.precioFinal ?? 0);
    const subRaw = round2(it?.sub ?? it?.subtotal ?? qtyRaw * puRaw);
    if (subRaw <= 0) continue;
    const isIntQty = Number.isInteger(qtyRaw) && qtyRaw >= 1;
    const titleBase = String(it?.no || it?.n || it?.nombre || "Producto").trim().slice(0, 120);
    if (isIntQty && puRaw > 0) {
      mpItems.push({
        id: String(it?.co || it?.c || it?.id || "ART"),
        title: titleBase,
        quantity: qtyRaw,
        currency_id: "ARS",
        unit_price: round2(subRaw / qtyRaw),
      });
    } else {
      mpItems.push({
        id: String(it?.co || it?.c || it?.id || "ART"),
        title: `${titleBase} (${qtyRaw})`.slice(0, 120),
        quantity: 1,
        currency_id: "ARS",
        unit_price: subRaw,
      });
    }
  }

  const shipCost = round2(order?.costoEnvio || 0);
  if (toUpperUtf8(order?.modalidadEntrega) === "ENVIO_DOMICILIO" && shipCost > 0) {
    mpItems.push({
      id: "ENVIO_DOMICILIO",
      title: "Envío a Domicilio",
      quantity: 1,
      currency_id: "ARS",
      unit_price: shipCost,
    });
  }

  // Verificar que la suma de ítems coincida exactamente con totalNum (si difiere por redondeo, usar ítem consolidado)
  const itemsSum = round2(
    mpItems.reduce((acc, it) => acc + Number(it.quantity || 1) * Number(it.unit_price || 0), 0)
  );
  const finalMpItems =
    mpItems.length > 0 && Math.abs(itemsSum - totalNum) <= 0.05
      ? mpItems
      : [
          {
            id: orderNum,
            title: `Pedido Web ${orderNum} - ${brandName}`.slice(0, 120),
            quantity: 1,
            currency_id: "ARS",
            unit_price: totalNum,
          },
        ];

  const cleanOrigin = String(originRaw || "").replace(/\/+$/, "");
  let baseReturnUrl = String(returnUrlRaw || "").trim();
  if (baseReturnUrl) {
    try {
      const u = new URL(baseReturnUrl);
      ["mp_web_order", "mp_status", "payment_id", "collection_id", "collection_status", "status", "preference_id", "external_reference", "merchant_order_id", "payment_type", "site_id", "processing_mode", "merchant_account_id"].forEach((k) =>
        u.searchParams.delete(k)
      );
      baseReturnUrl = u.toString();
    } catch {
      baseReturnUrl = "";
    }
  }
  if (!baseReturnUrl) {
    baseReturnUrl =
      String(
        (tenant.branding as AnyObj)?.publicCarritoUrl ||
          (tenant.deployment as AnyObj)?.publicCarritoUrl ||
          ""
      ).trim() ||
      (cleanOrigin ? `${cleanOrigin}/carrito` : "https://www.cn.com.ar/carrito");
  }

  const sep = baseReturnUrl.includes("?") ? "&" : "?";
  const successUrl = `${baseReturnUrl}${sep}mp_web_order=${encodeURIComponent(String(order.id))}&mp_status=approved`;
  const pendingUrl = `${baseReturnUrl}${sep}mp_web_order=${encodeURIComponent(String(order.id))}&mp_status=pending`;
  const failureUrl = `${baseReturnUrl}${sep}mp_web_order=${encodeURIComponent(String(order.id))}&mp_status=failure`;

  const isHttpsOrigin = cleanOrigin.startsWith("https://");
  const isHttpsReturn = successUrl.startsWith("https://");

  const prefBody: AnyObj = {
    items: finalMpItems,
    external_reference: `web_order|${tenant.slug}|${order.id}|${orderNum}`,
    statement_descriptor: brandName.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 22) || "COMPRA WEB",
    back_urls: {
      success: successUrl,
      pending: pendingUrl,
      failure: failureUrl,
    },
    metadata: {
      tenant_slug: tenant.slug,
      web_order_id: String(order.id),
      web_order_numero: orderNum,
    },
  };
  if (isHttpsReturn) {
    prefBody.auto_return = "approved";
  }
  if (isHttpsOrigin) {
    prefBody.notification_url = `${cleanOrigin}/api/mercadopago/webhook?tenant=${encodeURIComponent(tenant.slug)}&source=web_order&orderId=${encodeURIComponent(String(order.id))}`;
  }
  // No pre-fijar payer.email en Checkout Pro: si coincide con el titular/colaborador del comercio
  // o difiere del mail logueado en la app de Mercado Pago del comprador, MP oculta/bloquea
  // la opción de pagar con cuenta Mercado Pago. La conciliación usa external_reference y metadata.

  try {
    const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": `web_order_${tenant.slug}_${order.id}_${Date.now()}`,
      },
      body: JSON.stringify(prefBody),
      signal: AbortSignal.timeout(8000),
    });
    const mpData = (await mpRes.json().catch(() => ({}))) as AnyObj;
    if (!mpRes.ok || (!mpData.init_point && !mpData.sandbox_init_point)) {
      return {
        ok: false,
        mpConfigured: true,
        error: String(mpData?.message || mpData?.error || `Mercado Pago HTTP ${mpRes.status}`),
      };
    }
    return {
      ok: true,
      mpConfigured: true,
      preferenceId: String(mpData.id || ""),
      checkoutUrl: String(mpData.init_point || mpData.sandbox_init_point || ""),
    };
  } catch (err) {
    return {
      ok: false,
      mpConfigured: true,
      error: err instanceof Error ? err.message : "No se pudo conectar con Mercado Pago.",
    };
  }
}

function getDefaultShippingConfig(): AnyObj {
  return {
    habilitado: true,
    costoBase: 0,
    bonifMontoActiva: false,
    montoMinimoBonif: 0,
    bonifMontoPct: 100,
    bonifMontoReglas: [],
    bonifDiasActiva: false,
    diasBonificados: [],
    bonifDiasPct: 100,
    bonifDiasMontoMinimo: 0,
    bonifVigenciaActiva: false,
    vigenciaDesde: "",
    vigenciaHasta: "",
    vigenciaDuracionDias: 0,
    bonifVigenciaPct: 100,
    vigenciaEtiqueta: "",
    notaEnvio: "",
    updatedAt: "",
  };
}

function normalizeShippingConfig(raw: AnyObj | null | undefined): AnyObj {
  const def = getDefaultShippingConfig();
  const src = raw && typeof raw === "object" ? raw : {};
  const clampPct = (v: unknown, fallbackVal: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallbackVal;
    return Math.min(100, Math.max(0, Math.round(n)));
  };
  const legacyMin = Math.max(0, round2(src.montoMinimoBonif ?? 0));
  const legacyPct = clampPct(src.bonifMontoPct ?? 100, 100);
  const rawReglas = Array.isArray(src.bonifMontoReglas)
    ? src.bonifMontoReglas
    : legacyMin > 0
      ? [{ montoMinimo: legacyMin, bonifPct: legacyPct }]
      : [];
  const tierMap = new Map<number, number>();
  for (const item of rawReglas) {
    if (!item || typeof item !== "object") continue;
    const m = Math.max(0, round2((item as AnyObj).montoMinimo ?? (item as AnyObj).monto ?? 0));
    const p = clampPct((item as AnyObj).bonifPct ?? (item as AnyObj).pct ?? 100, 100);
    if (m <= 0 || p <= 0) continue;
    const prev = tierMap.get(m) ?? 0;
    if (p > prev) tierMap.set(m, p);
  }
  const bonifMontoReglas = Array.from(tierMap.entries())
    .sort((a, b) => a[0] - b[0])
    .slice(0, 12)
    .map(([montoMinimo, bonifPct]) => ({ montoMinimo, bonifPct }));
  const freeTier = bonifMontoReglas.find((r) => r.bonifPct >= 100);
  const primaryTier = freeTier || bonifMontoReglas[bonifMontoReglas.length - 1] || null;
  const cleanDays = Array.isArray(src.diasBonificados)
    ? Array.from(
        new Set(
          src.diasBonificados
            .map((d: unknown) => Number(d))
            .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      ).sort((a, b) => a - b)
    : [];
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(String(src.vigenciaDesde || "").trim())
    ? String(src.vigenciaDesde).trim()
    : "";
  let hasta = /^\d{4}-\d{2}-\d{2}$/.test(String(src.vigenciaHasta || "").trim())
    ? String(src.vigenciaHasta).trim()
    : "";
  const durDias = Math.max(0, Math.round(Number(src.vigenciaDuracionDias || 0) || 0));
  if (desde && !hasta && durDias > 0) {
    hasta = addDaysToIso(desde, Math.max(1, durDias) - 1).iso;
  }
  return {
    ...def,
    habilitado: src.habilitado !== false,
    costoBase: Math.max(0, round2(src.costoBase ?? 0)),
    bonifMontoActiva: Boolean(src.bonifMontoActiva),
    montoMinimoBonif: primaryTier ? primaryTier.montoMinimo : 0,
    bonifMontoPct: primaryTier ? primaryTier.bonifPct : 100,
    bonifMontoReglas,
    bonifDiasActiva: Boolean(src.bonifDiasActiva),
    diasBonificados: cleanDays,
    bonifDiasPct: clampPct(src.bonifDiasPct ?? 100, 100),
    bonifDiasMontoMinimo: Math.max(0, round2(src.bonifDiasMontoMinimo ?? 0)),
    bonifVigenciaActiva: Boolean(src.bonifVigenciaActiva),
    vigenciaDesde: desde,
    vigenciaHasta: hasta,
    vigenciaDuracionDias: durDias,
    bonifVigenciaPct: clampPct(src.bonifVigenciaPct ?? 100, 100),
    vigenciaEtiqueta: String(src.vigenciaEtiqueta || "").trim().slice(0, 80),
    notaEnvio: String(src.notaEnvio || "").trim().slice(0, 200),
    updatedAt: String(src.updatedAt || ""),
  };
}

function calculateShippingQuoteServer(
  rawCfg: AnyObj | null | undefined,
  subtotalProductos: number,
  modalidadEntrega: string,
  fechaIso?: string
): {
  costoBase: number;
  costoFinal: number;
  bonificacionPct: number;
  bonificado100: boolean;
  motivo: string;
  faltanteParaGratis: number;
} {
  if (toUpperUtf8(modalidadEntrega) !== "ENVIO_DOMICILIO") {
    return {
      costoBase: 0,
      costoFinal: 0,
      bonificacionPct: 0,
      bonificado100: false,
      motivo: "",
      faltanteParaGratis: 0,
    };
  }
  const cfg = normalizeShippingConfig(rawCfg);
  const costoBase = Math.max(0, round2(cfg.costoBase));
  const sub = Math.max(0, round2(subtotalProductos));
  if (costoBase <= 0) {
    return {
      costoBase: 0,
      costoFinal: 0,
      bonificacionPct: 100,
      bonificado100: true,
      motivo: "Envío sin cargo",
      faltanteParaGratis: 0,
    };
  }

  const fIso = /^\d{4}-\d{2}-\d{2}$/.test(String(fechaIso || ""))
    ? String(fechaIso)
    : getArDateParts().iso;
  const dt = new Date(`${fIso}T12:00:00-03:00`);
  const dow = Number.isNaN(dt.getTime()) ? new Date().getDay() : dt.getDay();
  const dayNames = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const fmtIsoAr = (isoStr: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoStr);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : isoStr;
  };

  let bestPct = 0;
  let bestMotivo = "";

  // 1) Bonificación por monto mínimo (soporta múltiples reglas escalonadas)
  const montoReglas: Array<{ montoMinimo: number; bonifPct: number }> =
    Array.isArray(cfg.bonifMontoReglas) && cfg.bonifMontoReglas.length > 0
      ? cfg.bonifMontoReglas
      : cfg.montoMinimoBonif > 0
        ? [{ montoMinimo: Number(cfg.montoMinimoBonif), bonifPct: Number(cfg.bonifMontoPct || 100) }]
        : [];
  if (cfg.bonifMontoActiva && montoReglas.length > 0) {
    for (const rule of montoReglas) {
      const rMin = Number(rule.montoMinimo || 0);
      const rPct = Number(rule.bonifPct || 0);
      if (rMin > 0 && rPct > 0 && sub >= rMin && rPct >= bestPct) {
        bestPct = rPct;
        const minFmt = rMin.toLocaleString("es-AR", {
          minimumFractionDigits: Math.abs(rMin - Math.round(rMin)) > 1e-6 ? 2 : 0,
          maximumFractionDigits: 2,
        });
        bestMotivo = `Compra desde $ ${minFmt}`;
      }
    }
  }

  // 2) Bonificación en días determinados
  if (
    cfg.bonifDiasActiva &&
    Array.isArray(cfg.diasBonificados) &&
    cfg.diasBonificados.includes(dow) &&
    sub >= Number(cfg.bonifDiasMontoMinimo || 0)
  ) {
    const pct = Number(cfg.bonifDiasPct || 100);
    if (pct > bestPct) {
      bestPct = pct;
      bestMotivo = `Beneficio día ${dayNames[dow] || ""}`.trim();
    }
  }

  // 3) Bonificación por vigencia / duración X
  if (cfg.bonifVigenciaActiva) {
    const okDesde = !cfg.vigenciaDesde || fIso >= cfg.vigenciaDesde;
    const okHasta = !cfg.vigenciaHasta || fIso <= cfg.vigenciaHasta;
    if (okDesde && okHasta) {
      const pct = Number(cfg.bonifVigenciaPct || 100);
      if (pct > bestPct) {
        bestPct = pct;
        const baseLbl = cfg.vigenciaEtiqueta || "Promoción de envío vigente";
        bestMotivo = cfg.vigenciaHasta
          ? `${baseLbl} (hasta ${fmtIsoAr(cfg.vigenciaHasta)})`
          : baseLbl;
      }
    }
  }

  bestPct = Math.min(100, Math.max(0, Math.round(bestPct)));
  const costoFinal = bestPct >= 100 ? 0 : round2(costoBase * (1 - bestPct / 100));
  const bonificado100 = bestPct >= 100 || costoFinal <= 0;
  const freeRule = cfg.bonifMontoActiva
    ? montoReglas.find((r) => Number(r.bonifPct || 0) >= 100 && Number(r.montoMinimo || 0) > sub)
    : undefined;
  const faltanteParaGratis =
    !bonificado100 && freeRule
      ? round2(Number(freeRule.montoMinimo) - sub)
      : 0;

  return {
    costoBase,
    costoFinal,
    bonificacionPct: bestPct,
    bonificado100,
    motivo: bestMotivo,
    faltanteParaGratis,
  };
}

function addDaysToIso(baseIso: string, days: number): { iso: string; fmt: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(baseIso || "").trim());
  const baseMs = m
    ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 15, 0, 0)
    : Date.now();
  const target = new Date(baseMs + Math.max(1, days) * 86400_000);
  const { iso, fmt } = getArDateParts(target);
  return { iso, fmt };
}

function sanitizeStreetNumber(raw: unknown): string {
  let s = String(raw ?? "").trim().toUpperCase();
  if (!s) return "S/N";
  const mPre = s.match(/^(?:S\/N|S\/D)\s*(.+)$/i);
  if (mPre && mPre[1].trim() && mPre[1].trim().toUpperCase() !== "S/N") {
    s = mPre[1].trim().toUpperCase();
  }
  const mSuf = s.match(/^(.+?)\s*(?:S\/N|S\/D)$/i);
  if (mSuf && mSuf[1].trim() && mSuf[1].trim().toUpperCase() !== "S/N") {
    s = mSuf[1].trim().toUpperCase();
  }
  return s || "S/N";
}

function decodeGoogleJwtPayload(credential: string): AnyObj | null {
  const trimmed = String(credential || "").trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3) return null;
  try {
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4;
    if (pad > 0) b64 += "=".repeat(4 - pad);
    const jsonStr = Buffer.from(b64, "base64").toString("utf8");
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === "object" ? (parsed as AnyObj) : null;
  } catch {
    return null;
  }
}

function resolveFidPctForRubroOnDate(
  fidCfg: AnyObj,
  rubroId: number,
  fechaIso: string
): number {
  let defaultPct = Number(fidCfg?.porcentajeCompra ?? fidCfg?.porcentajeSuma ?? 0.8);
  if (!Number.isFinite(defaultPct) || defaultPct <= 0) defaultPct = 0.8;
  const rules = Array.isArray(fidCfg?.reglasRubros) ? fidCfg.reglasRubros : [];
  if (!rules.length) return defaultPct;

  const fIso = /^\d{4}-\d{2}-\d{2}$/.test(fechaIso) ? fechaIso : getArDateParts().iso;
  const dt = new Date(`${fIso}T12:00:00-03:00`);
  const dow = Number.isNaN(dt.getTime()) ? new Date().getDay() : dt.getDay();

  let matchedSpecific: AnyObj | null = null;
  let matchedGeneral: AnyObj | null = null;
  for (const r of rules) {
    if (!r || typeof r !== "object") continue;
    if (r.activa === false || !r.usaPorcentaje) continue;
    const desde = String(r.fechaDesde || "");
    const hasta = String(r.fechaHasta || "");
    if (desde && fIso < desde) continue;
    if (hasta && fIso > hasta) continue;
    const dias = Array.isArray(r.diasSemana) ? r.diasSemana.map((x: unknown) => Number(x)) : [];
    if (dias.length > 0 && !dias.includes(dow)) continue;
    const rRub = Number(r.rubroId || 0);
    if (rubroId > 0 && rRub === rubroId) matchedSpecific = r;
    else if (rRub === 0) matchedGeneral = r;
  }
  const chosen = matchedSpecific ?? matchedGeneral;
  if (chosen) {
    const p = Number(chosen.porcentajeCompra ?? chosen.porcentajeSuma ?? defaultPct);
    if (Number.isFinite(p) && p > 0) return p;
  }
  return defaultPct;
}

function calcSaleFidPointsWithRubroRules(
  fidCfg: AnyObj,
  importe: number,
  items: AnyObj[],
  fechaIso: string
): { points: number; effectivePct: number } {
  let defaultPct = Number(fidCfg?.porcentajeCompra ?? fidCfg?.porcentajeSuma ?? 0.8);
  if (!Number.isFinite(defaultPct) || defaultPct <= 0) defaultPct = 0.8;
  if (importe <= 0) return { points: 0, effectivePct: defaultPct };

  const fIso = /^\d{4}-\d{2}-\d{2}$/.test(fechaIso) ? fechaIso : getArDateParts().iso;
  let lineSum = 0;
  const validLines: Array<{ rId: number; sub: number }> = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== "object") continue;
    let sub = Number(it.subtotal || 0);
    if (sub <= 0) {
      const qty = Number(it.qty ?? it.cantidad ?? 0);
      const up = Number(it.unitPrice ?? it.precioFinal ?? 0);
      sub = qty * up;
    }
    if (sub > 0) {
      lineSum += sub;
      validLines.push({ rId: Number(it.rId ?? it.r ?? 0), sub });
    }
  }

  if (validLines.length > 0 && lineSum > 0) {
    const scale = importe / lineSum;
    let rawPoints = 0;
    for (const ln of validLines) {
      const adjSub = ln.sub * scale;
      const pctLine = resolveFidPctForRubroOnDate(fidCfg, ln.rId, fIso);
      rawPoints += adjSub * (pctLine / 100);
    }
    const pts = Math.max(0, Math.round(rawPoints));
    const effPct = importe > 0 ? round2((rawPoints / importe) * 100) : defaultPct;
    return { points: pts, effectivePct: effPct };
  }

  const pctGen = resolveFidPctForRubroOnDate(fidCfg, 0, fIso);
  const rawGen = importe * (pctGen / 100);
  return { points: Math.max(0, Math.round(rawGen)), effectivePct: round2(pctGen) };
}

function getfidMovClientId(m: AnyObj): number {
  return Number(m?.cId ?? m?.clienteId ?? m?.clientId ?? 0);
}

function recomputeClientFidTotals(db: AnyObj, clientIdx: number): {
  vigentes: number;
  acumulados: number;
  canjeados: number;
} {
  const cli = db.clientes[clientIdx];
  if (!cli) return { vigentes: 0, acumulados: 0, canjeados: 0 };
  const cId = Number(cli.id || 0);
  const cDoc = cleanDocDigits(cli.nroDoc);
  const { iso: todayIso } = getArDateParts();
  let vigentes = 0;
  let acumulados = 0;
  let canjeados = 0;
  let descontadosNc = 0;

  for (const mRow of Array.isArray(db.movimientosFidelizacion) ? db.movimientosFidelizacion : []) {
    if (!mRow) continue;
    const mCid = getfidMovClientId(mRow);
    const mDoc = cleanDocDigits(mRow.dni);
    if (mCid !== cId && (!cDoc || cDoc.length < 6 || mDoc !== cDoc)) continue;
    const t = String(mRow.tipo || "").toUpperCase();
    const p = Math.round(Number(mRow.puntos || 0));
    if (t === "SUMA" && p > 0) {
      acumulados += p;
      const rem = Math.round(Number(mRow.puntosRestantes ?? p));
      const vIso = String(mRow.fechaVencIso ?? mRow.fechaVencimientoIso ?? "2099-12-31");
      if (rem > 0 && (!vIso || vIso >= todayIso)) {
        vigentes += rem;
      }
    } else if (t === "CANJE") {
      canjeados += Math.abs(p);
    } else if (t === "NOTA_CREDITO") {
      descontadosNc += Math.abs(p);
    }
  }

  cli.puntosFidelizacion = Math.max(0, vigentes);
  cli.puntosAcumuladosHist = Math.max(0, acumulados - descontadosNc);
  cli.puntosCanjeadosHist = canjeados;
  return { vigentes: cli.puntosFidelizacion, acumulados: cli.puntosAcumuladosHist, canjeados };
}

function applyFidelizacionNcDeductionToDb(
  db: AnyObj,
  clientIdx: number,
  opts: {
    puntosRestar: number;
    montoNc: number;
    porcentaje: number;
    comprobante: string;
    comprobanteOrigen?: string;
    canalEnviado?: string;
    obs?: string;
    actor?: string;
    fechaEmisionIso?: string;
    fechaEmisionFmt?: string;
    hora?: string;
  }
): { alreadyExists: boolean; movement: AnyObj; puntosEfectivos: number } {
  const cliRef = db.clientes[clientIdx];
  const cId = Number(cliRef?.id || 0);
  const cDoc = cleanDocDigits(cliRef?.nroDoc);
  const { iso: todayIso, fmt: todayFmt, hora: nowHora } = getArDateParts();
  const fIso = opts.fechaEmisionIso || todayIso;
  const fFmt = opts.fechaEmisionFmt || todayFmt;
  const hora = opts.hora || nowHora;
  const compUpper = toUpperUtf8(opts.comprobante || "NOTA DE CRÉDITO");
  const origUpper = toUpperUtf8(opts.comprobanteOrigen || "");
  const mComp = /(\d{4}-\d{8})/.exec(compUpper);
  const compNormMatch = mComp ? mComp[1] : "";
  const mOrig = /(\d{4}-\d{8})/.exec(origUpper);
  const origNormMatch = mOrig ? mOrig[1] : "";

  if (!Array.isArray(db.movimientosFidelizacion)) db.movimientosFidelizacion = [];

  if (compNormMatch) {
    const existingMov = db.movimientosFidelizacion.find(
      (fm: AnyObj) =>
        getfidMovClientId(fm) === cId &&
        String(fm?.tipo || "").toUpperCase() === "NOTA_CREDITO" &&
        String(fm?.comprobante || "").includes(compNormMatch)
    );
    if (existingMov) {
      return {
        alreadyExists: true,
        movement: existingMov,
        puntosEfectivos: Math.abs(Math.round(Number(existingMov.puntos || 0))),
      };
    }
  }

  let porDescontar = Math.max(0, Math.round(Number(opts.puntosRestar) || 0));
  let descontadosDeLotes = 0;

  // 1) Descontar primero del lote SUMA del comprobante original si está identificado
  if (porDescontar > 0 && origNormMatch) {
    for (const mRef of db.movimientosFidelizacion) {
      if (porDescontar <= 0) break;
      if (!mRef || String(mRef.tipo || "").toUpperCase() !== "SUMA") continue;
      const mCid = getfidMovClientId(mRef);
      const mDoc = cleanDocDigits(mRef.dni);
      if (mCid !== cId && (!cDoc || cDoc.length < 6 || mDoc !== cDoc)) continue;
      if (!String(mRef.comprobante || "").includes(origNormMatch)) continue;
      const rem = Math.round(Number(mRef.puntosRestantes ?? mRef.puntos ?? 0));
      if (rem > 0) {
        const usar = Math.min(rem, porDescontar);
        mRef.puntosConsumidos = Math.round(Number(mRef.puntosConsumidos || 0)) + usar;
        mRef.puntosRestantes = rem - usar;
        porDescontar -= usar;
        descontadosDeLotes += usar;
      }
    }
  }

  // 2) Si aún restan puntos por descontar, consumir de los lotes vigentes más recientes (LIFO)
  if (porDescontar > 0) {
    for (let i = db.movimientosFidelizacion.length - 1; i >= 0 && porDescontar > 0; i--) {
      const mRef = db.movimientosFidelizacion[i];
      if (!mRef || String(mRef.tipo || "").toUpperCase() !== "SUMA") continue;
      const mCid = getfidMovClientId(mRef);
      const mDoc = cleanDocDigits(mRef.dni);
      if (mCid !== cId && (!cDoc || cDoc.length < 6 || mDoc !== cDoc)) continue;
      const rem = Math.round(Number(mRef.puntosRestantes ?? mRef.puntos ?? 0));
      const vIso = String(mRef.fechaVencIso ?? mRef.fechaVencimientoIso ?? "2099-12-31");
      if (rem > 0 && (!vIso || vIso >= todayIso)) {
        const usar = Math.min(rem, porDescontar);
        mRef.puntosConsumidos = Math.round(Number(mRef.puntosConsumidos || 0)) + usar;
        mRef.puntosRestantes = rem - usar;
        porDescontar -= usar;
        descontadosDeLotes += usar;
      }
    }
  }

  // Resguardo para saldos iniciales sin lotes SUMA detallados
  const hasAnySumaLot = db.movimientosFidelizacion.some(
    (mRef: AnyObj) =>
      mRef &&
      String(mRef.tipo || "").toUpperCase() === "SUMA" &&
      (getfidMovClientId(mRef) === cId || (cDoc.length >= 6 && cleanDocDigits(mRef.dni) === cDoc))
  );
  if (!hasAnySumaLot && porDescontar > 0) {
    const prevSaldo = Math.max(0, Math.round(Number(cliRef.puntosFidelizacion || 0)));
    const usarDirecto = Math.min(prevSaldo, porDescontar);
    cliRef.puntosFidelizacion = Math.max(0, prevSaldo - usarDirecto);
    descontadosDeLotes += usarDirecto;
  }

  const maxFid = db.movimientosFidelizacion.reduce(
    (m: number, x: AnyObj) => Math.max(m, Number(x?.id || 0)),
    0
  );
  const obsClean = toUpperUtf8(
    opts.obs || `DESCUENTO POR NOTA DE CRÉDITO ${compUpper}`
  );
  const newFidMov: AnyObj = {
    id: maxFid + 1,
    cId,
    clientId: cId,
    clienteId: cId,
    dni: cliRef.nroDoc || "",
    clienteNombre: cliRef.nombre || "",
    tipo: "NOTA_CREDITO",
    fechaEmision: fFmt,
    fechaEmisionIso: fIso,
    hora,
    fechaVencimiento: "-",
    fechaVencIso: "",
    fechaVencimientoIso: null,
    montoCompra: round2(opts.montoNc || 0),
    importeCompra: round2(opts.montoNc || 0),
    porcentajeAplicado: opts.porcentaje,
    puntos: -Math.max(0, Math.round(Number(opts.puntosRestar) || 0)),
    puntosEfectivosRestados: descontadosDeLotes,
    puntosConsumidos: 0,
    puntosRestantes: 0,
    comprobante: compUpper,
    comprobanteOrigen: origUpper,
    canalEnviado: toUpperUtf8(opts.canalEnviado || cliRef.canalFidelizacion || "POS"),
    obs: obsClean,
    observacion: obsClean,
    estado: "DESCONTADO",
    usuario: opts.actor || "sistema",
  };

  db.movimientosFidelizacion.push(newFidMov);
  if (hasAnySumaLot) {
    recomputeClientFidTotals(db, clientIdx);
  }
  cliRef.ultimoMovFidelizacion = fFmt;

  return {
    alreadyExists: false,
    movement: newFidMov,
    puntosEfectivos: descontadosDeLotes,
  };
}

function grantClubFidelBonusPoints(
  db: AnyObj,
  clientIdx: number,
  pts: number,
  comprobante: string,
  obs: string,
  canal = "APP_WEB"
): AnyObj | null {
  if (clientIdx < 0 || !db.clientes[clientIdx] || pts <= 0) return null;
  if (!Array.isArray(db.movimientosFidelizacion)) db.movimientosFidelizacion = [];

  const cli = db.clientes[clientIdx];
  const cId = Number(cli.id || 0);
  const compUpper = toUpperUtf8(comprobante);

  for (const fm of db.movimientosFidelizacion) {
    const fmCid = getfidMovClientId(fm);
    const fmComp = toUpperUtf8(fm?.comprobante);
    if (fmComp === compUpper && (fmCid === cId || compUpper !== "")) {
      return fm;
    }
  }

  const maxFidId = db.movimientosFidelizacion.reduce(
    (mx: number, fm: AnyObj) => Math.max(mx, Number(fm?.id || 0)),
    0
  );
  const diasVigCfg = Math.max(1, Number(db.fidelizacionConfig?.diasVigencia ?? 365));
  const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
  const { iso: vencIso, fmt: vencFmt } = addDaysToIso(todayIso, diasVigCfg);

  const newFidMov: AnyObj = {
    id: maxFidId + 1,
    cId,
    clienteId: cId,
    dni: cli.nroDoc || "",
    clienteNombre: cli.nombre || "",
    tipo: "SUMA",
    fechaEmision: todayFmt,
    fechaEmisionIso: todayIso,
    hora,
    fechaVencimiento: vencFmt,
    fechaVencIso: vencIso,
    montoCompra: 0,
    porcentajeAplicado: 0,
    puntos: pts,
    puntosConsumidos: 0,
    puntosRestantes: pts,
    comprobante: compUpper,
    canalEnviado: toUpperUtf8(canal),
    obs: toUpperUtf8(obs),
  };

  db.movimientosFidelizacion.push(newFidMov);
  recomputeClientFidTotals(db, clientIdx);
  cli.ultimoMovFidelizacion = todayFmt;
  return newFidMov;
}

function resolveReferrerClientIndex(
  db: AnyObj,
  rawRefCode: string,
  excludeClientIdx = -1
): number {
  const clean = toUpperUtf8(rawRefCode);
  if (!clean) return -1;
  let refNum = 0;
  const m = clean.match(/^(?:CF[\s\-_#]*|SOCIO[\s\-_#]*|#)?(\d+)$/i);
  if (m) {
    refNum = Number(m[1]);
  } else {
    const d = cleanDocDigits(clean);
    if (d) refNum = Number(d);
  }
  if (!Number.isFinite(refNum) || refNum <= 3) return -1;

  for (let idx = 0; idx < db.clientes.length; idx++) {
    if (idx === excludeClientIdx) continue;
    const c = db.clientes[idx];
    const cod = Number(c?.codigo || 0);
    const aliasCods = Array.isArray(c?.aliasCodigos)
      ? c.aliasCodigos.map((x: unknown) => Number(x))
      : [];
    if (cod === refNum || aliasCods.includes(refNum)) return idx;
  }
  return -1;
}

const EMBAJADOR_CN_DEADLINE_ISO = "2027-01-31"; // Vigente hasta el 31/01/2027 inclusive (hora Argentina)
const EMBAJADOR_CN_DEADLINE_FMT = "31/01/2027";
const EMBAJADOR_CN_PTS_EMBAJADOR = 2000;
const EMBAJADOR_CN_PTS_INVITADO = 1500;

function extractClientBirthYear(cli: AnyObj): number | null {
  if (!cli || typeof cli !== "object") return null;
  const raw = extractClientBirthDateRaw(cli);
  if (!raw) return null;
  const parsed = parseBirthDateYmd(raw);
  if (!parsed || parsed.y < 1900 || parsed.y > 2026) return null;
  return parsed.y;
}

function isCasaNuevaEmbajadorProgramActive(todayIsoOverride?: string): boolean {
  const iso = todayIsoOverride || getArDateParts().iso;
  return iso <= EMBAJADOR_CN_DEADLINE_ISO;
}

function isClientActiveCasaNuevaEmbajador(
  tenant: ErpTenantRecord | null | undefined,
  cli: AnyObj | null | undefined,
  todayIsoOverride?: string
): boolean {
  if (!tenant || !isCasaNuevaOnlyTenant(tenant)) return false;
  if (!cli || typeof cli !== "object") return false;
  if (Number(cli.bajaLogica || 0) === 1 || cli.bajaLogica === true) return false;
  if (Number(cli.codigo || 0) > 0 && Number(cli.codigo || 0) <= 3) return false;
  if (!cli.esEmbajador) return false;
  return isCasaNuevaEmbajadorProgramActive(todayIsoOverride);
}

function findActiveEmbajadorForBirthYear(
  db: AnyObj,
  birthYear: number,
  excludeClientId = 0
): AnyObj | null {
  if (!Number.isFinite(birthYear) || birthYear < 1900 || birthYear > 2026) return null;
  const list = Array.isArray(db?.clientes) ? db.clientes : [];
  for (const c of list) {
    if (!c || !c.esEmbajador) continue;
    if (Number(c.bajaLogica || 0) === 1 || c.bajaLogica === true) continue;
    if (excludeClientId > 0 && Number(c.id || 0) === excludeClientId) continue;
    const cYear = Number(c.embajadorAnioNacimiento || 0) || extractClientBirthYear(c) || 0;
    if (cYear === birthYear) return c;
  }
  return null;
}

function buildClientEmbajadorPortalInfo(
  tenant: ErpTenantRecord,
  db: AnyObj,
  clientObj: AnyObj
): AnyObj | null {
  if (!isCasaNuevaOnlyTenant(tenant) || !clientObj || !clientObj.esEmbajador) {
    return null;
  }
  const { iso: todayIso } = getArDateParts();
  const vigente = isCasaNuevaEmbajadorProgramActive(todayIso);
  const targetId = Number(clientObj.id || 0);
  const refCod = Number(clientObj.codigo || targetId || 0);
  const refCode = `CF-${refCod}`;
  const anioNacimiento =
    Number(clientObj.embajadorAnioNacimiento || 0) || extractClientBirthYear(clientObj) || 0;

  const referidosList = (Array.isArray(db?.clientes) ? db.clientes : [])
    .filter(
      (c: AnyObj) =>
        c &&
        Number(c.referidoPorId || 0) === targetId &&
        Boolean(c.referidoPorEsEmbajador)
    )
    .map((c: AnyObj) => ({
      id: Number(c.id || 0),
      codigo: Number(c.codigo || 0),
      nombre: String(c.nombre || ""),
      fecha: String(c.bonoReferidoFecha || c.fechaAlta || ""),
    }));

  const referidosEmbajadorCount = Math.max(
    referidosList.length,
    Number(clientObj.embajadorReferidosCount || 0)
  );
  const puntosGanadosEmbajador = Math.max(
    referidosList.length * EMBAJADOR_CN_PTS_EMBAJADOR,
    Number(clientObj.embajadorPuntosGanados || 0)
  );

  return {
    esEmbajador: true,
    vigente,
    anioNacimiento,
    vigenciaHastaIso: EMBAJADOR_CN_DEADLINE_ISO,
    vigenciaHastaFmt: EMBAJADOR_CN_DEADLINE_FMT,
    puntosEmbajador: EMBAJADOR_CN_PTS_EMBAJADOR,
    puntosInvitado: EMBAJADOR_CN_PTS_INVITADO,
    refCode,
    shareUrl: `https://www.cn.com.ar/carrito/?ref=${encodeURIComponent(refCode)}`,
    referidosEmbajadorCount,
    puntosGanadosEmbajador,
    referidosRecientes: referidosList.slice(-15).reverse(),
  };
}

function processReferralDualBonus(
  db: AnyObj,
  newClientIdx: number,
  rawRefCode: string,
  tenant?: ErpTenantRecord | null
): AnyObj {
  if (newClientIdx < 0 || !db.clientes[newClientIdx]) return { granted: false };
  const cleanRef = String(rawRefCode || "").trim();
  if (!cleanRef) return { granted: false };

  const newCli = db.clientes[newClientIdx];
  if (newCli.bonoReferidoBienvenidaOtorgado) {
    return { granted: false, alreadyGranted: true };
  }
  const newCod = Number(newCli.codigo || 0);
  if (newCod > 0 && newCod <= 3) return { granted: false };

  const refIdx = resolveReferrerClientIndex(db, cleanRef, newClientIdx);
  if (refIdx < 0 || !db.clientes[refIdx]) {
    return { granted: false, invalidCode: true };
  }

  const refCli = db.clientes[refIdx];
  const newId = Number(newCli.id || 0);
  const refId = Number(refCli.id || 0);
  if (newId <= 0 || refId <= 0 || newId === refId) return { granted: false };

  const newDocKeys = extractDocKeys(newCli.nroDoc);
  const refDocKeys = extractDocKeys(refCli.nroDoc);
  if (hasDocIntersection(newDocKeys, refDocKeys)) {
    return { granted: false, selfReferral: true };
  }
  const newEmail = toUpperUtf8(newCli.email);
  const refEmail = toUpperUtf8(refCli.email);
  if (newEmail && newEmail === refEmail) {
    return { granted: false, selfReferral: true };
  }

  if (newDocKeys.length > 0) {
    for (let i = 0; i < db.clientes.length; i++) {
      if (i === newClientIdx) continue;
      const other = db.clientes[i];
      if (other?.bonoReferidoBienvenidaOtorgado) {
        const oKeys = extractDocKeys(other.nroDoc);
        if (hasDocIntersection(newDocKeys, oKeys)) {
          return { granted: false, alreadyGranted: true };
        }
      }
    }
  }

  const baseBonoPts = Math.max(1, Math.round(Number(db.fidelizacionConfig?.bonoReferido ?? 1000)));
  const { iso: todayIso, fmt, hora } = getArDateParts();
  const isEmbajadorRef = isClientActiveCasaNuevaEmbajador(tenant, refCli, todayIso);
  const ptsInvitado = isEmbajadorRef ? EMBAJADOR_CN_PTS_INVITADO : baseBonoPts;
  const ptsReferente = isEmbajadorRef ? EMBAJADOR_CN_PTS_EMBAJADOR : baseBonoPts;
  const embAnio = isEmbajadorRef
    ? Number(refCli.embajadorAnioNacimiento || 0) || extractClientBirthYear(refCli) || 0
    : 0;

  const refCodigo = Number(refCli.codigo || refId);
  const refNombre = String(refCli.nombre || "SOCIO CLUB FIDEL");
  const newNombre = String(newCli.nombre || "NUEVO SOCIO");

  const movAmigo = grantClubFidelBonusPoints(
    db,
    newClientIdx,
    ptsInvitado,
    isEmbajadorRef ? `BONO-BIENV-EMB-${newId}` : `BONO-BIENV-REF-${newId}`,
    isEmbajadorRef
      ? `BONO BIENVENIDA EMBAJADOR (+${ptsInvitado} PTS) · RECOMENDADO POR ${refNombre} (CF-${refCodigo}${embAnio ? ` · CLASE ${embAnio}` : ""})`
      : `BONO BIENVENIDA (+${ptsInvitado} PTS) · INVITADO POR ${refNombre} (CF-${refCodigo})`,
    isEmbajadorRef ? "EMBAJADOR_CN" : "REFERIDO_WHATSAPP"
  );
  const movRef = grantClubFidelBonusPoints(
    db,
    refIdx,
    ptsReferente,
    isEmbajadorRef ? `BONO-EMBAJADOR-${newId}` : `BONO-AMIGO-REF-${newId}`,
    isEmbajadorRef
      ? `BONO EMBAJADOR (+${ptsReferente} PTS) POR REGISTRAR A ${newNombre} (#${newCod})`
      : `BONO POR RECOMENDAR AMIGO (+${ptsReferente} PTS): ${newNombre} (#${newCod})`,
    isEmbajadorRef ? "EMBAJADOR_CN" : "REFERIDO_WHATSAPP"
  );

  db.clientes[newClientIdx].bonoReferidoBienvenidaOtorgado = true;
  db.clientes[newClientIdx].bonoReferidoFecha = `${fmt} ${hora}`;
  db.clientes[newClientIdx].referidoPorId = refId;
  db.clientes[newClientIdx].referidoPorCodigo = `CF-${refCodigo}`;
  db.clientes[newClientIdx].referidoPorNombre = refNombre;
  if (isEmbajadorRef) {
    db.clientes[newClientIdx].referidoPorEsEmbajador = true;
    if (embAnio > 0) db.clientes[newClientIdx].referidoPorEmbajadorAnio = embAnio;
  }

  db.clientes[refIdx].amigosReferidosCount =
    Number(db.clientes[refIdx].amigosReferidosCount || 0) + 1;
  db.clientes[refIdx].puntosPorReferidosHist =
    Number(db.clientes[refIdx].puntosPorReferidosHist || 0) + ptsReferente;
  if (isEmbajadorRef) {
    db.clientes[refIdx].embajadorReferidosCount =
      Number(db.clientes[refIdx].embajadorReferidosCount || 0) + 1;
    db.clientes[refIdx].embajadorPuntosGanados =
      Number(db.clientes[refIdx].embajadorPuntosGanados || 0) + ptsReferente;
  }

  return {
    granted: true,
    isEmbajador: isEmbajadorRef,
    embajadorAnio: embAnio || undefined,
    vigenciaHastaFmt: isEmbajadorRef ? EMBAJADOR_CN_DEADLINE_FMT : undefined,
    puntosOtorgados: ptsInvitado,
    puntosInvitado: ptsInvitado,
    puntosEmbajador: ptsReferente,
    referrerId: refId,
    referrerCodigo: `CF-${refCodigo}`,
    referrerNombre: refNombre,
    movimientoAmigo: movAmigo,
    movimientoRef: movRef,
  };
}

const CONVENIO_NEGRO11_CODE = "NEGRO11";
const CONVENIO_NEGRO11_START_ISO = "2026-12-24";
const CONVENIO_NEGRO11_DEADLINE_ISO = "2027-01-16"; // Abierto todo el viernes 15/01/2027 hasta medianoche (00:00 hs fin del 15/01)
const CONVENIO_NEGRO11_SORTEO_TEXTO = "Sábado 16/01/2027 · 13:00 hs (EN VIVO)";
const CONVENIO_NEGRO11_BONUS_PTS = 2000;
const CONVENIO_NEGRO11_PREMIO_ARS = 50000;

function isConvenioNegro11Code(rawCode: unknown): boolean {
  const clean = String(rawCode || "")
    .trim()
    .toUpperCase()
    .replace(/[\s\-_."']/g, "");
  return clean === "NEGRO11" || clean === "NEGROEL11";
}

function maskDniForSorteo(rawDni: unknown): string {
  const digits = cleanDocDigits(rawDni);
  if (digits.length <= 3) return digits ? `•••${digits}` : "•••";
  return `•••.•••.${digits.slice(-3)}`;
}

function ensureConvenioNegro11State(db: AnyObj): AnyObj {
  if (!db.convenioNegro11 || typeof db.convenioNegro11 !== "object") {
    db.convenioNegro11 = {};
  }
  const conv = db.convenioNegro11 as AnyObj;
  conv.codigo = CONVENIO_NEGRO11_CODE;
  conv.agenciaNombre = 'Agencia de Quinielas "Negro el 11"';
  conv.puntosBienvenida = CONVENIO_NEGRO11_BONUS_PTS;
  conv.premioMonto = CONVENIO_NEGRO11_PREMIO_ARS;
  conv.premioDescripcion = '$ 50.000 para jugadas en Agencia "Negro el 11"';
  conv.cierreIso = CONVENIO_NEGRO11_DEADLINE_ISO;
  conv.cierreTexto = "Viernes 15/01/2027 · 00:00 hs";
  conv.sorteoProgramadoTexto = CONVENIO_NEGRO11_SORTEO_TEXTO;
  if (!Array.isArray(conv.participantes)) {
    conv.participantes = [];
  } else {
    conv.participantes = [...conv.participantes];
  }
  const maxCupon = conv.participantes.reduce(
    (mx: number, p: AnyObj) => Math.max(mx, Number(p?.cuponNumero || 0)),
    0
  );
  conv.seqCupon = Math.max(Number(conv.seqCupon || 0), maxCupon);
  if (!conv.sorteo || typeof conv.sorteo !== "object") {
    conv.sorteo = {
      realizado: false,
      realizadoAt: null,
      realizadoFechaFmt: null,
      realizadoPor: null,
      totalCuponesEnUrna: 0,
      ganador: null,
    };
  }
  return conv;
}

function processConvenioNegro11Bonus(
  tenant: ErpTenantRecord,
  db: AnyObj,
  newClientIdx: number,
  rawRefCode: string,
  opts: { isNewAppRegistration: boolean; origen: string }
): AnyObj {
  if (tenant.slug !== "casanueva" || !isConvenioNegro11Code(rawRefCode)) {
    return { granted: false };
  }
  if (newClientIdx < 0 || !db.clientes[newClientIdx]) {
    return { granted: false, isConvenioNegro11: true };
  }

  const { iso: todayIso, fmt, hora } = getArDateParts();
  if (todayIso >= CONVENIO_NEGRO11_DEADLINE_ISO) {
    return {
      granted: false,
      isConvenioNegro11: true,
      expired: true,
      message:
        'El período de inscripción del Convenio Agencia "Negro el 11" finalizó el 15/01/2027 a las 00:00 hs.',
    };
  }

  const newCli = db.clientes[newClientIdx];
  const newCod = Number(newCli.codigo || 0);
  const newId = Number(newCli.id || 0);
  if (newCod > 0 && newCod <= 3) {
    return { granted: false, isConvenioNegro11: true };
  }

  if (newCli.convenioNegro11Otorgado || newCli.bonoReferidoBienvenidaOtorgado) {
    return {
      granted: false,
      isConvenioNegro11: true,
      alreadyGranted: true,
      message: "Esta cuenta ya utilizó un código promocional o de bienvenida anteriormente.",
    };
  }

  if (!opts.isNewAppRegistration) {
    return {
      granted: false,
      isConvenioNegro11: true,
      existingUser: true,
      message:
        'El beneficio del Convenio Agencia "Negro el 11" es exclusivo para nuevos usuarios de la App.',
    };
  }

  const conv = ensureConvenioNegro11State(db);
  const newDocKeys = extractDocKeys(newCli.nroDoc);
  const newEmailLower = String(newCli.email || "").trim().toLowerCase();
  const newGoogleSub = String(newCli.googleSub || "").trim();

  // Control anti-duplicado por ID, DNI, correo en minúsculas o cuenta Google
  for (const p of conv.participantes) {
    if (!p) continue;
    if (Number(p.clienteId || 0) === newId) {
      return {
        granted: false,
        isConvenioNegro11: true,
        alreadyGranted: true,
        message: "Ya contás con un cupón asignado para este sorteo.",
      };
    }
    if (newDocKeys.length > 0 && hasDocIntersection(newDocKeys, extractDocKeys(p.clienteDni))) {
      return {
        granted: false,
        isConvenioNegro11: true,
        alreadyGranted: true,
        message: "Este DNI ya se encuentra registrado en el Convenio Negro el 11.",
      };
    }
    const pEmail = String(p.clienteEmail || "").trim().toLowerCase();
    if (newEmailLower && pEmail && newEmailLower === pEmail) {
      return {
        granted: false,
        isConvenioNegro11: true,
        alreadyGranted: true,
        message: "Este correo electrónico ya participó del Convenio Negro el 11.",
      };
    }
  }

  for (let i = 0; i < db.clientes.length; i++) {
    if (i === newClientIdx) continue;
    const other = db.clientes[i];
    if (!other) continue;
    if (other.convenioNegro11Otorgado || other.bonoReferidoBienvenidaOtorgado) {
      if (newDocKeys.length > 0 && hasDocIntersection(newDocKeys, extractDocKeys(other.nroDoc))) {
        return {
          granted: false,
          isConvenioNegro11: true,
          alreadyGranted: true,
          message: "Este DNI ya recibió un bono de bienvenida en la App.",
        };
      }
      const oEmail = String(other.email || "").trim().toLowerCase();
      if (newEmailLower && oEmail && newEmailLower === oEmail) {
        return {
          granted: false,
          isConvenioNegro11: true,
          alreadyGranted: true,
          message: "Este correo electrónico ya recibió un bono de bienvenida en la App.",
        };
      }
      const oSub = String(other.googleSub || "").trim();
      if (newGoogleSub && oSub && newGoogleSub === oSub) {
        return {
          granted: false,
          isConvenioNegro11: true,
          alreadyGranted: true,
          message: "Esta cuenta de Google ya recibió un bono de bienvenida en la App.",
        };
      }
    }
  }

  const nextCuponNum = Number(conv.seqCupon || 0) + 1;
  const cuponCodigo = `N11-${String(nextCuponNum).padStart(4, "0")}`;
  conv.seqCupon = nextCuponNum;

  const movConvenio = grantClubFidelBonusPoints(
    db,
    newClientIdx,
    CONVENIO_NEGRO11_BONUS_PTS,
    `BONO-CONV-NEGRO11-${newId}`,
    `CONVENIO AGENCIA NEGRO EL 11 (+${CONVENIO_NEGRO11_BONUS_PTS} PTS) · CUPÓN SORTEO ${cuponCodigo}`,
    "CONVENIO_NEGRO11"
  );

  const participanteEntry = {
    cuponNumero: nextCuponNum,
    cuponCodigo,
    clienteId: newId,
    clienteCodigo: newCod,
    clienteNombre: String(newCli.nombre || "NUEVO USUARIO"),
    clienteDni: String(newCli.nroDoc || ""),
    clienteDniMasked: maskDniForSorteo(newCli.nroDoc),
    clienteEmail: newEmailLower,
    clienteCelular: String(newCli.celular || newCli.telefono || ""),
    puntosOtorgados: CONVENIO_NEGRO11_BONUS_PTS,
    fechaInscripcion: `${fmt} ${hora}`,
    fechaIso: todayIso,
    hora,
    origen: String(opts.origen || "REGISTRO_APP"),
  };
  conv.participantes.push(participanteEntry);

  db.clientes[newClientIdx].convenioNegro11Otorgado = true;
  db.clientes[newClientIdx].convenioNegro11Cupon = cuponCodigo;
  db.clientes[newClientIdx].convenioNegro11Fecha = `${fmt} ${hora}`;
  db.clientes[newClientIdx].bonoReferidoBienvenidaOtorgado = true;
  db.clientes[newClientIdx].bonoReferidoFecha = `${fmt} ${hora}`;
  db.clientes[newClientIdx].referidoPorCodigo = CONVENIO_NEGRO11_CODE;
  db.clientes[newClientIdx].referidoPorNombre = 'AGENCIA DE QUINIELAS "NEGRO EL 11"';

  return {
    granted: true,
    isConvenioNegro11: true,
    codigoConvenio: CONVENIO_NEGRO11_CODE,
    agenciaNombre: 'Agencia de Quinielas "Negro el 11"',
    puntosOtorgados: CONVENIO_NEGRO11_BONUS_PTS,
    cuponNumero: nextCuponNum,
    cuponCodigo,
    premioMonto: CONVENIO_NEGRO11_PREMIO_ARS,
    premioDescripcion: conv.premioDescripcion,
    cierreTexto: conv.cierreTexto,
    movimiento: movConvenio,
  };
}

function buildClientConvenioNegro11PortalView(
  tenant: ErpTenantRecord,
  db: AnyObj,
  clientObj: AnyObj
): AnyObj | null {
  if (tenant.slug !== "casanueva" || !clientObj) return null;
  const conv =
    db.convenioNegro11 && typeof db.convenioNegro11 === "object"
      ? (db.convenioNegro11 as AnyObj)
      : null;
  const participantes = Array.isArray(conv?.participantes) ? conv!.participantes : [];
  const targetId = Number(clientObj.id || 0);
  const targetDocKeys = extractDocKeys(clientObj.nroDoc);

  const miPart =
    participantes.find((p: AnyObj) => {
      if (!p) return false;
      if (targetId > 0 && Number(p.clienteId || 0) === targetId) return true;
      if (targetDocKeys.length > 0 && hasDocIntersection(targetDocKeys, extractDocKeys(p.clienteDni))) {
        return true;
      }
      return false;
    }) || null;

  const { iso: todayIso } = getArDateParts();
  const inscripcionAbierta = todayIso < CONVENIO_NEGRO11_DEADLINE_ISO;
  const sorteoObj = conv?.sorteo && typeof conv.sorteo === "object" ? conv.sorteo : null;
  const sorteoRealizado = Boolean(sorteoObj?.realizado && sorteoObj?.ganador);
  const win = sorteoRealizado ? sorteoObj.ganador : null;
  const esGanador = Boolean(
    win &&
      ((targetId > 0 && Number(win.clienteId || 0) === targetId) ||
        (miPart && String(win.cuponCodigo || "") === String(miPart.cuponCodigo || "")))
  );

  // Solo enviar vista al cliente si participa en el convenio o si ya se realizó el sorteo y participó
  if (!miPart && !clientObj.convenioNegro11Cupon && !esGanador) {
    return null;
  }

  return {
    activo: true,
    participa: true,
    codigoConvenio: CONVENIO_NEGRO11_CODE,
    agenciaNombre: 'Agencia de Quinielas "Negro el 11"',
    inscripcionAbierta,
    cierreIso: CONVENIO_NEGRO11_DEADLINE_ISO,
    cierreTexto: "Viernes 15/01/2027 · 00:00 hs",
    sorteoProgramadoTexto: CONVENIO_NEGRO11_SORTEO_TEXTO,
    premioMonto: CONVENIO_NEGRO11_PREMIO_ARS,
    premioDescripcion: '$ 50.000 para jugadas en Agencia "Negro el 11"',
    totalParticipantes: participantes.length,
    miCupon: miPart
      ? {
          cuponNumero: miPart.cuponNumero,
          cuponCodigo: miPart.cuponCodigo,
          fechaInscripcion: miPart.fechaInscripcion,
          puntosOtorgados: Number(miPart.puntosOtorgados || CONVENIO_NEGRO11_BONUS_PTS),
        }
      : {
          cuponNumero: 0,
          cuponCodigo: String(clientObj.convenioNegro11Cupon || ""),
          fechaInscripcion: String(clientObj.convenioNegro11Fecha || ""),
          puntosOtorgados: CONVENIO_NEGRO11_BONUS_PTS,
        },
    sorteoRealizado,
    realizadoFechaFmt: sorteoObj?.realizadoFechaFmt || null,
    esGanador,
    ganadorPublico: win
      ? {
          cuponCodigo: win.cuponCodigo,
          clienteNombre: win.clienteNombre,
          clienteDniMasked: win.clienteDniMasked || maskDniForSorteo(win.clienteDni),
        }
      : null,
    miVoucherGanador: esGanador && win
      ? {
          voucherCodigo: win.voucherCodigo,
          cuponCodigo: win.cuponCodigo,
          premioMonto: Number(win.premioMonto || CONVENIO_NEGRO11_PREMIO_ARS),
          premioDescripcion:
            win.premioDescripcion || '$ 50.000 para jugadas en Agencia "Negro el 11"',
          estadoEntrega: win.estadoEntrega || "PENDIENTE",
          entregadoAt: win.entregadoAt || null,
        }
      : null,
  };
}

function parseCtaCteDateToIso(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (m) {
    return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return "";
}

function isMovCompraInvoiceServer(m: AnyObj): boolean {
  const orig = String(m?.origen || "VENTA").trim().toUpperCase();
  const tcn = String(m?.tcn || m?.tipoComp || "").trim().toUpperCase();
  const tca = String(m?.tca || "").trim().toUpperCase();
  return (
    orig === "COMPRA" &&
    Number(m?.h || 0) > 0.009 &&
    tca !== "OP" &&
    tca !== "RE" &&
    tca !== "RC" &&
    !tcn.includes("ORDEN DE PAGO") &&
    !tcn.includes("RECIBO")
  );
}

function isMovCompensacionServer(m: AnyObj): boolean {
  return Boolean(
    m?.esCompensacion || /COMPENSACI[ÓO]N/i.test(String(m?.tcn || m?.tipoComp || ""))
  );
}

function getMovBaseAmountServer(m: AnyObj): number {
  const d = Number(m?.d || 0);
  const h = Number(m?.h || 0);
  if (d > 0.009) return round2(d);
  if (h > 0.009) return round2(h);
  return round2(Math.max(0, Number(m?.imp || 0)));
}

function getMovOpenPendingServer(m: AnyObj): number {
  if (!m || m.anulado || isMovCompensacionServer(m)) return 0;
  const base = getMovBaseAmountServer(m);
  if (base <= 0.009) return 0;
  const canc = round2(Math.max(0, Number(m.canc ?? 0)));
  let pend =
    m.pend !== undefined && m.pend !== null
      ? round2(Math.max(0, Number(m.pend)))
      : round2(Math.max(0, base - canc));
  if (isMovCompraInvoiceServer(m) && pend <= 0.009 && canc <= 0.009) {
    pend = base;
  }
  if (pend > base) pend = base;
  return pend;
}

function formatMovComprobanteLabel(m: AnyObj): string {
  const parts = [m?.tca, m?.l, m?.n]
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  return parts.join(" ") || String(m?.n || `MOV #${m?.id || ""}`).trim();
}

function sortMovsOldestFirst(list: AnyObj[]): AnyObj[] {
  return [...list].sort((a, b) => {
    const isoA = parseCtaCteDateToIso(a?.fi || a?.f);
    const isoB = parseCtaCteDateToIso(b?.fi || b?.f);
    if (isoA && isoB && isoA !== isoB) return isoA.localeCompare(isoB);
    if (isoA && !isoB) return -1;
    if (!isoA && isoB) return 1;
    return Number(a?.id || 0) - Number(b?.id || 0);
  });
}

function applyImputacionesOnAddMovement(
  db: AnyObj,
  cId: number,
  mov: AnyObj,
  rawImputaciones: AnyObj[],
  strictImputaciones: boolean
) {
  const imp = round2(Number(mov.imp || 0));
  if (imp <= 0.009 || isMovCompensacionServer(mov)) return;

  const isDebe = Number(mov.dh) === 1 || Number(mov.d || 0) > 0.009;
  const origenUpper = String(mov.origen || "VENTA").trim().toUpperCase();
  const tcnUpper = String(mov.tcn || "").trim().toUpperCase();
  const tcaUpper = String(mov.tca || "").trim().toUpperCase();

  // Determinar si este movimiento imputa contra el lado opuesto:
  // - Pago/Recibo/NC de Cliente (dh === -1, no es factura de compra) -> imputa contra DEBE abiertos
  // - Gasto Devengado con autoCompensarDebe (dh === -1, tca GD) -> compensa contra DEBE abiertos (ej. compras/adelantos de empleado)
  // - Orden de Pago / Recibo de Proveedor (dh === 1, origen COMPRA, OP/RECIBO) -> imputa contra HABER abiertos
  const isGastoDevengadoCompensable =
    !isDebe && tcaUpper === "GD" && Boolean(mov.autoCompensarDebe);
  const isClientCreditOrPayment =
    !isDebe && (!isMovCompraInvoiceServer(mov) || isGastoDevengadoCompensable);
  const isProviderPayment =
    isDebe &&
    origenUpper === "COMPRA" &&
    (tcaUpper === "OP" ||
      tcaUpper === "RE" ||
      tcaUpper === "RC" ||
      tcnUpper.includes("ORDEN DE PAGO") ||
      tcnUpper.includes("RECIBO"));

  if (!isClientCreditOrPayment && !isProviderPayment) {
    return;
  }

  const targetSideIsDebe = isClientCreditOrPayment;
  const allClientMovs = (Array.isArray(db.movimientosCtaCte) ? db.movimientosCtaCte : []).filter(
    (m: AnyObj) =>
      m &&
      !m.anulado &&
      Number(m.cId) === cId &&
      Number(m.id) !== Number(mov.id) &&
      !isMovCompensacionServer(m) &&
      (targetSideIsDebe ? Number(m.d || 0) > 0.009 : Number(m.h || 0) > 0.009)
  );

  let remaining = imp;
  let appliedTotal = 0;
  const appliedRecords: AnyObj[] = [];

  const applyToTarget = (targetMov: AnyObj, desiredAmount: number, allowLegacyFallback = false) => {
    if (remaining <= 0.009 || desiredAmount <= 0.009) return;
    const base = getMovBaseAmountServer(targetMov);
    let openPend = getMovOpenPendingServer(targetMov);
    if (openPend <= 0.009 && allowLegacyFallback && Number(targetMov.canc || 0) <= 0.009) {
      openPend = base;
    }
    if (openPend <= 0.009) return;
    const amt = round2(Math.min(openPend, remaining, desiredAmount));
    if (amt <= 0.009) return;
    const newCanc = round2(Math.min(base, round2(Number(targetMov.canc || 0)) + amt));
    const newPend = round2(Math.max(0, base - newCanc));
    targetMov.canc = newCanc;
    targetMov.pend = newPend;
    remaining = round2(Math.max(0, remaining - amt));
    appliedTotal = round2(appliedTotal + amt);
    appliedRecords.push({
      movId: Number(targetMov.id || 0),
      comp: formatMovComprobanteLabel(targetMov),
      fecha: String(targetMov.f || targetMov.fi || ""),
      amount: amt,
    });
  };

  // 1) Imputaciones explícitas seleccionadas por el operador
  if (Array.isArray(rawImputaciones) && rawImputaciones.length > 0) {
    for (const entry of rawImputaciones) {
      if (remaining <= 0.009) break;
      if (!entry || typeof entry !== "object") continue;
      const tId = Number(entry.movId || entry.comprobanteId || entry.id || 0);
      const tAmt = round2(Number(entry.amount ?? entry.importeAplicado ?? entry.importe ?? 0));
      if (tId <= 0 || tAmt <= 0.009) continue;
      const targetMov = allClientMovs.find((m: AnyObj) => Number(m.id) === tId);
      if (targetMov) {
        applyToTarget(targetMov, tAmt, true);
      }
    }
  }

  // 2) Si no es estrictamente solo los tildados (ej: pago a cuenta sin tildar), imputar FIFO del más viejo al más nuevo
  if (remaining > 0.009 && !strictImputaciones) {
    const oldestTargets = sortMovsOldestFirst(allClientMovs);
    for (const targetMov of oldestTargets) {
      if (remaining <= 0.009) break;
      const openPend = getMovOpenPendingServer(targetMov);
      if (openPend > 0.009) {
        applyToTarget(targetMov, openPend);
      }
    }
  }

  mov.canc = appliedTotal;
  mov.pend = round2(Math.max(0, imp - appliedTotal));
  if (appliedRecords.length > 0) {
    mov.imputacionesAplicadas = appliedRecords;
  }
}

function restoreImputacionesOnDeleteMovement(db: AnyObj, deletedMov: AnyObj) {
  if (!deletedMov) return;
  const cId = Number(deletedMov.cId || 0);
  const deletedId = Number(deletedMov.id || 0);

  // Dirección A: revertir imputaciones salientes aplicadas por el movimiento eliminado
  if (Array.isArray(deletedMov.imputacionesAplicadas)) {
    for (const imp of deletedMov.imputacionesAplicadas) {
      const tId = Number(imp?.movId || 0);
      const amt = round2(Number(imp?.amount || 0));
      if (tId <= 0 || amt <= 0.009) continue;
      const tMov = (db.movimientosCtaCte || []).find(
        (m: AnyObj) => Number(m.id) === tId && (!cId || Number(m.cId) === cId)
      );
      if (!tMov) continue;
      const base = getMovBaseAmountServer(tMov);
      const nextCanc = round2(Math.max(0, round2(Number(tMov.canc || 0)) - amt));
      tMov.canc = nextCanc;
      tMov.pend = round2(Math.min(base, Math.max(0, base - nextCanc)));
    }
  }

  // Dirección B: revertir imputaciones entrantes de otros movimientos que apuntaban al eliminado
  if (deletedId > 0) {
    for (const otherMov of db.movimientosCtaCte || []) {
      if (!otherMov || otherMov.anulado || Number(otherMov.id) === deletedId) continue;
      if (cId > 0 && Number(otherMov.cId) !== cId) continue;
      if (!Array.isArray(otherMov.imputacionesAplicadas) || otherMov.imputacionesAplicadas.length === 0) {
        continue;
      }
      let amtRemoved = 0;
      const kept: AnyObj[] = [];
      for (const imp of otherMov.imputacionesAplicadas) {
        if (Number(imp?.movId || 0) === deletedId) {
          amtRemoved = round2(amtRemoved + round2(Number(imp?.amount || 0)));
        } else {
          kept.push(imp);
        }
      }
      if (amtRemoved > 0.009 || kept.length !== otherMov.imputacionesAplicadas.length) {
        otherMov.imputacionesAplicadas = kept;
        if (amtRemoved > 0.009) {
          const base = getMovBaseAmountServer(otherMov);
          const nextCanc = round2(Math.max(0, round2(Number(otherMov.canc || 0)) - amtRemoved));
          otherMov.canc = nextCanc;
          otherMov.pend = round2(Math.min(base, Math.max(0, base - nextCanc)));
        }
      }
    }
  }
}

function recomputeEntityCtaCteStats(db: AnyObj, cId: number) {
  const movs = (Array.isArray(db.movimientosCtaCte) ? db.movimientosCtaCte : []).filter(
    (m: AnyObj) => Number(m.cId) === cId && !m.anulado
  );
  let totalDebe = 0;
  let totalHaber = 0;
  let lastFecha = "";
  for (const m of movs) {
    totalDebe = round2(totalDebe + Number(m.d || 0));
    totalHaber = round2(totalHaber + Number(m.h || 0));
    if (m.f) lastFecha = String(m.f);
  }
  const ent = (db.clientes || []).find((c: AnyObj) => Number(c.id) === cId);
  if (ent) {
    ent.cantMovs = movs.length;
    ent.totalDebe = totalDebe;
    ent.totalHaber = totalHaber;
    ent.saldoActual = round2(totalDebe - totalHaber);
    ent.ultimoMovFecha = lastFecha;
  }
}

async function syncProveedoresToCatalog(tenant: ErpTenantRecord, clientes: AnyObj[], actor: string) {
  const list: AnyObj[] = [];
  for (const ent of clientes) {
    if (!ent.esProveedor || ent.bajaLogica) continue;
    const unifiedCode = Number(ent.codigo || ent.codigoProveedor || ent.id || 0);
    const pId = Number(ent.idProveedor || 1000 + unifiedCode);
    list.push({
      id: pId,
      codigo: unifiedCode,
      nombre: String(ent.nombre || ""),
      cuit: String(ent.nroDoc || ""),
      entityId: Number(ent.id || 0),
      esCliente: ent.esCliente !== false,
    });
  }
  list.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), "es"));
  await upsertCatalogDeltas(tenant, {
    upserts: [{ id: CATALOG_META_DELTA_ID, proveedores: list }],
    actor,
    action: "sync_proveedores",
  });
}

async function deductCatalogStockForCanje(
  tenant: ErpTenantRecord,
  itemsToDeduct: Array<{ artId: number; artCodigo: string; cantidad: number }>,
  actor: string,
  tag: string
): Promise<AnyObj[]> {
  if (!itemsToDeduct.length) return [];
  const catFallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
    .catalog_db as AnyObj;
  const [{ payload: rawCatDb }, deltas, pendingStockEvents] = await Promise.all([
    getTenantDoc<AnyObj>(tenant, "catalog_db", catFallback),
    listCatalogDeltas(tenant),
    listPendingPosEvents(tenant, "catalog"),
  ]);
  const catDb = applyPendingStockDeltas(
    applyCatalogDeltas(rawCatDb, deltas),
    pendingStockEvents,
    false,
    deltas
  );
  if (!catDb || !Array.isArray(catDb.articulos)) return [];

  const updatedArticles: AnyObj[] = [];
  const modifiedDeltaArts: AnyObj[] = [];
  for (const item of itemsToDeduct) {
    const tArtId = Number(item.artId || 0);
    const tCode = toUpperUtf8(item.artCodigo);
    const tQty = Number(item.cantidad || 1);
    if (tQty <= 0) continue;

    for (const aRef of catDb.articulos) {
      if (!aRef) continue;
      const aId = Number(aRef.id || 0);
      const aCode = toUpperUtf8(aRef.c);
      if ((tArtId > 0 && aId === tArtId) || (tArtId <= 0 && tCode && aCode === tCode)) {
        const prevSf = round2(aRef.sf ?? 0);
        const newSf = round2(prevSf - tQty);
        aRef.sf = newSf;
        aRef.sc = round2(newSf - Number(aRef.si || 0));
        modifiedDeltaArts.push({ id: aId, sf: aRef.sf, sc: aRef.sc });
        updatedArticles.push({
          id: aId,
          c: aCode,
          n: String(aRef.n || ""),
          stockAnterior: prevSf,
          sf: newSf,
          descontado: tQty,
        });
        break;
      }
    }
  }
  if (modifiedDeltaArts.length > 0) {
    await upsertCatalogDeltas(tenant, {
      upserts: modifiedDeltaArts,
      actor,
      action: tag,
    });
    const mlCanjeArtIds = modifiedDeltaArts
      .map((a) => Number(a.id || 0))
      .filter((n) => n > 0);
    if (mlCanjeArtIds.length > 0) {
      after(async () => {
        const { triggerMercadoLibreAutoSyncForArtIds } = await import(
          "../mercadolibre-service"
        );
        await triggerMercadoLibreAutoSyncForArtIds(tenant, mlCanjeArtIds, actor);
      });
    }
  }
  return updatedArticles;
}

export async function handleErpClientes(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const fallback = buildCleanTenantSeed({
    businessName: tenant.business_name,
    localidad: tenant.branding.localidad,
    provincia: tenant.branding.provincia,
    cp: tenant.branding.cp,
  }).docs.clientes_db as AnyObj;

  if (req.method === "GET") {
    const action = req.nextUrl.searchParams.get("action") || "all";
    const wantFresh =
      req.nextUrl.searchParams.get("fresh") === "1" ||
      req.nextUrl.searchParams.get("fresh") === "true";
    const acceptEnc = (req.headers.get("accept-encoding") || "").toLowerCase();
    const ifNoneMatch = (req.headers.get("if-none-match") || "").trim();

    if (action === "all") {
      const meta = await getTenantDocMeta(tenant, "clientes_db");
      const cliEtag = meta && meta.rev > 0 ? `"cli-r${meta.rev}"` : "";
      if (cliEtag && ifNoneMatch === cliEtag) {
        return new NextResponse(null, {
          status: 304,
          headers: {
            ETag: cliEtag,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      if (acceptEnc.includes("gzip") && !wantFresh) {
        const snap = await getTenantDocGzippedSnapshot(tenant, "clientes_db", fallback);
        return new NextResponse(new Uint8Array(snap.gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(snap.gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: `"cli-r${snap.rev}"`,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      const { payload: db, rev } = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallback, {
        bypassTrustWindow: wantFresh,
      });
      return jsonResponseMaybeGzip(req, db, {
        headers: { ETag: `"cli-r${rev}"` },
      });
    }

    const { payload: db } = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallback, {
      bypassTrustWindow: wantFresh,
    });

    if (action === "movimientos") {
      const targetId = Number(
        req.nextUrl.searchParams.get("id") || req.nextUrl.searchParams.get("cId") || 0
      );
      const origenFilter = (req.nextUrl.searchParams.get("origen") || "")
        .trim()
        .toUpperCase();
      const movs = (Array.isArray(db.movimientosCtaCte) ? db.movimientosCtaCte : [])
        .filter((m: AnyObj) => {
          if (!m || Number(m.cId) !== targetId) return false;
          const orig = String(m.origen || "VENTA").toUpperCase();
          if (origenFilter && origenFilter !== "TODOS" && orig !== origenFilter) {
            return false;
          }
          return true;
        })
        .map((m: AnyObj) => ({
          id: m.id ?? 0,
          cId: targetId,
          fecha: m.fi || m.f || "",
          f: m.f || "",
          fi: m.fi || "",
          tipo: m.tcn || "COMPROBANTE",
          tcn: m.tcn || "COMPROBANTE",
          tca: m.tca || "",
          l: m.l || "",
          numero: `${m.tca || ""} ${m.l || ""} ${m.n || ""}`.trim(),
          n: m.n || "",
          dh: Number(m.dh ?? -1),
          importe: round2(m.imp ?? Math.max(Number(m.d || 0), Number(m.h || 0))),
          d: round2(m.d || 0),
          h: round2(m.h || 0),
          canc: round2(m.canc || 0),
          pend: round2(m.pend || 0),
          s: round2(m.s || 0),
          obs: m.obs || "",
          origen: String(m.origen || "VENTA").toUpperCase(),
          esCompensacion: Boolean(m.esCompensacion || /COMPENSACI[ÓO]N/i.test(String(m.tcn || ""))),
          imputacionesCompensadas: Array.isArray(m.imputacionesCompensadas)
            ? m.imputacionesCompensadas
            : [],
          imputacionesAplicadas: Array.isArray(m.imputacionesAplicadas)
            ? m.imputacionesAplicadas
            : [],
        }));
      return NextResponse.json({ ok: true, movimientos: movs });
    }

    if (action === "web_orders") {
      const orders = Array.isArray(db.pedidosWeb) ? db.pedidosWeb : [];
      return NextResponse.json({
        ok: true,
        pedidosWeb: orders,
        total: orders.length,
        enviosConfig: normalizeShippingConfig(db.enviosConfig),
      });
    }

    if (action === "shipping_config") {
      const sipagoCfg = await resolveTenantSipagoConfig(tenant);
      return NextResponse.json({
        ok: true,
        enviosConfig: normalizeShippingConfig(db.enviosConfig),
        sipagoConfigured: Boolean(sipagoCfg.enabled),
        todayIso: getArDateParts().iso,
      });
    }

    if (action === "google_config") {
      return NextResponse.json({
        ok: true,
        googleClientId: String(db.googleOAuthConfig?.clientId || ""),
      });
    }

    return NextResponse.json({ ok: true });
  }

  if (req.method === "POST") {
    const payload = ((await req.json().catch(() => null)) || null) as AnyObj | null;
    if (!payload || typeof payload !== "object") {
      return NextResponse.json(
        { ok: false, message: "JSON inválido" },
        { status: 400 }
      );
    }

    const postAction = String(payload.action || "").trim();
    const actor = String(
      payload.usuario || payload.actor || req.headers.get("x-erp-user") || "sistema"
    );

    const isReadOnlyPostAction =
      postAction === "lookup_client_by_doc" ||
      postAction === "client_login" ||
      postAction === "get_referrer_info" ||
      postAction === "peek_soy_cajero_next_code" ||
      postAction === "get_soy_cajero_ticket" ||
      postAction === "list_soy_cajero_tickets" ||
      postAction === "get_client_portal_data" ||
      postAction === "get_convenio_negro11_admin";

    const docSnap = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallback, {
      bypassTrustWindow:
        !isReadOnlyPostAction ||
        postAction === "get_client_portal_data" ||
        postAction === "get_convenio_negro11_admin",
    });
    const initialRev = docSnap.rev;
    const rawLoadedDb = docSnap.payload;
    const db: AnyObj = isReadOnlyPostAction
      ? rawLoadedDb
      : {
          ...rawLoadedDb,
          clientes: Array.isArray(rawLoadedDb.clientes) ? [...rawLoadedDb.clientes] : [],
          movimientosCtaCte: Array.isArray(rawLoadedDb.movimientosCtaCte)
            ? [...rawLoadedDb.movimientosCtaCte]
            : [],
          movimientosFidelizacion: Array.isArray(rawLoadedDb.movimientosFidelizacion)
            ? [...rawLoadedDb.movimientosFidelizacion]
            : [],
          pedidosWeb: Array.isArray(rawLoadedDb.pedidosWeb) ? [...rawLoadedDb.pedidosWeb] : [],
          ticketsSoyCajero: Array.isArray(rawLoadedDb.ticketsSoyCajero)
            ? [...rawLoadedDb.ticketsSoyCajero]
            : Array.isArray(rawLoadedDb.soyCajeroTickets)
              ? [...rawLoadedDb.soyCajeroTickets]
              : [],
        };
    if (!Array.isArray(db.clientes)) db.clientes = [];
    if (!Array.isArray(db.movimientosCtaCte)) db.movimientosCtaCte = [];
    if (!Array.isArray(db.movimientosFidelizacion)) db.movimientosFidelizacion = [];
    if (!Array.isArray(db.pedidosWeb)) db.pedidosWeb = [];
    if (!Array.isArray(db.ticketsSoyCajero)) {
      db.ticketsSoyCajero = Array.isArray(db.soyCajeroTickets) ? [...db.soyCajeroTickets] : [];
    }
    const initialCtaCteLen = db.movimientosCtaCte.length;
    const initialFidLen = db.movimientosFidelizacion.length;

    const defaultLoc = toUpperUtf8(tenant.branding.localidad || (tenant.slug === "casanueva" ? "ALCIRA GIGENA" : "RÍO CUARTO"));
    const defaultProv = toUpperUtf8(tenant.branding.provincia || "CÓRDOBA");
    const defaultCp = String(tenant.branding.cp || (tenant.slug === "casanueva" ? "5813" : "5800"));

    const commit = async (tag: string, extra: AnyObj = {}) => {
      let targetDb = db;
      const isAppendOnlySafeTag =
        tag === "add_ctacte_movement" ||
        tag === "add_fidelizacion_points" ||
        tag === "redeem_fidelizacion_points" ||
        tag === "fidelizacion_sumar_puntos";

      // Protección anti lost-update entre instancias concurrentes (p. ej. Cta. Cte. + Fidelización o 2 cajas a la vez)
      if (isAppendOnlySafeTag) {
        try {
          const latestSnap = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallback, {
            bypassTrustWindow: true,
          });
          if (latestSnap.rev > initialRev && latestSnap.payload && latestSnap.payload !== db) {
            const freshDb = latestSnap.payload;
            if (!Array.isArray(freshDb.clientes)) freshDb.clientes = [];
            if (!Array.isArray(freshDb.movimientosCtaCte)) freshDb.movimientosCtaCte = [];
            if (!Array.isArray(freshDb.movimientosFidelizacion)) freshDb.movimientosFidelizacion = [];

            const touchedClientIds = new Set<number>();
            const addedCta = db.movimientosCtaCte.slice(initialCtaCteLen);
            let mergedPrimaryMov: AnyObj | null = null;
            if (addedCta.length > 0) {
              let maxId = freshDb.movimientosCtaCte.reduce(
                (mx: number, m: AnyObj) => Math.max(mx, Number(m?.id || 0)),
                0
              );
              for (const nm of addedCta) {
                const nmUid = String(nm?.uid || "").trim();
                const dup = freshDb.movimientosCtaCte.some((m: AnyObj) => {
                  if (nmUid && String(m?.uid || "").trim() === nmUid && Number(m?.cId) === Number(nm?.cId)) {
                    return true;
                  }
                  return (
                    Number(m?.cId) === Number(nm?.cId) &&
                    String(m?.n || "").trim().toUpperCase() === String(nm?.n || "").trim().toUpperCase() &&
                    String(m?.origen || "VENTA").trim().toUpperCase() === String(nm?.origen || "VENTA").trim().toUpperCase() &&
                    Math.abs(Number(m?.imp || 0) - Number(nm?.imp || 0)) < 0.01 &&
                    Math.abs(Date.parse(String(m?.createdAt || "")) - Date.parse(String(nm?.createdAt || ""))) <= 120_000
                  );
                });
                if (!dup) {
                  maxId += 1;
                  const nmImp = round2(Number(nm?.imp || 0));
                  const mergedMov: AnyObj = {
                    ...nm,
                    id: maxId,
                    canc: 0,
                    pend: nmImp,
                  };
                  delete mergedMov.imputacionesAplicadas;
                  const nmCid = Number(nm?.cId || 0);
                  if (nmCid > 0) {
                    const prevImps = Array.isArray(nm?.imputacionesAplicadas) ? nm.imputacionesAplicadas : [];
                    applyImputacionesOnAddMovement(
                      freshDb,
                      nmCid,
                      mergedMov,
                      prevImps,
                      Boolean(nm?.strictImputaciones)
                    );
                    touchedClientIds.add(nmCid);
                  }
                  freshDb.movimientosCtaCte.push(mergedMov);
                  if (!mergedPrimaryMov) mergedPrimaryMov = mergedMov;
                }
              }
            }

            const addedFid = db.movimientosFidelizacion.slice(initialFidLen);
            if (addedFid.length > 0) {
              let maxFidId = freshDb.movimientosFidelizacion.reduce(
                (mx: number, m: AnyObj) => Math.max(mx, Number(m?.id || 0)),
                0
              );
              for (const nf of addedFid) {
                const dup = freshDb.movimientosFidelizacion.some(
                  (m: AnyObj) =>
                    Number(m?.cId || m?.clienteId) === Number(nf?.cId || nf?.clienteId) &&
                    String(m?.comprobante || "").trim().toUpperCase() === String(nf?.comprobante || "").trim().toUpperCase() &&
                    String(m?.tipo || "").trim().toUpperCase() === String(nf?.tipo || "").trim().toUpperCase()
                );
                if (!dup) {
                  maxFidId += 1;
                  freshDb.movimientosFidelizacion.push({ ...nf, id: maxFidId });
                }
              }
            }

            for (const cid of touchedClientIds) {
              recomputeEntityCtaCteStats(freshDb, cid);
            }
            if (tag === "add_ctacte_movement" && mergedPrimaryMov) {
              const mCid = Number(mergedPrimaryMov.cId || 0);
              extra.movimiento = mergedPrimaryMov;
              extra.movement = mergedPrimaryMov;
              if (mCid > 0) {
                extra.client =
                  freshDb.clientes.find((c: AnyObj) => Number(c?.id) === mCid) || extra.client;
                extra.movimientos = freshDb.movimientosCtaCte.filter(
                  (m: AnyObj) => Number(m?.cId) === mCid
                );
              }
            }
            targetDb = freshDb;
          }
        } catch {
          // Si falla la lectura de control, guardar db actual
        }
      }

      targetDb.updatedAt = new Date().toISOString();
      targetDb.totalClientes = targetDb.clientes.length;
      targetDb.totalProveedores = targetDb.clientes.filter((c: AnyObj) => c.esProveedor && !c.bajaLogica).length;
      targetDb.totalMovimientosCtaCte = targetDb.movimientosCtaCte.length;
      targetDb.lastModifiedBy = actor;
      targetDb.lastAction = tag;

      const metaPatch: Record<string, unknown> = {
        updatedAt: targetDb.updatedAt,
        totalClientes: targetDb.totalClientes,
        totalProveedores: targetDb.totalProveedores,
        totalMovimientosCtaCte: targetDb.totalMovimientosCtaCte,
        lastModifiedBy: actor,
        lastAction: tag,
      };

      // Parches quirúrgicos en PostgreSQL (evita reenviar los 3,12 MB de movimientosCtaCte cuando no se tocaron)
      let partialPatch: Record<string, unknown> | null = null;
      if (
        tag === "create_web_order"
      ) {
        partialPatch = {
          ...metaPatch,
          pedidosWeb: targetDb.pedidosWeb,
          cumpleanosUsos: Array.isArray(targetDb.cumpleanosUsos) ? targetDb.cumpleanosUsos : [],
        };
      } else if (
        tag === "create_web_order_mp_preference" ||
        tag === "confirm_web_order_mp_payment" ||
        tag === "verify_web_order_mp_payment" ||
        tag === "create_web_order_sipago_checkout" ||
        tag === "confirm_web_order_sipago_payment" ||
        tag === "verify_web_order_sipago_payment" ||
        tag === "confirm_web_order_manual_payment" ||
        tag === "change_web_order_payment_method" ||
        tag === "mark_web_order_dispatched" ||
        tag === "update_web_order_status" ||
        tag === "assign_web_order_caja"
      ) {
        partialPatch = { ...metaPatch, pedidosWeb: targetDb.pedidosWeb };
      } else if (
        tag.startsWith("create_soy_cajero_ticket:") ||
        tag.startsWith("claim_soy_cajero_ticket:") ||
        tag.startsWith("cancel_soy_cajero_ticket:")
      ) {
        partialPatch = { ...metaPatch, ticketsSoyCajero: targetDb.ticketsSoyCajero };
      } else if (tag === "save_shipping_config") {
        partialPatch = { ...metaPatch, enviosConfig: targetDb.enviosConfig };
      } else if (tag === "save_fidelizacion_config") {
        partialPatch = { ...metaPatch, fidelizacionConfig: targetDb.fidelizacionConfig };
      } else if (tag === "save_cumpleanos_config") {
        partialPatch = { ...metaPatch, cumpleanosConfig: targetDb.cumpleanosConfig };
      } else if (tag === "ack_cumpleanos_daily_popup") {
        partialPatch = { ...metaPatch, cumpleanosPopupAck: targetDb.cumpleanosPopupAck };
      } else if (tag === "redeem_cumpleanos_descuento") {
        partialPatch = { ...metaPatch, cumpleanosUsos: targetDb.cumpleanosUsos };
      } else if (tag === "save_google_oauth_config") {
        partialPatch = { ...metaPatch, googleOAuthConfig: targetDb.googleOAuthConfig };
      } else if (
        tag === "execute_convenio_negro11_sorteo" ||
        tag === "mark_convenio_negro11_delivered"
      ) {
        partialPatch = {
          ...metaPatch,
          convenioNegro11: targetDb.convenioNegro11,
        };
      } else if (
        tag === "add_fidelizacion_points" ||
        tag === "deduct_fidelizacion_nc_points" ||
        tag === "deliver_fidelizacion_canje" ||
        tag === "redeem_fidelizacion_product" ||
        tag === "redeem_fidelizacion_cart" ||
        tag.startsWith("claim_pwa_install_bonus:") ||
        tag.startsWith("sync_bono_app_flag:") ||
        tag.startsWith("apply_referral_code:") ||
        tag === "client_google_auth"
      ) {
        partialPatch = {
          ...metaPatch,
          clientes: targetDb.clientes,
          movimientosFidelizacion: targetDb.movimientosFidelizacion,
          ...(targetDb.convenioNegro11 ? { convenioNegro11: targetDb.convenioNegro11 } : {}),
        };
      } else if (
        tag === "save_client" ||
        tag === "save_proveedor" ||
        tag === "register_budget_client" ||
        tag === "set_client_embajador"
      ) {
        partialPatch = {
          ...metaPatch,
          clientes: targetDb.clientes,
        };
      } else if (
        tag === "register_online_client"
      ) {
        partialPatch = {
          ...metaPatch,
          clientes: targetDb.clientes,
          movimientosFidelizacion: targetDb.movimientosFidelizacion,
          ...(targetDb.convenioNegro11 ? { convenioNegro11: targetDb.convenioNegro11 } : {}),
        };
      } else if (
        tag === "add_ctacte_movement"
      ) {
        partialPatch = {
          ...metaPatch,
          clientes: targetDb.clientes,
          movimientosCtaCte: targetDb.movimientosCtaCte,
        };
      } else if (
        tag === "update_client_profile" ||
        tag === "update_client_fidelizacion_contact" ||
        tag === "recover_client_password" ||
        tag.startsWith("send_whatsapp_twilio:") ||
        tag.startsWith("verify_whatsapp_otp:")
      ) {
        partialPatch = {
          ...metaPatch,
          clientes: targetDb.clientes,
          whatsappOtps: targetDb.whatsappOtps || {},
          fidelizacionConfig: targetDb.fidelizacionConfig || {},
        };
      }

      const saved = partialPatch
        ? await patchTenantDocKeys(tenant, "clientes_db", partialPatch, targetDb, actor, tag)
        : await putTenantDoc(tenant, "clientes_db", targetDb, actor, tag);
      return NextResponse.json({ ok: true, rev: saved.rev, ...extra });
    };

    if (postAction === "lookup_client_by_doc") {
      const targetKeys = extractDocKeys(payload.nroDoc || payload.documento);
      const email = toUpperUtf8(payload.email);
      const found = db.clientes.find((c: AnyObj) => {
        if (Number(c.codigo) === 1) return false;
        const cKeys = extractDocKeys(c.nroDoc);
        if (hasDocIntersection(targetKeys, cKeys)) return true;
        if (email && toUpperUtf8(c.email) === email) return true;
        return false;
      });
      return NextResponse.json({ ok: true, found: Boolean(found), client: found || null });
    }

    // Actualizar Mi Perfil o Contacto de Fidelización desde la App de Clientes
    if (
      postAction === "update_client_profile" ||
      postAction === "update_client_fidelizacion_contact"
    ) {
      const data =
        payload.profile && typeof payload.profile === "object"
          ? (payload.profile as AnyObj)
          : payload;
      const cId = Number(payload.cId ?? payload.id ?? data.id ?? 0);
      const clientIdx = db.clientes.findIndex(
        (c: AnyObj) => cId > 0 && Number(c.id || 0) === cId
      );
      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado en el padrón." },
          { status: 404 }
        );
      }

      const cliRef = db.clientes[clientIdx];
      const allowedUpper = [
        "nombre",
        "nombrePila",
        "apellido",
        "contacto",
        "calle",
        "numero",
        "piso",
        "depto",
        "dpto",
        "torre",
        "barrio",
        "pais",
        "localidad",
        "provincia",
        "cp",
        "celular",
        "telefono",
        "observacion",
        "razonSocial",
        "calleFiscal",
        "numeroFiscal",
        "pisoFiscal",
        "deptoFiscal",
        "dptoFiscal",
        "torreFiscal",
        "barrioFiscal",
        "paisFiscal",
        "provinciaFiscal",
        "localidadFiscal",
        "cpFiscal",
        "respIva",
        "tipoDoc",
        "nroDoc",
        "usuarioWeb",
        "canalFidelizacion",
      ];
      for (const field of allowedUpper) {
        if (Object.prototype.hasOwnProperty.call(data, field)) {
          const val = toUpperUtf8(data[field]);
          if (field === "nombre" && !val) continue;
          if (field === "nroDoc" && !val && postAction === "update_client_fidelizacion_contact") {
            continue;
          }
          cliRef[field] =
            field === "numero" || field === "numeroFiscal"
              ? sanitizeStreetNumber(val)
              : val;
        }
      }
      if (Object.prototype.hasOwnProperty.call(data, "email")) {
        cliRef.email = String(data.email ?? "").trim().toLowerCase();
      }
      if (Object.prototype.hasOwnProperty.call(data, "emailSecundario")) {
        cliRef.emailSecundario = String(data.emailSecundario ?? "").trim().toLowerCase();
      }
      if (cliRef.apellido && cliRef.nombrePila) {
        cliRef.nombre = `${cliRef.apellido}, ${cliRef.nombrePila}`;
      }
      if (Object.prototype.hasOwnProperty.call(data, "dpto")) {
        cliRef.depto = toUpperUtf8(data.dpto);
      }
      if (Object.prototype.hasOwnProperty.call(data, "depto")) {
        cliRef.dpto = toUpperUtf8(data.depto);
      }
      if (Object.prototype.hasOwnProperty.call(data, "dptoFiscal")) {
        cliRef.deptoFiscal = toUpperUtf8(data.dptoFiscal);
      }
      if (data.fotoUrl) {
        cliRef.fotoUrl = String(data.fotoUrl).trim();
      }
      if (data.whatsappRegistrado !== undefined) {
        cliRef.whatsappRegistrado = Boolean(data.whatsappRegistrado);
      }
      if (data.googleSub) {
        cliRef.googleSub = String(data.googleSub).trim();
      }
      if (data.claveWeb) {
        cliRef.claveWeb = String(data.claveWeb).trim();
      }
      if (Object.prototype.hasOwnProperty.call(data, "fechaNacimiento")) {
        const fnVal = String(data.fechaNacimiento || "").trim();
        if (fnVal) {
          const parsedFn = parseBirthDateYmd(fnVal);
          const todayArFn = todayArgentinaIsoDate();
          const normIso = parsedFn
            ? `${String(parsedFn.y).padStart(4, "0")}-${String(parsedFn.m).padStart(2, "0")}-${String(parsedFn.d).padStart(2, "0")}`
            : "";
          if (!parsedFn || normIso > todayArFn) {
            return NextResponse.json(
              { ok: false, message: "Ingresá una Fecha de Nacimiento válida." },
              { status: 400 }
            );
          }
          cliRef.fechaNacimiento = normIso;
        }
      }
      if (cliRef.nombre) {
        cliRef.razonSocial = cliRef.razonSocial || cliRef.nombre;
        cliRef.nombreFantasia = cliRef.nombre;
      }
      if (postAction === "update_client_profile") {
        applyCasaNuevaAutoMayoristaIfEligible(tenant, cliRef);
      }

      const updatedCumpleanosEstado = buildClientCumpleanosEstado({
        client: cliRef,
        config: db.cumpleanosConfig,
        usos: db.cumpleanosUsos,
        todayIso: todayArgentinaIsoDate(),
      });

      return commit(`${postAction}:${cId}`, {
        client: cliRef,
        cliente: cliRef,
        cumpleanosEstado: updatedCumpleanosEstado,
      });
    }

    // Baja definitiva / eliminación de cuenta solicitada por el propio cliente (Google Play / Ley 25.326)
    if (postAction === "delete_client_account") {
      const cId = Number(payload.cId ?? payload.id ?? 0);
      const emailIn = String(payload.email ?? "").trim().toLowerCase();
      const credRaw = String(
        payload.credential ?? payload.password ?? payload.clave ?? payload.dni ?? ""
      ).trim();
      const credUpper = toUpperUtf8(credRaw);
      const credDocKeys = extractDocKeys(credUpper);

      if (!emailIn || !emailIn.includes("@")) {
        return NextResponse.json(
          { ok: false, message: "Ingresá el correo electrónico asociado a tu cuenta." },
          { status: 400 }
        );
      }

      const clientIdx = db.clientes.findIndex((c: AnyObj) => {
        if (Number(c.codigo) === 1 || c.bajaLogica) return false;
        const cEmail = String(c.email ?? "").trim().toLowerCase();
        if (cId > 0) {
          return Number(c.id || 0) === cId && (cEmail === "" || cEmail === emailIn);
        }
        return cEmail === emailIn;
      });

      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "No encontramos una cuenta activa con ese correo electrónico." },
          { status: 404 }
        );
      }

      const cliRef = db.clientes[clientIdx];
      const storedPassRaw = String(cliRef.claveWeb ?? "").trim();
      const storedPassUpper = toUpperUtf8(storedPassRaw);
      const passMatch =
        storedPassRaw !== "" &&
        (credRaw === storedPassRaw || credUpper === storedPassUpper);
      const docMatch =
        credDocKeys.length > 0 &&
        hasDocIntersection(credDocKeys, extractDocKeys(cliRef.nroDoc));
      const googleSubMatch =
        cId > 0 &&
        Boolean(payload.googleSub) &&
        String(cliRef.googleSub ?? "").trim() !== "" &&
        String(payload.googleSub).trim() === String(cliRef.googleSub).trim();

      if (!passMatch && !docMatch && !googleSubMatch) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "La contraseña o DNI ingresado no coincide con tu cuenta. Verificá los datos e intentá nuevamente.",
          },
          { status: 401 }
        );
      }

      const saldoPendiente = round2(Number(cliRef.saldoActual) || 0);
      if (saldoPendiente > 0.01) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Tu cuenta registra un saldo pendiente en Cuenta Corriente. Regularizá el saldo antes de darla de baja.",
          },
          { status: 409 }
        );
      }

      const nowIso = new Date().toISOString();
      cliRef.bajaLogica = true;
      cliRef.bajaAppAt = nowIso;
      cliRef.claveWeb = "";
      cliRef.googleSub = "";
      cliRef.fotoUrl = "";
      cliRef.usuarioWeb = "";
      cliRef.email = "";
      cliRef.emailSecundario = "";
      cliRef.celular = "";
      cliRef.telefono = "";
      cliRef.fechaNacimiento = "";
      cliRef.observacion = `[BAJA APP ${nowIso.slice(0, 10)}] Eliminación solicitada por el usuario.`;

      return commit(`delete_client_account:${cliRef.id}`, {
        deleted: true,
        message: "Tu cuenta y datos personales de la App fueron eliminados correctamente.",
      });
    }

    if (
      postAction === "save_client" ||
      postAction === "save_proveedor" ||
      postAction === "register_online_client" ||
      postAction === "register_budget_client"
    ) {
      const incoming = (payload.client ||
        payload.cliente ||
        payload.proveedor ||
        payload) as AnyObj;
      const isProv = postAction === "save_proveedor" || Boolean(incoming.esProveedor);
      let id = Number(incoming.id || 0);
      let idx = db.clientes.findIndex((c: AnyObj) => id > 0 && Number(c.id) === id);
      const isNewOnlineReg = postAction === "register_online_client";
      const isBudgetClientReg = postAction === "register_budget_client";

      if (idx < 0 && (isNewOnlineReg || isBudgetClientReg)) {
        const docKeys = extractDocKeys(incoming.nroDoc || incoming.dni);
        if (docKeys.length > 0) {
          idx = db.clientes.findIndex(
            (c: AnyObj) =>
              Number(c.codigo) !== 1 &&
              Number(c.codigo) !== 2 &&
              hasDocIntersection(docKeys, extractDocKeys(c.nroDoc))
          );
          if (idx >= 0) id = Number(db.clientes[idx].id);
        }
      }

      const maxId = db.clientes.reduce(
        (mx: number, c: AnyObj) => Math.max(mx, Number(c.id || 0)),
        1
      );
      const maxCod = db.clientes.reduce(
        (mx: number, c: AnyObj) =>
          Math.max(mx, Number(c.codigo || 0), Number(c.codigoProveedor || 0)),
        1
      );

      const wasExisting = idx >= 0;
      if (id <= 0) id = maxId + 1;
      const prev = wasExisting ? db.clientes[idx] : {};
      const wasAlreadyAppUser =
        wasExisting &&
        (Number(prev.accesoWebHabilitado || 0) === 1 ||
          Boolean(String(prev.googleSub || "").trim()) ||
          Boolean(prev.bonoAppInstaladaOtorgado) ||
          Boolean(prev.convenioNegro11Otorgado) ||
          Boolean(prev.bonoReferidoBienvenidaOtorgado));
      const codigo = Number(incoming.codigo || prev.codigo || maxCod + 1);
      const nombre = toUpperUtf8(
        incoming.nombre ||
          (incoming.apellido && incoming.nombrePila
            ? `${incoming.apellido}, ${incoming.nombrePila}`
            : "") ||
          prev.nombre ||
          ""
      );

      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "El Nombre o Razón Social es obligatorio." },
          { status: 400 }
        );
      }

      if (isNewOnlineReg) {
        const rawRegFn = String(incoming.fechaNacimiento ?? prev.fechaNacimiento ?? "").trim();
        const parsedRegFn = parseBirthDateYmd(rawRegFn);
        const todayArReg = todayArgentinaIsoDate();
        const normRegFn = parsedRegFn
          ? `${String(parsedRegFn.y).padStart(4, "0")}-${String(parsedRegFn.m).padStart(2, "0")}-${String(parsedRegFn.d).padStart(2, "0")}`
          : "";
        if (!parsedRegFn || normRegFn > todayArReg) {
          return NextResponse.json(
            { ok: false, message: "La Fecha de Nacimiento es obligatoria y debe ser una fecha válida." },
            { status: 400 }
          );
        }
        incoming.fechaNacimiento = normRegFn;
      }

      if (isBudgetClientReg) {
        const rawBudgetFn = String(incoming.fechaNacimiento ?? "").trim();
        if (rawBudgetFn) {
          const parsedFn = parseBirthDateYmd(rawBudgetFn);
          const todayArReg = todayArgentinaIsoDate();
          const normFn = parsedFn
            ? `${String(parsedFn.y).padStart(4, "0")}-${String(parsedFn.m).padStart(2, "0")}-${String(parsedFn.d).padStart(2, "0")}`
            : "";
          if (!parsedFn || normFn > todayArReg) {
            return NextResponse.json(
              { ok: false, message: "Ingresá una Fecha de Nacimiento válida o dejala vacía." },
              { status: 400 }
            );
          }
          incoming.fechaNacimiento = normFn;
        }
      }

      const cleanNum = sanitizeStreetNumber(incoming.numero ?? prev.numero ?? "S/N");
      const cleanNumFiscal = sanitizeStreetNumber(
        incoming.numeroFiscal ?? prev.numeroFiscal ?? cleanNum
      );
      const { iso: todayIsoReg, fmt: todayFmt } = getArDateParts();

      let claveWeb = String(incoming.claveWeb ?? prev.claveWeb ?? "").trim();
      if (isNewOnlineReg && !claveWeb) {
        const dDigits = cleanDocDigits(incoming.nroDoc || prev.nroDoc);
        claveWeb =
          dDigits.length >= 4
            ? dDigits.slice(-4)
            : `CN${String(codigo).padStart(4, "0")}`;
      }

      const rawRespIva = toUpperUtf8(
        incoming.respIva || incoming.condicionIva || prev.respIva || prev.condicionIva || "CONSUMIDOR FINAL"
      );
      const resolvedIdRespIva =
        incoming.idRespIva !== undefined
          ? Number(incoming.idRespIva)
          : rawRespIva.includes("INSCRIPTO")
            ? 2
            : rawRespIva.includes("EXENTO")
              ? 4
              : rawRespIva.includes("MONOTRIBUTO")
                ? 5
                : Number(prev.idRespIva || 1);
      const rawTipoDoc = toUpperUtf8(incoming.tipoDoc || prev.tipoDoc || "CUIT");
      const resolvedIdTipoDoc =
        incoming.idTipoDoc !== undefined
          ? Number(incoming.idTipoDoc)
          : rawTipoDoc === "CUIT"
            ? 1
            : rawTipoDoc === "CUIL"
              ? 2
              : rawTipoDoc === "DNI"
                ? 6
                : Number(prev.idTipoDoc || 1);

      const merged: AnyObj = {
        ...prev,
        ...incoming,
        id,
        codigo,
        codigoProveedor: codigo,
        idProveedor: isProv
          ? Number(prev.idProveedor || 1000 + codigo)
          : Number(prev.idProveedor || 0),
        nombre,
        numero: cleanNum,
        numeroFiscal: cleanNumFiscal,
        razonSocial: toUpperUtf8(incoming.razonSocial || prev.razonSocial || nombre),
        nombreFantasia: toUpperUtf8(incoming.nombreFantasia || prev.nombreFantasia || nombre),
        pais: toUpperUtf8(incoming.pais || prev.pais || "ARGENTINA"),
        provincia: toUpperUtf8(incoming.provincia || prev.provincia || defaultProv),
        localidad: toUpperUtf8(incoming.localidad || prev.localidad || defaultLoc),
        cp: String(incoming.cp || prev.cp || defaultCp),
        paisFiscal: toUpperUtf8(incoming.paisFiscal || prev.paisFiscal || incoming.pais || prev.pais || "ARGENTINA"),
        provinciaFiscal: toUpperUtf8(incoming.provinciaFiscal || prev.provinciaFiscal || incoming.provincia || prev.provincia || defaultProv),
        localidadFiscal: toUpperUtf8(incoming.localidadFiscal || prev.localidadFiscal || incoming.localidad || prev.localidad || defaultLoc),
        cpFiscal: String(incoming.cpFiscal || prev.cpFiscal || incoming.cp || prev.cp || defaultCp),
        respIva: rawRespIva,
        condicionIva: rawRespIva,
        idRespIva: resolvedIdRespIva,
        tipoDoc: rawTipoDoc,
        idTipoDoc: resolvedIdTipoDoc,
        email: String(incoming.email ?? prev.email ?? "").trim().toLowerCase(),
        ...(incoming.emailSecundario !== undefined || prev.emailSecundario !== undefined
          ? {
              emailSecundario: String(
                incoming.emailSecundario ?? prev.emailSecundario ?? ""
              )
                .trim()
                .toLowerCase(),
            }
          : {}),
        listaPrecio: toUpperUtf8(incoming.listaPrecio || prev.listaPrecio || "MINORISTA"),
        esCliente:
          incoming.esCliente !== undefined
            ? Boolean(incoming.esCliente)
            : prev.esCliente ?? !isProv,
        esProveedor: isProv || Boolean(prev.esProveedor),
        estado: (
          isBudgetClientReg
            ? false
            : incoming.bajaLogica !== undefined
              ? Boolean(incoming.bajaLogica)
              : Boolean(prev.bajaLogica)
        )
          ? "B"
          : "A",
        bajaLogica: isBudgetClientReg
          ? 0
          : incoming.bajaLogica !== undefined
            ? incoming.bajaLogica
              ? 1
              : 0
            : Number(prev.bajaLogica || 0),
        fechaAlta: prev.fechaAlta || todayFmt,
        ...(isNewOnlineReg && !wasAlreadyAppUser
          ? { fechaAltaAppIso: prev.fechaAltaAppIso || todayIsoReg }
          : {}),
        ...(claveWeb && !isBudgetClientReg ? { claveWeb } : prev.claveWeb ? { claveWeb: prev.claveWeb } : {}),
        accesoWebHabilitado: isNewOnlineReg
          ? 1
          : isBudgetClientReg
            ? Number(prev.accesoWebHabilitado || 0)
            : Number(incoming.accesoWebHabilitado ?? prev.accesoWebHabilitado ?? 0),
        ...(isBudgetClientReg
          ? {
              origenRegistro: prev.origenRegistro || "WEB_PRESUPUESTO_FACTURACION",
              observacion:
                prev.observacion ||
                "ALTA WEB DE CLIENTE (PRESUPUESTO / FACTURACIÓN)",
            }
          : {}),
      };

      if (isNewOnlineReg) {
        if (wasExisting) {
          const prevWasMayorista =
            toUpperUtf8(prev.listaPrecio).includes("MAYORISTA") ||
            Number(prev.listaPrecioId) === 2 ||
            Number(prev.listaPrecios) === 2;
          if (prevWasMayorista) {
            merged.listaPrecios = 2;
            merged.listaPrecioId = 2;
            merged.listaPrecio = "MAYORISTA";
          }
        }
        applyCasaNuevaAutoMayoristaIfEligible(tenant, merged);
      }

      let targetIdx = idx;
      if (idx >= 0) {
        db.clientes[idx] = merged;
      } else {
        db.clientes.push(merged);
        targetIdx = db.clientes.length - 1;
      }

      let referralBonus: AnyObj = { granted: false };
      if (isNewOnlineReg) {
        const rawRef = String(
          incoming.codigoReferido ?? payload.codigoReferido ?? payload.refCode ?? ""
        ).trim();
        if (rawRef) {
          if (tenant.slug === "casanueva" && isConvenioNegro11Code(rawRef)) {
            referralBonus = processConvenioNegro11Bonus(tenant, db, targetIdx, rawRef, {
              isNewAppRegistration: !wasAlreadyAppUser,
              origen: merged.googleSub ? "GOOGLE_OAUTH" : "REGISTRO_APP",
            });
          } else {
            referralBonus = processReferralDualBonus(db, targetIdx, rawRef, tenant);
          }
        }
      }

      const provIdentityChanged =
        !wasExisting ||
        Boolean(prev.esProveedor) !== Boolean(merged.esProveedor) ||
        Boolean(prev.esCliente) !== Boolean(merged.esCliente) ||
        Boolean(prev.bajaLogica) !== Boolean(merged.bajaLogica) ||
        Number(prev.codigo || 0) !== Number(merged.codigo || 0) ||
        Number(prev.idProveedor || 0) !== Number(merged.idProveedor || 0) ||
        String(prev.nombre || "") !== String(merged.nombre || "") ||
        String(prev.nroDoc || "") !== String(merged.nroDoc || "");

      if (merged.esProveedor && provIdentityChanged) {
        await syncProveedoresToCatalog(tenant, db.clientes, actor);
      }

      const finalClient = db.clientes[targetIdx];
      return commit(postAction, {
        isNew: !wasExisting,
        referralBonus,
        client: finalClient,
        cliente: finalClient,
        proveedor: finalClient,
      });
    }

    if (postAction === "client_login") {
      const userOrDoc = toUpperUtf8(
        payload.username ?? payload.usuario ?? payload.email ?? ""
      );
      const pass = String(payload.password ?? payload.clave ?? "").trim();
      const passUpper = toUpperUtf8(pass);
      const inputDocKeys = extractDocKeys(userOrDoc);

      const cli = db.clientes.find((c: AnyObj) => {
        if (Number(c.codigo) === 1 || c.bajaLogica) return false;
        const uWeb = toUpperUtf8(c.usuarioWeb);
        const email = toUpperUtf8(c.email);
        const matchUser =
          (uWeb !== "" && uWeb === userOrDoc) ||
          (email !== "" && email === userOrDoc) ||
          hasDocIntersection(inputDocKeys, extractDocKeys(c.nroDoc));
        if (!matchUser) return false;
        const cPassRaw = String(c.claveWeb ?? "").trim();
        const cPassUpper = toUpperUtf8(cPassRaw);
        return (
          cPassUpper !== "" &&
          (cPassUpper === passUpper || cPassRaw === pass)
        );
      });

      if (!cli) {
        return NextResponse.json(
          { ok: false, message: "USUARIO O CONTRASEÑA DE CLIENTE INCORRECTOS." },
          { status: 401 }
        );
      }
      return NextResponse.json({ ok: true, client: cli, cliente: cli });
    }

    if (postAction === "recover_client_password") {
      const emailOrUser = toUpperUtf8(payload.email ?? payload.username ?? "");
      if (!emailOrUser) {
        return NextResponse.json(
          { ok: false, message: "Ingresá tu correo electrónico o DNI." },
          { status: 400 }
        );
      }
      const inputDocKeys = extractDocKeys(emailOrUser);
      const foundIdx = db.clientes.findIndex((c: AnyObj) => {
        if (Number(c.codigo) === 1 || c.bajaLogica) return false;
        const em = toUpperUtf8(c.email);
        const uWeb = toUpperUtf8(c.usuarioWeb);
        return (
          (em !== "" && em === emailOrUser) ||
          (uWeb !== "" && uWeb === emailOrUser) ||
          hasDocIntersection(inputDocKeys, extractDocKeys(c.nroDoc))
        );
      });

      if (foundIdx < 0) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "No encontramos una cuenta registrada con ese correo electrónico o DNI.",
          },
          { status: 404 }
        );
      }

      const cli = db.clientes[foundIdx];
      let claveActual = String(cli.claveWeb || "").trim();
      let stateChanged = false;
      if (!claveActual) {
        const docDigits = cleanDocDigits(cli.nroDoc);
        const codCli = Number(cli.codigo || cli.id || 1);
        claveActual =
          docDigits.length >= 4
            ? docDigits.slice(-4)
            : `CN${String(codCli).padStart(4, "0")}`;
        cli.claveWeb = claveActual;
        stateChanged = true;
      }
      if (!cli.usuarioWeb && cli.email) {
        const cleanEm = String(cli.email).trim().toLowerCase();
        cli.usuarioWeb = cleanEm.includes("@") ? cleanEm : toUpperUtf8(cleanEm);
        stateChanged = true;
      }

      const targetEmail = String(cli.email || "").trim().toLowerCase();
      const targetPhone = String(cli.celular || "").trim();
      const isGoogleAcc =
        Boolean(cli.googleSub) || toUpperUtf8(cli.origenRegistro) === "GOOGLE";

      if (stateChanged) {
        await commit("recover_client_password");
      }

      return NextResponse.json({
        ok: true,
        email: targetEmail,
        emailSent: false,
        isGoogleAcc,
        hasPhone: targetPhone !== "",
        message: targetEmail
          ? `Se procesó el recordatorio de acceso para ${targetEmail}.`
          : "Se verificó tu cuenta de cliente.",
      });
    }

    if (postAction === "client_google_auth") {
      const credential = String(payload.credential || "").trim();
      const googleProfile =
        payload.googleProfile && typeof payload.googleProfile === "object"
          ? (payload.googleProfile as AnyObj)
          : {};

      let emailRaw = String(googleProfile.email || "").trim();
      let nombreRaw = String(googleProfile.nombre || googleProfile.name || "").trim();
      let googleSub = String(googleProfile.sub || googleProfile.googleSub || "").trim();
      let picture = String(googleProfile.picture || "").trim();

      const jwtData = credential ? decodeGoogleJwtPayload(credential) : null;
      if (jwtData) {
        if (jwtData.email) emailRaw = String(jwtData.email).trim();
        if (jwtData.name) {
          nombreRaw = String(jwtData.name).trim();
        } else if (jwtData.given_name || jwtData.family_name) {
          nombreRaw = `${jwtData.given_name || ""} ${jwtData.family_name || ""}`.trim();
        }
        if (jwtData.sub) googleSub = String(jwtData.sub).trim();
        if (jwtData.picture) picture = String(jwtData.picture).trim();
      }

      const emailLower = emailRaw.trim().toLowerCase();
      const emailUpper = toUpperUtf8(emailRaw);
      let nombreUpper = toUpperUtf8(nombreRaw);
      const nroDocRaw = toUpperUtf8(googleProfile.nroDoc ?? payload.nroDoc ?? "");
      const tipoDocRaw = toUpperUtf8(googleProfile.tipoDoc ?? payload.tipoDoc ?? "DNI");
      const celularRaw = toUpperUtf8(googleProfile.celular ?? payload.celular ?? "");
      const calleRaw = toUpperUtf8(googleProfile.calle ?? payload.calle ?? "");
      const numeroRaw = toUpperUtf8(googleProfile.numero ?? payload.numero ?? "");
      const localidadRaw = toUpperUtf8(
        googleProfile.localidad ?? payload.localidad ?? defaultLoc
      );
      const provinciaRaw = toUpperUtf8(
        googleProfile.provincia ?? payload.provincia ?? defaultProv
      );
      const cpRaw = String(googleProfile.cp ?? payload.cp ?? defaultCp).trim();

      if (!emailUpper || !emailUpper.includes("@")) {
        return NextResponse.json(
          {
            ok: false,
            message: "NO SE RECIBIÓ UN CORREO ELECTRÓNICO DE GOOGLE VÁLIDO.",
          },
          { status: 400 }
        );
      }

      const incomingDocKeys = extractDocKeys(nroDocRaw);
      let foundIndex = -1;
      for (let idx = 0; idx < db.clientes.length; idx++) {
        const existing = db.clientes[idx];
        if (!existing || Number(existing.codigo) === 1) continue;
        const exSub = String(existing.googleSub || "").trim();
        const exEmail = toUpperUtf8(existing.email);
        const exEmailSec = toUpperUtf8(existing.emailSecundario);
        if (googleSub && exSub && exSub === googleSub) {
          foundIndex = idx;
          break;
        }
        if (
          exEmail &&
          (exEmail === emailUpper || (exEmailSec && exEmailSec === emailUpper))
        ) {
          foundIndex = idx;
          break;
        }
        if (
          incomingDocKeys.length > 0 &&
          hasDocIntersection(incomingDocKeys, extractDocKeys(existing.nroDoc))
        ) {
          foundIndex = idx;
          break;
        }
      }

      const reviewData = Boolean(payload.reviewData);
      const requireDniStep = Boolean(payload.requireDniStep);

      if (foundIndex >= 0) {
        const cli = db.clientes[foundIndex];
        if (googleSub) cli.googleSub = googleSub;
        if (picture) cli.fotoUrl = picture;
        if (!cli.email) cli.email = emailLower;
        if (celularRaw && !cli.celular) cli.celular = celularRaw;
        if (nroDocRaw && extractDocKeys(cli.nroDoc).length === 0) {
          cli.nroDoc = nroDocRaw;
          cli.tipoDoc = tipoDocRaw || "DNI";
        }
        if (!cli.usuarioWeb) {
          const baseUser = (emailUpper.split("@")[0] || "CLIENTE").replace(
            /[^A-Z0-9]/g,
            ""
          );
          cli.usuarioWeb = baseUser || `CLI${cli.codigo}`;
        }
        cli.accesoWebHabilitado = 1;
        applyCasaNuevaAutoMayoristaIfEligible(tenant, cli);

        return commit("client_google_auth", {
          isNew: false,
          client: cli,
          existingClient: cli,
          googleProfile: {
            email: emailLower,
            nombre: nombreUpper || cli.nombre || "",
            googleSub,
            picture: picture || cli.fotoUrl || "",
          },
        });
      }

      if ((requireDniStep || reviewData) && incomingDocKeys.length === 0) {
        return NextResponse.json({
          ok: true,
          needsRegistration: true,
          googleProfile: {
            email: emailLower,
            nombre: nombreUpper || emailUpper.split("@")[0],
            googleSub,
            picture,
          },
        });
      }

      if (!nombreUpper) {
        nombreUpper = toUpperUtf8(emailUpper.split("@")[0] || "CLIENTE GOOGLE");
      }

      const usedCodes = new Set<number>();
      const usedWebUsers = new Set<string>();
      let maxId = 0;
      for (const existing of db.clientes) {
        const eId = Number(existing?.id || 0);
        if (eId > maxId) maxId = eId;
        const eCod = Number(existing?.codigo || 0);
        if (eCod > 0) usedCodes.add(eCod);
        const eCodProv = Number(existing?.codigoProveedor || 0);
        if (eCodProv > 0) usedCodes.add(eCodProv);
        const u = toUpperUtf8(existing?.usuarioWeb);
        if (u) usedWebUsers.add(u);
      }

      let nextCodigo = 2;
      while (usedCodes.has(nextCodigo)) nextCodigo++;

      let baseUser = (emailUpper.split("@")[0] || "GOOGLE").replace(/[^A-Z0-9]/g, "");
      if (!baseUser) baseUser = `SOCIO${nextCodigo}`;
      let candidateUser = baseUser;
      let suffix = 1;
      while (usedWebUsers.has(candidateUser)) {
        candidateUser = `${baseUser}${suffix}`;
        suffix++;
      }

      let claveWeb = toUpperUtf8(googleProfile.claveWeb ?? payload.claveWeb ?? "");
      if (!claveWeb) {
        const docDigits = cleanDocDigits(nroDocRaw);
        claveWeb =
          docDigits.length >= 4
            ? docDigits.slice(-4)
            : `CN${String(nextCodigo).padStart(4, "0")}`;
      }

      const { iso: todayIsoGoogle, fmt: todayFmt } = getArDateParts();
      const cleanStreetNum = sanitizeStreetNumber(numeroRaw || "S/N");
      const newCli: AnyObj = {
        id: maxId + 1,
        codigo: nextCodigo,
        codigoProveedor: nextCodigo,
        esCliente: true,
        esProveedor: false,
        estado: "ACTIVO",
        bajaLogica: 0,
        accesoWebHabilitado: 1,
        fechaAlta: todayFmt,
        fechaAltaAppIso: todayIsoGoogle,
        nombre: nombreUpper,
        razonSocial: nombreUpper,
        nombreFantasia: nombreUpper,
        contacto: nombreUpper,
        calle: calleRaw || "S/D",
        numero: cleanStreetNum,
        barrio: "",
        pais: "ARGENTINA",
        provincia: provinciaRaw || defaultProv,
        localidad: localidadRaw || defaultLoc,
        cp: cpRaw || defaultCp,
        calleFiscal: calleRaw || "S/D",
        numeroFiscal: cleanStreetNum,
        barrioFiscal: "",
        paisFiscal: "ARGENTINA",
        provinciaFiscal: provinciaRaw || defaultProv,
        localidadFiscal: localidadRaw || defaultLoc,
        cpFiscal: cpRaw || defaultCp,
        celular: celularRaw,
        telefono: "",
        email: emailLower,
        respIva: "CONSUMIDOR FINAL",
        tipoDoc: tipoDocRaw || "DNI",
        nroDoc: nroDocRaw,
        regimenIibb: "NO INSCRIPTO",
        nroIibb: "",
        listaPrecio: "MINORISTA",
        listaPrecioId: 1,
        usuarioWeb: candidateUser,
        claveWeb,
        googleSub,
        fotoUrl: picture,
        origenRegistro: "GOOGLE",
        observacion: `ALTA ONLINE CON GOOGLE (${emailLower})`,
        cantMovs: 0,
        totalDebe: 0,
        totalHaber: 0,
        saldoActual: 0,
        ultimoMovFecha: "",
        puntosFidelizacion: 0,
        puntosAcumuladosHist: 0,
        puntosCanjeadosHist: 0,
        canalFidelizacion: "WHATSAPP",
      };
      applyCasaNuevaAutoMayoristaIfEligible(tenant, newCli);

      db.clientes.push(newCli);
      const newCliIdx = db.clientes.length - 1;
      const rawRefGoogle = String(
        googleProfile.codigoReferido ?? payload.codigoReferido ?? payload.refCode ?? ""
      ).trim();
      let referralBonusGoogle: AnyObj = { granted: false };
      if (rawRefGoogle) {
        if (tenant.slug === "casanueva" && isConvenioNegro11Code(rawRefGoogle)) {
          referralBonusGoogle = processConvenioNegro11Bonus(
            tenant,
            db,
            newCliIdx,
            rawRefGoogle,
            { isNewAppRegistration: true, origen: "GOOGLE_OAUTH" }
          );
        } else {
          referralBonusGoogle = processReferralDualBonus(db, newCliIdx, rawRefGoogle, tenant);
        }
      }

      return commit("client_google_auth", {
        isNew: true,
        referralBonus: referralBonusGoogle,
        client: db.clientes[newCliIdx],
      });
    }

    if (postAction === "add_ctacte_movement") {
      const movIn = (payload.movement || payload) as AnyObj;
      const cId = Number(payload.idCliente || payload.cId || payload.clienteId || movIn.cId || 0);
      const ent = db.clientes.find((c: AnyObj) => Number(c.id) === cId);
      if (!ent) {
        return NextResponse.json(
          { ok: false, message: "Titular no encontrado." },
          { status: 404 }
        );
      }
      const maxMovId = db.movimientosCtaCte.reduce(
        (mx: number, m: AnyObj) => Math.max(mx, Number(m.id || 0)),
        0
      );
      const imp = round2(movIn.imp ?? movIn.importe ?? payload.importe ?? payload.imp ?? 0);
      const isDebe =
        movIn.tipoMov === "DEBE" ||
        payload.tipoMov === "DEBE" ||
        Number(movIn.dh ?? payload.dh) === 1 ||
        Number(movIn.d ?? payload.d ?? 0) > 0;
      const { iso: todayIso, fmt: todayFmt } = getArDateParts();
      const fStr = String(movIn.f || movIn.fecha || payload.fecha || todayFmt);
      const fiStr = String(movIn.fi || movIn.fechaIso || payload.fechaIso || todayIso);
      const letraStr = String(movIn.l || movIn.letra || payload.letra || "B").trim().toUpperCase();
      const nroStr = String(movIn.n || movIn.numero || payload.numero || String(maxMovId + 1).padStart(8, "0")).trim().toUpperCase();
      const tcaStr = String(movIn.tca || payload.tca || (isDebe ? "FC" : "RC")).trim().toUpperCase();
      const origenStr = String(movIn.origen || payload.origen || (ent.esProveedor && !ent.esCliente ? "COMPRA" : "VENTA")).trim().toUpperCase();
      const dhVal = isDebe ? 1 : -1;
      const reqUid = String(movIn.uid || payload.uid || "").trim();

      if (reqUid) {
        const existingDupByUid = db.movimientosCtaCte.find(
          (m: AnyObj) =>
            Number(m.cId) === cId &&
            String(m.uid || "").trim() === reqUid
        );
        if (existingDupByUid) {
          const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === cId);
          return NextResponse.json({
            ok: true,
            movimiento: existingDupByUid,
            movement: existingDupByUid,
            client: ent,
            movimientos: clientMovs,
          });
        }
      } else if (/\d{4}-\d{6,8}/.test(nroStr) && imp > 0.009) {
        const nowMs = Date.now();
        const existingDup = db.movimientosCtaCte.find((m: AnyObj) => {
          if (
            Number(m.cId) !== cId ||
            Number(m.dh) !== dhVal ||
            String(m.origen || "VENTA").trim().toUpperCase() !== origenStr ||
            String(m.tca || "").trim().toUpperCase() !== tcaStr ||
            String(m.l || "B").trim().toUpperCase() !== letraStr ||
            String(m.n || "").trim().toUpperCase() !== nroStr ||
            String(m.fi || "").trim() !== fiStr ||
            Math.abs(Number(m.imp || 0) - imp) >= 0.01
          ) {
            return false;
          }
          const createdMs = Date.parse(String(m.createdAt || ""));
          if (!Number.isFinite(createdMs)) return false;
          return Math.abs(nowMs - createdMs) <= 120_000;
        });
        if (existingDup) {
          const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === cId);
          return NextResponse.json({
            ok: true,
            movimiento: existingDup,
            movement: existingDup,
            client: ent,
            movimientos: clientMovs,
          });
        }
      }

      const mov: AnyObj = {
        id: maxMovId + 1,
        cId,
        f: fStr,
        fi: fiStr,
        hora: String(movIn.hora || payload.hora || getArDateParts().hora).trim(),
        v: String(movIn.v || payload.v || ""),
        tc: Number(movIn.tc ?? payload.tc ?? (isDebe ? 20 : 21)),
        tcn: String(movIn.tcn || movIn.tipoComprobante || payload.tipoComprobante || (isDebe ? "FACTURA" : "RECIBO")),
        tca: tcaStr,
        l: letraStr,
        n: nroStr,
        dh: dhVal,
        imp,
        d: isDebe ? imp : 0,
        h: isDebe ? 0 : imp,
        canc: 0,
        pend: imp,
        obs: String(movIn.obs || movIn.observacion || payload.observacion || ""),
        origen: origenStr,
        ...(reqUid ? { uid: reqUid } : {}),
        ...(movIn.autoCompensarDebe || payload.autoCompensarDebe
          ? { autoCompensarDebe: true }
          : {}),
        ...(Array.isArray(movIn.items) ? { items: movIn.items } : {}),
        ...(Array.isArray(movIn.fcrItems) ? { fcrItems: movIn.fcrItems } : {}),
        ...(movIn.fcrModoIva === "neto" || movIn.fcrModoIva === "final"
          ? { fcrModoIva: movIn.fcrModoIva }
          : {}),
        createdAt: new Date().toISOString(),
        usuario: actor,
      };
      const rawImputaciones = Array.isArray(movIn.imputaciones)
        ? movIn.imputaciones
        : Array.isArray(payload.imputaciones)
        ? payload.imputaciones
        : [];
      const strictImputaciones = Boolean(
        movIn.strictImputaciones ?? payload.strictImputaciones ?? false
      );
      applyImputacionesOnAddMovement(db, cId, mov, rawImputaciones, strictImputaciones);

      db.movimientosCtaCte.push(mov);
      recomputeEntityCtaCteStats(db, cId);
      const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === cId);
      return commit("add_ctacte_movement", {
        movimiento: mov,
        movement: mov,
        client: ent,
        movimientos: clientMovs,
      });
    }

    if (postAction === "update_ctacte_movement") {
      const movIn = (payload.movement || payload) as AnyObj;
      const movId = Number(payload.movId || movIn.id || payload.id || 0);
      const newCid = Number(payload.idCliente || movIn.cId || payload.cId || 0);
      const oldCid = Number(payload.oldClientId || 0);
      const movIdx = db.movimientosCtaCte.findIndex((m: AnyObj) => Number(m.id) === movId);
      if (movIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Movimiento no encontrado para editar." },
          { status: 404 }
        );
      }
      const existing = db.movimientosCtaCte[movIdx];
      const targetCid = newCid > 0 ? newCid : Number(existing.cId || 0);
      const ent = db.clientes.find((c: AnyObj) => Number(c.id) === targetCid);
      if (!ent) {
        return NextResponse.json(
          { ok: false, message: "Titular no encontrado." },
          { status: 404 }
        );
      }
      const prevCid = oldCid > 0 ? oldCid : Number(existing.cId || 0);
      const imp = round2(movIn.imp ?? movIn.importe ?? existing.imp ?? 0);
      const isDebe = Number(movIn.dh ?? existing.dh ?? 1) === 1;
      const { iso: todayIso, fmt: todayFmt } = getArDateParts();
      const updatedMov: AnyObj = {
        ...existing,
        cId: targetCid,
        f: String(movIn.f || existing.f || todayFmt),
        fi: String(movIn.fi || existing.fi || todayIso),
        v: String(movIn.v ?? existing.v ?? ""),
        tc: Number(movIn.tc ?? existing.tc ?? (isDebe ? 20 : 21)),
        tcn: String(movIn.tcn || existing.tcn || "FACTURA"),
        tca: String(movIn.tca || existing.tca || "FC"),
        l: String(movIn.l || existing.l || "B"),
        n: String(movIn.n || existing.n || ""),
        dh: isDebe ? 1 : -1,
        imp,
        d: isDebe ? imp : 0,
        h: isDebe ? 0 : imp,
        pend: Math.max(0, round2(imp - Number(existing.canc || 0))),
        obs: String(movIn.obs ?? existing.obs ?? ""),
        origen: String(movIn.origen || existing.origen || "COMPRA"),
        ...(movIn.autoCompensarDebe || payload.autoCompensarDebe
          ? { autoCompensarDebe: true }
          : {}),
        ...(Array.isArray(movIn.items) ? { items: movIn.items } : {}),
        ...(Array.isArray(movIn.fcrItems) ? { fcrItems: movIn.fcrItems } : {}),
        ...(movIn.fcrModoIva === "neto" || movIn.fcrModoIva === "final"
          ? { fcrModoIva: movIn.fcrModoIva }
          : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      db.movimientosCtaCte[movIdx] = updatedMov;
      recomputeEntityCtaCteStats(db, targetCid);
      let oldClient: AnyObj | undefined;
      let oldMovimientos: AnyObj[] | undefined;
      if (prevCid > 0 && prevCid !== targetCid) {
        recomputeEntityCtaCteStats(db, prevCid);
        oldClient = db.clientes.find((c: AnyObj) => Number(c.id) === prevCid);
        oldMovimientos = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === prevCid);
      }
      const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === targetCid);
      return commit("update_ctacte_movement", {
        movimiento: updatedMov,
        movement: updatedMov,
        client: ent,
        movimientos: clientMovs,
        ...(oldClient ? { oldClient, oldMovimientos } : {}),
      });
    }

    if (postAction === "annul_ctacte_movement") {
      const movId = Number(payload.movId || payload.id || 0);
      const cId = Number(payload.cId || 0);
      const rawTca = String(payload.tca || "").trim().toUpperCase();
      const rawNumero = String(payload.numero || "")
        .trim()
        .toUpperCase()
        .replace(/^(?:GD|OP|RE|RC)\s*X?\s*/i, "")
        .trim();

      let mov = movId > 0
        ? db.movimientosCtaCte.find(
            (m: AnyObj) => Number(m.id) === movId && (!cId || Number(m.cId) === cId)
          )
        : undefined;

      if (!mov && rawNumero) {
        mov = db.movimientosCtaCte.find((m: AnyObj) => {
          if (!m || m.anulado) return false;
          if (cId && Number(m.cId) !== cId) return false;
          if (rawTca && String(m.tca || "").trim().toUpperCase() !== rawTca) return false;
          const mNum = String(m.n || m.numero || "")
            .trim()
            .toUpperCase()
            .replace(/^(?:GD|OP|RE|RC)\s*X?\s*/i, "")
            .trim();
          return mNum === rawNumero;
        });
      }

      if (!mov) {
        return NextResponse.json(
          { ok: false, message: "Movimiento no encontrado o ya anulado" },
          { status: 404 }
        );
      }
      const resolvedMovId = Number(mov.id || movId);
      restoreImputacionesOnDeleteMovement(db, mov);
      mov.anulado = true;
      const affectedCid = Number(mov.cId || 0);
      db.movimientosCtaCte = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.id) !== resolvedMovId);
      if (affectedCid > 0) recomputeEntityCtaCteStats(db, affectedCid);
      const updatedEnt = (db.clientes || []).find((c: AnyObj) => Number(c.id) === affectedCid) || null;
      const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === affectedCid);
      return commit("annul_ctacte_movement", { movId: resolvedMovId, client: updatedEnt, movimientos: clientMovs });
    }

    if (postAction === "delete_ctacte_recibo") {
      const movId = Number(payload.movId || payload.id || 0);
      const rawCid = Number(payload.cId || payload.clienteId || 0);
      const rawCliCod = String(payload.clienteCodigo || "").trim();
      const rawCliName = toUpperUtf8(payload.clienteNombre || payload.cliente || "");
      const rawNum = String(payload.numeroCompleto || payload.numero || "")
        .trim()
        .toUpperCase()
        .replace(/^RE\s*X\s*/i, "")
        .replace(/^RC\s*X\s*/i, "")
        .trim();
      const targetImp = round2(payload.importe || 0);

      let resolvedCid = rawCid;
      if (!resolvedCid && rawCliCod && rawCliCod !== "1" && rawCliCod !== "2") {
        const cliByCod = (db.clientes || []).find(
          (c: AnyObj) => String(c?.codigo || "") === rawCliCod
        );
        if (cliByCod) resolvedCid = Number(cliByCod.id || 0);
      }
      if (!resolvedCid && rawCliName) {
        const cliByName = (db.clientes || []).find(
          (c: AnyObj) => toUpperUtf8(c?.nombre || "") === rawCliName
        );
        if (cliByName) resolvedCid = Number(cliByName.id || 0);
      }

      const normMovNum = (m: AnyObj) =>
        String(m?.n || m?.numero || "")
          .trim()
          .toUpperCase()
          .replace(/^RE\s*X\s*/i, "")
          .replace(/^RC\s*X\s*/i, "")
          .trim();

      let targetMov: AnyObj | undefined;
      if (movId > 0) {
        targetMov = db.movimientosCtaCte.find(
          (m: AnyObj) => Number(m.id) === movId && (!resolvedCid || Number(m.cId) === resolvedCid)
        );
      }
      if (!targetMov && rawNum) {
        targetMov = db.movimientosCtaCte.find((m: AnyObj) => {
          if (!m || m.anulado) return false;
          if (resolvedCid && Number(m.cId) !== resolvedCid) return false;
          const isRecMov =
            Number(m.dh) === -1 &&
            (Number(m.tc) === 10 ||
              String(m.tca || "").toUpperCase() === "RE" ||
              String(m.tca || "").toUpperCase() === "RC" ||
              /recibo/i.test(String(m.tcn || "")));
          if (!isRecMov) return false;
          if (normMovNum(m) !== rawNum) return false;
          if (targetImp > 0.009 && Math.abs(Number(m.imp || m.h || 0) - targetImp) > 0.05) {
            return false;
          }
          return true;
        });
      }
      if (!targetMov && rawNum) {
        // Segundo intento sin restringir importe en caso de redondeo o edición previa
        targetMov = db.movimientosCtaCte.find((m: AnyObj) => {
          if (!m || m.anulado) return false;
          if (resolvedCid && Number(m.cId) !== resolvedCid) return false;
          const isRecMov =
            Number(m.dh) === -1 &&
            (Number(m.tc) === 10 ||
              String(m.tca || "").toUpperCase() === "RE" ||
              String(m.tca || "").toUpperCase() === "RC" ||
              /recibo/i.test(String(m.tcn || "")));
          return isRecMov && normMovNum(m) === rawNum;
        });
      }

      if (!targetMov) {
        return NextResponse.json({
          ok: true,
          notFoundInCtaCte: true,
          cId: resolvedCid || null,
        });
      }

      const affectedCid = Number(targetMov.cId || resolvedCid || 0);
      const deletedId = Number(targetMov.id || 0);
      restoreImputacionesOnDeleteMovement(db, targetMov);
      db.movimientosCtaCte = db.movimientosCtaCte.filter(
        (m: AnyObj) => Number(m.id) !== deletedId
      );
      if (affectedCid > 0) {
        recomputeEntityCtaCteStats(db, affectedCid);
      }
      const updatedClient =
        (db.clientes || []).find((c: AnyObj) => Number(c.id) === affectedCid) || null;
      const clientMovs = db.movimientosCtaCte.filter(
        (m: AnyObj) => Number(m.cId) === affectedCid
      );
      return commit("delete_ctacte_recibo", {
        deletedMovId: deletedId,
        cId: affectedCid,
        client: updatedClient,
        movimientos: clientMovs,
      });
    }

    if (postAction === "delete_ctacte_orden_pago") {
      const movId = Number(payload.movId || payload.id || 0);
      const rawCid = Number(payload.cId || payload.proveedorId || payload.clienteId || 0);
      const rawName = toUpperUtf8(
        payload.terceroNombre || payload.beneficiario || payload.proveedorNombre || ""
      );
      const rawNum = String(payload.numeroCompleto || payload.numero || "")
        .trim()
        .toUpperCase()
        .replace(/^OP\s*X?\s*/i, "")
        .trim();
      const targetImp = round2(payload.importe || 0);

      const tokenizeName = (s: string) =>
        toUpperUtf8(s)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^A-Z0-9\s]/g, " ")
          .split(/\s+/)
          .filter(Boolean)
          .sort()
          .join(" ");

      let resolvedCid = rawCid;
      if (!resolvedCid && rawName) {
        const targetTok = tokenizeName(rawName);
        const cliByName = (db.clientes || []).find((c: AnyObj) => {
          const n = toUpperUtf8(c?.nombre || "");
          return n === rawName || (targetTok && tokenizeName(n) === targetTok);
        });
        if (cliByName) resolvedCid = Number(cliByName.id || 0);
      }

      const normOpNum = (m: AnyObj) =>
        String(m?.n || m?.numero || "")
          .trim()
          .toUpperCase()
          .replace(/^OP\s*X?\s*/i, "")
          .trim();

      const isOpMovement = (m: AnyObj) =>
        String(m?.tca || "").toUpperCase() === "OP" ||
        Number(m?.tc) === 11 ||
        /orden\s+de\s+pago/i.test(String(m?.tcn || ""));

      let targetMov: AnyObj | undefined;
      if (movId > 0) {
        targetMov = db.movimientosCtaCte.find(
          (m: AnyObj) =>
            Number(m.id) === movId && (!resolvedCid || Number(m.cId) === resolvedCid)
        );
      }
      if (!targetMov && rawNum) {
        targetMov = db.movimientosCtaCte.find((m: AnyObj) => {
          if (!m || m.anulado || !isOpMovement(m)) return false;
          if (resolvedCid && Number(m.cId) !== resolvedCid) return false;
          if (normOpNum(m) !== rawNum) return false;
          if (
            targetImp > 0.009 &&
            Math.abs(Number(m.imp || m.d || m.h || 0) - targetImp) > 0.05
          ) {
            return false;
          }
          return true;
        });
      }
      if (!targetMov && rawNum) {
        targetMov = db.movimientosCtaCte.find((m: AnyObj) => {
          if (!m || m.anulado || !isOpMovement(m)) return false;
          if (resolvedCid && Number(m.cId) !== resolvedCid) return false;
          return normOpNum(m) === rawNum;
        });
      }

      if (!targetMov) {
        return NextResponse.json({
          ok: true,
          notFoundInCtaCte: true,
          cId: resolvedCid || null,
        });
      }

      const affectedCid = Number(targetMov.cId || resolvedCid || 0);
      const deletedId = Number(targetMov.id || 0);
      restoreImputacionesOnDeleteMovement(db, targetMov);
      db.movimientosCtaCte = db.movimientosCtaCte.filter(
        (m: AnyObj) => Number(m.id) !== deletedId
      );
      if (affectedCid > 0) {
        recomputeEntityCtaCteStats(db, affectedCid);
      }
      const updatedClient =
        (db.clientes || []).find((c: AnyObj) => Number(c.id) === affectedCid) || null;
      const clientMovs = db.movimientosCtaCte.filter(
        (m: AnyObj) => Number(m.cId) === affectedCid
      );
      return commit("delete_ctacte_orden_pago", {
        deletedMovId: deletedId,
        cId: affectedCid,
        client: updatedClient,
        movimientos: clientMovs,
      });
    }

    if (
      postAction === "impute_existing_credits" ||
      postAction === "compensar_saldos_ctacte"
    ) {
      const cId = Number(payload.cId || payload.idCliente || payload.clienteId || 0);
      const ent = (db.clientes || []).find((c: AnyObj) => Number(c.id) === cId);
      if (!ent) {
        return NextResponse.json(
          { ok: false, message: "Titular no encontrado para compensar saldos." },
          { status: 404 }
        );
      }

      const creditMovId = Number(payload.creditMovId || 0);
      const debitMovId = Number(payload.debitMovId || 0);
      const requestedMonto = round2(Math.max(0, Number(payload.montoCompensar || 0)));
      const userObs = String(payload.obs || "").trim();

      const allMovs = sortMovsOldestFirst(
        (Array.isArray(db.movimientosCtaCte) ? db.movimientosCtaCte : []).filter(
          (m: AnyObj) => m && !m.anulado && Number(m.cId) === cId && !isMovCompensacionServer(m)
        )
      );

      // Normalizar pendientes abiertos (incluyendo facturas de compra históricas sin pend explícito)
      for (const m of allMovs) {
        const base = getMovBaseAmountServer(m);
        if (base <= 0.009) continue;
        const openP = getMovOpenPendingServer(m);
        m.pend = openP;
        m.canc = round2(Math.max(0, base - openP));
      }

      // Reconstruir pendientes implícitos si el saldo neto difiere de la suma de pendientes explícitos
      recomputeEntityCtaCteStats(db, cId);
      const saldoEnt = round2(Number(ent.saldoActual) || 0);
      const sumPendDebeInit = round2(
        allMovs.reduce((acc, m) => acc + (Number(m.d || 0) > 0.009 ? Number(m.pend || 0) : 0), 0)
      );
      const sumPendHaberInit = round2(
        allMovs.reduce((acc, m) => acc + (Number(m.h || 0) > 0.009 ? Number(m.pend || 0) : 0), 0)
      );
      const expectedOpenDebe = round2(saldoEnt + sumPendHaberInit);
      if (expectedOpenDebe > sumPendDebeInit + 0.05) {
        let rem = round2(expectedOpenDebe - sumPendDebeInit);
        for (let i = allMovs.length - 1; i >= 0 && rem > 0.009; i--) {
          const m = allMovs[i];
          const base = Number(m.d || 0);
          if (base > 0.009) {
            const room = round2(Math.max(0, base - Number(m.pend || 0)));
            if (room > 0.009) {
              const add = round2(Math.min(room, rem));
              m.pend = round2(Number(m.pend || 0) + add);
              m.canc = round2(Math.max(0, base - m.pend));
              rem = round2(rem - add);
            }
          }
        }
      }
      const sumPendDebeNow = round2(
        allMovs.reduce((acc, m) => acc + (Number(m.d || 0) > 0.009 ? Number(m.pend || 0) : 0), 0)
      );
      const expectedOpenHaber = round2(-saldoEnt + sumPendDebeNow);
      if (expectedOpenHaber > sumPendHaberInit + 0.05) {
        let rem = round2(expectedOpenHaber - sumPendHaberInit);
        for (let i = allMovs.length - 1; i >= 0 && rem > 0.009; i--) {
          const m = allMovs[i];
          const base = Number(m.h || 0);
          if (base > 0.009) {
            const room = round2(Math.max(0, base - Number(m.pend || 0)));
            if (room > 0.009) {
              const add = round2(Math.min(room, rem));
              m.pend = round2(Number(m.pend || 0) + add);
              m.canc = round2(Math.max(0, base - m.pend));
              rem = round2(rem - add);
            }
          }
        }
      }

      const openDebits = allMovs.filter(
        (m: AnyObj) =>
          Number(m.d || 0) > 0.009 &&
          Number(m.pend || 0) > 0.009 &&
          (!debitMovId || Number(m.id) === debitMovId)
      );
      const openCredits = allMovs.filter(
        (m: AnyObj) =>
          Number(m.h || 0) > 0.009 &&
          Number(m.pend || 0) > 0.009 &&
          (!creditMovId || Number(m.id) === creditMovId)
      );

      const totalOpenDebe = round2(openDebits.reduce((acc, m) => acc + Number(m.pend || 0), 0));
      const totalOpenHaber = round2(openCredits.reduce((acc, m) => acc + Number(m.pend || 0), 0));
      const maxCompensable = round2(Math.min(totalOpenDebe, totalOpenHaber));
      const capAmount =
        requestedMonto > 0.009 ? round2(Math.min(maxCompensable, requestedMonto)) : maxCompensable;

      if (capAmount <= 0.009) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "No hay saldos abiertos en Debe y Haber disponibles para compensar en este titular.",
          },
          { status: 400 }
        );
      }

      let remainingBudget = capAmount;
      let totalCompensado = 0;
      const imputaciones: AnyObj[] = [];

      const pairMovs = (dMov: AnyObj, hMov: AnyObj, maxPairAmt?: number) => {
        if (remainingBudget <= 0.009) return;
        const dPend = round2(Math.max(0, Number(dMov.pend || 0)));
        const hPend = round2(Math.max(0, Number(hMov.pend || 0)));
        if (dPend <= 0.009 || hPend <= 0.009) return;
        let amt = round2(Math.min(dPend, hPend, remainingBudget));
        if (maxPairAmt !== undefined && maxPairAmt > 0.009) {
          amt = round2(Math.min(amt, maxPairAmt));
        }
        if (amt <= 0.009) return;

        const dBase = getMovBaseAmountServer(dMov);
        const hBase = getMovBaseAmountServer(hMov);
        dMov.canc = round2(Math.min(dBase, round2(Number(dMov.canc || 0)) + amt));
        dMov.pend = round2(Math.max(0, dBase - dMov.canc));
        hMov.canc = round2(Math.min(hBase, round2(Number(hMov.canc || 0)) + amt));
        hMov.pend = round2(Math.max(0, hBase - hMov.canc));

        remainingBudget = round2(Math.max(0, remainingBudget - amt));
        totalCompensado = round2(totalCompensado + amt);
        imputaciones.push({
          debeMovId: Number(dMov.id || 0),
          debeTipo: String(dMov.tcn || "FACTURA"),
          debeComp: formatMovComprobanteLabel(dMov),
          debeFecha: String(dMov.f || dMov.fi || ""),
          haberMovId: Number(hMov.id || 0),
          haberTipo: String(hMov.tcn || "COMPROBANTE"),
          haberComp: formatMovComprobanteLabel(hMov),
          haberFecha: String(hMov.f || hMov.fi || ""),
          monto: amt,
        });
      };

      // 1) Primero respetar imputaciones explícitas mencionadas en `obs` (IMPUTADO A: XXXX-XXXXXXXX)
      //    para recibos emitidos previamente antes de la corrección de add_ctacte_movement
      for (const hMov of openCredits) {
        if (remainingBudget <= 0.009) break;
        const obsStr = String(hMov.obs || "");
        const impMatch = obsStr.match(/IMPUTADO A:\s*([^·]+)/i);
        if (!impMatch) continue;
        const mentionedNums = Array.from(impMatch[1].matchAll(/\d{4}-\d{6,8}/g)).map((m) =>
          m[0].toUpperCase()
        );
        for (const numToken of mentionedNums) {
          if (remainingBudget <= 0.009 || Number(hMov.pend || 0) <= 0.009) break;
          const dMatch = openDebits.find(
            (d) =>
              Number(d.pend || 0) > 0.009 &&
              String(d.n || "").trim().toUpperCase().includes(numToken)
          );
          if (dMatch) {
            pairMovs(dMatch, hMov);
          }
        }
      }

      // 2) Imputar el resto estrictamente FIFO (de la deuda más vieja a la más nueva)
      for (const hMov of openCredits) {
        if (remainingBudget <= 0.009) break;
        for (const dMov of openDebits) {
          if (remainingBudget <= 0.009 || Number(hMov.pend || 0) <= 0.009) break;
          if (Number(dMov.pend || 0) <= 0.009) continue;
          pairMovs(dMov, hMov);
        }
      }

      const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
      const maxMovId = db.movimientosCtaCte.reduce(
        (mx: number, m: AnyObj) => Math.max(mx, Number(m.id || 0)),
        0
      );
      const compCount = db.movimientosCtaCte.filter((m: AnyObj) => isMovCompensacionServer(m)).length;
      const nroCompStr = `0099-${String(compCount + 1).padStart(8, "0")}`;
      const isCobroDir = totalOpenDebe >= totalOpenHaber;
      const tipoCompRecibo = isCobroDir
        ? "RECIBO DE COBRO POR COMPENSACIÓN DE SALDOS"
        : "RECIBO DE PAGO POR COMPENSACIÓN DE SALDOS";
      const obsFinal =
        userObs ||
        `COMPENSACIÓN DE SALDOS CLIENTE ↔ PROVEEDOR (${imputaciones.length} imputación/es · $ ${totalCompensado.toFixed(2)})`;

      const compMov: AnyObj = {
        id: maxMovId + 1,
        cId,
        f: todayFmt,
        fi: todayIso,
        v: todayFmt,
        hora,
        tc: 99,
        tcn: tipoCompRecibo,
        tca: "RC",
        l: "X",
        n: nroCompStr,
        dh: isCobroDir ? -1 : 1,
        imp: totalCompensado,
        d: 0,
        h: 0,
        canc: totalCompensado,
        pend: 0,
        obs: obsFinal,
        origen: isCobroDir ? "VENTA" : "COMPRA",
        esCompensacion: true,
        imputacionesCompensadas: imputaciones,
        createdAt: new Date().toISOString(),
        usuario: actor,
      };
      db.movimientosCtaCte.push(compMov);

      recomputeEntityCtaCteStats(db, cId);
      const saldoNetoResultante = round2(Number(ent.saldoActual) || 0);
      const clientMovs = db.movimientosCtaCte.filter((m: AnyObj) => Number(m.cId) === cId);

      const compensacionReceipt = {
        id: compMov.id,
        clientId: cId,
        clienteNombre: ent.razonSocial || ent.nombre || "",
        clienteDoc: ent.nroDoc || "",
        numero: nroCompStr,
        comprobante: `RC X ${nroCompStr}`,
        fecha: todayFmt,
        hora,
        tipoComp: tipoCompRecibo,
        subtipoRecibo: isCobroDir ? "COBRO" : "PAGO",
        montoCompensado: totalCompensado,
        saldoNetoResultante,
        obs: obsFinal,
        imputaciones,
      };

      return commit(postAction, {
        montoCompensado: totalCompensado,
        imputaciones,
        compensacionReceipt,
        client: ent,
        movimientos: clientMovs,
      });
    }

    if (postAction === "unify_clientes_proveedores_codes") {
      if (payload.cId) recomputeEntityCtaCteStats(db, Number(payload.cId));
      return commit(postAction, {});
    }

    if (postAction === "create_web_order") {
      const orderIn = (payload.order || payload.pedido || payload) as AnyObj;
      let maxOrderNum = 0;
      for (const existing of db.pedidosWeb) {
        const n = Math.max(Number(existing?.nroPedido || 0), Number(existing?.id || 0));
        if (n > maxOrderNum) maxOrderNum = n;
      }
      const nextNum = maxOrderNum + 1;
      const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();

      const rawClientId = Number(orderIn.cId ?? orderIn.clienteId ?? orderIn.clId ?? 0);
      const rawClientCode = String(orderIn.clienteCodigo ?? orderIn.clCod ?? "").trim();
      const matchedCli =
        (rawClientId > 0
          ? db.clientes.find((c: AnyObj) => Number(c?.id || 0) === rawClientId)
          : null) ||
        (rawClientCode
          ? db.clientes.find((c: AnyObj) => String(c?.codigo || "") === rawClientCode)
          : null);

      const resolvedCid = Number(matchedCli?.id ?? rawClientId ?? 0);
      const resolvedCliCode = String(matchedCli?.codigo ?? rawClientCode ?? "");
      const resolvedCliName =
        String(orderIn.clNo || orderIn.clienteNombre || matchedCli?.nombre || "CLIENTE WEB").trim();
      const resolvedCliTel = String(
        orderIn.clienteTel || orderIn.clTel || matchedCli?.celular || matchedCli?.telefono || ""
      ).trim();
      const cliDefaultAddr = matchedCli
        ? [
            [matchedCli.calle, matchedCli.numero].filter(Boolean).join(" ").trim(),
            matchedCli.barrio ? `B° ${matchedCli.barrio}` : "",
            matchedCli.localidad || "",
          ]
            .filter(Boolean)
            .join(", ")
        : "";

      const rawModalidad = toUpperUtf8(orderIn.modalidadEntrega || orderIn.tipoEntrega || "RETIRO_TIENDA");
      const modalidadEntrega =
        rawModalidad === "ENVIO_DOMICILIO" || rawModalidad === "ENVIO" || rawModalidad === "DOMICILIO"
          ? "ENVIO_DOMICILIO"
          : "RETIRO_TIENDA";
      const direccionEntrega =
        modalidadEntrega === "ENVIO_DOMICILIO"
          ? String(orderIn.direccionEntrega || orderIn.domicilioEntrega || cliDefaultAddr || "").trim()
          : "";

      const rawFormaPago = toUpperUtf8(orderIn.formaPago || orderIn.medioPagoCode || "EFECTIVO");
      const FORMA_PAGO_LABELS: Record<string, string> = {
        EFECTIVO: "Efectivo",
        TARJETA: "Tarjeta (Débito / Crédito)",
        SIPAGO: "SiPago (Tarjeta Débito / Crédito Online)",
        MERCADO_PAGO: "Mercado Pago / QR / Plataforma Online",
        TRANSFERENCIA: "Transferencia Bancaria",
        CUENTA_CORRIENTE: "Cuenta Corriente",
      };
      const formaPago = FORMA_PAGO_LABELS[rawFormaPago] ? rawFormaPago : "EFECTIVO";
      if (formaPago === "CUENTA_CORRIENTE") {
        const cliCod = String(matchedCli?.codigo ?? resolvedCliCode ?? "").trim();
        const cliHasCtaCte = Boolean(
          matchedCli &&
            cliCod !== "1" &&
            cliCod !== "2" &&
            (matchedCli.habilitarCtaCte === true ||
              Number(matchedCli.habilitaCtaCte || 0) === 1 ||
              matchedCli.ctaCteHabilitada === true)
        );
        if (!cliHasCtaCte) {
          return NextResponse.json(
            {
              ok: false,
              message:
                "Tu cuenta no tiene habilitada la modalidad de pago en Cuenta Corriente. Seleccioná otra forma de pago.",
            },
            { status: 400 }
          );
        }
      }
      const plataformaPago = String(
        orderIn.plataformaPago ||
          (formaPago === "MERCADO_PAGO"
            ? "Mercado Pago"
            : formaPago === "SIPAGO"
              ? "SiPago"
              : "")
      ).trim();
      const formaPagoLabel =
        String(orderIn.formaPagoLabel || orderIn.medioPago || FORMA_PAGO_LABELS[formaPago] || "A coordinar").trim();
      const estadoPago = toUpperUtf8(orderIn.estadoPago || "PENDIENTE") || "PENDIENTE";
      const orderNumFormatted = `WEB-${String(nextNum).padStart(5, "0")}`;
      const itemsRawArr = Array.isArray(orderIn.items) ? orderIn.items : [];
      const subtotalProductos = round2(
        orderIn.subtotalProductos ??
          (itemsRawArr.length > 0
            ? itemsRawArr.reduce(
                (acc: number, it: AnyObj) =>
                  acc +
                  Number(
                    it?.sub ??
                      it?.subtotal ??
                      Number(it?.qty ?? it?.q ?? it?.cantidad ?? 1) *
                        Number(it?.pu ?? it?.p ?? it?.precioFinal ?? 0)
                  ),
                0
              )
            : Number(orderIn.total || 0))
      );
      const shippingQuote = calculateShippingQuoteServer(
        db.enviosConfig,
        subtotalProductos,
        modalidadEntrega,
        todayIso
      );

      let escalaMontoEtiqueta = "";
      let escalaMontoPorcentaje = 0;
      let escalaMontoAjuste = 0;
      try {
        const { payload: ofertasDoc } = await getTenantDoc<AnyObj>(tenant, "ofertas_db", {});
        const esc = ofertasDoc?.escalaMonto;
        if (esc && esc.activa && Array.isArray(esc.tramos) && esc.tramos.length > 0 && subtotalProductos > 0) {
          const sortedTramos = [...esc.tramos].sort(
            (a: AnyObj, b: AnyObj) => (Number(a?.montoDesde) || 0) - (Number(b?.montoDesde) || 0)
          );
          let matched: AnyObj | null = null;
          for (const t of sortedTramos) {
            const desde = Number(t?.montoDesde) || 0;
            const hasHasta =
              t?.montoHasta !== null &&
              t?.montoHasta !== undefined &&
              String(t.montoHasta).trim() !== "" &&
              Number(t.montoHasta) > 0;
            const hasta = hasHasta ? Number(t.montoHasta) : Infinity;
            if (subtotalProductos >= desde && subtotalProductos <= hasta) {
              matched = t;
              break;
            }
          }
          if (!matched) {
            matched = sortedTramos[0];
            for (const t of sortedTramos) {
              if (subtotalProductos >= (Number(t?.montoDesde) || 0)) matched = t;
            }
          }
          if (matched) {
            escalaMontoEtiqueta = String(matched.etiqueta || "").trim();
            escalaMontoPorcentaje = round2(Number(matched.porcentaje) || 0);
            if (escalaMontoPorcentaje !== 0) {
              const exclSet = new Set(
                (Array.isArray(esc.rubrosExcluidosDescuento) ? esc.rubrosExcluidosDescuento : []).map(Number)
              );
              let baseCalc = subtotalProductos;
              if (matched.soloElegibles && itemsRawArr.length > 0) {
                baseCalc = round2(
                  itemsRawArr.reduce((acc: number, it: AnyObj) => {
                    const rId = Number(it?.rubroId ?? it?.r ?? 0);
                    if (rId > 0 && exclSet.has(rId)) return acc;
                    const lineSub = Number(
                      it?.sub ??
                        it?.subtotal ??
                        Number(it?.qty ?? it?.q ?? it?.cantidad ?? 1) *
                          Number(it?.pu ?? it?.p ?? it?.precioFinal ?? 0)
                    );
                    return acc + (Number.isFinite(lineSub) ? lineSub : 0);
                  }, 0)
                );
              }
              escalaMontoAjuste = round2(baseCalc * (escalaMontoPorcentaje / 100));
            }
          }
        }
      } catch {
        // Si no hay ofertas_db, continúa sin ajuste de escala
      }

      // Descuento de Cumpleaños (1 único uso anual, el día del cumpleaños, excepto Cigarrillos)
      let cumpleanosDescuentoPct = 0;
      let cumpleanosDescuentoImporte = 0;
      let cumpleanosUsoApplied: CumpleanosUsoRecord | null = null;
      const wantsCumpleDiscount =
        orderIn.applyCumpleanosDiscount !== false &&
        payload.applyCumpleanosDiscount !== false;
      if (matchedCli && wantsCumpleDiscount && itemsRawArr.length > 0) {
        if (!Array.isArray(db.cumpleanosUsos)) db.cumpleanosUsos = [];
        const bdayEstado = buildClientCumpleanosEstado({
          client: matchedCli,
          config: db.cumpleanosConfig,
          usos: db.cumpleanosUsos,
          todayIso,
        });
        if (bdayEstado.discountAvailable) {
          let rubrosById: Map<number, string> | null = null;
          let artsById: Map<number, AnyObj> | null = null;
          try {
            const { payload: catDoc } = await getTenantDoc<AnyObj>(tenant, "catalog_db", {});
            if (Array.isArray(catDoc?.rubros)) {
              rubrosById = new Map();
              for (const r of catDoc.rubros) {
                if (r && Number(r.id) > 0) {
                  rubrosById.set(Number(r.id), String(r.nombre || r.n || ""));
                }
              }
            }
            if (Array.isArray(catDoc?.articulos)) {
              artsById = new Map();
              for (const a of catDoc.articulos) {
                if (a && Number(a.id) > 0) artsById.set(Number(a.id), a);
              }
            }
          } catch {
            // Si falla la lectura de catalog_db, se valida con los metadatos del ítem
          }

          const eligibleSubtotal = round2(
            itemsRawArr.reduce((acc: number, it: AnyObj) => {
              const artId = Number(it?.artId ?? it?.id ?? 0);
              const matchedArt = artId > 0 && artsById ? artsById.get(artId) : null;
              const isCig =
                bdayEstado.excluirCigarrillos &&
                isCigarrillosArticleBackend(
                  matchedArt || {
                    r: it?.rubroId ?? it?.r ?? 0,
                    rubroNombre: it?.rubroNombre ?? it?.rubro ?? "",
                    n: it?.nombre ?? it?.n ?? "",
                  },
                  rubrosById,
                  it?.nombre ?? it?.n ?? ""
                );
              if (isCig) return acc;
              const lineSub = Number(
                it?.sub ??
                  it?.subtotal ??
                  Number(it?.qty ?? it?.q ?? it?.cantidad ?? 1) *
                    Number(it?.pu ?? it?.p ?? it?.precioFinal ?? 0)
              );
              return acc + (Number.isFinite(lineSub) ? lineSub : 0);
            }, 0)
          );

          if (eligibleSubtotal > 0) {
            cumpleanosDescuentoPct = bdayEstado.descuentoPct;
            cumpleanosDescuentoImporte = round2(
              eligibleSubtotal * (cumpleanosDescuentoPct / 100)
            );
            cumpleanosUsoApplied = {
              id: `CUMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              clientId: Number(matchedCli.id || resolvedCid || 0),
              clientCodigo: String(matchedCli.codigo || resolvedCliCode || ""),
              clientNombre: String(matchedCli.nombre || resolvedCliName || "").trim(),
              clientDni: String(matchedCli.nroDoc || "").trim(),
              year: bdayEstado.year,
              fechaIso: todayIso,
              canal: "WEB",
              comprobante: orderNumFormatted,
              descuentoPct: cumpleanosDescuentoPct,
              descuentoImporte: cumpleanosDescuentoImporte,
              totalCompra: 0,
              usuario: "APP_CLIENTE",
              redeemedAt: new Date().toISOString(),
            };
          }
        }
      }

      const totalFinalConEnvio = Math.max(
        0,
        round2(
          subtotalProductos +
            escalaMontoAjuste -
            cumpleanosDescuentoImporte +
            shippingQuote.costoFinal
        )
      );
      if (cumpleanosUsoApplied) {
        cumpleanosUsoApplied.totalCompra = totalFinalConEnvio;
      }

      const savedOrder: AnyObj = {
        ...orderIn,
        id: nextNum,
        nroPedido: nextNum,
        numero: orderNumFormatted,
        cId: resolvedCid,
        clienteId: resolvedCid,
        clId: resolvedCid,
        clienteCodigo: resolvedCliCode,
        clNo: resolvedCliName,
        clienteNombre: resolvedCliName,
        clienteTel: resolvedCliTel,
        clienteDomicilio: cliDefaultAddr,
        modalidadEntrega,
        direccionEntrega,
        subtotalProductos,
        escalaMontoEtiqueta,
        escalaMontoPorcentaje,
        escalaMontoAjuste,
        cumpleanosDescuentoPct,
        cumpleanosDescuentoImporte,
        costoEnvioBase: shippingQuote.costoBase,
        costoEnvio: shippingQuote.costoFinal,
        envioBonificacionPct: shippingQuote.bonificacionPct,
        envioBonificado100: shippingQuote.bonificado100,
        envioMotivoBonificacion: shippingQuote.motivo,
        total: totalFinalConEnvio,
        formaPago,
        formaPagoLabel,
        plataformaPago,
        medioPago: formaPagoLabel,
        estadoPago,
        fecha: orderIn.fecha || todayFmt,
        fechaIso: orderIn.fechaIso || todayIso,
        hora: orderIn.hora || hora,
        fechaHora: `${todayFmt} ${hora}`,
        createdAt: new Date().toISOString(),
        createdAtIso: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        estado: "PENDIENTE",
        estadoDespacho: "PENDIENTE",
        cajaAsignada: "caja1",
        derivadoDesdeCaja: "",
        derivadoPor: "",
        derivadoAt: "",
        facturaNumero: "",
        facturaUid: "",
        historialEstados: [
          {
            estado: "PENDIENTE",
            fechaHora: `${todayFmt} ${hora}`,
            at: new Date().toISOString(),
            por: resolvedCliName,
            nota: "Pedido recibido desde Tienda Web (asignado a Caja 1)",
          },
        ],
      };

      savedOrder.clienteEmail = String(orderIn.clienteEmail || matchedCli?.email || "").trim().toLowerCase();
      savedOrder.whatsappAutoSent = false;
      savedOrder.whatsappProvider = "";
      savedOrder.openCajaCashiers = [];

      // Si eligió Mercado Pago o SiPago Checkout, generar orden de pago online real
      let mpCheckoutUrl = "";
      let mpPreferenceId = "";
      let mpConfigured = false;
      let mpError = "";
      let sipagoCheckoutUrl = "";
      let sipagoOrderUuid = "";
      let sipagoConfigured = false;
      let sipagoError = "";
      if (formaPago === "MERCADO_PAGO" && totalFinalConEnvio > 0) {
        const originUrl = req.nextUrl?.origin || "";
        const returnUrl = String(orderIn.returnUrl || payload.returnUrl || "").trim();
        const mpRes = await createMpCheckoutPreferenceForWebOrder(
          tenant,
          savedOrder,
          returnUrl,
          originUrl
        );
        mpConfigured = mpRes.mpConfigured;
        if (mpRes.ok && mpRes.checkoutUrl) {
          mpCheckoutUrl = mpRes.checkoutUrl;
          mpPreferenceId = mpRes.preferenceId || "";
          savedOrder.mpPreferenceId = mpPreferenceId;
          savedOrder.mpCheckoutUrl = mpCheckoutUrl;
        } else if (mpRes.error) {
          mpError = mpRes.error;
        }
      } else if (formaPago === "SIPAGO" && totalFinalConEnvio > 0) {
        const originUrl = req.nextUrl?.origin || "";
        const returnUrl = String(orderIn.returnUrl || payload.returnUrl || "").trim();
        const spRes = await createSipagoCheckoutOrderForWebOrder(
          tenant,
          savedOrder,
          returnUrl,
          originUrl
        );
        sipagoConfigured = spRes.sipagoConfigured;
        if (spRes.defaultCajaId) {
          savedOrder.cajaAsignada = spRes.defaultCajaId;
        }
        if (spRes.ok && spRes.checkoutUrl) {
          sipagoCheckoutUrl = spRes.checkoutUrl;
          sipagoOrderUuid = spRes.orderUuid || "";
          savedOrder.sipagoOrderUuid = sipagoOrderUuid;
          savedOrder.sipagoOrderNumber = spRes.sipagoOrderNumber || "";
          savedOrder.sipagoCheckoutUrl = sipagoCheckoutUrl;
        } else if (spRes.error) {
          sipagoError = spRes.error;
        }
      }

      if (cumpleanosUsoApplied) {
        if (!Array.isArray(db.cumpleanosUsos)) db.cumpleanosUsos = [];
        db.cumpleanosUsos.unshift(cumpleanosUsoApplied);
      }
      db.pedidosWeb.unshift(savedOrder);
      return commit("create_web_order", {
        order: savedOrder,
        pedido: savedOrder,
        cumpleanosUso: cumpleanosUsoApplied,
        openCajaCashiers: [],
        whatsappAutoSent: false,
        whatsappProvider: "",
        mpCheckoutUrl,
        mpPreferenceId,
        mpConfigured,
        mpError,
        sipagoCheckoutUrl,
        sipagoOrderUuid,
        sipagoConfigured,
        sipagoError,
      });
    }

    if (postAction === "create_web_order_sipago_checkout") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }

      // Si ya tenía una orden en SiPago, consultar si ya se pagó o sigue PENDING y reutilizable
      if (found.sipagoOrderUuid) {
        const checkExisting = await fetchSipagoCheckoutOrderStatus(
          tenant,
          String(found.sipagoOrderUuid)
        );
        if (checkExisting.ok && checkExisting.isPaid) {
          found.estadoPago = "PAGADO";
          found.sipagoOrderStatus = checkExisting.orderStatus;
          if (checkExisting.paymentId) found.sipagoPaymentId = checkExisting.paymentId;
          if (checkExisting.referenceNumber) found.sipagoPaymentRef = checkExisting.referenceNumber;
          if (checkExisting.authorizationCode) found.sipagoAuthCode = checkExisting.authorizationCode;
          found.sipagoPaidAt = found.sipagoPaidAt || new Date().toISOString();
          found.updatedAt = new Date().toISOString();
          return commit("confirm_web_order_sipago_payment", {
            order: found,
            alreadyPaid: true,
            estadoPago: "PAGADO",
          });
        }
        if (
          checkExisting.ok &&
          checkExisting.orderStatus === "PENDING" &&
          (checkExisting.checkoutUrl || found.sipagoCheckoutUrl)
        ) {
          return NextResponse.json({
            ok: true,
            order: found,
            sipagoCheckoutUrl: checkExisting.checkoutUrl || found.sipagoCheckoutUrl,
            sipagoOrderUuid: String(found.sipagoOrderUuid),
            sipagoConfigured: true,
          });
        }
      }

      const originUrl = req.nextUrl?.origin || "";
      const returnUrl = String(payload.returnUrl || "").trim();
      const spRes = await createSipagoCheckoutOrderForWebOrder(tenant, found, returnUrl, originUrl);
      if (!spRes.ok || !spRes.checkoutUrl) {
        return NextResponse.json(
          {
            ok: false,
            sipagoConfigured: spRes.sipagoConfigured,
            message: spRes.error || "No se pudo generar el enlace de cobro en SiPago.",
          },
          { status: 400 }
        );
      }
      found.formaPago = "SIPAGO";
      found.plataformaPago = "SiPago";
      found.formaPagoLabel = "SiPago (Tarjeta Débito / Crédito Online)";
      found.medioPago = found.formaPagoLabel;
      found.sipagoOrderUuid = spRes.orderUuid || "";
      found.sipagoOrderNumber = spRes.sipagoOrderNumber || "";
      found.sipagoCheckoutUrl = spRes.checkoutUrl;
      found.updatedAt = new Date().toISOString();
      return commit("create_web_order_sipago_checkout", {
        order: found,
        sipagoCheckoutUrl: spRes.checkoutUrl,
        sipagoOrderUuid: spRes.orderUuid || "",
        sipagoConfigured: true,
      });
    }

    if (
      postAction === "confirm_web_order_sipago_payment" ||
      postAction === "verify_web_order_sipago_payment"
    ) {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }
      const orderNum = String(found.numero || `WEB-${String(found.id || 1).padStart(5, "0")}`);
      if (toUpperUtf8(found.estadoPago) === "PAGADO") {
        return NextResponse.json({
          ok: true,
          paid: true,
          estadoPago: "PAGADO",
          status: "SUCCESS",
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: `✅ El pedido ${orderNum} ya figura PAGADO en SiPago.`,
        });
      }

      const orderUuid = String(found.sipagoOrderUuid || payload.orderUuid || "").trim();
      if (!orderUuid) {
        return NextResponse.json({
          ok: true,
          paid: false,
          estadoPago: found.estadoPago || "PENDIENTE",
          status: "NO_ORDER_UUID",
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: `⛔ El pedido ${orderNum} aún no registra una orden de pago iniciada en SiPago.`,
        });
      }

      const verified = await fetchSipagoCheckoutOrderStatus(tenant, orderUuid);
      if (!verified.ok) {
        return NextResponse.json(
          {
            ok: false,
            paid: false,
            sipagoConfigured: verified.sipagoConfigured,
            message: verified.error || "No se pudo consultar el estado de la orden en SiPago.",
          },
          { status: verified.sipagoConfigured ? 502 : 400 }
        );
      }

      const { fmt: todayFmt, hora } = getArDateParts();
      found.sipagoLastCheckAt = new Date().toISOString();
      found.sipagoOrderStatus = verified.orderStatus;

      if (verified.isPaid) {
        found.estadoPago = "PAGADO";
        found.plataformaPago = "SiPago";
        if (verified.paymentId) found.sipagoPaymentId = verified.paymentId;
        if (verified.referenceNumber) found.sipagoPaymentRef = verified.referenceNumber;
        if (verified.authorizationCode) found.sipagoAuthCode = verified.authorizationCode;
        if (verified.paidAmountArs > 0) found.sipagoPaidAmount = verified.paidAmountArs;
        found.sipagoPaidAt = found.sipagoPaidAt || new Date().toISOString();
        found.updatedAt = new Date().toISOString();
        if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
        const refTag = verified.referenceNumber || verified.paymentId || orderUuid.slice(0, 8);
        const alreadyLogged = found.historialEstados.some(
          (h: AnyObj) =>
            String(h?.nota || "").includes(refTag) && String(h?.nota || "").includes("SiPago")
        );
        if (!alreadyLogged) {
          found.historialEstados.push({
            estado: found.estado || "PENDIENTE",
            fechaHora: `${todayFmt} ${hora}`,
            at: new Date().toISOString(),
            por: "SiPago",
            nota: `Pago acreditado en SiPago Checkout (Ref. ${refTag}${verified.authorizationCode ? ` · Aut. ${verified.authorizationCode}` : ""})`,
          });
        }
        return commit(postAction, {
          paid: true,
          estadoPago: "PAGADO",
          status: verified.orderStatus,
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: `✅ ¡Pago acreditado en SiPago (Ref. ${refTag})! Ya podés facturar y despachar ${orderNum} en Caja 1.`,
        });
      }

      const rawRetSt = String(payload.status || "").trim().toLowerCase();
      if (verified.isFailed || rawRetSt === "failed") {
        found.estadoPago = "RECHAZADO";
      } else if (verified.hasPendingPayment) {
        found.estadoPago = "EN_PROCESO";
      }
      found.updatedAt = new Date().toISOString();

      return commit(postAction, {
        paid: false,
        estadoPago: found.estadoPago,
        status: verified.orderStatus,
        order: found,
        pedidosWeb: db.pedidosWeb,
        message:
          found.estadoPago === "RECHAZADO"
            ? `⛔ SiPago informa que el intento de pago de ${orderNum} no fue aprobado (${verified.paymentStatus || verified.orderStatus}). NO despachar.`
            : verified.hasPendingPayment
              ? `⏳ SiPago informa un pago en proceso para ${orderNum}. Aguardá confirmación antes de despachar.`
              : `⛔ SiPago aún NO registra pago aprobado para ${orderNum} (estado: ${verified.orderStatus}).`,
      });
    }

    if (postAction === "create_web_order_mp_preference") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }
      const originUrl = req.nextUrl?.origin || "";
      const returnUrl = String(payload.returnUrl || "").trim();
      const mpRes = await createMpCheckoutPreferenceForWebOrder(tenant, found, returnUrl, originUrl);
      if (!mpRes.ok || !mpRes.checkoutUrl) {
        return NextResponse.json(
          {
            ok: false,
            mpConfigured: mpRes.mpConfigured,
            message: mpRes.error || "No se pudo generar el enlace de Mercado Pago.",
          },
          { status: 400 }
        );
      }
      found.formaPago = "MERCADO_PAGO";
      found.plataformaPago = "Mercado Pago";
      found.formaPagoLabel = "Mercado Pago / QR / Plataforma Online";
      found.medioPago = found.formaPagoLabel;
      found.mpPreferenceId = mpRes.preferenceId || "";
      found.mpCheckoutUrl = mpRes.checkoutUrl;
      found.updatedAt = new Date().toISOString();
      return commit("create_web_order_mp_preference", {
        order: found,
        mpCheckoutUrl: mpRes.checkoutUrl,
        mpPreferenceId: mpRes.preferenceId || "",
        mpConfigured: true,
      });
    }

    if (postAction === "confirm_web_order_mp_payment") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const paymentId = String(payload.paymentId || payload.collectionId || "").trim();
      const rawReturnStatus = String(payload.status || payload.collectionStatus || "").trim().toLowerCase();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }

      let verifiedStatus = rawReturnStatus || "pending";
      let verifiedDetail = "";
      let verifiedAmount = Number(found.total || 0);
      const accessToken = await resolveTenantMpAccessToken(tenant);

      if (paymentId && accessToken) {
        try {
          const mpPayRes = await fetch(
            `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: AbortSignal.timeout(7000),
            }
          );
          if (mpPayRes.ok) {
            const mpPay = (await mpPayRes.json()) as AnyObj;
            verifiedStatus = String(mpPay.status || verifiedStatus).toLowerCase();
            verifiedDetail = String(mpPay.status_detail || "");
            if (Number(mpPay.transaction_amount || 0) > 0) {
              verifiedAmount = round2(mpPay.transaction_amount);
            }
          }
        } catch {
          // continuar con el estado informado en back_url si la consulta puntual falla
        }
      }

      const { fmt: todayFmt, hora } = getArDateParts();
      if (verifiedStatus === "approved" || verifiedStatus === "accredited") {
        found.estadoPago = "PAGADO";
        found.mpPaymentStatus = "approved";
        if (paymentId) found.mpPaymentId = paymentId;
        found.mpPaidAmount = verifiedAmount;
        found.mpPaidAt = found.mpPaidAt || new Date().toISOString();
      } else if (verifiedStatus === "pending" || verifiedStatus === "in_process") {
        if (found.estadoPago !== "PAGADO") {
          found.estadoPago = "EN_PROCESO";
        }
        found.mpPaymentStatus = verifiedStatus;
        if (paymentId) found.mpPaymentId = paymentId;
      } else if (verifiedStatus === "rejected" || verifiedStatus === "cancelled" || verifiedStatus === "failure") {
        if (found.estadoPago !== "PAGADO") {
          found.estadoPago = "RECHAZADO";
        }
        found.mpPaymentStatus = verifiedStatus;
        if (paymentId) found.mpPaymentId = paymentId;
      }
      found.updatedAt = new Date().toISOString();
      if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
      const alreadyLogged = found.historialEstados.some(
        (h: AnyObj) =>
          paymentId && String(h.nota || "").includes(paymentId) && String(h.nota || "").includes(found.estadoPago)
      );
      if (!alreadyLogged) {
        found.historialEstados.push({
          estado: found.estado || "PENDIENTE",
          fechaHora: `${todayFmt} ${hora}`,
          at: new Date().toISOString(),
          por: "Mercado Pago",
          nota:
            found.estadoPago === "PAGADO"
              ? `Pago aprobado en Mercado Pago${paymentId ? ` (#${paymentId})` : ""}`
              : `Estado Mercado Pago: ${verifiedStatus}${verifiedDetail ? ` (${verifiedDetail})` : ""}`,
        });
      }

      return commit("confirm_web_order_mp_payment", {
        order: found,
        estadoPago: found.estadoPago,
        verifiedStatus,
      });
    }

    if (postAction === "verify_web_order_mp_payment") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }
      if (toUpperUtf8(found.estadoPago) === "PAGADO") {
        return NextResponse.json({
          ok: true,
          paid: true,
          status: "approved",
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: `✅ El pedido ${found.numero || `#${found.id}`} ya figura PAGADO.`,
        });
      }

      const accessToken = await resolveTenantMpAccessToken(tenant);
      if (!accessToken) {
        return NextResponse.json({
          ok: true,
          paid: false,
          mpConfigured: false,
          status: "not_configured",
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: "⚠️ El comercio no tiene Access Token de Mercado Pago configurado para consultar pagos en línea.",
        });
      }

      const orderNum = String(found.numero || `WEB-${String(found.id || 1).padStart(5, "0")}`);
      const extRef = `web_order|${tenant.slug}|${found.id}|${orderNum}`;
      let approvedPay: AnyObj | null = null;
      let latestPay: AnyObj | null = null;

      try {
        if (found.mpPaymentId) {
          const singleRes = await fetch(
            `https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(found.mpPaymentId))}`,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: AbortSignal.timeout(7000),
            }
          );
          if (singleRes.ok) {
            const pObj = (await singleRes.json()) as AnyObj;
            latestPay = pObj;
            const st = String(pObj.status || "").toLowerCase();
            if (st === "approved" || st === "accredited") approvedPay = pObj;
          }
        }
        if (!approvedPay) {
          const searchRes = await fetch(
            `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(extRef)}&sort=date_created&criteria=desc&limit=10`,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: AbortSignal.timeout(7000),
            }
          );
          if (searchRes.ok) {
            const sData = (await searchRes.json()) as AnyObj;
            const results = Array.isArray(sData?.results) ? sData.results : [];
            if (results.length > 0) {
              latestPay = results[0];
              approvedPay =
                results.find((r: AnyObj) => {
                  const st = String(r?.status || "").toLowerCase();
                  return st === "approved" || st === "accredited";
                }) || null;
            }
          }
        }
      } catch {
        return NextResponse.json(
          {
            ok: false,
            paid: false,
            message: "No se pudo consultar la API de Mercado Pago en este momento. Reintentá en unos segundos.",
          },
          { status: 502 }
        );
      }

      const { fmt: todayFmt, hora } = getArDateParts();
      found.mpLastCheckAt = new Date().toISOString();

      if (approvedPay) {
        const payIdStr = String(approvedPay.id || "");
        found.estadoPago = "PAGADO";
        found.mpPaymentStatus = "approved";
        if (payIdStr) found.mpPaymentId = payIdStr;
        found.mpPaidAmount = round2(approvedPay.transaction_amount || found.total || 0);
        found.mpPaidAt = String(approvedPay.date_approved || new Date().toISOString());
        found.updatedAt = new Date().toISOString();
        if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
        found.historialEstados.push({
          estado: found.estado || "PENDIENTE",
          fechaHora: `${todayFmt} ${hora}`,
          at: new Date().toISOString(),
          por: "Verificación Mercado Pago",
          nota: `Pago acreditado verificado en Mercado Pago${payIdStr ? ` (#${payIdStr})` : ""}`,
        });
        return commit("verify_web_order_mp_payment", {
          paid: true,
          status: "approved",
          order: found,
          pedidosWeb: db.pedidosWeb,
          message: `✅ ¡Pago acreditado en Mercado Pago${payIdStr ? ` (#${payIdStr})` : ""}! Ya podés facturar y despachar ${orderNum}.`,
        });
      }

      const latestSt = String(latestPay?.status || "").toLowerCase();
      if (latestSt === "rejected" || latestSt === "cancelled") {
        found.estadoPago = "RECHAZADO";
        found.mpPaymentStatus = latestSt;
        if (latestPay?.id) found.mpPaymentId = String(latestPay.id);
      } else if (latestSt === "pending" || latestSt === "in_process") {
        found.estadoPago = "EN_PROCESO";
        found.mpPaymentStatus = latestSt;
        if (latestPay?.id) found.mpPaymentId = String(latestPay.id);
      }
      found.updatedAt = new Date().toISOString();

      return commit("verify_web_order_mp_payment", {
        paid: false,
        status: latestSt || "no_payment",
        order: found,
        pedidosWeb: db.pedidosWeb,
        message:
          latestSt === "rejected" || latestSt === "cancelled"
            ? `⛔ Mercado Pago informa que el pago de ${orderNum} fue RECHAZADO/CANCELADO (${String(latestPay?.status_detail || latestSt)}). NO despachar.`
            : latestSt === "pending" || latestSt === "in_process"
              ? `⏳ Mercado Pago informa que el pago de ${orderNum} aún está EN PROCESO / PENDIENTE de acreditación. NO despachar todavía.`
              : `⛔ Mercado Pago NO registra ningún pago realizado para ${orderNum}. El cliente no completó el pago.`,
      });
    }

    if (postAction === "confirm_web_order_manual_payment") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }
      const { fmt: todayFmt, hora } = getArDateParts();
      const confirmedBy = String(payload.confirmedBy || payload.dispatchedBy || actor || "Caja").trim();
      const note = String(payload.nota || "Cobro verificado manualmente en caja/banco").trim();
      found.estadoPago = "PAGADO";
      found.pagoConfirmadoManual = true;
      found.pagoConfirmadoPor = confirmedBy;
      found.pagoConfirmadoAt = new Date().toISOString();
      found.pagoConfirmadoNota = note;
      found.updatedAt = new Date().toISOString();
      if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
      found.historialEstados.push({
        estado: found.estado || "PENDIENTE",
        fechaHora: `${todayFmt} ${hora}`,
        at: new Date().toISOString(),
        por: confirmedBy,
        nota: `Pago confirmado manualmente: ${note}`,
      });
      return commit("confirm_web_order_manual_payment", {
        order: found,
        pedidosWeb: db.pedidosWeb,
        message: `✅ Cobro del pedido ${found.numero || `#${found.id}`} confirmado. Ya quedó habilitado para despachar.`,
      });
    }

    if (postAction === "change_web_order_payment_method") {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Pedido web no encontrado." },
          { status: 404 }
        );
      }
      if (toUpperUtf8(found.estadoPago) === "PAGADO") {
        return NextResponse.json(
          { ok: false, message: "Este pedido ya figura pagado y no requiere cambio de forma de pago." },
          { status: 400 }
        );
      }
      const FORMA_PAGO_LABELS_CHANGE: Record<string, string> = {
        EFECTIVO: "Efectivo",
        TARJETA: "Tarjeta (Débito / Crédito)",
        SIPAGO: "SiPago (Tarjeta Débito / Crédito Online)",
        MERCADO_PAGO: "Mercado Pago / QR / Plataforma Online",
        TRANSFERENCIA: "Transferencia Bancaria",
        CUENTA_CORRIENTE: "Cuenta Corriente",
      };
      const newFp = toUpperUtf8(payload.formaPago || "EFECTIVO");
      const validFp = FORMA_PAGO_LABELS_CHANGE[newFp] ? newFp : "EFECTIVO";
      if (validFp === "CUENTA_CORRIENTE") {
        const cid = Number(found.cId ?? found.clienteId ?? found.clId ?? 0);
        const cliObj = cid > 0 ? db.clientes.find((c: AnyObj) => Number(c?.id || 0) === cid) : null;
        const cliCod = String(cliObj?.codigo ?? found.clienteCodigo ?? "").trim();
        const hasCtaCte = Boolean(
          cliObj &&
            cliCod !== "1" &&
            cliCod !== "2" &&
            (cliObj.habilitarCtaCte === true ||
              Number(cliObj.habilitaCtaCte || 0) === 1 ||
              cliObj.ctaCteHabilitada === true)
        );
        if (!hasCtaCte) {
          return NextResponse.json(
            {
              ok: false,
              message: "Tu cuenta no tiene habilitada la modalidad Cuenta Corriente.",
            },
            { status: 400 }
          );
        }
      }
      const { fmt: todayFmt, hora } = getArDateParts();
      found.formaPago = validFp;
      found.formaPagoLabel = FORMA_PAGO_LABELS_CHANGE[validFp];
      found.medioPago = FORMA_PAGO_LABELS_CHANGE[validFp];
      found.estadoPago = "PENDIENTE";
      found.updatedAt = new Date().toISOString();
      if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
      found.historialEstados.push({
        estado: found.estado || "PENDIENTE",
        fechaHora: `${todayFmt} ${hora}`,
        at: new Date().toISOString(),
        por: String(payload.changedBy || found.clNo || "Cliente").trim(),
        nota: `Forma de pago cambiada a ${FORMA_PAGO_LABELS_CHANGE[validFp]}`,
      });
      return commit("change_web_order_payment_method", {
        order: found,
        pedidosWeb: db.pedidosWeb,
      });
    }

    if (
      postAction === "mark_web_order_dispatched" ||
      postAction === "update_web_order_status" ||
      postAction === "assign_web_order_caja"
    ) {
      const orderId = String(payload.id || payload.orderId || payload.nroPedido || "").trim();
      const found = db.pedidosWeb.find(
        (o: AnyObj) =>
          String(o.id ?? "") === orderId ||
          String(o.nroPedido ?? "") === orderId ||
          String(o.numero ?? "") === orderId
      );
      if (found) {
        const nextEstado = toUpperUtf8(
          payload.estado ||
            (postAction === "mark_web_order_dispatched" ? "DESPACHADO" : found.estado || "PENDIENTE")
        );

        // Control obligatorio de pago acreditado antes de despachar pedidos con pago online (SiPago / Mercado Pago / Transferencia)
        const orderFp = toUpperUtf8(found.formaPago || "");
        const requiresPrepaid =
          orderFp === "MERCADO_PAGO" || orderFp === "SIPAGO" || orderFp === "TRANSFERENCIA";
        const isPaidAlready =
          toUpperUtf8(found.estadoPago || "") === "PAGADO" ||
          toUpperUtf8(payload.estadoPago || "") === "PAGADO" ||
          Boolean(payload.pagoConfirmadoManual) ||
          Boolean(payload.facturaNumero);
        const isDispatchTransition =
          nextEstado === "DESPACHADO" ||
          nextEstado === "LISTO_RETIRO" ||
          nextEstado === "EN_CAMINO";
        if (requiresPrepaid && !isPaidAlready && isDispatchTransition && postAction !== "assign_web_order_caja") {
          const payMethodDesc =
            orderFp === "SIPAGO"
              ? "SiPago"
              : orderFp === "MERCADO_PAGO"
                ? "Mercado Pago"
                : "Transferencia Bancaria";
          return NextResponse.json(
            {
              ok: false,
              paymentRequired: true,
              message: `⛔ No se puede despachar el pedido ${found.numero || `#${found.id}`}: el pago por ${payMethodDesc} todavía NO ingresó / no está acreditado. Verificá el pago o confirmá el cobro primero.`,
            },
            { status: 400 }
          );
        }

        const { fmt: todayFmt, hora } = getArDateParts();
        const rawTargetCaja = String(payload.cajaAsignada || "").trim().toLowerCase();
        const validTargetCaja = /^caja\d+$/.test(rawTargetCaja)
          ? rawTargetCaja
          : "";
        const prevCaja = String(found.cajaAsignada || "caja1").trim().toLowerCase() || "caja1";
        const cajaChanged = Boolean(validTargetCaja && validTargetCaja !== prevCaja);
        const cajaLabel = (cid: string) => {
          const m = /^caja(\d+)$/i.exec(String(cid || "").trim());
          return m ? `Caja ${m[1]}` : "Caja 1";
        };

        found.estado = nextEstado;
        found.estadoDespacho =
          nextEstado === "FACTURADO" || nextEstado === "DESPACHADO"
            ? "DESPACHADO"
            : nextEstado === "CANCELADO"
              ? "CANCELADO"
              : nextEstado;
        if (validTargetCaja) {
          found.cajaAsignada = validTargetCaja;
          if (cajaChanged) {
            const fromCaja = String(payload.derivadoDesdeCaja || prevCaja || "caja1")
              .trim()
              .toLowerCase();
            found.derivadoDesdeCaja = fromCaja;
            found.derivadoPor = String(
              payload.derivadoPor || payload.dispatchedBy || payload.updatedBy || actor || "Caja"
            ).trim();
            found.derivadoAt = new Date().toISOString();
          }
        }
        if (payload.estadoPago) {
          found.estadoPago = toUpperUtf8(payload.estadoPago);
        }
        if (payload.facturaNumero) {
          found.facturaNumero = String(payload.facturaNumero).trim();
        }
        if (payload.facturaUid) {
          found.facturaUid = String(payload.facturaUid).trim();
        }
        if (payload.formaPagoFacturada) {
          const fpFact = toUpperUtf8(payload.formaPagoFacturada);
          const mpFactLabel = String(payload.medioPagoFacturado || "").trim();
          found.formaPagoFacturada = fpFact;
          if (mpFactLabel) {
            found.medioPagoFacturado = mpFactLabel;
          }
          // Si el pedido se facturó en caja con otro medio de pago (ej: Cuenta Corriente en lugar de Mercado Pago pendiente), reflejarlo en el pedido preservando el original
          if (nextEstado === "FACTURADO" && fpFact && fpFact !== toUpperUtf8(found.formaPago || "")) {
            if (!found.formaPagoOriginal) {
              found.formaPagoOriginal = found.formaPago || "";
              found.formaPagoOriginalLabel = found.formaPagoLabel || found.medioPago || "";
            }
            found.formaPago = fpFact;
            if (mpFactLabel) {
              found.formaPagoLabel = mpFactLabel;
              found.medioPago = mpFactLabel;
            }
          }
        }
        if (payload.notaInterna !== undefined) {
          found.notaInterna = String(payload.notaInterna || "").trim();
        }
        if (payload.pausadoPor !== undefined) {
          found.pausadoPor = String(payload.pausadoPor || "").trim();
        }
        found.updatedAt = new Date().toISOString();
        found.updatedBy = String(payload.dispatchedBy || payload.updatedBy || actor || "Caja").trim();
        if (nextEstado === "DESPACHADO" || nextEstado === "FACTURADO") {
          found.dispatchedAt = found.dispatchedAt || new Date().toISOString();
          found.dispatchedBy = found.updatedBy;
          if (!found.estadoPago || found.estadoPago === "PENDIENTE") {
            found.estadoPago = "PAGADO";
          }
        }
        if (!Array.isArray(found.historialEstados)) found.historialEstados = [];
        const defaultNota = cajaChanged
          ? `Derivado desde ${cajaLabel(prevCaja)} a ${cajaLabel(validTargetCaja)} para envío y facturación`
          : payload.facturaNumero
            ? `Facturado (${payload.facturaNumero})`
            : "";
        found.historialEstados.push({
          estado: nextEstado,
          fechaHora: `${todayFmt} ${hora}`,
          at: new Date().toISOString(),
          por: found.updatedBy,
          nota: String(payload.nota || defaultNota).trim(),
        });
      }
      return commit(postAction, {
        order: found || null,
        pedidosWeb: db.pedidosWeb,
      });
    }

    if (postAction === "save_shipping_config") {
      const cfgIn = (payload.enviosConfig || payload.config || payload) as AnyObj;
      db.enviosConfig = normalizeShippingConfig({
        ...(db.enviosConfig || {}),
        ...cfgIn,
        updatedAt: new Date().toISOString(),
      });
      return commit("save_shipping_config", {
        enviosConfig: db.enviosConfig,
      });
    }

    if (postAction === "save_fidelizacion_config") {
      db.fidelizacionConfig = {
        ...(db.fidelizacionConfig || {}),
        ...(payload.config || payload),
      };
      return commit("save_fidelizacion_config", {
        fidelizacionConfig: db.fidelizacionConfig,
        config: db.fidelizacionConfig,
      });
    }

    if (postAction === "save_cumpleanos_config") {
      const cfgIn = (payload.config || payload.cumpleanosConfig || payload) as AnyObj;
      db.cumpleanosConfig = normalizeCumpleanosConfig({
        ...(db.cumpleanosConfig || {}),
        ...cfgIn,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      return commit("save_cumpleanos_config", {
        cumpleanosConfig: db.cumpleanosConfig,
      });
    }

    if (postAction === "ack_cumpleanos_daily_popup") {
      const todayAr = todayArgentinaIsoDate();
      const rawDate = String(payload.dateIso || "").trim();
      const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayAr;
      const rawUser =
        String(payload.username || actor || "user")
          .trim()
          .toLowerCase()
          .replace(/^@+/, "") || "user";
      if (!db.cumpleanosPopupAck || typeof db.cumpleanosPopupAck !== "object") {
        db.cumpleanosPopupAck = {};
      }
      const prevDate = String(db.cumpleanosPopupAck[rawUser] || "").trim();
      if (!prevDate || dateIso >= prevDate) {
        db.cumpleanosPopupAck[rawUser] = dateIso;
      }
      return commit("ack_cumpleanos_daily_popup", {
        cumpleanosPopupAck: db.cumpleanosPopupAck,
      });
    }

    if (postAction === "redeem_cumpleanos_descuento") {
      if (!Array.isArray(db.cumpleanosUsos)) db.cumpleanosUsos = [];
      const cId = Number(payload.clientId ?? payload.cId ?? 0);
      const rawDni = String(payload.clientDni ?? payload.nroDoc ?? "").trim();
      const matchedClient =
        db.clientes.find((c: AnyObj) => cId > 0 && Number(c?.id) === cId) ||
        (rawDni
          ? db.clientes.find(
              (c: AnyObj) =>
                cleanDocDigits(c?.nroDoc) &&
                cleanDocDigits(c?.nroDoc) === cleanDocDigits(rawDni)
            )
          : null);

      const resolvedId = Number(matchedClient?.id || cId || 0);
      const resolvedDni = String(matchedClient?.nroDoc || rawDni || "").trim();
      const todayAr = todayArgentinaIsoDate();
      const targetYear =
        Number(payload.year) > 2000
          ? Math.round(Number(payload.year))
          : Number(todayAr.slice(0, 4)) || new Date().getFullYear();

      const existing = findCumpleanosUsoForYear(
        db.cumpleanosUsos,
        resolvedId,
        resolvedDni,
        targetYear
      );
      if (existing) {
        return NextResponse.json(
          {
            ok: false,
            alreadyUsed: true,
            usedRecord: existing,
            message: "El beneficio de cumpleaños de este año ya fue utilizado por este cliente.",
          },
          { status: 409 }
        );
      }

      const cfg = normalizeCumpleanosConfig(db.cumpleanosConfig);
      const usoRec: CumpleanosUsoRecord = {
        id: `CUMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        clientId: resolvedId,
        clientCodigo: String(matchedClient?.codigo || payload.clientCodigo || ""),
        clientNombre: String(
          matchedClient?.nombre || payload.clientNombre || "CLIENTE"
        ).trim(),
        clientDni: resolvedDni,
        year: targetYear,
        fechaIso: todayAr,
        canal: String(payload.canal || "POS").toUpperCase() === "WEB" ? "WEB" : "POS",
        comprobante: String(payload.comprobante || "").trim(),
        descuentoPct: round2(payload.descuentoPct ?? cfg.descuentoPct),
        descuentoImporte: round2(payload.descuentoImporte ?? 0),
        totalCompra: round2(payload.totalCompra ?? 0),
        usuario: String(payload.usuario || actor || "SISTEMA").trim(),
        redeemedAt: new Date().toISOString(),
      };
      db.cumpleanosUsos.unshift(usoRec);
      return commit("redeem_cumpleanos_descuento", {
        uso: usoRec,
        cumpleanosUsos: db.cumpleanosUsos,
      });
    }

    if (postAction === "save_google_oauth_config") {
      const clientId = String(
        payload.googleClientId ?? payload.clientId ?? payload.config?.clientId ?? ""
      ).trim();
      db.googleOAuthConfig = {
        ...(db.googleOAuthConfig || {}),
        enabled: Boolean(payload.enabled ?? true),
        clientId,
        updatedAt: new Date().toISOString(),
      };
      return commit("save_google_oauth_config", {
        googleClientId: clientId,
        googleOAuthConfig: db.googleOAuthConfig,
      });
    }

    // OTP / WhatsApp verification
    if (
      postAction === "send_whatsapp_twilio" ||
      postAction === "request_whatsapp_otp" ||
      postAction === "test_twilio_whatsapp"
    ) {
      let cId = Number(payload.cId || 0);
      const rawPhone = String(
        payload.phone ?? payload.toPhone ?? payload.celular ?? ""
      ).trim();
      const digitsOnly = cleanDocDigits(rawPhone);
      const generateOtp =
        Boolean(payload.generateOtp) || postAction === "request_whatsapp_otp";

      if (!db.fidelizacionConfig || typeof db.fidelizacionConfig !== "object") {
        db.fidelizacionConfig = {};
      }
      if (payload.twilioAccountSid) {
        db.fidelizacionConfig.twilioAccountSid = String(payload.twilioAccountSid).trim();
      }
      if (
        payload.twilioAuthToken &&
        !String(payload.twilioAuthToken).includes("••••")
      ) {
        db.fidelizacionConfig.twilioAuthToken = String(payload.twilioAuthToken).trim();
      }
      if (payload.twilioFromNumber) {
        db.fidelizacionConfig.twilioFromNumber = String(payload.twilioFromNumber).trim();
      }

      let targetCliIdx = -1;
      if (cId > 0) {
        targetCliIdx = db.clientes.findIndex((c: AnyObj) => Number(c.id || 0) === cId);
      }
      if (targetCliIdx < 0) {
        const inDocKeys = extractDocKeys(payload.nroDoc);
        const inEmail = toUpperUtf8(payload.email);
        targetCliIdx = db.clientes.findIndex((c: AnyObj) => {
          if (hasDocIntersection(inDocKeys, extractDocKeys(c.nroDoc))) return true;
          if (inEmail && inEmail.includes("@") && toUpperUtf8(c.email) === inEmail) {
            return true;
          }
          return false;
        });
      }

      let otpCode = "";
      let stateChanged = false;
      let updatedCli: AnyObj | null = null;
      const brandFull = tenant.business_name || "Casa Nueva Supermercado";
      let customMsg = String(payload.message || "").trim();

      if (generateOtp) {
        otpCode = String(Math.floor(100000 + Math.random() * 900000));
        if (!db.whatsappOtps || typeof db.whatsappOtps !== "object") {
          db.whatsappOtps = {};
        }
        const expSec = Math.floor(Date.now() / 1000) + 900;
        if (digitsOnly) {
          db.whatsappOtps[digitsOnly] = {
            code: otpCode,
            phone: rawPhone,
            expires: expSec,
          };
          stateChanged = true;
        }
        if (targetCliIdx >= 0) {
          if (rawPhone) db.clientes[targetCliIdx].celular = toUpperUtf8(rawPhone);
          db.clientes[targetCliIdx].whatsappOtpCode = otpCode;
          db.clientes[targetCliIdx].whatsappOtpExpires = expSec;
          updatedCli = db.clientes[targetCliIdx];
          cId = Number(updatedCli?.id || cId);
          stateChanged = true;
        }
        customMsg = `🔐 *CLUB FIDEL — ${toUpperUtf8(brandFull)}*\nTu código numérico para verificar tu WhatsApp es:\n\n👉 *${otpCode}*\n\nIngresá este código de 6 dígitos en la App para confirmar tu número.`;
      } else {
        if (targetCliIdx >= 0) {
          if (rawPhone) db.clientes[targetCliIdx].celular = toUpperUtf8(rawPhone);
          db.clientes[targetCliIdx].whatsappRegistrado = true;
          db.clientes[targetCliIdx].canalFidelizacion = "WHATSAPP";
          updatedCli = db.clientes[targetCliIdx];
          cId = Number(updatedCli?.id || cId);
          stateChanged = true;
        }
        if (!customMsg) {
          customMsg = `✅ *CLUB FIDEL — ${toUpperUtf8(brandFull)}*\nTu número de WhatsApp (${rawPhone}) fue vinculado exitosamente.`;
        }
      }

      let webhookSent = false;
      const webhookUrl = String(db.fidelizacionConfig?.webhookWhatsappUrl || "").trim();
      if (webhookUrl && rawPhone) {
        try {
          const whRes = await fetch(webhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              phone: digitsOnly,
              message: customMsg,
              otpCode,
              cId,
            }),
          });
          webhookSent = whRes.ok;
        } catch {
          webhookSent = false;
        }
      }

      if (stateChanged) {
        return commit(`send_whatsapp_twilio:${cId}`, {
          otpGenerated: generateOtp,
          otpCode,
          whatsappRegistrado: !generateOtp,
          twilioSent: false,
          webhookSent,
          emailSent: false,
          client: updatedCli,
        });
      }

      return NextResponse.json({
        ok: true,
        otpGenerated: generateOtp,
        otpCode,
        whatsappRegistrado: !generateOtp,
        twilioSent: false,
        webhookSent,
        emailSent: false,
        client: updatedCli,
      });
    }

    if (postAction === "verify_whatsapp_otp") {
      let cId = Number(payload.cId || 0);
      const rawPhone = String(payload.phone ?? payload.celular ?? "").trim();
      const digitsOnly = cleanDocDigits(rawPhone);
      const inputCode = cleanDocDigits(payload.code ?? payload.otpCode ?? "");

      if (!inputCode || inputCode.length < 4) {
        return NextResponse.json(
          { ok: false, message: "Ingresá el código numérico de 6 dígitos." },
          { status: 400 }
        );
      }

      let targetCliIdx = -1;
      if (cId > 0) {
        targetCliIdx = db.clientes.findIndex((c: AnyObj) => Number(c.id || 0) === cId);
      }
      if (targetCliIdx < 0) {
        const inDocKeys = extractDocKeys(payload.nroDoc);
        const inEmail = toUpperUtf8(payload.email);
        targetCliIdx = db.clientes.findIndex((c: AnyObj) => {
          if (hasDocIntersection(inDocKeys, extractDocKeys(c.nroDoc))) return true;
          if (inEmail && inEmail.includes("@") && toUpperUtf8(c.email) === inEmail) {
            return true;
          }
          return false;
        });
      }

      let expectedCode = "";
      if (targetCliIdx >= 0 && db.clientes[targetCliIdx].whatsappOtpCode) {
        expectedCode = String(db.clientes[targetCliIdx].whatsappOtpCode);
      }
      if (
        !expectedCode &&
        digitsOnly &&
        db.whatsappOtps &&
        db.whatsappOtps[digitsOnly]?.code
      ) {
        expectedCode = String(db.whatsappOtps[digitsOnly].code);
      }

      if (expectedCode && inputCode !== expectedCode) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "El código ingresado es incorrecto. Verificá los 6 dígitos e intentá nuevamente.",
          },
          { status: 400 }
        );
      }

      let updatedCli: AnyObj | null = null;
      if (targetCliIdx >= 0) {
        if (rawPhone) db.clientes[targetCliIdx].celular = toUpperUtf8(rawPhone);
        db.clientes[targetCliIdx].whatsappRegistrado = true;
        db.clientes[targetCliIdx].canalFidelizacion = "WHATSAPP";
        delete db.clientes[targetCliIdx].whatsappOtpCode;
        delete db.clientes[targetCliIdx].whatsappOtpExpires;
        updatedCli = db.clientes[targetCliIdx];
        cId = Number(updatedCli?.id || cId);
      }
      if (digitsOnly && db.whatsappOtps && db.whatsappOtps[digitsOnly]) {
        delete db.whatsappOtps[digitsOnly];
      }

      return commit(`verify_whatsapp_otp:${cId}`, {
        whatsappRegistrado: true,
        client: updatedCli,
      });
    }

    if (postAction === "add_fidelizacion_points") {
      let cId = Number(
        payload.cId ?? payload.idCliente ?? payload.clienteId ?? payload.clientId ?? 0
      );
      const clienteCodigo = String(payload.clienteCodigo ?? payload.codigo ?? "").trim();
      const dniRaw = String(
        payload.dni ?? payload.nroDoc ?? payload.clienteDoc ?? ""
      ).trim();
      const montoCompra = round2(payload.montoCompra ?? payload.importe ?? 0);
      const porcentaje =
        Number(payload.porcentaje || 0) > 0
          ? Number(payload.porcentaje)
          : Number(payload.porcentajeAplicado || 0) > 0
            ? Number(payload.porcentajeAplicado)
            : Number(db.fidelizacionConfig?.porcentajeCompra ?? 0.8);
      const diasVigencia =
        Number(payload.diasVigencia || 0) > 0
          ? Math.round(Number(payload.diasVigencia))
          : Math.max(1, Math.round(Number(db.fidelizacionConfig?.diasVigencia ?? 365)));

      const puntosManual =
        payload.puntosManual !== undefined || payload.puntos !== undefined
          ? Math.round(Number(payload.puntosManual ?? payload.puntos ?? 0))
          : 0;
      const puntosSumados =
        puntosManual > 0
          ? puntosManual
          : Math.round(montoCompra * (porcentaje / 100));

      if (puntosSumados <= 0) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "El monto ingresado no alcanza para generar al menos 1 punto entero.",
          },
          { status: 400 }
        );
      }

      let clientIdx = -1;
      if (cId > 0) {
        clientIdx = db.clientes.findIndex((c: AnyObj) => {
          const aliasIds = Array.isArray(c.aliasIds)
            ? c.aliasIds.map((x: unknown) => Number(x))
            : [];
          return Number(c.id || 0) === cId || aliasIds.includes(cId);
        });
      }
      if (clientIdx < 0 && clienteCodigo && clienteCodigo !== "1") {
        clientIdx = db.clientes.findIndex((c: AnyObj) => {
          const aliasCods = Array.isArray(c.aliasCodigos)
            ? c.aliasCodigos.map((x: unknown) => String(x))
            : [];
          return String(c.codigo || "") === clienteCodigo || aliasCods.includes(clienteCodigo);
        });
      }
      if (clientIdx < 0 && dniRaw) {
        const tKeys = extractDocKeys(dniRaw);
        clientIdx = db.clientes.findIndex((c: AnyObj) =>
          hasDocIntersection(tKeys, extractDocKeys(c.nroDoc))
        );
      }

      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado. Dalo de alta primero." },
          { status: 404 }
        );
      }

      const cliRef = db.clientes[clientIdx];
      cId = Number(cliRef.id);
      if (payload.celular) cliRef.celular = toUpperUtf8(payload.celular);
      if (payload.email) cliRef.email = String(payload.email).trim().toLowerCase();
      if (payload.canalFidelizacion) {
        cliRef.canalFidelizacion = toUpperUtf8(payload.canalFidelizacion);
      }

      const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
      const { iso: vencIso, fmt: vencFmt } = addDaysToIso(todayIso, diasVigencia);
      const compUpper = toUpperUtf8(payload.comprobante || "COMPRA MOSTRADOR");
      const mComp = /(\d{4}-\d{8})/.exec(compUpper);
      const compNormMatch = mComp ? mComp[1] : "";

      if (compNormMatch) {
        const existingMov = db.movimientosFidelizacion.find(
          (fm: AnyObj) =>
            getfidMovClientId(fm) === cId &&
            fm.tipo === "SUMA" &&
            String(fm.comprobante || "").includes(compNormMatch)
        );
        if (existingMov) {
          return NextResponse.json({
            ok: true,
            alreadyExists: true,
            movement: existingMov,
            movimiento: existingMov,
            client: cliRef,
          });
        }
      }

      const maxFid = db.movimientosFidelizacion.reduce(
        (m: number, x: AnyObj) => Math.max(m, Number(x.id || 0)),
        0
      );
      const newFidMov: AnyObj = {
        id: maxFid + 1,
        cId,
        clienteId: cId,
        dni: cliRef.nroDoc || dniRaw,
        clienteNombre: cliRef.nombre || "",
        tipo: "SUMA",
        fechaEmision: todayFmt,
        fechaEmisionIso: todayIso,
        hora,
        fechaVencimiento: vencFmt,
        fechaVencIso: vencIso,
        montoCompra,
        importeCompra: montoCompra,
        porcentajeAplicado: porcentaje,
        puntos: puntosSumados,
        puntosConsumidos: 0,
        puntosRestantes: puntosSumados,
        comprobante: compUpper,
        canalEnviado: toUpperUtf8(
          payload.canalEnviado ??
            payload.canalNotificacion ??
            cliRef.canalFidelizacion ??
            "WHATSAPP"
        ),
        obs: toUpperUtf8(payload.obs ?? payload.observacion ?? ""),
        usuario: actor,
      };

      db.movimientosFidelizacion.push(newFidMov);
      recomputeClientFidTotals(db, clientIdx);
      cliRef.ultimoMovFidelizacion = todayFmt;

      return commit("add_fidelizacion_points", {
        movement: newFidMov,
        movimiento: newFidMov,
        client: cliRef,
      });
    }

    if (postAction === "deduct_fidelizacion_nc_points") {
      let cId = Number(
        payload.cId ?? payload.idCliente ?? payload.clienteId ?? payload.clientId ?? 0
      );
      const clienteCodigo = String(payload.clienteCodigo ?? payload.codigo ?? "").trim();
      const dniRaw = String(
        payload.dni ?? payload.nroDoc ?? payload.clienteDoc ?? ""
      ).trim();
      const montoNc = round2(payload.montoCompra ?? payload.montoNc ?? payload.importe ?? 0);
      const porcentaje =
        Number(payload.porcentaje || 0) > 0
          ? Number(payload.porcentaje)
          : Number(payload.porcentajeAplicado || 0) > 0
            ? Number(payload.porcentajeAplicado)
            : Number(db.fidelizacionConfig?.porcentajeCompra ?? 0.8);
      const puntosManual =
        payload.puntosManual !== undefined || payload.puntos !== undefined
          ? Math.abs(Math.round(Number(payload.puntosManual ?? payload.puntos ?? 0)))
          : 0;
      const puntosRestar =
        puntosManual > 0
          ? puntosManual
          : Math.max(0, Math.round(montoNc * (porcentaje / 100)));

      if (puntosRestar <= 0) {
        return NextResponse.json(
          {
            ok: false,
            message: "El monto de la Nota de Crédito no alcanza para restar al menos 1 punto.",
          },
          { status: 400 }
        );
      }

      let clientIdx = -1;
      if (cId > 0) {
        clientIdx = db.clientes.findIndex((c: AnyObj) => {
          const aliasIds = Array.isArray(c.aliasIds)
            ? c.aliasIds.map((x: unknown) => Number(x))
            : [];
          return Number(c.id || 0) === cId || aliasIds.includes(cId);
        });
      }
      if (clientIdx < 0 && clienteCodigo && clienteCodigo !== "1") {
        clientIdx = db.clientes.findIndex((c: AnyObj) => {
          const aliasCods = Array.isArray(c.aliasCodigos)
            ? c.aliasCodigos.map((x: unknown) => String(x))
            : [];
          return String(c.codigo || "") === clienteCodigo || aliasCods.includes(clienteCodigo);
        });
      }
      if (clientIdx < 0 && dniRaw) {
        const tKeys = extractDocKeys(dniRaw);
        clientIdx = db.clientes.findIndex((c: AnyObj) =>
          hasDocIntersection(tKeys, extractDocKeys(c.nroDoc))
        );
      }

      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado." },
          { status: 404 }
        );
      }

      const cliRef = db.clientes[clientIdx];
      const result = applyFidelizacionNcDeductionToDb(db, clientIdx, {
        puntosRestar,
        montoNc,
        porcentaje,
        comprobante: String(payload.comprobante || "NOTA DE CRÉDITO"),
        comprobanteOrigen: String(payload.comprobanteOrigen || ""),
        canalEnviado: String(
          payload.canalEnviado ?? payload.canalNotificacion ?? cliRef.canalFidelizacion ?? "POS"
        ),
        obs: String(payload.obs ?? payload.observacion ?? ""),
        actor,
      });

      if (result.alreadyExists) {
        return NextResponse.json({
          ok: true,
          alreadyExists: true,
          movement: result.movement,
          movimiento: result.movement,
          client: cliRef,
        });
      }

      return commit("deduct_fidelizacion_nc_points", {
        movement: result.movement,
        movimiento: result.movement,
        puntosRestados: puntosRestar,
        puntosEfectivosRestados: result.puntosEfectivos,
        client: cliRef,
      });
    }

    if (postAction === "deliver_fidelizacion_canje") {
      const targetMovId = Number(payload.movId ?? payload.id ?? payload.canjeId ?? 0);
      const targetMovIds = Array.isArray(payload.movIds)
        ? payload.movIds.map((x: unknown) => Number(x)).filter((n: number) => n > 0)
        : [];
      if (targetMovId > 0 && !targetMovIds.includes(targetMovId)) {
        targetMovIds.push(targetMovId);
      }
      const targetTicket = toUpperUtf8(payload.nroTicketCanje);

      if (!targetMovIds.length && !targetTicket) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Indicá el ID del canje o el N° de Ticket para registrar la entrega.",
          },
          { status: 400 }
        );
      }

      const { fmt: todayFmt, hora } = getArDateParts();
      const fechaEntregaStr = `${todayFmt} ${hora}`;
      const deliveredMovs: AnyObj[] = [];
      const itemsToDeduct: Array<{
        artId: number;
        artCodigo: string;
        cantidad: number;
      }> = [];

      for (const mRef of db.movimientosFidelizacion) {
        if (!mRef || mRef.tipo !== "CANJE") continue;
        const mId = Number(mRef.id || 0);
        const mTk = toUpperUtf8(mRef.nroTicketCanje);
        const matches =
          (targetMovIds.length > 0 && targetMovIds.includes(mId)) ||
          (targetTicket !== "" && mTk !== "" && mTk === targetTicket);
        if (!matches) continue;
        if (toUpperUtf8(mRef.estadoEntrega || "PENDIENTE") === "ENTREGADO") {
          continue;
        }
        if (!mRef.nroTicketCanje) {
          mRef.nroTicketCanje = `CJ-${String(mId).padStart(5, "0")}`;
        }
        mRef.estadoEntrega = "ENTREGADO";
        mRef.stockDescontado = true;
        mRef.fechaEntrega = fechaEntregaStr;
        mRef.entregadoAt = new Date().toISOString();
        mRef.entregadoPor = actor;
        deliveredMovs.push(mRef);
        itemsToDeduct.push({
          artId: Number(mRef.artId ?? mRef.articuloId ?? 0),
          artCodigo: toUpperUtf8(mRef.artCodigo ?? mRef.articuloCodigo ?? ""),
          cantidad: Math.max(1, Number(mRef.cantidad || 1)),
        });
      }

      if (!deliveredMovs.length) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Este canje ya figura como ENTREGADO o no fue encontrado.",
          },
          { status: 400 }
        );
      }

      const updatedArticles = await deductCatalogStockForCanje(
        tenant,
        itemsToDeduct,
        actor,
        "deliver_canje_stock_deduct"
      );

      return commit("deliver_fidelizacion_canje", {
        canje: deliveredMovs[0],
        deliveredMovements: deliveredMovs,
        updatedArticles,
        fechaEntrega: fechaEntregaStr,
        entregadoPor: actor,
      });
    }

    if (
      postAction === "redeem_fidelizacion_product" ||
      postAction === "redeem_fidelizacion_cart"
    ) {
      const cId = Number(
        payload.cId ?? payload.idCliente ?? payload.clienteId ?? payload.clientId ?? 0
      );
      const clientIdx = db.clientes.findIndex(
        (c: AnyObj) => cId > 0 && Number(c.id || 0) === cId
      );
      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado" },
          { status: 404 }
        );
      }

      const isCart = postAction === "redeem_fidelizacion_cart";
      const rawItems: AnyObj[] = isCart
        ? Array.isArray(payload.items)
          ? payload.items
          : []
        : [
            {
              artId: Number(payload.artId ?? payload.idArticulo ?? 0),
              artCodigo: payload.artCodigo ?? payload.codigoArticulo ?? "",
              artNombre:
                payload.artNombre ??
                payload.nombreArticulo ??
                payload.productoNombre ??
                payload.detalle ??
                "PRODUCTO DE CANJE",
              cantidad: Math.max(1, Number(payload.cantidad || 1)),
              puntosSub: Math.max(
                1,
                Math.round(
                  Number(
                    payload.puntosRequeridos ??
                      payload.puntos ??
                      payload.totalPuntos ??
                      0
                  )
                )
              ),
            },
          ];

      if (!rawItems.length) {
        return NextResponse.json(
          {
            ok: false,
            message: "Seleccioná al menos un premio del catálogo para canjear.",
          },
          { status: 400 }
        );
      }

      let puntosRequeridos = 0;
      const cleanItems: AnyObj[] = [];
      for (const it of rawItems) {
        const qty = Math.max(1, Math.round(Number(it.cantidad ?? it.qty ?? 1)));
        const ptsSubRaw = Number(it.puntosSub || 0);
        const ptsUnit =
          ptsSubRaw > 0
            ? Math.max(1, Math.round(ptsSubRaw / qty))
            : Math.max(1, Math.round(Number(it.puntosUnit ?? it.puntos ?? 0)));
        const ptsSub = ptsSubRaw > 0 ? Math.round(ptsSubRaw) : qty * ptsUnit;
        puntosRequeridos += ptsSub;
        cleanItems.push({
          artId: Number(it.artId ?? it.id ?? 0),
          artCodigo: toUpperUtf8(it.artCodigo ?? it.c ?? ""),
          artNombre: toUpperUtf8(it.artNombre ?? it.n ?? "PREMIO CLUB FIDEL"),
          cantidad: qty,
          puntosUnit: ptsUnit,
          puntosSub: ptsSub,
        });
      }

      if (puntosRequeridos <= 0) {
        return NextResponse.json(
          { ok: false, message: "Datos de canje inválidos." },
          { status: 400 }
        );
      }

      const { iso: todayIso, fmt: todayFmt, hora: horaNow } = getArDateParts();
      let puntosDisponibles = 0;
      for (const m of db.movimientosFidelizacion) {
        if (getfidMovClientId(m) === cId && m.tipo === "SUMA") {
          const rem = Math.round(Number(m.puntosRestantes ?? m.puntos ?? 0));
          const vIso = String(m.fechaVencIso ?? m.fechaVencimientoIso ?? "2099-12-31");
          if (rem > 0 && vIso >= todayIso) puntosDisponibles += rem;
        }
      }
      const cliRef = db.clientes[clientIdx];
      const cliBirthRaw = extractClientBirthDateRaw(cliRef);
      if (isAlcoholRestrictedByBirthDate(cliBirthRaw, todayIso)) {
        const { payload: rawCatalogForAge } = await getTenantDoc<AnyObj>(
          tenant,
          "catalog_db",
          { articulos: [], rubros: [] }
        );
        const alcoholArtIds = buildAlcoholicArticleIdsSet(rawCatalogForAge);
        const blockedAlcoholItem = cleanItems.find(
          (ci) =>
            (Number(ci.artId) > 0 && alcoholArtIds.has(Number(ci.artId))) ||
            isAlcoholicArticleOrPremio({ nombre: ci.artNombre })
        );
        if (blockedAlcoholItem) {
          return NextResponse.json(
            {
              ok: false,
              message: !cliBirthRaw
                ? "Debés registrar tu Fecha de Nacimiento en la App para verificar mayoría de edad (+18) antes de canjear bebidas alcohólicas."
                : "Los premios de bebidas alcohólicas están habilitados únicamente para mayores de 18 años.",
            },
            { status: 403 }
          );
        }
      }
      const cliPtsField = Math.round(Number(cliRef.puntosFidelizacion || 0));
      if (puntosDisponibles <= 0 && cliPtsField > 0) {
        puntosDisponibles = cliPtsField;
      }

      if (puntosDisponibles < puntosRequeridos) {
        return NextResponse.json(
          {
            ok: false,
            message: `Puntos vigentes insuficientes. Disponibles: ${puntosDisponibles} pts · Requeridos: ${puntosRequeridos} pts.`,
          },
          { status: 400 }
        );
      }

      // Consumo FIFO
      let porConsumir = puntosRequeridos;
      for (const mRef of db.movimientosFidelizacion) {
        if (porConsumir <= 0) break;
        if (getfidMovClientId(mRef) === cId && mRef.tipo === "SUMA") {
          const rem = Math.round(Number(mRef.puntosRestantes ?? mRef.puntos ?? 0));
          const vIso = String(
            mRef.fechaVencIso ?? mRef.fechaVencimientoIso ?? "2099-12-31"
          );
          if (rem > 0 && vIso >= todayIso) {
            const usar = Math.min(rem, porConsumir);
            mRef.puntosConsumidos = Math.round(Number(mRef.puntosConsumidos || 0)) + usar;
            mRef.puntosRestantes = rem - usar;
            porConsumir -= usar;
          }
        }
      }

      let maxFidId = 0;
      let maxTicketNum = 0;
      let canjeCount = 0;
      for (const fm of db.movimientosFidelizacion) {
        const fid = Number(fm?.id || 0);
        if (fid > maxFidId) maxFidId = fid;
        if (fm?.tipo === "CANJE") {
          canjeCount++;
          const mTk = /(\d+)/.exec(String(fm.nroTicketCanje || ""));
          if (mTk) {
            const tkNum = Number(mTk[1]);
            if (tkNum > maxTicketNum) maxTicketNum = tkNum;
          }
        }
      }
      const nextTicketNum = Math.max(maxTicketNum + 1, canjeCount + 1);
      const nroTicketCanje = `CJ-${String(nextTicketNum).padStart(5, "0")}`;
      const entregarAhora = !isCart && Boolean(payload.entregarAhora || payload.entregado);

      const createdMovs: AnyObj[] = [];
      const summaryParts: string[] = [];
      for (const ci of cleanItems) {
        maxFidId++;
        summaryParts.push(`${ci.cantidad}x ${ci.artNombre}`);
        const mov: AnyObj = {
          id: maxFidId,
          cId,
          clientId: cId,
          clienteId: cId,
          clienteCodigo: String(cliRef.codigo ?? cId),
          dni: cliRef.nroDoc || "",
          clienteNombre: cliRef.nombre || "",
          tipo: "CANJE",
          nroTicketCanje,
          fechaEmision: todayFmt,
          fechaEmisionIso: todayIso,
          hora: horaNow,
          fechaVencimiento: "-",
          fechaVencIso: "",
          fechaVencimientoIso: null,
          montoCompra: 0,
          puntos: -ci.puntosSub,
          puntosConsumidos: 0,
          puntosRestantes: 0,
          artId: ci.artId,
          articuloId: ci.artId,
          artCodigo: ci.artCodigo,
          articuloCodigo: ci.artCodigo,
          artNombre: ci.artNombre,
          productoNombre: ci.artNombre,
          detalle: `${ci.cantidad}x ${ci.artNombre}`,
          cantidad: ci.cantidad,
          estadoEntrega: entregarAhora ? "ENTREGADO" : "PENDIENTE",
          stockDescontado: entregarAhora,
          fechaEntrega: entregarAhora ? `${todayFmt} ${horaNow}` : "",
          entregadoPor: entregarAhora ? actor : "",
          origenCanje: isCart ? "WEB" : "ERP",
          comprobante: toUpperUtf8(
            payload.comprobante ||
              `TICKET ${nroTicketCanje} · CANJE ${isCart ? "WEB " : ""}#${ci.artCodigo} (${ci.artNombre})`
          ),
          canalEnviado: toUpperUtf8(
            payload.canalEnviado ??
              payload.canalNotificacion ??
              cliRef.canalFidelizacion ??
              (isCart ? "WEB" : "WHATSAPP")
          ),
          obs: toUpperUtf8(
            payload.obs ||
              `TICKET ${nroTicketCanje} · CANJE: ${ci.cantidad}x ${ci.artNombre}`
          ),
          observacion: toUpperUtf8(
            payload.obs ||
              `TICKET ${nroTicketCanje} · CANJE: ${ci.cantidad}x ${ci.artNombre}`
          ),
          estado: "APLICADO",
          usuario: actor,
        };
        db.movimientosFidelizacion.push(mov);
        createdMovs.push(mov);
      }

      const hadSumaMovs = db.movimientosFidelizacion.some(
        (m: AnyObj) => getfidMovClientId(m) === cId && String(m?.tipo || "").toUpperCase() === "SUMA"
      );
      let nuevoSaldoPuntos = Math.max(0, puntosDisponibles - puntosRequeridos);
      if (hadSumaMovs) {
        const recomputed = recomputeClientFidTotals(db, clientIdx);
        nuevoSaldoPuntos = recomputed.vigentes;
      } else {
        cliRef.puntosFidelizacion = nuevoSaldoPuntos;
        cliRef.puntosCanjeadosHist =
          Math.round(Number(cliRef.puntosCanjeadosHist || 0)) + puntosRequeridos;
      }
      cliRef.ultimoMovFidelizacion = todayFmt;

      if (entregarAhora) {
        await deductCatalogStockForCanje(
          tenant,
          cleanItems.map((ci) => ({
            artId: ci.artId,
            artCodigo: ci.artCodigo,
            cantidad: ci.cantidad,
          })),
          actor,
          `canje_stock_deduct:${nroTicketCanje}`
        );
      }

      const ticketObj = {
        nroTicketCanje,
        fechaEmision: todayFmt,
        hora: horaNow,
        cId,
        clienteCodigo: String(cliRef.codigo ?? cId),
        clienteNombre: String(cliRef.nombre || ""),
        dni: String(cliRef.nroDoc || ""),
        items: cleanItems,
        puntosTotales: puntosRequeridos,
        saldoRestante: nuevoSaldoPuntos,
        estadoEntrega: entregarAhora ? "ENTREGADO" : "PENDIENTE",
      };

      return commit(postAction, {
        nroTicketCanje,
        canje: createdMovs[0],
        movement: createdMovs[0],
        movements: createdMovs,
        client: cliRef,
        summary: summaryParts.join(" · "),
        ticket: ticketObj,
      });
    }

    if (postAction === "get_referrer_info") {
      const rawRef = String(
        payload.ref ?? payload.codigoReferido ?? payload.refCode ?? ""
      ).trim();

      if (tenant.slug === "casanueva" && isConvenioNegro11Code(rawRef)) {
        const { iso: todayIso } = getArDateParts();
        const inscripcionAbierta = todayIso < CONVENIO_NEGRO11_DEADLINE_ISO;
        return NextResponse.json({
          ok: true,
          found: inscripcionAbierta,
          isConvenio: true,
          convenioKey: "negro11",
          inscripcionAbierta,
          codigoReferido: CONVENIO_NEGRO11_CODE,
          agenciaNombre: 'Agencia de Quinielas "Negro el 11"',
          bonoPuntos: CONVENIO_NEGRO11_BONUS_PTS,
          premioSorteo: '$ 50.000 para jugadas en Agencia "Negro el 11"',
          cierreTexto: "Viernes 15/01/2027 · 00:00 hs",
          sorteoProgramadoTexto: CONVENIO_NEGRO11_SORTEO_TEXTO,
        });
      }

      const refIdx = resolveReferrerClientIndex(db, rawRef, -1);
      const bonoPts = Math.max(
        1,
        Math.round(Number(db.fidelizacionConfig?.bonoReferido ?? 1000))
      );
      if (refIdx < 0 || !db.clientes[refIdx]) {
        return NextResponse.json({ ok: true, found: false });
      }
      const refCli = db.clientes[refIdx];
      const refCod = Number(refCli.codigo || refCli.id || 0);
      const refNombre = String(refCli.nombre || "SOCIO CLUB FIDEL");
      const { iso: todayIsoRef } = getArDateParts();
      const refIsEmbajador = isClientActiveCasaNuevaEmbajador(tenant, refCli, todayIsoRef);
      const refEmbAnio = refIsEmbajador
        ? Number(refCli.embajadorAnioNacimiento || 0) || extractClientBirthYear(refCli) || 0
        : 0;
      const finalBonoInvitado = refIsEmbajador ? EMBAJADOR_CN_PTS_INVITADO : bonoPts;
      return NextResponse.json({
        ok: true,
        found: true,
        isEmbajador: refIsEmbajador,
        embajadorAnio: refEmbAnio || undefined,
        embajadorVigente: refIsEmbajador,
        vigenciaHastaIso: refIsEmbajador ? EMBAJADOR_CN_DEADLINE_ISO : undefined,
        vigenciaHastaFmt: refIsEmbajador ? EMBAJADOR_CN_DEADLINE_FMT : undefined,
        codigoReferido: `CF-${refCod}`,
        referrerCodigo: refCod,
        referrerNombre: refNombre,
        bonoPuntos: finalBonoInvitado,
        puntosInvitado: finalBonoInvitado,
        puntosEmbajador: refIsEmbajador ? EMBAJADOR_CN_PTS_EMBAJADOR : bonoPts,
        referrer: {
          nombre: refNombre,
          refCode: `CF-${refCod}`,
          codigo: refCod,
          isEmbajador: refIsEmbajador,
          embajadorAnio: refEmbAnio || undefined,
          fotoUrl: String(refCli.fotoUrl || "").trim(),
        },
      });
    }

    if (postAction === "claim_pwa_install_bonus") {
      const cId = Number(payload.cId || 0);
      const cCodigo = Number(payload.codigo || 0);
      const cDocKeys = extractDocKeys(payload.nroDoc);
      const cEmail = toUpperUtf8(payload.email);

      let clientIdx = -1;
      for (let i = 0; i < db.clientes.length; i++) {
        const c = db.clientes[i];
        const aliasIds = Array.isArray(c.aliasIds)
          ? c.aliasIds.map((x: unknown) => Number(x))
          : [];
        const aliasCods = Array.isArray(c.aliasCodigos)
          ? c.aliasCodigos.map((x: unknown) => Number(x))
          : [];
        if (cId > 0 && (Number(c.id || 0) === cId || aliasIds.includes(cId))) {
          clientIdx = i;
          break;
        }
        if (
          cCodigo > 0 &&
          (Number(c.codigo || 0) === cCodigo || aliasCods.includes(cCodigo))
        ) {
          clientIdx = i;
          break;
        }
      }
      if (clientIdx < 0 && cDocKeys.length > 0) {
        clientIdx = db.clientes.findIndex((c: AnyObj) =>
          hasDocIntersection(cDocKeys, extractDocKeys(c.nroDoc))
        );
      }
      if (clientIdx < 0 && cEmail && cEmail.includes("@")) {
        clientIdx = db.clientes.findIndex(
          (c: AnyObj) => toUpperUtf8(c.email) === cEmail
        );
      }

      if (clientIdx < 0 || !db.clientes[clientIdx]) {
        return NextResponse.json(
          { ok: false, message: "Socio no encontrado en el padrón." },
          { status: 404 }
        );
      }

      const cli = db.clientes[clientIdx];
      const targetId = Number(cli.id || 0);
      const targetCod = Number(cli.codigo || 0);
      if (targetCod > 0 && targetCod <= 3) {
        return NextResponse.json({
          ok: false,
          message:
            "Los clientes genéricos de mostrador no participan de la promoción.",
        });
      }

      const compKey = `BONO-APP-${targetId}`;
      const alreadyHasMov = db.movimientosFidelizacion.some(
        (fm: AnyObj) =>
          getfidMovClientId(fm) === targetId &&
          toUpperUtf8(fm.comprobante) === compKey
      );

      if (cli.bonoAppInstaladaOtorgado || alreadyHasMov) {
        if (!cli.bonoAppInstaladaOtorgado) {
          cli.bonoAppInstaladaOtorgado = true;
          return commit(`sync_bono_app_flag:${targetId}`, {
            granted: false,
            alreadyGranted: true,
            client: cli,
          });
        }
        return NextResponse.json({
          ok: true,
          granted: false,
          alreadyGranted: true,
          client: cli,
        });
      }

      const bonoAppPts = Math.max(
        1,
        Math.round(Number(db.fidelizacionConfig?.bonoInstalarApp ?? 1000))
      );
      const brandLabel = toUpperUtf8(tenant.business_name || "CASA NUEVA");
      const mov = grantClubFidelBonusPoints(
        db,
        clientIdx,
        bonoAppPts,
        compKey,
        `BONO POR INSTALAR APP OFICIAL ${brandLabel} (+${bonoAppPts} PTS)`,
        "APP_PWA"
      );

      const { fmt, hora } = getArDateParts();
      cli.bonoAppInstaladaOtorgado = true;
      cli.bonoAppInstaladaFecha = `${fmt} ${hora}`;

      return commit(`claim_pwa_install_bonus:${targetId}`, {
        granted: true,
        puntosOtorgados: bonoAppPts,
        movement: mov,
        client: cli,
      });
    }

    if (postAction === "apply_referral_code") {
      const cId = Number(payload.cId || 0);
      const rawRef = String(
        payload.codigoReferido ?? payload.refCode ?? payload.ref ?? ""
      ).trim();
      if (cId <= 0 || !rawRef) {
        return NextResponse.json(
          {
            ok: false,
            message: "Ingresá un código de invitación válido (Ej: CF-106).",
          },
          { status: 400 }
        );
      }

      const clientIdx = db.clientes.findIndex(
        (c: AnyObj) => Number(c.id || 0) === cId
      );
      if (clientIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Socio no encontrado." },
          { status: 404 }
        );
      }

      if (tenant.slug === "casanueva" && isConvenioNegro11Code(rawRef)) {
        const cliTarget = db.clientes[clientIdx];
        const altaAppIso = String(cliTarget?.fechaAltaAppIso || "").trim();
        const isRecentNewUser =
          altaAppIso >= CONVENIO_NEGRO11_START_ISO &&
          altaAppIso < CONVENIO_NEGRO11_DEADLINE_ISO;
        const resConv = processConvenioNegro11Bonus(tenant, db, clientIdx, rawRef, {
          isNewAppRegistration: isRecentNewUser,
          origen: "CODIGO_MANUAL_APP",
        });
        if (!resConv.granted) {
          return NextResponse.json(
            {
              ok: false,
              message:
                resConv.message ||
                'No se pudo aplicar el código del Convenio Agencia "Negro el 11".',
              detail: resConv,
            },
            { status: 400 }
          );
        }
        return commit(`apply_referral_code:${cId}`, {
          granted: true,
          message: `🎉 ¡Convenio Negro el 11 activado! Sumaste +2.000 puntos y tu cupón ${resConv.cuponCodigo} ya participa por $ 50.000.`,
          referralBonus: resConv,
          client: db.clientes[clientIdx],
        });
      }

      const resBonus = processReferralDualBonus(db, clientIdx, rawRef, tenant);
      if (!resBonus.granted) {
        const msg = resBonus.alreadyGranted
          ? "Ya utilizaste un código de invitación de bienvenida anteriormente."
          : resBonus.selfReferral
            ? "No podés utilizar tu propio código de invitación."
            : "El código de invitación ingresado no corresponde a un socio activo.";
        return NextResponse.json(
          { ok: false, message: msg, detail: resBonus },
          { status: 400 }
        );
      }

      const okMsg = resBonus.isEmbajador
        ? `🎉 ¡Código de Embajador aplicado! Sumaste +${Number(resBonus.puntosInvitado || 1500).toLocaleString("es-AR")} puntos y ${resBonus.referrerNombre} sumó +${Number(resBonus.puntosEmbajador || 2000).toLocaleString("es-AR")} puntos.`
        : `🎉 ¡Sumaste +${Number(resBonus.puntosOtorgados || 1000).toLocaleString("es-AR")} puntos y tu amigo también sumó +${Number(resBonus.puntosOtorgados || 1000).toLocaleString("es-AR")} puntos!`;

      return commit(`apply_referral_code:${cId}`, {
        granted: true,
        message: okMsg,
        referralBonus: resBonus,
        client: db.clientes[clientIdx],
      });
    }

    if (postAction === "get_client_portal_data") {
      const cId = Number(payload.cId ?? payload.clienteId ?? payload.id ?? 0);
      const cCodigo = Number(payload.codigo || 0);
      const cDocKeys = extractDocKeys(payload.nroDoc);
      const cSub = String(payload.googleSub || "").trim();
      const cEmail = toUpperUtf8(payload.email);

      let clientIndex = -1;
      for (let idx = 0; idx < db.clientes.length; idx++) {
        const c = db.clientes[idx];
        const aliasIds = Array.isArray(c.aliasIds)
          ? c.aliasIds.map((x: unknown) => Number(x))
          : [];
        const aliasCods = Array.isArray(c.aliasCodigos)
          ? c.aliasCodigos.map((x: unknown) => Number(x))
          : [];
        if (cId > 0 && (Number(c.id || 0) === cId || aliasIds.includes(cId))) {
          clientIndex = idx;
          break;
        }
        if (
          cCodigo > 0 &&
          (Number(c.codigo || 0) === cCodigo || aliasCods.includes(cCodigo))
        ) {
          clientIndex = idx;
          break;
        }
      }
      if (clientIndex < 0 && cSub) {
        clientIndex = db.clientes.findIndex(
          (c: AnyObj) => String(c.googleSub || "").trim() === cSub
        );
      }
      if (clientIndex < 0 && cEmail && cEmail.includes("@")) {
        clientIndex = db.clientes.findIndex(
          (c: AnyObj) =>
            toUpperUtf8(c.email) === cEmail ||
            toUpperUtf8(c.emailSecundario) === cEmail
        );
      }
      if (clientIndex < 0 && cDocKeys.length > 0) {
        clientIndex = db.clientes.findIndex((c: AnyObj) =>
          hasDocIntersection(cDocKeys, extractDocKeys(c.nroDoc))
        );
      }

      if (clientIndex < 0 || !db.clientes[clientIndex]) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado" },
          { status: 404 }
        );
      }

      const clientObj = db.clientes[clientIndex];
      const targetId = Number(clientObj.id || 0);
      const targetCodigo = String(clientObj.codigo || "");
      const targetDocKeys = extractDocKeys(clientObj.nroDoc);
      const targetDoc = cleanDocDigits(clientObj.nroDoc);
      const targetNombre = toUpperUtf8(clientObj.nombre);

      const accreditedPvNros = new Set<string>();
      const deductedNcPvNros = new Set<string>();
      const fidHoraByPvNro = new Map<string, string>();
      let maxFidId = 0;
      for (const mf of db.movimientosFidelizacion) {
        const fid = Number(mf?.id || 0);
        if (fid > maxFidId) maxFidId = fid;
        const mfCid = getfidMovClientId(mf);
        const mfDoc = cleanDocDigits(mf?.dni);
        if (
          mfCid === targetId ||
          (targetDoc.length >= 6 && mfDoc === targetDoc)
        ) {
          const mfTipo = String(mf?.tipo || "").toUpperCase();
          const mfHoraClean = /^\d{1,2}:\d{2}/.test(String(mf?.hora || "").trim())
            ? String(mf.hora).trim().slice(0, 5)
            : "";
          if (mfTipo === "SUMA") {
            const mC = /(\d{4}-\d{8})/.exec(String(mf.comprobante || ""));
            if (mC) {
              accreditedPvNros.add(mC[1]);
              if (mfHoraClean && !fidHoraByPvNro.has(mC[1])) {
                fidHoraByPvNro.set(mC[1], mfHoraClean);
              }
            }
          } else if (mfTipo === "NOTA_CREDITO") {
            const mNc = /(\d{4}-\d{8})/.exec(String(mf.comprobante || ""));
            if (mNc) {
              deductedNcPvNros.add(mNc[1]);
              if (mfHoraClean && !fidHoraByPvNro.has(mNc[1])) {
                fidHoraByPvNro.set(mNc[1], mfHoraClean);
              }
            }
          }
        }
      }

      const resolveComprobanteFechaHora = (
        rawFechaHora: unknown,
        rawFechaIso: unknown,
        fallbackHora?: unknown,
        createdAtIso?: unknown
      ): { fechaHora: string; fechaIso: string } => {
        const fhStr = String(rawFechaHora || "").trim();
        let fIso = String(rawFechaIso || "").trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fIso)) {
          const mAr = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(fhStr);
          if (mAr) {
            fIso = `${mAr[3]}-${mAr[2]}-${mAr[1]}`;
          } else if (/^\d{4}-\d{2}-\d{2}/.test(fhStr)) {
            fIso = fhStr.slice(0, 10);
          } else {
            fIso = "";
          }
        }
        const mHasTime = /(\d{1,2}:\d{2})/.exec(fhStr);
        if (mHasTime) {
          return { fechaHora: fhStr, fechaIso: fIso };
        }
        let baseDate = "";
        const mArDate = /^(\d{2}\/\d{2}\/\d{4})/.exec(fhStr);
        if (mArDate) {
          baseDate = mArDate[1];
        } else if (fIso) {
          const [y, m, d] = fIso.split("-");
          baseDate = `${d}/${m}/${y}`;
        } else {
          baseDate = fhStr;
        }
        let resolvedHora = "";
        const fbHoraMatch = /^(\d{1,2}:\d{2})/.exec(String(fallbackHora || "").trim());
        if (fbHoraMatch) {
          resolvedHora = fbHoraMatch[1].padStart(5, "0");
        } else if (createdAtIso) {
          const parsedMs = Date.parse(String(createdAtIso));
          if (Number.isFinite(parsedMs)) {
            const arParts = getArDateParts(parsedMs);
            if (!fIso || arParts.iso === fIso) {
              resolvedHora = arParts.hora;
              if (!baseDate) baseDate = arParts.fmt;
              if (!fIso) fIso = arParts.iso;
            }
          }
        }
        const finalFh = baseDate
          ? resolvedHora
            ? `${baseDate} ${resolvedHora}`
            : baseDate
          : "";
        return { fechaHora: finalFh, fechaIso: fIso };
      };

      const misCompras: AnyObj[] = [];
      const seenCompKeys = new Set<string>();
      const seenPvNros = new Set<string>();
      let reconciledNewPoints = false;

      const diasVigCfg = Math.max(
        1,
        Math.round(Number(db.fidelizacionConfig?.diasVigencia ?? 365))
      );

      // Ventas POS desde eventos pendientes (erp_pos_events), ventas_db (caliente) y ventas_archive_db (histórico)
      try {
        const ventasFallback = buildCleanTenantSeed({
          businessName: tenant.business_name,
        }).docs.ventas_db as AnyObj;
        const [vDbRes, vArchRes, pendingVentasEvents] = await Promise.all([
          getTenantDoc<AnyObj>(tenant, "ventas_db", ventasFallback),
          getTenantDoc<AnyObj>(tenant, "ventas_archive_db", {
            comprobantesPorCaja: { caja1: [], caja2: [], caja3: [], caja_central: [] },
          }).catch(() => ({ payload: null as AnyObj | null })),
          listPendingPosEvents(tenant, "ventas").catch(() => []),
        ]);
        const vDb = vDbRes?.payload;
        const vArch = vArchRes?.payload;
        const allSales: AnyObj[] = [];

        // 1. Eventos POS pendientes de compactación (más recientes primero, aplicando cambios de medio de pago)
        const pendingPayUpdates = new Map<string, AnyObj>();
        if (Array.isArray(pendingVentasEvents) && pendingVentasEvents.length > 0) {
          for (const ev of pendingVentasEvents) {
            if (ev?.event_type === "update_comprobante_medio_pago" && ev.payload && typeof ev.payload === "object") {
              const p = ev.payload as AnyObj;
              const uKey = String(p.uid || "").trim();
              if (uKey) pendingPayUpdates.set(`uid:${uKey}`, p);
              const nKey = String(p.numeroCompleto || "").trim();
              if (nKey) pendingPayUpdates.set(`nro:${nKey}`, p);
            }
          }
          for (let i = pendingVentasEvents.length - 1; i >= 0; i--) {
            const ev = pendingVentasEvents[i];
            if (ev?.event_type !== "record_pos_sale") continue;
            const sr = ev.payload && typeof ev.payload === "object" ? (ev.payload as AnyObj).saleRecord : null;
            if (!sr || typeof sr !== "object") continue;
            const payPatch =
              pendingPayUpdates.get(`uid:${String(sr.uid || "").trim()}`) ||
              pendingPayUpdates.get(`nro:${String(sr.numeroCompleto || "").trim()}`);
            allSales.push(
              payPatch
                ? {
                    ...sr,
                    medioPago: payPatch.medioPago || sr.medioPago,
                    payment: payPatch.payment || sr.payment,
                  }
                : sr
            );
          }
        }

        // 2. Ventas en ventas_db (snapshot caliente)
        if (vDb && typeof vDb === "object") {
          if (vDb.comprobantesPorCaja && typeof vDb.comprobantesPorCaja === "object") {
            for (const cKey of ["caja1", "caja2", "caja3", "caja_central"]) {
              const arr = vDb.comprobantesPorCaja[cKey];
              if (Array.isArray(arr)) {
                for (const s of arr) if (s && typeof s === "object") allSales.push(s);
              }
            }
          }
          if (vDb.turnosCajas && typeof vDb.turnosCajas === "object") {
            for (const cajaArr of Object.values(vDb.turnosCajas)) {
              if (Array.isArray(cajaArr)) {
                for (const s of cajaArr) if (s && typeof s === "object") allSales.push(s);
              }
            }
          }
          if (Array.isArray(vDb.cajaCentral)) {
            for (const s of vDb.cajaCentral) if (s && typeof s === "object") allSales.push(s);
          }
          if (Array.isArray(vDb.comprobantesEmitidos)) {
            for (const s of vDb.comprobantesEmitidos) {
              if (s && typeof s === "object") allSales.push(s);
            }
          }
        }

        // 3. Ventas en ventas_archive_db (archivo histórico)
        if (vArch && typeof vArch === "object" && vArch.comprobantesPorCaja && typeof vArch.comprobantesPorCaja === "object") {
          for (const cKey of ["caja1", "caja2", "caja3", "caja_central"]) {
            const arr = vArch.comprobantesPorCaja[cKey];
            if (Array.isArray(arr)) {
              for (const s of arr) if (s && typeof s === "object") allSales.push(s);
            }
          }
        }

        if (allSales.length > 0) {

          for (const sale of allSales) {
            if ((sale.entryType || "venta") !== "venta") continue;
            const sCod = String(sale.clienteCodigo || "");
            const sDocKeys = extractDocKeys(sale.clienteDoc);
            const sNom = toUpperUtf8(sale.cliente);

            let matches = false;
            if (targetCodigo && targetCodigo !== "1" && sCod === targetCodigo) {
              matches = true;
            } else if (hasDocIntersection(targetDocKeys, sDocKeys)) {
              matches = true;
            } else if (
              targetNombre &&
              targetNombre !== "CONSUMIDOR FINAL" &&
              sNom === targetNombre
            ) {
              matches = true;
            }

            if (!matches) continue;

            const pv = cleanDocDigits(sale.pv || "0002").padStart(4, "0").slice(-4);
            const nroNum = Number(sale.nro || 0);
            const nro = String(nroNum).padStart(8, "0");
            const pvNro = `${pv}-${nro}`;
            const compKey = String(sale.uid || pvNro);
            if (seenCompKeys.has(compKey) || seenPvNros.has(pvNro)) continue;
            seenCompKeys.add(compKey);
            seenPvNros.add(pvNro);

            const importeVenta = round2(sale.importe || 0);
            const tipoBaseVenta = String(sale.tipoBase || "Factura");
            const letraVenta = toUpperUtf8(sale.letra || "B") || "B";
            const cajaIdVenta = toUpperUtf8(sale.cajaId || "caja1");
            const cajaLabel =
              cajaIdVenta === "CAJA3"
                ? "CAJA 3"
                : cajaIdVenta === "CAJA2"
                  ? "CAJA 2"
                  : "CAJA 1";

            const isNotaCredito = /cr[eé]dito/i.test(tipoBaseVenta);
            if (
              targetCodigo !== "1" &&
              !isNotaCredito &&
              !sale.origenOliver &&
              importeVenta > 0 &&
              !accreditedPvNros.has(pvNro)
            ) {
              const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
              const fEmisionIso = String(sale.fechaIso || todayIso);
              const calcPortalPts = calcSaleFidPointsWithRubroRules(
                db.fidelizacionConfig || {},
                importeVenta,
                Array.isArray(sale.items) ? sale.items : [],
                fEmisionIso
              );
              if (calcPortalPts.points > 0) {
                maxFidId++;
                const fhParts = String(sale.fechaHora || "").split(" ");
                const fEmisionFmt = fhParts[0] || todayFmt;
                const horaEmision = fhParts[1] || hora;
                const { iso: vIso, fmt: vFmt } = addDaysToIso(fEmisionIso, diasVigCfg);
                const prefixComp = /interno/i.test(tipoBaseVenta) ? "CI" : "FA";
                const compLabelFid = `${prefixComp} ${letraVenta} ${pvNro}`;

                db.movimientosFidelizacion.push({
                  id: maxFidId,
                  cId: targetId,
                  clienteId: targetId,
                  dni: clientObj.nroDoc || sale.clienteDoc || "",
                  clienteNombre: clientObj.nombre || sale.cliente || "",
                  tipo: "SUMA",
                  fechaEmision: fEmisionFmt,
                  fechaEmisionIso: fEmisionIso,
                  hora: horaEmision,
                  fechaVencimiento: vFmt,
                  fechaVencIso: vIso,
                  montoCompra: importeVenta,
                  porcentajeAplicado: calcPortalPts.effectivePct,
                  puntos: calcPortalPts.points,
                  puntosConsumidos: 0,
                  puntosRestantes: calcPortalPts.points,
                  comprobante: compLabelFid,
                  canalEnviado: toUpperUtf8(clientObj.canalFidelizacion || "WHATSAPP"),
                  obs: `VENTA POS ${cajaLabel} ($ ${importeVenta.toLocaleString("es-AR", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })})`,
                });
                accreditedPvNros.add(pvNro);
                reconciledNewPoints = true;
              }
            } else if (
              targetCodigo !== "1" &&
              isNotaCredito &&
              !sale.origenOliver &&
              importeVenta > 0 &&
              !deductedNcPvNros.has(pvNro)
            ) {
              const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
              const fEmisionIso = String(sale.fechaIso || todayIso);
              if (fEmisionIso >= "2026-11-30") {
                const calcNcPts = calcSaleFidPointsWithRubroRules(
                  db.fidelizacionConfig || {},
                  importeVenta,
                  Array.isArray(sale.items) ? sale.items : [],
                  fEmisionIso
                );
                if (calcNcPts.points > 0) {
                  const fhParts = String(sale.fechaHora || "").split(" ");
                  const fEmisionFmt = fhParts[0] || todayFmt;
                  const horaEmision = fhParts[1] || hora;
                  const compLabelNc = `NC ${letraVenta} ${pvNro}`;
                  const origRef = String(
                    sale.ncSourceComprobante || sale.observacion || sale.obs || ""
                  );
                  const clientIdxLookup = db.clientes.findIndex(
                    (c: AnyObj) => Number(c?.id || 0) === targetId
                  );
                  if (clientIdxLookup >= 0) {
                    applyFidelizacionNcDeductionToDb(db, clientIdxLookup, {
                      puntosRestar: calcNcPts.points,
                      montoNc: importeVenta,
                      porcentaje: calcNcPts.effectivePct,
                      comprobante: compLabelNc,
                      comprobanteOrigen: origRef,
                      canalEnviado: toUpperUtf8(clientObj.canalFidelizacion || "POS"),
                      obs: `NOTA DE CRÉDITO POS ${cajaLabel} ($ ${importeVenta.toLocaleString("es-AR", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })})`,
                      actor: String(sale.usuario || actor),
                      fechaEmisionIso: fEmisionIso,
                      fechaEmisionFmt: fEmisionFmt,
                      hora: horaEmision,
                    });
                    deductedNcPvNros.add(pvNro);
                    reconciledNewPoints = true;
                  }
                }
              }
            }

            const resolvedSaleTime = resolveComprobanteFechaHora(
              sale.fechaHora || sale.fechaIso || "",
              sale.fechaIso || "",
              sale.hora || fidHoraByPvNro.get(pvNro),
              sale.createdAt || sale.emittedAt || ""
            );
            misCompras.push({
              uid: sale.uid || compKey,
              origen: cajaLabel,
              cajaId: String(sale.cajaId || "caja1").toLowerCase(),
              fechaHora: resolvedSaleTime.fechaHora,
              fechaIso: resolvedSaleTime.fechaIso || sale.fechaIso || "",
              isFiscal: Boolean(sale.isFiscal),
              estadoArca: sale.estadoArca || "interno",
              tipoBase: tipoBaseVenta,
              letra: letraVenta,
              tipo: sale.tipo || `${tipoBaseVenta} ${letraVenta}`,
              pv,
              nro: nroNum,
              numero: pvNro,
              codArca: sale.codArca || (sale.isFiscal ? "06" : "99"),
              cae: sale.cae || "",
              caeVto: sale.caeVto || "",
              qrImgSrc: sale.qrImgSrc || "",
              cliente: sale.cliente || clientObj.nombre || "CONSUMIDOR FINAL",
              clienteCodigo: sale.clienteCodigo || targetCodigo,
              clienteDoc: sale.clienteDoc || clientObj.nroDoc || "00.000.000",
              clienteRespIva:
                sale.clienteRespIva || clientObj.respIva || "Consumidor Final",
              clienteDomicilio:
                sale.clienteDomicilio ||
                `${clientObj.calle || ""} ${clientObj.numero || ""}`.trim(),
              clienteLocalidad:
                sale.clienteLocalidad || clientObj.localidad || defaultLoc,
              clienteTel:
                sale.clienteTel || clientObj.celular || clientObj.telefono || "",
              clienteIibb: sale.clienteIibb || clientObj.nroIibb || "",
              medioPago: sale.medioPago || "Contado",
              importe: importeVenta,
              subTotalBruto: round2(sale.subTotalBruto ?? importeVenta),
              dtoPje: Number(sale.dtoPje || 0),
              dtoImp: round2(sale.dtoImp || 0),
              totalGravado: round2(sale.totalGravado ?? importeVenta / 1.21),
              totalIva: round2(sale.totalIva ?? importeVenta - importeVenta / 1.21),
              itemsCount: Number(
                sale.itemsCount ?? (Array.isArray(sale.items) ? sale.items.length : 0)
              ),
              items: Array.isArray(sale.items) ? sale.items : [],
              payment: sale.payment || [],
              estado: "EMITIDO",
            });
          }
        }
      } catch {
        // Non-fatal if ventas_db unavailable
      }

      // Movimientos Fidelización del socio
      const { iso: todayIso, fmt: todayFmt } = getArDateParts();
      const movsFid: AnyObj[] = [];
      let puntosVigentes = 0;
      let puntosAcumHist = 0;
      let puntosCanjeHist = 0;
      let puntosDescontadosNcHist = 0;

      for (const mf of db.movimientosFidelizacion) {
        if (!mf) continue;
        const mfCid = getfidMovClientId(mf);
        const mfDoc = cleanDocDigits(mf.dni);
        if (
          mfCid === targetId ||
          (targetDoc.length >= 6 && mfDoc === targetDoc)
        ) {
          movsFid.push(mf);
          const tipo = String(mf.tipo || "").toUpperCase();
          const pts = Math.round(Number(mf.puntos || 0));
          if (tipo === "SUMA" && pts > 0) {
            puntosAcumHist += pts;
            const rem = Math.round(Number(mf.puntosRestantes ?? pts));
            const vIso = String(mf.fechaVencIso ?? "2099-12-31");
            if (rem > 0 && (!vIso || vIso >= todayIso)) {
              puntosVigentes += rem;
            }
          } else if (tipo === "CANJE") {
            puntosCanjeHist += Math.abs(pts);
          } else if (tipo === "NOTA_CREDITO") {
            puntosDescontadosNcHist += Math.abs(pts);
          }
        }
      }
      movsFid.sort((a, b) => Number(b.id || 0) - Number(a.id || 0));

      if (!movsFid.length && Number(clientObj.puntosFidelizacion || 0) > 0) {
        puntosVigentes = Math.round(Number(clientObj.puntosFidelizacion));
        puntosAcumHist = Math.max(
          puntosVigentes,
          Math.round(Number(clientObj.puntosAcumuladosHist || puntosVigentes))
        );
      }
      clientObj.puntosFidelizacion = Math.max(0, puntosVigentes);
      clientObj.puntosAcumuladosHist = Math.max(0, puntosAcumHist - puntosDescontadosNcHist);
      clientObj.puntosCanjeadosHist = puntosCanjeHist;

      if (reconciledNewPoints) {
        clientObj.ultimoMovFidelizacion = todayFmt;
        db.updatedAt = new Date().toISOString();
        const reconcileAction = `auto_reconcile_fidelizacion:${targetId}`;
        await patchTenantDocKeys(
          tenant,
          "clientes_db",
          {
            clientes: db.clientes,
            movimientosFidelizacion: db.movimientosFidelizacion,
            updatedAt: db.updatedAt,
            lastModifiedBy: actor,
            lastAction: reconcileAction,
          },
          db,
          actor,
          reconcileAction
        );
      }

      // Movimientos de Cuenta Corriente
      const movsCtaList = db.movimientosCtaCte.filter(
        (mc: AnyObj) => mc && Number(mc.cId) === targetId && !mc.anulado
      );
      for (let i = movsCtaList.length - 1; i >= 0; i--) {
        const mc = movsCtaList[i];
        const debe = round2(mc.d ?? mc.debe ?? 0);
        if (debe <= 0) continue;
        const compParts = [mc.tca, mc.l, mc.n]
          .map((x) => String(x || "").trim())
          .filter(Boolean);
        const compName =
          String(mc.comp || mc.comprobante || compParts.join(" ")).trim() ||
          String(mc.tcn || "COMPROBANTE").trim();
        const mPvNro = /(\d{4}-\d{8})/.exec(compName);
        const pvNroExtract = mPvNro ? mPvNro[1] : "";
        if (
          seenCompKeys.has(compName) ||
          (pvNroExtract && seenPvNros.has(pvNroExtract))
        ) {
          continue;
        }
        seenCompKeys.add(compName);
        if (pvNroExtract) seenPvNros.add(pvNroExtract);

        let pvMc = "0099";
        let nroMc = 1;
        if (pvNroExtract) {
          const partsPn = pvNroExtract.split("-");
          pvMc = partsPn[0];
          nroMc = Number(partsPn[1] || 1);
        }
        const letraMc = toUpperUtf8(mc.l || "B") || "B";
        const tipoBaseMc = String(mc.tcn || "FACTURA").trim();
        const pendVal = Number(mc.pend ?? mc.pendiente ?? 0);
        const mcItems =
          Array.isArray(mc.items) && mc.items.length > 0
            ? mc.items
            : [
                {
                  c: "00001",
                  n: `SEGÚN COMPROBANTE ${compName}`,
                  qty: 1,
                  ivaPct: 21,
                  unitPrice: debe,
                  subtotal: debe,
                },
              ];

        const resolvedMcTime = resolveComprobanteFechaHora(
          mc.fechaHora || mc.f || mc.fecha || "",
          mc.fi || "",
          mc.hora || (pvNroExtract ? fidHoraByPvNro.get(pvNroExtract) : ""),
          mc.createdAt || ""
        );
        misCompras.push({
          uid: `CTACTE-${mc.id ?? compName}`,
          origen: "CUENTA CORRIENTE",
          fechaHora: resolvedMcTime.fechaHora,
          fechaIso: resolvedMcTime.fechaIso || mc.fi || "",
          isFiscal: false,
          estadoArca: "interno",
          tipoBase: tipoBaseMc,
          letra: letraMc,
          tipo: `${tipoBaseMc} ${letraMc}`,
          pv: pvMc,
          nro: nroMc,
          numero: pvNroExtract || compName,
          codArca: "99",
          cae: "",
          caeVto: "",
          qrImgSrc: "",
          cliente: clientObj.nombre || "CONSUMIDOR FINAL",
          clienteCodigo: targetCodigo,
          clienteDoc: clientObj.nroDoc || "00.000.000",
          clienteRespIva: clientObj.respIva || "Consumidor Final",
          clienteDomicilio: `${clientObj.calle || ""} ${clientObj.numero || ""}`.trim(),
          clienteLocalidad: clientObj.localidad || defaultLoc,
          clienteTel: clientObj.celular || clientObj.telefono || "",
          clienteIibb: clientObj.nroIibb || "",
          medioPago: "Cuenta Corriente",
          importe: debe,
          subTotalBruto: debe,
          dtoPje: 0,
          dtoImp: 0,
          totalGravado: round2(debe / 1.21),
          totalIva: round2(debe - debe / 1.21),
          itemsCount: mcItems.length,
          items: mcItems,
          payment: { method: "ctacte" },
          estado: pendVal <= 0.01 ? "CANCELADO" : "PENDIENTE CTA. CTE.",
        });
      }

      // Pedidos Web del cliente
      const pedidosCliente: AnyObj[] = [];
      for (const pw of db.pedidosWeb) {
        if (!pw) continue;
        const pwCid = Number(pw.cId ?? pw.clienteId ?? pw.clId ?? 0);
        const pwCod = String(pw.clienteCodigo ?? pw.clCod ?? "");
        const pwName = toUpperUtf8(pw.clNo ?? pw.clienteNombre ?? "");
        const targetName = toUpperUtf8(clientObj.nombre || "");
        if (
          (pwCid > 0 && pwCid === targetId) ||
          (targetCodigo && pwCod && pwCod === targetCodigo) ||
          (!pwCid && !pwCod && targetName && pwName && pwName === targetName)
        ) {
          const pwImp = round2(pw.total || 0);
          const pwNro = Number(pw.nroPedido ?? pw.id ?? 1) || 1;
          const normalizedPw: AnyObj = {
            ...pw,
            id: pw.id ?? pwNro,
            nroPedido: pwNro,
            numero: pw.numero || `WEB-${String(pwNro).padStart(5, "0")}`,
            modalidadEntrega: pw.modalidadEntrega || "RETIRO_TIENDA",
            direccionEntrega: pw.direccionEntrega || "",
            subtotalProductos: round2(pw.subtotalProductos ?? pw.total ?? 0),
            costoEnvioBase: round2(pw.costoEnvioBase ?? 0),
            costoEnvio: round2(pw.costoEnvio ?? 0),
            envioBonificacionPct: Number(pw.envioBonificacionPct ?? 0),
            envioBonificado100: Boolean(pw.envioBonificado100),
            envioMotivoBonificacion: String(pw.envioMotivoBonificacion || ""),
            formaPago: pw.formaPago || "EFECTIVO",
            formaPagoLabel: pw.formaPagoLabel || pw.medioPago || "A coordinar",
            plataformaPago: pw.plataformaPago || "",
            estadoPago: pw.estadoPago || "PENDIENTE",
            estado: pw.estado || pw.estadoDespacho || "PENDIENTE",
            estadoDespacho: pw.estadoDespacho || pw.estado || "PENDIENTE",
            facturaNumero: pw.facturaNumero || "",
            fechaHora: `${pw.fecha || ""}${pw.hora ? ` ${pw.hora}` : ""}`.trim() || pw.fechaHora || "",
          };
          const estUp = toUpperUtf8(normalizedPw.estado || "");
          const estDespUp = toUpperUtf8(normalizedPw.estadoDespacho || "");
          const isFinalized =
            estUp === "FACTURADO" ||
            estUp === "DESPACHADO" ||
            estUp === "ENTREGADO" ||
            estDespUp === "FACTURADO" ||
            estDespUp === "DESPACHADO" ||
            estDespUp === "ENTREGADO";

          if (!isFinalized) {
            pedidosCliente.push(normalizedPw);
          }

          if (isFinalized) {
            const factNumMatch = String(normalizedPw.facturaNumero || "").match(/\d{4}-\d{6,8}/);
            const factNumClean = factNumMatch ? factNumMatch[0] : "";
            const factUidClean = String(pw.facturaUid || "").trim();
            const alreadyHasReceipt = misCompras.some((c: AnyObj) => {
              if (factUidClean && String(c.uid || "").trim() === factUidClean) return true;
              if (factNumClean && String(c.numero || "").includes(factNumClean)) return true;
              return false;
            });
            if (!alreadyHasReceipt) {
              misCompras.push({
                uid: `WEB-${pw.id ?? pwNro}`,
                origen: "COMPRA WEB",
                fechaHora: normalizedPw.fechaHora,
                fechaIso: pw.fechaIso || "",
                isFiscal: false,
                estadoArca: "interno",
                tipoBase: "Pedido Web",
                letra: "X",
                tipo: `PEDIDO WEB #${pwNro}`,
                pv: "0000",
                nro: pwNro,
                numero: normalizedPw.numero,
                codArca: "99",
                cae: "",
                caeVto: "",
                qrImgSrc: "",
                cliente: clientObj.nombre || "CONSUMIDOR FINAL",
                clienteCodigo: targetCodigo,
                clienteDoc: clientObj.nroDoc || "00.000.000",
                clienteRespIva: clientObj.respIva || "Consumidor Final",
                clienteDomicilio: normalizedPw.direccionEntrega || `${clientObj.calle || ""} ${clientObj.numero || ""}`.trim(),
                clienteLocalidad: clientObj.localidad || defaultLoc,
                clienteTel: clientObj.celular || clientObj.telefono || "",
                clienteIibb: "",
                medioPago: normalizedPw.formaPagoLabel,
                formaPago: normalizedPw.formaPago,
                modalidadEntrega: normalizedPw.modalidadEntrega,
                direccionEntrega: normalizedPw.direccionEntrega,
                facturaNumero: normalizedPw.facturaNumero,
                importe: pwImp,
                subTotalBruto: pwImp,
                dtoPje: 0,
                dtoImp: 0,
                totalGravado: round2(pwImp / 1.21),
                totalIva: round2(pwImp - pwImp / 1.21),
                itemsCount: Array.isArray(pw.items) ? pw.items.length : 0,
                items: Array.isArray(pw.items) ? pw.items : [],
                payment: [],
                estado: normalizedPw.estado,
              });
            }
          }
        }
      }

      misCompras.sort((a, b) => {
        const isoA = String(a.fechaIso || "");
        const isoB = String(b.fechaIso || "");
        if (isoA && isoB && isoA !== isoB) return isoB.localeCompare(isoA);
        const tA = /(\d{1,2}:\d{2})/.exec(String(a.fechaHora || ""))?.[1]?.padStart(5, "0") || "";
        const tB = /(\d{1,2}:\d{2})/.exec(String(b.fechaHora || ""))?.[1]?.padStart(5, "0") || "";
        if (tA && tB && tA !== tB) return tB.localeCompare(tA);
        return Number(b.nro || 0) - Number(a.nro || 0);
      });

      const misSoyCajero = db.ticketsSoyCajero
        .filter(
          (tk: AnyObj) =>
            tk &&
            (Number(tk.cId || 0) === targetId ||
              (targetCodigo && String(tk.clienteCodigo || "") === targetCodigo))
        )
        .sort((a: AnyObj, b: AnyObj) => Number(b.id || 0) - Number(a.id || 0));

      let maxScCodigoNum = 1000;
      for (const tSc of db.ticketsSoyCajero) {
        const numPartSc = Number(cleanDocDigits(tSc?.codigoInterno || tSc?.code || ""));
        if (numPartSc > maxScCodigoNum) maxScCodigoNum = numPartSc;
      }
      const nextSoyCajeroCode = String(maxScCodigoNum + 1);

      const cumpleanosEstado = buildClientCumpleanosEstado({
        client: clientObj,
        config: db.cumpleanosConfig,
        usos: db.cumpleanosUsos,
        todayIso: todayArgentinaIsoDate(),
      });
      const convenioNegro11 = buildClientConvenioNegro11PortalView(
        tenant,
        db,
        clientObj
      );
      const embajadorInfo = buildClientEmbajadorPortalInfo(
        tenant,
        db,
        clientObj
      );

      return NextResponse.json({
        ok: true,
        client: clientObj,
        cumpleanosEstado,
        convenioNegro11,
        embajadorInfo,
        fidelizacionConfig: db.fidelizacionConfig || {
          pesosPorPunto: 1000,
          diasVencimiento: 365,
          factorCanje: 1.12,
          nombrePrograma: "CLUB FIDEL",
        },
        puntosResumen: {
          vigentes: puntosVigentes,
          acumulados: puntosAcumHist,
          canjeados: puntosCanjeHist,
        },
        movimientosCtaCte: movsCtaList,
        movimientosFidelizacion: movsFid.slice(0, 100),
        pedidosWeb: pedidosCliente,
        misCompras,
        ticketsSoyCajero: misSoyCajero.slice(0, 30),
        nextSoyCajeroCode,
        nextSoyCajeroFormatted: `FM-${nextSoyCajeroCode}`,
      });
    }

    if (
      postAction === "get_embajadores_admin" ||
      postAction === "set_client_embajador"
    ) {
      if (!isCasaNuevaOnlyTenant(tenant)) {
        return NextResponse.json(
          { ok: false, message: "El programa de Embajadores es exclusivo de Casa Nueva Supermercado." },
          { status: 403 }
        );
      }

      const erpSession = extractErpSessionFromRequest(req, tenant.slug);
      if (!erpSession) {
        return NextResponse.json(
          { ok: false, message: "Sesión ERP requerida." },
          { status: 401 }
        );
      }
      const canAdminEmb = await canSessionAccessTenantModuleAsync(
        erpSession,
        tenant,
        ["fidelizacion", "clientes"]
      );
      if (!canAdminEmb) {
        return NextResponse.json(
          { ok: false, message: "Sin permiso para administrar Embajadores." },
          { status: 403 }
        );
      }

      const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
      const vigente = isCasaNuevaEmbajadorProgramActive(todayIso);

      const buildEmbajadoresSnapshot = () => {
        const list = (Array.isArray(db.clientes) ? db.clientes : [])
          .filter((c: AnyObj) => c && c.esEmbajador && Number(c.bajaLogica || 0) !== 1 && c.bajaLogica !== true)
          .map((c: AnyObj) => {
            const cid = Number(c.id || 0);
            const cod = Number(c.codigo || cid || 0);
            const anio = Number(c.embajadorAnioNacimiento || 0) || extractClientBirthYear(c) || 0;
            const refCode = `CF-${cod}`;
            const referidos = (Array.isArray(db.clientes) ? db.clientes : []).filter(
              (x: AnyObj) => x && Number(x.referidoPorId || 0) === cid && Boolean(x.referidoPorEsEmbajador)
            );
            const referidosCount = Math.max(referidos.length, Number(c.embajadorReferidosCount || 0));
            const ptsGanados = Math.max(
              referidos.length * EMBAJADOR_CN_PTS_EMBAJADOR,
              Number(c.embajadorPuntosGanados || 0)
            );
            return {
              id: cid,
              codigo: cod,
              nombre: String(c.nombre || ""),
              nroDoc: String(c.nroDoc || ""),
              celular: String(c.celular || c.telefono || ""),
              email: String(c.email || "").trim().toLowerCase(),
              fotoUrl: String(c.fotoUrl || "").trim(),
              fechaNacimiento: String(c.fechaNacimiento || c.fn || ""),
              anioNacimiento: anio,
              refCode,
              shareUrl: `https://www.cn.com.ar/carrito/?ref=${encodeURIComponent(refCode)}`,
              desdeIso: String(c.embajadorDesdeIso || ""),
              hastaIso: EMBAJADOR_CN_DEADLINE_ISO,
              asignadoPor: String(c.embajadorAsignadoPor || ""),
              referidosCount,
              puntosGanados: ptsGanados,
              puntosInvitadosTotal: referidosCount * EMBAJADOR_CN_PTS_INVITADO,
            };
          })
          .sort((a: AnyObj, b: AnyObj) => (a.anioNacimiento || 9999) - (b.anioNacimiento || 9999));

        const totalReferidos = list.reduce((acc: number, e: AnyObj) => acc + Number(e.referidosCount || 0), 0);
        const totalPuntosEmbajadores = list.reduce((acc: number, e: AnyObj) => acc + Number(e.puntosGanados || 0), 0);
        const totalPuntosInvitados = list.reduce((acc: number, e: AnyObj) => acc + Number(e.puntosInvitadosTotal || 0), 0);

        return {
          programa: {
            vigente,
            vigenciaHastaIso: EMBAJADOR_CN_DEADLINE_ISO,
            vigenciaHastaFmt: EMBAJADOR_CN_DEADLINE_FMT,
            puntosEmbajador: EMBAJADOR_CN_PTS_EMBAJADOR,
            puntosInvitado: EMBAJADOR_CN_PTS_INVITADO,
            maxPorAnioNacimiento: 1,
            serverIso: todayIso,
            serverFechaHora: `${todayFmt} ${hora}`,
          },
          embajadores: list,
          totalEmbajadores: list.length,
          totalReferidos,
          totalPuntosEmbajadores,
          totalPuntosInvitados,
        };
      };

      if (postAction === "get_embajadores_admin") {
        return NextResponse.json({ ok: true, ...buildEmbajadoresSnapshot() });
      }

      const cId = Number(payload.cId ?? payload.id ?? 0);
      const enable = Boolean(payload.esEmbajador);
      const cliIdx = db.clientes.findIndex((c: AnyObj) => cId > 0 && Number(c.id || 0) === cId);
      if (cliIdx < 0 || !db.clientes[cliIdx]) {
        return NextResponse.json(
          { ok: false, message: "Cliente no encontrado en el padrón." },
          { status: 404 }
        );
      }

      const cliRef = db.clientes[cliIdx];
      const adminActor = String(erpSession.username || actor || "admin");

      if (enable) {
        if (!vigente) {
          return NextResponse.json(
            {
              ok: false,
              message: `La figura transitoria de Embajador estuvo vigente hasta el ${EMBAJADOR_CN_DEADLINE_FMT}.`,
            },
            { status: 400 }
          );
        }
        if (Number(cliRef.bajaLogica || 0) === 1 || cliRef.bajaLogica === true) {
          return NextResponse.json(
            { ok: false, message: "No se puede designar Embajador a un cliente dado de baja." },
            { status: 400 }
          );
        }
        if (Number(cliRef.codigo || 0) > 0 && Number(cliRef.codigo || 0) <= 3) {
          return NextResponse.json(
            { ok: false, message: "Los clientes genéricos de mostrador no pueden ser Embajadores." },
            { status: 400 }
          );
        }

        const birthYear = extractClientBirthYear(cliRef);
        if (!birthYear) {
          return NextResponse.json(
            {
              ok: false,
              message:
                "Este cliente no tiene Fecha de Nacimiento cargada. Cargá primero su Fecha de Nacimiento para validar la regla de 1 Embajador por año de nacimiento.",
            },
            { status: 400 }
          );
        }

        const existingYearHolder = findActiveEmbajadorForBirthYear(db, birthYear, cId);
        if (existingYearHolder) {
          return NextResponse.json(
            {
              ok: false,
              code: "BIRTH_YEAR_OCCUPIED",
              birthYear,
              holder: {
                id: Number(existingYearHolder.id || 0),
                codigo: Number(existingYearHolder.codigo || 0),
                nombre: String(existingYearHolder.nombre || ""),
              },
              message: `Ya existe un Embajador designado nacido en ${birthYear}: ${String(existingYearHolder.nombre || "")} (#${existingYearHolder.codigo}). Solo puede haber 1 Embajador por año de nacimiento.`,
            },
            { status: 409 }
          );
        }

        cliRef.esEmbajador = true;
        cliRef.embajadorAnioNacimiento = birthYear;
        cliRef.embajadorDesdeIso = cliRef.embajadorDesdeIso || todayIso;
        cliRef.embajadorHastaIso = EMBAJADOR_CN_DEADLINE_ISO;
        cliRef.embajadorAsignadoPor = adminActor;
        cliRef.embajadorRevocadoIso = "";
      } else {
        cliRef.esEmbajador = false;
        cliRef.embajadorRevocadoIso = todayIso;
        cliRef.embajadorRevocadoPor = adminActor;
      }

      return commit("set_client_embajador", {
        client: cliRef,
        ...buildEmbajadoresSnapshot(),
      });
    }

    if (
      postAction === "get_convenio_negro11_admin" ||
      postAction === "execute_convenio_negro11_sorteo" ||
      postAction === "mark_convenio_negro11_delivered"
    ) {
      if (tenant.slug !== "casanueva") {
        return NextResponse.json(
          { ok: false, message: "Este convenio es exclusivo de Casa Nueva Supermercado." },
          { status: 403 }
        );
      }

      const erpSession = extractErpSessionFromRequest(req, tenant.slug);
      if (!erpSession) {
        return NextResponse.json(
          { ok: false, message: "Sesión ERP requerida." },
          { status: 401 }
        );
      }
      const canAdminN11 = await canSessionAccessTenantModuleAsync(
        erpSession,
        tenant,
        ["juegos_sorteos:convenio_negro11"]
      );
      if (!canAdminN11) {
        return NextResponse.json(
          { ok: false, message: "Sin permiso para administrar el Convenio Negro el 11." },
          { status: 403 }
        );
      }

      const conv = ensureConvenioNegro11State(db);
      const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
      const inscripcionAbierta = todayIso < CONVENIO_NEGRO11_DEADLINE_ISO;

      if (postAction === "get_convenio_negro11_admin") {
        return NextResponse.json({
          ok: true,
          convenio: conv,
          inscripcionAbierta,
          puedeSortear: !inscripcionAbierta && !conv.sorteo?.realizado && conv.participantes.length > 0,
          serverFechaHora: `${todayFmt} ${hora}`,
          serverIso: todayIso,
          totalParticipantes: conv.participantes.length,
          totalPuntosOtorgados: conv.participantes.reduce(
            (acc: number, p: AnyObj) => acc + Number(p?.puntosOtorgados || CONVENIO_NEGRO11_BONUS_PTS),
            0
          ),
        });
      }

      if (postAction === "execute_convenio_negro11_sorteo") {
        if (inscripcionAbierta) {
          return NextResponse.json(
            {
              ok: false,
              message:
                "La inscripción sigue abierta durante todo el viernes 15/01/2027 hasta medianoche (00:00 hs). El sorteo en vivo está programado para el Sábado 16/01/2027 a las 13:00 hs.",
            },
            { status: 400 }
          );
        }
        if (conv.sorteo?.realizado && conv.sorteo?.ganador) {
          return NextResponse.json(
            {
              ok: false,
              message: `El sorteo oficial ya fue realizado (${conv.sorteo.realizadoFechaFmt || ""}) y resultó ganador el cupón ${conv.sorteo.ganador.cuponCodigo}.`,
            },
            { status: 400 }
          );
        }
        if (!Array.isArray(conv.participantes) || conv.participantes.length === 0) {
          return NextResponse.json(
            { ok: false, message: "No hay cupones registrados en la urna para sortear." },
            { status: 400 }
          );
        }

        const winIdx = crypto.randomInt(0, conv.participantes.length);
        const chosen = conv.participantes[winIdx];
        const voucherHex = crypto.randomBytes(3).toString("hex").toUpperCase();
        const voucherCodigo = `N11-50K-${voucherHex}`;
        const adminActor = String(erpSession?.username || actor || "admin");

        const ganadorRecord = {
          cuponNumero: chosen.cuponNumero,
          cuponCodigo: chosen.cuponCodigo,
          clienteId: chosen.clienteId,
          clienteCodigo: chosen.clienteCodigo,
          clienteNombre: chosen.clienteNombre,
          clienteDni: chosen.clienteDni,
          clienteDniMasked: chosen.clienteDniMasked || maskDniForSorteo(chosen.clienteDni),
          clienteCelular: chosen.clienteCelular || "",
          clienteEmail: chosen.clienteEmail || "",
          voucherCodigo,
          premioMonto: CONVENIO_NEGRO11_PREMIO_ARS,
          premioDescripcion: conv.premioDescripcion,
          estadoEntrega: "PENDIENTE",
          entregadoAt: null,
          entregadoPor: null,
        };

        conv.sorteo = {
          realizado: true,
          realizadoAt: new Date().toISOString(),
          realizadoFechaFmt: `${todayFmt} ${hora}`,
          realizadoPor: adminActor,
          totalCuponesEnUrna: conv.participantes.length,
          ganador: ganadorRecord,
        };

        return commit("execute_convenio_negro11_sorteo", {
          convenio: conv,
          sorteo: conv.sorteo,
          ganador: ganadorRecord,
          totalParticipantes: conv.participantes.length,
        });
      }

      if (postAction === "mark_convenio_negro11_delivered") {
        if (!conv.sorteo?.realizado || !conv.sorteo?.ganador) {
          return NextResponse.json(
            { ok: false, message: "Todavía no se realizó el sorteo oficial." },
            { status: 400 }
          );
        }
        const adminActor = String(erpSession?.username || actor || "admin");
        conv.sorteo.ganador.estadoEntrega = "ENTREGADO";
        conv.sorteo.ganador.entregadoAt = `${todayFmt} ${hora}`;
        conv.sorteo.ganador.entregadoPor = adminActor;
        return commit("mark_convenio_negro11_delivered", {
          convenio: conv,
          sorteo: conv.sorteo,
          ganador: conv.sorteo.ganador,
        });
      }
    }

    // Soy Cajero / Facturador Móvil
    if (
      postAction === "peek_soy_cajero_next_code" ||
      postAction === "create_soy_cajero_ticket" ||
      postAction === "list_soy_cajero_tickets" ||
      postAction === "get_soy_cajero_ticket" ||
      postAction === "claim_soy_cajero_ticket" ||
      postAction === "cancel_soy_cajero_ticket"
    ) {
      let maxId = 0;
      let maxCodigoNum = 1000;
      for (const t of db.ticketsSoyCajero) {
        const tid = Number(t?.id || 0);
        if (tid > maxId) maxId = tid;
        const numPart = Number(cleanDocDigits(t?.codigoInterno || t?.code || ""));
        if (numPart > maxCodigoNum) maxCodigoNum = numPart;
      }

      if (postAction === "peek_soy_cajero_next_code") {
        const nextCode = String(maxCodigoNum + 1);
        return NextResponse.json({
          ok: true,
          nextCode: `FM-${nextCode}`,
          nextSoyCajeroCode: nextCode,
          nextSoyCajeroFormatted: `FM-${nextCode}`,
        });
      }

      if (postAction === "create_soy_cajero_ticket") {
        const rawItems = Array.isArray(payload.items) ? payload.items : [];
        if (!rawItems.length) {
          return NextResponse.json(
            {
              ok: false,
              message:
                "Agregá al menos un producto en Soy Cajero para generar el código.",
            },
            { status: 400 }
          );
        }

        const expectedCode = cleanDocDigits(payload.expectedCode || "");
        const nextNum = maxCodigoNum + 1;
        const codigoInterno = String(nextNum);
        const codigoFormateado = `FM-${codigoInterno}`;
        const wasReassigned = expectedCode !== "" && expectedCode !== codigoInterno;
        const nextCodeAfterThis = String(nextNum + 1);

        const cleanItems: AnyObj[] = [];
        let totalEstimado = 0;
        let totalUnidades = 0;

        for (const it of rawItems) {
          const qty = Math.round(Number(it.cantidad ?? it.qty ?? 1) * 1000) / 1000;
          if (qty <= 0) continue;
          const unitPrice = round2(it.precioUnit ?? it.unitPrice ?? it.p1f ?? 0);
          const sub = round2(qty * unitPrice);
          totalEstimado = round2(totalEstimado + sub);
          totalUnidades += qty;
          cleanItems.push({
            artId: Number(it.artId ?? it.id ?? 0),
            c: toUpperUtf8(it.c ?? it.codigo ?? ""),
            n: toUpperUtf8(it.n ?? it.nombre ?? "ARTÍCULO"),
            bc: String(it.bc || "").trim(),
            cantidad: qty,
            precioUnit: unitPrice,
            subtotal: sub,
            isScaleTicket: Boolean(it.isScaleTicket),
            scaleBarcode: String(it.scaleBarcode || "").trim(),
          });
        }

        const { iso: todayIso, fmt: todayFmt, hora } = getArDateParts();
        const newTicket: AnyObj = {
          id: maxId + 1,
          codigoInterno,
          codigoFormateado,
          code: codigoFormateado,
          codigo: codigoFormateado,
          cId: Number(payload.cId || 0),
          clienteCodigo: String(payload.clienteCodigo || "1"),
          clienteNombre: toUpperUtf8(payload.clienteNombre || "CONSUMIDOR FINAL"),
          clienteDoc: toUpperUtf8(payload.clienteDoc || "00.000.000"),
          listaPrecio: toUpperUtf8(payload.listaPrecio || "MINORISTA"),
          fecha: todayFmt,
          fechaIso: todayIso,
          hora,
          createdAt: new Date().toISOString(),
          estado: "PENDIENTE",
          itemsCount: cleanItems.length,
          totalUnidades: Math.round(totalUnidades * 1000) / 1000,
          totalEstimado,
          items: cleanItems,
        };

        db.ticketsSoyCajero.push(newTicket);
        return commit(`create_soy_cajero_ticket:${codigoInterno}`, {
          ticket: newTicket,
          wasReassigned,
          previousExpectedCode: expectedCode,
          nextSoyCajeroCode: nextCodeAfterThis,
          nextSoyCajeroFormatted: `FM-${nextCodeAfterThis}`,
        });
      }

      const normalizeTicketTz = (tk: AnyObj): AnyObj => {
        if (tk?.createdAt) {
          const { iso, fmt, hora } = getArDateParts(tk.createdAt);
          return { ...tk, fecha: fmt, fechaIso: iso, hora };
        }
        return tk;
      };

      if (postAction === "get_soy_cajero_ticket") {
        const rawCode = toUpperUtf8(
          payload.codigo ?? payload.codigoInterno ?? payload.code ?? ""
        );
        const digitsOnly = cleanDocDigits(rawCode);
        let found: AnyObj | null = null;
        for (let i = db.ticketsSoyCajero.length - 1; i >= 0; i--) {
          const tk = db.ticketsSoyCajero[i];
          const tkCode = toUpperUtf8(tk?.codigoInterno);
          const tkFmt = toUpperUtf8(tk?.codigoFormateado || tk?.code);
          if (
            rawCode &&
            (tkCode === rawCode ||
              tkFmt === rawCode ||
              (digitsOnly && tkCode === digitsOnly))
          ) {
            found = normalizeTicketTz(tk);
            break;
          }
        }
        if (!found) {
          return NextResponse.json(
            {
              ok: false,
              message: `No se encontró ningún ticket de Soy Cajero con el código "${rawCode}".`,
            },
            { status: 404 }
          );
        }
        return NextResponse.json({ ok: true, ticket: found });
      }

      if (postAction === "list_soy_cajero_tickets") {
        const estadoFiltro = toUpperUtf8(payload.estado || "ALL");
        const soloHoy = Boolean(payload.soloHoy);
        const { iso: todayIsoAr, fmt: todayFmtAr } = getArDateParts();
        const filtered: AnyObj[] = [];

        for (let i = db.ticketsSoyCajero.length - 1; i >= 0; i--) {
          const tk = normalizeTicketTz(db.ticketsSoyCajero[i]);
          if (
            estadoFiltro !== "ALL" &&
            estadoFiltro !== "" &&
            toUpperUtf8(tk.estado || "PENDIENTE") !== estadoFiltro
          ) {
            continue;
          }
          if (soloHoy) {
            const tkIso = String(tk.fechaIso || "").trim();
            const tkFecha = String(tk.fecha || "").trim();
            if (tkIso !== todayIsoAr && tkFecha !== todayFmtAr) continue;
          }
          filtered.push(tk);
        }

        filtered.sort((a, b) => {
          const idA =
            Number(a.id || 0) || Number(cleanDocDigits(a.codigoInterno || 0));
          const idB =
            Number(b.id || 0) || Number(cleanDocDigits(b.codigoInterno || 0));
          return idB - idA;
        });

        return NextResponse.json({
          ok: true,
          todayIso: todayIsoAr,
          todayFmt: todayFmtAr,
          tickets: filtered.slice(0, 100),
        });
      }

      const tkId = Number(payload.id || 0);
      const rawCode = toUpperUtf8(
        payload.codigo ?? payload.codigoInterno ?? payload.code ?? ""
      );
      const digitsOnly = cleanDocDigits(rawCode);
      let foundIdx = -1;

      for (let i = db.ticketsSoyCajero.length - 1; i >= 0; i--) {
        const tk = db.ticketsSoyCajero[i];
        if (tkId > 0 && Number(tk?.id || 0) === tkId) {
          foundIdx = i;
          break;
        }
        const tkCode = toUpperUtf8(tk?.codigoInterno);
        const tkFmt = toUpperUtf8(tk?.codigoFormateado || tk?.code);
        if (
          rawCode &&
          (tkCode === rawCode ||
            tkFmt === rawCode ||
            (digitsOnly && tkCode === digitsOnly))
        ) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx < 0) {
        return NextResponse.json(
          { ok: false, message: "Ticket de Facturador Móvil no encontrado." },
          { status: 404 }
        );
      }

      const { fmt, hora } = getArDateParts();
      if (postAction === "cancel_soy_cajero_ticket") {
        db.ticketsSoyCajero[foundIdx].estado = "ANULADO";
        db.ticketsSoyCajero[foundIdx].anuladoAt = `${fmt} ${hora}`;
      } else {
        db.ticketsSoyCajero[foundIdx].estado = "TOMADO EN CAJA";
        db.ticketsSoyCajero[foundIdx].cajaId = toUpperUtf8(
          payload.cajaId || "CAJA 1"
        );
        db.ticketsSoyCajero[foundIdx].cajero = toUpperUtf8(
          payload.cajero || actor
        );
        db.ticketsSoyCajero[foundIdx].tomadoAt = `${fmt} ${hora}`;
      }

      const updatedTicket = db.ticketsSoyCajero[foundIdx];
      return commit(
        `${postAction}:${updatedTicket.codigoInterno || tkId}`,
        { ticket: updatedTicket }
      );
    }

    return commit(postAction || "clientes_noop", {});
  }

  return NextResponse.json(
    { ok: false, message: "Método no permitido" },
    { status: 405 }
  );
}
