import crypto from "node:crypto";
import { buildCleanTenantSeed } from "./seed-clean-tenant";
import {
  getTenantDoc,
  listCatalogDeltas,
  listPendingPosEvents,
  putTenantDoc,
  upsertCatalogDeltas,
} from "./supabase-server";
import {
  ensureBaseMiniSistemaTenant,
  getPlatformSecretsMap,
  getTenantBySlug,
} from "./tenant-service";
import type { ErpTenantRecord } from "./types";
import {
  applyCatalogDeltas,
  applyPendingStockDeltas,
} from "./handlers/catalog-handler";

type AnyObj = Record<string, any>;

export const ML_AUTH_BASE = "https://auth.mercadolibre.com.ar";
export const ML_API_BASE = "https://api.mercadolibre.com";
export const ML_REDIRECT_URI =
  "https://www.minisistema.com.ar/api/mercadolibre/callback";
export const ML_WEBHOOK_URL =
  "https://www.minisistema.com.ar/api/webhooks/mercadolibre";

export interface MercadoLibreFixedFeeTier {
  maxPrice: number;
  fee: number;
}

export const DEFAULT_ML_FIXED_FEE_TIERS: MercadoLibreFixedFeeTier[] = [
  { maxPrice: 14999, fee: 1330 },
  { maxPrice: 23999, fee: 2740 },
  { maxPrice: 32999, fee: 3320 },
];

export interface MercadoLibrePriceRule {
  baseList: "minorista" | "mayorista";
  markupPct: number;
  roundingStep: number; // 0 = exacto (2 dec), 1, 10, 50, 100
  extraFixedFee?: number; // Cargo fijo adicional en ARS para todos los productos
  useMlFixedFeeTiers?: boolean; // Tramos automáticos de cargo fijo ML
  mlFixedFeeTiers?: MercadoLibreFixedFeeTier[];
  freeShippingOffset?: number; // Plus opcional en ARS por encima del último tramo (envío gratis)
}

export interface MercadoLibreTenantConfig {
  connected: boolean;
  mlUserId: string;
  mlNickname: string;
  mlEmail: string;
  mlSiteId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  connectedAt: string;
  connectedBy: string;
  lastSyncAt: string;
  lastWebhookAt: string;
  priceRule: MercadoLibrePriceRule;
  autoSyncStock: boolean;
  autoSyncPrice: boolean;
  autoPauseOnZeroStock: boolean;
  autoDeductStockOnOrder: boolean;
  minStockBuffer: number;
}

export interface MercadoLibreItemLink {
  id: string; // mlItemId or mlItemId:variationId
  mlItemId: string;
  mlVariationId: string;
  mlUserProductId?: string;
  mlCatalogListing?: boolean;
  mlTitle: string;
  mlPermalink: string;
  mlThumbnail: string;
  mlStatus: string;
  mlPrice: number;
  mlStock: number;
  mlSku: string;
  mlBarcode: string;
  erpArtId: number;
  erpCode: string;
  erpName: string;
  lastSyncAt: string;
  lastSyncStatus: "ok" | "error" | "pending" | "";
  lastSyncError: string;
}

export interface MercadoLibreOrderItem {
  mlItemId: string;
  mlVariationId: string;
  title: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  erpArtId: number;
  erpCode: string;
  erpName: string;
  stockAfter: number | null;
}

export interface MercadoLibreOrderRecord {
  mlOrderId: string;
  dateCreated: string;
  status: string;
  buyerNickname: string;
  buyerName: string;
  totalAmount: number;
  currencyId: string;
  shippingId: string;
  items: MercadoLibreOrderItem[];
  stockDeducted: boolean;
  stockDeductedAt: string;
  notes: string;
}

interface MlOAuthStateDoc {
  nonce: string;
  codeVerifier: string;
  actor: string;
  returnOrigin: string;
  createdAt: string;
}

type MlUserTenantMap = Record<
  string,
  { tenantSlug: string; nickname: string; updatedAt: string }
>;

export function defaultMercadoLibreConfig(): MercadoLibreTenantConfig {
  return {
    connected: false,
    mlUserId: "",
    mlNickname: "",
    mlEmail: "",
    mlSiteId: "MLA",
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    connectedAt: "",
    connectedBy: "",
    lastSyncAt: "",
    lastWebhookAt: "",
    priceRule: {
      baseList: "minorista",
      markupPct: 22,
      roundingStep: 100,
      extraFixedFee: 0,
      useMlFixedFeeTiers: true,
      mlFixedFeeTiers: DEFAULT_ML_FIXED_FEE_TIERS.map((t) => ({ ...t })),
      freeShippingOffset: 0,
    },
    autoSyncStock: true,
    autoSyncPrice: true,
    autoPauseOnZeroStock: true,
    autoDeductStockOnOrder: true,
    minStockBuffer: 0,
  };
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normalizeCodeKey(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

function stripLeadingZeros(code: string): string {
  const s = code.replace(/^0+/, "");
  return s || code;
}

function base64Url(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeBase64Url(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return Buffer.from(b64, "base64").toString("utf8");
}

export async function getMercadoLibrePlatformCredentials(): Promise<{
  clientId: string;
  clientSecret: string;
  configured: boolean;
}> {
  const secrets = await getPlatformSecretsMap();
  const clientId = String(secrets.ml_client_id || "").trim();
  const clientSecret = String(secrets.ml_client_secret || "").trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

export function normalizeMlFixedFeeTiers(
  raw: unknown
): MercadoLibreFixedFeeTier[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_ML_FIXED_FEE_TIERS.map((t) => ({ ...t }));
  }
  const clean: MercadoLibreFixedFeeTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const maxPrice = Math.max(0, round2(Number((item as AnyObj).maxPrice || 0)));
    const fee = Math.max(0, round2(Number((item as AnyObj).fee || 0)));
    if (maxPrice > 0) {
      clean.push({ maxPrice, fee });
    }
  }
  if (clean.length === 0) {
    return DEFAULT_ML_FIXED_FEE_TIERS.map((t) => ({ ...t }));
  }
  clean.sort((a, b) => a.maxPrice - b.maxPrice);
  return clean.slice(0, 6);
}

export async function getTenantMercadoLibreConfig(
  tenant: ErpTenantRecord
): Promise<MercadoLibreTenantConfig> {
  const def = defaultMercadoLibreConfig();
  const { payload } = await getTenantDoc<Partial<MercadoLibreTenantConfig>>(
    tenant,
    "mercadolibre_config",
    def
  );
  const mergedRule: MercadoLibrePriceRule = {
    ...def.priceRule,
    ...((payload && payload.priceRule) || {}),
  };
  mergedRule.extraFixedFee = Math.max(
    0,
    round2(Number(mergedRule.extraFixedFee || 0))
  );
  mergedRule.freeShippingOffset = Math.max(
    0,
    round2(Number(mergedRule.freeShippingOffset || 0))
  );
  mergedRule.useMlFixedFeeTiers =
    typeof mergedRule.useMlFixedFeeTiers === "boolean"
      ? mergedRule.useMlFixedFeeTiers
      : true;
  mergedRule.mlFixedFeeTiers = normalizeMlFixedFeeTiers(
    mergedRule.mlFixedFeeTiers
  );
  return {
    ...def,
    ...(payload || {}),
    priceRule: mergedRule,
  };
}

export function sanitizeMlConfigForClient(cfg: MercadoLibreTenantConfig) {
  return {
    connected: Boolean(cfg.connected && cfg.mlUserId && cfg.refreshToken),
    mlUserId: cfg.mlUserId || "",
    mlNickname: cfg.mlNickname || "",
    mlEmail: cfg.mlEmail || "",
    mlSiteId: cfg.mlSiteId || "MLA",
    expiresAt: Number(cfg.expiresAt || 0),
    connectedAt: cfg.connectedAt || "",
    connectedBy: cfg.connectedBy || "",
    lastSyncAt: cfg.lastSyncAt || "",
    lastWebhookAt: cfg.lastWebhookAt || "",
    priceRule: cfg.priceRule,
    autoSyncStock: Boolean(cfg.autoSyncStock),
    autoSyncPrice: Boolean(cfg.autoSyncPrice),
    autoPauseOnZeroStock: Boolean(cfg.autoPauseOnZeroStock),
    autoDeductStockOnOrder: Boolean(cfg.autoDeductStockOnOrder),
    minStockBuffer: Math.max(0, Math.floor(Number(cfg.minStockBuffer || 0))),
  };
}

export async function saveTenantMercadoLibreConfig(
  tenant: ErpTenantRecord,
  cfg: MercadoLibreTenantConfig,
  actor: string,
  actionTag = "save_ml_config"
): Promise<void> {
  await putTenantDoc(tenant, "mercadolibre_config", cfg, actor, actionTag);
}

export async function getTenantMercadoLibreLinks(
  tenant: ErpTenantRecord
): Promise<MercadoLibreItemLink[]> {
  const { payload } = await getTenantDoc<{ items?: MercadoLibreItemLink[] }>(
    tenant,
    "mercadolibre_links",
    { items: [] }
  );
  return Array.isArray(payload?.items) ? payload.items : [];
}

export async function saveTenantMercadoLibreLinks(
  tenant: ErpTenantRecord,
  items: MercadoLibreItemLink[],
  actor: string,
  actionTag = "save_ml_links"
): Promise<void> {
  await putTenantDoc(
    tenant,
    "mercadolibre_links",
    { updatedAt: new Date().toISOString(), items },
    actor,
    actionTag
  );
}

export async function getTenantMercadoLibreOrders(
  tenant: ErpTenantRecord
): Promise<MercadoLibreOrderRecord[]> {
  const { payload } = await getTenantDoc<{ items?: MercadoLibreOrderRecord[] }>(
    tenant,
    "mercadolibre_orders",
    { items: [] }
  );
  return Array.isArray(payload?.items) ? payload.items : [];
}

export async function saveTenantMercadoLibreOrders(
  tenant: ErpTenantRecord,
  items: MercadoLibreOrderRecord[],
  actor: string,
  actionTag = "save_ml_orders"
): Promise<void> {
  const trimmed = items.slice(0, 300);
  await putTenantDoc(
    tenant,
    "mercadolibre_orders",
    { updatedAt: new Date().toISOString(), items: trimmed },
    actor,
    actionTag
  );
}

async function registerMlUserToTenantMap(
  mlUserId: string,
  tenantSlug: string,
  nickname: string,
  actor: string
): Promise<void> {
  const cleanUid = String(mlUserId || "").trim();
  if (!cleanUid) return;
  const baseTenant = await ensureBaseMiniSistemaTenant();
  const { payload } = await getTenantDoc<MlUserTenantMap>(
    baseTenant,
    "mercadolibre_user_tenant_map",
    {}
  );
  const nextMap: MlUserTenantMap = { ...(payload || {}) };
  nextMap[cleanUid] = {
    tenantSlug,
    nickname,
    updatedAt: new Date().toISOString(),
  };
  await putTenantDoc(
    baseTenant,
    "mercadolibre_user_tenant_map",
    nextMap,
    actor,
    "register_ml_user_map"
  );
}

async function unregisterMlUserFromTenantMap(
  mlUserId: string,
  tenantSlug: string,
  actor: string
): Promise<void> {
  const cleanUid = String(mlUserId || "").trim();
  if (!cleanUid) return;
  const baseTenant = await ensureBaseMiniSistemaTenant();
  const { payload } = await getTenantDoc<MlUserTenantMap>(
    baseTenant,
    "mercadolibre_user_tenant_map",
    {}
  );
  const nextMap: MlUserTenantMap = { ...(payload || {}) };
  if (nextMap[cleanUid]?.tenantSlug === tenantSlug) {
    delete nextMap[cleanUid];
    await putTenantDoc(
      baseTenant,
      "mercadolibre_user_tenant_map",
      nextMap,
      actor,
      "unregister_ml_user_map"
    );
  }
}

export async function resolveTenantByMlUserId(
  mlUserId: string
): Promise<ErpTenantRecord | null> {
  const cleanUid = String(mlUserId || "").trim();
  if (!cleanUid) return null;
  const baseTenant = await ensureBaseMiniSistemaTenant();
  const { payload } = await getTenantDoc<MlUserTenantMap>(
    baseTenant,
    "mercadolibre_user_tenant_map",
    {}
  );
  const entry = payload?.[cleanUid];
  if (!entry?.tenantSlug) return null;
  return getTenantBySlug(entry.tenantSlug);
}

function getOAuthSigningSecret(clientSecret: string): string {
  return (
    clientSecret ||
    process.env.ERP_SESSION_SECRET ||
    "minisistema-ml-oauth-signing-key"
  );
}

export async function createMercadoLibreOAuthStart(
  tenant: ErpTenantRecord,
  actor: string,
  returnOrigin: string
): Promise<{ ok: boolean; authUrl?: string; message?: string }> {
  const creds = await getMercadoLibrePlatformCredentials();
  if (!creds.configured) {
    return {
      ok: false,
      message:
        "Todavía no se cargaron el App ID y Client Secret de Mercado Libre en Administrador General → Credenciales API.",
    };
  }

  const codeVerifier = base64Url(crypto.randomBytes(48));
  const codeChallenge = base64Url(
    crypto.createHash("sha256").update(codeVerifier).digest()
  );
  const nonce = base64Url(crypto.randomBytes(18));

  const safeOrigin =
    returnOrigin && /^https?:\/\//i.test(returnOrigin)
      ? returnOrigin.replace(/\/+$/, "")
      : tenant.deployment?.publicErpUrl
        ? new URL(tenant.deployment.publicErpUrl).origin
        : "https://www.minisistema.com.ar";

  const statePayload = base64Url(
    JSON.stringify({
      slug: tenant.slug,
      nonce,
      returnOrigin: safeOrigin,
      ts: Date.now(),
    })
  );
  const sig = base64Url(
    crypto
      .createHmac("sha256", getOAuthSigningSecret(creds.clientSecret))
      .update(statePayload)
      .digest()
  );
  const state = `${statePayload}.${sig}`;

  const stateDoc: MlOAuthStateDoc = {
    nonce,
    codeVerifier,
    actor,
    returnOrigin: safeOrigin,
    createdAt: new Date().toISOString(),
  };
  await putTenantDoc(
    tenant,
    "mercadolibre_oauth_state",
    stateDoc,
    actor,
    "ml_oauth_start"
  );

  const params = new URLSearchParams({
    response_type: "code",
    client_id: creds.clientId,
    redirect_uri: ML_REDIRECT_URI,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return {
    ok: true,
    authUrl: `${ML_AUTH_BASE}/authorization?${params.toString()}`,
  };
}

export async function completeMercadoLibreOAuthCallback(
  code: string,
  state: string
): Promise<{
  ok: boolean;
  returnOrigin: string;
  tenantSlug?: string;
  nickname?: string;
  message?: string;
}> {
  const defaultOrigin = "https://www.minisistema.com.ar";
  if (!code || !state || !state.includes(".")) {
    return {
      ok: false,
      returnOrigin: defaultOrigin,
      message: "Faltan parámetros de autorización de Mercado Libre.",
    };
  }

  const creds = await getMercadoLibrePlatformCredentials();
  if (!creds.configured) {
    return {
      ok: false,
      returnOrigin: defaultOrigin,
      message: "Credenciales globales de Mercado Libre no configuradas.",
    };
  }

  const [statePayload, receivedSig] = state.split(".");
  const expectedSig = base64Url(
    crypto
      .createHmac("sha256", getOAuthSigningSecret(creds.clientSecret))
      .update(statePayload)
      .digest()
  );
  if (receivedSig !== expectedSig) {
    return {
      ok: false,
      returnOrigin: defaultOrigin,
      message: "Firma de estado OAuth inválida.",
    };
  }

  let parsed: { slug?: string; nonce?: string; returnOrigin?: string; ts?: number };
  try {
    parsed = JSON.parse(decodeBase64Url(statePayload));
  } catch {
    return {
      ok: false,
      returnOrigin: defaultOrigin,
      message: "Estado OAuth corrupto.",
    };
  }

  const returnOrigin = parsed.returnOrigin || defaultOrigin;
  const tenant = parsed.slug ? await getTenantBySlug(parsed.slug) : null;
  if (!tenant) {
    return {
      ok: false,
      returnOrigin,
      message: "Comercio destino no encontrado.",
    };
  }

  const { payload: savedState } = await getTenantDoc<MlOAuthStateDoc | null>(
    tenant,
    "mercadolibre_oauth_state",
    null
  );
  if (!savedState || savedState.nonce !== parsed.nonce) {
    return {
      ok: false,
      returnOrigin,
      tenantSlug: tenant.slug,
      message: "La sesión de vinculación venció o ya fue utilizada. Intentá conectar nuevamente.",
    };
  }

  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    code,
    redirect_uri: ML_REDIRECT_URI,
    code_verifier: savedState.codeVerifier,
  });

  const tokenRes = await fetch(`${ML_API_BASE}/oauth/token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: tokenBody.toString(),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as AnyObj;

  if (!tokenRes.ok || !tokenJson.access_token) {
    return {
      ok: false,
      returnOrigin,
      tenantSlug: tenant.slug,
      message:
        tokenJson.message ||
        tokenJson.error_description ||
        "Mercado Libre rechazó el intercambio de token.",
    };
  }

  const accessToken = String(tokenJson.access_token);
  const refreshToken = String(tokenJson.refresh_token || "");
  const expiresIn = Math.max(60, Number(tokenJson.expires_in || 21600));
  const expiresAt = Date.now() + expiresIn * 1000;

  let mlUserId = String(tokenJson.user_id || "");
  let mlNickname = "";
  let mlEmail = "";
  let mlSiteId = "MLA";

  try {
    const meRes = await fetch(`${ML_API_BASE}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const meJson = (await meRes.json().catch(() => ({}))) as AnyObj;
    if (meRes.ok && meJson?.id) {
      mlUserId = String(meJson.id);
      mlNickname = String(meJson.nickname || "");
      mlEmail = String(meJson.email || "").trim().toLowerCase();
      mlSiteId = String(meJson.site_id || "MLA");
    }
  } catch {
    // Fallback to user_id from token response
  }

  const prevCfg = await getTenantMercadoLibreConfig(tenant);
  const nextCfg: MercadoLibreTenantConfig = {
    ...prevCfg,
    connected: true,
    mlUserId,
    mlNickname,
    mlEmail,
    mlSiteId,
    accessToken,
    refreshToken: refreshToken || prevCfg.refreshToken,
    expiresAt,
    connectedAt: new Date().toISOString(),
    connectedBy: savedState.actor || "admin",
  };

  await saveTenantMercadoLibreConfig(
    tenant,
    nextCfg,
    savedState.actor || "admin",
    "ml_oauth_connected"
  );
  await registerMlUserToTenantMap(
    mlUserId,
    tenant.slug,
    mlNickname,
    savedState.actor || "admin"
  );
  await putTenantDoc(
    tenant,
    "mercadolibre_oauth_state",
    { cleared: true, clearedAt: new Date().toISOString() },
    savedState.actor || "admin",
    "ml_oauth_state_clear"
  );

  return {
    ok: true,
    returnOrigin,
    tenantSlug: tenant.slug,
    nickname: mlNickname || mlUserId,
  };
}

export async function disconnectTenantMercadoLibre(
  tenant: ErpTenantRecord,
  actor: string
): Promise<void> {
  const prev = await getTenantMercadoLibreConfig(tenant);
  if (prev.mlUserId) {
    await unregisterMlUserFromTenantMap(prev.mlUserId, tenant.slug, actor);
  }
  const nextCfg: MercadoLibreTenantConfig = {
    ...prev,
    connected: false,
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
  };
  await saveTenantMercadoLibreConfig(tenant, nextCfg, actor, "ml_disconnect");
}

export async function getValidMercadoLibreAccessToken(
  tenant: ErpTenantRecord
): Promise<{ ok: boolean; accessToken?: string; config: MercadoLibreTenantConfig; message?: string }> {
  const cfg = await getTenantMercadoLibreConfig(tenant);
  if (!cfg.connected || !cfg.mlUserId || (!cfg.accessToken && !cfg.refreshToken)) {
    return {
      ok: false,
      config: cfg,
      message: "La cuenta de Mercado Libre no está conectada.",
    };
  }

  if (cfg.accessToken && cfg.expiresAt > Date.now() + 300_000) {
    return { ok: true, accessToken: cfg.accessToken, config: cfg };
  }

  if (!cfg.refreshToken) {
    return {
      ok: false,
      config: cfg,
      message: "Token expirado y sin refresh_token. Reconectá tu cuenta de Mercado Libre.",
    };
  }

  const creds = await getMercadoLibrePlatformCredentials();
  if (!creds.configured) {
    return {
      ok: false,
      config: cfg,
      message: "Faltan credenciales globales de Mercado Libre.",
    };
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: cfg.refreshToken,
  });

  const res = await fetch(`${ML_API_BASE}/oauth/token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as AnyObj;
  if (!res.ok || !json.access_token) {
    return {
      ok: false,
      config: cfg,
      message:
        json.message ||
        json.error_description ||
        "No se pudo renovar el token de Mercado Libre. Reconectá tu cuenta.",
    };
  }

  const updatedCfg: MercadoLibreTenantConfig = {
    ...cfg,
    accessToken: String(json.access_token),
    refreshToken: String(json.refresh_token || cfg.refreshToken),
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in || 21600)) * 1000,
  };
  await saveTenantMercadoLibreConfig(
    tenant,
    updatedCfg,
    "system_ml_refresh",
    "ml_token_refresh"
  );
  return { ok: true, accessToken: updatedCfg.accessToken, config: updatedCfg };
}

export async function loadLiveErpArticles(
  tenant: ErpTenantRecord
): Promise<AnyObj[]> {
  const catFallback = buildCleanTenantSeed({
    businessName: tenant.business_name,
  }).docs.catalog_db as AnyObj;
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
  return Array.isArray(catDb?.articulos) ? catDb.articulos : [];
}

export function computeMlPriceFromBase(
  base: number,
  ruleInput?: Partial<MercadoLibrePriceRule> | null
): number {
  if (!Number.isFinite(base) || base <= 0) return 0;
  const defRule = defaultMercadoLibreConfig().priceRule;
  const rule: MercadoLibrePriceRule = {
    ...defRule,
    ...(ruleInput || {}),
  };

  const pct = Number(rule.markupPct || 0);
  const mult = 1 + pct / 100;
  const extraFixed = Math.max(0, Number(rule.extraFixedFee || 0));
  const useTiers = Boolean(rule.useMlFixedFeeTiers);
  const tiers = useTiers ? normalizeMlFixedFeeTiers(rule.mlFixedFeeTiers) : [];
  const freeShippingOffset = Math.max(0, Number(rule.freeShippingOffset || 0));

  let raw = (base + extraFixed) * mult;

  if (useTiers && tiers.length > 0) {
    let matched: number | null = null;
    for (const tier of tiers) {
      const candidate = (base + extraFixed + tier.fee) * mult;
      if (candidate <= tier.maxPrice) {
        matched = candidate;
        break;
      }
    }
    if (matched !== null) {
      raw = matched;
    } else {
      const lastMax = tiers[tiers.length - 1].maxPrice;
      const aboveCandidate = (base + extraFixed + freeShippingOffset) * mult;
      raw = Math.max(lastMax + 1, aboveCandidate);
    }
  }

  const step = Number(rule.roundingStep || 0);
  if (step >= 1) {
    return Math.max(step, Math.round(raw / step) * step);
  }
  return round2(raw);
}

export function computeMlPriceFromArticle(
  art: AnyObj,
  cfg: MercadoLibreTenantConfig
): number {
  const rule = cfg.priceRule || defaultMercadoLibreConfig().priceRule;
  const pMin = Number(art?.p1f || 0);
  const pMay = Number(art?.p2f || 0);
  const base =
    rule.baseList === "mayorista" && pMay > 0 ? pMay : pMin > 0 ? pMin : pMay;
  return computeMlPriceFromBase(base, rule);
}

export function computeMlStockFromArticle(
  art: AnyObj,
  cfg: MercadoLibreTenantConfig
): number {
  if (!art || Number(art.bl || 0) === 1) return 0;
  const rawStock = Number(art.sf ?? 0);
  const buffer = Math.max(0, Math.floor(Number(cfg.minStockBuffer || 0)));
  if (!Number.isFinite(rawStock)) return 0;
  return Math.max(0, Math.floor(rawStock - buffer));
}

function extractMlAttribute(item: AnyObj, attrIds: string[]): string {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  for (const id of attrIds) {
    const found = attrs.find(
      (a: AnyObj) => String(a?.id || "").toUpperCase() === id
    );
    const val = String(found?.value_name || "").trim();
    if (val) return val;
  }
  return "";
}

function buildArticleLookupMaps(articles: AnyObj[]) {
  const byId = new Map<number, AnyObj>();
  const byCode = new Map<string, AnyObj>();
  const byBarcode = new Map<string, AnyObj>();

  for (const a of articles) {
    if (!a) continue;
    const id = Number(a.id || 0);
    if (id > 0) byId.set(id, a);
    const code = normalizeCodeKey(a.c);
    if (code) {
      byCode.set(code, a);
      const unpadded = stripLeadingZeros(code);
      if (unpadded && !byCode.has(unpadded)) byCode.set(unpadded, a);
    }
    const bcs = Array.isArray(a.bc) ? a.bc : [];
    for (const b of bcs) {
      const cleanBc = normalizeCodeKey(b);
      if (cleanBc) byBarcode.set(cleanBc, a);
    }
  }
  return { byId, byCode, byBarcode };
}

function matchErpArticleBySkuOrBarcode(
  sku: string,
  barcode: string,
  maps: ReturnType<typeof buildArticleLookupMaps>
): AnyObj | null {
  const cleanSku = normalizeCodeKey(sku);
  if (cleanSku) {
    const direct =
      maps.byCode.get(cleanSku) ||
      maps.byCode.get(stripLeadingZeros(cleanSku)) ||
      maps.byBarcode.get(cleanSku);
    if (direct) return direct;
  }
  const cleanBc = normalizeCodeKey(barcode);
  if (cleanBc) {
    const byBc = maps.byBarcode.get(cleanBc) || maps.byCode.get(cleanBc);
    if (byBc) return byBc;
  }
  return null;
}

export async function importAndMatchMercadoLibreItems(
  tenant: ErpTenantRecord,
  actor: string
): Promise<{
  ok: boolean;
  message?: string;
  totalMlItems?: number;
  matchedCount?: number;
  unmatchedCount?: number;
  links?: MercadoLibreItemLink[];
}> {
  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return { ok: false, message: auth.message };
  }

  const mlUserId = auth.config.mlUserId;
  const itemIdSet = new Set<string>();
  const limit = 50;
  const maxItems = 500;

  async function collectIdsByStatus(statusParam?: string): Promise<{
    ok: boolean;
    message?: string;
  }> {
    let offset = 0;
    while (itemIdSet.size < maxItems) {
      const qs = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
      });
      if (statusParam) qs.set("status", statusParam);
      const searchUrl = `${ML_API_BASE}/users/${encodeURIComponent(
        mlUserId
      )}/items/search?${qs.toString()}`;
      const res = await fetch(searchUrl, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
      });
      const json = (await res.json().catch(() => ({}))) as AnyObj;
      if (!res.ok) {
        return {
          ok: false,
          message:
            json.message ||
            `Error consultando publicaciones de Mercado Libre (${res.status}).`,
        };
      }
      const batch = Array.isArray(json.results) ? json.results : [];
      for (const id of batch) {
        if (id && itemIdSet.size < maxItems) itemIdSet.add(String(id));
      }
      const total = Number(json.paging?.total || 0);
      offset += limit;
      if (batch.length < limit || offset >= total) break;
    }
    return { ok: true };
  }

  // Mercado Libre /users/{id}/items/search NO admite múltiples estados separados por coma.
  // Se consultan por separado: active, paused y under_review.
  for (const st of ["active", "paused", "under_review"]) {
    const r = await collectIdsByStatus(st);
    if (!r.ok) {
      return { ok: false, message: r.message };
    }
  }

  // Fallback sin filtro de estado si la cuenta tiene publicaciones en otro estado (ej. catálogo en transición)
  let usedUnfilteredFallback = false;
  if (itemIdSet.size === 0) {
    usedUnfilteredFallback = true;
    const r = await collectIdsByStatus(undefined);
    if (!r.ok) {
      return { ok: false, message: r.message };
    }
  }

  const itemIds = Array.from(itemIdSet);
  const rawItems: AnyObj[] = [];
  for (let i = 0; i < itemIds.length; i += 20) {
    const chunk = itemIds.slice(i, i + 20);
    const multiUrl = `${ML_API_BASE}/items?ids=${encodeURIComponent(
      chunk.join(",")
    )}`;
    const res = await fetch(multiUrl, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const arr = (await res.json().catch(() => [])) as AnyObj[];
    const fetchedIds = new Set<string>();
    if (res.ok && Array.isArray(arr)) {
      for (const entry of arr) {
        if (Number(entry?.code) === 200 && entry?.body && entry.body.id) {
          fetchedIds.add(String(entry.body.id));
          rawItems.push(entry.body);
        }
      }
    }
    // Fallback individual por si multi-get omitió algún ítem
    for (const id of chunk) {
      if (fetchedIds.has(id)) continue;
      const singleRes = await fetch(
        `${ML_API_BASE}/items/${encodeURIComponent(id)}`,
        { headers: { Authorization: `Bearer ${auth.accessToken}` } }
      );
      if (singleRes.ok) {
        const body = (await singleRes.json().catch(() => null)) as AnyObj | null;
        if (body && body.id) rawItems.push(body);
      }
    }
  }

  const usableRawItems = usedUnfilteredFallback
    ? rawItems.filter((it) => String(it?.status || "").toLowerCase() !== "closed")
    : rawItems;

  const [existingLinks, articles] = await Promise.all([
    getTenantMercadoLibreLinks(tenant),
    loadLiveErpArticles(tenant),
  ]);
  const existingById = new Map<string, MercadoLibreItemLink>();
  for (const l of existingLinks) existingById.set(l.id, l);
  const maps = buildArticleLookupMaps(articles);

  const nextLinks: MercadoLibreItemLink[] = [];
  for (const item of usableRawItems) {
    const mlItemId = String(item.id || "");
    if (!mlItemId) continue;
    const variations = Array.isArray(item.variations) ? item.variations : [];

    if (variations.length > 0) {
      for (const v of variations) {
        const varId = String(v.id || "");
        const linkId = `${mlItemId}:${varId}`;
        const prev = existingById.get(linkId);
        const varSku =
          String(v.seller_custom_field || "").trim() ||
          extractMlAttribute(v, ["SELLER_SKU"]) ||
          String(item.seller_custom_field || "").trim() ||
          extractMlAttribute(item, ["SELLER_SKU"]);
        const varBc =
          extractMlAttribute(v, ["GTIN", "EAN"]) ||
          extractMlAttribute(item, ["GTIN", "EAN"]);
        const comboLabel = Array.isArray(v.attribute_combinations)
          ? v.attribute_combinations
              .map((ac: AnyObj) => ac.value_name)
              .filter(Boolean)
              .join(" / ")
          : "";

        let matchedArt: AnyObj | null = null;
        if (prev?.erpArtId) {
          matchedArt = maps.byId.get(prev.erpArtId) || null;
        }
        if (!matchedArt) {
          matchedArt = matchErpArticleBySkuOrBarcode(varSku, varBc, maps);
        }

        nextLinks.push({
          id: linkId,
          mlItemId,
          mlVariationId: varId,
          mlUserProductId: String(v.user_product_id || item.user_product_id || ""),
          mlCatalogListing: Boolean(item.catalog_listing),
          mlTitle: comboLabel ? `${item.title || ""} (${comboLabel})` : String(item.title || ""),
          mlPermalink: String(item.permalink || ""),
          mlThumbnail: String(item.secure_thumbnail || item.thumbnail || ""),
          mlStatus: String(item.status || ""),
          mlPrice: Number(v.price ?? item.price ?? 0),
          mlStock: Number(v.available_quantity ?? 0),
          mlSku: varSku,
          mlBarcode: varBc,
          erpArtId: matchedArt ? Number(matchedArt.id || 0) : prev?.erpArtId || 0,
          erpCode: matchedArt ? String(matchedArt.c || "") : prev?.erpCode || "",
          erpName: matchedArt ? String(matchedArt.n || "") : prev?.erpName || "",
          lastSyncAt: prev?.lastSyncAt || "",
          lastSyncStatus: prev?.lastSyncStatus || "",
          lastSyncError: prev?.lastSyncError || "",
        });
      }
    } else {
      const prev = existingById.get(mlItemId);
      const sku =
        String(item.seller_custom_field || "").trim() ||
        extractMlAttribute(item, ["SELLER_SKU"]);
      const bc = extractMlAttribute(item, ["GTIN", "EAN"]);
      let matchedArt: AnyObj | null = null;
      if (prev?.erpArtId) {
        matchedArt = maps.byId.get(prev.erpArtId) || null;
      }
      if (!matchedArt) {
        matchedArt = matchErpArticleBySkuOrBarcode(sku, bc, maps);
      }
      nextLinks.push({
        id: mlItemId,
        mlItemId,
        mlVariationId: "",
        mlUserProductId: String(item.user_product_id || ""),
        mlCatalogListing: Boolean(item.catalog_listing),
        mlTitle: String(item.title || ""),
        mlPermalink: String(item.permalink || ""),
        mlThumbnail: String(item.secure_thumbnail || item.thumbnail || ""),
        mlStatus: String(item.status || ""),
        mlPrice: Number(item.price ?? 0),
        mlStock: Number(item.available_quantity ?? 0),
        mlSku: sku,
        mlBarcode: bc,
        erpArtId: matchedArt ? Number(matchedArt.id || 0) : prev?.erpArtId || 0,
        erpCode: matchedArt ? String(matchedArt.c || "") : prev?.erpCode || "",
        erpName: matchedArt ? String(matchedArt.n || "") : prev?.erpName || "",
        lastSyncAt: prev?.lastSyncAt || "",
        lastSyncStatus: prev?.lastSyncStatus || "",
        lastSyncError: prev?.lastSyncError || "",
      });
    }
  }

  await saveTenantMercadoLibreLinks(tenant, nextLinks, actor, "ml_import_items");
  const matchedCount = nextLinks.filter((l) => l.erpArtId > 0).length;
  return {
    ok: true,
    totalMlItems: nextLinks.length,
    matchedCount,
    unmatchedCount: nextLinks.length - matchedCount,
    links: nextLinks,
  };
}

async function updateMercadoLibreUserProductStock(
  accessToken: string,
  userProductId: string,
  quantity: number
): Promise<{ ok: boolean; message?: string }> {
  const upId = String(userProductId || "").trim();
  if (!upId) return { ok: false, message: "Falta user_product_id." };

  for (let attempt = 0; attempt < 2; attempt++) {
    const getRes = await fetch(
      `${ML_API_BASE}/user-products/${encodeURIComponent(upId)}/stock`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const xVersion = getRes.headers.get("x-version") || "";
    if (!getRes.ok || !xVersion) {
      const errJson = (await getRes.json().catch(() => ({}))) as AnyObj;
      return {
        ok: false,
        message:
          errJson.message ||
          `No se pudo leer stock de User Product ${upId} (${getRes.status}).`,
      };
    }

    const putRes = await fetch(
      `${ML_API_BASE}/user-products/${encodeURIComponent(
        upId
      )}/stock/type/selling_address`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "x-version": xVersion,
        },
        body: JSON.stringify({ quantity: Math.max(0, Math.floor(quantity)) }),
      }
    );
    if (putRes.ok) return { ok: true };
    if (putRes.status === 409 && attempt === 0) continue;
    const putJson = (await putRes.json().catch(() => ({}))) as AnyObj;
    return {
      ok: false,
      message:
        putJson.message ||
        `Error actualizando stock de User Product ${upId} (${putRes.status}).`,
    };
  }
  return { ok: false, message: "Conflicto de versión al actualizar stock UP." };
}

export async function syncLinkedItemsToMercadoLibre(
  tenant: ErpTenantRecord,
  opts?: {
    artIds?: number[];
    linkIds?: string[];
    actor?: string;
    force?: boolean;
  }
): Promise<{
  ok: boolean;
  synced: number;
  errors: number;
  skipped: number;
  message?: string;
}> {
  const cfg = await getTenantMercadoLibreConfig(tenant);
  if (!cfg.connected || !cfg.mlUserId) {
    return {
      ok: false,
      synced: 0,
      errors: 0,
      skipped: 0,
      message: "Cuenta de Mercado Libre no conectada.",
    };
  }
  if (!opts?.force && !cfg.autoSyncStock && !cfg.autoSyncPrice) {
    return { ok: true, synced: 0, errors: 0, skipped: 0 };
  }

  const links = await getTenantMercadoLibreLinks(tenant);
  if (links.length === 0) {
    return { ok: true, synced: 0, errors: 0, skipped: 0 };
  }

  const targetArtSet =
    opts?.artIds && opts.artIds.length > 0
      ? new Set(opts.artIds.map((n) => Number(n)))
      : null;
  const targetLinkSet =
    opts?.linkIds && opts.linkIds.length > 0 ? new Set(opts.linkIds) : null;

  const candidates = links.filter((l) => {
    if (!l.erpArtId || l.erpArtId <= 0) return false;
    if (targetArtSet && !targetArtSet.has(l.erpArtId)) return false;
    if (targetLinkSet && !targetLinkSet.has(l.id) && !targetLinkSet.has(l.mlItemId))
      return false;
    return true;
  });

  if (candidates.length === 0) {
    return { ok: true, synced: 0, errors: 0, skipped: 0 };
  }

  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return {
      ok: false,
      synced: 0,
      errors: candidates.length,
      skipped: 0,
      message: auth.message,
    };
  }

  const articles = await loadLiveErpArticles(tenant);
  const artById = new Map<number, AnyObj>();
  for (const a of articles) {
    if (a?.id) artById.set(Number(a.id), a);
  }

  let synced = 0;
  let errors = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  // Agrupar variaciones por mlItemId para mandar 1 PUT por publicación si hay varias
  const byItem = new Map<string, MercadoLibreItemLink[]>();
  for (const l of candidates) {
    const arr = byItem.get(l.mlItemId) || [];
    arr.push(l);
    byItem.set(l.mlItemId, arr);
  }

  for (const [mlItemId, group] of byItem.entries()) {
    const hasVariations = group.some((g) => Boolean(g.mlVariationId));
    let putBody: AnyObj = {};

    if (hasVariations) {
      const varUpdates: AnyObj[] = [];
      let sumStock = 0;
      for (const g of group) {
        const art = artById.get(g.erpArtId);
        if (!art) continue;
        const targetStock = computeMlStockFromArticle(art, cfg);
        const targetPrice = computeMlPriceFromArticle(art, cfg);
        sumStock += targetStock;
        const vObj: AnyObj = { id: Number(g.mlVariationId) || g.mlVariationId };
        if (cfg.autoSyncStock || opts?.force) vObj.available_quantity = targetStock;
        if ((cfg.autoSyncPrice || opts?.force) && targetPrice > 0)
          vObj.price = targetPrice;
        varUpdates.push(vObj);
      }
      if (varUpdates.length === 0) {
        skipped += group.length;
        continue;
      }
      putBody = { variations: varUpdates };
      if ((cfg.autoSyncStock || opts?.force) && cfg.autoPauseOnZeroStock && sumStock === 0) {
        putBody.status = "paused";
      }
    } else {
      const g = group[0];
      const art = artById.get(g.erpArtId);
      if (!art) {
        skipped += 1;
        continue;
      }
      const targetStock = computeMlStockFromArticle(art, cfg);
      const targetPrice = computeMlPriceFromArticle(art, cfg);

      if (cfg.autoSyncStock || opts?.force) {
        putBody.available_quantity = targetStock;
        if (cfg.autoPauseOnZeroStock && targetStock === 0) {
          putBody.status = "paused";
        } else if (g.mlStatus === "paused" && targetStock > 0) {
          putBody.status = "active";
        }
      }
      if ((cfg.autoSyncPrice || opts?.force) && targetPrice > 0) {
        putBody.price = targetPrice;
      }
      if (Object.keys(putBody).length === 0) {
        skipped += 1;
        continue;
      }
    }

    try {
      const res = await fetch(
        `${ML_API_BASE}/items/${encodeURIComponent(mlItemId)}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${auth.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(putBody),
        }
      );
      const json = (await res.json().catch(() => ({}))) as AnyObj;

      let finalOk = res.ok;
      let finalJson = json;
      let finalStatus = res.status;

      // Fallback para cuentas migradas a Mercado Libre User Products ("Depósito"):
      // si PUT /items rechazó available_quantity, sincronizamos stock por /user-products/{id}/stock/type/selling_address
      // y precio/estado por PUT /items sin available_quantity.
      if (
        !finalOk &&
        !hasVariations &&
        group[0]?.mlUserProductId &&
        putBody.available_quantity !== undefined
      ) {
        const upRes = await updateMercadoLibreUserProductStock(
          auth.accessToken,
          group[0].mlUserProductId,
          Number(putBody.available_quantity)
        );
        if (upRes.ok) {
          const restBody: AnyObj = { ...putBody };
          delete restBody.available_quantity;
          if (Object.keys(restBody).length > 0) {
            const res2 = await fetch(
              `${ML_API_BASE}/items/${encodeURIComponent(mlItemId)}`,
              {
                method: "PUT",
                headers: {
                  Authorization: `Bearer ${auth.accessToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify(restBody),
              }
            );
            finalJson = (await res2.json().catch(() => ({}))) as AnyObj;
            finalStatus = res2.status;
            finalOk = res2.ok;
          } else {
            finalOk = true;
            finalJson = {};
          }
        } else {
          finalJson = { message: upRes.message || json.message };
        }
      }

      if (finalOk) {
        synced += group.length;
        for (const g of group) {
          const art = artById.get(g.erpArtId);
          g.lastSyncAt = nowIso;
          g.lastSyncStatus = "ok";
          g.lastSyncError = "";
          if (finalJson.status) g.mlStatus = String(finalJson.status);
          if (art) {
            if (cfg.autoSyncStock || opts?.force)
              g.mlStock = computeMlStockFromArticle(art, cfg);
            if (cfg.autoSyncPrice || opts?.force) {
              const p = computeMlPriceFromArticle(art, cfg);
              if (p > 0) g.mlPrice = p;
            }
          }
        }
      } else {
        errors += group.length;
        const causeMsg = Array.isArray(finalJson.cause)
          ? finalJson.cause
              .map((c: AnyObj) => c.message || c.code)
              .filter(Boolean)
              .join(" · ")
          : "";
        const errText =
          [finalJson.message, causeMsg].filter(Boolean).join(" — ") ||
          `HTTP ${finalStatus}`;
        for (const g of group) {
          g.lastSyncAt = nowIso;
          g.lastSyncStatus = "error";
          g.lastSyncError = errText.slice(0, 240);
        }
      }
    } catch (err: any) {
      errors += group.length;
      const errText = String(err?.message || "Error de red con Mercado Libre").slice(
        0,
        240
      );
      for (const g of group) {
        g.lastSyncAt = nowIso;
        g.lastSyncStatus = "error";
        g.lastSyncError = errText;
      }
    }
  }

  await saveTenantMercadoLibreLinks(
    tenant,
    links,
    opts?.actor || "ml_auto_sync",
    "ml_sync_items"
  );
  const freshCfg = await getTenantMercadoLibreConfig(tenant);
  freshCfg.lastSyncAt = nowIso;
  await saveTenantMercadoLibreConfig(
    tenant,
    freshCfg,
    opts?.actor || "ml_auto_sync",
    "ml_sync_timestamp"
  );

  return { ok: errors === 0, synced, errors, skipped };
}

export async function processMercadoLibreOrderById(
  tenant: ErpTenantRecord,
  mlOrderId: string,
  actor = "ml_webhook",
  forceDeduct = false
): Promise<{
  ok: boolean;
  deducted: boolean;
  alreadyProcessed?: boolean;
  order?: MercadoLibreOrderRecord;
  message?: string;
}> {
  const cleanOrderId = String(mlOrderId || "").replace(/[^0-9]/g, "");
  if (!cleanOrderId) {
    return { ok: false, deducted: false, message: "ID de orden inválido." };
  }

  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return { ok: false, deducted: false, message: auth.message };
  }

  const orderRes = await fetch(
    `${ML_API_BASE}/orders/${encodeURIComponent(cleanOrderId)}`,
    { headers: { Authorization: `Bearer ${auth.accessToken}` } }
  );
  const orderJson = (await orderRes.json().catch(() => ({}))) as AnyObj;
  if (!orderRes.ok || !orderJson?.id) {
    return {
      ok: false,
      deducted: false,
      message:
        orderJson.message || `No se pudo leer la orden ${cleanOrderId} en ML.`,
    };
  }

  const [orders, links, articles] = await Promise.all([
    getTenantMercadoLibreOrders(tenant),
    getTenantMercadoLibreLinks(tenant),
    loadLiveErpArticles(tenant),
  ]);

  const existingIdx = orders.findIndex((o) => o.mlOrderId === cleanOrderId);
  const existing = existingIdx >= 0 ? orders[existingIdx] : null;
  if (existing?.stockDeducted) {
    return {
      ok: true,
      deducted: false,
      alreadyProcessed: true,
      order: existing,
    };
  }

  const maps = buildArticleLookupMaps(articles);
  const linkByKey = new Map<string, MercadoLibreItemLink>();
  for (const l of links) {
    linkByKey.set(l.id, l);
    if (!l.mlVariationId) linkByKey.set(l.mlItemId, l);
  }

  const orderStatus = String(orderJson.status || "").toLowerCase();
  const shouldDeduct =
    (forceDeduct || auth.config.autoDeductStockOnOrder) &&
    orderStatus === "paid";

  const rawOrderItems = Array.isArray(orderJson.order_items)
    ? orderJson.order_items
    : [];
  const mappedItems: MercadoLibreOrderItem[] = [];
  const modifiedDeltaArts: AnyObj[] = [];
  const affectedArtIds: number[] = [];

  for (const oi of rawOrderItems) {
    const mlItemId = String(oi?.item?.id || "");
    const mlVarId = oi?.item?.variation_id ? String(oi.item.variation_id) : "";
    const sku = String(oi?.item?.seller_sku || oi?.item?.seller_custom_field || "");
    const qty = Math.max(0, Number(oi?.quantity || 0));
    const unitPrice = Number(oi?.unit_price || 0);

    const link =
      (mlVarId ? linkByKey.get(`${mlItemId}:${mlVarId}`) : null) ||
      linkByKey.get(mlItemId) ||
      null;

    let art: AnyObj | null =
      link?.erpArtId ? maps.byId.get(link.erpArtId) || null : null;
    if (!art && sku) {
      art = matchErpArticleBySkuOrBarcode(sku, "", maps);
    }

    let stockAfter: number | null = null;
    if (shouldDeduct && art && qty > 0) {
      const prevSf = round2(Number(art.sf ?? 0));
      const newSf = round2(prevSf - qty);
      art.sf = newSf;
      art.sc = round2(newSf - Number(art.si ?? 0));
      stockAfter = newSf;
      modifiedDeltaArts.push({ id: Number(art.id), sf: art.sf, sc: art.sc });
      affectedArtIds.push(Number(art.id));
    }

    mappedItems.push({
      mlItemId,
      mlVariationId: mlVarId,
      title: String(oi?.item?.title || ""),
      sku,
      quantity: qty,
      unitPrice,
      erpArtId: art ? Number(art.id) : 0,
      erpCode: art ? String(art.c || "") : "",
      erpName: art ? String(art.n || "") : "",
      stockAfter,
    });
  }

  let deductedNow = false;
  if (modifiedDeltaArts.length > 0) {
    await upsertCatalogDeltas(tenant, {
      upserts: modifiedDeltaArts,
      actor,
      action: `ml_order_${cleanOrderId}`,
    });
    deductedNow = true;
  }

  const buyer = orderJson.buyer || {};
  const buyerName = [buyer.first_name, buyer.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  const record: MercadoLibreOrderRecord = {
    mlOrderId: cleanOrderId,
    dateCreated: String(orderJson.date_created || new Date().toISOString()),
    status: orderStatus,
    buyerNickname: String(buyer.nickname || ""),
    buyerName,
    totalAmount: Number(orderJson.total_amount || 0),
    currencyId: String(orderJson.currency_id || "ARS"),
    shippingId: orderJson.shipping?.id ? String(orderJson.shipping.id) : "",
    items: mappedItems,
    stockDeducted: deductedNow,
    stockDeductedAt: deductedNow ? new Date().toISOString() : "",
    notes:
      deductedNow
        ? "Stock descontado automáticamente en ERP y Carrito Web."
        : orderStatus !== "paid"
          ? `Orden en estado "${orderStatus}" (sin descuento de stock).`
          : mappedItems.every((i) => !i.erpArtId)
            ? "Sin artículos vinculados al ERP para descontar."
            : "Pendiente de descuento manual.",
  };

  if (existingIdx >= 0) {
    orders[existingIdx] = record;
  } else {
    orders.unshift(record);
  }
  await saveTenantMercadoLibreOrders(tenant, orders, actor, "ml_order_upsert");

  // Si un artículo se vendió en ML y tiene múltiples publicaciones o necesita reflejar pausa en stock 0, sincronizar
  if (deductedNow && affectedArtIds.length > 0 && auth.config.autoSyncStock) {
    await syncLinkedItemsToMercadoLibre(tenant, {
      artIds: affectedArtIds,
      actor: "ml_post_order_sync",
    }).catch(() => {});
  }

  return { ok: true, deducted: deductedNow, order: record };
}

export async function syncRecentMercadoLibreOrders(
  tenant: ErpTenantRecord,
  actor: string
): Promise<{
  ok: boolean;
  checked: number;
  deductedCount: number;
  orders?: MercadoLibreOrderRecord[];
  message?: string;
}> {
  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return { ok: false, checked: 0, deductedCount: 0, message: auth.message };
  }

  const url = `${ML_API_BASE}/orders/search?seller=${encodeURIComponent(
    auth.config.mlUserId
  )}&sort=date_desc&limit=25`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${auth.accessToken}` },
  });
  const json = (await res.json().catch(() => ({}))) as AnyObj;
  if (!res.ok) {
    return {
      ok: false,
      checked: 0,
      deductedCount: 0,
      message: json.message || "Error consultando órdenes recientes de ML.",
    };
  }

  const results = Array.isArray(json.results) ? json.results : [];
  let deductedCount = 0;
  for (const r of results) {
    const oid = String(r?.id || "");
    if (!oid) continue;
    const out = await processMercadoLibreOrderById(tenant, oid, actor, false);
    if (out.deducted) deductedCount += 1;
  }

  const orders = await getTenantMercadoLibreOrders(tenant);
  return { ok: true, checked: results.length, deductedCount, orders };
}

export async function handleMercadoLibreWebhookNotification(
  payload: AnyObj
): Promise<void> {
  try {
    const userId = String(payload?.user_id || "").trim();
    const topic = String(payload?.topic || "").trim().toLowerCase();
    const resource = String(payload?.resource || "").trim();
    if (!userId || !topic) return;

    const tenant = await resolveTenantByMlUserId(userId);
    if (!tenant) return;

    const cfg = await getTenantMercadoLibreConfig(tenant);
    cfg.lastWebhookAt = new Date().toISOString();
    await saveTenantMercadoLibreConfig(
      tenant,
      cfg,
      "ml_webhook",
      "ml_webhook_ping"
    );

    if (topic === "orders_v2" || topic === "orders") {
      const m = resource.match(/\/orders\/(\d+)/i);
      if (m && m[1]) {
        await processMercadoLibreOrderById(tenant, m[1], "ml_webhook", false);
      }
    }
  } catch (err) {
    console.error("[MercadoLibre Webhook] Error:", err);
  }
}

export async function triggerMercadoLibreAutoSyncForArtIds(
  tenant: ErpTenantRecord,
  artIds: number[],
  actor = "erp_auto_sync"
): Promise<void> {
  try {
    const cleanIds = Array.from(
      new Set(
        (artIds || [])
          .map((n) => Number(n || 0))
          .filter((n) => Number.isFinite(n) && n > 0)
      )
    );
    if (cleanIds.length === 0) return;

    const cfg = await getTenantMercadoLibreConfig(tenant);
    if (!cfg.connected || !cfg.mlUserId) return;
    if (!cfg.autoSyncStock && !cfg.autoSyncPrice) return;

    await syncLinkedItemsToMercadoLibre(tenant, {
      artIds: cleanIds,
      actor,
    });
  } catch (err) {
    console.error("[MercadoLibre AutoSync] Error:", err);
  }
}

/* ==========================================================================
   FASE 2 · EXPORTADOR / PUBLICADOR MASIVO ERP → MERCADO LIBRE
   - Filtrado por Rubro, Marca, Proveedor, Stock mínimo, Precio mínimo, EAN/Foto
   - Previsualización real contra API ML (Catálogo oficial por GTIN/EAN + Predictor)
   - Publicación por lotes (Activo o Pausado) con vinculación automática al ERP
   ========================================================================== */

const ERP_PRODUCT_IMAGES_BASE =
  "https://ghrxmirhilrlveqyyscq.supabase.co/storage/v1/object/public/erp-product-images/";

export interface MlExportCandidateItem {
  id: number;
  code: string;
  name: string;
  rubroId: number;
  rubroName: string;
  marcaId: number;
  marcaName: string;
  proveedorId: number;
  proveedorName: string;
  gtin: string;
  imageUrl: string;
  erpStock: number;
  mlStock: number;
  erpPrice: number;
  mlPrice: number;
  alreadyPublished: boolean;
  existingMlItemId: string;
}

export interface MlPreviewBatchItem {
  artId: number;
  code: string;
  name: string;
  title: string;
  marcaName: string;
  gtin: string;
  imageUrl: string;
  erpStock: number;
  mlStock: number;
  erpPrice: number;
  mlPrice: number;
  mode: "catalog" | "traditional";
  catalogProductId: string;
  catalogTitle: string;
  catalogPicture: string;
  domainId: string;
  categoryId: string;
  categoryName: string;
  predictedAttributes: Array<{ id: string; value_id?: string; value_name?: string }>;
  ready: boolean;
  alreadyPublished: boolean;
  warnings: string[];
}

export interface MlPublishBatchInputItem {
  artId: number;
  mode?: "catalog" | "traditional";
  catalogProductId?: string;
  categoryId?: string;
  title?: string;
  price?: number;
  stock?: number;
  predictedAttributes?: Array<{ id: string; value_id?: string; value_name?: string }>;
}

export interface MlPublishBatchResultItem {
  artId: number;
  code: string;
  name: string;
  ok: boolean;
  skipped?: boolean;
  mode: "catalog" | "traditional";
  mlItemId?: string;
  mlPermalink?: string;
  mlStatus?: string;
  price?: number;
  stock?: number;
  error?: string;
}

export function extractArticlePrimaryGtin(art: AnyObj): string {
  const list = Array.isArray(art?.bc) ? art.bc : [];
  const validDigits: string[] = [];
  for (const entry of list) {
    const raw =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? String(entry.c ?? entry.codigo ?? entry.code ?? "")
          : "";
    const digits = raw.replace(/\D/g, "");
    if ([8, 12, 13, 14].includes(digits.length) && !/^0+$/.test(digits)) {
      validDigits.push(digits);
    }
  }
  const ean13 = validDigits.find((d) => d.length === 13);
  return ean13 || validDigits[0] || "";
}

export function resolveArticlePublicImageUrl(
  art: AnyObj,
  tenant?: ErpTenantRecord
): string {
  const raw = String(art?.im || "").trim();
  if (!raw || raw.startsWith("data:")) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/")) {
    const origin = tenant?.deployment?.publicErpUrl
      ? (() => {
          try {
            return new URL(tenant.deployment.publicErpUrl).origin;
          } catch {
            return "https://www.minisistema.com.ar";
          }
        })()
      : "https://www.minisistema.com.ar";
    return `${origin}${raw}`;
  }
  if (raw.startsWith("assets/")) {
    return `https://www.minisistema.com.ar/sistema/${raw}`;
  }
  return `${ERP_PRODUCT_IMAGES_BASE}${encodeURIComponent(raw)}`;
}

export async function loadLiveErpCatalogFull(tenant: ErpTenantRecord): Promise<{
  articles: AnyObj[];
  rubros: AnyObj[];
  marcas: AnyObj[];
  proveedores: AnyObj[];
}> {
  const catFallback = buildCleanTenantSeed({
    businessName: tenant.business_name,
  }).docs.catalog_db as AnyObj;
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
  return {
    articles: Array.isArray(catDb?.articulos) ? catDb.articulos : [],
    rubros: Array.isArray(catDb?.rubros) ? catDb.rubros : [],
    marcas: Array.isArray(catDb?.marcas) ? catDb.marcas : [],
    proveedores: Array.isArray(catDb?.proveedores) ? catDb.proveedores : [],
  };
}

function cleanMlTitle(raw: string, fallback = "Producto"): string {
  const cleaned = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 60 ? cleaned.slice(0, 60).trim() : cleaned;
}

function formatMlApiError(json: AnyObj, status: number): string {
  const causes = Array.isArray(json?.cause)
    ? json.cause
        .filter((c: AnyObj) => c && (c.type === "error" || !c.type))
        .map((c: AnyObj) => String(c.message || c.code || "").trim())
        .filter(Boolean)
    : [];
  const baseMsg = String(json?.message || json?.error || `Mercado Libre HTTP ${status}`).trim();
  if (causes.length > 0) {
    return `${baseMsg}: ${causes.slice(0, 3).join(" · ")}`;
  }
  return baseMsg;
}

export async function listExportableErpArticlesForMl(
  tenant: ErpTenantRecord,
  filters: {
    q?: string;
    rubroId?: number;
    marcaId?: number;
    proveedorId?: number;
    minStock?: number;
    minPrice?: number;
    onlyUnpublished?: boolean;
    onlyWithGtin?: boolean;
    onlyWithImage?: boolean;
    page?: number;
    pageSize?: number;
  }
): Promise<{
  ok: boolean;
  items: MlExportCandidateItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  facets: {
    rubros: Array<{ id: number; name: string; count: number }>;
    marcas: Array<{ id: number; name: string; count: number }>;
    proveedores: Array<{ id: number; name: string; count: number }>;
  };
}> {
  const [catalog, cfg, links] = await Promise.all([
    loadLiveErpCatalogFull(tenant),
    getTenantMercadoLibreConfig(tenant),
    getTenantMercadoLibreLinks(tenant),
  ]);

  const rubroMap = new Map<number, string>();
  for (const r of catalog.rubros) {
    if (r?.id) rubroMap.set(Number(r.id), String(r.nombre || r.n || "").trim());
  }
  const marcaMap = new Map<number, string>();
  for (const m of catalog.marcas) {
    if (m?.id) marcaMap.set(Number(m.id), String(m.nombre || m.n || "").trim());
  }
  const provMap = new Map<number, string>();
  for (const p of catalog.proveedores) {
    if (p?.id) provMap.set(Number(p.id), String(p.nombre || p.n || "").trim());
  }

  const linkedByArtId = new Map<number, string>();
  for (const l of links) {
    if (l.erpArtId > 0 && !linkedByArtId.has(l.erpArtId)) {
      linkedByArtId.set(l.erpArtId, l.mlItemId);
    }
  }

  const q = String(filters.q || "").trim().toUpperCase();
  const rubroId = Math.max(0, Math.floor(Number(filters.rubroId || 0)));
  const marcaId = Math.max(0, Math.floor(Number(filters.marcaId || 0)));
  const proveedorId = Math.max(0, Math.floor(Number(filters.proveedorId || 0)));
  const minStock = Math.max(0, Number(filters.minStock ?? 1) || 0);
  const minPrice = Math.max(0, Number(filters.minPrice ?? 0) || 0);
  const onlyUnpublished = filters.onlyUnpublished !== false;
  const onlyWithGtin = Boolean(filters.onlyWithGtin);
  const onlyWithImage = Boolean(filters.onlyWithImage);
  const pageSize = Math.min(50, Math.max(10, Math.floor(Number(filters.pageSize || 25))));
  const reqPage = Math.max(1, Math.floor(Number(filters.page || 1)));

  const baseCandidates: MlExportCandidateItem[] = [];
  for (const a of catalog.articles) {
    if (!a || Number(a.bl) === 1) continue;
    const id = Number(a.id || 0);
    if (id <= 0) continue;
    const code = String(a.c || "").trim();
    const name = String(a.n || "").trim();
    if (!name) continue;

    const rId = Number(a.r || 0);
    const mId = Number(a.mk || 0);
    const pId = Number(a.p || 0);
    const gtin = extractArticlePrimaryGtin(a);
    const imageUrl = resolveArticlePublicImageUrl(a, tenant);
    const erpStock = Number(a.sf ?? 0);
    const mlStock = computeMlStockFromArticle(a, cfg);
    const erpPrice =
      cfg.priceRule.baseList === "mayorista"
        ? Number(a.p2f ?? a.p1f ?? 0)
        : Number(a.p1f ?? 0);
    const mlPrice = computeMlPriceFromArticle(a, cfg);
    const existingMlItemId = linkedByArtId.get(id) || "";
    const alreadyPublished = Boolean(existingMlItemId);

    if (onlyUnpublished && alreadyPublished) continue;
    if (minStock > 0 && mlStock < minStock) continue;
    if (minPrice > 0 && mlPrice < minPrice) continue;
    if (onlyWithGtin && !gtin) continue;
    if (onlyWithImage && !imageUrl) continue;
    if (q) {
      const hay = `${code} ${name} ${gtin} ${marcaMap.get(mId) || ""}`.toUpperCase();
      if (!hay.includes(q)) continue;
    }

    baseCandidates.push({
      id,
      code,
      name,
      rubroId: rId,
      rubroName: rubroMap.get(rId) || "",
      marcaId: mId,
      marcaName: marcaMap.get(mId) || "",
      proveedorId: pId,
      proveedorName: provMap.get(pId) || "",
      gtin,
      imageUrl,
      erpStock,
      mlStock,
      erpPrice,
      mlPrice,
      alreadyPublished,
      existingMlItemId,
    });
  }

  // Facets dinámicos (cruzados sobre los filtros activos para no llenar con opciones vacías)
  const rubroCounts = new Map<number, number>();
  const marcaCounts = new Map<number, number>();
  const provCounts = new Map<number, number>();
  for (const it of baseCandidates) {
    const matchM = !marcaId || it.marcaId === marcaId;
    const matchP = !proveedorId || it.proveedorId === proveedorId;
    const matchR = !rubroId || it.rubroId === rubroId;
    if (matchM && matchP && it.rubroId > 0) {
      rubroCounts.set(it.rubroId, (rubroCounts.get(it.rubroId) || 0) + 1);
    }
    if (matchR && matchP && it.marcaId > 0) {
      marcaCounts.set(it.marcaId, (marcaCounts.get(it.marcaId) || 0) + 1);
    }
    if (matchR && matchM && it.proveedorId > 0) {
      provCounts.set(it.proveedorId, (provCounts.get(it.proveedorId) || 0) + 1);
    }
  }

  const filtered = baseCandidates.filter((it) => {
    if (rubroId && it.rubroId !== rubroId) return false;
    if (marcaId && it.marcaId !== marcaId) return false;
    if (proveedorId && it.proveedorId !== proveedorId) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (b.mlPrice !== a.mlPrice) return b.mlPrice - a.mlPrice;
    return a.name.localeCompare(b.name, "es-AR");
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(reqPage, totalPages);
  const start = (page - 1) * pageSize;

  const toFacetList = (counts: Map<number, number>, names: Map<number, string>) =>
    Array.from(counts.entries())
      .map(([id, count]) => ({
        id,
        name: names.get(id) || `#${id}`,
        count,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "es-AR"));

  return {
    ok: true,
    items: filtered.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
    facets: {
      rubros: toFacetList(rubroCounts, rubroMap),
      marcas: toFacetList(marcaCounts, marcaMap),
      proveedores: toFacetList(provCounts, provMap),
    },
  };
}

async function resolveMlDomainPrediction(
  accessToken: string,
  siteId: string,
  query: string,
  hintText = ""
): Promise<{
  domainId: string;
  categoryId: string;
  categoryName: string;
  attributes: Array<{ id: string; value_id?: string; value_name?: string }>;
}> {
  try {
    const url = `${ML_API_BASE}/sites/${encodeURIComponent(
      siteId
    )}/domain_discovery/search?limit=4&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(7000),
    });
    const json = (await res.json().catch(() => [])) as AnyObj[];
    if (!res.ok || !Array.isArray(json) || json.length === 0) {
      return { domainId: "", categoryId: "", categoryName: "", attributes: [] };
    }

    const normSearch = (s: string) =>
      String(s || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, " ")
        .trim();

    const fullHaystack = ` ${normSearch(`${query} ${hintText}`)} `;
    let chosen = json[0];
    let bestScore = -1;
    for (let i = 0; i < json.length; i++) {
      const cand = json[i];
      if (!cand?.category_id) continue;
      const catNorm = normSearch(String(cand.category_name || ""));
      const domNorm = normSearch(String(cand.domain_name || ""));
      let score = 0;
      if (catNorm.length >= 4 && fullHaystack.includes(` ${catNorm} `)) {
        score += 100 + catNorm.length;
      } else if (domNorm.length >= 4 && fullHaystack.includes(` ${domNorm} `)) {
        score += 90 + domNorm.length;
      } else {
        const words = catNorm.split(" ").filter((w) => w.length >= 4);
        if (words.length > 0 && words.every((w) => fullHaystack.includes(` ${w} `))) {
          score += 70 + catNorm.length;
        }
      }
      // Desempate a favor del orden original de Mercado Libre
      if (score > 0 && score > bestScore) {
        bestScore = score;
        chosen = cand;
      }
    }

    const attrs = Array.isArray(chosen.attributes)
      ? chosen.attributes
          .filter((at: AnyObj) => at && at.id && (at.value_id || at.value_name))
          .map((at: AnyObj) => ({
            id: String(at.id),
            ...(at.value_id ? { value_id: String(at.value_id) } : {}),
            ...(at.value_name ? { value_name: String(at.value_name) } : {}),
          }))
      : [];
    return {
      domainId: String(chosen.domain_id || ""),
      categoryId: String(chosen.category_id || ""),
      categoryName: String(chosen.category_name || chosen.domain_name || ""),
      attributes: attrs,
    };
  } catch {
    return { domainId: "", categoryId: "", categoryName: "", attributes: [] };
  }
}

async function lookupMlCatalogByGtin(
  accessToken: string,
  siteId: string,
  gtin: string
): Promise<{
  catalogProductId: string;
  catalogTitle: string;
  catalogPicture: string;
  domainId: string;
  categoryId: string;
  categoryName: string;
} | null> {
  if (!gtin) return null;
  try {
    const searchUrl = `${ML_API_BASE}/products/search?site_id=${encodeURIComponent(
      siteId
    )}&status=active&product_identifier=${encodeURIComponent(gtin)}`;
    const res = await fetch(searchUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(7000),
    });
    const json = (await res.json().catch(() => ({}))) as AnyObj;
    const results = Array.isArray(json?.results) ? json.results : [];
    const prod = results[0];
    if (!res.ok || !prod?.id) return null;

    const catalogProductId = String(prod.id);
    let catalogTitle = String(prod.name || "").trim();
    let catalogPicture =
      (Array.isArray(prod.pictures) && prod.pictures[0]?.url
        ? String(prod.pictures[0].url)
        : "") || "";
    let domainId = String(prod.domain_id || "");
    let categoryId = String(prod.buy_box_winner?.category_id || "");
    let categoryName = "";

    // Consultar detalle del producto de catálogo para obtener category_id real si no vino en search
    if (!categoryId) {
      try {
        const prodRes = await fetch(
          `${ML_API_BASE}/products/${encodeURIComponent(catalogProductId)}`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(6000),
          }
        );
        const prodJson = (await prodRes.json().catch(() => ({}))) as AnyObj;
        if (prodRes.ok && prodJson?.id) {
          catalogTitle = String(prodJson.name || catalogTitle).trim();
          domainId = String(prodJson.domain_id || domainId);
          categoryId = String(
            prodJson.buy_box_winner?.category_id || prodJson.category_id || ""
          );
          if (!catalogPicture && Array.isArray(prodJson.pictures) && prodJson.pictures[0]?.url) {
            catalogPicture = String(prodJson.pictures[0].url);
          }
        }
      } catch {
        // continuar con domain_discovery como respaldo de categoría
      }
    }

    if (!categoryId && catalogTitle) {
      const pred = await resolveMlDomainPrediction(accessToken, siteId, catalogTitle);
      if (pred.categoryId) {
        categoryId = pred.categoryId;
        categoryName = pred.categoryName;
      }
    }

    return {
      catalogProductId,
      catalogTitle,
      catalogPicture,
      domainId,
      categoryId,
      categoryName,
    };
  } catch {
    return null;
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  async function next(): Promise<void> {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await worker(items[cur]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

export async function previewBatchForMercadoLibre(
  tenant: ErpTenantRecord,
  artIds: number[]
): Promise<{
  ok: boolean;
  items: MlPreviewBatchItem[];
  catalogMatches: number;
  traditionalMatches: number;
  message?: string;
}> {
  const cleanIds = Array.from(
    new Set(
      (artIds || [])
        .map((n) => Math.floor(Number(n || 0)))
        .filter((n) => n > 0)
    )
  ).slice(0, 25);

  if (cleanIds.length === 0) {
    return {
      ok: false,
      items: [],
      catalogMatches: 0,
      traditionalMatches: 0,
      message: "Seleccioná al menos un artículo para analizar en Mercado Libre.",
    };
  }

  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return {
      ok: false,
      items: [],
      catalogMatches: 0,
      traditionalMatches: 0,
      message: auth.message || "Cuenta de Mercado Libre no conectada.",
    };
  }

  const [catalog, links] = await Promise.all([
    loadLiveErpCatalogFull(tenant),
    getTenantMercadoLibreLinks(tenant),
  ]);

  const artById = new Map<number, AnyObj>();
  for (const a of catalog.articles) {
    if (a?.id) artById.set(Number(a.id), a);
  }
  const marcaMap = new Map<number, string>();
  for (const m of catalog.marcas) {
    if (m?.id) marcaMap.set(Number(m.id), String(m.nombre || m.n || "").trim());
  }
  const linkedArtSet = new Set(links.map((l) => l.erpArtId).filter((id) => id > 0));
  const siteId = auth.config.mlSiteId || "MLA";
  const token = auth.accessToken;

  const targetArts = cleanIds
    .map((id) => artById.get(id))
    .filter((a): a is AnyObj => Boolean(a && Number(a.bl) !== 1));

  const previewItems = await runWithConcurrency(targetArts, 4, async (art) => {
    const artId = Number(art.id);
    const code = String(art.c || "").trim();
    const name = String(art.n || "").trim();
    const marcaName = marcaMap.get(Number(art.mk || 0)) || "";
    const gtin = extractArticlePrimaryGtin(art);
    const imageUrl = resolveArticlePublicImageUrl(art, tenant);
    const erpStock = Number(art.sf ?? 0);
    const mlStock = computeMlStockFromArticle(art, auth.config);
    const erpPrice =
      auth.config.priceRule.baseList === "mayorista"
        ? Number(art.p2f ?? art.p1f ?? 0)
        : Number(art.p1f ?? 0);
    const mlPrice = computeMlPriceFromArticle(art, auth.config);
    const alreadyPublished = linkedArtSet.has(artId);
    const warnings: string[] = [];

    if (alreadyPublished) warnings.push("Ya publicado y vinculado en ML");
    if (mlPrice <= 0) warnings.push("Precio ML igual a $ 0");
    if (mlStock <= 0) warnings.push("Stock disponible para ML en 0");

    // 1. Intentar match real en Catálogo oficial de Mercado Libre por GTIN/EAN
    const catMatch = gtin ? await lookupMlCatalogByGtin(token, siteId, gtin) : null;
    if (catMatch && catMatch.catalogProductId && catMatch.categoryId) {
      return {
        artId,
        code,
        name,
        title: cleanMlTitle(catMatch.catalogTitle || name),
        marcaName,
        gtin,
        imageUrl,
        erpStock,
        mlStock,
        erpPrice,
        mlPrice,
        mode: "catalog" as const,
        catalogProductId: catMatch.catalogProductId,
        catalogTitle: catMatch.catalogTitle,
        catalogPicture: catMatch.catalogPicture,
        domainId: catMatch.domainId,
        categoryId: catMatch.categoryId,
        categoryName: catMatch.categoryName || catMatch.domainId,
        predictedAttributes: [],
        ready: !alreadyPublished && mlPrice > 0 && mlStock > 0,
        alreadyPublished,
        warnings,
      };
    }

    // 2. Respaldo real: Predictor de categorías / dominios de ML (Publicación Tradicional)
    const searchQuery = [marcaName, name].filter(Boolean).join(" ").trim();
    const pred = await resolveMlDomainPrediction(token, siteId, searchQuery || name);
    if (!pred.categoryId) warnings.push("ML no pudo predecir categoría automáticamente");
    if (!imageUrl) warnings.push("Sin foto cargada en ERP (requerida para publicación tradicional)");

    return {
      artId,
      code,
      name,
      title: cleanMlTitle(name),
      marcaName,
      gtin,
      imageUrl,
      erpStock,
      mlStock,
      erpPrice,
      mlPrice,
      mode: "traditional" as const,
      catalogProductId: "",
      catalogTitle: "",
      catalogPicture: "",
      domainId: pred.domainId,
      categoryId: pred.categoryId,
      categoryName: pred.categoryName,
      predictedAttributes: pred.attributes,
      ready: !alreadyPublished && mlPrice > 0 && mlStock > 0 && Boolean(pred.categoryId && imageUrl),
      alreadyPublished,
      warnings,
    };
  });

  return {
    ok: true,
    items: previewItems,
    catalogMatches: previewItems.filter((i) => i.mode === "catalog").length,
    traditionalMatches: previewItems.filter((i) => i.mode === "traditional").length,
  };
}

export async function publishBatchToMercadoLibre(
  tenant: ErpTenantRecord,
  params: {
    items: MlPublishBatchInputItem[];
    listingTypeId?: "gold_special" | "gold_pro";
    initialStatus?: "active" | "paused";
    warrantyText?: string;
    actor: string;
  }
): Promise<{
  ok: boolean;
  published: number;
  errors: number;
  skipped: number;
  results: MlPublishBatchResultItem[];
  message?: string;
}> {
  const inputItems = Array.isArray(params.items) ? params.items.slice(0, 25) : [];
  if (inputItems.length === 0) {
    return {
      ok: false,
      published: 0,
      errors: 0,
      skipped: 0,
      results: [],
      message: "No hay artículos seleccionados para publicar.",
    };
  }

  const auth = await getValidMercadoLibreAccessToken(tenant);
  if (!auth.ok || !auth.accessToken) {
    return {
      ok: false,
      published: 0,
      errors: 0,
      skipped: 0,
      results: [],
      message: auth.message || "Cuenta de Mercado Libre no conectada.",
    };
  }

  const [catalog, links] = await Promise.all([
    loadLiveErpCatalogFull(tenant),
    getTenantMercadoLibreLinks(tenant),
  ]);

  const artById = new Map<number, AnyObj>();
  for (const a of catalog.articles) {
    if (a?.id) artById.set(Number(a.id), a);
  }
  const marcaMap = new Map<number, string>();
  for (const m of catalog.marcas) {
    if (m?.id) marcaMap.set(Number(m.id), String(m.nombre || m.n || "").trim());
  }
  const linkedArtSet = new Set(links.map((l) => l.erpArtId).filter((id) => id > 0));

  const listingTypeId =
    params.listingTypeId === "gold_pro" ? "gold_pro" : "gold_special";
  const initialStatus = params.initialStatus === "paused" ? "paused" : "active";
  const warrantyType =
    params.warrantyText === "vendedor" ? "Garantía del vendedor" : "Sin garantía";
  const siteId = auth.config.mlSiteId || "MLA";
  const token = auth.accessToken;

  const results: MlPublishBatchResultItem[] = [];
  const newLinks: MercadoLibreItemLink[] = [];
  let published = 0;
  let errors = 0;
  let skipped = 0;

  // Detectar si la cuenta vendedora opera bajo el nuevo modelo User Products (requiere `family_name` en vez de `title`)
  let isUserProductSeller = false;
  try {
    const meRes = await fetch(`${ML_API_BASE}/users/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    const meJson = (await meRes.json().catch(() => ({}))) as AnyObj;
    const tags = Array.isArray(meJson?.tags) ? meJson.tags.map((t: unknown) => String(t)) : [];
    if (tags.includes("user_product_seller")) {
      isUserProductSeller = true;
    }
  } catch {
    // Se detectará igualmente por reintento automático si ML exige family_name
  }

  // Caché de atributos por categoría para enviar solo atributos válidos/requeridos por ML
  const catAttrsCache = new Map<string, Map<string, AnyObj>>();
  const getCategoryAttrsMap = async (catId: string): Promise<Map<string, AnyObj>> => {
    if (catAttrsCache.has(catId)) return catAttrsCache.get(catId)!;
    const map = new Map<string, AnyObj>();
    try {
      const aRes = await fetch(
        `${ML_API_BASE}/categories/${encodeURIComponent(catId)}/attributes`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(7000),
        }
      );
      const aJson = (await aRes.json().catch(() => [])) as AnyObj[];
      if (aRes.ok && Array.isArray(aJson)) {
        for (const attr of aJson) {
          if (attr?.id) map.set(String(attr.id).toUpperCase(), attr);
        }
      }
    } catch {
      // continuar con atributos base
    }
    catAttrsCache.set(catId, map);
    return map;
  };

  const parseVolumeFromName = (text: string): string => {
    const m = String(text || "").match(
      /(\d+(?:[.,]\d+)?)\s*(ML|CC|CM3|LT|LTS|LITROS?|L)\b/i
    );
    if (!m) return "";
    const num = m[1].replace(",", ".");
    const unitRaw = m[2].toUpperCase();
    const unit =
      unitRaw === "ML" || unitRaw === "CC" || unitRaw === "CM3" ? "mL" : "L";
    return `${num} ${unit}`;
  };

  const parseWeightFromName = (text: string): string => {
    const m = String(text || "").match(/(\d+(?:[.,]\d+)?)\s*(KG|KGS|GR|GRS|G)\b/i);
    if (!m) return "";
    const num = m[1].replace(",", ".");
    const unit = m[2].toUpperCase().startsWith("K") ? "kg" : "g";
    return `${num} ${unit}`;
  };

  const parseUnitsPerPackFromName = (text: string): string => {
    const m = String(text || "").match(
      /\b(?:X|PACK\s*X?|CAJA\s*X?)\s*(\d{1,3})\s*(?:U|UN|UNID|UNIDADES|SOBRES|COMPRIMIDOS|CAPSULAS|SAQUITOS)?\b/i
    );
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 500) {
      return String(Number(m[1]));
    }
    return "1";
  };

  for (const rawIn of inputItems) {
    const artId = Math.floor(Number(rawIn?.artId || 0));
    const art = artById.get(artId);
    if (!art || Number(art.bl) === 1) {
      skipped += 1;
      results.push({
        artId,
        code: "",
        name: `#${artId}`,
        ok: false,
        skipped: true,
        mode: "traditional",
        error: "Artículo inexistente o inactivo en ERP.",
      });
      continue;
    }

    const code = String(art.c || "").trim();
    const name = String(art.n || "").trim();
    const marcaName = marcaMap.get(Number(art.mk || 0)) || "";
    const gtin = extractArticlePrimaryGtin(art);
    const imageUrl = resolveArticlePublicImageUrl(art, tenant);
    const targetPrice =
      Number(rawIn.price || 0) > 0
        ? Math.round(Number(rawIn.price) * 100) / 100
        : computeMlPriceFromArticle(art, auth.config);
    const targetStock =
      Number(rawIn.stock || 0) > 0
        ? Math.floor(Number(rawIn.stock))
        : computeMlStockFromArticle(art, auth.config);

    if (linkedArtSet.has(artId)) {
      skipped += 1;
      results.push({
        artId,
        code,
        name,
        ok: false,
        skipped: true,
        mode: rawIn.mode === "catalog" ? "catalog" : "traditional",
        error: "El artículo ya tiene una publicación vinculada en Mercado Libre.",
      });
      continue;
    }

    if (targetPrice <= 0 || targetStock <= 0) {
      errors += 1;
      results.push({
        artId,
        code,
        name,
        ok: false,
        mode: rawIn.mode === "catalog" ? "catalog" : "traditional",
        error: "Precio o stock disponible para Mercado Libre debe ser mayor a 0.",
      });
      continue;
    }

    let mode: "catalog" | "traditional" =
      rawIn.mode === "catalog" && rawIn.catalogProductId ? "catalog" : "traditional";
    let catalogProductId = String(rawIn.catalogProductId || "").trim();
    let categoryId = String(rawIn.categoryId || "").trim();
    let predictedAttributes = Array.isArray(rawIn.predictedAttributes)
      ? rawIn.predictedAttributes
      : [];

    // Si vino sin previsualización previa, resolver contra ML ahora
    if (!categoryId && !catalogProductId) {
      if (gtin) {
        const catMatch = await lookupMlCatalogByGtin(token, siteId, gtin);
        if (catMatch?.catalogProductId && catMatch.categoryId) {
          mode = "catalog";
          catalogProductId = catMatch.catalogProductId;
          categoryId = catMatch.categoryId;
        }
      }
      if (!categoryId) {
        const pred = await resolveMlDomainPrediction(
          token,
          siteId,
          [marcaName, name].filter(Boolean).join(" ") || name
        );
        categoryId = pred.categoryId;
        predictedAttributes = pred.attributes;
      }
    }

    if (!categoryId) {
      errors += 1;
      results.push({
        artId,
        code,
        name,
        ok: false,
        mode,
        error: "Mercado Libre no devolvió una categoría válida para este artículo.",
      });
      continue;
    }

    if (mode === "traditional" && !imageUrl) {
      errors += 1;
      results.push({
        artId,
        code,
        name,
        ok: false,
        mode,
        error: "Falta foto del producto en el ERP para publicación tradicional.",
      });
      continue;
    }

    const title = cleanMlTitle(rawIn.title || name);
    const attrs: Array<{ id: string; value_id?: string; value_name?: string }> = [];
    const seenAttr = new Set<string>();
    const pushAttr = (id: string, valueName?: string, valueId?: string) => {
      const key = String(id || "").trim().toUpperCase();
      if (!key || seenAttr.has(key)) return;
      if (!valueName && !valueId) return;
      seenAttr.add(key);
      attrs.push({
        id: key,
        ...(valueId ? { value_id: String(valueId) } : {}),
        ...(valueName ? { value_name: String(valueName).trim() } : {}),
      });
    };

    if (code) pushAttr("SELLER_SKU", code);
    if (gtin) pushAttr("GTIN", gtin);

    const saleTerms: Array<{ id: string; value_name: string }> = [
      { id: "WARRANTY_TYPE", value_name: warrantyType },
    ];
    if (warrantyType === "Garantía del vendedor") {
      saleTerms.push({ id: "WARRANTY_TIME", value_name: "30 días" });
    }

    const basePayload: AnyObj = {
      site_id: siteId,
      category_id: categoryId,
      price: targetPrice,
      currency_id: "ARS",
      available_quantity: targetStock,
      buying_mode: "buy_it_now",
      condition: "new",
      listing_type_id: listingTypeId,
      channels: ["marketplace"],
      seller_custom_field: code || String(artId),
      sale_terms: saleTerms,
    };

    const catAttrsMap = await getCategoryAttrsMap(categoryId);
    const catHasAttr = (id: string) => catAttrsMap.size === 0 || catAttrsMap.has(id);
    const catAttrRequired = (id: string) => {
      const def = catAttrsMap.get(id);
      return Boolean(def?.tags?.required || def?.tags?.catalog_required);
    };

    const resolvePctAttrOption = (
      attrDef: AnyObj | undefined,
      targetPct: number
    ): { id?: string; name: string } => {
      const vals = Array.isArray(attrDef?.values) ? (attrDef.values as AnyObj[]) : [];
      const fallbackName = `${Number(targetPct) % 1 === 0 ? Math.round(targetPct) : targetPct} %`;
      if (vals.length === 0) return { name: fallbackName };

      let bestExact: { id?: string; name: string } | null = null;
      let bestClose: { id?: string; name: string; diff: number } | null = null;
      let exemptOpt: { id?: string; name: string } | null = null;

      for (const v of vals) {
        const vName = String(v?.name || "").trim();
        const vId = v?.id ? String(v.id) : undefined;
        if (/exento/i.test(vName)) {
          exemptOpt = { id: vId, name: vName };
          continue;
        }
        const m = vName.match(/(\d+(?:[.,]\d+)?)/);
        if (!m) continue;
        const num = Number(m[1].replace(",", "."));
        if (!Number.isFinite(num)) continue;
        const diff = Math.abs(num - targetPct);
        if (diff < 0.05) {
          bestExact = { id: vId, name: vName };
          break;
        }
        if (!bestClose || diff < bestClose.diff) {
          bestClose = { id: vId, name: vName, diff };
        }
      }

      if (bestExact) return bestExact;
      if (targetPct <= 0 && exemptOpt) return exemptOpt;
      if (bestClose) return { id: bestClose.id, name: bestClose.name };
      return { name: fallbackName };
    };

    // Transparencia Fiscal Argentina (MLA): IVA (`VALUE_ADDED_TAX`) e Impuesto Interno (`IMPORT_DUTY`)
    const rawArtIva = Number(art.iva);
    const effectiveArtIva =
      Number.isFinite(rawArtIva) && rawArtIva >= 0 && rawArtIva <= 50 ? rawArtIva : 21;
    const rawArtImpInt = Number(art.ii ?? art.impInt ?? 0);
    const effectiveImpInt =
      Number.isFinite(rawArtImpInt) && rawArtImpInt >= 0 && rawArtImpInt <= 100
        ? rawArtImpInt
        : 0;

    if (catAttrsMap.has("VALUE_ADDED_TAX")) {
      const ivaOpt = resolvePctAttrOption(catAttrsMap.get("VALUE_ADDED_TAX"), effectiveArtIva);
      pushAttr("VALUE_ADDED_TAX", ivaOpt.name, ivaOpt.id);
    }
    if (catAttrsMap.has("IMPORT_DUTY")) {
      const impOpt = resolvePctAttrOption(catAttrsMap.get("IMPORT_DUTY"), effectiveImpInt);
      pushAttr("IMPORT_DUTY", impOpt.name, impOpt.id);
    }

    if (mode === "catalog" && catalogProductId) {
      basePayload.catalog_listing = true;
      basePayload.catalog_product_id = catalogProductId;
      if (isUserProductSeller) {
        basePayload.family_name = title;
      } else {
        basePayload.title = title;
      }
      if (attrs.length > 0) basePayload.attributes = attrs;
    } else {
      for (const pa of predictedAttributes) {
        if (pa?.id && catHasAttr(String(pa.id).toUpperCase())) {
          pushAttr(pa.id, pa.value_name, pa.value_id);
        }
      }
      if (marcaName && catHasAttr("BRAND")) {
        pushAttr("BRAND", marcaName);
      } else if (catAttrRequired("BRAND")) {
        pushAttr("BRAND", "Genérica");
      }
      if (catHasAttr("MODEL")) {
        pushAttr("MODEL", title.slice(0, 40));
      }
      if (!gtin && catAttrsMap.has("EMPTY_GTIN_REASON")) {
        pushAttr("EMPTY_GTIN_REASON", undefined, "17055160");
      }
      const parsedVol = parseVolumeFromName(name);
      if (parsedVol) {
        if (catAttrsMap.has("VOLUME_CAPACITY")) pushAttr("VOLUME_CAPACITY", parsedVol);
        if (catAttrsMap.has("UNIT_VOLUME")) pushAttr("UNIT_VOLUME", parsedVol);
      }
      const parsedWeight = parseWeightFromName(name);
      if (parsedWeight) {
        if (catAttrsMap.has("NET_WEIGHT")) pushAttr("NET_WEIGHT", parsedWeight);
        if (catAttrsMap.has("UNIT_WEIGHT")) pushAttr("UNIT_WEIGHT", parsedWeight);
      }
      const unitsPack = parseUnitsPerPackFromName(name);
      if (catAttrRequired("UNITS_PER_PACK")) {
        pushAttr("UNITS_PER_PACK", unitsPack);
      }
      if (catAttrRequired("UNITS_PER_PACKAGE")) {
        pushAttr("UNITS_PER_PACKAGE", unitsPack);
      }

      if (isUserProductSeller) {
        basePayload.family_name = title;
      } else {
        basePayload.title = title;
      }
      basePayload.pictures = [{ source: imageUrl }];
      if (attrs.length > 0) basePayload.attributes = attrs;
    }

    const postMlItem = async (payloadObj: AnyObj) => {
      const r = await fetch(`${ML_API_BASE}/items`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payloadObj),
        signal: AbortSignal.timeout(12000),
      });
      const j = (await r.json().catch(() => ({}))) as AnyObj;
      return { res: r, json: j };
    };

    let attempt = await postMlItem(basePayload);
    let postRes = attempt.res;
    let postJson = attempt.json;

    // Reintento automático ante cambio de esquema User Products (`family_name` vs `title`), catálogo o atributos fiscales MLA
    if (!postRes.ok) {
      const errStr = JSON.stringify(postJson).toLowerCase();
      const needsTaxAttrs =
        errStr.includes("value_added_tax") || errStr.includes("import_duty");
      const needsFamilyName =
        errStr.includes("family_name") &&
        (errStr.includes("required") || errStr.includes("does not contains") || errStr.includes("title"));
      const rejectsFamilyName =
        Boolean(basePayload.family_name) &&
        errStr.includes("family_name") &&
        errStr.includes("invalid");
      const rejectsTitle =
        Boolean(basePayload.title) &&
        errStr.includes("title") &&
        (errStr.includes("invalid") || errStr.includes("cannot"));

      const withTaxAttrs = (p: AnyObj): AnyObj => {
        const curAttrs = Array.isArray(p.attributes) ? [...(p.attributes as AnyObj[])] : [];
        const hasId = (id: string) =>
          curAttrs.some((a) => String(a?.id || "").toUpperCase() === id);
        if (!hasId("VALUE_ADDED_TAX")) {
          const ivaOpt = resolvePctAttrOption(catAttrsMap.get("VALUE_ADDED_TAX"), effectiveArtIva);
          curAttrs.push({
            id: "VALUE_ADDED_TAX",
            ...(ivaOpt.id ? { value_id: ivaOpt.id } : {}),
            value_name: ivaOpt.name,
          });
        }
        if (!hasId("IMPORT_DUTY")) {
          const impOpt = resolvePctAttrOption(catAttrsMap.get("IMPORT_DUTY"), effectiveImpInt);
          curAttrs.push({
            id: "IMPORT_DUTY",
            ...(impOpt.id ? { value_id: impOpt.id } : {}),
            value_name: impOpt.name,
          });
        }
        return { ...p, attributes: curAttrs };
      };

      if (needsFamilyName || (rejectsTitle && !basePayload.family_name)) {
        isUserProductSeller = true;
        let retryPayload: AnyObj = { ...basePayload, family_name: title };
        delete retryPayload.title;
        if (needsTaxAttrs) retryPayload = withTaxAttrs(retryPayload);
        attempt = await postMlItem(retryPayload);
        postRes = attempt.res;
        postJson = attempt.json;
      } else if (rejectsFamilyName) {
        let retryPayload: AnyObj = { ...basePayload };
        delete retryPayload.family_name;
        if (mode !== "catalog") retryPayload.title = title;
        if (needsTaxAttrs) retryPayload = withTaxAttrs(retryPayload);
        attempt = await postMlItem(retryPayload);
        postRes = attempt.res;
        postJson = attempt.json;
      } else if (mode === "catalog" && (basePayload.title || basePayload.family_name)) {
        let retryPayload: AnyObj = { ...basePayload };
        delete retryPayload.title;
        delete retryPayload.family_name;
        if (needsTaxAttrs) retryPayload = withTaxAttrs(retryPayload);
        attempt = await postMlItem(retryPayload);
        postRes = attempt.res;
        postJson = attempt.json;
      } else if (needsTaxAttrs) {
        const retryPayload = withTaxAttrs(basePayload);
        attempt = await postMlItem(retryPayload);
        postRes = attempt.res;
        postJson = attempt.json;
      }
    }

    if (!postRes.ok || !postJson?.id) {
      errors += 1;
      results.push({
        artId,
        code,
        name,
        ok: false,
        mode,
        error: formatMlApiError(postJson, postRes.status),
      });
      continue;
    }

    const createdId = String(postJson.id);
    let finalStatus = String(postJson.status || "active");
    const permalink = String(postJson.permalink || "");
    const thumbnail = String(postJson.secure_thumbnail || postJson.thumbnail || imageUrl || "");

    if (initialStatus === "paused" && finalStatus !== "paused") {
      try {
        const pauseRes = await fetch(
          `${ML_API_BASE}/items/${encodeURIComponent(createdId)}`,
          {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ status: "paused" }),
            signal: AbortSignal.timeout(8000),
          }
        );
        if (pauseRes.ok) {
          finalStatus = "paused";
        }
      } catch {
        // mantener el estado real devuelto por ML
      }
    }

    linkedArtSet.add(artId);
    published += 1;
    const nowIso = new Date().toISOString();
    newLinks.push({
      id: createdId,
      mlItemId: createdId,
      mlVariationId: "",
      mlTitle: String(postJson.title || title),
      mlPermalink: permalink,
      mlThumbnail: thumbnail,
      mlStatus: finalStatus,
      mlPrice: Number(postJson.price ?? targetPrice),
      mlStock: Number(postJson.available_quantity ?? targetStock),
      mlSku: code,
      mlBarcode: gtin,
      erpArtId: artId,
      erpCode: code,
      erpName: name,
      lastSyncAt: nowIso,
      lastSyncStatus: "ok",
      lastSyncError: "",
    });

    results.push({
      artId,
      code,
      name,
      ok: true,
      mode,
      mlItemId: createdId,
      mlPermalink: permalink,
      mlStatus: finalStatus,
      price: Number(postJson.price ?? targetPrice),
      stock: Number(postJson.available_quantity ?? targetStock),
    });
  }

  if (newLinks.length > 0) {
    const mergedLinks = [...newLinks, ...links];
    await saveTenantMercadoLibreLinks(
      tenant,
      mergedLinks,
      params.actor,
      "ml_batch_publish"
    );
    const updatedCfg = await getTenantMercadoLibreConfig(tenant);
    updatedCfg.lastSyncAt = new Date().toISOString();
    await saveTenantMercadoLibreConfig(
      tenant,
      updatedCfg,
      params.actor,
      "ml_batch_publish_ts"
    );
  }

  return {
    ok: published > 0 || errors === 0,
    published,
    errors,
    skipped,
    results,
    message:
      published > 0
        ? `Publicación finalizada: ${published} publicada(s) y vinculada(s) al ERP${errors ? `, ${errors} con error` : ""}${skipped ? `, ${skipped} omitida(s)` : ""}.`
        : `No se publicaron artículos (${errors} con error, ${skipped} omitidos).`,
  };
}
