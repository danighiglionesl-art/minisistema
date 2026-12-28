import zlib from "node:zlib";
import { after, NextRequest, NextResponse } from "next/server";
import { jsonResponseMaybeGzip } from "../json-response";
import { buildCleanTenantSeed } from "../seed-clean-tenant";
import {
  appendPosEvent,
  getTenantDoc,
  getTenantDocMeta,
  getTenantDocSubkey,
  listCatalogDeltas,
  listPendingPosEvents,
  listTenantUsersFromDb,
  markPosEventsCompacted,
  patchTenantDocKeys,
  putTenantDoc,
  tryClaimCompactionLease,
  upsertTenantUserInDb,
  type ErpPosEventRecord,
} from "../supabase-server";
import type { ErpTenantRecord } from "../types";
import { applyCatalogDeltas, applyPendingStockDeltas } from "./catalog-handler";

type AnyObj = Record<string, any>;

const AUTO_COMPACT_VENTAS_POS_THRESHOLD = 80;
const HOT_COMPROBANTES_RETENTION_DAYS = 1;
const DAILY_STATS_RETENTION_DAYS = 120;
const VENTAS_COMPACT_COOLDOWN_MS = 2 * 60_000;
const lastVentasCompactAttemptAt = new Map<string, number>();
const fullVentasGzipCache = new Map<
  string,
  { rev: number; maxEvId: number; cutoffIso: string; gzBuf: Buffer }
>();
const historyVentasGzipCache = new Map<
  string,
  { ventasRev: number; statsRev: number; archiveRev: number; maxEvId: number; gzBuf: Buffer }
>();
const inFlightVentasCompactions = new Map<
  string,
  Promise<{ rev: number; compactedPosEvents: number }>
>();

function getCutoffIsoDaysAgo(days: number): string {
  const dt = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return dt.toISOString().slice(0, 10);
}

function getComprobanteDedupKey(r: AnyObj): string {
  const uid = String(r?.uid || "").trim();
  if (uid) return `uid:${uid}`;
  const id = String(r?.id || "").trim();
  const num = String(r?.numeroCompleto || "").trim();
  const tipo = String(r?.tipoBase || r?.entryType || "Factura").trim().toLowerCase();
  const letra = String(r?.letra || "B").trim().toUpperCase();
  const fecha = String(r?.fechaIso || "").trim();
  if (num) return `num:${num}:${tipo}:${letra}:${fecha}`;
  if (id) return `id:${id}`;
  return "";
}

function isHotComprobante(comp: AnyObj, cutoffIso: string): boolean {
  if (!comp || typeof comp !== "object") return false;
  if (!comp.cerradoEnTurno) return true;
  if (String(comp.entryType || "").trim().toLowerCase() === "retiro") return true;
  const fIso = String(comp.fechaIso || "").trim();
  if (!fIso || fIso >= cutoffIso) return true;
  return false;
}

function buildBootVentasSlice(db: AnyObj, cutoffIso: string): AnyObj {
  const srcComps =
    db.comprobantesPorCaja && typeof db.comprobantesPorCaja === "object"
      ? db.comprobantesPorCaja
      : {};
  const slimComps: Record<string, AnyObj[]> = {
    caja1: [],
    caja2: [],
    caja3: [],
    caja_central: [],
  };
  for (const cKey of ALL_CAJA_IDS) {
    const arr = Array.isArray(srcComps[cKey]) ? srcComps[cKey] : [];
    slimComps[cKey] = arr.filter((c: AnyObj) => isHotComprobante(c, cutoffIso));
  }
  return {
    ...db,
    comprobantesPorCaja: slimComps,
    artMonthly: [],
    artRecentDaily: [],
    historySeparated: true,
    hotCutoffIso: cutoffIso,
  };
}

function mergeArtStatsIntoMaps(
  monthlyList: AnyObj[],
  dailyList: AnyObj[],
  minDailyIso?: string
): { artMonthly: AnyObj[]; artRecentDaily: AnyObj[] } {
  const monthlyMap = new Map<string, AnyObj>();
  for (const m of monthlyList) {
    if (!m || !m.ym || !m.a) continue;
    const pv = String(m.pv || "0002").replace(/\D/g, "").padStart(4, "0");
    const artId = Number(m.a);
    const key = `${m.ym}|${pv}|${artId}`;
    const ex = monthlyMap.get(key);
    if (ex) {
      ex.q = round3(Number(ex.q || 0) + Number(m.q || 0));
      ex.v = round2(Number(ex.v || 0) + Number(m.v || 0));
      ex.c = round2(Number(ex.c || 0) + Number(m.c || 0));
    } else {
      monthlyMap.set(key, {
        ym: String(m.ym),
        pv,
        a: artId,
        q: round3(m.q || 0),
        v: round2(m.v || 0),
        c: round2(m.c || 0),
      });
    }
  }

  const dailyMap = new Map<string, AnyObj>();
  for (const d of dailyList) {
    if (!d || !d.a) continue;
    const f = String(d.f || d.d || "").trim();
    if (!f || (minDailyIso && f < minDailyIso)) continue;
    const pv = String(d.pv || "0002").replace(/\D/g, "").padStart(4, "0");
    const artId = Number(d.a);
    const key = `${f}|${pv}|${artId}`;
    const ex = dailyMap.get(key);
    if (ex) {
      ex.q = round3(Number(ex.q || 0) + Number(d.q || 0));
      ex.v = round2(Number(ex.v || 0) + Number(d.v || 0));
      ex.c = round2(Number(ex.c || 0) + Number(d.c || 0));
    } else {
      dailyMap.set(key, {
        f,
        pv,
        a: artId,
        q: round3(d.q || 0),
        v: round2(d.v || 0),
        c: round2(d.c || 0),
      });
    }
  }

  return {
    artMonthly: Array.from(monthlyMap.values()),
    artRecentDaily: Array.from(dailyMap.values()),
  };
}

async function compactMergedVentasSnapshot(
  tenant: ErpTenantRecord,
  _mergedDb: AnyObj,
  maxPendingEvId: number,
  actor = "system",
  action = "auto_compact_pos_events"
): Promise<{ rev: number; compactedPosEvents: number }> {
  if (!maxPendingEvId || maxPendingEvId <= 0) {
    return { rev: 0, compactedPosEvents: 0 };
  }
  const key = tenant.db_schema;
  const nowMs = Date.now();
  const lastAttempt = lastVentasCompactAttemptAt.get(key) || 0;
  if (nowMs - lastAttempt < VENTAS_COMPACT_COOLDOWN_MS) {
    return { rev: 0, compactedPosEvents: 0 };
  }
  const existing = inFlightVentasCompactions.get(key);
  if (existing) return existing;

  lastVentasCompactAttemptAt.set(key, nowMs);
  const work = (async () => {
    const claimed = await tryClaimCompactionLease(tenant, "ventas_db", 180);
    if (!claimed) {
      return { rev: 0, compactedPosEvents: 0 };
    }
    const seedFallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
      .ventas_db as AnyObj;
    const [freshVentas, statsDoc, archiveDoc, freshEvents] = await Promise.all([
      getTenantDoc<AnyObj>(tenant, "ventas_db", seedFallback, { bypassTrustWindow: true }),
      getTenantDoc<AnyObj>(
        tenant,
        "ventas_stats_db",
        { artMonthly: [], artRecentDaily: [] },
        { bypassTrustWindow: true }
      ),
      getTenantDoc<AnyObj>(
        tenant,
        "ventas_archive_db",
        { comprobantesPorCaja: { caja1: [], caja2: [], caja3: [], caja_central: [] } },
        { bypassTrustWindow: true }
      ),
      listPendingPosEvents(tenant, "ventas"),
    ]);

    const eventsToCompact = freshEvents.filter((ev) => Number(ev.id || 0) <= maxPendingEvId);
    const combinedBase: AnyObj = {
      ...freshVentas.payload,
      artMonthly: [
        ...(Array.isArray(statsDoc.payload?.artMonthly) ? statsDoc.payload.artMonthly : []),
        ...(Array.isArray(freshVentas.payload?.artMonthly) ? freshVentas.payload.artMonthly : []),
      ],
      artRecentDaily: [
        ...(Array.isArray(statsDoc.payload?.artRecentDaily) ? statsDoc.payload.artRecentDaily : []),
        ...(Array.isArray(freshVentas.payload?.artRecentDaily) ? freshVentas.payload.artRecentDaily : []),
      ],
    };
    const mergedFull = applyPendingVentasEvents(combinedBase, eventsToCompact, {
      skipArtStats: false,
    });

    const minDailyIso = getCutoffIsoDaysAgo(DAILY_STATS_RETENTION_DAYS);
    const nextStats = mergeArtStatsIntoMaps(
      mergedFull.artMonthly || [],
      mergedFull.artRecentDaily || [],
      minDailyIso
    );

    const cutoffIso = getCutoffIsoDaysAgo(HOT_COMPROBANTES_RETENTION_DAYS);
    const hotComps: Record<string, AnyObj[]> = {
      caja1: [],
      caja2: [],
      caja3: [],
      caja_central: [],
    };
    const archCompsSrc =
      archiveDoc.payload?.comprobantesPorCaja &&
      typeof archiveDoc.payload.comprobantesPorCaja === "object"
        ? archiveDoc.payload.comprobantesPorCaja
        : {};
    const nextArchiveComps: Record<string, AnyObj[]> = {
      caja1: [],
      caja2: [],
      caja3: [],
      caja_central: [],
    };

    for (const cKey of ALL_CAJA_IDS) {
      const existingArch = Array.isArray(archCompsSrc[cKey]) ? archCompsSrc[cKey] : [];
      const archMap = new Map<string, AnyObj>();
      const archNoKey: AnyObj[] = [];
      for (const item of existingArch) {
        if (!item || typeof item !== "object") continue;
        const k = getComprobanteDedupKey(item);
        if (k) archMap.set(k, item);
        else archNoKey.push(item);
      }

      const curList = Array.isArray(mergedFull.comprobantesPorCaja?.[cKey])
        ? mergedFull.comprobantesPorCaja[cKey]
        : [];
      for (const comp of curList) {
        if (!comp || typeof comp !== "object") continue;
        if (isHotComprobante(comp, cutoffIso)) {
          hotComps[cKey].push(comp);
        } else {
          const k = getComprobanteDedupKey(comp);
          if (k) archMap.set(k, comp);
          else archNoKey.push(comp);
        }
      }
      nextArchiveComps[cKey] = [...Array.from(archMap.values()), ...archNoKey];
    }

    const nowIso = new Date().toISOString();
    await Promise.all([
      putTenantDoc(
        tenant,
        "ventas_stats_db",
        {
          updatedAt: nowIso,
          artMonthly: nextStats.artMonthly,
          artRecentDaily: nextStats.artRecentDaily,
        },
        actor,
        action
      ),
      putTenantDoc(
        tenant,
        "ventas_archive_db",
        {
          updatedAt: nowIso,
          comprobantesPorCaja: nextArchiveComps,
        },
        actor,
        action
      ),
    ]);

    const consolidatedHotDoc: AnyObj = {
      ...mergedFull,
      comprobantesPorCaja: hotComps,
      artMonthly: [],
      artRecentDaily: [],
      historySeparated: true,
      updatedAt: nowIso,
      todayIso: nowIso.slice(0, 10),
    };
    const saved = await putTenantDoc(
      tenant,
      "ventas_db",
      consolidatedHotDoc,
      actor,
      action
    );
    const compactedPosEvents = await markPosEventsCompacted(
      tenant,
      maxPendingEvId,
      "ventas"
    );
    fullVentasGzipCache.delete(key);
    historyVentasGzipCache.delete(key);
    return { rev: saved.rev, compactedPosEvents };
  })();

  inFlightVentasCompactions.set(key, work);
  try {
    return await work;
  } finally {
    inFlightVentasCompactions.delete(key);
  }
}

function round2(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function round3(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

const ALL_CAJA_IDS = ["caja1", "caja2", "caja3", "caja_central"] as const;

function resolveValidCajaId(rawCajaId: unknown, rawPv?: unknown): string {
  const c = String(rawCajaId || "").trim().toLowerCase();
  if ((ALL_CAJA_IDS as readonly string[]).includes(c)) return c;
  const pv = String(rawPv || "").replace(/\D/g, "").padStart(4, "0");
  if (pv === "0003" || pv === "0100") return "caja2";
  if (pv === "0004") return "caja3";
  if (pv === "0101") return "caja_central";
  return "caja1";
}

function applyPendingVentasEvents(
  rawDb: AnyObj,
  events: ErpPosEventRecord[],
  options?: { skipArtStats?: boolean }
): AnyObj {
  if (!events.length) return rawDb;
  const skipArtStats = Boolean(options?.skipArtStats);

  const baseComp =
    rawDb.comprobantesPorCaja && typeof rawDb.comprobantesPorCaja === "object"
      ? rawDb.comprobantesPorCaja
      : {};
  const db: AnyObj = {
    ...rawDb,
    comprobantesPorCaja: {
      caja1: Array.isArray(baseComp.caja1) ? [...baseComp.caja1] : [],
      caja2: Array.isArray(baseComp.caja2) ? [...baseComp.caja2] : [],
      caja3: Array.isArray(baseComp.caja3) ? [...baseComp.caja3] : [],
      caja_central: Array.isArray(baseComp.caja_central) ? [...baseComp.caja_central] : [],
    },
    nextCorrelativos: {
      ...(rawDb.nextCorrelativos && typeof rawDb.nextCorrelativos === "object"
        ? rawDb.nextCorrelativos
        : {}),
    },
    lastEmitidosDetalle: {
      ...(rawDb.lastEmitidosDetalle &&
      typeof rawDb.lastEmitidosDetalle === "object"
        ? rawDb.lastEmitidosDetalle
        : {}),
    },
    dailyRecords: Array.isArray(rawDb.dailyRecords)
      ? [...rawDb.dailyRecords]
      : [],
    artRecentDaily: skipArtStats
      ? Array.isArray(rawDb.artRecentDaily)
        ? rawDb.artRecentDaily
        : []
      : [],
    artMonthly: skipArtStats
      ? Array.isArray(rawDb.artMonthly)
        ? rawDb.artMonthly
        : []
      : [],
    cierresCajaCentral: Array.isArray(rawDb.cierresCajaCentral)
      ? [...rawDb.cierresCajaCentral]
      : [],
    aperturasCajaCentral: Array.isArray(rawDb.aperturasCajaCentral)
      ? rawDb.aperturasCajaCentral.map((a: AnyObj) =>
          a && typeof a === "object" ? { ...a } : a
        )
      : [],
    efectivoInicialPorCaja: {
      caja1: round2(rawDb.efectivoInicialPorCaja?.caja1 || 0),
      caja2: round2(rawDb.efectivoInicialPorCaja?.caja2 || 0),
      caja3: round2(rawDb.efectivoInicialPorCaja?.caja3 || 0),
    },
  };

  // Índices O(1) para evitar escaneos lineales O(N²) sobre decenas de miles de registros
  const compSeenByCaja: Record<string, Set<string>> = {
    caja1: new Set(),
    caja2: new Set(),
    caja3: new Set(),
    caja_central: new Set(),
  };
  for (const cKey of ALL_CAJA_IDS) {
    for (const r of db.comprobantesPorCaja[cKey]) {
      if (!r || typeof r !== "object") continue;
      const uid = String(r.uid || "").trim();
      if (uid) compSeenByCaja[cKey].add(`uid:${uid}`);
      const id = String(r.id || "").trim();
      if (id) compSeenByCaja[cKey].add(`id:${id}`);
      const num = String(r.numeroCompleto || "").trim();
      const fIso = String(r.fechaIso || "").trim();
      if (num && fIso) {
        const tBase = String(r.tipoBase || "Factura").trim().toLowerCase();
        const letNorm = String(r.letra || "B").trim().toUpperCase();
        compSeenByCaja[cKey].add(`sale:${num}:${tBase}:${letNorm}:${fIso}`);
        compSeenByCaja[cKey].add(`mov:${num}:${String(r.entryType || "")}:${fIso}`);
      }
    }
  }

  const monthlyMap = new Map<string, AnyObj>();
  const dailyMap = new Map<string, AnyObj>();
  if (!skipArtStats) {
    if (Array.isArray(rawDb.artMonthly)) {
      for (const m of rawDb.artMonthly) {
        if (!m || typeof m !== "object" || !m.ym || !m.a) continue;
        const pv = String(m.pv || "0002").replace(/\D/g, "").padStart(4, "0");
        const artId = Number(m.a);
        const k = `${m.ym}|${pv}|${artId}`;
        const ex = monthlyMap.get(k);
        if (ex) {
          ex.q = round3(Number(ex.q || 0) + Number(m.q || 0));
          ex.v = round2(Number(ex.v || 0) + Number(m.v || 0));
          ex.c = round2(Number(ex.c || 0) + Number(m.c || 0));
        } else {
          monthlyMap.set(k, {
            ym: String(m.ym),
            pv,
            a: artId,
            q: round3(m.q || 0),
            v: round2(m.v || 0),
            c: round2(m.c || 0),
          });
        }
      }
    }
    if (Array.isArray(rawDb.artRecentDaily)) {
      for (const d of rawDb.artRecentDaily) {
        if (!d || typeof d !== "object" || !d.a) continue;
        const f = String(d.f || d.d || "").trim();
        if (!f) continue;
        const pv = String(d.pv || "0002").replace(/\D/g, "").padStart(4, "0");
        const artId = Number(d.a);
        const k = `${f}|${pv}|${artId}`;
        const ex = dailyMap.get(k);
        if (ex) {
          ex.q = round3(Number(ex.q || 0) + Number(d.q || 0));
          ex.v = round2(Number(ex.v || 0) + Number(d.v || 0));
          ex.c = round2(Number(ex.c || 0) + Number(d.c || 0));
        } else {
          dailyMap.set(k, {
            f,
            pv,
            a: artId,
            q: round3(d.q || 0),
            v: round2(d.v || 0),
            c: round2(d.c || 0),
          });
        }
      }
    }
  }

  for (const ev of events) {
    const p = ev.payload && typeof ev.payload === "object" ? ev.payload : {};
    if (ev.event_type === "record_pos_sale") {
      const saleRecord = p.saleRecord as AnyObj | undefined;
      if (!saleRecord || typeof saleRecord !== "object") continue;
      const cajaId = resolveValidCajaId(saleRecord.cajaId || p.cajaId, saleRecord.pv);

      const corrKey = String(p.corrKey || "");
      const assignedNro = Number(p.assignedNro || saleRecord.nro || 0);
      if (corrKey && assignedNro > 0) {
        db.nextCorrelativos[corrKey] = Math.max(
          Number(db.nextCorrelativos[corrKey] || 1),
          assignedNro + 1
        );
      }

      const incomingUid = String(saleRecord.uid || "").trim();
      const numeroCompleto = String(saleRecord.numeroCompleto || "");
      const tipoBase = String(saleRecord.tipoBase || "Factura").trim().toLowerCase();
      const letra = String(saleRecord.letra || "B").trim().toUpperCase();
      const fechaIso = String(saleRecord.fechaIso || "");

      const seenSet = compSeenByCaja[cajaId] || (compSeenByCaja[cajaId] = new Set());
      const saleTupleKey =
        numeroCompleto && fechaIso
          ? `sale:${numeroCompleto}:${tipoBase}:${letra}:${fechaIso}`
          : "";
      const alreadyInComps =
        (incomingUid && seenSet.has(`uid:${incomingUid}`)) ||
        (saleTupleKey !== "" && seenSet.has(saleTupleKey));

      if (!alreadyInComps) {
        if (incomingUid) seenSet.add(`uid:${incomingUid}`);
        if (saleTupleKey) seenSet.add(saleTupleKey);
        db.comprobantesPorCaja[cajaId].unshift(saleRecord);
        if (corrKey) {
          db.lastEmitidosDetalle[corrKey] = saleRecord;
        }
        if (Array.isArray(p.dailyRecords)) {
          for (const dr of p.dailyRecords) {
            if (dr && typeof dr === "object") db.dailyRecords.push(dr);
          }
        } else if (p.dailyRecord && typeof p.dailyRecord === "object") {
          db.dailyRecords.push(p.dailyRecord);
        }

        // Estadísticas por artículo: O(1) con Map cuando se solicitan
        if (!skipArtStats && Array.isArray(p.artDeltas)) {
          for (const ad of p.artDeltas) {
            if (!ad || !ad.a) continue;
            const artId = Number(ad.a);
            const ym = String(ad.ym || "");
            const adPv = String(ad.pv || saleRecord.pv || "0002").replace(/\D/g, "").padStart(4, "0");
            if (ym) {
              const mKey = `${ym}|${adPv}|${artId}`;
              const mRow = monthlyMap.get(mKey);
              if (mRow) {
                mRow.q = round3(Number(mRow.q || 0) + Number(ad.q || 0));
                mRow.v = round2(Number(mRow.v || 0) + Number(ad.v || 0));
                mRow.c = round2(Number(mRow.c || 0) + Number(ad.c || 0));
              } else {
                monthlyMap.set(mKey, {
                  ym,
                  pv: adPv,
                  a: artId,
                  q: round3(Number(ad.q || 0)),
                  v: round2(Number(ad.v || 0)),
                  c: round2(Number(ad.c || 0)),
                });
              }
            }
            const adFecha = String(ad.f || ad.d || "");
            if (adFecha) {
              const dKey = `${adFecha}|${adPv}|${artId}`;
              const dRow = dailyMap.get(dKey);
              if (dRow) {
                dRow.q = round3(Number(dRow.q || 0) + Number(ad.q || 0));
                dRow.v = round2(Number(dRow.v || 0) + Number(ad.v || 0));
                dRow.c = round2(Number(dRow.c || 0) + Number(ad.c || 0));
              } else {
                dailyMap.set(dKey, {
                  f: adFecha,
                  pv: adPv,
                  a: artId,
                  q: round3(Number(ad.q || 0)),
                  v: round2(Number(ad.v || 0)),
                  c: round2(Number(ad.c || 0)),
                });
              }
            }
          }
        }
      }
    } else if (
      ev.event_type === "record_caja_movement" ||
      ev.event_type === "record_caja_retiro" ||
      ev.event_type === "record_caja_recibo"
    ) {
      const mov = p.movement as AnyObj | undefined;
      if (!mov || typeof mov !== "object") continue;
      const cajaId = resolveValidCajaId(mov.cajaId || p.cajaId, mov.pv);
      if (!Array.isArray(db.comprobantesPorCaja[cajaId])) {
        db.comprobantesPorCaja[cajaId] = [];
      }
      if (
        ev.event_type === "record_caja_recibo" ||
        ev.event_type === "record_caja_retiro"
      ) {
        const numMatch = String(mov.numeroCompleto || "")
          .trim()
          .match(/^(\d{4})-(\d{6,8})$/);
        const pvKey = String(mov.pv || (numMatch ? numMatch[1] : "")).trim();
        const assignedNro = Number(
          mov.nro || (numMatch ? Number(numMatch[2]) : 0) || 0
        );
        if (pvKey && assignedNro > 0) {
          db.nextCorrelativos[pvKey] = Math.max(
            Number(db.nextCorrelativos[pvKey] || 1),
            assignedNro + 1
          );
        }
      }
      const movUid = String(mov.uid || "").trim();
      const movIdStr = mov.id ? String(mov.id).trim() : "";
      const movNum = String(mov.numeroCompleto || "").trim();
      const movFechaIso = String(mov.fechaIso || "").trim();
      const seenMovSet = compSeenByCaja[cajaId] || (compSeenByCaja[cajaId] = new Set());
      const movTupleKey =
        !movUid && !movIdStr && movNum && movFechaIso
          ? `mov:${movNum}:${String(mov.entryType || "")}:${movFechaIso}`
          : "";
      const already =
        (movUid && seenMovSet.has(`uid:${movUid}`)) ||
        (movIdStr && seenMovSet.has(`id:${movIdStr}`)) ||
        (movTupleKey !== "" && seenMovSet.has(movTupleKey));
      if (!already) {
        if (movUid) seenMovSet.add(`uid:${movUid}`);
        if (movIdStr) seenMovSet.add(`id:${movIdStr}`);
        if (movTupleKey) seenMovSet.add(movTupleKey);
        db.comprobantesPorCaja[cajaId].unshift(mov);
      }
    } else if (ev.event_type === "annul_caja_movement") {
      const id = String(p.id || "");
      if (!id) continue;
      for (const cKey of Object.keys(db.comprobantesPorCaja || {})) {
        if (!Array.isArray(db.comprobantesPorCaja[cKey])) continue;
        const idx = db.comprobantesPorCaja[cKey].findIndex(
          (x: AnyObj) => x && String(x.id) === id
        );
        if (idx >= 0) {
          db.comprobantesPorCaja[cKey][idx] = {
            ...db.comprobantesPorCaja[cKey][idx],
            anulado: true,
          };
        }
      }
    } else if (ev.event_type === "delete_caja_recibo") {
      const targetUid = String(p.uid || "").trim();
      const targetId = String(p.id || "").trim();
      const targetNum = String(p.numeroCompleto || "").trim().toUpperCase();
      const matchesRecibo = (x: AnyObj) => {
        if (!x || typeof x !== "object") return false;
        const isRec =
          String(x.entryType || "").toLowerCase() === "recibo" ||
          /recibo/i.test(String(x.tipo || x.tipoBase || ""));
        if (!isRec) return false;
        if (targetUid && String(x.uid || "").trim() === targetUid) return true;
        if (targetId && String(x.id || "").trim() === targetId) return true;
        const xNum = String(
          x.numeroCompleto ||
            (x.pv && x.nro ? `${String(x.pv).padStart(4, "0")}-${String(x.nro).padStart(8, "0")}` : "")
        )
          .trim()
          .toUpperCase();
        if (targetNum && xNum === targetNum) return true;
        return false;
      };
      for (const cKey of Object.keys(db.comprobantesPorCaja || {})) {
        if (Array.isArray(db.comprobantesPorCaja[cKey])) {
          db.comprobantesPorCaja[cKey] = db.comprobantesPorCaja[cKey].filter(
            (x: AnyObj) => !matchesRecibo(x)
          );
        }
      }
      if (Array.isArray(db.comprobantesEmitidos)) {
        db.comprobantesEmitidos = db.comprobantesEmitidos.filter(
          (x: AnyObj) => !matchesRecibo(x)
        );
      }
      if (Array.isArray(db.cajaCentral)) {
        db.cajaCentral = db.cajaCentral.filter((x: AnyObj) => !matchesRecibo(x));
      }
    } else if (ev.event_type === "update_comprobante_medio_pago") {
      const id = String(p.id || "");
      const num = String(p.numeroCompleto || "");
      for (const cKey of ALL_CAJA_IDS) {
        if (!Array.isArray(db.comprobantesPorCaja[cKey])) continue;
        db.comprobantesPorCaja[cKey] = db.comprobantesPorCaja[cKey].map((row: AnyObj) => {
          if (
            row &&
            ((id && String(row.id) === id) ||
              (num && String(row.numeroCompleto) === num))
          ) {
            return {
              ...row,
              medioPago: p.medioPago ?? row.medioPago,
              ...(p.payment ? { payment: p.payment } : {}),
              ...(p.pagos ? { pagos: p.pagos } : {}),
            };
          }
          return row;
        });
      }
    } else if (
      ev.event_type === "save_cierre" ||
      ev.event_type === "close_caja_turno"
    ) {
      const cierre = p.cierre as AnyObj | undefined;
      if (!cierre || typeof cierre !== "object") continue;
      const cUid = String(cierre.uid || "").trim();
      const alreadyCierre = db.cierresCajaCentral.some(
        (c: AnyObj) =>
          c &&
          ((cUid && String(c.uid || "").trim() === cUid) ||
            (!cUid && String(c.id || "") === String(cierre.id || "")))
      );
      if (!alreadyCierre) {
        db.cierresCajaCentral.unshift(cierre);
      }
      const cKey = String(p.cajaId || cierre.cajaId || "").trim();
      const isFullClose = p.isFullClose !== false;
      const isHistoricalSync = Boolean(p.isHistoricalSync);
      const closedMs =
        Date.parse(String(cierre.closedAtIso || cierre.createdAt || ev.created_at || "")) || 0;

      if (isFullClose && cKey) {
        const hasNewerApertura =
          closedMs > 0 &&
          db.aperturasCajaCentral.some((ap: AnyObj) => {
            if (!ap || String(ap.cajaId || "") !== cKey) return false;
            const apMs =
              Date.parse(String(ap.createdAt || ap.openedAtIso || "")) || 0;
            return apMs > closedMs;
          });

        if (!isHistoricalSync && !hasNewerApertura) {
          db.efectivoInicialPorCaja[cKey] = round2(cierre.efectivoCambio || 0);
        }
        const cierrePlanNum = Number(cierre.numeroPlanilla || cierre.id || 0);
        for (const ap of db.aperturasCajaCentral) {
          if (ap && String(ap.cajaId || "") === cKey && ap.cerradaEnTurno !== true) {
            // Si la apertura referencia explícitamente a esta planilla como cierre anterior, fue abierta DESPUÉS de este cierre
            if (cierrePlanNum > 0 && Number(ap.cierreAnteriorPlanilla || 0) === cierrePlanNum) {
              continue;
            }
            if (closedMs > 0) {
              const apMs =
                Date.parse(String(ap.createdAt || ap.openedAtIso || "")) || 0;
              if (apMs > closedMs) continue;
            }
            ap.cerradaEnTurno = true;
            if (!ap.cerradaPorPlanilla) {
              ap.cerradaPorPlanilla = cierre.numeroPlanilla;
            }
            if (!ap.closedAtIso) {
              ap.closedAtIso = cierre.closedAtIso || cierre.createdAt;
            }
          }
        }
        if (Array.isArray(db.comprobantesPorCaja?.[cKey])) {
          db.comprobantesPorCaja[cKey] = db.comprobantesPorCaja[cKey].map(
            (comp: AnyObj) => {
              if (!comp || comp.cerradoEnTurno) return comp;
              if (closedMs > 0) {
                const compMs = Date.parse(String(comp.createdAt || "")) || 0;
                if (compMs > closedMs) return comp;
              }
              return {
                ...comp,
                cerradoEnTurno: true,
                cerradoPorPlanilla: comp.cerradoPorPlanilla || cierre.numeroPlanilla,
              };
            }
          );
        }
      }
    }
  }

  if (!skipArtStats) {
    db.artMonthly = Array.from(monthlyMap.values());
    db.artRecentDaily = Array.from(dailyMap.values());
  }

  return db;
}

export async function handleErpVentas(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const seedDocs = buildCleanTenantSeed({ businessName: tenant.business_name }).docs;
  const fallback = seedDocs.ventas_db as AnyObj;

  if (req.method === "GET") {
    const getAction = (req.nextUrl.searchParams.get("action") || "").trim();
    const acceptEnc = (req.headers.get("accept-encoding") || "").toLowerCase();

    if (getAction === "fondos") {
      const subRes = await getTenantDocSubkey<AnyObj | null>(
        tenant,
        "ventas_db",
        "fondosDb",
        null
      );
      return jsonResponseMaybeGzip(req, {
        ok: true,
        rev: subRes.rev,
        updatedAt: subRes.updatedAt,
        fondosDb: subRes.value || null,
      });
    }

    if (getAction === "history") {
      const ifNoneMatchHist = (req.headers.get("if-none-match") || "").trim();
      const [ventasMeta, statsMeta, archiveMeta, pendingEvents] = await Promise.all([
        getTenantDocMeta(tenant, "ventas_db"),
        getTenantDocMeta(tenant, "ventas_stats_db"),
        getTenantDocMeta(tenant, "ventas_archive_db"),
        listPendingPosEvents(tenant, "ventas"),
      ]);
      const maxPendingEvId = pendingEvents.reduce(
        (mx, ev) => Math.max(mx, Number(ev.id || 0)),
        0
      );
      const histMetaEtag =
        ventasMeta && ventasMeta.rev > 0
          ? `"venhist-v${ventasMeta.rev}-s${statsMeta?.rev || 0}-a${archiveMeta?.rev || 0}-e${maxPendingEvId}"`
          : "";
      if (histMetaEtag && ifNoneMatchHist === histMetaEtag) {
        return new NextResponse(null, {
          status: 304,
          headers: {
            ETag: histMetaEtag,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }

      const [ventasRes, statsRes, archiveRes] = await Promise.all([
        getTenantDoc<AnyObj>(tenant, "ventas_db", fallback),
        getTenantDoc<AnyObj>(tenant, "ventas_stats_db", {
          artMonthly: [],
          artRecentDaily: [],
        }),
        getTenantDoc<AnyObj>(tenant, "ventas_archive_db", {
          comprobantesPorCaja: { caja1: [], caja2: [], caja3: [], caja_central: [] },
        }),
      ]);
      const exactHistEtag = `"venhist-v${ventasRes.rev}-s${statsRes.rev}-a${archiveRes.rev}-e${maxPendingEvId}"`;

      if (acceptEnc.includes("gzip")) {
        const cachedHist = historyVentasGzipCache.get(tenant.db_schema);
        if (
          cachedHist &&
          cachedHist.ventasRev === ventasRes.rev &&
          cachedHist.statsRev === statsRes.rev &&
          cachedHist.archiveRev === archiveRes.rev &&
          cachedHist.maxEvId === maxPendingEvId
        ) {
          return new NextResponse(new Uint8Array(cachedHist.gzBuf), {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Encoding": "gzip",
              "Content-Length": String(cachedHist.gzBuf.byteLength),
              Vary: "Accept-Encoding",
              ETag: exactHistEtag,
              "Cache-Control": "no-store, no-cache, must-revalidate",
            },
          });
        }
      }

      const combinedForStats: AnyObj = {
        ...ventasRes.payload,
        artMonthly: [
          ...(Array.isArray(statsRes.payload?.artMonthly) ? statsRes.payload.artMonthly : []),
          ...(Array.isArray(ventasRes.payload?.artMonthly) ? ventasRes.payload.artMonthly : []),
        ],
        artRecentDaily: [
          ...(Array.isArray(statsRes.payload?.artRecentDaily)
            ? statsRes.payload.artRecentDaily
            : []),
          ...(Array.isArray(ventasRes.payload?.artRecentDaily)
            ? ventasRes.payload.artRecentDaily
            : []),
        ],
      };
      const mergedWithEvents = applyPendingVentasEvents(combinedForStats, pendingEvents, {
        skipArtStats: false,
      });

      const archSrc =
        archiveRes.payload?.comprobantesPorCaja &&
        typeof archiveRes.payload.comprobantesPorCaja === "object"
          ? archiveRes.payload.comprobantesPorCaja
          : {};
      const mergedArchiveComps: Record<string, AnyObj[]> = {
        caja1: [],
        caja2: [],
        caja3: [],
        caja_central: [],
      };
      const cutoffIso = getCutoffIsoDaysAgo(HOT_COMPROBANTES_RETENTION_DAYS);
      for (const cKey of ALL_CAJA_IDS) {
        const seen = new Set<string>();
        const list: AnyObj[] = [];
        const addList = (arr: unknown, onlyCold: boolean) => {
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            if (!item || typeof item !== "object") continue;
            if (onlyCold && isHotComprobante(item, cutoffIso)) continue;
            const k = getComprobanteDedupKey(item);
            if (k && seen.has(k)) continue;
            if (k) seen.add(k);
            list.push(item);
          }
        };
        addList(mergedWithEvents.comprobantesPorCaja?.[cKey], true);
        addList(archSrc[cKey], false);
        mergedArchiveComps[cKey] = list;
      }

      const historyPayload = {
        ok: true,
        artMonthly: mergedWithEvents.artMonthly || [],
        artRecentDaily: mergedWithEvents.artRecentDaily || [],
        archivedComprobantesPorCaja: mergedArchiveComps,
      };

      if (acceptEnc.includes("gzip")) {
        const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(historyPayload), "utf8"), {
          level: 1,
        });
        historyVentasGzipCache.set(tenant.db_schema, {
          ventasRev: ventasRes.rev,
          statsRev: statsRes.rev,
          archiveRev: archiveRes.rev,
          maxEvId: maxPendingEvId,
          gzBuf,
        });
        return new NextResponse(new Uint8Array(gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: exactHistEtag,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
      return jsonResponseMaybeGzip(req, historyPayload, {
        headers: { ETag: exactHistEtag },
      });
    }

    const bootCutoffIso = getCutoffIsoDaysAgo(HOT_COMPROBANTES_RETENTION_DAYS);
    const ifNoneMatchBoot = (req.headers.get("if-none-match") || "").trim();
    if (!getAction && ifNoneMatchBoot) {
      const [bootMeta, quickEvents] = await Promise.all([
        getTenantDocMeta(tenant, "ventas_db"),
        listPendingPosEvents(tenant, "ventas"),
      ]);
      const quickMaxEvId = quickEvents.reduce(
        (mx, ev) => Math.max(mx, Number(ev.id || 0)),
        0
      );
      const quickEtag =
        bootMeta && bootMeta.rev > 0
          ? `"ven-r${bootMeta.rev}-e${quickMaxEvId}-c${bootCutoffIso}"`
          : "";
      if (quickEtag && ifNoneMatchBoot === quickEtag) {
        return new NextResponse(null, {
          status: 304,
          headers: {
            ETag: quickEtag,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
    }

    const [docRes, pendingEvents] = await Promise.all([
      getTenantDoc<AnyObj>(tenant, "ventas_db", fallback, {
        bypassTrustWindow: getAction === "cierres" || getAction === "retiros",
      }),
      listPendingPosEvents(tenant, "ventas"),
    ]);
    const maxPendingEvId = pendingEvents.reduce(
      (mx, ev) => Math.max(mx, Number(ev.id || 0)),
      0
    );
    const exactBootEtag = `"ven-r${docRes.rev}-e${maxPendingEvId}-c${bootCutoffIso}"`;

    if (!getAction && acceptEnc.includes("gzip")) {
      const cachedGz = fullVentasGzipCache.get(tenant.db_schema);
      if (
        cachedGz &&
        cachedGz.rev === docRes.rev &&
        cachedGz.maxEvId === maxPendingEvId &&
        cachedGz.cutoffIso === bootCutoffIso &&
        pendingEvents.length < AUTO_COMPACT_VENTAS_POS_THRESHOLD
      ) {
        return new NextResponse(new Uint8Array(cachedGz.gzBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(cachedGz.gzBuf.byteLength),
            Vary: "Accept-Encoding",
            ETag: exactBootEtag,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        });
      }
    }

    const db = applyPendingVentasEvents(docRes.payload, pendingEvents, {
      skipArtStats: getAction !== "full",
    });

    const compactedRev = 0;
    if (
      maxPendingEvId > 0 &&
      pendingEvents.length >= AUTO_COMPACT_VENTAS_POS_THRESHOLD
    ) {
      const bgCompactVentas = () =>
        compactMergedVentasSnapshot(
          tenant,
          db,
          maxPendingEvId,
          "system",
          "auto_compact_pos_events"
        ).catch(() => null);
      try {
        after(bgCompactVentas);
      } catch {
        void bgCompactVentas();
      }
    }

    if (getAction === "comprobantes") {
      const desde = (req.nextUrl.searchParams.get("desde") || "").trim();
      const hasta = (req.nextUrl.searchParams.get("hasta") || "").trim();
      const extractIso = (raw: AnyObj): string => {
        if (
          raw &&
          typeof raw.fechaIso === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(raw.fechaIso.trim())
        ) {
          return raw.fechaIso.trim();
        }
        const fh = String(raw?.fechaHora || "").trim();
        const m = fh.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
        return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
      };

      const normalizeTipoDisplay = (rawTipo: string, rawTipoBase?: string, rawLetra?: string): string => {
        const up = String(rawTipo || "").trim().toUpperCase();
        const letra = String(rawLetra || (/\bA\b/.test(up) ? "A" : /\bC\b/.test(up) ? "C" : "B")).toUpperCase();
        if (up === "FACTURA B" || up === "FACTURA A" || up === "FACTURA C") {
          return `Factura ${letra}`;
        }
        if (up.startsWith("NOTA DE CRÉDITO") || up.startsWith("NOTA DE CREDITO")) {
          return up.includes("INTERNA") ? `Nota de Crédito Interna ${letra}` : `Nota de Crédito ${letra}`;
        }
        if (up.startsWith("NOTA DE DÉBITO") || up.startsWith("NOTA DE DEBITO")) {
          return up.includes("INTERNA") ? `Nota de Débito Interna ${letra}` : `Nota de Débito ${letra}`;
        }
        if (rawTipoBase && !rawTipo) return `${rawTipoBase} ${letra}`;
        return String(rawTipo || "Factura B").trim();
      };

      const mapByKey = new Map<string, AnyObj>();
      const pushComp = (raw: AnyObj, defaultCajaId: string | null) => {
        if (!raw || typeof raw !== "object") return;
        if (raw.anulado === true || raw.eliminado === true) return;
        const nro = Number(raw.nro) || 0;
        if (nro <= 0) return;
        const fechaIso = extractIso(raw);
        if (desde && (!fechaIso || fechaIso < desde)) return;
        if (hasta && (!fechaIso || fechaIso > hasta)) return;
        const pv = String(raw.pv || "0002").replace(/\D/g, "").padStart(4, "0");
        const tipo = normalizeTipoDisplay(String(raw.tipo || ""), String(raw.tipoBase || ""), String(raw.letra || ""));
        const key = `${pv}-${String(nro).padStart(8, "0")}-${tipo.toUpperCase()}`;
        const copy: AnyObj = {
          ...raw,
          pv,
          nro,
          tipo,
          fechaIso,
          ...(defaultCajaId && !raw.cajaId ? { cajaId: defaultCajaId } : {}),
        };
        delete copy.qrImgSrc;
        const existing = mapByKey.get(key);
        if (!existing) {
          mapByKey.set(key, copy);
        } else {
          const existingItems =
            Array.isArray(existing.items) && existing.items.length > 0
              ? existing.items
              : null;
          const copyItems =
            Array.isArray(copy.items) && copy.items.length > 0
              ? copy.items
              : null;
          const merged: AnyObj = {
            ...copy,
            ...existing,
            items:
              existingItems ||
              copyItems ||
              (Array.isArray(existing.items)
                ? existing.items
                : Array.isArray(copy.items)
                  ? copy.items
                  : []),
            fechaIso: existing.fechaIso || copy.fechaIso,
          };
          // Si alguno de los dos tiene CAE real de ARCA, prevalece ese CAE/Vto/QR
          if (copy.arcaReal && copy.cae && !existing.arcaReal) {
            merged.cae = copy.cae;
            merged.caeVto = copy.caeVto;
            merged.arcaQrUrl = copy.arcaQrUrl;
            merged.arcaReal = true;
            merged.estadoArca = "informado";
            if (copy.fechaArcaIso) merged.fechaArcaIso = copy.fechaArcaIso;
          }
          mapByKey.set(key, merged);
        }
      };

      if (!desde || desde < bootCutoffIso) {
        const [archiveRes, arcaRes] = await Promise.all([
          getTenantDoc<AnyObj>(tenant, "ventas_archive_db", {
            comprobantesPorCaja: { caja1: [], caja2: [], caja3: [], caja_central: [] },
          }),
          getTenantDoc<AnyObj>(tenant, "arca_comprobantes_db", {
            comprobantes: [],
          }).catch(() => ({ payload: { comprobantes: [] } })),
        ]);
        if (
          archiveRes.payload?.comprobantesPorCaja &&
          typeof archiveRes.payload.comprobantesPorCaja === "object"
        ) {
          for (const [ck, arr] of Object.entries(
            archiveRes.payload.comprobantesPorCaja as Record<string, unknown>
          )) {
            if (!Array.isArray(arr)) continue;
            for (const item of arr) {
              pushComp(item as AnyObj, ck);
            }
          }
        }
        // Incluir comprobantes fiscales históricos de arca_comprobantes_db (ej. 10/11 a 21/11)
        // y priorizar fechaIsoOriginal (fecha real de venta) + CAE real actualizado
        if (Array.isArray(arcaRes.payload?.comprobantes)) {
          for (const rawArca of arcaRes.payload.comprobantes as AnyObj[]) {
            if (!rawArca || typeof rawArca !== "object") continue;
            const normArca = rawArca.fechaIsoOriginal
              ? { ...rawArca, fechaIso: rawArca.fechaIsoOriginal }
              : rawArca;
            pushComp(normArca, rawArca.cajaId ? String(rawArca.cajaId) : null);
          }
        }
      }

      if (db.comprobantesPorCaja && typeof db.comprobantesPorCaja === "object") {
        for (const [ck, arr] of Object.entries(
          db.comprobantesPorCaja as Record<string, unknown>
        )) {
          if (!Array.isArray(arr)) continue;
          for (const item of arr) {
            pushComp(item as AnyObj, ck);
          }
        }
      }
      if (Array.isArray(db.cajaCentral)) {
        for (const item of db.cajaCentral) pushComp(item as AnyObj, null);
      }
      if (Array.isArray(db.comprobantesEmitidos)) {
        for (const item of db.comprobantesEmitidos) pushComp(item as AnyObj, null);
      }
      if (Array.isArray(db.lastEmitidosDetalle)) {
        for (const item of db.lastEmitidosDetalle) pushComp(item as AnyObj, null);
      } else if (
        db.lastEmitidosDetalle &&
        typeof db.lastEmitidosDetalle === "object"
      ) {
        for (const item of Object.values(
          db.lastEmitidosDetalle as Record<string, unknown>
        )) {
          pushComp(item as AnyObj, null);
        }
      }

      const list = Array.from(mapByKey.values()).sort((a, b) => {
        if (a.fechaIso !== b.fechaIso) {
          return String(b.fechaIso || "").localeCompare(String(a.fechaIso || ""));
        }
        const timeA = String(a.fechaHora || "").split(" ")[1] || "00:00";
        const timeB = String(b.fechaHora || "").split(" ")[1] || "00:00";
        if (timeA !== timeB) return timeB.localeCompare(timeA);
        return (Number(b.nro) || 0) - (Number(a.nro) || 0);
      });
      const outList = !desde && !hasta ? list.slice(0, 1500) : list;

      return jsonResponseMaybeGzip(req, {
        ok: true,
        desde,
        hasta,
        total: outList.length,
        comprobantes: outList,
        nextCorrelativos: db.nextCorrelativos || {},
      });
    }

    if (getAction === "retiros") {
      const desde = (req.nextUrl.searchParams.get("desde") || "").trim();
      const hasta = (req.nextUrl.searchParams.get("hasta") || "").trim();
      const extractIso = (raw: AnyObj, fallbackIso = ""): string => {
        if (
          raw &&
          typeof raw.fechaIso === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(raw.fechaIso.trim())
        ) {
          return raw.fechaIso.trim();
        }
        const fh = String(raw?.fechaHora || raw?.fecha || "").trim();
        const m = fh.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
        if (m) return `${m[3]}-${m[2]}-${m[1]}`;
        const mIso = fh.match(/^(\d{4}-\d{2}-\d{2})/);
        if (mIso) return mIso[1];
        return fallbackIso;
      };

      const byKey = new Map<string, AnyObj>();
      const pushRetiro = (raw: AnyObj, defaultCajaId: string, fallbackIso = "", planillaNum = 0) => {
        if (!raw || typeof raw !== "object") return;
        if (raw.anulado === true || raw.eliminado === true) return;
        const fechaIso = extractIso(raw, fallbackIso);
        if (desde && (!fechaIso || fechaIso < desde)) return;
        if (hasta && (!fechaIso || fechaIso > hasta)) return;
        const importe = round2(Math.abs(Number(raw.importe || 0)));
        if (importe <= 0.009) return;
        const pv = String(raw.pv || "0099").replace(/\D/g, "").padStart(4, "0");
        const nro = Number(raw.nro) || 0;
        const numeroCompleto =
          String(raw.numeroCompleto || "").trim() ||
          (nro > 0 ? `${pv}-${String(nro).padStart(8, "0")}` : "");
        const uid = String(raw.uid || raw.id || "").trim();
        const key = uid
          ? `uid:${uid}`
          : numeroCompleto
            ? `num:${numeroCompleto}`
            : `sig:${defaultCajaId}:${fechaIso}:${raw.fechaHora || ""}:${importe}`;
        const cajaId = String(raw.cajaId || defaultCajaId || "caja1").trim().toLowerCase();
        const fechaHora =
          String(raw.fechaHora || "").trim() ||
          (fechaIso ? `${fechaIso.split("-").reverse().join("/")}` : "");
        const concepto = String(
          raw.concepto ||
            raw.payment?.observaciones ||
            raw.observaciones ||
            raw.obs ||
            "RETIRO DE EFECTIVO"
        ).trim();
        const cliente = String(raw.cliente || raw.destinatario || "—").trim();
        const usuario = String(raw.usuario || raw.username || "—").trim();
        const rec: AnyObj = {
          uid: uid || numeroCompleto || key,
          cajaId,
          pv,
          nro,
          numeroCompleto: numeroCompleto || "—",
          fechaIso,
          fechaHora,
          cliente,
          concepto,
          importe,
          usuario,
          planillaNumero: Number(raw.cerradoPorPlanilla || planillaNum || 0) || 0,
        };
        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, rec);
        } else {
          byKey.set(key, {
            ...rec,
            ...existing,
            planillaNumero: existing.planillaNumero || rec.planillaNumero,
            concepto:
              existing.concepto && existing.concepto !== "RETIRO DE EFECTIVO"
                ? existing.concepto
                : rec.concepto,
          });
        }
      };

      if (db.comprobantesPorCaja && typeof db.comprobantesPorCaja === "object") {
        for (const [ck, arr] of Object.entries(
          db.comprobantesPorCaja as Record<string, unknown>
        )) {
          if (!Array.isArray(arr)) continue;
          for (const item of arr) {
            const it = item as AnyObj;
            if (!it || typeof it !== "object") continue;
            const isRet =
              String(it.entryType || "").toLowerCase() === "retiro" ||
              /retiro/i.test(String(it.tipo || it.tipoBase || ""));
            if (!isRet) continue;
            pushRetiro(it, ck);
          }
        }
      }

      const cierresArr = Array.isArray(db.cierresCajaCentral)
        ? db.cierresCajaCentral
        : Array.isArray(db.cierresCaja)
          ? db.cierresCaja
          : [];
      for (const c of cierresArr) {
        if (!c || typeof c !== "object" || !Array.isArray(c.retirosDetalle)) continue;
        const cCaja = String(c.cajaId || "caja1").trim().toLowerCase();
        const cIso = extractIso({ fechaHora: c.fechaCierre || c.fechaHora });
        const cPlan = Number(c.numeroPlanilla || 0) || 0;
        for (const r of c.retirosDetalle) {
          pushRetiro(r as AnyObj, cCaja, cIso, cPlan);
        }
      }

      const retirosList = Array.from(byKey.values()).sort((a, b) => {
        if (a.fechaIso !== b.fechaIso) {
          return String(b.fechaIso || "").localeCompare(String(a.fechaIso || ""));
        }
        const timeA = String(a.fechaHora || "").split(" ")[1] || "00:00";
        const timeB = String(b.fechaHora || "").split(" ")[1] || "00:00";
        if (timeA !== timeB) return timeB.localeCompare(timeA);
        return (Number(b.nro) || 0) - (Number(a.nro) || 0);
      });
      const totalImporte = round2(
        retirosList.reduce((acc, r) => acc + (Number(r.importe) || 0), 0)
      );

      return jsonResponseMaybeGzip(req, {
        ok: true,
        desde,
        hasta,
        totalCount: retirosList.length,
        totalImporte,
        retiros: retirosList,
      });
    }

    if (getAction === "cierres") {
      const rawCierresList = Array.isArray(db.cierresCajaCentral)
        ? db.cierresCajaCentral
        : Array.isArray(db.cierresCaja)
          ? db.cierresCaja
          : [];
      const compsByCaja =
        db.comprobantesPorCaja && typeof db.comprobantesPorCaja === "object"
          ? (db.comprobantesPorCaja as Record<string, AnyObj[]>)
          : {};

      // Enriquecer automáticamente cada cierre con su retirosDetalle real desde comprobantesPorCaja / eventos POS
      const cierresList = rawCierresList.map((c: AnyObj) => {
        if (!c || typeof c !== "object") return c;
        if (Array.isArray(c.retirosDetalle) && c.retirosDetalle.length > 0) return c;
        const cCaja = String(c.cajaId || "").toLowerCase();
        const cajaItems = Array.isArray(compsByCaja[cCaja]) ? compsByCaja[cCaja] : [];
        if (cajaItems.length === 0) return c;
        const planillaNum = Number(c.numeroPlanilla || 0);
        const fechaCierre = String(c.fechaCierre || (c.fechaHora || "").slice(0, 10)).trim();
        const fechaApertura = String(c.fechaApertura || fechaCierre).trim();
        const cUser = String(c.username || "").trim().toLowerCase();
        const cDisplay = String(c.usuario || "").trim().toLowerCase();
        const closedMs = Date.parse(String(c.closedAtIso || c.createdAt || "")) || 0;

        const matched = cajaItems.filter((it: AnyObj) => {
          if (!it || String(it.entryType || "").toLowerCase() !== "retiro") return false;
          if (planillaNum > 0 && Number(it.cerradoPorPlanilla || 0) === planillaNum) {
            return true;
          }
          const itFecha = String(it.fechaHora || "").slice(0, 10).trim();
          const dateOk = !fechaCierre || itFecha === fechaCierre || itFecha === fechaApertura;
          if (!dateOk) return false;
          const itUname = String(it.username || "").trim().toLowerCase();
          const itUsr = String(it.usuario || "").trim().toLowerCase();
          const userOk =
            (!cUser && !cDisplay) ||
            (cUser && itUname && itUname === cUser) ||
            (cDisplay && itUsr && itUsr === cDisplay);
          if (!userOk) return false;
          if (closedMs > 0) {
            const itMs = Date.parse(String(it.createdAt || "")) || 0;
            if (itMs > closedMs + 60_000) return false;
          }
          return true;
        });

        if (matched.length === 0) return c;
        return {
          ...c,
          retirosDetalle: matched.map((r: AnyObj) => ({
            uid: r.uid || r.id || "",
            numeroCompleto: r.numeroCompleto || `${String(r.pv || "0099").padStart(4, "0")}-${String(r.nro || 0).padStart(8, "0")}`,
            pv: r.pv || "0099",
            nro: r.nro || 0,
            fechaHora: r.fechaHora || "",
            cliente: r.cliente || "—",
            concepto: r.concepto || r.payment?.observaciones || "RETIRO DE EFECTIVO",
            importe: Math.abs(Number(r.importe || 0)),
            usuario: r.usuario || "",
            username: r.username || "",
            cajaId: r.cajaId || cCaja,
            entryType: "retiro",
          })),
        };
      });

      const maxPlanilla = cierresList.reduce(
        (mx: number, c: AnyObj) => Math.max(mx, Number(c?.numeroPlanilla || 0)),
        0
      );
      return jsonResponseMaybeGzip(req, {
        ok: true,
        nextNumero: maxPlanilla > 0 ? maxPlanilla + 1 : 1,
        nextCorrelativos: db.nextCorrelativos || {},
        cierres: cierresList,
        cierresCajaCentral: cierresList,
        aperturasCajaCentral: Array.isArray(db.aperturasCajaCentral)
          ? db.aperturasCajaCentral
          : [],
        efectivoInicialPorCaja: db.efectivoInicialPorCaja || {
          caja1: 0,
          caja2: 0,
          caja3: 0,
        },
        fondosDb: db.fondosDb || null,
      });
    }

    const responseDb = !getAction ? buildBootVentasSlice(db, bootCutoffIso) : db;

    if (!getAction && acceptEnc.includes("gzip")) {
      const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(responseDb), "utf8"), {
        level: 1,
      });
      if (!compactedRev) {
        fullVentasGzipCache.set(tenant.db_schema, {
          rev: docRes.rev,
          maxEvId: maxPendingEvId,
          cutoffIso: bootCutoffIso,
          gzBuf,
        });
      }
      return new NextResponse(new Uint8Array(gzBuf), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Encoding": "gzip",
          "Content-Length": String(gzBuf.byteLength),
          Vary: "Accept-Encoding",
          ETag: exactBootEtag,
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    return jsonResponseMaybeGzip(req, responseDb, {
      headers: !getAction ? { ETag: exactBootEtag } : {},
    });
  }

  if (req.method === "POST") {
    fullVentasGzipCache.delete(tenant.db_schema);
    historyVentasGzipCache.delete(tenant.db_schema);
    const payload = ((await req.json().catch(() => null)) || null) as AnyObj | null;
    if (!payload || typeof payload !== "object") {
      return NextResponse.json(
        { ok: false, message: "JSON inválido" },
        { status: 400 }
      );
    }

    const action = String(payload.action || "").trim();
    const actor = String(
      payload.usuario || payload.actor || req.headers.get("x-erp-user") || "sistema"
    );

    const isAppendOnlyPosEventAction =
      action === "record_pos_sale" ||
      action === "record_caja_movement" ||
      action === "record_caja_retiro" ||
      action === "record_caja_recibo" ||
      action === "annul_caja_movement" ||
      action === "delete_caja_recibo" ||
      action === "update_comprobante_medio_pago";

    const [docRes, pendingEvents] = await Promise.all([
      getTenantDoc<AnyObj>(tenant, "ventas_db", fallback, {
        bypassTrustWindow: !isAppendOnlyPosEventAction,
      }),
      listPendingPosEvents(tenant, "ventas"),
    ]);
    const db = applyPendingVentasEvents(docRes.payload, pendingEvents, {
      skipArtStats: true,
    });
    const maxPendingEvId = pendingEvents.reduce(
      (mx, ev) => Math.max(mx, Number(ev.id || 0)),
      0
    );
    if (!db.comprobantesPorCaja || typeof db.comprobantesPorCaja !== "object") {
      db.comprobantesPorCaja = { caja1: [], caja2: [], caja3: [], caja_central: [] };
    }
    if (!db.nextCorrelativos || typeof db.nextCorrelativos !== "object") {
      db.nextCorrelativos = {};
    }
    if (!Array.isArray(db.dailyRecords)) db.dailyRecords = [];
    if (!Array.isArray(db.artMonthly)) db.artMonthly = [];
    if (!Array.isArray(db.artRecentDaily)) db.artRecentDaily = [];
    if (!Array.isArray(db.cierresCajaCentral)) db.cierresCajaCentral = [];
    if (!Array.isArray(db.aperturasCajaCentral)) db.aperturasCajaCentral = [];

    const commitVentas = async (
      tag: string,
      extra: AnyObj = {},
      changedKeys?: string[]
    ) => {
      db.updatedAt = new Date().toISOString();
      db.todayIso = db.updatedAt.slice(0, 10);
      let saved: { rev: number; updatedAt: string };
      if (Array.isArray(changedKeys) && changedKeys.length > 0) {
        const patchObj: Record<string, unknown> = {
          updatedAt: db.updatedAt,
          todayIso: db.todayIso,
        };
        for (const k of changedKeys) {
          patchObj[k] = db[k];
        }
        saved = await patchTenantDocKeys(
          tenant,
          "ventas_db",
          patchObj,
          db,
          actor,
          tag
        );
      } else {
        saved = await putTenantDoc(tenant, "ventas_db", db, actor, tag);
        if (maxPendingEvId > 0) {
          await markPosEventsCompacted(tenant, maxPendingEvId, "ventas").catch(
            () => 0
          );
        }
      }
      return NextResponse.json({ ok: true, rev: saved.rev, ...extra });
    };

    if (action === "record_pos_sale") {
      const src = (payload.sale && typeof payload.sale === "object"
        ? payload.sale
        : payload) as AnyObj;
      const cajaId = resolveValidCajaId(src.cajaId || payload.cajaId, src.pv);

      const pv = String(
        src.pv ||
          (cajaId === "caja2"
            ? "0003"
            : cajaId === "caja3"
              ? "0004"
              : cajaId === "caja_central"
                ? "0101"
                : "0002")
      ).padStart(4, "0");
      const letra = String(src.letra || "B").trim().toUpperCase();
      const tipoBase = String(src.tipoBase || "Factura").trim();
      const isNC = /cr[eé]dito/i.test(tipoBase);
      const isND = /d[eé]bito/i.test(tipoBase);

      const corrKey = isNC
        ? `${pv}-NC-${letra}`
        : isND
          ? `${pv}-ND-${letra}`
          : letra === "A"
            ? `${pv}-A`
            : pv;

      const assignedNro = Number(src.nro || db.nextCorrelativos[corrKey] || 1);
      const numeroCompleto = `${pv}-${String(assignedNro).padStart(8, "0")}`;
      const nowIso = new Date().toISOString();
      const fechaIso = String(src.fechaIso || nowIso.slice(0, 10));
      const incomingUid = String(src.uid || "").trim();

      // Protección: ignorar reenvíos históricos antiguos (>2 días ya cerrados) provenientes de cachés ARCA viejas
      if (Boolean(src.cerradoEnTurno) && fechaIso < "2026-11-23") {
        return NextResponse.json({
          ok: true,
          alreadyExists: true,
          ignoredHistorical: true,
          nro: assignedNro,
          numeroCompleto,
          nextCorrelativos: db.nextCorrelativos,
        });
      }

      if (!Array.isArray(db.comprobantesPorCaja[cajaId])) {
        db.comprobantesPorCaja[cajaId] = [];
      }

      // Idempotencia: evitar duplicar ventas/stock cuando el cliente reintenta desde la cola offline
      const existingSale = db.comprobantesPorCaja[cajaId].find((r: AnyObj) => {
        if (!r || typeof r !== "object") return false;
        if (incomingUid && String(r.uid || "").trim() === incomingUid) return true;
        return (
          String(r.numeroCompleto || "") === numeroCompleto &&
          String(r.tipoBase || "Factura").trim().toLowerCase() === tipoBase.toLowerCase() &&
          String(r.letra || "B").trim().toUpperCase() === letra &&
          String(r.fechaIso || "") === fechaIso
        );
      });
      if (existingSale) {
        return NextResponse.json({
          ok: true,
          alreadyExists: true,
          sale: existingSale,
          nro: Number(existingSale.nro || assignedNro),
          numeroCompleto: String(existingSale.numeroCompleto || numeroCompleto),
          nextCorrelativos: db.nextCorrelativos,
        });
      }

      const nextCorrelativosOut = {
        ...(db.nextCorrelativos || {}),
        [corrKey]: Math.max(
          Number(db.nextCorrelativos[corrKey] || 1),
          assignedNro + 1
        ),
      };

      const importe = round2(src.importe ?? src.total ?? 0);
      const skipStock = Boolean(payload.skipStock || src.skipStock);

      const saleRecord: AnyObj = {
        ...src,
        id: src.id || `sale_${Date.now()}_${assignedNro}`,
        entryType: "venta",
        cajaId,
        pv,
        nro: assignedNro,
        numeroCompleto,
        letra,
        tipoBase,
        importe,
        fechaIso,
        fechaHora: src.fechaHora || new Date().toLocaleString("es-AR"),
        createdAt: src.createdAt || nowIso,
        usuario: src.usuario || actor,
      };
      delete saleRecord.qrImgSrc;
      delete saleRecord.skipStock;

      const items = Array.isArray(src.items) ? src.items : [];
      let costoTotal = 0;
      const artDeltas: Array<{
        ym: string;
        d: string;
        a: number;
        q: number;
        v: number;
        c: number;
      }> = [];
      const stockDeltas: Array<{ artId: number; delta: number }> = [];
      const updatedStocks: Record<string, number> = {};

      if (items.length > 0) {
        const catFallback = seedDocs.catalog_db as AnyObj;
        const [catRes, pendingStockEvents, catalogDeltas] = await Promise.all([
          getTenantDoc<AnyObj>(tenant, "catalog_db", catFallback),
          listPendingPosEvents(tenant, "catalog"),
          listCatalogDeltas(tenant),
        ]);
        const catDb = applyPendingStockDeltas(
          applyCatalogDeltas(catRes.payload, catalogDeltas),
          pendingStockEvents,
          false,
          catalogDeltas
        );
        const currentSaleDeltaByArt = new Map<number, number>();
        if (Array.isArray(catDb.articulos)) {
          const artByIdMap = new Map<number, AnyObj>();
          const artByCodeMap = new Map<string, AnyObj>();
          for (const a of catDb.articulos) {
            if (!a) continue;
            const aid = Number(a.id || 0);
            if (aid > 0) artByIdMap.set(aid, a);
            const ac = String(a.c || "").trim().toUpperCase();
            if (ac) artByCodeMap.set(ac, a);
          }
          const ym = fechaIso.slice(0, 7);
          for (const it of items) {
            if (it.isService || it.itemType === "service") continue;
            let artId = Number(it.artId || it.id || 0);
            const qty = Number(it.cantidad || it.qty || 0);
            if (!qty || artId === 4407) continue;
            let art = artId > 0 ? artByIdMap.get(artId) || null : null;
            if (!art) {
              const codeLook = String(it.c || it.codigo || "").trim().toUpperCase();
              if (codeLook) {
                art = artByCodeMap.get(codeLook) || null;
                if (art) artId = Number(art.id || 0);
              }
            }
            if (art && artId > 0 && artId !== 4407) {
              if (!skipStock) {
                const delta = isNC ? qty : -qty;
                stockDeltas.push({ artId, delta });
                const prevSf =
                  Number(art.sf || 0) + (currentSaleDeltaByArt.get(artId) || 0);
                const newSf = round3(prevSf + delta);
                currentSaleDeltaByArt.set(
                  artId,
                  (currentSaleDeltaByArt.get(artId) || 0) + delta
                );
                updatedStocks[String(artId)] = newSf;
              }
              const unitCost = Number(art.cfn || art.cn || 0);
              costoTotal += unitCost * qty;

              const sign = isNC ? -1 : 1;
              const subImp = round2(
                Number(it.subtotal ?? Number(it.precio || 0) * qty) * sign
              );
              const subCost = round2(unitCost * qty * sign);

              artDeltas.push({
                ym,
                d: fechaIso,
                a: artId,
                q: round3(qty * sign),
                v: subImp,
                c: subCost,
              });
            }
          }
        }
      }

      const normalizeMpLabel = (rawMp: unknown, payObj?: AnyObj | null): string => {
        if (payObj && typeof payObj === "object") {
          const m = String(payObj.method || "").trim().toLowerCase();
          if (m === "efectivo") return "Efectivo";
          if (m === "debito" || m === "tarjeta_debito") return "Débito";
          if (m === "credito" || m === "tarjeta_credito") return "Crédito";
          if (m === "qr" || m === "pago_qr") return "QR";
          if (m === "transferencia") return "Transferencia";
          if (m === "ctacte" || m === "cuenta_corriente") return "Cuenta Corriente";
        }
        const norm = String(rawMp || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .trim();
        if (norm.includes("cuenta corriente") || norm.includes("cta cte") || norm.includes("ctacte")) {
          return "Cuenta Corriente";
        }
        if (norm.includes("transfer") || norm.includes("cbu") || norm.includes("caja de ahorro")) {
          return "Transferencia";
        }
        if (norm.includes("qr")) return "QR";
        if (norm.includes("debito") || norm.includes("debit")) return "Débito";
        if (norm.includes("credito") || norm.includes("credit")) return "Crédito";
        return "Efectivo";
      };

      const dailyRecord =
        letra !== "X"
          ? {
              f: fechaIso,
              pv,
              tc: isNC ? 6 : 1,
              l: letra,
              mp:
                src.payment?.method === "combinado"
                  ? String(src.medioPago || "Efectivo")
                  : normalizeMpLabel(src.medioPago, src.payment),
              ...(src.payment?.method === "combinado" ? { payment: src.payment } : {}),
              v: isNC ? -Math.abs(importe) : importe,
              c: isNC ? -Math.abs(round2(costoTotal)) : round2(costoTotal),
              t: 1,
            }
          : null;

      const dedupeKey = `sale:${cajaId}:${
        incomingUid || `${numeroCompleto}:${tipoBase.toLowerCase()}:${letra}:${fechaIso}`
      }`;

      // Escritura atómica ultrarrápida (~2 KB / ~20 ms) en tabla append-only erp_pos_events:
      // elimina la reescritura de 22.4 MB (ventas_db + catalog_db) por cada ticket en el POS.
      const evRes = await appendPosEvent(
        tenant,
        "record_pos_sale",
        dedupeKey,
        {
          cajaId,
          corrKey,
          assignedNro,
          saleRecord,
          dailyRecord,
          artDeltas,
          stockDeltas,
        },
        actor,
        stockDeltas.length > 0
      );

      if (evRes.inserted && stockDeltas.length > 0) {
        const mlPosArtIds = stockDeltas
          .map((sd) => Number(sd.artId || 0))
          .filter((n) => n > 0);
        if (mlPosArtIds.length > 0) {
          after(async () => {
            const { triggerMercadoLibreAutoSyncForArtIds } = await import(
              "../mercadolibre-service"
            );
            await triggerMercadoLibreAutoSyncForArtIds(tenant, mlPosArtIds, actor);
          });
        }
      }

      return NextResponse.json({
        ok: true,
        eventId: evRes.id,
        alreadyExists: !evRes.inserted,
        sale: evRes.inserted
          ? saleRecord
          : evRes.payload?.saleRecord || saleRecord,
        nro: assignedNro,
        numeroCompleto,
        nextCorrelativos: nextCorrelativosOut,
        updatedStocks,
      });
    }

    if (
      action === "record_caja_movement" ||
      action === "record_caja_retiro" ||
      action === "record_caja_recibo"
    ) {
      const rawMov = (payload.movement && typeof payload.movement === "object"
        ? payload.movement
        : payload) as AnyObj;
      const cajaId = resolveValidCajaId(rawMov.cajaId || payload.cajaId, rawMov.pv);
      const mov: AnyObj = {
        id: rawMov.id || payload.id || `mov_${Date.now()}`,
        entryType:
          action === "record_caja_retiro"
            ? "retiro"
            : action === "record_caja_recibo"
              ? "recibo"
              : String(rawMov.entryType || payload.entryType || "movimiento"),
        createdAt: rawMov.createdAt || new Date().toISOString(),
        usuario: rawMov.usuario || actor,
        ...rawMov,
        cajaId,
      };
      if (!Array.isArray(db.comprobantesPorCaja[cajaId])) {
        db.comprobantesPorCaja[cajaId] = [];
      }
      const movUid = String(mov.uid || "").trim();
      const movNum = String(mov.numeroCompleto || "").trim();
      const movFechaIso = String(mov.fechaIso || "").trim();
      const existingMov = db.comprobantesPorCaja[cajaId].find((r: AnyObj) => {
        if (!r || typeof r !== "object") return false;
        if (movUid && String(r.uid || "").trim() === movUid) return true;
        if (rawMov.id && String(r.id || "") === String(rawMov.id)) return true;
        if (
          !movUid &&
          !rawMov.id &&
          movNum &&
          movFechaIso &&
          String(r.numeroCompleto || "") === movNum &&
          String(r.entryType || "") === String(mov.entryType || "") &&
          String(r.fechaIso || "") === movFechaIso
        ) {
          return true;
        }
        return false;
      });
      const nextCorrelativosOut: Record<string, number> = {
        ...(db.nextCorrelativos || {}),
      };
      if (
        action === "record_caja_recibo" ||
        action === "record_caja_retiro"
      ) {
        const numMatch = movNum.match(/^(\d{4})-(\d{6,8})$/);
        const pvKey = String(mov.pv || (numMatch ? numMatch[1] : "")).trim();
        const assignedNro = Number(
          mov.nro || (numMatch ? Number(numMatch[2]) : 0) || 0
        );
        if (pvKey && assignedNro > 0) {
          nextCorrelativosOut[pvKey] = Math.max(
            Number(nextCorrelativosOut[pvKey] || 1),
            assignedNro + 1
          );
        }
      }
      if (existingMov) {
        return NextResponse.json({
          ok: true,
          alreadyExists: true,
          movement: existingMov,
          nextCorrelativos: nextCorrelativosOut,
        });
      }
      const movDedupe = `mov:${cajaId}:${movUid || mov.id || `${mov.entryType}:${movNum}:${movFechaIso}`}`;
      const evRes = await appendPosEvent(
        tenant,
        action,
        movDedupe,
        { cajaId, movement: mov },
        actor,
        false
      );
      return NextResponse.json({
        ok: true,
        eventId: evRes.id,
        alreadyExists: !evRes.inserted,
        movement: evRes.inserted ? mov : evRes.payload?.movement || mov,
        nextCorrelativos: nextCorrelativosOut,
      });
    }

    if (action === "annul_caja_movement") {
      const id = String(payload.id || payload.movId || "");
      await appendPosEvent(
        tenant,
        "annul_caja_movement",
        `annul:${id}`,
        { id },
        actor,
        false
      );
      return NextResponse.json({ ok: true, id });
    }

    if (action === "delete_caja_recibo") {
      const uid = String(payload.uid || "").trim();
      const id = String(payload.id || "").trim();
      const numeroCompleto = String(payload.numeroCompleto || "").trim().toUpperCase();
      const cajaId = String(payload.cajaId || "").trim();
      if (!uid && !id && !numeroCompleto) {
        return NextResponse.json(
          { ok: false, message: "Falta identificar el recibo a eliminar." },
          { status: 400 }
        );
      }
      const dedupeKey = `del_recibo:${uid || id || numeroCompleto}`;
      await appendPosEvent(
        tenant,
        "delete_caja_recibo",
        dedupeKey,
        { uid, id, numeroCompleto, cajaId },
        actor,
        false
      );
      return NextResponse.json({
        ok: true,
        deleted: { uid, id, numeroCompleto, cajaId },
      });
    }

    if (action === "update_comprobante_medio_pago") {
      const id = String(payload.id || "");
      const numeroCompleto = String(payload.numeroCompleto || "");
      let updated: AnyObj | null = null;
      for (const cKey of ALL_CAJA_IDS) {
        for (const row of db.comprobantesPorCaja[cKey] || []) {
          if (String(row.id) === id || (numeroCompleto && String(row.numeroCompleto) === numeroCompleto)) {
            updated = {
              ...row,
              medioPago: payload.medioPago ?? row.medioPago,
              ...(payload.payment ? { payment: payload.payment } : {}),
              ...(payload.pagos ? { pagos: payload.pagos } : {}),
            };
          }
        }
      }
      await appendPosEvent(
        tenant,
        "update_comprobante_medio_pago",
        `mp:${id || numeroCompleto}:${Date.now()}`,
        {
          id,
          numeroCompleto,
          medioPago: payload.medioPago,
          payment: payload.payment,
          pagos: payload.pagos,
        },
        actor,
        false
      );
      return NextResponse.json({ ok: true, comprobante: updated });
    }

    if (action === "close_caja_turno" || action === "save_cierre") {
      const cierreIn = (payload.cierre || payload) as AnyObj;
      const incomingUid = String(cierreIn.uid || "").trim();
      const existingByUid = incomingUid
        ? db.cierresCajaCentral.find((c: AnyObj) => c && String(c.uid || "") === incomingUid)
        : null;

      if (existingByUid) {
        const nextMaxPlanilla = db.cierresCajaCentral.reduce(
          (mx: number, c: AnyObj) => Math.max(mx, Number(c?.numeroPlanilla || 0)),
          0
        );
        return NextResponse.json({
          ok: true,
          alreadyExists: true,
          cierre: existingByUid,
          nextNumero: nextMaxPlanilla + 1,
          cierresCajaCentral: db.cierresCajaCentral,
          aperturasCajaCentral: db.aperturasCajaCentral,
          efectivoInicialPorCaja: db.efectivoInicialPorCaja,
        });
      }

      const maxPlanilla = db.cierresCajaCentral.reduce(
        (mx: number, c: AnyObj) => Math.max(mx, Number(c?.numeroPlanilla || 0)),
        0
      );
      const nowIso = new Date().toISOString();
      const savedCierre: AnyObj = {
        ...cierreIn,
        id: cierreIn.id || `cierre_${Date.now()}`,
        numeroPlanilla: Math.max(
          Number(cierreIn.numeroPlanilla || 0),
          maxPlanilla + 1
        ),
        createdAt: cierreIn.createdAt || nowIso,
        closedAtIso: cierreIn.closedAtIso || nowIso,
        estadoCentral: cierreIn.estadoCentral || "PENDIENTE",
      };
      delete savedCierre.historicalSync;
      db.cierresCajaCentral.unshift(savedCierre);

      const cKey = String(cierreIn.cajaId || payload.cajaId || "").trim();
      const tipoNorm = String(savedCierre.tipoRendicion || "Cierre de caja")
        .trim()
        .toLowerCase();
      const isFullClose =
        tipoNorm !== "rendición parcial" && tipoNorm !== "rendicion parcial";

      if (!db.efectivoInicialPorCaja || typeof db.efectivoInicialPorCaja !== "object") {
        db.efectivoInicialPorCaja = { caja1: 0, caja2: 0, caja3: 0 };
      }

      const closedMs = Date.parse(String(savedCierre.closedAtIso || "")) || Date.now();
      const hasNewerOpenApertura =
        cKey &&
        db.aperturasCajaCentral.some((ap: AnyObj) => {
          if (!ap || String(ap.cajaId || "") !== cKey || ap.cerradaEnTurno === true) return false;
          const apMs = Date.parse(String(ap.createdAt || ap.openedAtIso || "")) || 0;
          return apMs > closedMs + 60_000;
        });
      const isHistoricalSync = Boolean(
        payload.historicalSync ||
          cierreIn.historicalSync ||
          hasNewerOpenApertura
      );

      if (isFullClose && cKey) {
        if (!isHistoricalSync) {
          db.efectivoInicialPorCaja[cKey] = round2(cierreIn.efectivoCambio || 0);
        }

        // Marcar aperturas de esa caja como cerradas (si es sync histórico, solo las anteriores al cierre)
        for (const ap of db.aperturasCajaCentral) {
          if (ap && String(ap.cajaId || "") === cKey && ap.cerradaEnTurno !== true) {
            if (isHistoricalSync) {
              const apMs = Date.parse(String(ap.createdAt || ap.openedAtIso || "")) || 0;
              if (apMs > closedMs + 60_000) continue;
            }
            ap.cerradaEnTurno = true;
            if (!ap.cerradaPorPlanilla) {
              ap.cerradaPorPlanilla = savedCierre.numeroPlanilla;
            }
            if (!ap.closedAtIso) {
              ap.closedAtIso = savedCierre.closedAtIso || nowIso;
            }
          }
        }

        // Marcar comprobantes del turno de esa caja como cerrados (si es sync histórico, solo anteriores al cierre)
        if (Array.isArray(db.comprobantesPorCaja?.[cKey])) {
          for (const comp of db.comprobantesPorCaja[cKey]) {
            if (comp && !comp.cerradoEnTurno) {
              if (isHistoricalSync) {
                const compMs = Date.parse(String(comp.createdAt || "")) || 0;
                if (compMs > closedMs + 60_000) continue;
              }
              comp.cerradoEnTurno = true;
              if (!comp.cerradoPorPlanilla) {
                comp.cerradoPorPlanilla = savedCierre.numeroPlanilla;
              }
            }
          }
        }

        // Liberar en la tabla users solo si no es un rescate histórico de un turno pasado
        if (!isHistoricalSync) {
          try {
            const closingUser = String(cierreIn.username || actor || "")
              .trim()
              .toLowerCase();
            const allUsers = await listTenantUsersFromDb(tenant);
            for (const u of allUsers) {
              const uKey = String(u.username || "").trim().toLowerCase();
              if (u.cajaAbierta === cKey || (closingUser && uKey === closingUser && u.cajaAbierta === cKey)) {
                await upsertTenantUserInDb(tenant, {
                  ...u,
                  cajaAbierta: null,
                  cajaAbiertaAt: null,
                  actor: closingUser || actor || "sistema",
                });
              }
            }
          } catch {
            // Non-blocking fallback
          }
        }
      }

      const nextMaxPlanilla = db.cierresCajaCentral.reduce(
        (mx: number, c: AnyObj) => Math.max(mx, Number(c?.numeroPlanilla || 0)),
        0
      );

      // Escritura atómica ultrarrápida (~3 KB / ~20 ms) en erp_pos_events:
      // evita reescribir la fila TOAST de 10.4 MB de ventas_db al cerrar turno o rescatar cierres.
      const cierreDedupeKey = `cierre:${
        incomingUid || savedCierre.id || `NP-${savedCierre.numeroPlanilla}`
      }`;
      const evRes = await appendPosEvent(
        tenant,
        "save_cierre",
        cierreDedupeKey,
        {
          cajaId: cKey,
          cierre: savedCierre,
          isFullClose,
          isHistoricalSync,
        },
        actor,
        false
      );

      return NextResponse.json({
        ok: true,
        eventId: evRes.id,
        alreadyExists: !evRes.inserted,
        cierre: evRes.inserted
          ? savedCierre
          : evRes.payload?.cierre || savedCierre,
        historicalSync: isHistoricalSync,
        nextNumero: nextMaxPlanilla + 1,
        cierresCajaCentral: db.cierresCajaCentral,
        aperturasCajaCentral: db.aperturasCajaCentral,
        efectivoInicialPorCaja: db.efectivoInicialPorCaja,
      });
    }

    if (action === "force_close_apertura_caja") {
      const cKey = String(payload.cajaId || "").trim();
      if (!cKey) {
        return NextResponse.json(
          { ok: false, message: "Falta indicar la caja a liberar." },
          { status: 400 }
        );
      }
      const nowIso = new Date().toISOString();
      let closedCount = 0;
      for (const ap of db.aperturasCajaCentral) {
        if (ap && String(ap.cajaId || "") === cKey && ap.cerradaEnTurno !== true) {
          ap.cerradaEnTurno = true;
          ap.closedAtIso = nowIso;
          ap.closedByAdmin = actor;
          closedCount++;
        }
      }
      try {
        const allUsers = await listTenantUsersFromDb(tenant);
        for (const u of allUsers) {
          if (u.cajaAbierta === cKey) {
            await upsertTenantUserInDb(tenant, {
              ...u,
              cajaAbierta: null,
              cajaAbiertaAt: null,
              actor: actor || "sistema",
            });
          }
        }
      } catch {}
      return commitVentas(
        "force_close_apertura_caja",
        {
          cajaId: cKey,
          closedCount,
          aperturasCajaCentral: db.aperturasCajaCentral,
          efectivoInicialPorCaja: db.efectivoInicialPorCaja,
        },
        ["aperturasCajaCentral"]
      );
    }

    if (action === "save_apertura_caja" || action === "open_caja_turno") {
      const apIn = (payload.apertura || payload) as AnyObj;
      const cKey = String(apIn.cajaId || payload.cajaId || "caja1").trim();
      const apUser = String(apIn.username || actor || "").trim().toLowerCase();

      // Auto-sanear aperturas viejas anteriores al último Cierre de Caja de esa terminal
      const lastFullCierre = db.cierresCajaCentral.find(
        (c: AnyObj) =>
          c &&
          String(c.cajaId || "") === cKey &&
          String(c.tipoRendicion || "Cierre de caja").toLowerCase() !== "rendición parcial" &&
          String(c.tipoRendicion || "Cierre de caja").toLowerCase() !== "rendicion parcial"
      );
      const lastCloseMs = lastFullCierre
        ? Date.parse(String(lastFullCierre.createdAt || lastFullCierre.closedAtIso || "")) || 0
        : 0;
      const lastFullPlanNum = lastFullCierre
        ? Number(lastFullCierre.numeroPlanilla || lastFullCierre.id || 0)
        : 0;
      for (const ap of db.aperturasCajaCentral) {
        if (ap && String(ap.cajaId || "") === cKey && ap.cerradaEnTurno !== true && lastCloseMs > 0) {
          if (lastFullPlanNum > 0 && Number(ap.cierreAnteriorPlanilla || 0) === lastFullPlanNum) {
            continue;
          }
          const apMs = Date.parse(String(ap.createdAt || ap.openedAtIso || "")) || 0;
          if (apMs > 0 && apMs <= lastCloseMs) {
            ap.cerradaEnTurno = true;
          }
        }
      }

      const activeExisting = db.aperturasCajaCentral.find(
        (a: AnyObj) => a && String(a.cajaId || "") === cKey && a.cerradaEnTurno !== true
      );
      if (activeExisting) {
        const existingOwner = String(activeExisting.username || "").trim().toLowerCase();
        if (existingOwner && apUser && existingOwner !== apUser) {
          return NextResponse.json({
            ok: false,
            alreadyOpened: true,
            apertura: activeExisting,
            aperturasCajaCentral: db.aperturasCajaCentral,
            efectivoInicialPorCaja: db.efectivoInicialPorCaja,
          });
        }
        // Si es doble click del mismo usuario en el mismo turno, actualizar sin duplicar fila
        Object.assign(activeExisting, {
          ...apIn,
          id: activeExisting.id,
          uid: activeExisting.uid || apIn.uid,
          cajaId: cKey,
          cerradaEnTurno: false,
        });
        if (!db.efectivoInicialPorCaja) {
          db.efectivoInicialPorCaja = { caja1: 0, caja2: 0, caja3: 0 };
        }
        db.efectivoInicialPorCaja[cKey] = round2(
          apIn.efectivoConfirmado ?? apIn.efectivoInicial ?? apIn.importe ?? 0
        );
        return commitVentas(
          action,
          {
            apertura: activeExisting,
            aperturasCajaCentral: db.aperturasCajaCentral,
            efectivoInicialPorCaja: db.efectivoInicialPorCaja,
          },
          ["aperturasCajaCentral", "efectivoInicialPorCaja"]
        );
      }

      const savedAp: AnyObj = {
        ...apIn,
        id: apIn.id || `ap_${Date.now()}`,
        cajaId: cKey,
        cerradaEnTurno: false,
        createdAt: new Date().toISOString(),
      };
      db.aperturasCajaCentral.unshift(savedAp);
      if (!db.efectivoInicialPorCaja) {
        db.efectivoInicialPorCaja = { caja1: 0, caja2: 0, caja3: 0 };
      }
      db.efectivoInicialPorCaja[cKey] = round2(
        apIn.efectivoConfirmado ?? apIn.efectivoInicial ?? apIn.importe ?? 0
      );

      // Sincronizar también en la tabla users qué usuario abrió esta caja
      if (apUser) {
        try {
          const allUsers = await listTenantUsersFromDb(tenant);
          for (const u of allUsers) {
            const uKey = String(u.username || "").trim().toLowerCase();
            if (uKey === apUser) {
              await upsertTenantUserInDb(tenant, {
                ...u,
                cajaAbierta: cKey,
                cajaAbiertaAt: savedAp.openedAtIso || savedAp.createdAt,
                actor: apUser,
              });
            } else if (u.cajaAbierta === cKey) {
              await upsertTenantUserInDb(tenant, {
                ...u,
                cajaAbierta: null,
                cajaAbiertaAt: null,
                actor: apUser,
              });
            }
          }
        } catch {}
      }

      return commitVentas(
        action,
        {
          apertura: savedAp,
          aperturasCajaCentral: db.aperturasCajaCentral,
          efectivoInicialPorCaja: db.efectivoInicialPorCaja,
        },
        ["aperturasCajaCentral", "efectivoInicialPorCaja"]
      );
    }

    if (action === "update_apertura_caja") {
      const id = String(payload.id || payload.aperturaId || "");
      const target = db.aperturasCajaCentral.find(
        (a: AnyObj) => String(a.id) === id
      );
      if (target) {
        Object.assign(target, payload.patch || payload.apertura || {});
        if (payload.efectivoInicial !== undefined) {
          target.efectivoInicial = round2(payload.efectivoInicial);
          const cKey = String(target.cajaId || "caja1");
          if (!db.efectivoInicialPorCaja) {
            db.efectivoInicialPorCaja = { caja1: 0, caja2: 0, caja3: 0 };
          }
          db.efectivoInicialPorCaja[cKey] = target.efectivoInicial;
        }
      }
      return commitVentas(
        "update_apertura_caja",
        {
          apertura: target || null,
          aperturasCajaCentral: db.aperturasCajaCentral,
          efectivoInicialPorCaja: db.efectivoInicialPorCaja,
        },
        ["aperturasCajaCentral", "efectivoInicialPorCaja"]
      );
    }

    if (action === "log_generic_code_20") {
      const mode = String(payload.mode || "increment").trim().toLowerCase();
      const rawUser = String(
        payload.username || payload.userKey || req.headers.get("x-erp-user") || actor || "sistema"
      )
        .trim()
        .toLowerCase()
        .replace(/^@+/, "");
      const userKey = rawUser || "sistema";
      const displayName = String(payload.displayName || payload.usuario || actor || userKey)
        .trim()
        .toUpperCase();
      const cajaId = String(payload.cajaId || "caja1").trim();
      const explanation = String(payload.explanation || "").trim().slice(0, 500);
      const detalleEscrito = String(payload.detalleEscrito || "").trim().slice(0, 200);

      if (!db.genericCode20Counters || typeof db.genericCode20Counters !== "object") {
        db.genericCode20Counters = {};
      }
      if (!Array.isArray(db.genericCode20Explanations)) {
        db.genericCode20Explanations = [];
      }

      const arNow = new Date(Date.now() - 3 * 60 * 60 * 1000);
      const yyyy = arNow.getUTCFullYear();
      const mm = String(arNow.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(arNow.getUTCDate()).padStart(2, "0");
      const hh = String(arNow.getUTCHours()).padStart(2, "0");
      const mi = String(arNow.getUTCMinutes()).padStart(2, "0");
      const fechaIso = `${yyyy}-${mm}-${dd}`;
      const fechaHora = `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
      const nowIso = new Date().toISOString();

      if (mode === "update_explanation") {
        const entryId = String(payload.entryId || "").trim();
        let target = entryId
          ? db.genericCode20Explanations.find((e: AnyObj) => e && String(e.id) === entryId)
          : null;
        if (!target) {
          target = db.genericCode20Explanations.find(
            (e: AnyObj) => e && String(e.userKey || "").toLowerCase() === userKey
          );
        }
        if (target) {
          target.explanation = explanation;
          if (detalleEscrito) target.detalleEscrito = detalleEscrito;
          target.updatedAt = nowIso;
        } else {
          const fallbackId = entryId || `GC20-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
          db.genericCode20Explanations.unshift({
            id: fallbackId,
            fechaIso,
            fechaHora,
            userKey,
            username: userKey,
            displayName,
            cajaId,
            usageCount: Number(db.genericCode20Counters[userKey] || 1),
            explanation,
            detalleEscrito,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        if (db.genericCode20Explanations.length > 1500) {
          db.genericCode20Explanations.length = 1500;
        }
        return commitVentas(
          "log_generic_code_20",
          {
            entryId: target?.id || entryId,
            explanation,
            genericCode20Explanations: db.genericCode20Explanations,
          },
          ["genericCode20Explanations"]
        );
      }

      // Inicializar contador histórico por usuario la primera vez si aún no existe
      if (typeof db.genericCode20Counters[userKey] !== "number") {
        let baseline = 0;
        const seenHist = new Set<string>();
        const normU = (v: unknown) =>
          String(v || "")
            .trim()
            .toLowerCase()
            .replace(/^@+/, "");
        const matchesUser = (rec: AnyObj) => {
          const u1 = normU(rec?.username || rec?.userKey || rec?.usuarioKey);
          const u2 = normU(rec?.usuario || rec?.userDisplay || rec?.vendedor);
          return (
            (u1 && u1 === userKey) ||
            (u2 && (u2 === userKey || u2 === displayName.toLowerCase()))
          );
        };
        const isGenericIt = (it: AnyObj) => {
          if (!it || typeof it !== "object") return false;
          const aid = Number(it.artId ?? it.a ?? it.id) || 0;
          if (aid === 7860) return false;
          const rawC = String(it.c ?? it.codigo ?? "").replace(/\D/g, "").replace(/^0+/, "");
          if (rawC === "3000") return false;
          if (aid === 4407 || rawC === "20" || Boolean(it.isGeneric)) return true;
          const nm = String(it.n ?? it.nombre ?? "").trim().toUpperCase();
          return nm === "ART. GENERICO" || nm === "ARTICULO GENERICO" || nm === "ARTÍCULO GENÉRICO";
        };
        const compsObj = db.comprobantesPorCaja && typeof db.comprobantesPorCaja === "object"
          ? db.comprobantesPorCaja
          : {};
        for (const cKey of ALL_CAJA_IDS) {
          const arr = Array.isArray(compsObj[cKey]) ? compsObj[cKey] : [];
          for (const sale of arr) {
            if (!sale || !Array.isArray(sale.items) || !matchesUser(sale)) continue;
            const et = String(sale.entryType || "venta").toLowerCase();
            if (et === "recibo" || et === "retiro") continue;
            const pv = String(sale.pv || "0002").replace(/\D/g, "").padStart(4, "0");
            const nro = Number(sale.nro || 0);
            sale.items.forEach((it: AnyObj, idx: number) => {
              if (!isGenericIt(it)) return;
              const k = `${pv}-${nro}-${idx}`;
              if (seenHist.has(k)) return;
              seenHist.add(k);
              baseline += 1;
            });
          }
        }
        const logArr = Array.isArray(db.genericCode20Log) ? db.genericCode20Log : [];
        logArr.forEach((row: AnyObj, idx: number) => {
          if (!row || !matchesUser(row)) return;
          const pv = String(row.pv || "0002").replace(/\D/g, "").padStart(4, "0");
          const nro = Number(row.nro || 0);
          const k = `${pv}-${nro}-${Number(row.itemIdx ?? idx)}`;
          if (seenHist.has(k)) return;
          seenHist.add(k);
          baseline += 1;
        });
        db.genericCode20Counters[userKey] = baseline;
      }

      const nextCount = Number(db.genericCode20Counters[userKey] || 0) + 1;
      db.genericCode20Counters[userKey] = nextCount;
      const entryId = `GC20-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      db.genericCode20Explanations.unshift({
        id: entryId,
        fechaIso,
        fechaHora,
        userKey,
        username: userKey,
        displayName,
        cajaId,
        usageCount: nextCount,
        explanation,
        detalleEscrito,
        createdAt: nowIso,
      });
      if (db.genericCode20Explanations.length > 1500) {
        db.genericCode20Explanations.length = 1500;
      }

      return commitVentas(
        "log_generic_code_20",
        {
          count: nextCount,
          entryId,
          userKey,
          displayName,
          genericCode20Counters: db.genericCode20Counters,
          genericCode20Explanations: db.genericCode20Explanations,
        },
        ["genericCode20Counters", "genericCode20Explanations"]
      );
    }

    if (action === "save_fondos_state") {
      db.fondosDb = payload.fondosDb ?? payload.fondos ?? payload;
      return commitVentas("save_fondos_state", { fondosDb: db.fondosDb }, ["fondosDb"]);
    }

    if (action === "confirm_cierre_central" || action === "update_cierre_central") {
      const id = String(payload.id || payload.cierreId || "");
      const target = db.cierresCajaCentral.find(
        (c: AnyObj) =>
          String(c.id) === id ||
          Number(c.numeroPlanilla) === Number(payload.numeroPlanilla || -1)
      );
      if (target) {
        Object.assign(target, payload.patch || payload.cierre || {});
        if (action === "confirm_cierre_central" || payload.confirmar) {
          target.estadoCentral = "CONFIRMADO";
          target.confirmadoAt = new Date().toISOString();
          target.confirmadoPor = actor;
        }
      }
      return commitVentas(
        action,
        {
          cierre: target || null,
          cierresCajaCentral: db.cierresCajaCentral,
        },
        ["cierresCajaCentral"]
      );
    }

    return commitVentas(action || "ventas_update", {});
  }

  return NextResponse.json(
    { ok: false, message: "Método no permitido" },
    { status: 405 }
  );
}
