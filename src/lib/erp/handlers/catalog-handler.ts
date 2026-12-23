import zlib from "node:zlib";
import { after, NextRequest, NextResponse } from "next/server";
import { jsonResponseMaybeGzip } from "../json-response";
import { buildCleanTenantSeed } from "../seed-clean-tenant";
import {
  allocNewCatalogArticleInDb,
  compactCatalogInDb,
  getTenantDoc,
  getTenantDocGzippedSnapshot,
  getTenantDocMeta,
  listCatalogDeltas,
  listPendingPosEvents,
  putTenantDoc,
  putTenantMediaInDb,
  tryClaimCompactionLease,
  upsertCatalogDeltas,
  type ErpCatalogDeltaRecord,
  type ErpPosEventRecord,
} from "../supabase-server";
import type { ErpTenantRecord } from "../types";
import {
  downloadRemoteProductImage,
  searchSmartProductImages,
} from "../smart-image-search";

export const CATALOG_META_DELTA_ID = -1;
export const CATALOG_FP_SUPPLIER_CONFIGS_DELTA_ID = -2;

const storeGzipCache = new Map<
  string,
  { rev: number; maxDeltaRev: number; maxEvId: number; gzBuf: Buffer }
>();
const fullCatalogGzipCache = new Map<
  string,
  { rev: number; maxDeltaRev: number; maxEvId: number; gzBuf: Buffer }
>();

type AnyObj = Record<string, any>;

function normalizeProductUnitsForTenant(
  tenant: Pick<ErpTenantRecord, "slug" | "is_base">,
  rawName: string
): string {
  const slug = String(tenant?.slug || "").trim().toLowerCase();
  if (tenant?.is_base || (slug !== "casanueva" && slug !== "casa-nueva")) {
    return rawName;
  }
  let s = String(rawName || "").replace(/\s+/g, " ").trim();
  s = s.replace(
    /((?:^|[\s(/.,;-]|\bX\s*)\d[0O]*)(\s*)(GRS?|G|ML|C\.?C\.?|CM\s*3|CM³|LTS?|LITROS?|L|KGS?|MG|CL|CM|MM|MTS|MT|UN|UNI|UNID|U)(?=(?:[\s)/.,;-]|$))/gi,
    (_m, numPart: string, sp: string, unit: string) =>
      numPart.replace(/O/gi, "0") + sp + unit
  );
  s = s.replace(/(\d\s*)K\s+GRS?\.?(?=(?:[\s)/.,;-]|$))/gi, "$1KG");
  s = s.replace(/(\d)\s*G\s+GRS?\.?(?=(?:[\s)/.,;-]|$))/gi, "$1 G");
  s = s.replace(/(\d\s*)GRS?\.?(?=(?:[\s)/.,;-]|$))/gi, "$1G");
  s = s.replace(/(\bX\s+)GRS?\.?(?=(?:[\s)/.,;-]|$))/gi, "$1G");
  s = s.replace(/(\d\s*)(?:C\.?C\.?|CM\s*3|CM³)\.?(?=(?:[\s)/.,;-]|$))/gi, "$1ML");
  s = s.replace(/(\bX\s+)(?:C\.?C\.?|CM\s*3|CM³)\.?(?=(?:[\s)/.,;-]|$))/gi, "$1ML");
  s = s.replace(/(\d\s*)(?:LTS?|LITROS?)\.?(?=(?:[\s)/.,;-]|$))/gi, "$1LT");
  s = s.replace(/(\bX\s+)(?:LTS?|LITROS?)\.?(?=(?:[\s)/.,;-]|$))/gi, "$1LT");
  s = s.replace(
    /\b(X)(\d+(?:[.,]\d+)?)\s*(G|ML|LT|KG|KGS|MG|CL|CM|MM|MTS|MT|UN|UNI|UNID|U)(?=(?:[\s)/.,;-]|$))/gi,
    (_m, x: string, num: string, unit: string) =>
      `${x.toUpperCase()} ${num} ${unit.toUpperCase()}`
  );
  s = s.replace(
    /((?:^|[\s(/.,;-]|\dX)\d+(?:[.,]\d+)?)(G|ML|LT|KG|KGS|MG|CL|CM|MM|MTS|MT|UN|UNI|UNID|U)(?=(?:[\s)/.,;-]|$))/gi,
    (_m, prefixNum: string, unit: string) => `${prefixNum} ${unit.toUpperCase()}`
  );
  return s.replace(/\s+/g, " ").trim();
}

export function applyCatalogDeltas(
  db: AnyObj,
  deltas: ErpCatalogDeltaRecord[]
): AnyObj {
  if (!deltas.length) return db;
  const delIds = new Set<number>();
  const upMap = new Map<number, Record<string, any>>();
  const metaPatch: Record<string, any> = {};
  const fpSupplierPatch: Record<string, any> = {};
  let hasMetaPatch = false;
  let hasFpSupplierPatch = false;
  let latestDelta: ErpCatalogDeltaRecord | null = null;

  for (const d of deltas) {
    const aid = Number(d?.art_id || 0);
    if (!Number.isFinite(aid) || aid === 0) continue;
    if (!latestDelta || Number(d.rev || 0) >= Number(latestDelta.rev || 0)) {
      latestDelta = d;
    }
    if (aid === CATALOG_META_DELTA_ID) {
      if (!d.deleted && d.article && typeof d.article === "object") {
        for (const [k, v] of Object.entries(d.article)) {
          if (k === "id") continue;
          metaPatch[k] = v;
          hasMetaPatch = true;
        }
      }
      continue;
    }
    if (aid === CATALOG_FP_SUPPLIER_CONFIGS_DELTA_ID) {
      if (!d.deleted && d.article && typeof d.article === "object") {
        for (const [k, v] of Object.entries(d.article)) {
          if (k === "id") continue;
          fpSupplierPatch[k] = v;
          hasFpSupplierPatch = true;
        }
      }
      continue;
    }
    if (aid < 0) continue;
    if (d.deleted) {
      delIds.add(aid);
      upMap.delete(aid);
    } else if (d.article && typeof d.article === "object") {
      delIds.delete(aid);
      const prev = upMap.get(aid);
      upMap.set(aid, prev ? { ...prev, ...d.article } : d.article);
    }
  }

  if (delIds.size === 0 && upMap.size === 0 && !hasMetaPatch && !hasFpSupplierPatch) {
    return db;
  }

  const out: AnyObj = { ...db };
  if (hasMetaPatch) {
    Object.assign(out, metaPatch);
  }
  if (hasFpSupplierPatch) {
    const baseFp =
      out.fpSupplierConfigs && typeof out.fpSupplierConfigs === "object"
        ? out.fpSupplierConfigs
        : {};
    out.fpSupplierConfigs = { ...baseFp, ...fpSupplierPatch };
  }

  if ((delIds.size > 0 || upMap.size > 0) && Array.isArray(db.articulos)) {
    const seen = new Set<number>();
    const nextArts: AnyObj[] = [];
    for (const a of db.articulos) {
      const aid = Number(a?.id || 0);
      if (delIds.has(aid)) continue;
      seen.add(aid);
      const patch = upMap.get(aid);
      nextArts.push(patch ? { ...a, ...patch } : a);
    }
    for (const [aid, patch] of upMap.entries()) {
      if (!seen.has(aid) && !delIds.has(aid)) {
        if (patch.n !== undefined || patch.c !== undefined) {
          nextArts.push(patch);
        }
      }
    }
    out.articulos = nextArts;
    out.totalArticulos = nextArts.length;
    out.totalActivos = nextArts.filter((a: AnyObj) => !a.bl).length;
    out.totalCarritoWeb = nextArts.filter(
      (a: AnyObj) => !a.bl && Number(a.cw ?? 1) === 1
    ).length;
  }

  out.updatedAt = latestDelta?.updated_at || out.updatedAt;
  out.lastModifiedBy = latestDelta?.updated_by || out.lastModifiedBy;
  out.lastAction = latestDelta?.last_action || out.lastAction;
  return out;
}

const AUTO_COMPACT_DELTA_THRESHOLD = 120;
const AUTO_COMPACT_POS_THRESHOLD = 80;
const CATALOG_COMPACT_COOLDOWN_MS = 3 * 60_000;
const lastCatalogCompactAttemptAt = new Map<string, number>();
const inFlightCatalogCompactions = new Map<
  string,
  Promise<{ rev: number; compactedDeltas: number; compactedPosEvents: number }>
>();

async function compactMergedCatalogSnapshot(
  tenant: ErpTenantRecord,
  mergedDb: AnyObj,
  maxDeltaRev: number,
  maxStockEvId: number,
  actor = "system",
  action = "compact_catalog_deltas",
  forceRun = false
): Promise<{ rev: number; compactedDeltas: number; compactedPosEvents: number }> {
  const key = tenant.db_schema;
  const nowMs = Date.now();
  if (!forceRun) {
    const lastAttempt = lastCatalogCompactAttemptAt.get(key) || 0;
    if (nowMs - lastAttempt < CATALOG_COMPACT_COOLDOWN_MS) {
      return { rev: 0, compactedDeltas: 0, compactedPosEvents: 0 };
    }
  }
  const existing = inFlightCatalogCompactions.get(key);
  if (existing) return existing;

  lastCatalogCompactAttemptAt.set(key, nowMs);
  const work = (async () => {
    if (!forceRun) {
      const claimed = await tryClaimCompactionLease(tenant, "catalog_db", 120);
      if (!claimed) {
        return { rev: 0, compactedDeltas: 0, compactedPosEvents: 0 };
      }
    }

    const arts = Array.isArray(mergedDb.articulos) ? mergedDb.articulos : [];
    const consolidatedDoc: AnyObj = {
      ...mergedDb,
      articulos: arts,
      totalArticulos: arts.length,
      totalActivos: arts.filter((a: AnyObj) => !a.bl).length,
      totalCarritoWeb: arts.filter(
        (a: AnyObj) => !a.bl && Number(a.cw ?? 1) === 1
      ).length,
      updatedAt: mergedDb.updatedAt || new Date().toISOString(),
      lastModifiedBy: mergedDb.lastModifiedBy || actor,
      lastAction: mergedDb.lastAction || action,
    };

    const inDbRes = await compactCatalogInDb(tenant, {
      fullMergedPayload: consolidatedDoc,
      expectedMaxDeltaRev: maxDeltaRev,
      expectedMaxPosId: maxStockEvId,
      actor,
      action,
    });

    if (inDbRes.unsupported) {
      // Prohibido caer a escritura no atómica (putTenantDoc + markPosEventsCompacted por separado),
      // porque cualquier fallo intermedio re-aplicaría los deltas POS y corrompería el stock.
      throw new Error(
        `Compactación atómica erp_compact_catalog_in_db no disponible en ${tenant.db_schema}`
      );
    }

    if (!inDbRes.skipped && inDbRes.rev > 0) {
      fullCatalogGzipCache.delete(key);
      storeGzipCache.delete(key);
    }
    return {
      rev: inDbRes.rev,
      compactedDeltas: inDbRes.compactedDeltas,
      compactedPosEvents: inDbRes.compactedPosEvents,
    };
  })();

  inFlightCatalogCompactions.set(key, work);
  try {
    return await work;
  } finally {
    inFlightCatalogCompactions.delete(key);
  }
}

export function applyPendingStockDeltas(
  db: AnyObj,
  stockEvents: ErpPosEventRecord[],
  mutateInPlace = false,
  catalogDeltas: ErpCatalogDeltaRecord[] = []
): AnyObj {
  if (!stockEvents.length || !Array.isArray(db.articulos)) return db;
  // Si un artículo tiene un delta manual con `sf` explícito posterior al evento POS, no re-aplicar ese evento viejo
  const sfOverrideAtMs = new Map<number, number>();
  for (const cd of catalogDeltas) {
    if (!cd.deleted && cd.article && cd.article.sf !== undefined) {
      const ts = Date.parse(cd.updated_at || "");
      const aid = Number(cd.art_id || 0);
      if (aid > 0 && Number.isFinite(ts)) {
        sfOverrideAtMs.set(aid, Math.max(sfOverrideAtMs.get(aid) || 0, ts));
      }
    }
  }
  const deltaMap = new Map<number, number>();
  for (const ev of stockEvents) {
    const evTs = Date.parse(ev.created_at || "");
    const deltas = Array.isArray(ev.stock_deltas) ? ev.stock_deltas : [];
    for (const d of deltas) {
      const aid = Number(d?.artId || 0);
      const delta = Number(d?.delta || 0);
      if (aid > 0 && delta) {
        const ovTs = sfOverrideAtMs.get(aid) || 0;
        if (ovTs > 0 && Number.isFinite(evTs) && evTs <= ovTs) continue;
        deltaMap.set(aid, (deltaMap.get(aid) || 0) + delta);
      }
    }
  }
  if (deltaMap.size === 0) return db;
  if (mutateInPlace) {
    for (const a of db.articulos) {
      const aid = Number(a?.id || 0);
      const delta = deltaMap.get(aid);
      if (delta) {
        a.sf = roundStockByFr(Number(a.sf || 0) + delta, a?.fr);
      }
    }
    return db;
  }
  return {
    ...db,
    articulos: db.articulos.map((a: AnyObj) => {
      const aid = Number(a?.id || 0);
      const delta = deltaMap.get(aid);
      if (!delta) return a;
      return { ...a, sf: roundStockByFr(Number(a.sf || 0) + delta, a?.fr) };
    }),
  };
}

function round2(n: unknown): number {
  const num = Number(n);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

function round3(n: unknown): number {
  const num = Number(n);
  return Number.isFinite(num) ? Math.round(num * 1000) / 1000 : 0;
}

function roundStockByFr(n: unknown, fr: unknown): number {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Number(fr) === 1 || fr === true ? Math.round(num * 1000) / 1000 : Math.round(num);
}

async function offloadInlineArticleImage(
  tenant: ErpTenantRecord,
  imRaw: unknown,
  imsRaw?: unknown
): Promise<{ im: string; ims: string }> {
  const imStr = String(imRaw ?? "").trim();
  const m = imStr.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
  if (m) {
    try {
      const mimeType = m[1].toLowerCase();
      const ext = mimeType.includes("png")
        ? "png"
        : mimeType.includes("webp")
          ? "webp"
          : "jpg";
      const fileKey = `prod_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}.${ext}`;
      await putTenantMediaInDb(tenant, {
        media_key: fileKey,
        category: "products",
        mime_type: mimeType,
        data_b64: m[2],
      });
      const publicUrl = `/sistema/assets/products/${fileKey}?tenant=${encodeURIComponent(
        tenant.slug
      )}`;
      return { im: publicUrl, ims: "web" };
    } catch {
      // Si falla la subida a media DB, conservar valor original sin bloquear el guardado
    }
  }
  const resolvedIms = String(
    imsRaw ??
      (imStr.startsWith("http") || imStr.startsWith("/") ? "web" : "sis")
  );
  return { im: imStr, ims: resolvedIms };
}

export async function handleErpCatalog(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const fallback = buildCleanTenantSeed({ businessName: tenant.business_name })
    .docs.catalog_db as AnyObj;

  if (req.method === "GET") {
    const action = req.nextUrl.searchParams.get("action") || "summary";

    if (action === "fcr_drafts") {
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fcr_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const drafts = Array.isArray(draftsDoc?.drafts) ? draftsDoc.drafts : [];
      return NextResponse.json(
        {
          ok: true,
          drafts,
          updatedAt: draftsDoc?.updatedAt || "",
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    if (action === "fp_drafts") {
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fp_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const drafts = Array.isArray(draftsDoc?.drafts) ? draftsDoc.drafts : [];
      return NextResponse.json(
        {
          ok: true,
          drafts,
          updatedAt: draftsDoc?.updatedAt || "",
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    if (action === "control_stock_history") {
      const { payload: histDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "control_stock_history_db",
        { history: [], updatedAt: "" }
      );
      const history = Array.isArray(histDoc?.history) ? histDoc.history : [];
      return NextResponse.json(
        {
          ok: true,
          history,
          updatedAt: histDoc?.updatedAt || "",
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    if (action === "smart_images") {
      const q = (req.nextUrl.searchParams.get("q") || "").trim();
      const nombre = (req.nextUrl.searchParams.get("nombre") || "").trim();
      const marca = (req.nextUrl.searchParams.get("marca") || "").trim();
      const rubro = (req.nextUrl.searchParams.get("rubro") || "").trim();
      const barcode = (req.nextUrl.searchParams.get("barcode") || "").trim();
      const result = await searchSmartProductImages({
        q,
        nombre,
        marca,
        rubro,
        barcode,
      });
      return NextResponse.json(
        {
          ok: true,
          effectiveQuery: result.effectiveQuery,
          usedGoogleGrounding: result.usedGoogleGrounding,
          candidates: result.candidates,
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    if (action === "lookup") {
      const rawQ = String(req.nextUrl.searchParams.get("q") || "").trim();
      const cleanQ = rawQ.replace(/^\][A-Za-z]\d/, "").trim();
      const qUpper = cleanQ.toUpperCase();
      const digits = qUpper.replace(/\D/g, "");
      if (!qUpper) {
        return NextResponse.json({ ok: true, articulos: [] });
      }
      const [pendingStockEventsLookup, catalogDeltasLookup, { payload: rawDbLookup }] =
        await Promise.all([
          listPendingPosEvents(tenant, "catalog"),
          listCatalogDeltas(tenant),
          getTenantDoc<AnyObj>(tenant, "catalog_db", fallback),
        ]);
      const mergedLookup = applyPendingStockDeltas(
        applyCatalogDeltas(rawDbLookup, catalogDeltasLookup),
        pendingStockEventsLookup,
        false,
        catalogDeltasLookup
      );
      const allArts: AnyObj[] = Array.isArray(mergedLookup.articulos)
        ? mergedLookup.articulos
        : [];
      const isPureNum = /^\d+$/.test(qUpper);
      const strippedDigits = digits.replace(/^0+/, "");
      const alt779 =
        digits.length === 13 && digits.startsWith("779")
          ? digits.slice(1)
          : digits.length === 12 && digits.startsWith("79")
            ? `7${digits}`
            : "";
      const padded5 = isPureNum && digits.length <= 5 ? digits.padStart(5, "0") : "";
      const tokens = qUpper.split(/\s+/).filter(Boolean);

      const matches: AnyObj[] = [];
      for (const a of allArts) {
        if (!a || typeof a !== "object") continue;
        if (Number(a.bl ?? 0) === 1 || Number(a.id) === 4407) continue;
        const codeStr = String(a.c ?? a.co ?? "").trim().toUpperCase();
        const nameStr = String(a.n ?? a.no ?? "").trim().toUpperCase();
        const bcList: AnyObj[] = Array.isArray(a.bc) ? a.bc : [];
        let matched = false;

        if (
          codeStr === qUpper ||
          (padded5 && codeStr === padded5) ||
          (isPureNum && digits.length <= 5 && String(Number(codeStr)) === String(Number(digits)))
        ) {
          matched = true;
        }
        if (!matched && bcList.length > 0 && digits.length >= 6) {
          matched = bcList.some((b) => {
            const rawBc = String(b?.c ?? b ?? "").replace(/\D/g, "");
            if (!rawBc) return false;
            if (rawBc === digits) return true;
            const bcStripped = rawBc.replace(/^0+/, "");
            if (strippedDigits.length >= 7 && bcStripped === strippedDigits) return true;
            if (alt779 && rawBc === alt779) return true;
            return false;
          });
        }
        if (!matched && tokens.length > 0) {
          const hay = `${codeStr} ${nameStr} ${bcList.map((b) => String(b?.c ?? b ?? "")).join(" ").toUpperCase()}`;
          if (tokens.every((tk) => hay.includes(tk))) {
            matched = true;
          }
        }
        if (matched) {
          matches.push({
            id: Number(a.id || 0),
            c: String(a.c ?? a.co ?? ""),
            n: String(a.n ?? a.no ?? ""),
            r: Number(a.r ?? a.ru ?? 0),
            mk: Number(a.mk ?? a.ma ?? 0),
            bc: bcList,
            fr: Number(a.fr) === 1 ? 1 : 0,
            bl: 0,
            cw: a.cw === 0 || a.cw === false || a.cw === "0" ? 0 : 1,
            sf: round3(a.sf ?? 0),
            al: Number.isFinite(Number(a.iva)) ? Number(a.iva) : 21,
            p1f: round2(a.p1f ?? 0),
            p2f: round2(a.p2f ?? 0),
            im: String(a.im ?? ""),
            cfid: Number(a.cfid ?? 0),
            pfidManual: Number(a.pfidManual ?? 0),
            ptsCanje: Number(a.ptsCanje ?? a.pfid ?? 0),
          });
          if (matches.length >= 15) break;
        }
      }
      return NextResponse.json(
        { ok: true, articulos: matches },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    const acceptEnc = (req.headers.get("accept-encoding") || "").toLowerCase();
    const ifNoneMatch = (req.headers.get("if-none-match") || "").trim();
    const haveRev = Number(req.nextUrl.searchParams.get("have_rev") || 0);
    const [docMeta, pendingStockEvents, catalogDeltas] = await Promise.all([
      getTenantDocMeta(tenant, "catalog_db"),
      listPendingPosEvents(tenant, "catalog"),
      listCatalogDeltas(tenant),
    ]);
    const maxStockEvId = pendingStockEvents.reduce(
      (mx, ev) => Math.max(mx, Number(ev.id || 0)),
      0
    );
    const maxDeltaRev = catalogDeltas.reduce(
      (mx, d) => Math.max(mx, Number(d.rev || 0)),
      0
    );
    const metaRev = docMeta?.rev || 0;
    const stateEtag =
      metaRev > 0
        ? `"cat-${action === "store" ? "st" : "all"}-r${metaRev}-d${maxDeltaRev}-e${maxStockEvId}"`
        : "";

    if (stateEtag && ifNoneMatch === stateEtag) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: stateEtag,
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    if (action === "changes") {
      const clientBaseRev = Number(req.nextUrl.searchParams.get("base_rev") || 0);
      const sinceDeltaRev = Number(req.nextUrl.searchParams.get("since_delta_rev") || 0);
      const sincePosId = Number(req.nextUrl.searchParams.get("since_pos_id") || 0);
      if (metaRev > 0 && clientBaseRev > 0 && clientBaseRev === metaRev) {
        const changedDeltas =
          sinceDeltaRev > 0
            ? catalogDeltas.filter((d) => Number(d.rev || 0) > sinceDeltaRev)
            : catalogDeltas;
        const newStockEvents =
          sincePosId > 0
            ? pendingStockEvents.filter((ev) => Number(ev.id || 0) > sincePosId)
            : pendingStockEvents;
        return jsonResponseMaybeGzip(
          req,
          {
            ok: true,
            incremental: true,
            baseRev: metaRev,
            maxDeltaRev,
            maxStockEvId,
            etag: stateEtag,
            catalogDeltas: changedDeltas,
            pendingStockEvents: newStockEvents,
          },
          {
            headers: {
              ...(stateEtag ? { ETag: stateEtag } : {}),
              "X-Erp-Base-Rev": String(metaRev),
              "X-Erp-Max-Delta-Rev": String(maxDeltaRev),
              "X-Erp-Max-Pos-Id": String(maxStockEvId),
            },
          }
        );
      }
      return NextResponse.json(
        {
          ok: true,
          incremental: false,
          needFullReload: true,
          baseRev: metaRev,
          maxDeltaRev,
          maxStockEvId,
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    if (action !== "store") {
      if (metaRev > 0 && haveRev > 0 && haveRev === metaRev) {
        return jsonResponseMaybeGzip(
          req,
          {
            ok: true,
            incremental: true,
            baseRev: metaRev,
            maxDeltaRev,
            maxStockEvId,
            etag: stateEtag,
            catalogDeltas,
            pendingStockEvents,
          },
          {
            headers: {
              ...(stateEtag ? { ETag: stateEtag } : {}),
              "X-Erp-Base-Rev": String(metaRev),
              "X-Erp-Max-Delta-Rev": String(maxDeltaRev),
              "X-Erp-Max-Pos-Id": String(maxStockEvId),
            },
          }
        );
      }

      if (acceptEnc.includes("gzip") && pendingStockEvents.length === 0 && catalogDeltas.length === 0) {
        const snap = await getTenantDocGzippedSnapshot(tenant, "catalog_db", fallback);
        const snapEtag = `"cat-all-r${snap.rev}-d0-e0"`;
        return new NextResponse(new Uint8Array(snap.gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(snap.gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: snapEtag,
            "X-Erp-Clean-Rev": String(snap.rev),
            "X-Erp-Base-Rev": String(snap.rev),
            "X-Erp-Max-Delta-Rev": "0",
            "X-Erp-Max-Pos-Id": "0",
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      const { payload: rawDb, rev } = await getTenantDoc<AnyObj>(
        tenant,
        "catalog_db",
        fallback
      );
      const exactEtag = `"cat-all-r${rev}-d${maxDeltaRev}-e${maxStockEvId}"`;
      const cleanRevHdr =
        pendingStockEvents.length === 0 && catalogDeltas.length === 0 ? String(rev) : "0";
      const fullCacheKey = tenant.db_schema;
      const cachedFull = fullCatalogGzipCache.get(fullCacheKey);
      if (
        acceptEnc.includes("gzip") &&
        cachedFull &&
        cachedFull.rev === rev &&
        cachedFull.maxDeltaRev === maxDeltaRev &&
        cachedFull.maxEvId === maxStockEvId
      ) {
        return new NextResponse(new Uint8Array(cachedFull.gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(cachedFull.gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: exactEtag,
            "X-Erp-Clean-Rev": cleanRevHdr,
            "X-Erp-Base-Rev": String(rev),
            "X-Erp-Max-Delta-Rev": String(maxDeltaRev),
            "X-Erp-Max-Pos-Id": String(maxStockEvId),
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      const withDeltas = applyCatalogDeltas(rawDb, catalogDeltas);
      const db = applyPendingStockDeltas(withDeltas, pendingStockEvents, false, catalogDeltas);
      const shouldAutoCompact =
        catalogDeltas.length >= AUTO_COMPACT_DELTA_THRESHOLD ||
        pendingStockEvents.length >= AUTO_COMPACT_POS_THRESHOLD;
      if (shouldAutoCompact) {
        const bgCompact = () =>
          compactMergedCatalogSnapshot(
            tenant,
            db,
            maxDeltaRev,
            maxStockEvId,
            "system",
            "auto_compact_deltas"
          ).catch(() => null);
        try {
          after(bgCompact);
        } catch {
          void bgCompact();
        }
      }
      if (acceptEnc.includes("gzip")) {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(db), "utf8"), { level: 1 });
        fullCatalogGzipCache.set(fullCacheKey, {
          rev,
          maxDeltaRev,
          maxEvId: maxStockEvId,
          gzBuf,
        });
        return new NextResponse(new Uint8Array(gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: exactEtag,
            "X-Erp-Clean-Rev": cleanRevHdr,
            "X-Erp-Base-Rev": String(rev),
            "X-Erp-Max-Delta-Rev": String(maxDeltaRev),
            "X-Erp-Max-Pos-Id": String(maxStockEvId),
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      return jsonResponseMaybeGzip(req, db, {
        headers: {
          ETag: exactEtag,
          "X-Erp-Clean-Rev": cleanRevHdr,
          "X-Erp-Base-Rev": String(rev),
          "X-Erp-Max-Delta-Rev": String(maxDeltaRev),
          "X-Erp-Max-Pos-Id": String(maxStockEvId),
        },
      });
    }

    const { payload: rawDb, rev } = await getTenantDoc<AnyObj>(
      tenant,
      "catalog_db",
      fallback
    );

    const storeExactEtag = `"cat-st-r${rev}-d${maxDeltaRev}-e${maxStockEvId}"`;
    const storeCacheKey = tenant.db_schema;
    const cachedStore = storeGzipCache.get(storeCacheKey);
    if (
      acceptEnc.includes("gzip") &&
      cachedStore &&
      cachedStore.rev === rev &&
      cachedStore.maxDeltaRev === maxDeltaRev &&
      cachedStore.maxEvId === maxStockEvId
    ) {
      return new NextResponse(new Uint8Array(cachedStore.gzBuf), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Encoding": "gzip",
          "Content-Length": String(cachedStore.gzBuf.byteLength),
          Vary: "Accept-Encoding",
          ETag: storeExactEtag,
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    const withDeltas = applyCatalogDeltas(rawDb, catalogDeltas);
    const db = applyPendingStockDeltas(withDeltas, pendingStockEvents, false, catalogDeltas);

    const carritoWebStockMode =
      db.carritoWebStockMode === "todos_sin_stock"
        ? "todos_sin_stock"
        : "solo_con_stock";

    const arts = Array.isArray(db.articulos) ? db.articulos : [];
    // Devolver TODOS los artículos activos (bl !== 1) para que el Consultador de Precios y Soy Cajero
    // encuentren cualquier producto del salón sin importar stock o cw; la App filtra Compra Web por cw/sf.
    const storeArts = arts
      .filter((a: AnyObj) => {
        if (!a || typeof a !== "object") return false;
        const bl = Number(a.bl ?? 0);
        if (bl === 1 || Number(a.id) === 4407) return false;
        return true;
      })
      .map((a: AnyObj) => {
        const cwVal = a.cw === 0 || a.cw === false || a.cw === "0" ? 0 : 1;
        return {
          id: Number(a.id || 0),
          c: String(a.c ?? a.co ?? ""),
          n: String(a.n ?? a.no ?? ""),
          r: Number(a.r ?? a.ru ?? 0),
          mk: Number(a.mk ?? a.ma ?? 0),
          bc: Array.isArray(a.bc) ? a.bc : [],
          fr: Number(a.fr) === 1 ? 1 : 0,
          bl: 0,
          cw: cwVal,
          sf: round3(a.sf ?? 0),
          al: Number.isFinite(Number(a.iva)) ? Number(a.iva) : 21,
          p1f: round2(a.p1f ?? 0),
          p2f: round2(a.p2f ?? 0),
          im: String(a.im ?? ""),
          cfid: Number(a.cfid ?? 0) === 1 ? 1 : 0,
          pfid: Number(a.pfid ?? a.ptsCanje ?? 0),
          pfidManual: Number(a.pfidManual ?? 0) === 1 ? 1 : 0,
          ptsCanje: Number(a.ptsCanje ?? a.pfid ?? 0),
          ...(a.ffid !== undefined && a.ffid !== null ? { ffid: Number(a.ffid) } : {}),
        };
      });

    const storePayload = {
      ok: true,
      updatedAt: db.updatedAt || new Date().toISOString(),
      carritoWebStockMode,
      fidelizacionCatalogConfig: db.fidelizacionCatalogConfig || null,
      totalArticulos: storeArts.length,
      rubros: Array.isArray(db.rubros) ? db.rubros : [],
      marcas: Array.isArray(db.marcas) ? db.marcas : [],
      articulos: storeArts,
    };

    if (acceptEnc.includes("gzip")) {
      const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(storePayload), "utf8"), {
        level: 1,
      });
      storeGzipCache.set(storeCacheKey, { rev, maxDeltaRev, maxEvId: maxStockEvId, gzBuf });
      return new NextResponse(new Uint8Array(gzBuf), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Encoding": "gzip",
          "Content-Length": String(gzBuf.byteLength),
          Vary: "Accept-Encoding",
          ETag: storeExactEtag,
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    return jsonResponseMaybeGzip(req, storePayload, {
      headers: { ETag: storeExactEtag },
    });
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

    if (postAction === "save_fcr_draft") {
      const incoming = payload.draft;
      if (!incoming || typeof incoming !== "object" || !incoming.prov) {
        return NextResponse.json(
          { ok: false, message: "Borrador de factura inválido" },
          { status: 400 }
        );
      }
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fcr_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const list: AnyObj[] = Array.isArray(draftsDoc?.drafts)
        ? draftsDoc.drafts.filter((d: AnyObj) => d && typeof d === "object")
        : [];

      const draftId = String(
        incoming.id || `FCR-DRAFT-${Date.now()}-${Math.floor(Math.random() * 1000)}`
      ).trim();
      const nroUpper = String(incoming.nroFactura || "").trim().toUpperCase();
      const clientId = Number(incoming.prov?.clientId || 0);

      let existingIdx = list.findIndex((d) => String(d.id || "") === draftId);
      if (existingIdx < 0 && nroUpper && nroUpper !== "0" && nroUpper !== "S/N" && clientId > 0) {
        existingIdx = list.findIndex(
          (d) =>
            Number(d.prov?.clientId || 0) === clientId &&
            String(d.nroFactura || "").trim().toUpperCase() === nroUpper
        );
      }

      const finalId = existingIdx >= 0 ? String(list[existingIdx].id || draftId) : draftId;
      const savedDraft: AnyObj = {
        ...incoming,
        id: finalId,
        savedAtIso: String(incoming.savedAtIso || new Date().toISOString()),
        usuario: String(incoming.usuario || actor || "OPERADOR"),
        syncedServer: true,
      };

      if (existingIdx >= 0) {
        list[existingIdx] = savedDraft;
      } else {
        list.unshift(savedDraft);
      }

      list.sort((a, b) =>
        String(b.savedAtIso || "").localeCompare(String(a.savedAtIso || ""))
      );
      const trimmed = list.slice(0, 50);
      const nextDoc = {
        drafts: trimmed,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(tenant, "fcr_drafts_db", nextDoc, actor, "save_fcr_draft");
      return NextResponse.json({
        ok: true,
        draft: savedDraft,
        drafts: trimmed,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "delete_fcr_draft") {
      const targetId = String(payload.id || payload.draftId || "").trim();
      const clientId = Number(payload.clientId || 0);
      const nroUpper = String(payload.nroFactura || "").trim().toUpperCase();
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fcr_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const list: AnyObj[] = Array.isArray(draftsDoc?.drafts)
        ? draftsDoc.drafts.filter((d: AnyObj) => d && typeof d === "object")
        : [];
      const filtered = list.filter((d) => {
        if (targetId && String(d.id || "") === targetId) return false;
        if (
          nroUpper &&
          nroUpper !== "0" &&
          nroUpper !== "S/N" &&
          clientId > 0 &&
          Number(d.prov?.clientId || 0) === clientId &&
          String(d.nroFactura || "").trim().toUpperCase() === nroUpper
        ) {
          return false;
        }
        return true;
      });
      const nextDoc = {
        drafts: filtered,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(tenant, "fcr_drafts_db", nextDoc, actor, "delete_fcr_draft");
      return NextResponse.json({
        ok: true,
        drafts: filtered,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "save_fp_draft") {
      const incoming = payload.draft;
      if (!incoming || typeof incoming !== "object") {
        return NextResponse.json(
          { ok: false, message: "Borrador de factura proveedor inválido" },
          { status: 400 }
        );
      }
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fp_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const list: AnyObj[] = Array.isArray(draftsDoc?.drafts)
        ? draftsDoc.drafts.filter((d: AnyObj) => d && typeof d === "object")
        : [];

      const modo = String(incoming.modo || "precios_stock").trim();
      const draftId = String(
        incoming.id || `FP-DRAFT-${Date.now()}-${Math.floor(Math.random() * 1000)}`
      ).trim();
      const provId = Number(incoming.provId || 0);
      const nroUpper = String(incoming.nroComp || "").trim().toUpperCase();

      let existingIdx = list.findIndex((d) => String(d.id || "") === draftId);
      if (existingIdx < 0 && nroUpper && nroUpper !== "0" && nroUpper !== "S/N" && provId > 0) {
        existingIdx = list.findIndex(
          (d) =>
            String(d.modo || "precios_stock") === modo &&
            Number(d.provId || 0) === provId &&
            String(d.nroComp || "").trim().toUpperCase() === nroUpper
        );
      }

      const finalId = existingIdx >= 0 ? String(list[existingIdx].id || draftId) : draftId;
      const savedDraft: AnyObj = {
        ...incoming,
        id: finalId,
        modo,
        savedAtIso: String(incoming.savedAtIso || new Date().toISOString()),
        usuario: String(incoming.usuario || actor || "OPERADOR"),
        syncedServer: true,
      };

      if (existingIdx >= 0) {
        list[existingIdx] = savedDraft;
      } else {
        list.unshift(savedDraft);
      }

      list.sort((a, b) =>
        String(b.savedAtIso || "").localeCompare(String(a.savedAtIso || ""))
      );
      const trimmed = list.slice(0, 50);
      const nextDoc = {
        drafts: trimmed,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(tenant, "fp_drafts_db", nextDoc, actor, "save_fp_draft");
      return NextResponse.json({
        ok: true,
        draft: savedDraft,
        drafts: trimmed,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "delete_fp_draft") {
      const targetId = String(payload.id || payload.draftId || "").trim();
      const { payload: draftsDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "fp_drafts_db",
        { drafts: [], updatedAt: "" }
      );
      const list: AnyObj[] = Array.isArray(draftsDoc?.drafts)
        ? draftsDoc.drafts.filter((d: AnyObj) => d && typeof d === "object")
        : [];
      const filtered = list.filter((d) => !(targetId && String(d.id || "") === targetId));
      const nextDoc = {
        drafts: filtered,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(tenant, "fp_drafts_db", nextDoc, actor, "delete_fp_draft");
      return NextResponse.json({
        ok: true,
        drafts: filtered,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "append_control_stock_history") {
      const rawEntries = Array.isArray(payload.entries)
        ? payload.entries
        : payload.entry && typeof payload.entry === "object"
          ? [payload.entry]
          : [];
      const validIncoming = rawEntries
        .filter((e: unknown): e is AnyObj => Boolean(e && typeof e === "object"))
        .map((e: AnyObj) => ({
          id: String(e.id || `CS-${Date.now()}-${Math.floor(Math.random() * 100000)}`),
          fechaHora: String(e.fechaHora || "").trim(),
          createdAtIso: String(e.createdAtIso || new Date().toISOString()),
          artId: Number(e.artId || 0),
          codInterno: String(e.codInterno || "").trim(),
          ean: String(e.ean || "").trim(),
          nombre: String(e.nombre || "").trim(),
          stockAnterior: round3(e.stockAnterior ?? 0),
          diferencia: round3(e.diferencia ?? 0),
          stockNuevo: round3(e.stockNuevo ?? 0),
          motivo: String(e.motivo || "CONTROL DE GÓNDOLA").trim(),
          usuario: String(e.usuario || actor || "OPERADOR").trim(),
          syncedServer: true,
        }));

      const { payload: histDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "control_stock_history_db",
        { history: [], updatedAt: "" }
      );
      const existing: AnyObj[] = Array.isArray(histDoc?.history)
        ? histDoc.history.filter((h: AnyObj) => h && typeof h === "object")
        : [];

      const byId = new Map<string, AnyObj>();
      for (const item of validIncoming) {
        byId.set(String(item.id), item);
      }
      for (const item of existing) {
        const key = String(item.id || "");
        if (key && !byId.has(key)) {
          byId.set(key, { ...item, syncedServer: true });
        }
      }
      const merged = Array.from(byId.values()).slice(0, 500);
      const nextDoc = {
        history: merged,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(
        tenant,
        "control_stock_history_db",
        nextDoc,
        actor,
        "append_control_stock_history"
      );
      return NextResponse.json({
        ok: true,
        history: merged,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "delete_control_stock_history") {
      const clearAll = Boolean(payload.clearAll);
      const targetId = String(payload.id || "").trim();
      const { payload: histDoc } = await getTenantDoc<AnyObj>(
        tenant,
        "control_stock_history_db",
        { history: [], updatedAt: "" }
      );
      const existing: AnyObj[] = Array.isArray(histDoc?.history)
        ? histDoc.history.filter((h: AnyObj) => h && typeof h === "object")
        : [];
      const nextList = clearAll
        ? []
        : existing.filter((h) => !(targetId && String(h.id || "") === targetId));
      const nextDoc = {
        history: nextList,
        updatedAt: new Date().toISOString(),
        lastModifiedBy: actor,
      };
      await putTenantDoc(
        tenant,
        "control_stock_history_db",
        nextDoc,
        actor,
        "delete_control_stock_history"
      );
      return NextResponse.json({
        ok: true,
        history: nextList,
        updatedAt: nextDoc.updatedAt,
      });
    }

    if (postAction === "upload_image") {
      const b64Raw = String(payload.imageBase64 || payload.dataUrl || "");
      const m = b64Raw.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
      if (!m) {
        return NextResponse.json(
          { ok: false, message: "Formato de imagen no válido" },
          { status: 400 }
        );
      }
      const mimeType = m[1].toLowerCase();
      const ext = mimeType.includes("png")
        ? "png"
        : mimeType.includes("webp")
          ? "webp"
          : "jpg";
      const fileKey = `prod_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}.${ext}`;

      await putTenantMediaInDb(tenant, {
        media_key: fileKey,
        category: "products",
        mime_type: mimeType,
        data_b64: m[2],
      });

      const publicUrl = `/sistema/assets/products/${fileKey}?tenant=${encodeURIComponent(
        tenant.slug
      )}`;
      return NextResponse.json({
        ok: true,
        filename: fileKey,
        imageUrl: publicUrl,
        im: publicUrl,
        ims: "web",
      });
    }

    if (postAction === "import_web_image") {
      const imageUrl = String(payload.imageUrl || "").trim();
      const fallbackUrl = String(payload.fallbackUrl || "").trim();
      const downloaded = await downloadRemoteProductImage(imageUrl, fallbackUrl);
      if (!downloaded) {
        return NextResponse.json(
          { ok: false, message: "No se pudo descargar la imagen remota" },
          { status: 422 }
        );
      }
      const fileKey = `prod_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}.${downloaded.ext}`;

      await putTenantMediaInDb(tenant, {
        media_key: fileKey,
        category: "products",
        mime_type: downloaded.mimeType,
        data_b64: downloaded.base64,
      });

      const publicUrl = `/sistema/assets/products/${fileKey}?tenant=${encodeURIComponent(
        tenant.slug
      )}`;
      return NextResponse.json({
        ok: true,
        filename: fileKey,
        imageUrl: publicUrl,
        im: publicUrl,
        ims: "web",
      });
    }

    if (postAction === "compact_deltas") {
      const [docRes, pendingStockEvents, existingDeltas] = await Promise.all([
        getTenantDoc<AnyObj>(tenant, "catalog_db", fallback),
        listPendingPosEvents(tenant, "catalog"),
        listCatalogDeltas(tenant),
      ]);
      const maxStockEvId = pendingStockEvents.reduce(
        (mx, ev) => Math.max(mx, Number(ev.id || 0)),
        0
      );
      const maxExistingDeltaRev = existingDeltas.reduce(
        (mx, d) => Math.max(mx, Number(d.rev || 0)),
        0
      );
      if (existingDeltas.length === 0 && pendingStockEvents.length === 0) {
        return NextResponse.json({
          ok: true,
          rev: docRes.rev,
          compactedDeltas: 0,
          compactedPosEvents: 0,
          alreadyClean: true,
        });
      }
      const merged = applyPendingStockDeltas(
        applyCatalogDeltas(docRes.payload, existingDeltas),
        pendingStockEvents,
        false,
        existingDeltas
      );
      const compacted = await compactMergedCatalogSnapshot(
        tenant,
        merged,
        maxExistingDeltaRev,
        maxStockEvId,
        actor,
        "compact_catalog_deltas",
        true
      );
      return NextResponse.json({
        ok: true,
        rev: compacted.rev,
        compactedDeltas: compacted.compactedDeltas,
        compactedPosEvents: compacted.compactedPosEvents,
        totalArticulos: Array.isArray(merged.articulos) ? merged.articulos.length : 0,
      });
    }

    // Fast-path O(1) en tabla erp_catalog_deltas (~500 bytes, <50ms, cero RAM en Postgres)
    // SOLO para edición de artículos existentes (isNew = false y id > 0).
    // Las altas nuevas (isNew = true o id <= 0) pasan siempre por asignación autoritativa de ID/código
    // en servidor para evitar colisiones/sobrescrituras entre operadores concurrentes (CRM-0014).
    if (postAction === "save_article" || postAction === "") {
      const artIn = (payload.article || payload.articulo || payload) as AnyObj;
      const isNewReq = Boolean(payload.isNew || artIn.isNew);
      const rawCode = String(artIn.c ?? artIn.codigo ?? "").trim();
      const rawName = normalizeProductUnitsForTenant(
        tenant,
        String(artIn.n ?? artIn.nombre ?? "")
          .trim()
          .toUpperCase()
      );
      if (!rawCode || !rawName) {
        return NextResponse.json(
          { ok: false, message: "Código y Nombre son obligatorios" },
          { status: 400 }
        );
      }
      let id = isNewReq ? 0 : Number(artIn.id || 0);
      let code5 = /^\d+$/.test(rawCode) ? rawCode.padStart(5, "0") : rawCode;
      let codeReassignedFrom = "";
      if (isNewReq || id <= 0) {
        const allocated = await allocNewCatalogArticleInDb(tenant, code5);
        if (allocated && allocated.id > 0) {
          id = allocated.id;
          code5 = allocated.c;
          codeReassignedFrom = allocated.codeReassignedFrom;
        }
      }
      if (id > 0) {
        const resolvedImg = await offloadInlineArticleImage(
          tenant,
          artIn.im ?? "",
          artIn.ims
        );
        const directArticle: AnyObj = {
          ...artIn,
          id,
          c: code5,
          n: rawName,
          r: Number(artIn.r ?? 3),
          mk: Number(artIn.mk ?? 0),
          p: Number(artIn.p ?? 0),
          pr: Array.isArray(artIn.pr) ? artIn.pr : [],
          bc: Array.isArray(artIn.bc) ? artIn.bc : [],
          bl: Number(artIn.bl ?? 0),
          fr: Number(artIn.fr ?? 0),
          iv: Number(artIn.iv ?? 5),
          iva: Number.isFinite(Number(artIn.iva)) ? Number(artIn.iva) : 21,
          cn: round2(artIn.cn ?? 0),
          cfn: round2(artIn.cfn ?? 0),
          cp: Number(artIn.cp ?? 0),
          ucp: Number(artIn.ucp ?? 0),
          pg: Math.max(0, Number(artIn.pg ?? 0)),
          m1: round2(artIn.m1 ?? 0),
          m2: round2(artIn.m2 ?? 0),
          p1n: round2(artIn.p1n ?? 0),
          p1f: round2(artIn.p1f ?? 0),
          p2n: round2(artIn.p2n ?? 0),
          p2f: round2(artIn.p2f ?? 0),
          si: roundStockByFr(artIn.sf ?? artIn.si ?? 0, artIn.fr ?? 0),
          sc: 0,
          sf: roundStockByFr(artIn.sf ?? 0, artIn.fr ?? 0),
          sm: roundStockByFr(artIn.sm ?? 6, artIn.fr ?? 0),
          cw: artIn.cw !== undefined ? Number(artIn.cw ? 1 : 0) : 1,
          cfid: artIn.cfid !== undefined ? (Number(artIn.cfid) === 1 || artIn.cfid === true ? 1 : 0) : 0,
          pfid: Math.max(0, Math.round(Number(artIn.pfid ?? artIn.ptsCanje ?? 0))),
          ptsCanje: Math.max(0, Math.round(Number(artIn.pfid ?? artIn.ptsCanje ?? 0))),
          pfidManual: Number(artIn.pfidManual) === 1 || artIn.pfidManual === true ? 1 : 0,
          im: resolvedImg.im,
          ims: resolvedImg.ims,
        };
        delete directArticle.isNew;
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [directArticle],
          actor,
          action: "save_article",
        });
        after(async () => {
          const { triggerMercadoLibreAutoSyncForArtIds } = await import(
            "../mercadolibre-service"
          );
          await triggerMercadoLibreAutoSyncForArtIds(tenant, [directArticle.id], actor);
        });
        return NextResponse.json({
          ok: true,
          rev: saved.rev,
          article: directArticle,
          ...(codeReassignedFrom ? { codeReassignedFrom } : {}),
        });
      }
    }

    if (postAction === "delete") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      if (id === 4407) {
        return NextResponse.json(
          { ok: false, message: "El Artículo Genérico 00020 no puede eliminarse." },
          { status: 400 }
        );
      }
      if (id > 0) {
        const saved = payload.hard
          ? await upsertCatalogDeltas(tenant, {
              deleteIds: [id],
              actor,
              action: "delete_article",
            })
          : await upsertCatalogDeltas(tenant, {
              upserts: [{ id, bl: 1, fb: new Date().toLocaleDateString("es-AR") }],
              actor,
              action: "delete_article",
            });
        return NextResponse.json({ ok: true, rev: saved.rev, id });
      }
    }

    if (postAction === "update_article_stock_minimo") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      if (id > 0) {
        const sm = round2(payload.sm ?? payload.stockMinimo ?? 0);
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [{ id, sm }],
          actor,
          action: "update_sm",
        });
        return NextResponse.json({ ok: true, rev: saved.rev, article: { id, sm } });
      }
    }

    if (postAction === "toggle_envase_retornable") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      if (id > 0) {
        const env = payload.env ? 1 : 0;
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [{ id, env, idEnvase: env === 1 ? 7860 : 0 }],
          actor,
          action: "toggle_envase",
        });
        return NextResponse.json({ ok: true, rev: saved.rev, article: { id, env } });
      }
    }

    if (postAction === "update_article_canje") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      if (id > 0) {
        const cfid = payload.cfid ? 1 : 0;
        const patch: AnyObj = { id, cfid };
        const rawPts = payload.pfid ?? payload.ptsCanje;
        if (rawPts !== undefined && rawPts !== null && Number(rawPts) > 0) {
          const pts = Math.max(1, Math.round(Number(rawPts)));
          patch.pfid = pts;
          patch.ptsCanje = pts;
        }
        if (payload.pfidManual !== undefined) {
          patch.pfidManual = Number(payload.pfidManual) === 1 || payload.pfidManual === true ? 1 : 0;
        }
        if (payload.ffid !== undefined) {
          patch.ffid = payload.ffid === null ? null : round2(payload.ffid);
        }
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [patch],
          actor,
          action: "update_article_canje",
        });
        return NextResponse.json({ ok: true, rev: saved.rev, article: patch });
      }
    }

    if (postAction === "set_fidelizacion_catalog_config") {
      const nextCfg = payload.config ?? payload.fidelizacionCatalogConfig ?? {
        factorCanje: Number(payload.factorCanje || 1.12),
        mostrarEnCatalogo: payload.mostrarEnCatalogo === "todos" ? "todos" : "solo_stock",
        ...(Array.isArray(payload.reglasRubros) ? { reglasRubros: payload.reglasRubros } : {}),
        updatedAt: new Date().toISOString(),
      };
      const saved = await upsertCatalogDeltas(tenant, {
        upserts: [{ id: CATALOG_META_DELTA_ID, fidelizacionCatalogConfig: nextCfg }],
        actor,
        action: "set_fidelizacion_catalog_config",
      });
      return NextResponse.json({
        ok: true,
        rev: saved.rev,
        fidelizacionCatalogConfig: nextCfg,
      });
    }

    // Fast-paths O(1) de metadatos: cero lectura y cero escritura del blob catalog_db (11.6 MB)
    if (postAction === "save_fp_supplier_config") {
      const provId = String(payload.proveedorId || payload.id || "").trim();
      const cfg = payload.config || payload;
      if (provId) {
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [{ id: CATALOG_FP_SUPPLIER_CONFIGS_DELTA_ID, [provId]: cfg }],
          actor,
          action: "save_fp_supplier_config",
        });
        return NextResponse.json({ ok: true, rev: saved.rev, config: cfg });
      }
    }

    if (postAction === "save_price_configs") {
      if (Array.isArray(payload.configuracionesPrecios)) {
        const saved = await upsertCatalogDeltas(tenant, {
          upserts: [
            {
              id: CATALOG_META_DELTA_ID,
              configuracionesPrecios: payload.configuracionesPrecios,
            },
          ],
          actor,
          action: "save_price_configs",
        });
        return NextResponse.json({
          ok: true,
          rev: saved.rev,
          configuracionesPrecios: payload.configuracionesPrecios,
        });
      }
    }

    if (postAction === "save_price_groups") {
      const rawGroups = Array.isArray(payload.gruposPrecios) ? payload.gruposPrecios : null;
      if (rawGroups) {
        const cleanGroups = rawGroups
          .filter((g: AnyObj) => g && Number(g.id) > 0 && String(g.nombre || "").trim())
          .map((g: AnyObj) => ({
            id: Math.round(Number(g.id)),
            nombre: String(g.nombre || "").trim().toUpperCase(),
            updatedAt: String(g.updatedAt || new Date().toISOString()),
          }));
        const metaUpsert: AnyObj = {
          id: CATALOG_META_DELTA_ID,
          gruposPrecios: cleanGroups,
        };
        if (payload.gondolaQueue !== undefined) {
          metaUpsert.gondolaQueue = payload.gondolaQueue;
        }
        const upserts: AnyObj[] = [metaUpsert];
        const priceChangedIds: number[] = [];
        const rawArts = Array.isArray(payload.articles) ? payload.articles : [];
        for (const it of rawArts) {
          if (!it || typeof it !== "object") continue;
          const aid = Number(it.id || it.artId || 0);
          if (!Number.isFinite(aid) || aid <= 0) continue;
          const patch: AnyObj = { id: aid };
          if (it.pg !== undefined) patch.pg = Math.max(0, Math.round(Number(it.pg || 0)));
          let touchedPrice = false;
          if (it.cn !== undefined) { patch.cn = round2(it.cn); touchedPrice = true; }
          if (it.cfn !== undefined) { patch.cfn = round2(it.cfn); touchedPrice = true; }
          if (it.ucp !== undefined) patch.ucp = Number(it.ucp || 0) === 1 ? 1 : 0;
          if (it.cp !== undefined) patch.cp = Math.max(0, Math.round(Number(it.cp || 0)));
          if (it.m1 !== undefined) { patch.m1 = round2(it.m1); touchedPrice = true; }
          if (it.m2 !== undefined) { patch.m2 = round2(it.m2); touchedPrice = true; }
          if (it.p1n !== undefined) { patch.p1n = round2(it.p1n); touchedPrice = true; }
          if (it.p1f !== undefined) { patch.p1f = round2(it.p1f); touchedPrice = true; }
          if (it.p2n !== undefined) { patch.p2n = round2(it.p2n); touchedPrice = true; }
          if (it.p2f !== undefined) { patch.p2f = round2(it.p2f); touchedPrice = true; }
          if (it.iv !== undefined) patch.iv = Number(it.iv);
          if (it.iva !== undefined) patch.iva = Number(it.iva);
          if (it.pfid !== undefined) patch.pfid = Math.max(1, Math.round(Number(it.pfid)));
          if (it.fup !== undefined) patch.fup = String(it.fup || "");
          upserts.push(patch);
          if (touchedPrice) priceChangedIds.push(aid);
        }
        const saved = await upsertCatalogDeltas(tenant, {
          upserts,
          actor,
          action: "save_price_groups",
        });
        if (priceChangedIds.length > 0) {
          after(async () => {
            const { triggerMercadoLibreAutoSyncForArtIds } = await import(
              "../mercadolibre-service"
            );
            await triggerMercadoLibreAutoSyncForArtIds(tenant, priceChangedIds, actor);
          });
        }
        return NextResponse.json({
          ok: true,
          rev: saved.rev,
          gruposPrecios: cleanGroups,
          updatedArticles: upserts.length - 1,
        });
      }
    }

    if (postAction === "save_gondola_queue") {
      const queue = payload.gondolaQueue ?? [];
      const saved = await upsertCatalogDeltas(tenant, {
        upserts: [{ id: CATALOG_META_DELTA_ID, gondolaQueue: queue }],
        actor,
        action: "save_gondola_queue",
      });
      return NextResponse.json({ ok: true, rev: saved.rev, gondolaQueue: queue });
    }

    if (postAction === "set_carrito_web_stock_mode") {
      const nextMode =
        payload.mode === "todos_sin_stock" ? "todos_sin_stock" : "solo_con_stock";
      const saved = await upsertCatalogDeltas(tenant, {
        upserts: [{ id: CATALOG_META_DELTA_ID, carritoWebStockMode: nextMode }],
        actor,
        action: "set_carrito_web_stock_mode",
      });
      return NextResponse.json({
        ok: true,
        rev: saved.rev,
        carritoWebStockMode: nextMode,
      });
    }

    // Fast-path O(1) (<30 ms) para corrección puntual/lote explícito de Stock Negativo sin descargar 8.4 MB de catalog_db
    if (postAction === "bulk_fix_negative_stock") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (items.length > 0) {
        const fastUpserts: AnyObj[] = [];
        const changedIds: number[] = [];
        for (const it of items) {
          if (!it || typeof it !== "object") continue;
          const aid = Number(it.id || it.artId || 0);
          if (!Number.isFinite(aid) || aid <= 0) continue;
          fastUpserts.push({ id: aid, sf: round3(it.sf ?? 0) });
          changedIds.push(aid);
        }
        if (fastUpserts.length > 0) {
          const saved = await upsertCatalogDeltas(tenant, {
            upserts: fastUpserts,
            actor,
            action: "bulk_fix_negative_stock",
          });
          after(async () => {
            const { triggerMercadoLibreAutoSyncForArtIds } = await import(
              "../mercadolibre-service"
            );
            await triggerMercadoLibreAutoSyncForArtIds(tenant, changedIds, actor);
          });
          return NextResponse.json({
            ok: true,
            rev: saved.rev,
            fixed: fastUpserts.length,
          });
        }
      }
    }

    const [docRes, pendingStockEvents, existingDeltas] = await Promise.all([
      getTenantDoc<AnyObj>(tenant, "catalog_db", fallback, {
        bypassTrustWindow: true,
      }),
      listPendingPosEvents(tenant, "catalog"),
      listCatalogDeltas(tenant),
    ]);
    const withExistingDeltas = applyCatalogDeltas(docRes.payload, existingDeltas);
    const db = applyPendingStockDeltas(withExistingDeltas, pendingStockEvents, false, existingDeltas);
    if (!Array.isArray(db.articulos)) db.articulos = [];
    if (!Array.isArray(db.rubros)) db.rubros = [];
    if (!Array.isArray(db.marcas)) db.marcas = [];
    if (!Array.isArray(db.configuracionesPrecios)) db.configuracionesPrecios = [];

    const buildCatalogMeta = (actionTag: string) => {
      db.updatedAt = new Date().toISOString();
      db.totalArticulos = db.articulos.length;
      db.totalActivos = db.articulos.filter((a: AnyObj) => !a.bl).length;
      db.totalCarritoWeb = db.articulos.filter(
        (a: AnyObj) => !a.bl && Number(a.cw ?? 1) === 1
      ).length;
      db.lastModifiedBy = actor;
      db.lastAction = actionTag;
      return {
        updatedAt: db.updatedAt,
        totalArticulos: db.totalArticulos,
        totalActivos: db.totalActivos,
        totalCarritoWeb: db.totalCarritoWeb,
        lastModifiedBy: db.lastModifiedBy,
        lastAction: db.lastAction,
      };
    };

    const saveArticlesAndReply = async (
      actionTag: string,
      responseObj: AnyObj,
      opts: {
        upserts?: AnyObj[];
        deleteIds?: Array<number | string>;
        extraMeta?: Record<string, unknown>;
      }
    ) => {
      buildCatalogMeta(actionTag);
      const upsertMap = new Map<string, AnyObj>();
      for (const u of opts.upserts || []) {
        if (u && u.id !== undefined) upsertMap.set(String(u.id), u);
      }
      const extraUpserts: AnyObj[] = [];
      if (opts.extraMeta && Object.keys(opts.extraMeta).length > 0) {
        const metaWithoutFp: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(opts.extraMeta)) {
          if (k === "fpSupplierConfigEntry" && v && typeof v === "object") {
            const entry = v as { provId?: string; config?: unknown };
            if (entry.provId) {
              extraUpserts.push({
                id: CATALOG_FP_SUPPLIER_CONFIGS_DELTA_ID,
                [entry.provId]: entry.config,
              });
            }
          } else {
            metaWithoutFp[k] = v;
          }
        }
        if (Object.keys(metaWithoutFp).length > 0) {
          extraUpserts.push({ id: CATALOG_META_DELTA_ID, ...metaWithoutFp });
        }
      }
      const saved = await upsertCatalogDeltas(tenant, {
        upserts: [...Array.from(upsertMap.values()), ...extraUpserts],
        deleteIds: opts.deleteIds || [],
        actor,
        action: actionTag,
      });
      const mlChangedArtIds = Array.from(upsertMap.values())
        .map((a) => Number(a?.id || 0))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (mlChangedArtIds.length > 0) {
        after(async () => {
          const { triggerMercadoLibreAutoSyncForArtIds } = await import(
            "../mercadolibre-service"
          );
          await triggerMercadoLibreAutoSyncForArtIds(tenant, mlChangedArtIds, actor);
        });
      }
      if (
        pendingStockEvents.length >= AUTO_COMPACT_POS_THRESHOLD ||
        existingDeltas.length + upsertMap.size >= AUTO_COMPACT_DELTA_THRESHOLD
      ) {
        after(async () => {
          await compactCatalogInDb(tenant, {
            actor: "system",
            action: "post_auto_compact",
          }).catch(() => null);
        });
      }
      return NextResponse.json({ ok: true, rev: saved.rev, ...responseObj });
    };

    const saveMetaKeysAndReply = async (
      actionTag: string,
      responseObj: AnyObj,
      keysPatch: Record<string, unknown>
    ) => {
      const existingMetaRow = existingDeltas.find(
        (d) =>
          Number(d?.art_id) === CATALOG_META_DELTA_ID &&
          !d.deleted &&
          d.article &&
          typeof d.article === "object"
      );
      const mergedMeta: Record<string, unknown> = {
        ...(existingMetaRow?.article || {}),
        ...keysPatch,
        id: CATALOG_META_DELTA_ID,
      };
      const saved = await upsertCatalogDeltas(tenant, {
        upserts: [mergedMeta],
        actor,
        action: actionTag,
      });
      return NextResponse.json({ ok: true, rev: saved.rev, ...responseObj });
    };

    if (postAction === "save_article" || postAction === "") {
      const artIn = (payload.article || payload.articulo || payload) as AnyObj;
      const isNewReq = Boolean(payload.isNew || artIn.isNew) || Number(artIn.id || 0) <= 0;
      const rawCode = String(artIn.c ?? artIn.codigo ?? "").trim();
      const rawName = normalizeProductUnitsForTenant(
        tenant,
        String(artIn.n ?? artIn.nombre ?? "")
          .trim()
          .toUpperCase()
      );
      if (!rawCode || !rawName) {
        return NextResponse.json(
          { ok: false, message: "Código y Nombre son obligatorios" },
          { status: 400 }
        );
      }

      let id = isNewReq ? 0 : Number(artIn.id || 0);
      const requestedCode5 = /^\d+$/.test(rawCode) ? rawCode.padStart(5, "0") : rawCode;
      let code5 = requestedCode5;
      let codeReassignedFrom = "";
      let idx = isNewReq
        ? -1
        : db.articulos.findIndex((a: AnyObj) => id > 0 && Number(a.id) === id);

      if (isNewReq || id <= 0) {
        const maxIdInDb = db.articulos.reduce(
          (mx: number, a: AnyObj) =>
            Number(a.id) !== 4407 && Number(a.id) > mx ? Number(a.id) : mx,
          0
        );
        const maxIdInDeltas = existingDeltas.reduce((mx: number, d) => {
          const aid = Number(d?.art_id || 0);
          return aid > 0 && aid !== 4407 && aid > mx ? aid : mx;
        }, 0);
        id = Math.max(maxIdInDb, maxIdInDeltas) + 1;

        // Si otro operador tomó simultáneamente el mismo código libre, asignar automáticamente el siguiente código disponible
        const usedCodes = new Set<string>(
          db.articulos
            .map((a: AnyObj) => String(a?.c || "").trim())
            .filter(Boolean)
        );
        if (usedCodes.has(code5)) {
          const startNum = /^\d+$/.test(code5) ? Math.max(1, parseInt(code5, 10)) : 1;
          let candidate = "";
          for (let n = startNum; n <= 99999; n++) {
            const cStr = String(n).padStart(5, "0");
            if (!usedCodes.has(cStr)) {
              candidate = cStr;
              break;
            }
          }
          if (!candidate) {
            for (let n = 1; n < startNum; n++) {
              const cStr = String(n).padStart(5, "0");
              if (!usedCodes.has(cStr)) {
                candidate = cStr;
                break;
              }
            }
          }
          if (candidate) {
            codeReassignedFrom = code5;
            code5 = candidate;
          }
        }
        idx = -1;
      }

      const prev = idx >= 0 ? db.articulos[idx] : {};
      const resolvedSlowImg = await offloadInlineArticleImage(
        tenant,
        artIn.im ?? prev.im ?? "",
        artIn.ims ?? prev.ims
      );
      const merged: AnyObj = {
        ...prev,
        ...artIn,
        id,
        c: code5,
        n: rawName,
        r: Number(artIn.r ?? prev.r ?? 3),
        mk: Number(artIn.mk ?? prev.mk ?? 0),
        p: Number(artIn.p ?? prev.p ?? 0),
        pr: Array.isArray(artIn.pr) ? artIn.pr : prev.pr || [],
        bc: Array.isArray(artIn.bc) ? artIn.bc : prev.bc || [],
        bl: Number(artIn.bl ?? prev.bl ?? 0),
        fr: Number(artIn.fr ?? prev.fr ?? 0),
        iv: Number(artIn.iv ?? prev.iv ?? 5),
        iva: Number.isFinite(Number(artIn.iva))
          ? Number(artIn.iva)
          : Number(prev.iva ?? 21),
        cn: round2(artIn.cn ?? prev.cn ?? 0),
        cfn: round2(artIn.cfn ?? prev.cfn ?? 0),
        cp: Number(artIn.cp ?? prev.cp ?? 0),
        ucp: Number(artIn.ucp ?? prev.ucp ?? 0),
        pg: Math.max(0, Number(artIn.pg ?? prev.pg ?? 0)),
        m1: round2(artIn.m1 ?? prev.m1 ?? 0),
        m2: round2(artIn.m2 ?? prev.m2 ?? 0),
        p1n: round2(artIn.p1n ?? prev.p1n ?? 0),
        p1f: round2(artIn.p1f ?? prev.p1f ?? 0),
        p2n: round2(artIn.p2n ?? prev.p2n ?? 0),
        p2f: round2(artIn.p2f ?? prev.p2f ?? 0),
        si: roundStockByFr(artIn.sf ?? prev.sf ?? prev.si ?? 0, artIn.fr ?? prev.fr ?? 0),
        sc: 0,
        sf: roundStockByFr(artIn.sf ?? prev.sf ?? 0, artIn.fr ?? prev.fr ?? 0),
        sm: roundStockByFr(artIn.sm ?? prev.sm ?? 6, artIn.fr ?? prev.fr ?? 0),
        cw: artIn.cw !== undefined ? Number(artIn.cw ? 1 : 0) : Number(prev.cw ?? 1),
        cfid:
          artIn.cfid !== undefined
            ? Number(artIn.cfid) === 1 || artIn.cfid === true
              ? 1
              : 0
            : Number(prev.cfid ?? 0),
        pfid: Math.max(0, Math.round(Number(artIn.pfid ?? artIn.ptsCanje ?? prev.pfid ?? 0))),
        ptsCanje: Math.max(
          0,
          Math.round(Number(artIn.pfid ?? artIn.ptsCanje ?? prev.ptsCanje ?? prev.pfid ?? 0))
        ),
        pfidManual:
          artIn.pfidManual !== undefined
            ? Number(artIn.pfidManual) === 1 || artIn.pfidManual === true
              ? 1
              : 0
            : Number(prev.pfidManual ?? 0),
        im: resolvedSlowImg.im,
        ims: resolvedSlowImg.ims,
      };
      delete merged.isNew;

      if (idx >= 0) {
        db.articulos[idx] = merged;
      } else {
        db.articulos.push(merged);
      }
      return saveArticlesAndReply(
        "save_article",
        {
          article: merged,
          ...(codeReassignedFrom ? { codeReassignedFrom } : {}),
        },
        { upserts: [merged] }
      );
    }

    if (postAction === "delete") {
      const id = Number(payload.id || 0);
      if (id === 4407) {
        return NextResponse.json(
          { ok: false, message: "El Artículo Genérico 00020 no puede eliminarse." },
          { status: 400 }
        );
      }
      const idx = db.articulos.findIndex((a: AnyObj) => Number(a.id) === id);
      if (idx < 0) {
        return NextResponse.json(
          { ok: false, message: "Artículo no encontrado" },
          { status: 404 }
        );
      }
      if (payload.hard) {
        db.articulos.splice(idx, 1);
        return saveArticlesAndReply("delete_article", { id }, { deleteIds: [id] });
      }
      db.articulos[idx].bl = 1;
      db.articulos[idx].fb = new Date().toLocaleDateString("es-AR");
      return saveArticlesAndReply("delete_article", { id }, { upserts: [db.articulos[idx]] });
    }

    if (postAction === "update_article_stock_minimo") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      const sm = round2(payload.sm ?? payload.stockMinimo ?? 0);
      const art = db.articulos.find((a: AnyObj) => Number(a.id) === id);
      if (!art) {
        return NextResponse.json(
          { ok: false, message: "Artículo no encontrado" },
          { status: 404 }
        );
      }
      art.sm = sm;
      return saveArticlesAndReply("update_sm", { article: art }, { upserts: [art] });
    }

    if (postAction === "toggle_envase_retornable") {
      const id = Number(payload.id || payload.artId || payload.articleId || 0);
      const art = db.articulos.find((a: AnyObj) => Number(a.id) === id);
      if (!art) {
        return NextResponse.json(
          { ok: false, message: "Artículo no encontrado" },
          { status: 404 }
        );
      }
      art.env = payload.env ? 1 : 0;
      return saveArticlesAndReply("toggle_envase", { article: art }, { upserts: [art] });
    }

    if (postAction === "save_fp_supplier_config") {
      const provId = String(payload.proveedorId || payload.id || "");
      if (!db.fpSupplierConfigs || typeof db.fpSupplierConfigs !== "object") {
        db.fpSupplierConfigs = {};
      }
      db.fpSupplierConfigs[provId] = payload.config || payload;
      return saveMetaKeysAndReply(
        "save_fp_supplier_config",
        { config: db.fpSupplierConfigs[provId] },
        { fpSupplierConfigs: db.fpSupplierConfigs }
      );
    }

    if (postAction === "bulk_update_from_invoice") {
      const onlyStock = Boolean(payload.onlyStock);
      const items = Array.isArray(payload.articles)
        ? payload.articles
        : Array.isArray(payload.items)
          ? payload.items
          : [];
      let updatedCount = 0;
      const skippedIds: number[] = [];
      const modifiedArts: AnyObj[] = [];
      let nextAllocId =
        Math.max(
          db.articulos.reduce(
            (mx: number, a: AnyObj) =>
              Number(a.id) !== 4407 && Number(a.id) > mx ? Number(a.id) : mx,
            0
          ),
          existingDeltas.reduce((mx: number, d) => {
            const aid = Number(d?.art_id || 0);
            return aid > 0 && aid !== 4407 && aid > mx ? aid : mx;
          }, 0)
        ) + 1;

      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const id = Number(it.id || it.artId || 0);
        const itCode = String(it.c ?? it.codigo ?? "").trim();
        const itCode5 = /^\d+$/.test(itCode) ? itCode.padStart(5, "0") : itCode;
        let art =
          (id > 0 ? db.articulos.find((a: AnyObj) => Number(a.id) === id) : null) ||
          (itCode5 ? db.articulos.find((a: AnyObj) => String(a.c || "").trim() === itCode5) : null);

        if (!art) {
          const itName = normalizeProductUnitsForTenant(
            tenant,
            String(it.n ?? it.nombre ?? "").trim().toUpperCase()
          );
          if (!onlyStock && itCode5 && itName) {
            const assignedId = id > 0 ? id : nextAllocId++;
            art = {
              ...it,
              id: assignedId,
              c: itCode5,
              n: itName,
              r: Number(it.r ?? 3),
              mk: Number(it.mk ?? 0),
              p: Number(it.p ?? 0),
              pr: Array.isArray(it.pr) ? it.pr : [],
              bc: Array.isArray(it.bc) ? it.bc : [],
              bl: Number(it.bl ?? 0),
              fr: Number(it.fr ?? 0),
              iv: Number(it.iv ?? 5),
              iva: Number.isFinite(Number(it.iva)) ? Number(it.iva) : 21,
              cn: round2(it.cn ?? 0),
              cfn: round2(it.cfn ?? 0),
              cp: Number(it.cp ?? 0),
              ucp: Number(it.ucp ?? 0),
              m1: round2(it.m1 ?? 0),
              m2: round2(it.m2 ?? 0),
              p1n: round2(it.p1n ?? 0),
              p1f: round2(it.p1f ?? 0),
              p2n: round2(it.p2n ?? 0),
              p2f: round2(it.p2f ?? 0),
              si: round3(it.si ?? it.sf ?? 0),
              sc: round3(it.sc ?? 0),
              sf: round3(it.sf ?? 0),
              sm: round2(it.sm ?? 6),
              cw: it.cw !== undefined ? Number(it.cw ? 1 : 0) : 1,
            };
            db.articulos.push(art);
            modifiedArts.push(art);
            updatedCount++;
            continue;
          }
          if (id > 0) skippedIds.push(id);
          continue;
        }
        if (it.addStock !== undefined) {
          art.sc = round3(Number(art.sc || 0) + Number(it.addStock || 0));
          art.sf = round3(Number(art.sf || 0) + Number(it.addStock || 0));
        } else {
          if (it.sc !== undefined) art.sc = round3(it.sc);
          if (it.sf !== undefined) art.sf = round3(it.sf);
        }
        if (!onlyStock) {
          if (it.cn !== undefined) art.cn = round2(it.cn);
          if (it.cfn !== undefined) art.cfn = round2(it.cfn);
          if (it.p1n !== undefined) art.p1n = round2(it.p1n);
          if (it.p1f !== undefined) art.p1f = round2(it.p1f);
          if (it.p2n !== undefined) art.p2n = round2(it.p2n);
          if (it.p2f !== undefined) art.p2f = round2(it.p2f);
          if (it.iv !== undefined) art.iv = Number(it.iv);
          if (it.iva !== undefined) art.iva = Number(it.iva);
          if (it.m1 !== undefined) art.m1 = round2(it.m1);
          if (it.m2 !== undefined) art.m2 = round2(it.m2);
          if (it.ucp !== undefined) art.ucp = Number(it.ucp || 0) === 1 ? 1 : 0;
          if (it.cp !== undefined) art.cp = Math.max(0, Math.round(Number(it.cp || 0)));
          if (it.pfid !== undefined) art.pfid = Math.max(1, Math.round(Number(it.pfid)));
          if (it.fup !== undefined) art.fup = String(it.fup || "");
        }
        if (it.pg !== undefined) art.pg = Math.max(0, Math.round(Number(it.pg || 0)));
        if (Array.isArray(it.pr)) art.pr = it.pr;
        if (it.cf !== undefined) art.cf = String(it.cf || "");
        if (it.p !== undefined) art.p = Number(it.p);
        modifiedArts.push(art);
        updatedCount++;
      }
      const extraMeta: Record<string, unknown> = {};
      if (payload.supplierConfig && typeof payload.supplierConfig === "object") {
        const scProvId = String(payload.supplierConfig.proveedorId || "").trim();
        if (scProvId) {
          extraMeta.fpSupplierConfigEntry = {
            provId: scProvId,
            config: payload.supplierConfig,
          };
        }
      }
      return saveArticlesAndReply(
        "bulk_update_from_invoice",
        { updatedCount, ...(skippedIds.length > 0 ? { skippedIds } : {}) },
        { upserts: modifiedArts, extraMeta }
      );
    }

    if (postAction === "bulk_fix_negative_stock") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      let fixed = 0;
      const modifiedArts: AnyObj[] = [];
      if (items.length > 0) {
        for (const it of items) {
          const art = db.articulos.find(
            (a: AnyObj) => Number(a.id) === Number(it.id || it.artId)
          );
          if (art) {
            art.sf = round3(it.sf ?? 0);
            modifiedArts.push(art);
            fixed++;
          }
        }
      } else {
        for (const art of db.articulos) {
          if (Number(art.sf || 0) < 0) {
            art.sf = 0;
            modifiedArts.push(art);
            fixed++;
          }
        }
      }
      return saveArticlesAndReply(
        "bulk_fix_negative_stock",
        { fixed },
        { upserts: modifiedArts }
      );
    }

    if (postAction === "save_article_supplier_code") {
      const id = Number(payload.articleId || payload.artId || payload.id || 0);
      const provId = Number(payload.proveedorId || 0);
      const codFab = String(payload.codProveedor || payload.cf || "")
        .trim()
        .toUpperCase();
      const art = db.articulos.find((a: AnyObj) => Number(a.id) === id);
      if (!art) {
        return NextResponse.json(
          { ok: false, message: "Artículo no encontrado" },
          { status: 404 }
        );
      }
      if (!Array.isArray(art.pr)) art.pr = [];
      const existing = art.pr.find((p: AnyObj) => Number(p.p) === provId);
      if (existing) {
        if (codFab) existing.cf = codFab;
      } else if (provId > 0) {
        art.pr.push({ p: provId, cf: codFab });
      }
      if (provId > 0 && (!art.p || Number(art.p) <= 0)) {
        art.p = provId;
      }
      if (codFab && (!art.cf || (provId > 0 && Number(art.p) === provId))) {
        art.cf = codFab;
      }
      return saveArticlesAndReply("save_article_supplier_code", { article: art }, { upserts: [art] });
    }

    if (postAction === "unlink_article_supplier_code") {
      const artId = Number(payload.articleId || payload.artId || payload.id || 0);
      const provId = Number(payload.proveedorId || 0);
      const codProv = String(payload.codProveedor || payload.cf || "")
        .trim()
        .toUpperCase();
      const unlinkedIds: number[] = [];
      const modifiedArts: AnyObj[] = [];
      for (const art of db.articulos) {
        const eId = Number(art.id || 0);
        const isTargetArt = artId > 0 && eId === artId;
        const eCf = String(art.cf || "").trim().toUpperCase();
        const prList: AnyObj[] = Array.isArray(art.pr) ? art.pr : [];
        let changed = false;

        if (isTargetArt) {
          if (!codProv || eCf === codProv || (provId > 0 && Number(art.p || 0) === provId)) {
            if (art.cf) {
              art.cf = "";
              changed = true;
            }
          }
          for (const prItem of prList) {
            const prCf = String(prItem.cf || "").trim().toUpperCase();
            const prP = Number(prItem.p || 0);
            if ((codProv && prCf === codProv) || (provId > 0 && prP === provId)) {
              if (prItem.cf) {
                prItem.cf = "";
                changed = true;
              }
            }
          }
        } else if (codProv) {
          if (eCf === codProv && (provId <= 0 || Number(art.p || 0) === provId)) {
            art.cf = "";
            changed = true;
          }
          for (const prItem of prList) {
            const prCf = String(prItem.cf || "").trim().toUpperCase();
            const prP = Number(prItem.p || 0);
            if (prCf === codProv && (provId <= 0 || prP === provId)) {
              prItem.cf = "";
              changed = true;
            }
          }
        }
        if (changed) {
          art.pr = prList;
          unlinkedIds.push(eId);
          modifiedArts.push(art);
        }
      }
      return saveArticlesAndReply(
        "unlink_article_supplier_code",
        { unlinkedIds },
        { upserts: modifiedArts }
      );
    }

    if (postAction === "create_rubro" || postAction === "save_rubro") {
      const src = (
        payload.rubro && typeof payload.rubro === "object" ? payload.rubro : payload
      ) as AnyObj;
      const nombre = String(src.nombre ?? payload.nombre ?? "")
        .trim()
        .toUpperCase();
      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "El nombre del rubro es obligatorio." },
          { status: 400 }
        );
      }
      const id = Number(src.id ?? payload.id ?? 0);
      const rawCod = src.codigo ?? payload.codigo;
      const hasCod = rawCod !== undefined && rawCod !== null && String(rawCod).trim() !== "";
      const parseCodigo = (fallbackNum: number): number | string => {
        if (!hasCod) return fallbackNum;
        const s = String(rawCod).trim().toUpperCase();
        return /^\d+$/.test(s) ? Number(s) : s;
      };
      const isBaja = Number(src.bl ?? payload.bl ?? 0) === 1 ? 1 : 0;
      if (id > 0) {
        const found = db.rubros.find((r: AnyObj) => Number(r.id) === id);
        if (found) {
          found.nombre = nombre;
          if (hasCod) found.codigo = parseCodigo(Number(found.codigo || found.id));
          found.bl = isBaja;
          if (isBaja === 1) {
            found.fb = src.fb || payload.fb || new Date().toLocaleDateString("es-AR");
          } else {
            delete found.fb;
          }
          return saveMetaKeysAndReply("save_rubro", { rubro: found }, { rubros: db.rubros });
        }
      }
      const dup = db.rubros.find(
        (r: AnyObj) => String(r.nombre || "").trim().toUpperCase() === nombre
      );
      if (dup) {
        dup.bl = 0;
        delete dup.fb;
        return saveMetaKeysAndReply(
          "reactivate_rubro",
          { rubro: dup, alreadyExists: true },
          { rubros: db.rubros }
        );
      }
      const maxId = db.rubros.reduce(
        (m: number, r: AnyObj) => Math.max(m, Number(r.id || 0)),
        3
      );
      const maxCod = db.rubros.reduce(
        (m: number, r: AnyObj) => Math.max(m, Number(r.codigo || 0) || 0),
        1
      );
      const newRubro = {
        id: maxId + 1,
        codigo: parseCodigo(maxCod + 1),
        nombre,
        bl: 0,
      };
      db.rubros.push(newRubro);
      return saveMetaKeysAndReply("create_rubro", { rubro: newRubro }, { rubros: db.rubros });
    }

    if (postAction === "delete_rubro") {
      const id = Number(payload.id || 0);
      db.rubros = db.rubros.filter((r: AnyObj) => Number(r.id) !== id);
      return saveMetaKeysAndReply("delete_rubro", { deleted: true, id }, { rubros: db.rubros });
    }

    if (postAction === "create_marca" || postAction === "save_marca") {
      const src = (
        payload.marca && typeof payload.marca === "object" ? payload.marca : payload
      ) as AnyObj;
      const nombre = String(src.nombre ?? payload.nombre ?? "")
        .trim()
        .toUpperCase();
      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "El nombre de la marca es obligatorio." },
          { status: 400 }
        );
      }
      const id = Number(src.id ?? payload.id ?? 0);
      const rawCod = src.codigo ?? payload.codigo;
      const hasCod = rawCod !== undefined && rawCod !== null && String(rawCod).trim() !== "";
      const parseCodigo = (fallbackNum: number): number | string => {
        if (!hasCod) return fallbackNum;
        const s = String(rawCod).trim().toUpperCase();
        return /^\d+$/.test(s) ? Number(s) : s;
      };
      const isBaja = Number(src.bl ?? payload.bl ?? 0) === 1 ? 1 : 0;
      if (id > 0) {
        const found = db.marcas.find((m: AnyObj) => Number(m.id) === id);
        if (found) {
          found.nombre = nombre;
          if (hasCod) found.codigo = parseCodigo(Number(found.codigo || found.id));
          found.bl = isBaja;
          if (isBaja === 1) {
            found.fb = src.fb || payload.fb || new Date().toLocaleDateString("es-AR");
          } else {
            delete found.fb;
          }
          return saveMetaKeysAndReply("save_marca", { marca: found }, { marcas: db.marcas });
        }
      }
      const dup = db.marcas.find(
        (m: AnyObj) => String(m.nombre || "").trim().toUpperCase() === nombre
      );
      if (dup) {
        dup.bl = 0;
        delete dup.fb;
        return saveMetaKeysAndReply(
          "reactivate_marca",
          { marca: dup, alreadyExists: true },
          { marcas: db.marcas }
        );
      }
      const maxId = db.marcas.reduce(
        (mx: number, m: AnyObj) => Math.max(mx, Number(m.id || 0)),
        0
      );
      const maxCod = db.marcas.reduce(
        (mx: number, m: AnyObj) => Math.max(mx, Number(m.codigo || 0) || 0),
        maxId
      );
      const newMarca = {
        id: maxId + 1,
        codigo: parseCodigo(maxCod + 1),
        nombre,
        bl: 0,
      };
      db.marcas.push(newMarca);
      return saveMetaKeysAndReply("create_marca", { marca: newMarca }, { marcas: db.marcas });
    }

    if (postAction === "delete_marca") {
      const id = Number(payload.id || 0);
      const mode = String(payload.mode || "auto").trim().toLowerCase();
      if (id <= 0) {
        return NextResponse.json(
          { ok: false, message: "ID de marca inválido." },
          { status: 400 }
        );
      }
      const found = db.marcas.find((m: AnyObj) => Number(m.id) === id);
      if (!found) {
        return NextResponse.json(
          { ok: false, message: "Marca no encontrada." },
          { status: 404 }
        );
      }
      let linkedCount = 0;
      for (const a of db.articulos) {
        if (Number(a?.mk ?? a?.m ?? 0) === id) linkedCount++;
      }
      if (mode === "delete") {
        if (linkedCount > 0) {
          return NextResponse.json(
            {
              ok: false,
              message: `No se puede eliminar una marca que tiene productos asociados (${linkedCount}).`,
            },
            { status: 409 }
          );
        }
        db.marcas = db.marcas.filter((m: AnyObj) => Number(m.id) !== id);
        return saveMetaKeysAndReply("delete_marca", { deleted: true, id }, { marcas: db.marcas });
      }
      const currentBl = Number(found.bl) === 1 ? 1 : 0;
      if (currentBl === 0 && linkedCount > 0) {
        return NextResponse.json(
          {
            ok: false,
            message: `No se puede dar de baja una marca que tiene productos asociados (${linkedCount}).`,
          },
          { status: 409 }
        );
      }
      found.bl = currentBl === 1 ? 0 : 1;
      if (found.bl === 1) {
        found.fb = new Date().toLocaleDateString("es-AR");
      } else {
        delete found.fb;
      }
      return saveMetaKeysAndReply(
        "toggle_marca",
        { deleted: false, marca: found, linkedCount },
        { marcas: db.marcas }
      );
    }

    if (postAction === "purge_inactive_empty_marcas") {
      const linkedMarcaIds = new Set<number>();
      for (const a of db.articulos) {
        const mk = Number(a?.mk ?? a?.m ?? 0);
        if (mk > 0) linkedMarcaIds.add(mk);
      }
      const beforeCount = db.marcas.length;
      db.marcas = db.marcas.filter((m: AnyObj) => {
        const isInactive = Number(m?.bl) === 1;
        if (!isInactive) return true;
        return linkedMarcaIds.has(Number(m?.id || 0));
      });
      const deletedCount = beforeCount - db.marcas.length;
      return saveMetaKeysAndReply(
        "purge_inactive_empty_marcas",
        {
          deletedCount,
          remainingCount: db.marcas.length,
          marcas: db.marcas,
        },
        { marcas: db.marcas }
      );
    }

    if (postAction === "save_price_configs") {
      if (Array.isArray(payload.configuracionesPrecios)) {
        db.configuracionesPrecios = payload.configuracionesPrecios;
      }
      return saveMetaKeysAndReply(
        "save_price_configs",
        { configuracionesPrecios: db.configuracionesPrecios },
        { configuracionesPrecios: db.configuracionesPrecios }
      );
    }

    if (postAction === "save_gondola_queue") {
      db.gondolaQueue = payload.gondolaQueue ?? [];
      return saveMetaKeysAndReply(
        "save_gondola_queue",
        { gondolaQueue: db.gondolaQueue },
        { gondolaQueue: db.gondolaQueue }
      );
    }

    if (postAction === "set_carrito_web_stock_mode") {
      const nextMode =
        payload.mode === "todos_sin_stock" ? "todos_sin_stock" : "solo_con_stock";
      db.carritoWebStockMode = nextMode;
      return saveMetaKeysAndReply(
        "set_carrito_web_stock_mode",
        { carritoWebStockMode: nextMode },
        { carritoWebStockMode: nextMode }
      );
    }

    if (postAction === "bulk_set_carrito_web") {
      const allActive = Boolean(payload.allActive);
      const ids = new Set(
        (Array.isArray(payload.ids) ? payload.ids : []).map((x: unknown) =>
          Number(x)
        )
      );
      const val = payload.cw ? 1 : 0;
      const cwPatches: AnyObj[] = [];
      for (const art of db.articulos) {
        if (!art || typeof art !== "object") continue;
        const aid = Number(art.id || 0);
        const isTarget = allActive
          ? Number(art.bl ?? 0) !== 1 &&
            (val === 0 || (aid !== 4407 && Number(art.r ?? 0) !== 3))
          : ids.has(aid);
        if (isTarget && Number(art.cw ?? 1) !== val) {
          art.cw = val;
          cwPatches.push({ id: aid, cw: val });
        }
      }
      if (cwPatches.length === 0) {
        return NextResponse.json({
          ok: true,
          updated: 0,
          totalCarritoWeb: db.articulos.filter(
            (a: AnyObj) => !a.bl && Number(a.cw ?? 1) === 1
          ).length,
        });
      }
      let lastRev = docRes.rev;
      for (let i = 0; i < cwPatches.length; i += 800) {
        const chunkRes = await upsertCatalogDeltas(tenant, {
          upserts: cwPatches.slice(i, i + 800),
          actor,
          action: "bulk_set_carrito_web",
        });
        lastRev = chunkRes.rev;
      }
      if (cwPatches.length > 400) {
        after(async () => {
          await compactCatalogInDb(tenant, {
            actor,
            action: "bulk_set_carrito_web_compact",
          }).catch(() => null);
        });
      }
      return NextResponse.json({
        ok: true,
        rev: lastRev,
        updated: cwPatches.length,
      });
    }

    if (
      postAction === "bulk_set_canje_fidelizacion" ||
      postAction === "update_article_canje" ||
      postAction === "set_fidelizacion_catalog_config" ||
      postAction === "recalc_all_canje_points"
    ) {
      if (postAction === "update_article_canje") {
        const art = db.articulos.find(
          (a: AnyObj) =>
            Number(a.id) ===
            Number(payload.id || payload.artId || payload.articleId)
        );
        if (art) {
          art.cfid = payload.cfid ? 1 : 0;
          const rawPts = payload.pfid ?? payload.ptsCanje;
          if (rawPts !== undefined && rawPts !== null && Number(rawPts) > 0) {
            const pts = Math.max(1, Math.round(Number(rawPts)));
            art.pfid = pts;
            art.ptsCanje = pts;
          }
          if (payload.pfidManual !== undefined) {
            art.pfidManual =
              Number(payload.pfidManual) === 1 || payload.pfidManual === true ? 1 : 0;
          }
          if (payload.ffid !== undefined) {
            art.ffid = payload.ffid === null ? null : round2(payload.ffid);
          }
          return saveArticlesAndReply(
            "update_article_canje",
            { article: art },
            { upserts: [art] }
          );
        }
      }
      if (postAction === "bulk_set_canje_fidelizacion") {
        const ids = new Set(
          (Array.isArray(payload.ids) ? payload.ids : []).map((x: unknown) =>
            Number(x)
          )
        );
        const cfid = payload.cfid ? 1 : 0;
        const cfidPatches: AnyObj[] = [];
        for (const art of db.articulos) {
          const aid = Number(art.id || 0);
          if (aid > 0 && ids.has(aid)) {
            art.cfid = cfid;
            cfidPatches.push({ id: aid, cfid });
          }
        }
        return saveArticlesAndReply(
          "bulk_set_canje_fidelizacion",
          {},
          { upserts: cfidPatches }
        );
      }
      if (postAction === "set_fidelizacion_catalog_config") {
        const nextCfg = payload.config ?? payload.fidelizacionCatalogConfig ?? payload;
        return saveMetaKeysAndReply(
          "set_fidelizacion_catalog_config",
          { fidelizacionCatalogConfig: nextCfg },
          { fidelizacionCatalogConfig: nextCfg }
        );
      }
      if (postAction === "recalc_all_canje_points") {
        const factor = Number(payload.factorCanje || 1.12);
        const ptsPatches: AnyObj[] = [];
        for (const art of db.articulos) {
          const aid = Number(art.id || 0);
          if (aid > 0 && Number(art.p1f || 0) > 0 && !art.pfidManual) {
            const nextPts = Math.max(1, Math.round(Number(art.p1f) * factor));
            if (Number(art.pfid) !== nextPts || Number(art.ptsCanje) !== nextPts) {
              art.pfid = nextPts;
              art.ptsCanje = nextPts;
              ptsPatches.push({ id: aid, pfid: nextPts, ptsCanje: nextPts });
            }
          }
        }
        let lastRev = docRes.rev;
        for (let i = 0; i < ptsPatches.length; i += 800) {
          const chunkRes = await upsertCatalogDeltas(tenant, {
            upserts: ptsPatches.slice(i, i + 800),
            actor,
            action: "recalc_all_canje_points",
          });
          lastRev = chunkRes.rev;
        }
        if (ptsPatches.length > 400) {
          after(async () => {
            await compactCatalogInDb(tenant, {
              actor,
              action: "recalc_all_canje_points_compact",
            }).catch(() => null);
          });
        }
        return NextResponse.json({
          ok: true,
          rev: lastRev,
          updated: ptsPatches.length,
        });
      }
    }

    return NextResponse.json(
      { ok: false, message: `Acción desconocida: ${postAction}` },
      { status: 400 }
    );
  }

  return NextResponse.json(
    { ok: false, message: "Método no permitido" },
    { status: 405 }
  );
}
