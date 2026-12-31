import zlib from "node:zlib";
import { after } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

function scheduleBackgroundTask(task: () => Promise<unknown>): void {
  const safeRun = () => Promise.resolve().then(task).catch(() => {});
  try {
    after(safeRun);
  } catch {
    void safeRun();
  }
}
import {
  canSessionAccessTenantModule,
  GENERAL_ADMIN_USERNAME,
  normalizeErpRole,
  type ErpTenantRecord,
  type ErpUserRecord,
} from "./types";

const HEAVY_DOC_KEYS = new Set([
  "catalog_db",
  "clientes_db",
  "ventas_db",
  "ventas_stats_db",
  "ventas_archive_db",
  "arca_comprobantes_db",
  "crm_reportes_db",
]);
const DOC_CACHE_BUCKET = "erp-doc-cache";
const META_TRUST_MS = 15_000;
const STATUS_CACHE_MS = 10_000;
const USERS_CACHE_TTL_MS = 4_000;
const SESSION_CACHE_TTL_MS = 10_000;
const STORAGE_CIRCUIT_COOLDOWN_MS = 30_000;
const STORAGE_UPLOAD_MIN_INTERVAL_MS = 12_000;

let storageCircuitOpenUntil = 0;
const lastStorageUploadAt = new Map<string, number>();

function shouldUploadToStorageNow(cacheKey: string): boolean {
  if (isStorageCircuitOpen()) return false;
  const now = Date.now();
  const prev = lastStorageUploadAt.get(cacheKey) || 0;
  if (now - prev < STORAGE_UPLOAD_MIN_INTERVAL_MS) {
    return false;
  }
  lastStorageUploadAt.set(cacheKey, now);
  return true;
}

function isStorageCircuitOpen(): boolean {
  return Date.now() < storageCircuitOpenUntil;
}

function tripStorageCircuitIfOverloaded(err: unknown): void {
  const msg = String(
    (err as { message?: string; statusCode?: string | number; status?: number })?.message ||
      (err as { statusCode?: string | number })?.statusCode ||
      ""
  );
  const status = Number(
    (err as { status?: number; statusCode?: string | number })?.status ||
      (err as { statusCode?: string | number })?.statusCode ||
      0
  );
  if (
    status === 429 ||
    status === 544 ||
    status >= 500 ||
    /429|544|521|522|503|504|timeout|Too Many Requests/i.test(msg)
  ) {
    storageCircuitOpenUntil = Date.now() + STORAGE_CIRCUIT_COOLDOWN_MS;
  }
}

interface DocCacheEntry {
  payload?: unknown;
  gzBuf?: Buffer;
  rev: number;
  updatedAt: string;
  checkedAt: number;
}

const docMemoryCache = new Map<string, DocCacheEntry>();
const inFlightDocReads = new Map<
  string,
  Promise<{ payload?: unknown; gzBuf?: Buffer; rev: number; updatedAt: string }>
>();
const statusMemoryCache = new Map<
  string,
  { value: Record<string, any>; expiresAt: number }
>();
const inFlightStatusReads = new Map<string, Promise<Record<string, any>>>();
const usersMemoryCache = new Map<
  string,
  { value: ErpUserRecord[]; expiresAt: number }
>();
const inFlightUsersReads = new Map<string, Promise<ErpUserRecord[]>>();
const sessionMemoryCache = new Map<
  string,
  {
    value: { sessionId: string | null; loginAt: string | null; userAgent: string };
    expiresAt: number;
  }
>();
const inFlightSessionReads = new Map<
  string,
  Promise<{ sessionId: string | null; loginAt: string | null; userAgent: string }>
>();

interface CachedAuthClient {
  client: SupabaseClient;
  expiresAtMs: number;
}

let cachedPrimaryClient: CachedAuthClient | null = null;
let pendingPrimaryAuth: Promise<SupabaseClient> | null = null;
const externalClientsCache = new Map<string, SupabaseClient>();

function cleanEnvStr(val: string | undefined | null): string {
  return String(val || "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\uFEFF\r\n]/g, "")
    .trim()
    .replace(/^["']|["']$/g, "");
}

function getSupabaseEnv() {
  const url =
    cleanEnvStr(process.env.SUPABASE_URL) || "https://ghrxmirhilrlveqyyscq.supabase.co";
  const serviceRoleKey =
    cleanEnvStr(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvStr(process.env.SUPABASE_SECRET_KEY) ||
    "";
  const key =
    cleanEnvStr(process.env.SUPABASE_PUBLISHABLE_KEY) ||
    "sb_publishable_ORbjp1JRY95Up_qfZ7atjw_SmcH6SYm";
  const email =
    cleanEnvStr(process.env.ERP_SUPABASE_SERVICE_EMAIL) ||
    "erp-backend-service@minisistema.com.ar";
  const password = cleanEnvStr(process.env.ERP_SUPABASE_SERVICE_PASSWORD);
  return { url, serviceRoleKey, key, email, password };
}

export async function getPlatformSupabase(): Promise<SupabaseClient> {
  const now = Date.now();
  if (cachedPrimaryClient && cachedPrimaryClient.expiresAtMs - now > 120_000) {
    return cachedPrimaryClient.client;
  }

  const env = getSupabaseEnv();
  // Si está configurada la clave service_role/secret, evita por completo signInWithPassword (GoTrue)
  if (env.serviceRoleKey) {
    const directClient = createClient(env.url, env.serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal || AbortSignal.timeout(22_000),
          }),
      },
    });
    cachedPrimaryClient = {
      client: directClient,
      expiresAtMs: now + 24 * 60 * 60 * 1000,
    };
    return directClient;
  }

  if (pendingPrimaryAuth) {
    return pendingPrimaryAuth;
  }

  pendingPrimaryAuth = (async () => {
    const { url, key, email, password } = env;
    if (!password) {
      throw new Error(
        "Falta configurar ERP_SUPABASE_SERVICE_PASSWORD en las variables de entorno del servidor."
      );
    }

    const attemptSignIn = async (timeoutMs: number) => {
      const client = createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              signal: init?.signal || AbortSignal.timeout(timeoutMs),
            }),
        },
      });
      return client.auth.signInWithPassword({ email, password });
    };

    let result = await attemptSignIn(8_000).catch((err) => ({
      data: { session: null },
      error: { message: err instanceof Error ? err.message : "timeout" },
    }));

    if (result.error || !result.data.session) {
      result = await attemptSignIn(10_000).catch((err) => ({
        data: { session: null },
        error: { message: err instanceof Error ? err.message : "timeout" },
      }));
    }

    if (result.error || !result.data.session) {
      throw new Error(
        `No se pudo autenticar el servicio backend en Supabase: ${result.error?.message || "sin sesión"}`
      );
    }

    const session = result.data.session;
    const authedClient = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal || AbortSignal.timeout(22_000),
          }),
      },
    });

    const expiresAtMs = session.expires_at
      ? session.expires_at * 1000
      : Date.now() + 50 * 60 * 1000;

    cachedPrimaryClient = {
      client: authedClient,
      expiresAtMs,
    };

    return authedClient;
  })();

  try {
    return await pendingPrimaryAuth;
  } finally {
    pendingPrimaryAuth = null;
  }
}

export async function getTenantDataSupabase(
  tenant: Pick<ErpTenantRecord, "external_supabase_url" | "external_supabase_key">
): Promise<SupabaseClient> {
  const extUrl = cleanEnvStr(tenant.external_supabase_url);
  const extKey = cleanEnvStr(tenant.external_supabase_key);
  if (extUrl && extKey) {
    const cacheKey = `${extUrl}::${extKey.slice(0, 16)}`;
    const existing = externalClientsCache.get(cacheKey);
    if (existing) return existing;
    const ext = createClient(extUrl, extKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    externalClientsCache.set(cacheKey, ext);
    return ext;
  }
  return getPlatformSupabase();
}

export async function provisionTenantSchemaInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  seedDocs: Record<string, unknown>,
  seedUsers: Array<Record<string, unknown>>
): Promise<void> {
  const sb = await getTenantDataSupabase(tenant);
  const { error } = await sb.rpc("erp_provision_tenant_schema", {
    p_schema: tenant.db_schema,
    p_seed_docs: seedDocs,
    p_seed_users: seedUsers,
  });
  if (error) {
    throw new Error(`Error aprovisionando esquema ${tenant.db_schema}: ${error.message}`);
  }
}

export async function dropTenantSchemaInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">
): Promise<void> {
  const schema = String(tenant.db_schema || "").trim();
  if (!schema || schema === "erp_minisistema") {
    throw new Error("El esquema base de MiniSistema no puede eliminarse.");
  }
  const sb = await getTenantDataSupabase(tenant);
  const { error } = await sb.rpc("erp_drop_tenant_schema", {
    p_schema: schema,
  });
  if (error) {
    throw new Error(`Error eliminando esquema ${schema}: ${error.message}`);
  }
  const prefix = `${schema}::`;
  for (const k of Array.from(docMemoryCache.keys())) {
    if (k.startsWith(prefix)) docMemoryCache.delete(k);
  }
  statusMemoryCache.delete(schema);
  usersMemoryCache.delete(schema);
  for (const k of Array.from(sessionMemoryCache.keys())) {
    if (k.startsWith(prefix)) sessionMemoryCache.delete(k);
  }
}

function isUsingPlatformStorage(
  tenant: Pick<ErpTenantRecord, "external_supabase_url" | "external_supabase_key">
): boolean {
  return !(tenant.external_supabase_url && tenant.external_supabase_key);
}

function storageDocPath(schema: string, docKey: string, rev: number): string {
  return `${schema}/${docKey}_r${rev}.json.gz`;
}

export async function getTenantDocMeta(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string
): Promise<{ rev: number; updatedAt: string; sizeBytes: number } | null> {
  const sb = await getTenantDataSupabase(tenant);
  const res = await fetchDocMetaFromDb(sb, tenant.db_schema, docKey);
  if (res.ok) return res.meta;
  return null;
}

async function fetchDocMetaFromDb(
  sb: SupabaseClient,
  schema: string,
  docKey: string
): Promise<
  | { ok: true; meta: { rev: number; updatedAt: string; sizeBytes: number } | null }
  | { ok: false; errorMessage: string }
> {
  const timeoutsMs = [9_000, 12_000];
  let lastErrorMessage = "Timeout en erp_get_doc_meta";

  for (let attempt = 0; attempt < timeoutsMs.length; attempt++) {
    try {
      const { data, error } = await sb
        .rpc("erp_get_doc_meta", {
          p_schema: schema,
          p_doc_key: docKey,
        })
        .abortSignal(AbortSignal.timeout(timeoutsMs[attempt]));
      if (error) {
        if (
          error.code === "PGRST202" ||
          (error.message && error.message.includes("erp_get_doc_meta"))
        ) {
          return { ok: true, meta: null };
        }
        lastErrorMessage = error.message || "Error en erp_get_doc_meta";
        const isTransient =
          /timeout|aborted|fetch failed|network|502|503|504|connection/i.test(
            lastErrorMessage
          );
        if (isTransient && attempt < timeoutsMs.length - 1) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return { ok: false, errorMessage: lastErrorMessage };
      }
      if (!data || typeof data !== "object" || !("rev" in data)) {
        return { ok: true, meta: null };
      }
      const row = data as { rev?: number; updated_at?: string; size_bytes?: number };
      return {
        ok: true,
        meta: {
          rev: Number(row.rev || 1),
          updatedAt: String(row.updated_at || new Date().toISOString()),
          sizeBytes: Number(row.size_bytes || 0),
        },
      };
    } catch (err) {
      lastErrorMessage =
        err instanceof Error ? err.message : "Timeout en erp_get_doc_meta";
      if (attempt < timeoutsMs.length - 1) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
    }
  }

  return {
    ok: false,
    errorMessage: lastErrorMessage,
  };
}

async function downloadStoragePathBuffer(
  sb: SupabaseClient,
  path: string
): Promise<Buffer | null> {
  if (isStorageCircuitOpen()) return null;
  try {
    const { data, error } = await sb.storage.from(DOC_CACHE_BUCKET).download(path);
    if (error || !data) {
      if (error) tripStorageCircuitIfOverloaded(error);
      return null;
    }
    const ab = await data.arrayBuffer();
    if (!ab || ab.byteLength < 20) return null;
    return Buffer.from(ab);
  } catch (err) {
    tripStorageCircuitIfOverloaded(err);
    return null;
  }
}

async function downloadGzipFromStorage(
  sb: SupabaseClient,
  schema: string,
  docKey: string,
  rev: number
): Promise<Buffer | null> {
  return downloadStoragePathBuffer(sb, storageDocPath(schema, docKey, rev));
}

async function uploadGzipToStorage(
  sb: SupabaseClient,
  schema: string,
  docKey: string,
  rev: number,
  gzBuf: Buffer
): Promise<void> {
  if (isStorageCircuitOpen()) return;
  try {
    const { error } = await sb.storage
      .from(DOC_CACHE_BUCKET)
      .upload(storageDocPath(schema, docKey, rev), gzBuf, {
        contentType: "application/gzip",
        upsert: true,
      });
    if (error) {
      tripStorageCircuitIfOverloaded(error);
      return;
    }
    // Limpiar revisiones viejas por lotes cada 5 revisiones para reducir IOPS sobre storage.objects
    if (rev >= 6 && rev % 5 === 0) {
      const stalePaths = [
        storageDocPath(schema, docKey, rev - 5),
        storageDocPath(schema, docKey, rev - 4),
        storageDocPath(schema, docKey, rev - 3),
        storageDocPath(schema, docKey, rev - 2),
      ];
      sb.storage
        .from(DOC_CACHE_BUCKET)
        .remove(stalePaths)
        .catch(() => {});
    }
  } catch (err) {
    tripStorageCircuitIfOverloaded(err);
  }
}

async function fetchDocRowFastFromDb<T>(
  sb: SupabaseClient,
  schema: string,
  docKey: string
): Promise<{ payload: T; rev: number; updatedAt: string } | null> {
  let { data, error } = await sb.rpc("erp_get_doc_fast", {
    p_schema: schema,
    p_doc_key: docKey,
  });

  if (error && error.message && error.message.includes("erp_get_doc_fast")) {
    const fallbackRpc = await sb.rpc("erp_get_doc", {
      p_schema: schema,
      p_doc_key: docKey,
    });
    data = fallbackRpc.data;
    error = fallbackRpc.error;
  }

  if (error) {
    throw new Error(`Error leyendo ${docKey} (${schema}): ${error.message}`);
  }

  if (!data || typeof data !== "object" || !("payload" in data)) {
    return null;
  }

  const row = data as { payload: T; rev?: number; updated_at?: string };
  return {
    payload: row.payload as T,
    rev: Number(row.rev || 1),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

/**
 * Obtiene directamente el Buffer gzip de un documento pesado (ej. catalog_db de 8 MB)
 * usando L1 RAM -> L2 Supabase Storage CDN -> L3 Postgres erp_get_doc_fast,
 * evitando descomprimir/parsear/re-serializar JSON en lecturas puras.
 */
export async function getTenantDocGzippedSnapshot(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  fallback: unknown
): Promise<{ gzBuf: Buffer; rev: number; updatedAt: string }> {
  const cacheKey = `${tenant.db_schema}:${docKey}`;
  const now = Date.now();
  const cached = docMemoryCache.get(cacheKey);
  if (cached && now - cached.checkedAt < META_TRUST_MS) {
    if (!cached.gzBuf && cached.payload !== undefined) {
      cached.gzBuf = zlib.gzipSync(
        Buffer.from(JSON.stringify(cached.payload), "utf8"),
        { level: 1 }
      );
    }
    if (cached.gzBuf) {
      return { gzBuf: cached.gzBuf, rev: cached.rev, updatedAt: cached.updatedAt };
    }
  }

  const inFlightKey = `gz:${cacheKey}`;
  const existingPromise = inFlightDocReads.get(inFlightKey);
  if (existingPromise) {
    const res = await existingPromise;
    if (res.gzBuf) {
      return { gzBuf: res.gzBuf, rev: res.rev, updatedAt: res.updatedAt };
    }
  }

  const work = (async () => {
    const sb = await getTenantDataSupabase(tenant);
    const useL2 = HEAVY_DOC_KEYS.has(docKey) && isUsingPlatformStorage(tenant);

    if (useL2) {
      const metaRes = await fetchDocMetaFromDb(sb, tenant.db_schema, docKey);
      if (metaRes.ok && metaRes.meta) {
        const meta = metaRes.meta;
        if (cached && cached.rev === meta.rev) {
          if (!cached.gzBuf && cached.payload !== undefined) {
            cached.gzBuf = zlib.gzipSync(
              Buffer.from(JSON.stringify(cached.payload), "utf8"),
              { level: 1 }
            );
          }
          if (cached.gzBuf) {
            cached.checkedAt = Date.now();
            return { gzBuf: cached.gzBuf, rev: cached.rev, updatedAt: cached.updatedAt };
          }
        }
        const l2Buf = await downloadGzipFromStorage(sb, tenant.db_schema, docKey, meta.rev);
        if (l2Buf) {
          docMemoryCache.set(cacheKey, {
            gzBuf: l2Buf,
            rev: meta.rev,
            updatedAt: meta.updatedAt,
            checkedAt: Date.now(),
          });
          return { gzBuf: l2Buf, rev: meta.rev, updatedAt: meta.updatedAt };
        }
      } else if (!metaRes.ok) {
        // Sin fallbacks silenciosos con datos viejos ni cascada de 10 MB sobre Postgres/Storage saturados
        throw new Error(
          `Error consultando revisión de ${docKey} (${tenant.db_schema}): ${metaRes.errorMessage}`
        );
      }
    }

    const row = await fetchDocRowFastFromDb(sb, tenant.db_schema, docKey);
    const finalPayload = row ? (row.payload ?? fallback) : fallback;
    const rev = row ? row.rev : 1;
    const updatedAt = row ? row.updatedAt : new Date().toISOString();
    const rawBuf = Buffer.from(JSON.stringify(finalPayload), "utf8");
    const gzBuf = zlib.gzipSync(rawBuf, { level: 1 });

    docMemoryCache.set(cacheKey, {
      payload: finalPayload,
      gzBuf,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });

    if (useL2 && row) {
      scheduleBackgroundTask(() =>
        uploadGzipToStorageBounded(sb, tenant.db_schema, docKey, rev, gzBuf, 4_000)
      );
    }

    return { payload: finalPayload, gzBuf, rev, updatedAt };
  })();

  inFlightDocReads.set(inFlightKey, work);
  try {
    const res = await work;
    return { gzBuf: res.gzBuf!, rev: res.rev, updatedAt: res.updatedAt };
  } finally {
    inFlightDocReads.delete(inFlightKey);
  }
}

export async function getTenantDoc<T = Record<string, unknown>>(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  fallback: T,
  options?: { bypassTrustWindow?: boolean }
): Promise<{ payload: T; rev: number; updatedAt: string }> {
  const isHeavy = HEAVY_DOC_KEYS.has(docKey);
  const cacheKey = `${tenant.db_schema}:${docKey}`;
  const bypassTrust = Boolean(options?.bypassTrustWindow);

  if (isHeavy) {
    const cached = docMemoryCache.get(cacheKey);
    if (!bypassTrust && cached && cached.payload !== undefined && Date.now() - cached.checkedAt < META_TRUST_MS) {
      return {
        payload: cached.payload as T,
        rev: cached.rev,
        updatedAt: cached.updatedAt,
      };
    }

    const existingPromise = !bypassTrust ? inFlightDocReads.get(cacheKey) : undefined;
    if (existingPromise) {
      const res = await existingPromise;
      if (res.payload !== undefined) {
        return { payload: res.payload as T, rev: res.rev, updatedAt: res.updatedAt };
      }
    }

    const work = (async () => {
      const sb = await getTenantDataSupabase(tenant);
      const useL2 = isUsingPlatformStorage(tenant);

      if (useL2) {
        const metaRes = await fetchDocMetaFromDb(sb, tenant.db_schema, docKey);
        if (metaRes.ok && metaRes.meta) {
          const meta = metaRes.meta;
          if (cached && cached.rev === meta.rev && cached.payload !== undefined) {
            cached.checkedAt = Date.now();
            return { payload: cached.payload, rev: cached.rev, updatedAt: cached.updatedAt };
          }
          const l2Buf = await downloadGzipFromStorage(sb, tenant.db_schema, docKey, meta.rev);
          if (l2Buf) {
            try {
              const parsed = JSON.parse(zlib.gunzipSync(l2Buf).toString("utf8")) as T;
              docMemoryCache.set(cacheKey, {
                payload: parsed,
                gzBuf: l2Buf,
                rev: meta.rev,
                updatedAt: meta.updatedAt,
                checkedAt: Date.now(),
              });
              return { payload: parsed, gzBuf: l2Buf, rev: meta.rev, updatedAt: meta.updatedAt };
            } catch {
              // Fall through to DB if corrupt snapshot
            }
          }
        } else if (!metaRes.ok) {
          throw new Error(
            `Error consultando revisión de ${docKey} (${tenant.db_schema}): ${metaRes.errorMessage}`
          );
        }
      }

      const row = await fetchDocRowFastFromDb<T>(sb, tenant.db_schema, docKey);
      if (!row) {
        return {
          payload: fallback,
          rev: 1,
          updatedAt: new Date().toISOString(),
        };
      }
      const payload = (row.payload ?? fallback) as T;
      docMemoryCache.set(cacheKey, {
        payload,
        rev: row.rev,
        updatedAt: row.updatedAt,
        checkedAt: Date.now(),
      });

      if (useL2) {
        scheduleBackgroundTask(async () => {
          const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 6 });
          const curEntry = docMemoryCache.get(cacheKey);
          if (curEntry && curEntry.rev === row.rev) {
            curEntry.gzBuf = gzBuf;
          }
          await uploadGzipToStorageBounded(sb, tenant.db_schema, docKey, row.rev, gzBuf, 4_000);
        });
      }

      return { payload, rev: row.rev, updatedAt: row.updatedAt };
    })();

    inFlightDocReads.set(cacheKey, work);
    try {
      const res = await work;
      return {
        payload: (res.payload ?? fallback) as T,
        rev: res.rev,
        updatedAt: res.updatedAt,
      };
    } finally {
      inFlightDocReads.delete(cacheKey);
    }
  }

  const sb = await getTenantDataSupabase(tenant);
  const row = await fetchDocRowFastFromDb<T>(sb, tenant.db_schema, docKey);
  if (!row) {
    return {
      payload: fallback,
      rev: 1,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    payload: (row.payload ?? fallback) as T,
    rev: row.rev,
    updatedAt: row.updatedAt,
  };
}

export async function getTenantDocSubkey<T = unknown>(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  subkey: string,
  fallbackValue: T
): Promise<{ value: T; rev: number; updatedAt: string }> {
  const cacheKey = `${tenant.db_schema}:${docKey}`;
  const cached = docMemoryCache.get(cacheKey);
  if (
    cached &&
    cached.payload &&
    typeof cached.payload === "object" &&
    Date.now() - cached.checkedAt < META_TRUST_MS
  ) {
    const val = (cached.payload as Record<string, unknown>)[subkey];
    return {
      value: (val !== undefined ? val : fallbackValue) as T,
      rev: cached.rev,
      updatedAt: cached.updatedAt,
    };
  }

  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_get_doc_subkey", {
    p_schema: tenant.db_schema,
    p_doc_key: docKey,
    p_subkey: subkey,
  });

  if (!error && data && typeof data === "object" && "rev" in data) {
    const row = data as { sub_payload?: T; rev?: number; updated_at?: string };
    return {
      value: (row.sub_payload !== undefined ? row.sub_payload : fallbackValue) as T,
      rev: Number(row.rev || 1),
      updatedAt: String(row.updated_at || new Date().toISOString()),
    };
  }

  const full = await getTenantDoc<Record<string, unknown>>(tenant, docKey, {});
  const val = full.payload?.[subkey];
  return {
    value: (val !== undefined ? val : fallbackValue) as T,
    rev: full.rev,
    updatedAt: full.updatedAt,
  };
}

async function uploadGzipToStorageBounded(
  sb: SupabaseClient,
  schema: string,
  docKey: string,
  rev: number,
  gzBuf: Buffer,
  maxWaitMs = 4_000
): Promise<void> {
  await Promise.race([
    uploadGzipToStorage(sb, schema, docKey, rev, gzBuf),
    new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
  ]).catch(() => {});
}

export async function putTenantDoc(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  payload: unknown,
  actor = "system",
  action = "update"
): Promise<{ rev: number; updatedAt: string }> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_put_doc", {
    p_schema: tenant.db_schema,
    p_doc_key: docKey,
    p_payload: payload,
    p_actor: actor,
    p_action: action,
  });

  if (error) {
    throw new Error(`Error guardando ${docKey} (${tenant.db_schema}): ${error.message}`);
  }

  const res = (data || {}) as { rev?: number; updated_at?: string };
  const rev = Number(res.rev || 1);
  const updatedAt = String(res.updated_at || new Date().toISOString());

  statusMemoryCache.delete(tenant.db_schema);

  if (HEAVY_DOC_KEYS.has(docKey)) {
    const cacheKey = `${tenant.db_schema}:${docKey}`;
    const useL2 = isUsingPlatformStorage(tenant) && shouldUploadToStorageNow(cacheKey);
    docMemoryCache.set(cacheKey, {
      payload,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });
    if (useL2) {
      scheduleBackgroundTask(async () => {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 6 });
        const curEntry = docMemoryCache.get(cacheKey);
        if (curEntry && curEntry.rev === rev) {
          curEntry.gzBuf = gzBuf;
        }
        await uploadGzipToStorageBounded(sb, tenant.db_schema, docKey, rev, gzBuf);
      });
    }
  }

  return { rev, updatedAt };
}

/**
 * Actualiza quirúrgicamente uno o varios artículos dentro de catalog_db directamente en Postgres
 * (envía ~1 KB en lugar de los ~8-11 MB completos del catálogo), evitando timeouts en escrituras.
 * Soporta fullMergedPayload opcional (modo ultra-rápido sin leer los 11 MB de catalog_db antes).
 */
export async function patchCatalogArticles(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  params: {
    upserts?: Array<Record<string, unknown>>;
    deleteIds?: Array<number | string>;
    metaPatch?: Record<string, unknown>;
    fullMergedPayload?: unknown;
    actor?: string;
    action?: string;
  }
): Promise<{ rev: number; updatedAt: string }> {
  const actor = params.actor || "system";
  const action = params.action || "save_article";
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_catalog_patch_articles", {
    p_schema: tenant.db_schema,
    p_upserts: params.upserts ?? [],
    p_delete_ids: params.deleteIds ?? [],
    p_meta_patch: params.metaPatch ?? {},
    p_actor: actor,
    p_action: action,
  });

  if (error) {
    throw new Error(`Error guardando catalog_db (${tenant.db_schema}): ${error.message}`);
  }

  if (
    !data ||
    typeof data !== "object" ||
    (data as { not_found?: boolean }).not_found
  ) {
    if (params.fullMergedPayload !== undefined) {
      return putTenantDoc(tenant, "catalog_db", params.fullMergedPayload, actor, action);
    }
    throw new Error(`No existe catalog_db inicializado en ${tenant.db_schema}`);
  }

  const res = data as { rev?: number; updated_at?: string };
  const rev = Number(res.rev || 1);
  const updatedAt = String(res.updated_at || new Date().toISOString());

  statusMemoryCache.delete(tenant.db_schema);

  const cacheKey = `${tenant.db_schema}:catalog_db`;
  const useL2 = isUsingPlatformStorage(tenant);

  if (params.fullMergedPayload !== undefined) {
    const fullPayload = params.fullMergedPayload;
    docMemoryCache.set(cacheKey, {
      payload: fullPayload,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });
    if (useL2) {
      scheduleBackgroundTask(async () => {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(fullPayload), "utf8"), { level: 6 });
        const curEntry = docMemoryCache.get(cacheKey);
        if (curEntry && curEntry.rev === rev) {
          curEntry.gzBuf = gzBuf;
        }
        await uploadGzipToStorageBounded(sb, tenant.db_schema, "catalog_db", rev, gzBuf, 3_500);
      });
    }
  } else {
    // Modo ultra-rápido (sin descarga previa de 11 MB): parchear caché RAM si está caliente, o invalidar
    const existing = docMemoryCache.get(cacheKey);
    if (
      existing &&
      existing.payload &&
      typeof existing.payload === "object" &&
      Array.isArray((existing.payload as Record<string, unknown>).articulos)
    ) {
      const cat = existing.payload as Record<string, unknown>;
      const arts = [...(cat.articulos as Array<Record<string, unknown>>)];
      const delSet = new Set((params.deleteIds || []).map((x) => String(x)));
      const upMap = new Map<string, Record<string, unknown>>();
      for (const u of params.upserts || []) {
        if (u && u.id !== undefined) upMap.set(String(u.id), u);
      }
      const nextArts: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      for (const a of arts) {
        const k = String(a?.id ?? "");
        if (delSet.has(k)) continue;
        seen.add(k);
        const up = upMap.get(k);
        nextArts.push(up ? { ...a, ...up } : a);
      }
      for (const [k, u] of upMap.entries()) {
        if (!seen.has(k) && !delSet.has(k)) nextArts.push(u);
      }
      const mergedDoc = {
        ...cat,
        ...(params.metaPatch || {}),
        articulos: nextArts,
        updatedAt,
        lastModifiedBy: actor,
        lastAction: action,
      };
      docMemoryCache.set(cacheKey, {
        payload: mergedDoc,
        rev,
        updatedAt,
        checkedAt: Date.now(),
      });
      if (useL2 && shouldUploadToStorageNow(cacheKey)) {
        scheduleBackgroundTask(async () => {
          const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(mergedDoc), "utf8"), { level: 6 });
          const curEntry = docMemoryCache.get(cacheKey);
          if (curEntry && curEntry.rev === rev) {
            curEntry.gzBuf = gzBuf;
          }
          await uploadGzipToStorageBounded(sb, tenant.db_schema, "catalog_db", rev, gzBuf, 3_500);
        });
      }
    } else {
      docMemoryCache.delete(cacheKey);
    }
  }

  return { rev, updatedAt };
}

/**
 * Actualiza solo las claves modificadas de un documento JSONB pesado (ej. aperturasCajaCentral,
 * cierresCajaCentral o fondosDb dentro de ventas_db de 10 MB) sin reenviar 8 MB de estadísticas históricas.
 */
export async function patchTenantDocKeys(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  patchObj: Record<string, unknown>,
  fullMergedPayload: unknown,
  actor = "system",
  action = "patch"
): Promise<{ rev: number; updatedAt: string }> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_merge_doc_keys", {
    p_schema: tenant.db_schema,
    p_doc_key: docKey,
    p_patch: patchObj,
    p_actor: actor,
    p_action: action,
  });

  if (
    error ||
    !data ||
    typeof data !== "object" ||
    (data as { not_found?: boolean }).not_found
  ) {
    return putTenantDoc(tenant, docKey, fullMergedPayload, actor, action);
  }

  const res = data as { rev?: number; updated_at?: string };
  const rev = Number(res.rev || 1);
  const updatedAt = String(res.updated_at || new Date().toISOString());

  statusMemoryCache.delete(tenant.db_schema);

  if (HEAVY_DOC_KEYS.has(docKey)) {
    const cacheKey = `${tenant.db_schema}:${docKey}`;
    const useL2 = isUsingPlatformStorage(tenant) && shouldUploadToStorageNow(cacheKey);
    docMemoryCache.set(cacheKey, {
      payload: fullMergedPayload,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });
    if (useL2) {
      scheduleBackgroundTask(async () => {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(fullMergedPayload), "utf8"), { level: 6 });
        const curEntry = docMemoryCache.get(cacheKey);
        if (curEntry && curEntry.rev === rev) {
          curEntry.gzBuf = gzBuf;
        }
        await uploadGzipToStorageBounded(sb, tenant.db_schema, docKey, rev, gzBuf);
      });
    }
  }

  return { rev, updatedAt };
}

/**
 * Registra o actualiza un comprobante ARCA directamente en PostgreSQL (~1 KB por red en lugar de 8,8 MB).
 */
export async function upsertArcaComprobanteInDb(
  tenant: Pick<
    ErpTenantRecord,
    "db_schema" | "external_supabase_url" | "external_supabase_key" | "business_name"
  >,
  comprobante: Record<string, unknown>,
  auditEntry: Record<string, unknown>,
  actor = "sistema",
  action = "register_comprobante",
  fallbackSeedDoc?: Record<string, unknown>
): Promise<{ rev: number; updatedAt: string }> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_arca_upsert_comprobante", {
    p_schema: tenant.db_schema,
    p_comprobante: comprobante,
    p_audit_entry: auditEntry,
    p_actor: actor,
    p_action: action,
  });

  if (error) {
    if (
      error.code === "PGRST202" ||
      (error.message && error.message.includes("erp_arca_upsert_comprobante"))
    ) {
      const { payload: cur } = await getTenantDoc<Record<string, unknown>>(
        tenant,
        "arca_comprobantes_db",
        fallbackSeedDoc || { servicioArcaEstado: "online", comprobantes: [], auditoria: [] },
        { bypassTrustWindow: true }
      );
      const comps = Array.isArray(cur.comprobantes)
        ? [...(cur.comprobantes as Array<Record<string, unknown>>)]
        : [];
      const aud = Array.isArray(cur.auditoria)
        ? [...(cur.auditoria as Array<Record<string, unknown>>)]
        : [];
      comps.unshift(comprobante);
      aud.unshift(auditEntry);
      return putTenantDoc(
        tenant,
        "arca_comprobantes_db",
        { ...cur, comprobantes: comps, auditoria: aud.slice(0, 500) },
        actor,
        action
      );
    }
    throw new Error(`Error registrando comprobante ARCA (${tenant.db_schema}): ${error.message}`);
  }

  if (!data || typeof data !== "object" || (data as { not_found?: boolean }).not_found) {
    const baseDoc = fallbackSeedDoc || {
      servicioArcaEstado: "online",
      comprobantes: [],
      auditoria: [],
    };
    return putTenantDoc(
      tenant,
      "arca_comprobantes_db",
      {
        ...baseDoc,
        comprobantes: [comprobante],
        auditoria: [auditEntry],
      },
      actor,
      action
    );
  }

  const res = data as { rev?: number; updated_at?: string; ignored?: boolean; discarded?: boolean };
  const rev = Number(res.rev || 1);
  const updatedAt = String(res.updated_at || new Date().toISOString());

  if (res.ignored || res.discarded) {
    return { rev, updatedAt };
  }

  statusMemoryCache.delete(tenant.db_schema);

  const cacheKey = `${tenant.db_schema}:arca_comprobantes_db`;
  const existing = docMemoryCache.get(cacheKey);
  if (
    existing &&
    existing.payload &&
    typeof existing.payload === "object" &&
    Array.isArray((existing.payload as Record<string, unknown>).comprobantes)
  ) {
    const cur = existing.payload as Record<string, unknown>;
    const prevComps = [...(cur.comprobantes as Array<Record<string, unknown>>)];
    const prevAudit = Array.isArray(cur.auditoria)
      ? [...(cur.auditoria as Array<Record<string, unknown>>)]
      : [];
    const uid = String(comprobante.uid || "");
    const numeroCompleto = String(comprobante.numeroCompleto || "");
    const letra = String(comprobante.letra || "B").trim().toUpperCase();
    const tipoBase = String(comprobante.tipoBase || "Factura").trim() || "Factura";
    const foundIdx = prevComps.findIndex((ex) => {
      const exTipoBase = String(ex?.tipoBase || "Factura").trim() || "Factura";
      return (
        (uid !== "" && String(ex?.uid || "") === uid) ||
        (numeroCompleto !== "" &&
          String(ex?.numeroCompleto || "") === numeroCompleto &&
          String(ex?.letra || "").trim().toUpperCase() === letra &&
          exTipoBase === tipoBase)
      );
    });
    if (foundIdx >= 0) {
      prevComps[foundIdx] = { ...prevComps[foundIdx], ...comprobante };
    } else {
      prevComps.unshift(comprobante);
    }
    const nextAudit = [auditEntry, ...prevAudit].slice(0, 500);
    const mergedDoc = {
      ...cur,
      comprobantes: prevComps,
      auditoria: nextAudit,
      updatedAt,
    };
    const useL2 = isUsingPlatformStorage(tenant) && shouldUploadToStorageNow(cacheKey);
    docMemoryCache.set(cacheKey, {
      payload: mergedDoc,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });
    if (useL2) {
      scheduleBackgroundTask(async () => {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(mergedDoc), "utf8"), { level: 6 });
        const curEntry = docMemoryCache.get(cacheKey);
        if (curEntry && curEntry.rev === rev) {
          curEntry.gzBuf = gzBuf;
        }
        await uploadGzipToStorageBounded(sb, tenant.db_schema, "arca_comprobantes_db", rev, gzBuf);
      });
    }
  } else {
    docMemoryCache.delete(cacheKey);
  }

  return { rev, updatedAt };
}

export async function getTenantDbStatusMap(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">
): Promise<
  Record<
    string,
    {
      rev: number;
      mtime: number;
      size: number;
      updatedAt: string;
      actor: string;
      action: string;
    }
  >
> {
  const cached = statusMemoryCache.get(tenant.db_schema);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = inFlightStatusReads.get(tenant.db_schema);
  if (pending) {
    return pending;
  }

  const work = (async () => {
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb
      .rpc("erp_get_status", {
        p_schema: tenant.db_schema,
      })
      .abortSignal(AbortSignal.timeout(5_000));
    if (error || !data || typeof data !== "object") {
      return {};
    }
    const result = data as Record<
      string,
      {
        rev: number;
        mtime: number;
        size: number;
        updatedAt: string;
        actor: string;
        action: string;
      }
    >;
    statusMemoryCache.set(tenant.db_schema, {
      value: result,
      expiresAt: Date.now() + STATUS_CACHE_MS,
    });
    return result;
  })();

  inFlightStatusReads.set(tenant.db_schema, work);
  try {
    return await work;
  } finally {
    inFlightStatusReads.delete(tenant.db_schema);
  }
}

export async function listTenantUsersFromDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  options?: { bypassCache?: boolean }
): Promise<ErpUserRecord[]> {
  const schema = tenant.db_schema;
  const bypass = Boolean(options?.bypassCache);
  if (!bypass) {
    const cached = usersMemoryCache.get(schema);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const pending = inFlightUsersReads.get(schema);
    if (pending) {
      return pending;
    }
  }

  const work = (async () => {
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb
      .rpc("erp_users_op", {
        p_schema: schema,
        p_op: "list",
        p_payload: {},
      })
      .abortSignal(AbortSignal.timeout(6_000));
    if (error) {
      throw new Error(`Error listando usuarios (${schema}): ${error.message}`);
    }
    const list = Array.isArray(data) ? (data as ErpUserRecord[]) : [];
    usersMemoryCache.set(schema, {
      value: list,
      expiresAt: Date.now() + USERS_CACHE_TTL_MS,
    });
    return list;
  })();

  if (!bypass) {
    inFlightUsersReads.set(schema, work);
  }
  try {
    return await work;
  } finally {
    if (!bypass) {
      inFlightUsersReads.delete(schema);
    }
  }
}

export async function upsertTenantUserInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  payload: Record<string, unknown>
): Promise<ErpUserRecord> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_users_op", {
    p_schema: tenant.db_schema,
    p_op: "upsert",
    p_payload: payload,
  });
  if (error) {
    throw new Error(`Error guardando usuario (${tenant.db_schema}): ${error.message}`);
  }
  usersMemoryCache.delete(tenant.db_schema);
  return data as ErpUserRecord;
}

export async function softDeleteTenantUserInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  username: string
): Promise<void> {
  const sb = await getTenantDataSupabase(tenant);
  const { error } = await sb.rpc("erp_users_op", {
    p_schema: tenant.db_schema,
    p_op: "soft_delete",
    p_payload: { username },
  });
  if (error) {
    throw new Error(`Error dando de baja usuario (${tenant.db_schema}): ${error.message}`);
  }
  usersMemoryCache.delete(tenant.db_schema);
}

function buildActiveSessionSlotKey(
  username: string,
  deviceChannel: "desktop" | "mobile" = "desktop"
): string {
  const cleanUser = username.trim().toLowerCase();
  return deviceChannel === "mobile" ? `${cleanUser}::mobile` : cleanUser;
}

export async function setActiveUserSession(
  tenant: Pick<ErpTenantRecord, "db_schema">,
  username: string,
  sessionId: string,
  userAgent = "",
  deviceChannel: "desktop" | "mobile" = "desktop"
): Promise<void> {
  const slotUser = buildActiveSessionSlotKey(username, deviceChannel);
  const cacheKey = `${tenant.db_schema}:${slotUser}`;
  const sb = await getPlatformSupabase();
  const { error } = await sb
    .rpc("erp_session_set", {
      p_schema: tenant.db_schema,
      p_username: slotUser,
      p_session_id: sessionId,
      p_user_agent: userAgent.slice(0, 240),
    })
    .abortSignal(AbortSignal.timeout(6_000));
  if (error) {
    throw new Error(`Error registrando sesión activa (${tenant.db_schema}): ${error.message}`);
  }
  sessionMemoryCache.set(cacheKey, {
    value: {
      sessionId,
      loginAt: new Date().toISOString(),
      userAgent: userAgent.slice(0, 240),
    },
    expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
  });
}

export async function getActiveUserSession(
  tenant: Pick<ErpTenantRecord, "db_schema">,
  username: string,
  deviceChannel: "desktop" | "mobile" = "desktop"
): Promise<{ sessionId: string | null; loginAt: string | null; userAgent: string }> {
  const slotUser = buildActiveSessionSlotKey(username, deviceChannel);
  const cacheKey = `${tenant.db_schema}:${slotUser}`;
  const cached = sessionMemoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = inFlightSessionReads.get(cacheKey);
  if (pending) {
    return pending;
  }

  const work = (async () => {
    try {
      const sb = await getPlatformSupabase();
      const { data, error } = await sb
        .rpc("erp_session_get", {
          p_schema: tenant.db_schema,
          p_username: slotUser,
        })
        .abortSignal(AbortSignal.timeout(4_500));
      if (error || !data || typeof data !== "object") {
        return { sessionId: null, loginAt: null, userAgent: "" };
      }
      const row = data as Record<string, unknown>;
      const sid =
        typeof row.session_id === "string" && row.session_id.trim() !== ""
          ? row.session_id.trim()
          : null;
      const result = {
        sessionId: sid,
        loginAt: typeof row.login_at === "string" ? row.login_at : null,
        userAgent: typeof row.user_agent === "string" ? row.user_agent : "",
      };
      sessionMemoryCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
      });
      return result;
    } catch {
      return { sessionId: null, loginAt: null, userAgent: "" };
    }
  })();

  inFlightSessionReads.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightSessionReads.delete(cacheKey);
  }
}

export async function clearActiveUserSession(
  tenant: Pick<ErpTenantRecord, "db_schema">,
  username: string,
  expectedSessionId?: string | null,
  deviceChannel: "desktop" | "mobile" | "all" = "all"
): Promise<void> {
  const channels: Array<"desktop" | "mobile"> =
    deviceChannel === "all" ? ["desktop", "mobile"] : [deviceChannel];
  try {
    const sb = await getPlatformSupabase();
    await Promise.all(
      channels.map((ch) => {
        const slotUser = buildActiveSessionSlotKey(username, ch);
        sessionMemoryCache.delete(`${tenant.db_schema}:${slotUser}`);
        return sb
          .rpc("erp_session_clear", {
            p_schema: tenant.db_schema,
            p_username: slotUser,
            p_expected_session_id: expectedSessionId || null,
          })
          .abortSignal(AbortSignal.timeout(5_000));
      })
    );
  } catch {
    // Non-blocking
  }
}

export async function putTenantMediaInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  media: {
    media_key: string;
    category: "products" | "banners" | "brand";
    mime_type: string;
    data_b64: string;
    width?: number;
    height?: number;
  }
): Promise<void> {
  const sb = await getTenantDataSupabase(tenant);
  const { error } = await sb.rpc("erp_media_op", {
    p_schema: tenant.db_schema,
    p_op: "put",
    p_payload: media,
  });
  if (error) {
    throw new Error(`Error guardando imagen (${tenant.db_schema}): ${error.message}`);
  }
}

export async function getTenantMediaFromDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  mediaKey: string
): Promise<{
  media_key: string;
  category: string;
  mime_type: string;
  data_b64: string;
  width: number;
  height: number;
} | null> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_media_op", {
    p_schema: tenant.db_schema,
    p_op: "get",
    p_payload: { media_key: mediaKey },
  });
  if (error || !data) return null;
  return data as {
    media_key: string;
    category: string;
    mime_type: string;
    data_b64: string;
    width: number;
    height: number;
  };
}

export interface ErpPosEventRecord {
  id: number;
  event_type: string;
  dedupe_key: string;
  payload?: Record<string, any>;
  stock_deltas?: Array<{ artId: number; delta: number }>;
  actor?: string;
  created_at?: string;
}

export async function appendPosEvent(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  eventType: string,
  dedupeKey: string,
  payload: Record<string, unknown>,
  actor: string,
  needsCatalog = false
): Promise<{ inserted: boolean; id: number; payload?: Record<string, any> }> {
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_append_pos_event", {
    p_schema: tenant.db_schema,
    p_event_type: eventType,
    p_dedupe_key: dedupeKey,
    p_payload: payload,
    p_actor: actor,
    p_needs_catalog: needsCatalog,
  });
  if (error) {
    throw new Error(
      `Error registrando evento POS (${tenant.db_schema}/${eventType}): ${error.message}`
    );
  }
  const row = (data || {}) as {
    inserted?: boolean;
    id?: number;
    payload?: Record<string, any>;
  };
  return {
    inserted: Boolean(row.inserted),
    id: Number(row.id || 0),
    payload: row.payload,
  };
}

export async function listPendingPosEvents(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  scope: "ventas" | "catalog" = "ventas"
): Promise<ErpPosEventRecord[]> {
  let lastErrMsg = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb.rpc("erp_list_pos_events", {
      p_schema: tenant.db_schema,
      p_scope: scope,
    });
    if (!error && Array.isArray(data)) {
      return data as ErpPosEventRecord[];
    }
    lastErrMsg = error?.message || "Respuesta inválida en erp_list_pos_events";
    // Nunca reintentar un statement timeout (57014): multiplicaría la carga sobre Postgres
    if (
      error?.code === "57014" ||
      /statement timeout|canceling statement|522|504/i.test(lastErrMsg)
    ) {
      break;
    }
  }
  throw new Error(
    `Error leyendo eventos POS pendientes (${tenant.db_schema}/${scope}): ${lastErrMsg}`
  );
}

export async function markPosEventsCompacted(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  maxId: number,
  scope: "ventas" | "catalog" = "ventas"
): Promise<number> {
  if (!maxId || maxId <= 0) return 0;
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_mark_pos_events_compacted", {
    p_schema: tenant.db_schema,
    p_max_id: maxId,
    p_scope: scope,
  });
  if (error) {
    throw new Error(
      `Error marcando eventos POS compactados (${tenant.db_schema}/${scope} <= ${maxId}): ${error.message}`
    );
  }
  return Number(data || 0);
}

export interface ErpCatalogDeltaRecord {
  art_id: number;
  deleted: boolean;
  article: Record<string, any> | null;
  rev: number;
  updated_at: string;
  updated_by: string;
  last_action: string;
}

/**
 * Escritura O(1) (~500 bytes, <50 ms, <1 MB RAM en Postgres) para ABM de productos:
 * guarda únicamente los artículos creados/editados/eliminados en public.erp_catalog_deltas
 * sin detoastear ni reescribir el blob de 11 MB de catalog_db ni invalidar el caché L2 Storage.
 */
export async function allocNewCatalogArticleInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  requestedCode: string
): Promise<{ id: number; c: string; codeReassignedFrom: string } | null> {
  try {
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb.rpc("erp_catalog_alloc_new_article", {
      p_schema: tenant.db_schema,
      p_requested_code: requestedCode,
    });
    if (error || !data || typeof data !== "object") return null;
    const row = data as {
      ok?: boolean;
      id?: number;
      c?: string;
      code_reassigned_from?: string;
    };
    const id = Number(row.id || 0);
    const c = String(row.c || "").trim();
    if (!row.ok || id <= 0 || !c) return null;
    return {
      id,
      c,
      codeReassignedFrom: String(row.code_reassigned_from || ""),
    };
  } catch {
    return null;
  }
}

export async function upsertCatalogDeltas(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  params: {
    upserts?: Array<Record<string, unknown>>;
    deleteIds?: Array<number | string>;
    actor?: string;
    action?: string;
  }
): Promise<{ rev: number; updatedAt: string }> {
  const actor = params.actor || "system";
  const action = params.action || "save_article";
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_catalog_upsert_deltas", {
    p_schema: tenant.db_schema,
    p_upserts: params.upserts ?? [],
    p_delete_ids: params.deleteIds ?? [],
    p_actor: actor,
    p_action: action,
  });
  if (error) {
    throw new Error(`Error guardando artículo (${tenant.db_schema}): ${error.message}`);
  }
  statusMemoryCache.delete(tenant.db_schema);
  const res = (data || {}) as { rev?: number; updated_at?: string };
  return {
    rev: Number(res.rev || 1),
    updatedAt: String(res.updated_at || new Date().toISOString()),
  };
}

export async function listCatalogDeltas(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">
): Promise<ErpCatalogDeltaRecord[]> {
  let lastErrMsg = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb.rpc("erp_catalog_list_deltas", {
      p_schema: tenant.db_schema,
    });
    if (!error && Array.isArray(data)) {
      return data as ErpCatalogDeltaRecord[];
    }
    lastErrMsg = error?.message || "Respuesta inválida en erp_catalog_list_deltas";
    if (
      error?.code === "57014" ||
      /statement timeout|canceling statement|522|504/i.test(lastErrMsg)
    ) {
      break;
    }
  }
  throw new Error(
    `Error leyendo deltas de catálogo (${tenant.db_schema}): ${lastErrMsg}`
  );
}

export async function markCatalogDeltasCompacted(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  maxRev: number
): Promise<number> {
  if (!maxRev || maxRev <= 0) return 0;
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_catalog_mark_deltas_compacted", {
    p_schema: tenant.db_schema,
    p_max_rev: maxRev,
  });
  if (error) {
    throw new Error(
      `Error marcando deltas de catálogo compactados (${tenant.db_schema} <= ${maxRev}): ${error.message}`
    );
  }
  return Number(data || 0);
}

export async function tryClaimCompactionLease(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  docKey: string,
  ttlSeconds = 180
): Promise<boolean> {
  try {
    const sb = await getTenantDataSupabase(tenant);
    const { data, error } = await sb.rpc("erp_try_claim_compaction", {
      p_schema: tenant.db_schema,
      p_doc_key: docKey,
      p_ttl_seconds: ttlSeconds,
    });
    if (error) {
      // Si es un tenant con Supabase externo sin la función, permitir una sola ejecución local
      if (/erp_try_claim_compaction/i.test(error.message || "")) return true;
      return false;
    }
    return Boolean(data);
  } catch {
    return false;
  }
}

export async function compactCatalogInDb(
  tenant: Pick<ErpTenantRecord, "db_schema" | "external_supabase_url" | "external_supabase_key">,
  params: {
    fullMergedPayload?: unknown;
    expectedMaxDeltaRev?: number;
    expectedMaxPosId?: number;
    actor?: string;
    action?: string;
  }
): Promise<{
  ok: boolean;
  skipped: boolean;
  unsupported?: boolean;
  rev: number;
  compactedDeltas: number;
  compactedPosEvents: number;
}> {
  const actor = params.actor || "system";
  const action = params.action || "auto_compact_deltas";
  const sb = await getTenantDataSupabase(tenant);
  const { data, error } = await sb.rpc("erp_compact_catalog_in_db", {
    p_schema: tenant.db_schema,
    p_actor: actor,
    p_action: action,
  });

  if (error) {
    const errMsg = String(error.message || "");
    if (
      /erp_compact_catalog_in_db/i.test(errMsg) &&
      /could not find the function|does not exist/i.test(errMsg)
    ) {
      return {
        ok: false,
        skipped: false,
        unsupported: true,
        rev: 0,
        compactedDeltas: 0,
        compactedPosEvents: 0,
      };
    }
    throw new Error(
      `Error compactando catalog_db (${tenant.db_schema}): ${errMsg}`
    );
  }

  const row = (data || {}) as {
    ok?: boolean;
    not_found?: boolean;
    skipped?: boolean;
    rev?: number;
    updated_at?: string;
    max_delta_rev?: number;
    max_pos_id?: number;
    compacted_deltas?: number;
    compacted_pos?: number;
  };

  if (row.ok === false || row.not_found) {
    throw new Error(
      `Compactación de catalog_db rechazada en DB (${tenant.db_schema}): ${JSON.stringify(row)}`
    );
  }

  if (row.skipped) {
    return {
      ok: true,
      skipped: true,
      rev: Number(row.rev || 0),
      compactedDeltas: 0,
      compactedPosEvents: 0,
    };
  }

  const rev = Number(row.rev || 0);
  const updatedAt = String(row.updated_at || new Date().toISOString());
  const compactedDeltas = Number(row.compacted_deltas || 0);
  const compactedPosEvents = Number(row.compacted_pos || 0);

  statusMemoryCache.delete(tenant.db_schema);
  const cacheKey = `${tenant.db_schema}:catalog_db`;

  if (
    rev > 0 &&
    params.fullMergedPayload !== undefined &&
    Number(row.max_delta_rev || 0) === Number(params.expectedMaxDeltaRev || 0) &&
    Number(row.max_pos_id || 0) === Number(params.expectedMaxPosId || 0)
  ) {
    const useL2 = isUsingPlatformStorage(tenant);
    const gzBuf = useL2
      ? zlib.gzipSync(Buffer.from(JSON.stringify(params.fullMergedPayload), "utf8"), {
          level: 4,
        })
      : undefined;
    docMemoryCache.set(cacheKey, {
      payload: params.fullMergedPayload,
      gzBuf,
      rev,
      updatedAt,
      checkedAt: Date.now(),
    });
    if (useL2 && gzBuf) {
      await uploadGzipToStorageBounded(
        sb,
        tenant.db_schema,
        "catalog_db",
        rev,
        gzBuf,
        3_500
      );
    }
  } else {
    docMemoryCache.delete(cacheKey);
  }

  return {
    ok: Boolean(row.ok),
    skipped: false,
    rev,
    compactedDeltas,
    compactedPosEvents,
  };
}

/**
 * Validación unificada Backend (tenant + permisos granulares del usuario en users_db):
 * - @danielg (Administrador General) siempre tiene acceso total.
 * - En MiniSistema Base (tenant.is_base): un usuario delegado (no @danielg) SOLO accede
 *   si el módulo/submódulo requerido figura explícitamente en su registro de usuario (`uRec.modules`).
 * - En comercios clientes (!tenant.is_base): primero verifica que el tenant tenga contratado el módulo
 *   y luego valida permisos del usuario (Administrador del comercio o permiso explícito en `uRec.modules`).
 */
export async function canSessionAccessTenantModuleAsync(
  session: { username: string; role: string } | null,
  tenant: ErpTenantRecord,
  requiredKeys: string[]
): Promise<boolean> {
  if (!session) return false;
  const uLower = String(session.username || "").trim().toLowerCase();
  if (
    uLower === GENERAL_ADMIN_USERNAME ||
    normalizeErpRole(session.role, uLower) === "Administrador General"
  ) {
    return true;
  }

  // En comercios clientes, el tenant debe tener habilitado el módulo
  if (!tenant.is_base && !canSessionAccessTenantModule(session, tenant, requiredKeys)) {
    return false;
  }

  let users: ErpUserRecord[] = [];
  try {
    users = await listTenantUsersFromDb(tenant);
  } catch {
    return false;
  }

  const uRec = users.find((u) => String(u.username || "").trim().toLowerCase() === uLower);
  if (!uRec || uRec.active === false) {
    return false;
  }

  const userMods = Array.isArray(uRec.modules)
    ? uRec.modules.map((k) => String(k || "").trim().toLowerCase()).filter(Boolean)
    : [];
  const userSet = new Set(userMods);

  const normRole = normalizeErpRole(uRec.role, uLower);
  // En comercios clientes, el Administrador del comercio hereda acceso a los módulos habilitados del comercio
  if (!tenant.is_base && normRole === "Administrador" && userMods.length === 0) {
    return true;
  }

  for (const rawKey of requiredKeys) {
    const clean = String(rawKey || "").trim().toLowerCase();
    if (!clean) continue;
    if (userSet.has(clean)) return true;
    const colonIdx = clean.indexOf(":");
    if (colonIdx > 0) {
      const parent = clean.slice(0, colonIdx);
      if (
        parent === "minisistema_medida" ||
        parent === "mega_sistemas" ||
        clean === "juegos_sorteos:convenio_negro11"
      ) {
        continue;
      }
      const hasAnyChild = userMods.some((k) => k.startsWith(`${parent}:`));
      if (userSet.has(parent) && !hasAnyChild) return true;
    } else if (userMods.some((k) => k.startsWith(`${clean}:`))) {
      return true;
    }
  }
  return false;
}
