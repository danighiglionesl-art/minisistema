/**
 * Cliente oficial ARCA / AFIP Producción (y Homologación) — WSAA + WSFEv1
 *
 * Implementación 100% compatible con Vercel Serverless (Node.js puro sin binario openssl),
 * reutilizando la firma CMS/PKCS#7 RFC 5652 de `arca-padron-client.ts` y caché persistente
 * del Ticket de Acceso (TA) en Supabase (`erp_platform_secrets`) para evitar errores
 * `alreadyAuthenticated` entre instancias Lambda.
 *
 * Cumple RG 5616 (`CondicionIVAReceptorId` obligatorio en `FECAESolicitar`) y conciliación
 * exacta al centavo de `ImpNeto + ImpIVA = ImpTotal` para alícuotas múltiples.
 */

import https from "node:https";
import { buildCmsSignedDataBase64 } from "./arca-padron-client";
import { getPlatformSupabase } from "./supabase-server";
import type { ErpTenantRecord } from "./types";

export type ArcaEntornoMode = "produccion" | "homologacion";

export interface ArcaWsfeCredentials {
  cuit: string;
  certPem: string;
  keyPem: string;
  entornoMode: ArcaEntornoMode;
  titular?: string;
  emision?: string;
  vencimiento?: string;
}

export interface ArcaWsfeTa {
  token: string;
  sign: string;
  cuit: string;
  entornoMode: ArcaEntornoMode;
  generationTime: string;
  expirationTime: string;
  expiresAtMs: number;
  cached?: boolean;
}

export interface ArcaErrorOrObs {
  code: number;
  msg: string;
}

export interface ArcaPtoVentaInfo {
  nro: number;
  emisionTipo: string;
  bloqueado: string;
  fchBaja: string;
}

export interface ArcaAlicIva {
  Id: number;
  BaseImp: number;
  Importe: number;
}

export interface ArcaComputedAmounts {
  ok: true;
  impTotal: number;
  impTotConc: number;
  impNeto: number;
  impOpEx: number;
  impTrib: number;
  impIVA: number;
  alicIva: ArcaAlicIva[];
}

export interface ArcaLoteEntry {
  comp: Record<string, any>;
  cbteNro: number;
  fechaIso?: string;
}

export interface ArcaDetResult {
  ok: boolean;
  resultado: string;
  cbteNro: number;
  codArca: string;
  cae: string;
  caeVto: string;
  caeVtoRaw: string;
  cbteFch: string;
  fechaIso: string;
  impTotal: number;
  impNeto: number;
  impIVA: number;
  arcaQrUrl: string;
  qrImgSrc: string;
  observaciones: ArcaErrorOrObs[];
  errors: ArcaErrorOrObs[];
}

const WSAA_URL: Record<ArcaEntornoMode, string> = {
  produccion: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
  homologacion: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
};

const WSFE_URL: Record<ArcaEntornoMode, string> = {
  produccion: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
  homologacion: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
};

const WSFE_NS = "http://ar.gov.afip.dif.FEV1/";

const taMemoryCache = new Map<string, ArcaWsfeTa>();
const inFlightTaRequests = new Map<string, Promise<ArcaWsfeTa>>();
const credsMemoryCache = new Map<string, { creds: ArcaWsfeCredentials | null; expiresAt: number }>();

export function getArgentinaDateIso(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    const ar = new Date(date.getTime() - 3 * 3600 * 1000);
    return ar.toISOString().slice(0, 10);
  }
}

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function formatArcaIsoUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function escapeXml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(str: string): string {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getXmlTagText(xml: string, tagName: string): string {
  const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tagName}>`, "i");
  const m = xml.match(re);
  return m ? unescapeXml(m[1]).trim() : "";
}

function extractSoapFault(xml: string): string {
  const faultString = getXmlTagText(xml, "faultstring");
  if (faultString) {
    const faultCode = getXmlTagText(xml, "faultcode");
    return faultCode ? `[${faultCode}] ${faultString}` : faultString;
  }
  return "";
}

function parseErrorsAndObs(xml: string): {
  errors: ArcaErrorOrObs[];
  observaciones: ArcaErrorOrObs[];
} {
  const errors: ArcaErrorOrObs[] = [];
  const observaciones: ArcaErrorOrObs[] = [];

  const errBlocks = xml.match(/<(?:[a-zA-Z0-9_]+:)?Err>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?Err>/gi) || [];
  for (const blk of errBlocks) {
    const code = Number(getXmlTagText(blk, "Code") || 0);
    const msg = getXmlTagText(blk, "Msg");
    if (code || msg) errors.push({ code, msg });
  }

  const obsBlocks = xml.match(/<(?:[a-zA-Z0-9_]+:)?Obs>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?Obs>/gi) || [];
  for (const blk of obsBlocks) {
    const code = Number(getXmlTagText(blk, "Code") || 0);
    const msg = getXmlTagText(blk, "Msg");
    if (code || msg) observaciones.push({ code, msg });
  }

  return { errors, observaciones };
}

// Agente HTTPS compatible con el handshake DH heredado de servicios1.afip.gov.ar en Node.js 20 / OpenSSL 3
const AFIP_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 12,
  ciphers: "DEFAULT:@SECLEVEL=1",
});

async function httpPostSoap(
  url: string,
  soapAction: string,
  xmlBody: string,
  timeoutMs = 25_000
): Promise<{ ok: boolean; status: number; body: string; error?: string }> {
  return new Promise((resolve) => {
    try {
      const payloadBuf = Buffer.from(xmlBody, "utf8");
      const req = https.request(
        url,
        {
          method: "POST",
          agent: AFIP_HTTPS_AGENT,
          headers: {
            "Content-Type": "text/xml; charset=utf-8",
            SOAPAction: `"${soapAction}"`,
            Accept: "text/xml, application/xml, */*",
            "Content-Length": String(payloadBuf.byteLength),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            const status = res.statusCode || 0;
            if (!body) {
              resolve({
                ok: false,
                status,
                body: "",
                error: `Respuesta vacía de ARCA (HTTP ${status})`,
              });
              return;
            }
            resolve({
              ok: status >= 200 && status < 300,
              status,
              body,
            });
          });
        }
      );

      req.on("timeout", () => {
        req.destroy(new Error(`Timeout (${Math.round(timeoutMs / 1000)}s) conectando con ARCA`));
      });

      req.on("error", (err) => {
        resolve({
          ok: false,
          status: 0,
          body: "",
          error: err instanceof Error ? err.message : "Error de red comunicando con ARCA",
        });
      });

      req.write(payloadBuf);
      req.end();
    } catch (err) {
      resolve({
        ok: false,
        status: 0,
        body: "",
        error: err instanceof Error ? err.message : "Error preparando solicitud SOAP ARCA",
      });
    }
  });
}

// ----------------------------------------------------------------------------
// Resolución segura de credenciales WSFE por tenant
// ----------------------------------------------------------------------------
export function stripCertSecretsForClient(cert: Record<string, any> | undefined | null): Record<string, any> {
  if (!cert || typeof cert !== "object") return {};
  const copy = { ...cert };
  const hasCert = Boolean(copy.certPem && copy.keyPem) || Boolean(copy.hasCert);
  delete copy.certPem;
  delete copy.keyPem;
  delete copy.privateKey;
  delete copy.key_pem;
  delete copy.cert_pem;
  copy.hasCert = hasCert;
  return copy;
}

export async function resolveTenantArcaWsfeCredentials(
  tenant: Pick<ErpTenantRecord, "slug" | "db_schema">,
  dbCert?: Record<string, any> | null
): Promise<ArcaWsfeCredentials | null> {
  const slug = String(tenant.slug || "").trim().toLowerCase();
  const cached = credsMemoryCache.get(slug);
  if (cached && cached.expiresAt > Date.now() && cached.creds) {
    return cached.creds;
  }

  // 1. Buscar en tabla segura `erp_platform_secrets` (clave `arca_wsfe_creds_<slug>`)
  try {
    const sb = await getPlatformSupabase();
    const { data, error } = await sb
      .from("erp_platform_secrets")
      .select("value")
      .eq("key", `arca_wsfe_creds_${slug}`)
      .maybeSingle();

    if (!error && data?.value) {
      const parsed = JSON.parse(String(data.value)) as Partial<ArcaWsfeCredentials>;
      const cuit = String(parsed.cuit || "").replace(/\D/g, "");
      const certPem = String(parsed.certPem || "").trim();
      const keyPem = String(parsed.keyPem || "").trim();
      if (
        cuit.length === 11 &&
        certPem.includes("BEGIN CERTIFICATE") &&
        keyPem.includes("PRIVATE KEY")
      ) {
        const creds: ArcaWsfeCredentials = {
          cuit,
          certPem,
          keyPem,
          entornoMode: parsed.entornoMode === "homologacion" ? "homologacion" : "produccion",
          titular: parsed.titular,
          emision: parsed.emision,
          vencimiento: parsed.vencimiento,
        };
        credsMemoryCache.set(slug, { creds, expiresAt: Date.now() + 60_000 });
        return creds;
      }
    }
  } catch {
    // Continuar con fallback de dbCert
  }

  // 2. Fallback: certificado cargado desde SuperAdmin en `arca_comprobantes_db.certificado`
  if (dbCert && typeof dbCert === "object") {
    const cuit = String(dbCert.cuit || "").replace(/\D/g, "");
    const certPem = String(dbCert.certPem || "").trim();
    const keyPem = String(dbCert.keyPem || "").trim();
    if (
      cuit.length === 11 &&
      certPem.includes("BEGIN CERTIFICATE") &&
      keyPem.includes("PRIVATE KEY")
    ) {
      const entornoStr = String(dbCert.entornoMode || dbCert.entorno || "produccion").toLowerCase();
      const creds: ArcaWsfeCredentials = {
        cuit,
        certPem,
        keyPem,
        entornoMode: entornoStr.includes("homo") ? "homologacion" : "produccion",
        titular: String(dbCert.titular || ""),
        emision: String(dbCert.emision || ""),
        vencimiento: String(dbCert.vencimiento || ""),
      };
      credsMemoryCache.set(slug, { creds, expiresAt: Date.now() + 60_000 });
      return creds;
    }
  }

  return null;
}

// ----------------------------------------------------------------------------
// Caché persistente de TA (`wsfe`) por CUIT y entorno en Supabase
// ----------------------------------------------------------------------------
function taCacheKey(entornoMode: ArcaEntornoMode, cuit: string): string {
  return `arca_wsaa_ta_wsfe_${entornoMode}_${cuit}`;
}

async function readPersistedWsfeTa(
  entornoMode: ArcaEntornoMode,
  cuit: string
): Promise<ArcaWsfeTa | null> {
  try {
    const sb = await getPlatformSupabase();
    const { data, error } = await sb
      .from("erp_platform_secrets")
      .select("value")
      .eq("key", taCacheKey(entornoMode, cuit))
      .maybeSingle();
    if (error || !data?.value) return null;
    const parsed = JSON.parse(String(data.value)) as ArcaWsfeTa;
    if (
      parsed &&
      parsed.token &&
      parsed.sign &&
      parsed.expiresAtMs > Date.now() + 180_000
    ) {
      return { ...parsed, cached: true };
    }
  } catch {
    // Ignorar error de lectura de caché
  }
  return null;
}

async function persistWsfeTa(ta: ArcaWsfeTa): Promise<void> {
  try {
    const sb = await getPlatformSupabase();
    await sb.from("erp_platform_secrets").upsert(
      {
        key: taCacheKey(ta.entornoMode, ta.cuit),
        value: JSON.stringify({
          token: ta.token,
          sign: ta.sign,
          cuit: ta.cuit,
          entornoMode: ta.entornoMode,
          generationTime: ta.generationTime,
          expirationTime: ta.expirationTime,
          expiresAtMs: ta.expiresAtMs,
        }),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" }
    );
  } catch {
    // No bloquear emisión si falla guardado de caché
  }
}

export async function getArcaWsfeTa(
  creds: ArcaWsfeCredentials,
  forceRefresh = false
): Promise<ArcaWsfeTa> {
  const key = `${creds.entornoMode}:${creds.cuit}`;

  if (!forceRefresh) {
    const mem = taMemoryCache.get(key);
    if (mem && mem.expiresAtMs > Date.now() + 180_000) {
      return { ...mem, cached: true };
    }

    const persisted = await readPersistedWsfeTa(creds.entornoMode, creds.cuit);
    if (persisted) {
      taMemoryCache.set(key, persisted);
      return persisted;
    }
  }

  const existingFlight = inFlightTaRequests.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const promise = (async (): Promise<ArcaWsfeTa> => {
    const nowMs = Date.now();
    const uniqueId = Math.floor(nowMs / 1000);
    const genTime = formatArcaIsoUtc(nowMs - 300_000);
    const expTime = formatArcaIsoUtc(nowMs + 300_000);

    const traXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<loginTicketRequest version="1.0">` +
      `<header>` +
      `<uniqueId>${uniqueId}</uniqueId>` +
      `<generationTime>${genTime}</generationTime>` +
      `<expirationTime>${expTime}</expirationTime>` +
      `</header>` +
      `<service>wsfe</service>` +
      `</loginTicketRequest>`;

    const cmsBase64 = buildCmsSignedDataBase64(traXml, creds.certPem, creds.keyPem);

    const soapEnvelope =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov">` +
      `<soapenv:Header/>` +
      `<soapenv:Body>` +
      `<wsaa:loginCms><wsaa:in0>${cmsBase64}</wsaa:in0></wsaa:loginCms>` +
      `</soapenv:Body>` +
      `</soapenv:Envelope>`;

    const res = await httpPostSoap(WSAA_URL[creds.entornoMode], "", soapEnvelope, 20_000);
    if (!res.body) {
      throw new Error(res.error || "Sin respuesta del servicio WSAA de ARCA.");
    }

    const fault = extractSoapFault(res.body);
    if (fault) {
      if (/alreadyAuthenticated/i.test(fault)) {
        // Otra instancia Lambda puede haber obtenido el TA segundos antes: reintentar lectura desde Supabase
        const retryPersisted = await readPersistedWsfeTa(creds.entornoMode, creds.cuit);
        if (retryPersisted) {
          taMemoryCache.set(key, retryPersisted);
          return retryPersisted;
        }
        throw new Error(
          `ARCA WSAA informó que ya existe un Ticket de Acceso vigente (alreadyAuthenticated) para CUIT ${creds.cuit}. Esperá unos minutos o aguardá a que expire el TA anterior.`
        );
      }
      throw new Error(`ARCA WSAA rechazó la autenticación: ${fault}`);
    }

    const loginCmsReturn = getXmlTagText(res.body, "loginCmsReturn");
    if (!loginCmsReturn) {
      throw new Error("Respuesta WSAA inválida: no se encontró loginCmsReturn.");
    }

    const token = getXmlTagText(loginCmsReturn, "token");
    const sign = getXmlTagText(loginCmsReturn, "sign");
    const generationTime = getXmlTagText(loginCmsReturn, "generationTime") || genTime;
    const expirationTime = getXmlTagText(loginCmsReturn, "expirationTime") || formatArcaIsoUtc(nowMs + 11 * 3600 * 1000);

    if (!token || !sign) {
      throw new Error("Respuesta WSAA inválida: faltan token o sign.");
    }

    const parsedExp = Date.parse(expirationTime);
    const expiresAtMs = Number.isFinite(parsedExp) ? parsedExp : nowMs + 11 * 3600 * 1000;

    const ta: ArcaWsfeTa = {
      token,
      sign,
      cuit: creds.cuit,
      entornoMode: creds.entornoMode,
      generationTime,
      expirationTime,
      expiresAtMs,
      cached: false,
    };

    taMemoryCache.set(key, ta);
    await persistWsfeTa(ta);
    return ta;
  })();

  inFlightTaRequests.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlightTaRequests.delete(key);
  }
}

function buildAuthXml(ta: ArcaWsfeTa): string {
  return (
    `<ar:Auth>` +
    `<ar:Token>${escapeXml(ta.token)}</ar:Token>` +
    `<ar:Sign>${escapeXml(ta.sign)}</ar:Sign>` +
    `<ar:Cuit>${escapeXml(ta.cuit)}</ar:Cuit>` +
    `</ar:Auth>`
  );
}

// ----------------------------------------------------------------------------
// FEDummy
// ----------------------------------------------------------------------------
export async function arcaWsfeDummy(
  entornoMode: ArcaEntornoMode = "produccion"
): Promise<{
  ok: boolean;
  appServer?: string;
  dbServer?: string;
  authServer?: string;
  error?: string;
}> {
  const env =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${WSFE_NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:FEDummy/></soapenv:Body></soapenv:Envelope>`;

  const res = await httpPostSoap(WSFE_URL[entornoMode], `${WSFE_NS}FEDummy`, env, 15_000);
  if (!res.body) {
    return { ok: false, error: res.error || "Error consultando FEDummy." };
  }
  const fault = extractSoapFault(res.body);
  if (fault) return { ok: false, error: fault };

  const appServer = getXmlTagText(res.body, "AppServer");
  const dbServer = getXmlTagText(res.body, "DbServer");
  const authServer = getXmlTagText(res.body, "AuthServer");
  const allOk = appServer === "OK" && dbServer === "OK" && authServer === "OK";

  return {
    ok: allOk,
    appServer,
    dbServer,
    authServer,
    ...(allOk ? {} : { error: `FEDummy degradado: App=${appServer} Db=${dbServer} Auth=${authServer}` }),
  };
}

// ----------------------------------------------------------------------------
// FEParamGetPtosVenta
// ----------------------------------------------------------------------------
export async function arcaWsfePtosVenta(
  ta: ArcaWsfeTa
): Promise<{
  ok: boolean;
  ptosVenta: ArcaPtoVentaInfo[];
  errors: ArcaErrorOrObs[];
  error?: string;
}> {
  const env =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${WSFE_NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:FEParamGetPtosVenta>` +
    buildAuthXml(ta) +
    `</ar:FEParamGetPtosVenta></soapenv:Body></soapenv:Envelope>`;

  const res = await httpPostSoap(WSFE_URL[ta.entornoMode], `${WSFE_NS}FEParamGetPtosVenta`, env, 15_000);
  if (!res.body) {
    return { ok: false, ptosVenta: [], errors: [], error: res.error || "Error en FEParamGetPtosVenta." };
  }
  const fault = extractSoapFault(res.body);
  if (fault) return { ok: false, ptosVenta: [], errors: [], error: fault };

  const meta = parseErrorsAndObs(res.body);
  const blocks = res.body.match(/<(?:[a-zA-Z0-9_]+:)?PtoVenta>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?PtoVenta>/gi) || [];
  const ptosVenta: ArcaPtoVentaInfo[] = blocks.map((blk) => ({
    nro: Number(getXmlTagText(blk, "Nro") || 0),
    emisionTipo: getXmlTagText(blk, "EmisionTipo"),
    bloqueado: getXmlTagText(blk, "Bloqueado"),
    fchBaja: getXmlTagText(blk, "FchBaja"),
  }));

  return {
    ok: meta.errors.length === 0,
    ptosVenta,
    errors: meta.errors,
    ...(meta.errors.length > 0
      ? { error: meta.errors.map((e) => `[${e.code}] ${e.msg}`).join(" | ") }
      : {}),
  };
}

// ----------------------------------------------------------------------------
// FECompUltimoAutorizado
// ----------------------------------------------------------------------------
export async function arcaWsfeUltimoAutorizado(
  ta: ArcaWsfeTa,
  ptoVta: number,
  cbteTipo: number
): Promise<{
  ok: boolean;
  ptoVta: number;
  cbteTipo: number;
  cbteNro: number;
  errors: ArcaErrorOrObs[];
  error?: string;
}> {
  const env =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${WSFE_NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:FECompUltimoAutorizado>` +
    buildAuthXml(ta) +
    `<ar:PtoVta>${ptoVta}</ar:PtoVta>` +
    `<ar:CbteTipo>${cbteTipo}</ar:CbteTipo>` +
    `</ar:FECompUltimoAutorizado></soapenv:Body></soapenv:Envelope>`;

  const res = await httpPostSoap(WSFE_URL[ta.entornoMode], `${WSFE_NS}FECompUltimoAutorizado`, env, 15_000);
  if (!res.body) {
    return { ok: false, ptoVta, cbteTipo, cbteNro: 0, errors: [], error: res.error };
  }
  const fault = extractSoapFault(res.body);
  if (fault) return { ok: false, ptoVta, cbteTipo, cbteNro: 0, errors: [], error: fault };

  const meta = parseErrorsAndObs(res.body);
  if (meta.errors.length > 0) {
    return {
      ok: false,
      ptoVta,
      cbteTipo,
      cbteNro: 0,
      errors: meta.errors,
      error: meta.errors.map((e) => `[${e.code}] ${e.msg}`).join(" | "),
    };
  }

  const cbteNroRaw = getXmlTagText(res.body, "CbteNro");
  if (cbteNroRaw === "") {
    return { ok: false, ptoVta, cbteTipo, cbteNro: 0, errors: [], error: "No se pudo leer CbteNro de ARCA." };
  }

  return {
    ok: true,
    ptoVta,
    cbteTipo,
    cbteNro: Number(cbteNroRaw),
    errors: [],
  };
}

// ----------------------------------------------------------------------------
// FECompConsultar
// ----------------------------------------------------------------------------
export async function arcaWsfeConsultarComprobante(
  ta: ArcaWsfeTa,
  ptoVta: number,
  cbteTipo: number,
  cbteNro: number
): Promise<{
  ok: boolean;
  ptoVta: number;
  cbteTipo: number;
  cbteNro: number;
  resultado?: string;
  cae?: string;
  fchVto?: string;
  cbteFch?: string;
  impTotal?: number;
  impNeto?: number;
  impIVA?: number;
  docTipo?: number;
  docNro?: string;
  emisionTipo?: string;
  errors?: ArcaErrorOrObs[];
  error?: string;
}> {
  const env =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${WSFE_NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:FECompConsultar>` +
    buildAuthXml(ta) +
    `<ar:FeCompConsReq>` +
    `<ar:CbteTipo>${cbteTipo}</ar:CbteTipo>` +
    `<ar:CbteNro>${cbteNro}</ar:CbteNro>` +
    `<ar:PtoVta>${ptoVta}</ar:PtoVta>` +
    `</ar:FeCompConsReq>` +
    `</ar:FECompConsultar></soapenv:Body></soapenv:Envelope>`;

  const res = await httpPostSoap(WSFE_URL[ta.entornoMode], `${WSFE_NS}FECompConsultar`, env, 15_000);
  if (!res.body) {
    return { ok: false, ptoVta, cbteTipo, cbteNro, error: res.error };
  }
  const fault = extractSoapFault(res.body);
  if (fault) return { ok: false, ptoVta, cbteTipo, cbteNro, error: fault };

  const meta = parseErrorsAndObs(res.body);
  if (meta.errors.length > 0) {
    return {
      ok: false,
      ptoVta,
      cbteTipo,
      cbteNro,
      errors: meta.errors,
      error: meta.errors.map((e) => `[${e.code}] ${e.msg}`).join(" | "),
    };
  }

  return {
    ok: true,
    ptoVta,
    cbteTipo,
    cbteNro,
    resultado: getXmlTagText(res.body, "Resultado"),
    cae: getXmlTagText(res.body, "CodAutorizacion"),
    fchVto: getXmlTagText(res.body, "FchVto"),
    cbteFch: getXmlTagText(res.body, "CbteFch"),
    impTotal: Number(getXmlTagText(res.body, "ImpTotal") || 0),
    impNeto: Number(getXmlTagText(res.body, "ImpNeto") || 0),
    impIVA: Number(getXmlTagText(res.body, "ImpIVA") || 0),
    docTipo: Number(getXmlTagText(res.body, "DocTipo") || 0),
    docNro: getXmlTagText(res.body, "DocNro"),
    emisionTipo: getXmlTagText(res.body, "EmisionTipo"),
  };
}

// ----------------------------------------------------------------------------
// Resoluciones de códigos ARCA, RG 5616 y cálculo exacto al centavo
// ----------------------------------------------------------------------------
export function arcaWsfeResolveCbteTipo(tipoBase: string, letra: string): number {
  const l = String(letra || "B").trim().toUpperCase();
  const tb = String(tipoBase || "Factura").trim().toUpperCase();
  const isNc = tb.includes("CRÉDITO") || tb.includes("CREDITO") || tb === "NC";
  const isNd = tb.includes("DÉBITO") || tb.includes("DEBITO") || tb === "ND";
  if (l === "A") return isNc ? 3 : isNd ? 2 : 1;
  if (l === "C") return isNc ? 13 : isNd ? 12 : 11;
  return isNc ? 8 : isNd ? 7 : 6;
}

export function arcaWsfeResolveCondIvaReceptor(respIvaRaw: string, letra: string): number {
  const r = String(respIvaRaw || "").trim().toUpperCase();
  const l = String(letra || "B").trim().toUpperCase();
  if (l === "A") {
    if (r.includes("MONOTRIB")) {
      return r.includes("SOCIAL") ? 13 : 6;
    }
    return 1; // IVA Responsable Inscripto
  }
  if (r.includes("EXENTO")) return 4;
  if (r.includes("NO ALCANZ")) return 15;
  if (r.includes("MONOTRIB")) return r.includes("SOCIAL") ? 13 : 6;
  if (r.includes("NO CATEGOR")) return 7;
  if (r.includes("INSCRIPTO")) return 1;
  return 5; // Consumidor Final
}

export function arcaWsfeResolveDocReceptor(
  rawDoc: string,
  letra: string,
  _condIvaId: number
): { ok: true; docTipo: number; docNro: string } | { ok: false; error: string } {
  const digits = String(rawDoc || "").replace(/\D/g, "");
  const isZero = !digits || /^0+$/.test(digits);
  const l = String(letra || "B").trim().toUpperCase();

  if (l === "A") {
    if (isZero || digits.length !== 11) {
      return {
        ok: false,
        error: `Para comprobante A se requiere un CUIT válido de 11 dígitos (recibido: "${rawDoc}").`,
      };
    }
    return { ok: true, docTipo: 80, docNro: digits };
  }
  if (isZero) {
    return { ok: true, docTipo: 99, docNro: "0" };
  }
  if (digits.length === 11) {
    return { ok: true, docTipo: 80, docNro: digits };
  }
  if (digits.length >= 7 && digits.length <= 8) {
    return { ok: true, docTipo: 96, docNro: digits.replace(/^0+/, "") || "0" };
  }
  return { ok: true, docTipo: 99, docNro: "0" };
}

function mapIvaId(pct: number): { id: number; rate: number } {
  if (Math.abs(pct - 21.0) < 0.25) return { id: 5, rate: 0.21 };
  if (Math.abs(pct - 10.5) < 0.25) return { id: 4, rate: 0.105 };
  if (Math.abs(pct - 27.0) < 0.25) return { id: 6, rate: 0.27 };
  if (Math.abs(pct - 5.0) < 0.25) return { id: 8, rate: 0.05 };
  if (Math.abs(pct - 2.5) < 0.25) return { id: 9, rate: 0.025 };
  if (Math.abs(pct - 0.0) < 0.05) return { id: 3, rate: 0.0 };
  return { id: 5, rate: 0.21 };
}

export function arcaWsfeComputeAmounts(
  comp: Record<string, any>,
  cbteTipo = 6
): ArcaComputedAmounts | { ok: false; error: string } {
  const rawImp = Number(comp.importe ?? comp.total ?? 0);
  const impTotal = round2(Math.abs(Number.isFinite(rawImp) ? rawImp : 0));
  if (impTotal <= 0) {
    return { ok: false, error: "El importe total del comprobante debe ser mayor a $ 0,00." };
  }

  // Comprobantes C (Monotributo / Exento): sin discriminación de IVA
  if (cbteTipo === 11 || cbteTipo === 12 || cbteTipo === 13) {
    return {
      ok: true,
      impTotal,
      impTotConc: 0,
      impNeto: impTotal,
      impOpEx: 0,
      impTrib: 0,
      impIVA: 0,
      alicIva: [],
    };
  }

  const bucketsFinal = new Map<string, { id: number; rate: number; final: number }>();
  const items = Array.isArray(comp.items) ? comp.items : [];
  let sumItemsFinal = 0;

  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const rawLine =
      it.subtotal !== undefined && it.subtotal !== null
        ? Number(it.subtotal)
        : Number(it.qty ?? it.cantidad ?? 1) * Number(it.unitPrice ?? it.precioFinal ?? 0);
    const lineFinal = Math.round(Math.abs(Number.isFinite(rawLine) ? rawLine : 0) * 10000) / 10000;
    if (lineFinal <= 0) continue;

    const ivaPct =
      it.ivaPct !== undefined && it.ivaPct !== null
        ? Number(it.ivaPct)
        : it.iva !== undefined && it.iva !== null
          ? Number(it.iva)
          : 21.0;
    const meta = mapIvaId(Number.isFinite(ivaPct) ? ivaPct : 21.0);
    const idKey = String(meta.id);
    const prev = bucketsFinal.get(idKey);
    if (prev) {
      prev.final += lineFinal;
    } else {
      bucketsFinal.set(idKey, { id: meta.id, rate: meta.rate, final: lineFinal });
    }
    sumItemsFinal += lineFinal;
  }

  if (bucketsFinal.size === 0 || sumItemsFinal <= 0) {
    const totGrav = round2(Math.abs(Number(comp.totalGravado || 0)));
    const totIva = round2(Math.abs(Number(comp.totalIva || 0)));
    let meta = { id: 5, rate: 0.21 };
    if (totGrav > 0 && totIva > 0) {
      meta = mapIvaId((totIva / totGrav) * 100);
    }
    bucketsFinal.set(String(meta.id), { id: meta.id, rate: meta.rate, final: impTotal });
    sumItemsFinal = impTotal;
  }

  // Escalar proporcionalmente para absorber descuentos globales o redondeos de caja
  const scale = impTotal / sumItemsFinal;
  const scaledBuckets: Array<{ id: number; rate: number; final: number }> = [];
  let sumRoundedFinals = 0;
  let largestIdx = -1;
  let largestVal = -1;

  for (const b of bucketsFinal.values()) {
    const scaled = round2(b.final * scale);
    if (scaled <= 0) continue;
    const idx = scaledBuckets.length;
    scaledBuckets.push({ id: b.id, rate: b.rate, final: scaled });
    sumRoundedFinals = round2(sumRoundedFinals + scaled);
    if (scaled > largestVal) {
      largestVal = scaled;
      largestIdx = idx;
    }
  }

  if (scaledBuckets.length === 0) {
    scaledBuckets.push({ id: 5, rate: 0.21, final: impTotal });
    largestIdx = 0;
    sumRoundedFinals = impTotal;
  }

  const diffTotal = round2(impTotal - sumRoundedFinals);
  if (Math.abs(diffTotal) > 0 && largestIdx >= 0) {
    scaledBuckets[largestIdx].final = round2(scaledBuckets[largestIdx].final + diffTotal);
  }

  const alicIva: ArcaAlicIva[] = [];
  let impNeto = 0;
  let impIVA = 0;

  for (const b of scaledBuckets) {
    const finalVal = round2(b.final);
    if (finalVal <= 0) continue;
    let base: number;
    let iva: number;
    if (b.rate <= 0) {
      base = finalVal;
      iva = 0;
    } else {
      base = round2(finalVal / (1 + b.rate));
      iva = round2(finalVal - base);
    }
    alicIva.push({ Id: b.id, BaseImp: base, Importe: iva });
    impNeto = round2(impNeto + base);
    impIVA = round2(impIVA + iva);
  }

  const impTotalFinal = round2(impNeto + impIVA);

  return {
    ok: true,
    impTotal: impTotalFinal,
    impTotConc: 0,
    impNeto,
    impOpEx: 0,
    impTrib: 0,
    impIVA,
    alicIva,
  };
}

export function arcaWsfeBuildQr(
  cuitEmisor: string,
  ptoVta: number,
  cbteTipo: number,
  cbteNro: number,
  fechaIso: string,
  importe: number,
  docTipo: number,
  docNro: string,
  cae: string
): { arcaQrUrl: string; qrImgSrc: string } {
  const qrPayload = {
    ver: 1,
    fecha: fechaIso,
    cuit: Number(String(cuitEmisor).replace(/\D/g, "")),
    ptoVta,
    tipoCmp: cbteTipo,
    nroCmp: cbteNro,
    importe: round2(importe),
    moneda: "PES",
    ctz: 1,
    tipoDocRec: docTipo,
    nroDocRec: Number(String(docNro || "0").replace(/\D/g, "") || 0),
    tipoCodAut: "E",
    codAut: Number(String(cae || "0").replace(/\D/g, "") || 0),
  };
  const b64 = Buffer.from(JSON.stringify(qrPayload), "utf8").toString("base64");
  const arcaQrUrl = `https://www.afip.gob.ar/fe/qr/?p=${b64}`;
  const qrImgSrc = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&ecc=M&margin=1&color=000000&bgcolor=ffffff&data=${encodeURIComponent(
    arcaQrUrl
  )}`;
  return { arcaQrUrl, qrImgSrc };
}

export function arcaWsfeFmtFchVto(rawYmd: string): string {
  const m = String(rawYmd || "").trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(rawYmd || "");
}

// ----------------------------------------------------------------------------
// FECAESolicitar — Lote homogéneo (mismo PtoVta y mismo CbteTipo)
// ----------------------------------------------------------------------------
export async function arcaWsfeSolicitarCaeLote(
  ta: ArcaWsfeTa,
  ptoVta: number,
  cbteTipo: number,
  entries: ArcaLoteEntry[]
): Promise<{
  ok: boolean;
  cabResultado?: string;
  resultsByNro: Record<number, ArcaDetResult>;
  errors: ArcaErrorOrObs[];
  observaciones: ArcaErrorOrObs[];
  error?: string;
}> {
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      ok: false,
      resultsByNro: {},
      errors: [],
      observaciones: [],
      error: "Lote vacío para FECAESolicitar.",
    };
  }

  const isNcOrNd = [2, 3, 7, 8, 12, 13].includes(cbteTipo);
  const detXmlParts: string[] = [];
  const preparedMeta = new Map<
    number,
    {
      cbteNro: number;
      fechaIso: string;
      docTipo: number;
      docNro: string;
      condIvaId: number;
      amounts: ArcaComputedAmounts;
    }
  >();

  const defaultTodayIso = getArgentinaDateIso();

  for (const entry of entries) {
    const comp = entry.comp || {};
    const cbteNro = Number(entry.cbteNro || 0);
    let fechaIso = String(entry.fechaIso || comp.fechaIso || defaultTodayIso).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaIso)) {
      fechaIso = defaultTodayIso;
    }
    const cbteFch = fechaIso.replace(/-/g, "");

    const letra = String(comp.letra || (cbteTipo <= 3 ? "A" : cbteTipo >= 11 ? "C" : "B"))
      .trim()
      .toUpperCase();
    const condIvaId = arcaWsfeResolveCondIvaReceptor(
      String(comp.clienteRespIva || "CONSUMIDOR FINAL"),
      letra
    );
    const docInfo = arcaWsfeResolveDocReceptor(
      String(comp.clienteDoc || "0"),
      letra,
      condIvaId
    );
    if (!docInfo.ok) {
      return {
        ok: false,
        resultsByNro: {},
        errors: [],
        observaciones: [],
        error: `Comprobante #${cbteNro}: ${docInfo.error}`,
      };
    }

    const amts = arcaWsfeComputeAmounts(comp, cbteTipo);
    if (!amts.ok) {
      return {
        ok: false,
        resultsByNro: {},
        errors: [],
        observaciones: [],
        error: `Comprobante #${cbteNro}: ${amts.error}`,
      };
    }

    let ivaXml = "";
    if (amts.alicIva.length > 0) {
      ivaXml =
        `<ar:Iva>` +
        amts.alicIva
          .map(
            (al) =>
              `<ar:AlicIva>` +
              `<ar:Id>${al.Id}</ar:Id>` +
              `<ar:BaseImp>${al.BaseImp.toFixed(2)}</ar:BaseImp>` +
              `<ar:Importe>${al.Importe.toFixed(2)}</ar:Importe>` +
              `</ar:AlicIva>`
          )
          .join("") +
        `</ar:Iva>`;
    }

    let asocXml = "";
    if (isNcOrNd) {
      const cbteAsoc = comp.cbteAsoc || comp.comprobanteAsociado;
      if (cbteAsoc && typeof cbteAsoc === "object") {
        const aLetra = String(cbteAsoc.letra || letra).toUpperCase();
        const aTipo = Number(cbteAsoc.tipo && /^\d+$/.test(String(cbteAsoc.tipo)) ? cbteAsoc.tipo : aLetra === "A" ? 1 : aLetra === "C" ? 11 : 6);
        const aPto = Number(String(cbteAsoc.ptoVta || cbteAsoc.pv || ptoVta).replace(/\D/g, "")) || ptoVta;
        const aNro = Number(cbteAsoc.nro || 0);
        if (aNro > 0) {
          asocXml =
            `<ar:CbtesAsoc><ar:CbteAsoc>` +
            `<ar:Tipo>${aTipo}</ar:Tipo>` +
            `<ar:PtoVta>${aPto}</ar:PtoVta>` +
            `<ar:Nro>${aNro}</ar:Nro>` +
            `</ar:CbteAsoc></ar:CbtesAsoc>`;
        }
      }
      if (!asocXml) {
        asocXml =
          `<ar:PeriodoAsoc>` +
          `<ar:FchDesde>${cbteFch}</ar:FchDesde>` +
          `<ar:FchHasta>${cbteFch}</ar:FchHasta>` +
          `</ar:PeriodoAsoc>`;
      }
    }

    detXmlParts.push(
      `<ar:FECAEDetRequest>` +
        `<ar:Concepto>1</ar:Concepto>` +
        `<ar:DocTipo>${docInfo.docTipo}</ar:DocTipo>` +
        `<ar:DocNro>${escapeXml(docInfo.docNro)}</ar:DocNro>` +
        `<ar:CbteDesde>${cbteNro}</ar:CbteDesde>` +
        `<ar:CbteHasta>${cbteNro}</ar:CbteHasta>` +
        `<ar:CbteFch>${cbteFch}</ar:CbteFch>` +
        `<ar:ImpTotal>${amts.impTotal.toFixed(2)}</ar:ImpTotal>` +
        `<ar:ImpTotConc>${amts.impTotConc.toFixed(2)}</ar:ImpTotConc>` +
        `<ar:ImpNeto>${amts.impNeto.toFixed(2)}</ar:ImpNeto>` +
        `<ar:ImpOpEx>${amts.impOpEx.toFixed(2)}</ar:ImpOpEx>` +
        `<ar:ImpTrib>${amts.impTrib.toFixed(2)}</ar:ImpTrib>` +
        `<ar:ImpIVA>${amts.impIVA.toFixed(2)}</ar:ImpIVA>` +
        `<ar:MonId>PES</ar:MonId>` +
        `<ar:MonCotiz>1</ar:MonCotiz>` +
        `<ar:CondicionIVAReceptorId>${condIvaId}</ar:CondicionIVAReceptorId>` +
        asocXml +
        ivaXml +
        `</ar:FECAEDetRequest>`
    );

    preparedMeta.set(cbteNro, {
      cbteNro,
      fechaIso,
      docTipo: docInfo.docTipo,
      docNro: docInfo.docNro,
      condIvaId,
      amounts: amts,
    });
  }

  const env =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${WSFE_NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:FECAESolicitar>` +
    buildAuthXml(ta) +
    `<ar:FeCAEReq>` +
    `<ar:FeCabReq>` +
    `<ar:CantReg>${detXmlParts.length}</ar:CantReg>` +
    `<ar:PtoVta>${ptoVta}</ar:PtoVta>` +
    `<ar:CbteTipo>${cbteTipo}</ar:CbteTipo>` +
    `</ar:FeCabReq>` +
    `<ar:FeDetReq>${detXmlParts.join("")}</ar:FeDetReq>` +
    `</ar:FeCAEReq>` +
    `</ar:FECAESolicitar></soapenv:Body></soapenv:Envelope>`;

  const res = await httpPostSoap(WSFE_URL[ta.entornoMode], `${WSFE_NS}FECAESolicitar`, env, 45_000);
  if (!res.body) {
    return {
      ok: false,
      resultsByNro: {},
      errors: [],
      observaciones: [],
      error: `Error de red llamando a FECAESolicitar: ${res.error || "sin respuesta"}`,
    };
  }

  const fault = extractSoapFault(res.body);
  if (fault) {
    return {
      ok: false,
      resultsByNro: {},
      errors: [],
      observaciones: [],
      error: `SOAP Fault ARCA: ${fault}`,
    };
  }

  const topMeta = parseErrorsAndObs(res.body);
  const cabBlockMatch = res.body.match(/<(?:[a-zA-Z0-9_]+:)?FeCabResp>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?FeCabResp>/i);
  const cabResultado = cabBlockMatch ? getXmlTagText(cabBlockMatch[0], "Resultado") : "";

  const resultsByNro: Record<number, ArcaDetResult> = {};
  const detBlocks =
    res.body.match(/<(?:[a-zA-Z0-9_]+:)?FECAEDetResponse>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?FECAEDetResponse>/gi) || [];

  for (const blk of detBlocks) {
    const dNro = Number(getXmlTagText(blk, "CbteDesde") || 0);
    const dRes = getXmlTagText(blk, "Resultado") || "R";
    const dCae = getXmlTagText(blk, "CAE");
    const dVto = getXmlTagText(blk, "CAEFchVto");
    const dFch = getXmlTagText(blk, "CbteFch");
    const detMeta = parseErrorsAndObs(blk);
    const metaP = preparedMeta.get(dNro);

    const approved = dRes === "A" && /^\d{14}$/.test(dCae);
    const qr =
      approved && metaP
        ? arcaWsfeBuildQr(
            ta.cuit,
            ptoVta,
            cbteTipo,
            dNro,
            metaP.fechaIso,
            metaP.amounts.impTotal,
            metaP.docTipo,
            metaP.docNro,
            dCae
          )
        : { arcaQrUrl: "", qrImgSrc: "" };

    resultsByNro[dNro] = {
      ok: approved,
      resultado: dRes,
      cbteNro: dNro,
      codArca: String(cbteTipo).padStart(2, "0"),
      cae: approved ? dCae : "",
      caeVto: approved ? arcaWsfeFmtFchVto(dVto) : "",
      caeVtoRaw: dVto,
      cbteFch: dFch,
      fechaIso: metaP?.fechaIso || "",
      impTotal: metaP ? metaP.amounts.impTotal : 0,
      impNeto: metaP ? metaP.amounts.impNeto : 0,
      impIVA: metaP ? metaP.amounts.impIVA : 0,
      arcaQrUrl: qr.arcaQrUrl,
      qrImgSrc: qr.qrImgSrc,
      observaciones: detMeta.observaciones,
      errors: topMeta.errors,
    };
  }

  return {
    ok: (cabResultado === "A" || cabResultado === "P") && Object.keys(resultsByNro).length > 0,
    cabResultado,
    resultsByNro,
    errors: topMeta.errors,
    observaciones: topMeta.observaciones,
    ...(topMeta.errors.length > 0
      ? { error: topMeta.errors.map((e) => `[${e.code}] ${e.msg}`).join(" | ") }
      : {}),
  };
}
