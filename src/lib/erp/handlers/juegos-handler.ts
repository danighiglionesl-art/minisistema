import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  canSessionAccessTenantModuleAsync,
  getTenantDoc,
  getTenantMediaFromDb,
  listCatalogDeltas,
  listPendingPosEvents,
  patchTenantDocKeys,
  putTenantDoc,
  putTenantMediaInDb,
} from "../supabase-server";
import { applyCatalogDeltas, applyPendingStockDeltas } from "./catalog-handler";
import {
  buildAlcoholicArticleIdsSet,
  extractClientBirthDateRaw,
  isAlcoholicArticleOrPremio,
  isAlcoholRestrictedByBirthDate,
  isMinorFromBirthDate,
} from "../alcohol-age-guard";
import {
  addDaysIsoBingo,
  buildBingoEditionStats,
  buildDefaultBingoState,
  createPlayerBingoCard,
  DEFAULT_BINGO_DURACION_DIAS,
  evaluateBingoBallOnCard,
  getBingoDaysRemaining,
  isBingoEditionFinished,
  MAX_BINGO_DURACION_DIAS,
  MIN_BINGO_DURACION_DIAS,
  normalizeBingoState,
  pickBingoBallForOutcome,
  type BingoStateRecord,
} from "../bingo-utils";
import type { ErpTenantRecord } from "../types";

type AnyObj = Record<string, any>;

export type JuegoKey = "slots" | "truco" | "ruleta" | "ruleta_casino" | "pool" | "bingo";
export type PremioTipo =
  | "descuento_pct"
  | "premio_catalogo"
  | "producto_venta"
  | "puntos_club"
  | "siga_participando";

export interface SlotPremioConfig {
  id: string;
  nombre: string;
  tipo: PremioTipo;
  valor: number;
  articuloId: number | null;
  articuloCodigo: string;
  articuloNombre: string;
  articuloPrecio: number;
  imagenUrl: string;
  icono: string;
  colorHex: string;
  cantidadPorCiclo: number;
  otorgadosCiclo: number;
  cantidadMaxima: number;
  otorgados: number;
  cadaCuantos: number;
  activo: boolean;
}

export interface JuegoConfigRecord {
  key: JuegoKey;
  nombre: string;
  prefijoCodigo: string;
  implementado: boolean;
  jugadasPorCiclo: number;
  cicloNumero: number;
  jugadasEnCiclo: number;
  casillerosRueda?: number;
  plenosPorJugada?: number;
  totalParticipantes: number;
  seqCodigo: number;
  premios: SlotPremioConfig[];
}

export interface ClubFidelCanjePrizeItem {
  movId: number;
  articuloId: number | null;
  articuloCodigo: string;
  articuloNombre: string;
  cantidad: number;
  puntos: number;
}

export interface PremioEmitidoRecord {
  id: string;
  codigo: string;
  juegoKey: JuegoKey | "club_fidel";
  juegoNombre: string;
  premioId: string;
  premioNombre: string;
  tipo: PremioTipo;
  valor: number;
  articuloId: number | null;
  articuloCodigo: string;
  articuloNombre: string;
  articuloPrecio: number;
  imagenUrl: string;
  participanteNumero: number;
  clienteId: number | null;
  clienteCodigo: string;
  clienteNombre: string;
  clienteDni: string;
  clienteRegistradoWeb: boolean;
  esDemo: boolean;
  origen: "app" | "kiosco_windows" | "club_fidel_canje";
  estado: "PENDIENTE" | "CANJEADO" | "ANULADO" | "VENCIDO" | "DEMO";
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  redeemedBy: string | null;
  comprobanteNumero: string | null;
  canjeItems?: ClubFidelCanjePrizeItem[];
  canjeMovIds?: number[];
  puntosCanjeados?: number;
  cantidadPremio?: number;
  multiplicador?: number;
  bingoHitType?: "numero" | "linea" | "carton_lleno";
}

export interface CicloCompletadoPremioItem {
  premioId: string;
  nombre: string;
  tipo: PremioTipo;
  valor: number;
  previstos: number;
  otorgados: number;
}

export interface CicloCompletadoInforme {
  id: string;
  cicloNumero: number;
  siguienteCicloNumero: number;
  iniciadoAt: string;
  finalizadoAt: string;
  juegoFinalNombre: string;
  jugadasPrevistas: number;
  jugadasRealizadas: number;
  totalPremiosPrevistos: number;
  totalPremiosOtorgados: number;
  totalSigaParticipando: number;
  detallePremios: CicloCompletadoPremioItem[];
  leidoPorAdmin: boolean;
  leidoAt: string | null;
  leidoPor: string | null;
}

export interface PremiosPoolRecord {
  jugadasPorCiclo: number;
  cicloNumero: number;
  jugadasEnCiclo: number;
  totalParticipantes: number;
  cicloIniciadoAt?: string;
  premios: SlotPremioConfig[];
}

export interface JuegosSorteosDb {
  version: number;
  updatedAt: string;
  activo: boolean;
  juegoVigente: JuegoKey;
  maxJugadasPorDia: number;
  validezDiasCodigo: number;
  permitirModoKioscoSinLogin: boolean;
  tituloPublico: string;
  premiosPool: PremiosPoolRecord;
  juegos: Record<JuegoKey, JuegoConfigRecord>;
  codigos: PremioEmitidoRecord[];
  ciclosInformes: CicloCompletadoInforme[];
  jugadasDiarias: Record<string, number>;
  trucoUsedHands?: string[];
  poolUsedHands?: string[];
  bingoState?: BingoStateRecord;
}

const VALID_JUEGO_KEYS: JuegoKey[] = [
  "slots",
  "truco",
  "ruleta",
  "ruleta_casino",
  "pool",
  "bingo",
];
const DEFAULT_PLENOS_RULETA = 3;
const MIN_PLENOS_RULETA = 3;
const MAX_PLENOS_RULETA = 12;

function pickCasinoWinningNumber(won: boolean, chosen: number[]): number {
  const chosenSet = new Set(chosen);
  if (won && chosen.length > 0) {
    return chosen[crypto.randomInt(0, chosen.length)];
  }
  const nonChosen: number[] = [];
  for (let n = 0; n <= 36; n++) {
    if (!chosenSet.has(n)) nonChosen.push(n);
  }
  if (nonChosen.length === 0) return crypto.randomInt(0, 37);
  return nonChosen[crypto.randomInt(0, nonChosen.length)];
}
const VALID_PREMIO_TIPOS: PremioTipo[] = [
  "descuento_pct",
  "premio_catalogo",
  "producto_venta",
  "puntos_club",
  "siga_participando",
];

function isArticlePremioTipo(tipo: string | PremioTipo | undefined | null): boolean {
  return tipo === "premio_catalogo" || tipo === "producto_venta";
}
const UNREGISTERED_REGISTRATION_DAYS = 7;

// DNI de prueba/demostración: siempre habilitado sin límite diario, pero sus premios NO son canjeables.
const DEMO_UNLIMITED_DNI = "22523947";

function todayArgentinaIso(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

function getArDatePartsForJuegos(): { iso: string; fmt: string; hora: string } {
  const d = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return {
    iso: `${y}-${m}-${day}`,
    fmt: `${day}/${m}/${y}`,
    hora: `${hh}:${mm}`,
  };
}

function addDaysToIsoJuegos(isoDate: string, days: number): { iso: string; fmt: string } {
  const baseMs = Date.parse(`${isoDate}T12:00:00Z`);
  const target = new Date((Number.isFinite(baseMs) ? baseMs : Date.now()) + Math.max(1, days) * 86_400_000);
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, "0");
  const day = String(target.getUTCDate()).padStart(2, "0");
  return {
    iso: `${y}-${m}-${day}`,
    fmt: `${day}/${m}/${y}`,
  };
}

async function creditClubFidelPrizePoints(
  tenant: ErpTenantRecord,
  rec: PremioEmitidoRecord,
  clientHint: {
    clienteId?: number | null;
    clienteCodigo?: string;
    clienteNombre?: string;
    clienteDni?: string;
  },
  actor = "auto_club_fidel"
): Promise<{
  ok: boolean;
  accredited: boolean;
  alreadyAccredited?: boolean;
  puntos: number;
  saldoPuntos?: number;
}> {
  const puntos = cleanInt(rec.valor, 0, 10_000_000);
  if (rec.tipo !== "puntos_club" || puntos <= 0 || rec.esDemo) {
    return { ok: false, accredited: false, puntos: 0 };
  }
  const fallbackCliDb = {
    clientes: [] as AnyObj[],
    movimientosFidelizacion: [] as AnyObj[],
    movimientosCtaCte: [] as AnyObj[],
    fidelizacionConfig: { porcentajeCompra: 0.8, diasVigencia: 365 },
  };
  const { payload: cliDb } = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallbackCliDb, {
    bypassTrustWindow: true,
  });
  if (!Array.isArray(cliDb.clientes)) cliDb.clientes = [];
  if (!Array.isArray(cliDb.movimientosFidelizacion)) cliDb.movimientosFidelizacion = [];
  if (!Array.isArray(cliDb.movimientosCtaCte)) cliDb.movimientosCtaCte = [];

  const targetId = Number(clientHint.clienteId || rec.clienteId || 0);
  const targetCod = String(clientHint.clienteCodigo || rec.clienteCodigo || "").trim();
  const targetDocKeys = new Set<string>(extractDocKeys(clientHint.clienteDni || rec.clienteDni || ""));

  let clientIdx = -1;
  if (targetId > 1) {
    clientIdx = cliDb.clientes.findIndex((c: AnyObj) => {
      if (!isRealRegisteredClientRecord(c)) return false;
      const aliasIds = Array.isArray(c.aliasIds) ? c.aliasIds.map((x: unknown) => Number(x)) : [];
      return Number(c.id || 0) === targetId || aliasIds.includes(targetId);
    });
  }
  if (clientIdx < 0 && targetCod && targetCod !== "1" && targetCod !== "2") {
    clientIdx = cliDb.clientes.findIndex((c: AnyObj) => {
      if (!isRealRegisteredClientRecord(c)) return false;
      const aliasCods = Array.isArray(c.aliasCodigos) ? c.aliasCodigos.map((x: unknown) => String(x)) : [];
      return String(c.codigo || c.co || "").trim() === targetCod || aliasCods.includes(targetCod);
    });
  }
  if (clientIdx < 0 && targetDocKeys.size > 0) {
    clientIdx = cliDb.clientes.findIndex((c: AnyObj) => {
      if (!isRealRegisteredClientRecord(c)) return false;
      const cKeys = extractDocKeys(c.nroDoc || c.nd || c.cuit || c.dni || "");
      return cKeys.some((k) => targetDocKeys.has(k));
    });
  }

  if (clientIdx < 0) {
    return { ok: false, accredited: false, puntos };
  }

  const cliRef = cliDb.clientes[clientIdx];
  const cId = Number(cliRef.id || 0);
  const prizeCodeUpper = String(rec.codigo || "").trim().toUpperCase();
  const compLabel = `PREMIO JUEGO ${prizeCodeUpper}`;

  const already = cliDb.movimientosFidelizacion.find((fm: AnyObj) => {
    if (!fm || String(fm.tipo || "").toUpperCase() !== "SUMA") return false;
    const fmCode = String(fm.premioCodigo || "").trim().toUpperCase();
    const fmComp = String(fm.comprobante || "").trim().toUpperCase();
    return (
      (prizeCodeUpper && fmCode === prizeCodeUpper) ||
      (prizeCodeUpper && fmComp.includes(prizeCodeUpper))
    );
  });
  if (already) {
    return {
      ok: true,
      accredited: true,
      alreadyAccredited: true,
      puntos: Math.round(Number(already.puntos || puntos)),
      saldoPuntos: Math.max(0, Math.round(Number(cliRef.puntosFidelizacion || 0))),
    };
  }

  const diasVigencia = Math.max(
    1,
    Math.round(Number(cliDb.fidelizacionConfig?.diasVigencia ?? 365))
  );
  const { iso: todayIso, fmt: todayFmt, hora } = getArDatePartsForJuegos();
  const { iso: vencIso, fmt: vencFmt } = addDaysToIsoJuegos(todayIso, diasVigencia);
  const maxFid = cliDb.movimientosFidelizacion.reduce(
    (m: number, x: AnyObj) => Math.max(m, Number(x?.id || 0)),
    0
  );
  const newFidMov: AnyObj = {
    id: maxFid + 1,
    cId,
    clienteId: cId,
    dni: String(cliRef.nroDoc || rec.clienteDni || ""),
    clienteNombre: String(cliRef.nombre || rec.clienteNombre || ""),
    tipo: "SUMA",
    fechaEmision: todayFmt,
    fechaEmisionIso: todayIso,
    hora,
    fechaVencimiento: vencFmt,
    fechaVencIso: vencIso,
    montoCompra: 0,
    importeCompra: 0,
    porcentajeAplicado: 0,
    puntos,
    puntosConsumidos: 0,
    puntosRestantes: puntos,
    comprobante: compLabel,
    premioCodigo: prizeCodeUpper,
    canalEnviado: "JUEGOS",
    obs: `PREMIO ${(rec.juegoNombre || "JUEGOS").toUpperCase()}: ${(rec.premioNombre || "").toUpperCase()}`.trim(),
    usuario: actor,
  };
  cliDb.movimientosFidelizacion.push(newFidMov);

  // Recalcular totales de fidelización del cliente (idéntico a clientes-handler.ts)
  const cDoc = cleanDniDigits(cliRef.nroDoc || cliRef.nd || "");
  let vigentes = 0;
  let acumulados = 0;
  let canjeados = 0;
  let descontadosNc = 0;
  for (const mRow of cliDb.movimientosFidelizacion) {
    if (!mRow) continue;
    const mCid = Number(mRow.cId ?? mRow.clienteId ?? 0);
    const mDoc = cleanDniDigits(mRow.dni || "");
    if (mCid !== cId && (!cDoc || cDoc.length < 6 || mDoc !== cDoc)) continue;
    const t = String(mRow.tipo || "").toUpperCase();
    const pv = Math.round(Number(mRow.puntos || 0));
    if (t === "SUMA" && pv > 0) {
      acumulados += pv;
      const rem = Math.round(Number(mRow.puntosRestantes ?? pv));
      const vIso = String(mRow.fechaVencIso ?? mRow.fechaVencimientoIso ?? "2099-12-31");
      if (rem > 0 && (!vIso || vIso >= todayIso)) vigentes += rem;
    } else if (t === "CANJE") {
      canjeados += Math.abs(pv);
    } else if (t === "NOTA_CREDITO") {
      descontadosNc += Math.abs(pv);
    }
  }
  cliRef.puntosFidelizacion = Math.max(0, vigentes);
  cliRef.puntosAcumuladosHist = Math.max(0, acumulados - descontadosNc);
  cliRef.puntosCanjeadosHist = canjeados;
  cliRef.ultimoMovFidelizacion = todayFmt;

  cliDb.updatedAt = new Date().toISOString();
  cliDb.totalClientes = cliDb.clientes.length;
  cliDb.totalProveedores = cliDb.clientes.filter((c: AnyObj) => c.esProveedor && !c.bajaLogica).length;
  cliDb.totalMovimientosCtaCte = cliDb.movimientosCtaCte.length;
  cliDb.lastModifiedBy = actor;
  cliDb.lastAction = "credit_juegos_fidel_points";

  await patchTenantDocKeys(
    tenant,
    "clientes_db",
    {
      updatedAt: cliDb.updatedAt,
      totalClientes: cliDb.totalClientes,
      totalProveedores: cliDb.totalProveedores,
      totalMovimientosCtaCte: cliDb.totalMovimientosCtaCte,
      lastModifiedBy: actor,
      lastAction: "credit_juegos_fidel_points",
      clientes: cliDb.clientes,
      movimientosFidelizacion: cliDb.movimientosFidelizacion,
    },
    cliDb,
    actor,
    "credit_juegos_fidel_points"
  );

  return {
    ok: true,
    accredited: true,
    alreadyAccredited: false,
    puntos,
    saldoPuntos: cliRef.puntosFidelizacion,
  };
}

function buildClubFidelCanjePrizeRecordsFromDb(cliDb: AnyObj): PremioEmitidoRecord[] {
  const movs = Array.isArray(cliDb?.movimientosFidelizacion) ? cliDb.movimientosFidelizacion : [];
  const clientes = Array.isArray(cliDb?.clientes) ? cliDb.clientes : [];
  const cliById = new Map<number, AnyObj>();
  for (const c of clientes) {
    const cid = Number(c?.id || 0);
    if (cid > 0) cliById.set(cid, c);
  }

  const groups = new Map<string, AnyObj[]>();
  for (const m of movs) {
    if (!m || String(m.tipo || "").toUpperCase() !== "CANJE") continue;
    if (m.anulado === true || String(m.estado || "APLICADO").toUpperCase() === "ANULADO") continue;
    const mId = Number(m.id || 0);
    const rawTk = String(m.nroTicketCanje || "").trim().toUpperCase();
    const ticketCode = rawTk || (mId > 0 ? `CJ-${String(mId).padStart(5, "0")}` : "");
    if (!ticketCode) continue;
    const arr = groups.get(ticketCode) || [];
    arr.push(m);
    groups.set(ticketCode, arr);
  }

  const records: PremioEmitidoRecord[] = [];
  for (const [ticketCode, rows] of groups.entries()) {
    const pendingRows = rows.filter(
      (r) => String(r.estadoEntrega || "PENDIENTE").trim().toUpperCase() !== "ENTREGADO"
    );
    const isPending = pendingRows.length > 0;
    const activeRows = isPending ? pendingRows : rows;
    const first = activeRows[0] || rows[0];
    if (!first) continue;

    const cid = Number(first.cId ?? first.clienteId ?? first.clientId ?? 0) || null;
    const cliObj = cid ? cliById.get(cid) || null : null;
    const clienteCodigo = String(
      first.clienteCodigo || cliObj?.codigo || cliObj?.co || (cid ? String(cid) : "")
    ).trim();
    const clienteNombre = String(
      first.clienteNombre || cliObj?.nombre || cliObj?.no || ""
    ).trim();
    const clienteDni = String(
      first.dni || cliObj?.nroDoc || cliObj?.nd || cliObj?.cuit || ""
    ).trim();

    const canjeItems: ClubFidelCanjePrizeItem[] = activeRows.map((r) => {
      const artIdRaw = Number(r.artId ?? r.articuloId ?? 0);
      const qty = Math.max(1, Number(r.cantidad || 1));
      const artNombre = String(
        r.artNombre || r.productoNombre || r.detalle || "PRODUCTO CANJE CLUB FIDEL"
      ).trim();
      return {
        movId: Number(r.id || 0),
        articuloId: artIdRaw > 0 ? artIdRaw : null,
        articuloCodigo: String(r.artCodigo ?? r.articuloCodigo ?? "").trim(),
        articuloNombre: artNombre,
        cantidad: qty,
        puntos: Math.abs(Math.round(Number(r.puntos || 0))),
      };
    });

    const totalPuntos = canjeItems.reduce((acc, it) => acc + it.puntos, 0);
    const summaryLabel = canjeItems
      .map((it) => `${it.cantidad > 1 ? `${it.cantidad}x ` : ""}${it.articuloNombre}`)
      .join(" + ");
    const firstItem = canjeItems[0];
    const createdIso =
      String(first.fechaEmisionIso || "").trim() ||
      (typeof first.createdAt === "string" ? first.createdAt : "");

    records.push({
      id: `club_fidel_${ticketCode}`,
      codigo: ticketCode,
      juegoKey: "club_fidel",
      juegoNombre: "Club Fidel",
      premioId: `club_fidel:${ticketCode}`,
      premioNombre: summaryLabel || "CANJE CLUB FIDEL",
      tipo: "premio_catalogo",
      valor: 0,
      articuloId: firstItem?.articuloId ?? null,
      articuloCodigo: firstItem?.articuloCodigo || "",
      articuloNombre: firstItem?.articuloNombre || summaryLabel || "CANJE CLUB FIDEL",
      articuloPrecio: 0,
      imagenUrl: "",
      participanteNumero: 0,
      clienteId: cid,
      clienteCodigo,
      clienteNombre,
      clienteDni,
      clienteRegistradoWeb: true,
      esDemo: false,
      origen: "club_fidel_canje",
      estado: isPending ? "PENDIENTE" : "CANJEADO",
      createdAt: createdIso,
      expiresAt: "",
      redeemedAt: isPending ? null : String(first.entregadoAt || first.fechaEntrega || "") || null,
      redeemedBy: isPending ? null : String(first.entregadoPor || "") || null,
      comprobanteNumero: isPending
        ? null
        : String(first.comprobanteEntrega || first.comprobante || "") || null,
      canjeItems,
      canjeMovIds: activeRows.map((r) => Number(r.id || 0)).filter((n) => n > 0),
      puntosCanjeados: totalPuntos,
    });
  }

  return records;
}

async function loadClubFidelCanjePrizeRecords(tenant: ErpTenantRecord): Promise<{
  cliDb: AnyObj;
  records: PremioEmitidoRecord[];
}> {
  const fallbackCliDb = {
    clientes: [] as AnyObj[],
    movimientosFidelizacion: [] as AnyObj[],
    movimientosCtaCte: [] as AnyObj[],
    fidelizacionConfig: { porcentajeCompra: 0.8, diasVigencia: 365 },
  };
  const { payload: cliDb } = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallbackCliDb, {
    bypassTrustWindow: true,
  });
  if (!Array.isArray(cliDb.clientes)) cliDb.clientes = [];
  if (!Array.isArray(cliDb.movimientosFidelizacion)) cliDb.movimientosFidelizacion = [];
  if (!Array.isArray(cliDb.movimientosCtaCte)) cliDb.movimientosCtaCte = [];
  return {
    cliDb,
    records: buildClubFidelCanjePrizeRecordsFromDb(cliDb),
  };
}

function isClubFidelCanjeAlcoholic(
  rec: PremioEmitidoRecord,
  alcoholArtIds: Set<number> | null
): boolean {
  if (isEmittedPrizeAlcoholic(rec, alcoholArtIds)) return true;
  if (Array.isArray(rec.canjeItems)) {
    for (const it of rec.canjeItems) {
      if (Number(it.articuloId) > 0 && alcoholArtIds?.has(Number(it.articuloId))) return true;
      if (isAlcoholicArticleOrPremio({ nombre: it.articuloNombre, articuloNombre: it.articuloNombre })) {
        return true;
      }
    }
  }
  return false;
}

function fmtDateAr(iso: string): string {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso).slice(0, 10);
}

function cleanDniDigits(raw: unknown): string {
  const d = String(raw || "").replace(/\D/g, "");
  // Si ingresó CUIT/CUIL de 11 dígitos (ej. 20225239478), extraer los 8 dígitos centrales del DNI
  if (d.length === 11 && /^(20|23|24|27|30|33|34)/.test(d)) {
    return d.slice(2, 10);
  }
  return d;
}

function extractDocKeys(raw: unknown): string[] {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits || /^0+$/.test(digits)) return [];
  const keys = new Set<string>();
  keys.add(digits);
  const noZeros = digits.replace(/^0+/, "");
  if (noZeros.length >= 6) keys.add(noZeros);
  if (digits.length === 11 && /^(20|23|24|27|30|33|34)/.test(digits)) {
    const mid = digits.slice(2, 10);
    keys.add(mid);
    const midNoZeros = mid.replace(/^0+/, "");
    if (midNoZeros.length >= 6) keys.add(midNoZeros);
  }
  return Array.from(keys);
}

function isRealRegisteredClientRecord(cli: AnyObj | null | undefined): boolean {
  if (!cli || typeof cli !== "object") return false;
  if (Number(cli.bajaLogica ?? cli.bl ?? 0) === 1 || cli.activo === false) return false;
  const cod = String(cli.codigo ?? cli.co ?? "").trim();
  if (cod === "1" || cod === "2") return false;
  const nom = String(cli.nombre ?? cli.no ?? "").trim().toUpperCase();
  if (!nom || nom === "CONSUMIDOR FINAL" || nom === "CLIENTE OCASIONAL") return false;
  const docKeys = extractDocKeys(cli.nroDoc || cli.nd || cli.cuit || cli.dni || "");
  if (docKeys.length === 0) return false;
  return true;
}

function isClientRegisteredOnWeb(cli: AnyObj | null | undefined): boolean {
  if (!isRealRegisteredClientRecord(cli)) return false;
  return true;
}

async function lookupClientWebStatusByDni(
  tenant: ErpTenantRecord,
  rawDni: string,
  hintClientId?: number | null,
  hintClientCodigo?: string
): Promise<{
  found: boolean;
  registeredWeb: boolean;
  clienteId: number | null;
  clienteCodigo: string;
  clienteNombre: string;
  fechaNacimiento: string;
  esMenorDe18: boolean;
  docKeys: string[];
}> {
  const targetKeys = new Set<string>(extractDocKeys(rawDni));
  const cleanHintId = Number(hintClientId || 0) || 0;
  const cleanHintCod = String(hintClientCodigo || "").trim();
  if (
    targetKeys.size === 0 &&
    cleanHintId <= 1 &&
    (!cleanHintCod || cleanHintCod === "1" || cleanHintCod === "2")
  ) {
    return {
      found: false,
      registeredWeb: false,
      clienteId: null,
      clienteCodigo: "",
      clienteNombre: "",
      fechaNacimiento: "",
      esMenorDe18: false,
      docKeys: [],
    };
  }
  try {
    const { payload: cliDb } = await getTenantDoc<AnyObj>(tenant, "clientes_db", {
      clientes: [],
    });
    const list: AnyObj[] = Array.isArray(cliDb?.clientes) ? cliDb.clientes : [];
    let bestMatch: AnyObj | null = null;
    for (const c of list) {
      if (!isRealRegisteredClientRecord(c)) continue;
      const cId = Number(c.id || 0);
      const cCod = String(c.codigo ?? c.co ?? "").trim();
      const cKeys = extractDocKeys(c.nroDoc || c.nd || c.cuit || c.dni || "");
      const matchesById = cleanHintId > 1 && cId === cleanHintId;
      const matchesByCod =
        Boolean(cleanHintCod) &&
        cleanHintCod !== "1" &&
        cleanHintCod !== "2" &&
        cCod === cleanHintCod;
      const matchesByDoc =
        targetKeys.size > 0 && cKeys.some((k) => targetKeys.has(k));
      if (matchesById || matchesByCod || matchesByDoc) {
        bestMatch = c;
        for (const k of cKeys) targetKeys.add(k);
        if (matchesById || matchesByDoc) break;
      }
    }
    if (!bestMatch) {
      return {
        found: false,
        registeredWeb: false,
        clienteId: null,
        clienteCodigo: "",
        clienteNombre: "",
        fechaNacimiento: "",
        esMenorDe18: false,
        docKeys: Array.from(targetKeys),
      };
    }
    const fechaNacimiento = extractClientBirthDateRaw(bestMatch);
    const esMenorDe18 = isAlcoholRestrictedByBirthDate(fechaNacimiento, todayArgentinaIso());
    return {
      found: true,
      registeredWeb: true,
      clienteId: bestMatch.id ? Number(bestMatch.id) : null,
      clienteCodigo: String(bestMatch.codigo || bestMatch.co || ""),
      clienteNombre: String(bestMatch.nombre || bestMatch.no || "").trim(),
      fechaNacimiento,
      esMenorDe18,
      docKeys: Array.from(targetKeys),
    };
  } catch {
    return {
      found: false,
      registeredWeb: false,
      clienteId: null,
      clienteCodigo: "",
      clienteNombre: "",
      fechaNacimiento: "",
      esMenorDe18: false,
      docKeys: Array.from(targetKeys),
    };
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

const PRODUCT_IMG_BASE =
  "https://ghrxmirhilrlveqyyscq.supabase.co/storage/v1/object/public/erp-product-images/";

function resolveServerArticleImageUrl(art: AnyObj): string {
  const raw = String(art?.im ?? "").trim();
  if (raw) {
    if (
      /^https?:\/\//i.test(raw) ||
      raw.startsWith("/") ||
      raw.startsWith("assets/") ||
      raw.startsWith("data:image/")
    ) {
      return raw;
    }
    return PRODUCT_IMG_BASE + encodeURIComponent(raw);
  }
  const bcArr = Array.isArray(art?.bc) ? art.bc : [];
  const mainBc = bcArr.length > 0 && bcArr[0]?.c ? String(bcArr[0].c) : "";
  const query = `${mainBc ? mainBc + " " : ""}${String(art?.n ?? art?.no ?? "")} supermercado producto fondo blanco`.trim();
  const hostIdx = ((Number(art?.id) || 1) % 4) + 1;
  return `https://tse${hostIdx}.mm.bing.net/th?q=${encodeURIComponent(query)}&w=400&h=400&c=7&rs=1&p=0`;
}

async function loadLiveCanjeCatalogWithStock(tenant: ErpTenantRecord) {
  const [{ payload: rawCatalog }, catalogDeltas, pendingStockEvents] = await Promise.all([
    getTenantDoc<AnyObj>(tenant, "catalog_db", { articulos: [] }),
    listCatalogDeltas(tenant),
    listPendingPosEvents(tenant, "catalog"),
  ]);
  const withDeltas = applyCatalogDeltas(rawCatalog || { articulos: [] }, catalogDeltas);
  const mergedCatalog = applyPendingStockDeltas(
    withDeltas,
    pendingStockEvents,
    false,
    catalogDeltas
  );
  const arts: AnyObj[] = Array.isArray(mergedCatalog?.articulos)
    ? mergedCatalog.articulos
    : [];

  const stockByArtId = new Map<number, number>();
  type LiveCatalogItem = {
    id: number;
    c: string;
    n: string;
    p1f: number;
    sf: number;
    im: string;
    ims: string | null;
    resolvedImageUrl: string;
    cfid: number;
    bc: AnyObj[];
  };
  const canjeArticulos: LiveCatalogItem[] = [];
  const saleArticulos: LiveCatalogItem[] = [];

  for (const a of arts) {
    if (!a || typeof a !== "object") continue;
    const aid = Number(a.id || 0);
    if (aid <= 0 || aid === 4407) continue;
    const isBaja = Number(a.bl ?? 0) === 1;
    const sf = round3(a.sf ?? 0);
    stockByArtId.set(aid, isBaja ? 0 : sf);
    if (isBaja) continue;
    // Igual que Carrito Web: solo mostrar productos con stock positivo (> 0)
    if (sf <= 0) continue;
    const itemObj: LiveCatalogItem = {
      id: aid,
      c: String(a.c ?? a.co ?? "").trim(),
      n: String(a.n ?? a.no ?? "").trim(),
      p1f: round2(a.p1f ?? 0),
      sf,
      im: String(a.im ?? "").trim(),
      ims: a.ims ? String(a.ims) : null,
      resolvedImageUrl: resolveServerArticleImageUrl(a),
      cfid: Number(a.cfid ?? 0) === 1 ? 1 : 0,
      bc: Array.isArray(a.bc) ? a.bc.slice(0, 1) : [],
    };
    saleArticulos.push(itemObj);
    if (itemObj.cfid === 1) {
      canjeArticulos.push(itemObj);
    }
  }

  canjeArticulos.sort((a, b) =>
    a.n.localeCompare(b.n, "es-AR", { sensitivity: "base" })
  );
  saleArticulos.sort((a, b) =>
    a.n.localeCompare(b.n, "es-AR", { sensitivity: "base" })
  );

  const alcoholArtIds = buildAlcoholicArticleIdsSet(mergedCatalog);

  return { canjeArticulos, saleArticulos, stockByArtId, alcoholArtIds };
}

function isPremioEligibleForAge(
  premio: SlotPremioConfig,
  esMenorDe18: boolean,
  alcoholArtIds: Set<number> | null
): boolean {
  if (!esMenorDe18) return true;
  if (premio.tipo === "siga_participando" || premio.tipo === "puntos_club") return true;
  if (Number(premio.articuloId) > 0 && alcoholArtIds?.has(Number(premio.articuloId))) {
    return false;
  }
  if (
    isAlcoholicArticleOrPremio({
      nombre: premio.nombre,
      articuloNombre: premio.articuloNombre,
      soloMayores18: (premio as AnyObj).soloMayores18,
    })
  ) {
    return false;
  }
  return true;
}

function isEmittedPrizeAlcoholic(
  rec: PremioEmitidoRecord | null | undefined,
  alcoholArtIds: Set<number> | null
): boolean {
  if (!rec) return false;
  if (rec.tipo === "descuento_pct" || rec.tipo === "puntos_club") return false;
  if (Number(rec.articuloId) > 0 && alcoholArtIds?.has(Number(rec.articuloId))) {
    return true;
  }
  return isAlcoholicArticleOrPremio({
    nombre: rec.premioNombre,
    articuloNombre: rec.articuloNombre,
  });
}

function cleanInt(v: unknown, min = 0, max = 9999999): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

const DEFAULT_JUGADAS_POR_CICLO = 1000;

function buildDefaultSlotsPremios(): SlotPremioConfig[] {
  return [
    {
      id: "sl_dto_10",
      nombre: "10% de Descuento",
      tipo: "descuento_pct",
      valor: 10,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "10%",
      colorHex: "#d4a017",
      cantidadPorCiclo: 100,
      otorgadosCiclo: 0,
      cantidadMaxima: 100,
      otorgados: 0,
      cadaCuantos: 10,
      activo: true,
    },
    {
      id: "sl_dto_20",
      nombre: "20% de Descuento",
      tipo: "descuento_pct",
      valor: 20,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "20%",
      colorHex: "#16a34a",
      cantidadPorCiclo: 30,
      otorgadosCiclo: 0,
      cantidadMaxima: 30,
      otorgados: 0,
      cadaCuantos: 33,
      activo: true,
    },
    {
      id: "sl_siga",
      nombre: "Siga Participando",
      tipo: "siga_participando",
      valor: 0,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "🍀",
      colorHex: "#64748b",
      cantidadPorCiclo: 870,
      otorgadosCiclo: 0,
      cantidadMaxima: 870,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    },
  ];
}

const DEFAULT_CASILLEROS_RUEDA = 12;

function buildDefaultRuletaPremios(): SlotPremioConfig[] {
  return [
    {
      id: "rf_dto_10",
      nombre: "10% de Descuento",
      tipo: "descuento_pct",
      valor: 10,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "10%",
      colorHex: "#d4a017",
      cantidadPorCiclo: 100,
      otorgadosCiclo: 0,
      cantidadMaxima: 100,
      otorgados: 0,
      cadaCuantos: 10,
      activo: true,
    },
    {
      id: "rf_dto_20",
      nombre: "20% de Descuento",
      tipo: "descuento_pct",
      valor: 20,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "20%",
      colorHex: "#16a34a",
      cantidadPorCiclo: 30,
      otorgadosCiclo: 0,
      cantidadMaxima: 30,
      otorgados: 0,
      cadaCuantos: 33,
      activo: true,
    },
    {
      id: "rf_siga",
      nombre: "Siga Participando",
      tipo: "siga_participando",
      valor: 0,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "🍀",
      colorHex: "#64748b",
      cantidadPorCiclo: 870,
      otorgadosCiclo: 0,
      cantidadMaxima: 870,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    },
  ];
}

function buildDefaultTrucoPremios(): SlotPremioConfig[] {
  return [
    {
      id: "tr_dto_10",
      nombre: "10% de Descuento",
      tipo: "descuento_pct",
      valor: 10,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "10%",
      colorHex: "#d4a017",
      cantidadPorCiclo: 120,
      otorgadosCiclo: 0,
      cantidadMaxima: 120,
      otorgados: 0,
      cadaCuantos: 8,
      activo: true,
    },
    {
      id: "tr_dto_20",
      nombre: "20% de Descuento",
      tipo: "descuento_pct",
      valor: 20,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "20%",
      colorHex: "#16a34a",
      cantidadPorCiclo: 40,
      otorgadosCiclo: 0,
      cantidadMaxima: 40,
      otorgados: 0,
      cadaCuantos: 25,
      activo: true,
    },
    {
      id: "tr_siga",
      nombre: "Siga Participando",
      tipo: "siga_participando",
      valor: 0,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "🍀",
      colorHex: "#64748b",
      cantidadPorCiclo: 840,
      otorgadosCiclo: 0,
      cantidadMaxima: 840,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    },
  ];
}

interface TrucoCardDto {
  palo: "espada" | "basto" | "oro" | "copa";
  valor: number;
}

interface TrucoHandTokenPayload {
  handId: string;
  tenantSlug: string;
  dni: string;
  isDemo: boolean;
  origen: "app" | "kiosco_windows";
  clienteId: number | null;
  clienteCodigo: string;
  clienteNombre: string;
  clienteRegistradoWeb: boolean;
  esMenorDe18?: boolean;
  exp: number;
}

function getTrucoTokenSecret(): string {
  return (
    process.env.ERP_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "minisistema-truco-hmac-v1"
  );
}

function signTrucoHandToken(payload: TrucoHandTokenPayload): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getTrucoTokenSecret())
    .update(b64)
    .digest("base64url");
  return `${b64}.${sig}`;
}

function verifyTrucoHandToken(token: string): TrucoHandTokenPayload | null {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  if (!b64 || !sig) return null;
  const expected = crypto
    .createHmac("sha256", getTrucoTokenSecret())
    .update(b64)
    .digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as TrucoHandTokenPayload;
    if (!parsed || !parsed.handId || !parsed.dni || !parsed.exp) return null;
    if (Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

interface PoolHandTokenPayload {
  handId: string;
  tenantSlug: string;
  dni: string;
  isDemo: boolean;
  origen: "app" | "kiosco_windows";
  clienteId: number | null;
  clienteCodigo: string;
  clienteNombre: string;
  clienteRegistradoWeb: boolean;
  esMenorDe18?: boolean;
  width: number;
  height: number;
  x0: number;
  y0: number;
  dx0: number;
  dy0: number;
  correctPocket: PoolPocketId;
  exp: number;
}

type PoolPocketId = "A" | "B" | "C" | "D" | "E" | "F";
const POOL_WIDTH = 8;
const POOL_HEIGHT = 5;
const VALID_POOL_POCKETS: PoolPocketId[] = ["A", "B", "C", "D", "E", "F"];
const POOL_POCKET_COORDS: Record<PoolPocketId, [number, number]> = {
  A: [0, 0],
  B: [POOL_WIDTH / 2, 0],
  C: [POOL_WIDTH, 0],
  D: [0, POOL_HEIGHT],
  E: [POOL_WIDTH / 2, POOL_HEIGHT],
  F: [POOL_WIDTH, POOL_HEIGHT],
};

function simulatePoolTrajectory(
  x0: number,
  y0: number,
  dx0: number,
  dy0: number
): { pocket: PoolPocketId; bounces: number; steps: number } | null {
  let x = x0;
  let y = y0;
  let dx = dx0;
  let dy = dy0;
  let bounces = 0;
  let steps = 0;
  while (steps < 200) {
    x += dx;
    y += dy;
    steps++;
    for (const pk of VALID_POOL_POCKETS) {
      const [px, py] = POOL_POCKET_COORDS[pk];
      if (x === px && y === py) {
        return { pocket: pk, bounces, steps };
      }
    }
    let bounced = false;
    if (x === 0 || x === POOL_WIDTH) {
      dx = -dx;
      bounced = true;
    }
    if (y === 0 || y === POOL_HEIGHT) {
      dy = -dy;
      bounced = true;
    }
    if (bounced) bounces++;
  }
  return null;
}

function generateRandomPoolPuzzle(): {
  width: number;
  height: number;
  x0: number;
  y0: number;
  dx0: number;
  dy0: number;
  correctPocket: PoolPocketId;
  bounces: number;
} {
  const byPocket: Record<PoolPocketId, Array<{ x0: number; y0: number; dx0: number; dy0: number; bounces: number }>> = {
    A: [],
    B: [],
    C: [],
    D: [],
    E: [],
    F: [],
  };
  for (let x = 1; x < POOL_WIDTH; x++) {
    for (let y = 1; y < POOL_HEIGHT; y++) {
      for (const dx of [-1, 1]) {
        for (const dy of [-1, 1]) {
          const sim = simulatePoolTrajectory(x, y, dx, dy);
          if (sim && sim.bounces >= 2 && sim.bounces <= 7) {
            byPocket[sim.pocket].push({ x0: x, y0: y, dx0: dx, dy0: dy, bounces: sim.bounces });
          }
        }
      }
    }
  }
  // Seleccionar primero un agujero A..F equiprobable (1/6 cada uno) para que los 6 agujeros salgan parejo
  const nonEmptyPockets = VALID_POOL_POCKETS.filter((pk) => byPocket[pk].length > 0);
  const chosenPocket = nonEmptyPockets[crypto.randomInt(0, nonEmptyPockets.length)];
  const candidates = byPocket[chosenPocket];
  const pick = candidates[crypto.randomInt(0, candidates.length)];
  return {
    width: POOL_WIDTH,
    height: POOL_HEIGHT,
    x0: pick.x0,
    y0: pick.y0,
    dx0: pick.dx0,
    dy0: pick.dy0,
    correctPocket: chosenPocket,
    bounces: pick.bounces,
  };
}

function signPoolHandToken(payload: PoolHandTokenPayload): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getTrucoTokenSecret())
    .update(`pool:${b64}`)
    .digest("base64url");
  return `${b64}.${sig}`;
}

function verifyPoolHandToken(token: string): PoolHandTokenPayload | null {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  if (!b64 || !sig) return null;
  const expected = crypto
    .createHmac("sha256", getTrucoTokenSecret())
    .update(`pool:${b64}`)
    .digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as PoolHandTokenPayload;
    if (!parsed || !parsed.handId || !parsed.dni || !parsed.exp) return null;
    if (!VALID_POOL_POCKETS.includes(parsed.correctPocket)) return null;
    if (Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function dealTrucoSixCards(): {
  userCards: TrucoCardDto[];
  aiCards: TrucoCardDto[];
  aiIsMano: boolean;
} {
  const palos: TrucoCardDto["palo"][] = ["espada", "basto", "oro", "copa"];
  const valores = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12];
  const deck: TrucoCardDto[] = [];
  for (const palo of palos) {
    for (const valor of valores) {
      deck.push({ palo, valor });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return {
    userCards: deck.slice(0, 3),
    aiCards: deck.slice(3, 6),
    aiIsMano: crypto.randomInt(0, 2) === 1,
  };
}

function buildDefaultDb(): JuegosSorteosDb {
  const defaultPremios = buildDefaultSlotsPremios();
  const premiosPool: PremiosPoolRecord = {
    jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
    cicloNumero: 1,
    jugadasEnCiclo: 0,
    totalParticipantes: 0,
    cicloIniciadoAt: new Date().toISOString(),
    premios: defaultPremios,
  };
  const db: JuegosSorteosDb = {
    version: 4,
    updatedAt: new Date().toISOString(),
    activo: true,
    juegoVigente: "slots",
    maxJugadasPorDia: 1,
    validezDiasCodigo: 7,
    permitirModoKioscoSinLogin: true,
    tituloPublico: "Juegos y Premios",
    premiosPool,
    juegos: {
      slots: {
        key: "slots",
        nombre: "Slots",
        prefijoCodigo: "SL",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
      truco: {
        key: "truco",
        nombre: "Truco",
        prefijoCodigo: "TR",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
      ruleta: {
        key: "ruleta",
        nombre: "Rueda de la Fortuna",
        prefijoCodigo: "RF",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        casillerosRueda: DEFAULT_CASILLEROS_RUEDA,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
      ruleta_casino: {
        key: "ruleta_casino",
        nombre: "Ruleta",
        prefijoCodigo: "RL",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        plenosPorJugada: DEFAULT_PLENOS_RULETA,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
      pool: {
        key: "pool",
        nombre: "Pool",
        prefijoCodigo: "PL",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
      bingo: {
        key: "bingo",
        nombre: "Bingo",
        prefijoCodigo: "BG",
        implementado: true,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: defaultPremios.map((p) => ({ ...p })),
      },
    },
    codigos: [],
    ciclosInformes: [],
    jugadasDiarias: {},
    bingoState: buildDefaultBingoState(todayArgentinaIso()),
  };
  return db;
}

function normalizePremio(
  raw: AnyObj,
  idx: number,
  jugadasPorCiclo = DEFAULT_JUGADAS_POR_CICLO
): SlotPremioConfig {
  const tipoRaw = String(raw?.tipo || "descuento_pct").trim() as PremioTipo;
  const tipo: PremioTipo = VALID_PREMIO_TIPOS.includes(tipoRaw)
    ? tipoRaw
    : "descuento_pct";
  const valor =
    tipo === "descuento_pct"
      ? Math.max(0, Math.min(100, round2(raw?.valor)))
      : tipo === "puntos_club"
        ? cleanInt(raw?.valor, 0, 10_000_000)
        : 0;
  const defaultIcono =
    tipo === "descuento_pct"
      ? `${valor || 10}%`
      : tipo === "puntos_club"
        ? `${(valor || 100).toLocaleString("es-AR")} pts`
        : tipo === "producto_venta"
          ? "🛒"
          : tipo === "premio_catalogo"
            ? "🎁"
            : "🍀";

  let cantidadPorCiclo = 0;
  if (tipo !== "siga_participando") {
    if (raw?.cantidadPorCiclo !== undefined && raw?.cantidadPorCiclo !== null) {
      cantidadPorCiclo = cleanInt(raw.cantidadPorCiclo, 0, 1000000);
    } else if (cleanInt(raw?.cantidadMaxima, 0, 1000000) > 0) {
      cantidadPorCiclo = cleanInt(raw.cantidadMaxima, 1, jugadasPorCiclo);
    } else if (cleanInt(raw?.cadaCuantos, 0, 1000000) > 0) {
      cantidadPorCiclo = Math.max(
        1,
        Math.floor(jugadasPorCiclo / cleanInt(raw.cadaCuantos, 1, 1000000))
      );
    } else {
      cantidadPorCiclo = 1;
    }
  }
  const otorgados = cleanInt(raw?.otorgados, 0, 9999999);
  const otorgadosCiclo =
    raw?.otorgadosCiclo !== undefined && raw?.otorgadosCiclo !== null
      ? cleanInt(raw.otorgadosCiclo, 0, 1000000)
      : Math.min(otorgados, tipo === "siga_participando" ? jugadasPorCiclo : cantidadPorCiclo);

  const isArtTipo = isArticlePremioTipo(tipo);
  return {
    id: String(raw?.id || `pr_${Date.now()}_${idx}`).trim(),
    nombre: String(raw?.nombre || "Premio").trim().slice(0, 120),
    tipo,
    valor,
    articuloId: isArtTipo && raw?.articuloId ? Number(raw.articuloId) : null,
    articuloCodigo: isArtTipo ? String(raw?.articuloCodigo || "").trim().slice(0, 30) : "",
    articuloNombre: isArtTipo ? String(raw?.articuloNombre || "").trim().slice(0, 140) : "",
    articuloPrecio: isArtTipo ? Math.max(0, round2(raw?.articuloPrecio)) : 0,
    imagenUrl: String(raw?.imagenUrl || "").trim().slice(0, 500),
    icono: String(raw?.icono || defaultIcono).trim().slice(0, 24),
    colorHex: /^#[0-9a-fA-F]{6}$/.test(String(raw?.colorHex || ""))
      ? String(raw.colorHex)
      : tipo === "siga_participando"
        ? "#64748b"
        : "#d4a017",
    cantidadPorCiclo,
    otorgadosCiclo,
    cantidadMaxima: cantidadPorCiclo,
    otorgados,
    cadaCuantos:
      tipo === "siga_participando" || cantidadPorCiclo <= 0
        ? 0
        : Math.max(1, Math.round(jugadasPorCiclo / cantidadPorCiclo)),
    activo: tipo === "siga_participando" ? true : raw?.activo !== false,
  };
}

function syncPremiosPoolState(pool: PremiosPoolRecord): void {
  pool.jugadasPorCiclo = cleanInt(pool.jugadasPorCiclo || DEFAULT_JUGADAS_POR_CICLO, 10, 1000000);
  pool.cicloNumero = cleanInt(pool.cicloNumero || 1, 1, 9999999);
  pool.jugadasEnCiclo = cleanInt(pool.jugadasEnCiclo || 0, 0, pool.jugadasPorCiclo);
  pool.totalParticipantes = cleanInt(pool.totalParticipantes || 0, 0, 99999999);

  // Asegurar exactamente un premio "Siga Participando" automático
  const sigas = pool.premios.filter((p) => p.tipo === "siga_participando");
  if (sigas.length === 0) {
    pool.premios.push({
      id: "sl_siga",
      nombre: "Siga Participando",
      tipo: "siga_participando",
      valor: 0,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "🍀",
      colorHex: "#64748b",
      cantidadPorCiclo: 0,
      otorgadosCiclo: 0,
      cantidadMaxima: 0,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    });
  } else if (sigas.length > 1) {
    const keepId = sigas[0].id;
    pool.premios = pool.premios.filter(
      (p) => p.tipo !== "siga_participando" || p.id === keepId
    );
  }

  let sumActiveWinning = 0;
  for (const p of pool.premios) {
    if (p.tipo === "siga_participando") continue;
    p.cantidadPorCiclo = cleanInt(p.cantidadPorCiclo, 0, pool.jugadasPorCiclo);
    p.cantidadMaxima = p.cantidadPorCiclo;
    p.cadaCuantos =
      p.cantidadPorCiclo > 0
        ? Math.max(1, Math.round(pool.jugadasPorCiclo / p.cantidadPorCiclo))
        : 0;
    if (p.activo) {
      sumActiveWinning += p.cantidadPorCiclo;
    }
  }

  if (sumActiveWinning > pool.jugadasPorCiclo && sumActiveWinning > 0) {
    const scale = pool.jugadasPorCiclo / sumActiveWinning;
    let adjustedSum = 0;
    for (const p of pool.premios) {
      if (p.tipo === "siga_participando" || !p.activo) continue;
      const nextQty = Math.max(0, Math.floor(p.cantidadPorCiclo * scale));
      p.cantidadPorCiclo = nextQty;
      p.cantidadMaxima = nextQty;
      p.cadaCuantos =
        nextQty > 0 ? Math.max(1, Math.round(pool.jugadasPorCiclo / nextQty)) : 0;
      adjustedSum += nextQty;
    }
    sumActiveWinning = adjustedSum;
  }

  const siga = pool.premios.find((p) => p.tipo === "siga_participando");
  if (siga) {
    siga.activo = true;
    siga.cantidadPorCiclo = Math.max(0, pool.jugadasPorCiclo - sumActiveWinning);
    siga.cantidadMaxima = siga.cantidadPorCiclo;
    siga.cadaCuantos = 0;
  }

  // Si el ciclo alcanzó el límite configurado, reiniciar automáticamente para el siguiente ciclo
  if (pool.jugadasEnCiclo >= pool.jugadasPorCiclo) {
    pool.cicloNumero = cleanInt(pool.cicloNumero, 1) + 1;
    pool.jugadasEnCiclo = 0;
    pool.cicloIniciadoAt = new Date().toISOString();
    for (const p of pool.premios) {
      p.otorgadosCiclo = 0;
    }
  }
}

function isSessionAdministrator(
  session: { username?: string; role?: string } | null | undefined
): boolean {
  if (!session) return false;
  const u = String(session.username || "").trim().toLowerCase();
  if (u === "danielg") return true;
  const r = String(session.role || "").trim().toLowerCase();
  return r === "administrador general" || r === "administrador";
}

function completeCycleAndRecordReport(
  db: JuegosSorteosDb,
  juegoFinalNombre = "Juegos y Sorteos"
): CicloCompletadoInforme | null {
  const pool = db.premiosPool;
  if (!pool || pool.jugadasEnCiclo < pool.jugadasPorCiclo) {
    return null;
  }

  const nowIso = new Date().toISOString();
  const cicloCerrado = cleanInt(pool.cicloNumero || 1, 1, 9999999);
  const jugadasPrevistas = cleanInt(pool.jugadasPorCiclo || DEFAULT_JUGADAS_POR_CICLO, 10, 1000000);
  const jugadasRealizadas = cleanInt(pool.jugadasEnCiclo || jugadasPrevistas, 0, 10000000);

  const detallePremios: CicloCompletadoPremioItem[] = [];
  let totalPremiosPrevistos = 0;
  let totalPremiosOtorgados = 0;
  let sigaOtorgados = 0;

  for (const p of pool.premios || []) {
    if (!p) continue;
    if (p.tipo === "siga_participando") {
      sigaOtorgados += cleanInt(p.otorgadosCiclo, 0, 10000000);
      continue;
    }
    const previstos = p.activo ? cleanInt(p.cantidadPorCiclo, 0, jugadasPrevistas) : 0;
    const otorgados = cleanInt(p.otorgadosCiclo, 0, 10000000);
    if (!p.activo && otorgados === 0) continue;
    totalPremiosPrevistos += previstos;
    totalPremiosOtorgados += otorgados;
    detallePremios.push({
      premioId: String(p.id || ""),
      nombre: String(p.nombre || "Premio").trim().slice(0, 120),
      tipo: p.tipo,
      valor: p.valor || 0,
      previstos,
      otorgados,
    });
  }

  const totalSigaParticipando =
    sigaOtorgados > 0
      ? sigaOtorgados
      : Math.max(0, jugadasRealizadas - totalPremiosOtorgados);

  const report: CicloCompletadoInforme = {
    id: `ciclo_${cicloCerrado}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    cicloNumero: cicloCerrado,
    siguienteCicloNumero: cicloCerrado + 1,
    iniciadoAt: String(pool.cicloIniciadoAt || db.updatedAt || nowIso),
    finalizadoAt: nowIso,
    juegoFinalNombre: String(juegoFinalNombre || "Juegos y Sorteos").trim().slice(0, 80),
    jugadasPrevistas,
    jugadasRealizadas,
    totalPremiosPrevistos,
    totalPremiosOtorgados,
    totalSigaParticipando,
    detallePremios,
    leidoPorAdmin: false,
    leidoAt: null,
    leidoPor: null,
  };

  if (!Array.isArray(db.ciclosInformes)) db.ciclosInformes = [];
  db.ciclosInformes.unshift(report);
  if (db.ciclosInformes.length > 50) {
    db.ciclosInformes = db.ciclosInformes.slice(0, 50);
  }

  syncPremiosPoolState(pool);
  pool.cicloIniciadoAt = nowIso;
  return report;
}

function normalizeCiclosInformes(rawList: unknown): CicloCompletadoInforme[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((r: unknown) => r && typeof r === "object")
    .slice(0, 50)
    .map((r: AnyObj, idx: number) => {
      const cicloNumero = cleanInt(r.cicloNumero || 1, 1, 9999999);
      const detallePremios: CicloCompletadoPremioItem[] = Array.isArray(r.detallePremios)
        ? r.detallePremios
            .filter((d: unknown) => d && typeof d === "object")
            .map((d: AnyObj) => {
              const tRaw = String(d.tipo || "descuento_pct").trim() as PremioTipo;
              return {
                premioId: String(d.premioId || ""),
                nombre: String(d.nombre || "Premio").trim().slice(0, 120),
                tipo: VALID_PREMIO_TIPOS.includes(tRaw) ? tRaw : "descuento_pct",
                valor: round2(d.valor),
                previstos: cleanInt(d.previstos, 0, 10000000),
                otorgados: cleanInt(d.otorgados, 0, 10000000),
              };
            })
        : [];
      return {
        id: String(r.id || `ciclo_${cicloNumero}_${idx}`),
        cicloNumero,
        siguienteCicloNumero: cleanInt(r.siguienteCicloNumero || cicloNumero + 1, 1, 9999999),
        iniciadoAt: String(r.iniciadoAt || ""),
        finalizadoAt: String(r.finalizadoAt || ""),
        juegoFinalNombre: String(r.juegoFinalNombre || "Juegos y Sorteos").trim().slice(0, 80),
        jugadasPrevistas: cleanInt(r.jugadasPrevistas, 0, 10000000),
        jugadasRealizadas: cleanInt(r.jugadasRealizadas, 0, 10000000),
        totalPremiosPrevistos: cleanInt(r.totalPremiosPrevistos, 0, 10000000),
        totalPremiosOtorgados: cleanInt(r.totalPremiosOtorgados, 0, 10000000),
        totalSigaParticipando: cleanInt(r.totalSigaParticipando, 0, 10000000),
        detallePremios,
        leidoPorAdmin: Boolean(r.leidoPorAdmin),
        leidoAt: r.leidoAt ? String(r.leidoAt) : null,
        leidoPor: r.leidoPor ? String(r.leidoPor) : null,
      };
    });
}

function mirrorPoolToGames(db: JuegosSorteosDb): void {
  const pool = db.premiosPool;
  for (const key of VALID_JUEGO_KEYS) {
    const g = db.juegos[key];
    if (!g) continue;
    g.jugadasPorCiclo = pool.jugadasPorCiclo;
    g.cicloNumero = pool.cicloNumero;
    g.jugadasEnCiclo = pool.jugadasEnCiclo;
    g.totalParticipantes = pool.totalParticipantes;
    g.premios = pool.premios.map((p) => ({ ...p }));
  }
}

function computeCycleStats(pool: Pick<PremiosPoolRecord, "jugadasPorCiclo" | "cicloNumero" | "jugadasEnCiclo" | "premios">) {
  const jugadasPorCiclo = cleanInt(pool.jugadasPorCiclo || DEFAULT_JUGADAS_POR_CICLO, 10, 1000000);
  const jugadasEnCiclo = cleanInt(pool.jugadasEnCiclo || 0, 0, jugadasPorCiclo);
  const jugadasRestantes = Math.max(0, jugadasPorCiclo - jugadasEnCiclo);
  let premiosAsignadosCiclo = 0;
  let premiosEntregadosCiclo = 0;
  let premiosRestantesCiclo = 0;

  for (const p of pool.premios || []) {
    if (p.tipo === "siga_participando" || !p.activo) continue;
    const qty = cleanInt(p.cantidadPorCiclo, 0, jugadasPorCiclo);
    const given = cleanInt(p.otorgadosCiclo, 0, jugadasPorCiclo);
    premiosAsignadosCiclo += qty;
    premiosEntregadosCiclo += Math.min(qty, given);
    premiosRestantesCiclo += Math.max(0, qty - given);
  }

  const sigaAsignadasCiclo = Math.max(0, jugadasPorCiclo - premiosAsignadosCiclo);
  const sigaRestantesCiclo = Math.max(0, jugadasRestantes - premiosRestantesCiclo);

  return {
    cicloNumero: cleanInt(pool.cicloNumero || 1, 1, 9999999),
    jugadasPorCiclo,
    jugadasEnCiclo,
    jugadasRestantes,
    premiosAsignadosCiclo,
    premiosEntregadosCiclo,
    premiosRestantesCiclo,
    sigaAsignadasCiclo,
    sigaRestantesCiclo,
  };
}

function normalizeDb(raw: AnyObj | null | undefined): JuegosSorteosDb {
  const def = buildDefaultDb();
  if (!raw || typeof raw !== "object") return def;

  const juegoVigenteRaw = String(raw.juegoVigente || "slots") as JuegoKey;
  const juegoVigente: JuegoKey = VALID_JUEGO_KEYS.includes(juegoVigenteRaw)
    ? juegoVigenteRaw
    : "slots";

  const juegos = { ...def.juegos };
  let sumLegacyParticipants = 0;
  for (const key of VALID_JUEGO_KEYS) {
    const src = raw.juegos && typeof raw.juegos === "object" ? raw.juegos[key] : null;
    if (src && typeof src === "object") {
      const jugadasPorCiclo = cleanInt(
        src.jugadasPorCiclo ?? def.juegos[key].jugadasPorCiclo,
        10,
        1000000
      );
      const totalParticipantes = cleanInt(src.totalParticipantes, 0, 99999999);
      sumLegacyParticipants += totalParticipantes;
      const jugadasEnCiclo =
        src.jugadasEnCiclo !== undefined && src.jugadasEnCiclo !== null
          ? cleanInt(src.jugadasEnCiclo, 0, jugadasPorCiclo)
          : totalParticipantes % jugadasPorCiclo;
      const cicloNumero =
        src.cicloNumero !== undefined && src.cicloNumero !== null
          ? cleanInt(src.cicloNumero, 1, 9999999)
          : Math.floor(totalParticipantes / jugadasPorCiclo) + 1;

      const filteredSrcPremios = Array.isArray(src.premios)
        ? src.premios.filter(
            (p: AnyObj) => String(p?.tipo || "").trim() !== "orden_compra"
          )
        : [];
      const rawPremiosList =
        filteredSrcPremios.length > 0
          ? filteredSrcPremios.map((p: AnyObj, i: number) =>
              normalizePremio(p, i, jugadasPorCiclo)
            )
          : def.juegos[key].premios;
      juegos[key] = {
        key,
        nombre: String(src.nombre || def.juegos[key].nombre).trim(),
        prefijoCodigo: String(src.prefijoCodigo || def.juegos[key].prefijoCodigo)
          .trim()
          .toUpperCase()
          .slice(0, 6),
        implementado: def.juegos[key].implementado,
        jugadasPorCiclo,
        cicloNumero,
        jugadasEnCiclo,
        ...(key === "ruleta"
          ? {
              casillerosRueda: cleanInt(
                src.casillerosRueda ?? DEFAULT_CASILLEROS_RUEDA,
                6,
                24
              ),
            }
          : {}),
        ...(key === "ruleta_casino"
          ? {
              plenosPorJugada: cleanInt(
                src.plenosPorJugada ?? DEFAULT_PLENOS_RULETA,
                MIN_PLENOS_RULETA,
                MAX_PLENOS_RULETA
              ),
            }
          : {}),
        totalParticipantes,
        seqCodigo: cleanInt(src.seqCodigo, 0, 99999999),
        premios: rawPremiosList,
      };
    }
  }

  // Fuente única de premios compartida para todos los juegos:
  // si aún no existe raw.premiosPool, se importa automáticamente lo definido y otorgado en "Slots".
  const rawPool =
    raw.premiosPool && typeof raw.premiosPool === "object"
      ? (raw.premiosPool as AnyObj)
      : null;
  const slotsSrc = juegos.slots;
  const poolJugadasPorCiclo = cleanInt(
    rawPool?.jugadasPorCiclo ?? slotsSrc.jugadasPorCiclo ?? DEFAULT_JUGADAS_POR_CICLO,
    10,
    1000000
  );
  const poolTotalParticipantes = cleanInt(
    rawPool?.totalParticipantes ?? Math.max(slotsSrc.totalParticipantes, sumLegacyParticipants),
    0,
    99999999
  );
  const poolJugadasEnCiclo =
    rawPool?.jugadasEnCiclo !== undefined && rawPool?.jugadasEnCiclo !== null
      ? cleanInt(rawPool.jugadasEnCiclo, 0, poolJugadasPorCiclo)
      : cleanInt(slotsSrc.jugadasEnCiclo, 0, poolJugadasPorCiclo);
  const poolCicloNumero =
    rawPool?.cicloNumero !== undefined && rawPool?.cicloNumero !== null
      ? cleanInt(rawPool.cicloNumero, 1, 9999999)
      : cleanInt(slotsSrc.cicloNumero || 1, 1, 9999999);
  const rawPoolPremios = Array.isArray(rawPool?.premios)
    ? rawPool.premios
        .filter((p: AnyObj) => String(p?.tipo || "").trim() !== "orden_compra")
        .map((p: AnyObj, i: number) => normalizePremio(p, i, poolJugadasPorCiclo))
    : [];
  const premiosPool: PremiosPoolRecord = {
    jugadasPorCiclo: poolJugadasPorCiclo,
    cicloNumero: poolCicloNumero,
    jugadasEnCiclo: poolJugadasEnCiclo,
    totalParticipantes: poolTotalParticipantes,
    cicloIniciadoAt: String(rawPool?.cicloIniciadoAt || raw.updatedAt || def.updatedAt),
    premios:
      rawPoolPremios.length > 0
        ? rawPoolPremios
        : slotsSrc.premios.map((p) => ({ ...p })),
  };
  syncPremiosPoolState(premiosPool);

  const nowMs = Date.now();
  const codigos: PremioEmitidoRecord[] = Array.isArray(raw.codigos)
    ? raw.codigos
        .filter((c: AnyObj) => String(c?.tipo || "").trim() !== "orden_compra")
        .slice(0, 2000)
        .map((c: AnyObj) => {
        const esDemo = Boolean(c?.esDemo) || cleanDniDigits(c?.clienteDni) === DEMO_UNLIMITED_DNI;
        let estado = String(c?.estado || (esDemo ? "DEMO" : "PENDIENTE")).toUpperCase() as PremioEmitidoRecord["estado"];
        const expiresAt = String(c?.expiresAt || "");
        if (
          estado === "PENDIENTE" &&
          expiresAt &&
          !Number.isNaN(Date.parse(expiresAt)) &&
          Date.parse(expiresAt) < nowMs
        ) {
          estado = "VENCIDO";
        }
        return {
          id: String(c?.id || ""),
          codigo: String(c?.codigo || "").trim().toUpperCase(),
          juegoKey: (VALID_JUEGO_KEYS.includes(c?.juegoKey) ? c.juegoKey : "slots") as JuegoKey,
          juegoNombre: String(c?.juegoNombre || "Slots"),
          premioId: String(c?.premioId || ""),
          premioNombre: String(c?.premioNombre || ""),
          tipo: (VALID_PREMIO_TIPOS.includes(c?.tipo) ? c.tipo : "descuento_pct") as PremioTipo,
          valor: round2(c?.valor),
          articuloId: c?.articuloId ? Number(c.articuloId) : null,
          articuloCodigo: String(c?.articuloCodigo || ""),
          articuloNombre: String(c?.articuloNombre || ""),
          articuloPrecio: round2(c?.articuloPrecio),
          imagenUrl: String(c?.imagenUrl || ""),
          participanteNumero: cleanInt(c?.participanteNumero, 0),
          clienteId: c?.clienteId ? Number(c.clienteId) : null,
          clienteCodigo: String(c?.clienteCodigo || ""),
          clienteNombre: String(c?.clienteNombre || "PARTICIPANTE"),
          clienteDni: cleanDniDigits(c?.clienteDni || ""),
          clienteRegistradoWeb: Boolean(c?.clienteRegistradoWeb),
          esDemo,
          origen: c?.origen === "kiosco_windows" ? "kiosco_windows" : "app",
          estado: esDemo ? "DEMO" : estado,
          createdAt: String(c?.createdAt || ""),
          expiresAt,
          redeemedAt: c?.redeemedAt ? String(c.redeemedAt) : null,
          redeemedBy: c?.redeemedBy ? String(c.redeemedBy) : null,
          comprobanteNumero: c?.comprobanteNumero ? String(c.comprobanteNumero) : null,
          ...(Number(c?.cantidadPremio) > 1 ? { cantidadPremio: cleanInt(c.cantidadPremio, 1, 10) } : {}),
          ...(Number(c?.multiplicador) > 1 ? { multiplicador: cleanInt(c.multiplicador, 1, 10) } : {}),
          ...(c?.bingoHitType ? { bingoHitType: c.bingoHitType } : {}),
        };
      })
    : [];

  // Prune jugadasDiarias older than 7 days
  const jugadasDiarias: Record<string, number> = {};
  const cutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  if (raw.jugadasDiarias && typeof raw.jugadasDiarias === "object") {
    for (const [k, v] of Object.entries(raw.jugadasDiarias)) {
      const datePart = k.slice(0, 10);
      const t = Date.parse(`${datePart}T00:00:00Z`);
      if (!Number.isNaN(t) && t >= cutoffMs) {
        jugadasDiarias[k] = cleanInt(v, 0, 99999);
      }
    }
  }

  const normalized: JuegosSorteosDb = {
    version: Math.max(4, Number(raw.version) || 4),
    updatedAt: String(raw.updatedAt || def.updatedAt),
    activo: raw.activo !== false,
    juegoVigente,
    maxJugadasPorDia: 1, // Regla fija: 1 jugada por día por DNI (App + Salón unificados, no acumulativas)
    validezDiasCodigo: cleanInt(raw.validezDiasCodigo ?? 7, 1, 365),
    permitirModoKioscoSinLogin: raw.permitirModoKioscoSinLogin !== false,
    tituloPublico: String(raw.tituloPublico || "Juegos y Premios").trim().slice(0, 80),
    premiosPool,
    juegos,
    codigos,
    ciclosInformes: normalizeCiclosInformes(raw.ciclosInformes),
    jugadasDiarias,
    trucoUsedHands: Array.isArray(raw.trucoUsedHands)
      ? raw.trucoUsedHands.map((x: unknown) => String(x || "")).filter(Boolean).slice(0, 400)
      : [],
    poolUsedHands: Array.isArray(raw.poolUsedHands)
      ? raw.poolUsedHands.map((x: unknown) => String(x || "")).filter(Boolean).slice(0, 400)
      : [],
    bingoState: normalizeBingoState(raw.bingoState, todayArgentinaIso()),
  };
  mirrorPoolToGames(normalized);
  return normalized;
}

function isModuleEnabledForTenant(tenant: ErpTenantRecord): boolean {
  if (tenant.is_base) return true;
  if (tenant.slug === "casanueva") return true;
  const mods = Array.isArray(tenant.enabled_modules) ? tenant.enabled_modules : [];
  return mods.some((k) => k === "juegos_sorteos" || String(k).startsWith("juegos_sorteos:"));
}

function buildPublicPremioView(p: SlotPremioConfig) {
  return {
    id: p.id,
    nombre: p.nombre,
    tipo: p.tipo,
    valor: p.valor,
    articuloId: p.articuloId,
    articuloCodigo: p.articuloCodigo,
    articuloNombre: p.articuloNombre,
    imagenUrl: p.imagenUrl,
    icono: p.icono,
    colorHex: p.colorHex,
    disponible:
      p.activo &&
      (p.tipo === "siga_participando" ||
        (p.cantidadPorCiclo > 0 && p.otorgadosCiclo < p.cantidadPorCiclo)),
  };
}

function pickNonWinningReels(pool: ReturnType<typeof buildPublicPremioView>[]) {
  const sigaItem =
    pool.find((item) => item.tipo === "siga_participando") || {
      id: "sl_siga",
      nombre: "Siga Participando",
      tipo: "siga_participando" as PremioTipo,
      valor: 0,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      imagenUrl: "",
      icono: "🍀",
      colorHex: "#64748b",
      disponible: true,
    };
  return [sigaItem, sigaItem, sigaItem];
}

function buildSummary(db: JuegosSorteosDb) {
  const codigos = (db.codigos || []).filter((c) => !c.esDemo);
  let pendientes = 0;
  let canjeados = 0;
  let vencidos = 0;
  let anulados = 0;
  for (const c of codigos) {
    if (c.estado === "PENDIENTE") pendientes++;
    else if (c.estado === "CANJEADO") canjeados++;
    else if (c.estado === "VENCIDO") vencidos++;
    else if (c.estado === "ANULADO") anulados++;
  }
  const activeGame = db.juegos[db.juegoVigente] || db.juegos.slots;
  const ciclo = computeCycleStats(db.premiosPool);
  return {
    juegoVigente: db.juegoVigente,
    juegoVigenteNombre: activeGame?.nombre || "Slots",
    totalParticipantes: db.premiosPool.totalParticipantes || 0,
    totalCodigosEmitidos: codigos.length,
    pendientes,
    canjeados,
    vencidos,
    anulados,
    ciclo,
  };
}

export async function handleErpJuegos(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  // Fast path: servir imágenes 1:1 de premios guardadas en tenant media
  if (req.method === "GET" && req.nextUrl.searchParams.get("action") === "media") {
    const key = String(req.nextUrl.searchParams.get("key") || "").trim();
    if (!key || !/^juegos_premio_[a-zA-Z0-9_-]+$/.test(key)) {
      return new NextResponse("Not found", { status: 404 });
    }
    const media = await getTenantMediaFromDb(tenant, key);
    if (!media || !media.data_b64) {
      return new NextResponse("Not found", { status: 404 });
    }
    const buf = Buffer.from(media.data_b64, "base64");
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": media.mime_type || "image/webp",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const { payload: rawDb } = await getTenantDoc<AnyObj>(
    tenant,
    "juegos_sorteos_db",
    buildDefaultDb()
  );
  const needsPoolMigrationPersist = Boolean(
    rawDb && typeof rawDb === "object" && !rawDb.premiosPool
  );
  const db = normalizeDb(rawDb);
  const moduleEnabled = isModuleEnabledForTenant(tenant);

  if (req.method === "GET") {
    const action = String(req.nextUrl.searchParams.get("action") || "public_state").trim();

    if (action === "public_state") {
      const clienteId = Number(req.nextUrl.searchParams.get("clienteId") || 0) || 0;
      const clienteDni = cleanDniDigits(req.nextUrl.searchParams.get("clienteDni") || "");
      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const today = todayArgentinaIso();
      const usedToday = clienteDni && !isDemoDni ? Number(db.jugadasDiarias[`${today}|dni:${clienteDni}`] || 0) : 0;
      const remainingToday = isDemoDni ? 999 : Math.max(0, 1 - usedToday);

      const activeGame = db.juegos[db.juegoVigente] || db.juegos.slots;
      const clientAgeCheck =
        !isDemoDni && (clienteDni || clienteId > 1)
          ? await lookupClientWebStatusByDni(tenant, clienteDni, clienteId > 1 ? clienteId : null, "")
          : null;
      const esMenorDe18 = Boolean(clientAgeCheck?.esMenorDe18);
      // Bloquear bebidas alcohólicas tanto para menores de 18 como para DNI aún no registrados (edad no verificada)
      const blockAlcoholPublic =
        !isDemoDni &&
        (esMenorDe18 || ((Boolean(clienteDni) || clienteId > 1) && !clientAgeCheck?.found));
      const hasCatalogPrizes = (db.premiosPool.premios || []).some(
        (p) => p.activo && isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0
      );
      const liveCatalogMeta =
        hasCatalogPrizes || blockAlcoholPublic
          ? await loadLiveCanjeCatalogWithStock(tenant)
          : null;
      const stockMap = liveCatalogMeta ? liveCatalogMeta.stockByArtId : null;
      const alcoholArtIds = liveCatalogMeta ? liveCatalogMeta.alcoholArtIds : null;
      const premiosPublicos = (db.premiosPool.premios || [])
        .filter((p) => {
          if (!p.activo) return false;
          if (
            !isDemoDni &&
            p.tipo !== "siga_participando" &&
            cleanInt(p.otorgadosCiclo, 0) >= cleanInt(p.cantidadPorCiclo, 0)
          ) {
            return false;
          }
          if (!isPremioEligibleForAge(p, blockAlcoholPublic, alcoholArtIds)) return false;
          if (isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0 && stockMap) {
            return (stockMap.get(Number(p.articuloId)) ?? 0) > 0;
          }
          return true;
        })
        .map(buildPublicPremioView);

      // Si el cliente ya está registrado y tenía premios pendientes de Puntos Club Fidel ganados antes de registrarse, acreditarlos automáticamente
      if (clientAgeCheck && clientAgeCheck.registeredWeb && clientAgeCheck.found) {
        const cliDocSet = new Set<string>(clientAgeCheck.docKeys);
        let autoCreditedAny = false;
        for (const c of db.codigos) {
          if (!c || c.esDemo || c.estado !== "PENDIENTE" || c.tipo !== "puntos_club") continue;
          const cKeys = extractDocKeys(c.clienteDni);
          const sameId = Boolean(clientAgeCheck.clienteId) && Number(c.clienteId) === Number(clientAgeCheck.clienteId);
          const sameDoc = cliDocSet.size > 0 && cKeys.some((k) => cliDocSet.has(k));
          if (!sameId && !sameDoc) continue;
          const cred = await creditClubFidelPrizePoints(
            tenant,
            c,
            {
              clienteId: clientAgeCheck.clienteId,
              clienteCodigo: clientAgeCheck.clienteCodigo,
              clienteNombre: clientAgeCheck.clienteNombre,
              clienteDni: c.clienteDni || clienteDni,
            },
            "auto_club_fidel"
          );
          if (cred.ok && cred.accredited) {
            c.clienteRegistradoWeb = true;
            if (clientAgeCheck.clienteId) c.clienteId = clientAgeCheck.clienteId;
            if (clientAgeCheck.clienteCodigo) c.clienteCodigo = clientAgeCheck.clienteCodigo;
            if (clientAgeCheck.clienteNombre) c.clienteNombre = clientAgeCheck.clienteNombre;
            c.estado = "CANJEADO";
            c.redeemedAt = new Date().toISOString();
            c.redeemedBy = "auto_club_fidel";
            c.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
            autoCreditedAny = true;
          }
        }
        if (autoCreditedAny) {
          db.updatedAt = new Date().toISOString();
          await putTenantDoc(tenant, "juegos_sorteos_db", db);
        }
      }

      const misCodigos =
        clienteId > 0 || clienteDni
          ? db.codigos
              .filter(
                (c) =>
                  !c.esDemo &&
                  ((clienteDni && cleanDniDigits(c.clienteDni) === clienteDni) ||
                    (clienteId > 0 && Number(c.clienteId) === clienteId)) &&
                  !(esMenorDe18 && c.estado === "PENDIENTE" && isEmittedPrizeAlcoholic(c, alcoholArtIds))
              )
              .slice(0, 30)
          : [];

      return NextResponse.json(
        {
          ok: true,
          enabled: moduleEnabled,
          activo: db.activo,
          tituloPublico: db.tituloPublico,
          juegoVigente: db.juegoVigente,
          maxJugadasPorDia: 1,
          validezDiasCodigo: db.validezDiasCodigo,
          permitirModoKioscoSinLogin: db.permitirModoKioscoSinLogin,
          isDemoDni,
          esMenorDe18,
          jugadasUsadasHoy: usedToday,
          jugadasRestantesHoy: remainingToday,
          juegoActivo: {
            key: activeGame.key,
            nombre: activeGame.nombre,
            prefijoCodigo: activeGame.prefijoCodigo,
            implementado: activeGame.implementado,
            casillerosRueda:
              activeGame.key === "ruleta"
                ? cleanInt(activeGame.casillerosRueda ?? DEFAULT_CASILLEROS_RUEDA, 6, 24)
                : undefined,
            plenosPorJugada:
              activeGame.key === "ruleta_casino"
                ? cleanInt(
                    activeGame.plenosPorJugada ?? DEFAULT_PLENOS_RULETA,
                    MIN_PLENOS_RULETA,
                    MAX_PLENOS_RULETA
                  )
                : undefined,
            bingoEdition:
              activeGame.key === "bingo" && db.bingoState
                ? {
                    edicionNumero: db.bingoState.edicionNumero,
                    duracionDias: db.bingoState.duracionDias,
                    fechaInicioIso: db.bingoState.fechaInicioIso,
                    fechaFinIso: db.bingoState.fechaFinIso,
                    diasRestantes: getBingoDaysRemaining(db.bingoState, today),
                    finalizado: isBingoEditionFinished(db.bingoState, today),
                    cortadoManualmente: db.bingoState.cortadoManualmente,
                  }
                : undefined,
            premios: premiosPublicos,
          },
          misCodigos,
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    if (action === "bingo_card") {
      const today = todayArgentinaIso();
      if (!db.bingoState) db.bingoState = buildDefaultBingoState(today);
      const bs = db.bingoState;
      const clienteDni = cleanDniDigits(req.nextUrl.searchParams.get("clienteDni") || "");
      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const finalizado = isBingoEditionFinished(bs, today);
      const diasRestantes = getBingoDaysRemaining(bs, today);

      let card = null;
      let dirty = false;
      if (clienteDni && clienteDni.length >= 6 && clienteDni.length <= 10) {
        if (!bs.cartonesPorDni[clienteDni]) {
          bs.cartonesPorDni[clienteDni] = createPlayerBingoCard(clienteDni);
          dirty = true;
        }
        card = bs.cartonesPorDni[clienteDni];
      }

      if (dirty) {
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }

      const usedToday =
        clienteDni && !isDemoDni ? Number(db.jugadasDiarias[`${today}|dni:${clienteDni}`] || 0) : 0;

      return NextResponse.json(
        {
          ok: true,
          esDemo: isDemoDni,
          edition: {
            edicionNumero: bs.edicionNumero,
            duracionDias: bs.duracionDias,
            fechaInicioIso: bs.fechaInicioIso,
            fechaFinIso: bs.fechaFinIso,
            diasRestantes,
            finalizado,
            cortadoManualmente: bs.cortadoManualmente,
          },
          card,
          jugadasUsadasHoy: usedToday,
          jugadasRestantesHoy: isDemoDni ? 999 : Math.max(0, 1 - usedToday),
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    // Authenticated ERP actions
    const session = extractErpSessionFromRequest(req, tenant.slug);
    if (!session) {
      return NextResponse.json(
        { ok: false, message: "Sesión ERP requerida." },
        { status: 401 }
      );
    }

    if (action === "client_prizes") {
      const canPos = await canSessionAccessTenantModuleAsync(session, tenant, [
        "facturacion",
        "juegos_sorteos",
      ]);
      if (!canPos) {
        return NextResponse.json({ ok: false, message: "Sin permiso." }, { status: 403 });
      }
      const reqClienteId = Number(req.nextUrl.searchParams.get("clienteId") || 0) || null;
      const reqClienteCodigo = String(req.nextUrl.searchParams.get("clienteCodigo") || "").trim();
      const reqClienteDni = String(req.nextUrl.searchParams.get("clienteDni") || "").trim();

      const regCheck = await lookupClientWebStatusByDni(
        tenant,
        reqClienteDni,
        reqClienteId,
        reqClienteCodigo
      );
      if (!regCheck.registeredWeb || !regCheck.found) {
        return NextResponse.json(
          {
            ok: true,
            registered: false,
            premios: [],
          },
          { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
        );
      }

      const docKeySet = new Set<string>(regCheck.docKeys);
      if (
        cleanDniDigits(reqClienteDni) === DEMO_UNLIMITED_DNI ||
        docKeySet.has(DEMO_UNLIMITED_DNI)
      ) {
        return NextResponse.json(
          {
            ok: true,
            registered: true,
            clienteId: regCheck.clienteId,
            clienteCodigo: regCheck.clienteCodigo,
            clienteNombre: regCheck.clienteNombre,
            premios: [],
          },
          { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
        );
      }

      const nowMs = Date.now();
      let dirtyLink = false;
      const clientPrizesAlcoholIds = regCheck.esMenorDe18
        ? (await loadLiveCanjeCatalogWithStock(tenant)).alcoholArtIds
        : null;

      const matchingVigentes: PremioEmitidoRecord[] = [];
      for (const c of db.codigos) {
        if (!c || c.esDemo || c.estado !== "PENDIENTE" || String(c.tipo) === "orden_compra") continue;
        if (cleanDniDigits(c.clienteDni) === DEMO_UNLIMITED_DNI) continue;
        if (
          c.expiresAt &&
          !Number.isNaN(Date.parse(c.expiresAt)) &&
          Date.parse(c.expiresAt) < nowMs
        ) {
          c.estado = "VENCIDO";
          dirtyLink = true;
          continue;
        }
        const cDocKeys = extractDocKeys(c.clienteDni);
        const matchesId =
          Boolean(regCheck.clienteId) &&
          Number(c.clienteId) > 1 &&
          Number(c.clienteId) === Number(regCheck.clienteId);
        const matchesDni =
          docKeySet.size > 0 && cDocKeys.some((k) => docKeySet.has(k));
        if (!matchesId && !matchesDni) continue;

        // Bloquear premios de bebidas alcohólicas para menores de 18 años incluso si fueron emitidos antes del filtro o sin registro previo
        if (regCheck.esMenorDe18 && isEmittedPrizeAlcoholic(c, clientPrizesAlcoholIds)) {
          continue;
        }

        if (
          !c.clienteRegistradoWeb ||
          c.clienteId !== regCheck.clienteId ||
          (regCheck.clienteNombre && c.clienteNombre !== regCheck.clienteNombre)
        ) {
          c.clienteRegistradoWeb = true;
          if (regCheck.clienteId) c.clienteId = regCheck.clienteId;
          if (regCheck.clienteCodigo) c.clienteCodigo = regCheck.clienteCodigo;
          if (regCheck.clienteNombre) c.clienteNombre = regCheck.clienteNombre;
          dirtyLink = true;
        }
        // Si era un premio pendiente de Puntos Club Fidel, acreditarlo automáticamente al detectar registro del cliente
        if (c.tipo === "puntos_club") {
          const cred = await creditClubFidelPrizePoints(
            tenant,
            c,
            {
              clienteId: regCheck.clienteId,
              clienteCodigo: regCheck.clienteCodigo,
              clienteNombre: regCheck.clienteNombre,
              clienteDni: c.clienteDni,
            },
            "auto_club_fidel"
          );
          if (cred.ok && cred.accredited) {
            c.estado = "CANJEADO";
            c.redeemedAt = new Date().toISOString();
            c.redeemedBy = "auto_club_fidel";
            c.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
            dirtyLink = true;
            continue;
          }
        }
        matchingVigentes.push(c);
      }

      if (dirtyLink) {
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }

      // Incorporar canjes pendientes y canjeables del Club Fidel del mismo cliente
      try {
        const { records: canjeRecords } = await loadClubFidelCanjePrizeRecords(tenant);
        for (const cj of canjeRecords) {
          if (
            !cj ||
            cj.esDemo ||
            cj.estado !== "PENDIENTE" ||
            String(cj.tipo) === "orden_compra" ||
            cleanDniDigits(cj.clienteDni) === DEMO_UNLIMITED_DNI
          ) {
            continue;
          }
          if (
            cj.expiresAt &&
            !Number.isNaN(Date.parse(cj.expiresAt)) &&
            Date.parse(cj.expiresAt) < nowMs
          ) {
            continue;
          }
          const cjDocKeys = extractDocKeys(cj.clienteDni);
          const matchesId =
            Boolean(regCheck.clienteId) &&
            Number(cj.clienteId) > 1 &&
            Number(cj.clienteId) === Number(regCheck.clienteId);
          const matchesCod =
            Boolean(regCheck.clienteCodigo) &&
            Boolean(cj.clienteCodigo) &&
            String(cj.clienteCodigo).trim() === String(regCheck.clienteCodigo).trim();
          const matchesDni =
            docKeySet.size > 0 && cjDocKeys.some((k) => docKeySet.has(k));
          if (!matchesId && !matchesCod && !matchesDni) continue;
          if (regCheck.esMenorDe18 && isClubFidelCanjeAlcoholic(cj, clientPrizesAlcoholIds)) {
            continue;
          }
          matchingVigentes.push({
            ...cj,
            clienteId: regCheck.clienteId ?? cj.clienteId,
            clienteCodigo: regCheck.clienteCodigo || cj.clienteCodigo,
            clienteNombre: regCheck.clienteNombre || cj.clienteNombre,
          });
        }
      } catch (_err) {}

      matchingVigentes.sort((a, b) => {
        const ea = Date.parse(a.expiresAt || "") || Number.MAX_SAFE_INTEGER;
        const eb = Date.parse(b.expiresAt || "") || Number.MAX_SAFE_INTEGER;
        return ea - eb;
      });

      return NextResponse.json(
        {
          ok: true,
          registered: true,
          clienteId: regCheck.clienteId,
          clienteCodigo: regCheck.clienteCodigo,
          clienteNombre: regCheck.clienteNombre,
          premios: matchingVigentes,
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    if (action === "lookup_code") {
      const canPos = await canSessionAccessTenantModuleAsync(session, tenant, [
        "facturacion",
        "juegos_sorteos",
      ]);
      if (!canPos) {
        return NextResponse.json({ ok: false, message: "Sin permiso." }, { status: 403 });
      }
      const code = String(req.nextUrl.searchParams.get("codigo") || "")
        .trim()
        .toUpperCase();
      const reqClienteId = Number(req.nextUrl.searchParams.get("clienteId") || 0) || null;
      const reqClienteCodigo = String(req.nextUrl.searchParams.get("clienteCodigo") || "").trim();
      const reqClienteDni = String(req.nextUrl.searchParams.get("clienteDni") || "").trim();
      if (!code) {
        return NextResponse.json({ ok: false, message: "Ingresá un código de premio." }, { status: 400 });
      }
      let rec = db.codigos.find((c) => c.codigo.toUpperCase() === code) || null;
      let isClubFidelCanjeRec = false;
      if (!rec) {
        const { records: canjeRecords } = await loadClubFidelCanjePrizeRecords(tenant);
        rec = canjeRecords.find((c) => c.codigo.toUpperCase() === code) || null;
        if (rec) isClubFidelCanjeRec = true;
      }
      if (!rec) {
        return NextResponse.json({
          ok: true,
          found: false,
          valid: false,
          reason: `No existe el código de premio ${code}.`,
          record: null,
        });
      }
      if (rec.esDemo || rec.estado === "DEMO" || cleanDniDigits(rec.clienteDni) === DEMO_UNLIMITED_DNI) {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          reason: `El código ${code} corresponde al DNI de prueba (22.523.947) y no es canjeable.`,
          record: rec,
        });
      }
      if (rec.estado === "CANJEADO") {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          reason: isClubFidelCanjeRec
            ? `El canje Club Fidel ${code} ya fue entregado${rec.comprobanteNumero ? ` (${rec.comprobanteNumero})` : ""}.`
            : `El código ${code} ya fue otorgado${rec.comprobanteNumero ? ` en comprobante ${rec.comprobanteNumero}` : ""}.`,
          record: rec,
        });
      }
      if (rec.estado === "ANULADO") {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          reason: `El código ${code} fue anulado.`,
          record: rec,
        });
      }
      if (rec.estado === "VENCIDO") {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          reason: `El código ${code} venció el ${fmtDateAr(rec.expiresAt)}.`,
          record: rec,
        });
      }

      // Verificar en vivo si el DNI del ganador está asociado a un cliente registrado
      const webCheck = await lookupClientWebStatusByDni(tenant, rec.clienteDni, rec.clienteId, rec.clienteCodigo);
      if (!webCheck.registeredWeb || !webCheck.found) {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          requiresWebRegistration: true,
          reason: `El DNI ${rec.clienteDni} aún no está registrado como cliente. Tiene plazo hasta el ${fmtDateAr(rec.expiresAt)} (7 días desde otorgado) para registrarse.`,
          record: { ...rec, clienteRegistradoWeb: false },
        });
      }

      if (webCheck.esMenorDe18) {
        const lookupCatalogMeta = await loadLiveCanjeCatalogWithStock(tenant);
        const blockedAlcohol = isClubFidelCanjeRec
          ? isClubFidelCanjeAlcoholic(rec, lookupCatalogMeta.alcoholArtIds)
          : isEmittedPrizeAlcoholic(rec, lookupCatalogMeta.alcoholArtIds);
        if (blockedAlcohol) {
          return NextResponse.json({
            ok: true,
            found: true,
            valid: false,
            minorBlocked: true,
            reason: `⛔ No se puede entregar el premio ${code} (${rec.articuloNombre || rec.premioNombre}): los productos del rubro Bebidas Alcohólicas están prohibidos para menores de 18 años.`,
            record: rec,
          });
        }
      }

      // Si el Facturador envió un cliente seleccionado, validar que sea ese cliente registrado
      if (reqClienteCodigo || reqClienteId || reqClienteDni) {
        if (reqClienteCodigo === "1" || reqClienteCodigo === "2") {
          return NextResponse.json({
            ok: true,
            found: true,
            valid: false,
            reason: `Seleccioná primero al cliente registrado (${webCheck.clienteNombre} · DNI ${rec.clienteDni}) en el Facturador.`,
            record: {
              ...rec,
              clienteId: webCheck.clienteId,
              clienteCodigo: webCheck.clienteCodigo,
              clienteNombre: webCheck.clienteNombre,
              clienteRegistradoWeb: true,
            },
          });
        }
        const activeCliKeys = extractDocKeys(reqClienteDni);
        const prizeKeys = new Set<string>([...webCheck.docKeys, ...extractDocKeys(rec.clienteDni)]);
        const sameId =
          Boolean(reqClienteId && webCheck.clienteId) &&
          Number(reqClienteId) === Number(webCheck.clienteId);
        const sameCod =
          Boolean(reqClienteCodigo && webCheck.clienteCodigo) &&
          reqClienteCodigo === webCheck.clienteCodigo;
        const sameDoc =
          activeCliKeys.length > 0 && activeCliKeys.some((k) => prizeKeys.has(k));
        if (!sameId && !sameCod && !sameDoc) {
          return NextResponse.json({
            ok: true,
            found: true,
            valid: false,
            reason: `El premio ${code} pertenece al cliente registrado ${webCheck.clienteNombre} (DNI ${rec.clienteDni}).`,
            record: rec,
          });
        }
      }

      if (
        !isClubFidelCanjeRec &&
        (!rec.clienteRegistradoWeb ||
          rec.clienteId !== webCheck.clienteId ||
          (webCheck.clienteNombre && rec.clienteNombre !== webCheck.clienteNombre))
      ) {
        rec.clienteRegistradoWeb = true;
        rec.clienteId = webCheck.clienteId;
        rec.clienteCodigo = webCheck.clienteCodigo;
        if (webCheck.clienteNombre) rec.clienteNombre = webCheck.clienteNombre;
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      } else if (isClubFidelCanjeRec) {
        rec = {
          ...rec,
          clienteId: webCheck.clienteId ?? rec.clienteId,
          clienteCodigo: webCheck.clienteCodigo || rec.clienteCodigo,
          clienteNombre: webCheck.clienteNombre || rec.clienteNombre,
          clienteRegistradoWeb: true,
        };
      }

      return NextResponse.json({
        ok: true,
        found: true,
        valid: true,
        reason: "",
        record: rec,
      });
    }

    if (action === "canje_catalog") {
      const canAdmin = await canSessionAccessTenantModuleAsync(session, tenant, [
        "juegos_sorteos",
      ]);
      if (!canAdmin) {
        return NextResponse.json(
          { ok: false, message: "Sin permiso para Juegos y Sorteos." },
          { status: 403 }
        );
      }

      const { canjeArticulos } = await loadLiveCanjeCatalogWithStock(tenant);

      return NextResponse.json(
        {
          ok: true,
          articulos: canjeArticulos,
          total: canjeArticulos.length,
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    if (action === "sale_catalog") {
      const canAdmin = await canSessionAccessTenantModuleAsync(session, tenant, [
        "juegos_sorteos",
      ]);
      if (!canAdmin) {
        return NextResponse.json(
          { ok: false, message: "Sin permiso para Juegos y Sorteos." },
          { status: 403 }
        );
      }

      const qRaw = String(req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();
      const tokens = qRaw ? qRaw.split(/\s+/).filter(Boolean) : [];
      const limit = cleanInt(req.nextUrl.searchParams.get("limit") || 120, 10, 300);
      const { saleArticulos } = await loadLiveCanjeCatalogWithStock(tenant);

      const matched = tokens.length > 0
        ? saleArticulos.filter((a) => {
            const bcStr = Array.isArray(a.bc)
              ? a.bc.map((b: AnyObj) => String(b?.c || "")).join(" ")
              : "";
            const hay = `${a.c} ${a.n} ${bcStr}`.toLowerCase();
            return tokens.every((tk) => hay.includes(tk));
          })
        : saleArticulos;

      return NextResponse.json(
        {
          ok: true,
          articulos: matched.slice(0, limit),
          total: matched.length,
          totalCatalog: saleArticulos.length,
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    if (action === "pending_cycle_reports") {
      if (!moduleEnabled || !isSessionAdministrator(session)) {
        return NextResponse.json(
          { ok: true, isAdmin: isSessionAdministrator(session), reports: [] },
          { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
        );
      }
      const unread = (db.ciclosInformes || []).filter((r) => !r.leidoPorAdmin);
      return NextResponse.json(
        { ok: true, isAdmin: true, reports: unread },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    // Default: admin_state
    const canAdmin = await canSessionAccessTenantModuleAsync(session, tenant, [
      "juegos_sorteos",
    ]);
    if (!canAdmin) {
      return NextResponse.json(
        { ok: false, message: "Sin permiso para Juegos y Sorteos." },
        { status: 403 }
      );
    }

    const pendingUnlinked = db.codigos.filter(
      (c) => !c.esDemo && c.estado === "PENDIENTE" && !c.clienteRegistradoWeb && c.clienteDni
    );
    if (pendingUnlinked.length > 0) {
      let linkedAny = false;
      for (const c of pendingUnlinked) {
        const chk = await lookupClientWebStatusByDni(tenant, c.clienteDni, c.clienteId, c.clienteCodigo);
        if (chk.registeredWeb && chk.found) {
          c.clienteRegistradoWeb = true;
          if (chk.clienteId) c.clienteId = chk.clienteId;
          if (chk.clienteCodigo) c.clienteCodigo = chk.clienteCodigo;
          if (chk.clienteNombre) c.clienteNombre = chk.clienteNombre;
          if (c.tipo === "puntos_club") {
            const cred = await creditClubFidelPrizePoints(
              tenant,
              c,
              {
                clienteId: chk.clienteId,
                clienteCodigo: chk.clienteCodigo,
                clienteNombre: chk.clienteNombre,
                clienteDni: c.clienteDni,
              },
              "auto_club_fidel"
            );
            if (cred.ok && cred.accredited) {
              c.estado = "CANJEADO";
              c.redeemedAt = new Date().toISOString();
              c.redeemedBy = "auto_club_fidel";
              c.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
            }
          }
          linkedAny = true;
        }
      }
      if (linkedAny || needsPoolMigrationPersist) {
        db.updatedAt = new Date().toISOString();
        mirrorPoolToGames(db);
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }
    } else if (needsPoolMigrationPersist) {
      db.updatedAt = new Date().toISOString();
      mirrorPoolToGames(db);
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
    }

    const pendingCycleReports = isSessionAdministrator(session)
      ? (db.ciclosInformes || []).filter((r) => !r.leidoPorAdmin)
      : [];

    return NextResponse.json(
      {
        ok: true,
        db,
        summary: buildSummary(db),
        pendingCycleReports,
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "").trim();

    // Public play action (App / Carrito / Salón Windows)
    if (action === "play") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }

      const reqGameRaw = String(body.juegoKey || "").trim() as JuegoKey;
      const playKey: JuegoKey =
        VALID_JUEGO_KEYS.includes(reqGameRaw) && db.juegos[reqGameRaw]?.implementado
          ? reqGameRaw
          : db.juegoVigente;
      const activeGame = db.juegos[playKey] || db.juegos.slots;
      if (!activeGame || !activeGame.implementado) {
        return NextResponse.json(
          {
            ok: false,
            message: `El juego "${activeGame?.nombre || db.juegoVigente}" todavía no está disponible.`,
          },
          { status: 400 }
        );
      }

      const isCasinoRuleta = playKey === "ruleta_casino";
      const requiredPlenos = isCasinoRuleta
        ? cleanInt(
            activeGame.plenosPorJugada ?? DEFAULT_PLENOS_RULETA,
            MIN_PLENOS_RULETA,
            MAX_PLENOS_RULETA
          )
        : 0;
      let chosenNumbers: number[] = [];
      if (isCasinoRuleta) {
        const rawChosen = Array.isArray(body.chosenNumbers) ? body.chosenNumbers : [];
        const uniq = new Set<number>();
        for (const item of rawChosen) {
          const n = Number(item);
          if (Number.isInteger(n) && n >= 0 && n <= 36) {
            uniq.add(n);
          }
        }
        chosenNumbers = Array.from(uniq);
        if (chosenNumbers.length !== requiredPlenos) {
          return NextResponse.json(
            {
              ok: false,
              message: `Elegí exactamente ${requiredPlenos} plenos en el paño antes de girar la ruleta.`,
            },
            { status: 400 }
          );
        }
      }

      // DNI obligatorio en TODOS los canales (Salón y App)
      const clienteDni = cleanDniDigits(body.clienteDni || body.dni || "");
      if (!clienteDni || clienteDni.length < 6 || clienteDni.length > 10) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un número de documento (DNI) válido para participar." },
          { status: 400 }
        );
      }

      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const origen: "app" | "kiosco_windows" =
        body.origen === "kiosco_windows" ? "kiosco_windows" : "app";

      // Regla unificada: 1 jugada por día por DNI (App + Salón compartidos, no acumulativas)
      const today = todayArgentinaIso();
      const dailyKey = `${today}|dni:${clienteDni}`;
      const usedToday = Number(db.jugadasDiarias[dailyKey] || 0);

      if (!isDemoDni && usedToday >= 1) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            jugadasUsadasHoy: usedToday,
            jugadasRestantesHoy: 0,
            message: "Próxima posibilidad mañana",
          },
          { status: 429 }
        );
      }

      // Consultar estado de cliente registrado en clientes_db
      const webStatus = await lookupClientWebStatusByDni(
        tenant,
        clienteDni,
        body.clienteId ? Number(body.clienteId) : null,
        String(body.clienteCodigo || "")
      );
      const clienteRegistradoWeb = Boolean(webStatus.registeredWeb && webStatus.found);
      const clienteId = clienteRegistradoWeb ? webStatus.clienteId : null;
      const clienteCodigo = clienteRegistradoWeb ? webStatus.clienteCodigo : "";
      const clienteNombre = clienteRegistradoWeb
        ? webStatus.clienteNombre
        : String(isDemoDni ? "MODO DEMO (22.523.947)" : `DNI ${clienteDni}`)
            .trim()
            .slice(0, 120);

      // Excluir bebidas alcohólicas para menores de 18 años Y para DNI aún no registrados (edad sin verificar)
      const sharedPool = db.premiosPool;
      const esMenorDe18Play = !isDemoDni && (Boolean(webStatus.esMenorDe18) || !clienteRegistradoWeb);
      const hasCatalogPrizesPlay = sharedPool.premios.some(
        (p) => p.activo && isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0
      );
      const playCatalogMeta =
        hasCatalogPrizesPlay || esMenorDe18Play
          ? await loadLiveCanjeCatalogWithStock(tenant)
          : null;
      const playStockMap = playCatalogMeta ? playCatalogMeta.stockByArtId : null;
      const playAlcoholArtIds = playCatalogMeta ? playCatalogMeta.alcoholArtIds : null;
      const isPremioStockEligible = (p: SlotPremioConfig) => {
        if (!isPremioEligibleForAge(p, esMenorDe18Play, playAlcoholArtIds)) {
          return false;
        }
        if (isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0 && playStockMap) {
          return (playStockMap.get(Number(p.articuloId)) ?? 0) > 0;
        }
        return true;
      };

      const publicPool = sharedPool.premios
        .filter((p) => p.activo && isPremioStockEligible(p))
        .map(buildPublicPremioView);

      let winner: SlotPremioConfig | null = null;
      let turn = sharedPool.totalParticipantes;
      let codigoRecord: PremioEmitidoRecord | null = null;
      let reels: ReturnType<typeof buildPublicPremioView>[] = [];

      if (isDemoDni) {
        // Modo demostración ilimitado (DNI 22.523.947):
        // Alterna demostraciones ganadoras y no ganadoras (~50% win) SIN consumir cupos ni alterar contadores reales.
        const activeWinningPrizes = sharedPool.premios.filter(
          (p) => p.activo && p.tipo !== "siga_participando" && isPremioStockEligible(p)
        );
        const demoWins = activeWinningPrizes.length > 0 && Math.random() < 0.55;
        if (demoWins) {
          winner = activeWinningPrizes[Math.floor(Math.random() * activeWinningPrizes.length)];
          const nowIso = new Date().toISOString();
          const expiresAt = new Date(
            Date.now() + Math.max(1, db.validezDiasCodigo) * 24 * 60 * 60 * 1000
          ).toISOString();
          const demoNum = String(Math.floor(1000 + Math.random() * 9000));
          codigoRecord = {
            id: `demo_${Date.now()}`,
            codigo: `${activeGame.prefijoCodigo || "SL"}-DEMO-${demoNum}`,
            juegoKey: activeGame.key,
            juegoNombre: activeGame.nombre,
            premioId: winner.id,
            premioNombre: winner.nombre,
            tipo: winner.tipo,
            valor: winner.valor,
            articuloId: winner.articuloId,
            articuloCodigo: winner.articuloCodigo,
            articuloNombre: winner.articuloNombre,
            articuloPrecio: winner.articuloPrecio,
            imagenUrl: winner.imagenUrl,
            participanteNumero: 0,
            clienteId,
            clienteCodigo,
            clienteNombre: "DNI DE PRUEBA (22.523.947)",
            clienteDni,
            clienteRegistradoWeb: true,
            esDemo: true,
            origen,
            estado: "DEMO",
            createdAt: nowIso,
            expiresAt,
            redeemedAt: null,
            redeemedBy: null,
            comprobanteNumero: null,
          };
          const winPub = buildPublicPremioView(winner);
          reels = [winPub, winPub, winPub];
        } else {
          reels = pickNonWinningReels(publicPool);
        }

        const demoWinningNumber = isCasinoRuleta
          ? pickCasinoWinningNumber(Boolean(winner), chosenNumbers)
          : undefined;

        return NextResponse.json({
          ok: true,
          esDemo: true,
          won: Boolean(winner),
          turno: 0,
          reels,
          ...(isCasinoRuleta
            ? {
                winningNumber: demoWinningNumber,
                chosenNumbers,
                plenosPorJugada: requiredPlenos,
              }
            : {}),
          premioGanado: winner ? buildPublicPremioView(winner) : null,
          codigoRecord,
          clienteRegistradoWeb: true,
          requiereRegistroWeb: false,
          validezDiasCodigo: db.validezDiasCodigo,
          jugadasUsadasHoy: 0,
          jugadasRestantesHoy: 999,
        });
      }

      // Jugada real: sorteo tipo urna sin reposición sobre el pool compartido de premios
      syncPremiosPoolState(sharedPool);
      const remainingPlays = Math.max(1, sharedPool.jugadasPorCiclo - sharedPool.jugadasEnCiclo);
      const winningPool = sharedPool.premios
        .filter((p) => p.activo && p.tipo !== "siga_participando" && isPremioStockEligible(p))
        .map((p) => ({
          premio: p,
          rem: Math.max(0, cleanInt(p.cantidadPorCiclo, 0) - cleanInt(p.otorgadosCiclo, 0)),
        }))
        .filter((item) => item.rem > 0);

      const totalWinningRem = winningPool.reduce((acc, item) => acc + item.rem, 0);
      const urnSize = Math.max(remainingPlays, totalWinningRem);
      const roll = Math.floor(Math.random() * urnSize);

      winner = null;
      let cursor = 0;
      for (const item of winningPool) {
        cursor += item.rem;
        if (roll < cursor) {
          winner = item.premio;
          break;
        }
      }

      sharedPool.totalParticipantes = cleanInt(sharedPool.totalParticipantes, 0) + 1;
      sharedPool.jugadasEnCiclo = cleanInt(sharedPool.jugadasEnCiclo, 0) + 1;
      turn = sharedPool.totalParticipantes;
      db.jugadasDiarias[dailyKey] = usedToday + 1;

      let puntosAcreditados = false;
      let puntosAcreditadosCantidad = 0;
      let nuevoSaldoPuntos: number | null = null;

      if (winner) {
        winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
        winner.otorgadosCiclo = cleanInt(winner.otorgadosCiclo, 0) + 1;
        activeGame.seqCodigo = cleanInt(activeGame.seqCodigo, 0) + 1;
        const prefix = activeGame.prefijoCodigo || "SL";
        const codigo = `${prefix}-${String(activeGame.seqCodigo).padStart(4, "0")}`;
        const nowIso = new Date().toISOString();
        const validityDays = clienteRegistradoWeb
          ? Math.max(1, db.validezDiasCodigo)
          : UNREGISTERED_REGISTRATION_DAYS;
        const expiresAt = new Date(
          Date.now() + validityDays * 24 * 60 * 60 * 1000
        ).toISOString();

        codigoRecord = {
          id: `jm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          codigo,
          juegoKey: activeGame.key,
          juegoNombre: activeGame.nombre,
          premioId: winner.id,
          premioNombre: winner.nombre,
          tipo: winner.tipo,
          valor: winner.valor,
          articuloId: winner.articuloId,
          articuloCodigo: winner.articuloCodigo,
          articuloNombre: winner.articuloNombre,
          articuloPrecio: winner.articuloPrecio,
          imagenUrl: winner.imagenUrl,
          participanteNumero: turn,
          clienteId,
          clienteCodigo,
          clienteNombre,
          clienteDni,
          clienteRegistradoWeb,
          esDemo: false,
          origen,
          estado: "PENDIENTE",
          createdAt: nowIso,
          expiresAt,
          redeemedAt: null,
          redeemedBy: null,
          comprobanteNumero: null,
        };

        // Si el premio es Puntos Club Fidel y el cliente ya está registrado, acreditar automáticamente en su cuenta
        if (winner.tipo === "puntos_club" && clienteRegistradoWeb) {
          const cred = await creditClubFidelPrizePoints(
            tenant,
            codigoRecord,
            {
              clienteId,
              clienteCodigo,
              clienteNombre,
              clienteDni,
            },
            "auto_club_fidel"
          );
          if (cred.ok && cred.accredited) {
            puntosAcreditados = true;
            puntosAcreditadosCantidad = cred.puntos;
            nuevoSaldoPuntos = cred.saldoPuntos ?? null;
            codigoRecord.estado = "CANJEADO";
            codigoRecord.redeemedAt = nowIso;
            codigoRecord.redeemedBy = "auto_club_fidel";
            codigoRecord.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
          }
        }

        db.codigos.unshift(codigoRecord);
        if (db.codigos.length > 2000) db.codigos = db.codigos.slice(0, 2000);

        const winPub = buildPublicPremioView(winner);
        reels = [winPub, winPub, winPub];
      } else {
        const siga = sharedPool.premios.find(
          (p) => p.tipo === "siga_participando" && p.activo
        );
        if (siga) {
          siga.otorgados = cleanInt(siga.otorgados, 0) + 1;
          siga.otorgadosCiclo = cleanInt(siga.otorgadosCiclo, 0) + 1;
        }
        reels = pickNonWinningReels(publicPool);
      }

      // Al completarse el ciclo compartido (ej. 1000/1000), guardar informe para el administrador y reiniciar automáticamente
      const cycleCompleted = sharedPool.jugadasEnCiclo >= sharedPool.jugadasPorCiclo;
      const completedCycleReport = cycleCompleted
        ? completeCycleAndRecordReport(db, activeGame.nombre)
        : null;

      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      const realWinningNumber = isCasinoRuleta
        ? pickCasinoWinningNumber(Boolean(winner), chosenNumbers)
        : undefined;

      return NextResponse.json({
        ok: true,
        esDemo: false,
        won: Boolean(winner),
        turno: turn,
        cicloNumero: sharedPool.cicloNumero,
        jugadasEnCiclo: sharedPool.jugadasEnCiclo,
        jugadasPorCiclo: sharedPool.jugadasPorCiclo,
        cycleCompleted,
        completedCycleReport,
        reels,
        ...(isCasinoRuleta
          ? {
              winningNumber: realWinningNumber,
              chosenNumbers,
              plenosPorJugada: requiredPlenos,
            }
          : {}),
        premioGanado: winner ? buildPublicPremioView(winner) : null,
        codigoRecord,
        puntosAcreditados,
        puntosAcreditadosCantidad,
        nuevoSaldoPuntos,
        clienteRegistradoWeb,
        requiereRegistroWeb: Boolean(winner && !clienteRegistradoWeb),
        validezDiasCodigo: clienteRegistradoWeb
          ? db.validezDiasCodigo
          : UNREGISTERED_REGISTRATION_DAYS,
        jugadasUsadasHoy: usedToday + 1,
        jugadasRestantesHoy: 0,
      });
    }

    // Bingo 90 bolillas: gira el bolillero por 1 bolilla diaria por DNI
    if (action === "bingo_draw") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }
      const bingoGame = db.juegos.bingo;
      if (!bingoGame || !bingoGame.implementado) {
        return NextResponse.json(
          { ok: false, message: "El juego Bingo no está habilitado." },
          { status: 400 }
        );
      }
      const today = todayArgentinaIso();
      if (!db.bingoState) db.bingoState = buildDefaultBingoState(today);
      const bs = db.bingoState;
      if (isBingoEditionFinished(bs, today)) {
        return NextResponse.json(
          {
            ok: false,
            editionFinished: true,
            message: bs.cortadoManualmente
              ? "Esta edición del Bingo fue finalizada por el comercio. ¡Pronto comienza una nueva!"
              : "Finalizó el período de esta edición del Bingo. ¡Pronto comienza una nueva!",
          },
          { status: 400 }
        );
      }

      const clienteDni = cleanDniDigits(body.clienteDni || body.dni || "");
      if (!clienteDni || clienteDni.length < 6 || clienteDni.length > 10) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un número de documento (DNI) válido para jugar." },
          { status: 400 }
        );
      }
      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const origen: "app" | "kiosco_windows" =
        body.origen === "kiosco_windows" ? "kiosco_windows" : "app";

      const dailyKey = `${today}|dni:${clienteDni}`;
      const usedToday = Number(db.jugadasDiarias[dailyKey] || 0);
      if (!isDemoDni && usedToday >= 1) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            jugadasUsadasHoy: usedToday,
            jugadasRestantesHoy: 0,
            message: "Próxima posibilidad mañana",
          },
          { status: 429 }
        );
      }

      // Obtener o crear el cartón 3×9 del DNI en esta edición (si ya hizo cartón lleno, emitir nuevo cartón limpio)
      if (!bs.cartonesPorDni[clienteDni] || bs.cartonesPorDni[clienteDni].fullCardCompleted) {
        bs.cartonesPorDni[clienteDni] = createPlayerBingoCard(clienteDni);
      }
      const card = bs.cartonesPorDni[clienteDni];

      const webStatus = await lookupClientWebStatusByDni(
        tenant,
        clienteDni,
        body.clienteId ? Number(body.clienteId) : null,
        String(body.clienteCodigo || "")
      );
      const clienteRegistradoWeb = Boolean(webStatus.registeredWeb && webStatus.found);
      const clienteId = clienteRegistradoWeb ? webStatus.clienteId : null;
      const clienteCodigo = clienteRegistradoWeb ? webStatus.clienteCodigo : "";
      const clienteNombre = clienteRegistradoWeb
        ? webStatus.clienteNombre
        : String(isDemoDni ? "MODO DEMO (22.523.947)" : `DNI ${clienteDni}`)
            .trim()
            .slice(0, 120);

      const sharedPool = db.premiosPool;
      const esMenorDe18Play = !isDemoDni && (Boolean(webStatus.esMenorDe18) || !clienteRegistradoWeb);
      const hasCatalogPrizesPlay = sharedPool.premios.some(
        (p) => p.activo && isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0
      );
      const playCatalogMeta =
        hasCatalogPrizesPlay || esMenorDe18Play
          ? await loadLiveCanjeCatalogWithStock(tenant)
          : null;
      const playStockMap = playCatalogMeta ? playCatalogMeta.stockByArtId : null;
      const playAlcoholArtIds = playCatalogMeta ? playCatalogMeta.alcoholArtIds : null;
      const isPremioStockEligible = (p: SlotPremioConfig) => {
        if (!isPremioEligibleForAge(p, esMenorDe18Play, playAlcoholArtIds)) return false;
        if (isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0 && playStockMap) {
          return (playStockMap.get(Number(p.articuloId)) ?? 0) > 0;
        }
        return true;
      };

      const applyBingoMultiplierToPrize = (
        basePremio: SlotPremioConfig,
        mult: 1 | 2 | 3,
        hitType: "numero" | "linea" | "carton_lleno"
      ) => {
        const suffix =
          hitType === "carton_lleno"
            ? " · CARTÓN LLENO (×3)"
            : hitType === "linea"
              ? " · LÍNEA (×2)"
              : "";
        let effectiveValor = basePremio.valor;
        let cantidadPremio = 1;
        let displayNombre = basePremio.nombre;

        if (basePremio.tipo === "descuento_pct") {
          effectiveValor = Math.min(100, round2(basePremio.valor * mult));
          displayNombre =
            mult > 1
              ? `${effectiveValor}% OFF (${basePremio.nombre}${suffix})`
              : basePremio.nombre;
        } else if (basePremio.tipo === "puntos_club") {
          effectiveValor = Math.round(basePremio.valor * mult);
          displayNombre =
            mult > 1
              ? `${effectiveValor.toLocaleString("es-AR")} pts Club Fidel${suffix}`
              : basePremio.nombre;
        } else if (isArticlePremioTipo(basePremio.tipo)) {
          cantidadPremio = mult;
          displayNombre =
            mult > 1 ? `${mult}× ${basePremio.nombre}${suffix}` : basePremio.nombre;
        } else if (suffix) {
          displayNombre = `${basePremio.nombre}${suffix}`;
        }

        return { effectiveValor, cantidadPremio, displayNombre };
      };

      if (isDemoDni) {
        const activeWinningPrizes = sharedPool.premios.filter(
          (p) => p.activo && p.tipo !== "siga_participando" && isPremioStockEligible(p)
        );
        const demoWins = activeWinningPrizes.length > 0 && Math.random() < 0.72;
        const drawnBall = pickBingoBallForOutcome(card, demoWins);
        const evalRes = evaluateBingoBallOnCard(card, drawnBall);
        card.lastPlayedDate = today;

        let winner: SlotPremioConfig | null = null;
        let codigoRecord: PremioEmitidoRecord | null = null;
        let premioPub: AnyObj | null = null;

        if (evalRes.isHit && activeWinningPrizes.length > 0) {
          winner = activeWinningPrizes[Math.floor(Math.random() * activeWinningPrizes.length)];
          const scaled = applyBingoMultiplierToPrize(
            winner,
            evalRes.multiplicador,
            evalRes.hitType as "numero" | "linea" | "carton_lleno"
          );
          const nowIso = new Date().toISOString();
          const expiresAt = new Date(
            Date.now() + Math.max(1, db.validezDiasCodigo) * 24 * 60 * 60 * 1000
          ).toISOString();
          const demoNum = String(Math.floor(1000 + Math.random() * 9000));
          codigoRecord = {
            id: `demo_${Date.now()}`,
            codigo: `${bingoGame.prefijoCodigo || "BG"}-DEMO-${demoNum}`,
            juegoKey: "bingo",
            juegoNombre: bingoGame.nombre,
            premioId: winner.id,
            premioNombre: scaled.displayNombre,
            tipo: winner.tipo,
            valor: scaled.effectiveValor,
            articuloId: winner.articuloId,
            articuloCodigo: winner.articuloCodigo,
            articuloNombre: winner.articuloNombre,
            articuloPrecio: winner.articuloPrecio,
            imagenUrl: winner.imagenUrl,
            participanteNumero: 0,
            clienteId,
            clienteCodigo,
            clienteNombre: "DNI DE PRUEBA (22.523.947)",
            clienteDni,
            clienteRegistradoWeb: true,
            esDemo: true,
            origen,
            estado: "DEMO",
            createdAt: nowIso,
            expiresAt,
            redeemedAt: null,
            redeemedBy: null,
            comprobanteNumero: null,
            cantidadPremio: scaled.cantidadPremio,
            multiplicador: evalRes.multiplicador,
            bingoHitType: evalRes.hitType as "numero" | "linea" | "carton_lleno",
          };
          premioPub = {
            ...buildPublicPremioView(winner),
            nombre: scaled.displayNombre,
            valor: scaled.effectiveValor,
            cantidadPremio: scaled.cantidadPremio,
            multiplicador: evalRes.multiplicador,
          };
        }

        // Persistir únicamente el cartón demo para poder probar aciertos, Línea ×2 y Cartón Lleno ×3 seguidos
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);

        return NextResponse.json({
          ok: true,
          esDemo: true,
          won: Boolean(winner),
          ball: drawnBall,
          isHit: evalRes.isHit,
          hitType: evalRes.hitType,
          multiplicador: evalRes.multiplicador,
          newCompletedRows: evalRes.newCompletedRows,
          card,
          edition: {
            edicionNumero: bs.edicionNumero,
            duracionDias: bs.duracionDias,
            fechaInicioIso: bs.fechaInicioIso,
            fechaFinIso: bs.fechaFinIso,
            diasRestantes: getBingoDaysRemaining(bs, today),
            finalizado: false,
            cortadoManualmente: false,
          },
          premioGanado: premioPub,
          codigoRecord,
          clienteRegistradoWeb: true,
          requiereRegistroWeb: false,
          validezDiasCodigo: db.validezDiasCodigo,
          jugadasUsadasHoy: 0,
          jugadasRestantesHoy: 999,
        });
      }

      // Jugada real: sorteo tipo urna sin reposición sobre el pool compartido de premios
      syncPremiosPoolState(sharedPool);
      const remainingPlays = Math.max(1, sharedPool.jugadasPorCiclo - sharedPool.jugadasEnCiclo);
      const winningPool = sharedPool.premios
        .filter((p) => p.activo && p.tipo !== "siga_participando" && isPremioStockEligible(p))
        .map((p) => ({
          premio: p,
          rem: Math.max(0, cleanInt(p.cantidadPorCiclo, 0) - cleanInt(p.otorgadosCiclo, 0)),
        }))
        .filter((item) => item.rem > 0);

      const totalWinningRem = winningPool.reduce((acc, item) => acc + item.rem, 0);
      const urnSize = Math.max(remainingPlays, totalWinningRem);
      const roll = Math.floor(Math.random() * urnSize);

      let winner: SlotPremioConfig | null = null;
      let cursor = 0;
      for (const item of winningPool) {
        cursor += item.rem;
        if (roll < cursor) {
          winner = item.premio;
          break;
        }
      }

      const drawnBall = pickBingoBallForOutcome(card, Boolean(winner));
      const evalRes = evaluateBingoBallOnCard(card, drawnBall);
      card.lastPlayedDate = today;

      sharedPool.totalParticipantes = cleanInt(sharedPool.totalParticipantes, 0) + 1;
      sharedPool.jugadasEnCiclo = cleanInt(sharedPool.jugadasEnCiclo, 0) + 1;
      const turn = sharedPool.totalParticipantes;
      db.jugadasDiarias[dailyKey] = usedToday + 1;

      let codigoRecord: PremioEmitidoRecord | null = null;
      let premioPub: AnyObj | null = null;
      let puntosAcreditados = false;
      let puntosAcreditadosCantidad = 0;
      let nuevoSaldoPuntos: number | null = null;

      if (winner && evalRes.isHit) {
        winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
        winner.otorgadosCiclo = cleanInt(winner.otorgadosCiclo, 0) + 1;
        bingoGame.seqCodigo = cleanInt(bingoGame.seqCodigo, 0) + 1;
        const prefix = bingoGame.prefijoCodigo || "BG";
        const codigo = `${prefix}-${String(bingoGame.seqCodigo).padStart(4, "0")}`;
        const scaled = applyBingoMultiplierToPrize(
          winner,
          evalRes.multiplicador,
          evalRes.hitType as "numero" | "linea" | "carton_lleno"
        );
        const nowIso = new Date().toISOString();
        const validityDays = clienteRegistradoWeb
          ? Math.max(1, db.validezDiasCodigo)
          : UNREGISTERED_REGISTRATION_DAYS;
        const expiresAt = new Date(
          Date.now() + validityDays * 24 * 60 * 60 * 1000
        ).toISOString();

        codigoRecord = {
          id: `jm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          codigo,
          juegoKey: "bingo",
          juegoNombre: bingoGame.nombre,
          premioId: winner.id,
          premioNombre: scaled.displayNombre,
          tipo: winner.tipo,
          valor: scaled.effectiveValor,
          articuloId: winner.articuloId,
          articuloCodigo: winner.articuloCodigo,
          articuloNombre: winner.articuloNombre,
          articuloPrecio: winner.articuloPrecio,
          imagenUrl: winner.imagenUrl,
          participanteNumero: turn,
          clienteId,
          clienteCodigo,
          clienteNombre,
          clienteDni,
          clienteRegistradoWeb,
          esDemo: false,
          origen,
          estado: "PENDIENTE",
          createdAt: nowIso,
          expiresAt,
          redeemedAt: null,
          redeemedBy: null,
          comprobanteNumero: null,
          cantidadPremio: scaled.cantidadPremio,
          multiplicador: evalRes.multiplicador,
          bingoHitType: evalRes.hitType as "numero" | "linea" | "carton_lleno",
        };

        if (winner.tipo === "puntos_club" && clienteRegistradoWeb) {
          const cred = await creditClubFidelPrizePoints(
            tenant,
            codigoRecord,
            {
              clienteId,
              clienteCodigo,
              clienteNombre,
              clienteDni,
            },
            "auto_club_fidel"
          );
          if (cred.ok && cred.accredited) {
            puntosAcreditados = true;
            puntosAcreditadosCantidad = cred.puntos;
            nuevoSaldoPuntos = cred.saldoPuntos ?? null;
            codigoRecord.estado = "CANJEADO";
            codigoRecord.redeemedAt = nowIso;
            codigoRecord.redeemedBy = "auto_club_fidel";
            codigoRecord.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
          }
        }

        db.codigos.unshift(codigoRecord);
        if (db.codigos.length > 2000) db.codigos = db.codigos.slice(0, 2000);
        premioPub = {
          ...buildPublicPremioView(winner),
          nombre: scaled.displayNombre,
          valor: scaled.effectiveValor,
          cantidadPremio: scaled.cantidadPremio,
          multiplicador: evalRes.multiplicador,
        };
      } else {
        winner = null;
        const siga = sharedPool.premios.find(
          (p) => p.tipo === "siga_participando" && p.activo
        );
        if (siga) {
          siga.otorgados = cleanInt(siga.otorgados, 0) + 1;
          siga.otorgadosCiclo = cleanInt(siga.otorgadosCiclo, 0) + 1;
        }
      }

      const cycleCompleted = sharedPool.jugadasEnCiclo >= sharedPool.jugadasPorCiclo;
      const completedCycleReport = cycleCompleted
        ? completeCycleAndRecordReport(db, bingoGame.nombre)
        : null;

      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      return NextResponse.json({
        ok: true,
        esDemo: false,
        won: Boolean(winner),
        ball: drawnBall,
        isHit: evalRes.isHit,
        hitType: evalRes.hitType,
        multiplicador: evalRes.multiplicador,
        newCompletedRows: evalRes.newCompletedRows,
        card,
        edition: {
          edicionNumero: bs.edicionNumero,
          duracionDias: bs.duracionDias,
          fechaInicioIso: bs.fechaInicioIso,
          fechaFinIso: bs.fechaFinIso,
          diasRestantes: getBingoDaysRemaining(bs, today),
          finalizado: isBingoEditionFinished(bs, today),
          cortadoManualmente: bs.cortadoManualmente,
        },
        turno: turn,
        cicloNumero: sharedPool.cicloNumero,
        jugadasEnCiclo: sharedPool.jugadasEnCiclo,
        jugadasPorCiclo: sharedPool.jugadasPorCiclo,
        cycleCompleted,
        completedCycleReport,
        premioGanado: premioPub,
        codigoRecord,
        puntosAcreditados,
        puntosAcreditadosCantidad,
        nuevoSaldoPuntos,
        clienteRegistradoWeb,
        requiereRegistroWeb: Boolean(winner && !clienteRegistradoWeb),
        validezDiasCodigo: clienteRegistradoWeb
          ? db.validezDiasCodigo
          : UNREGISTERED_REGISTRATION_DAYS,
        jugadasUsadasHoy: usedToday + 1,
        jugadasRestantesHoy: 0,
      });
    }

    // Truco Argentino: iniciar mano (valida DNI y límite diario, reparte 6 cartas y sortea quién es mano)
    if (action === "truco_start") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }

      const trucoGame = db.juegos.truco;
      if (!trucoGame || !trucoGame.implementado) {
        return NextResponse.json(
          { ok: false, message: "El juego Truco no está habilitado." },
          { status: 400 }
        );
      }

      const clienteDni = cleanDniDigits(body.clienteDni || body.dni || "");
      if (!clienteDni || clienteDni.length < 6 || clienteDni.length > 10) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un número de documento (DNI) válido para jugar." },
          { status: 400 }
        );
      }

      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const origen: "app" | "kiosco_windows" =
        body.origen === "kiosco_windows" ? "kiosco_windows" : "app";

      const today = todayArgentinaIso();
      const dailyKey = `${today}|dni:${clienteDni}`;
      const usedToday = Number(db.jugadasDiarias[dailyKey] || 0);

      if (!isDemoDni && usedToday >= 1) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            jugadasUsadasHoy: usedToday,
            jugadasRestantesHoy: 0,
            message: "Próxima posibilidad mañana",
          },
          { status: 429 }
        );
      }

      const webStatus = await lookupClientWebStatusByDni(
        tenant,
        clienteDni,
        body.clienteId ? Number(body.clienteId) : null,
        String(body.clienteCodigo || "")
      );
      const clienteRegistradoWeb = Boolean(webStatus.registeredWeb && webStatus.found);
      const clienteId = clienteRegistradoWeb ? webStatus.clienteId : null;
      const clienteCodigo = clienteRegistradoWeb ? webStatus.clienteCodigo : "";
      const clienteNombre = clienteRegistradoWeb
        ? webStatus.clienteNombre
        : String(isDemoDni ? "DNI DE PRUEBA (22.523.947)" : `DNI ${clienteDni}`)
            .trim()
            .slice(0, 120);

      // Descontar la jugada diaria al repartir (para DNI reales) evitando recargas para cambiar cartas
      if (!isDemoDni) {
        db.jugadasDiarias[dailyKey] = usedToday + 1;
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }

      // Excluir bebidas alcohólicas para menores de 18 años Y para DNI aún no registrados (edad sin verificar)
      const esMenorDe18Truco = !isDemoDni && (Boolean(webStatus.esMenorDe18) || !clienteRegistradoWeb);
      const deal = dealTrucoSixCards();
      const handId = `tr_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
      const handToken = signTrucoHandToken({
        handId,
        tenantSlug: tenant.slug,
        dni: clienteDni,
        isDemo: isDemoDni,
        origen,
        clienteId,
        clienteCodigo,
        clienteNombre,
        clienteRegistradoWeb,
        esMenorDe18: esMenorDe18Truco,
        exp: Date.now() + 30 * 60 * 1000,
      });

      const trucoStartCatalogMeta = esMenorDe18Truco
        ? await loadLiveCanjeCatalogWithStock(tenant)
        : null;
      const premiosActivos = (db.premiosPool.premios || [])
        .filter(
          (p) =>
            p.activo &&
            p.tipo !== "siga_participando" &&
            (isDemoDni || cleanInt(p.otorgadosCiclo, 0) < cleanInt(p.cantidadPorCiclo, 0)) &&
            isPremioEligibleForAge(p, esMenorDe18Truco, trucoStartCatalogMeta?.alcoholArtIds || null)
        )
        .map(buildPublicPremioView);

      return NextResponse.json({
        ok: true,
        esDemo: isDemoDni,
        handToken,
        aiIsMano: deal.aiIsMano,
        userCards: deal.userCards,
        aiCards: deal.aiCards,
        clienteNombre,
        clienteRegistradoWeb,
        validezDiasCodigo: db.validezDiasCodigo,
        jugadasUsadasHoy: isDemoDni ? 0 : usedToday + 1,
        jugadasRestantesHoy: isDemoDni ? 999 : 0,
        premiosActivos,
      });
    }

    // Truco Argentino: finalizar mano y sortear premio aleatorio si ganó el usuario
    if (action === "truco_finish") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }

      const payload = verifyTrucoHandToken(String(body.handToken || ""));
      if (!payload || payload.tenantSlug !== tenant.slug) {
        return NextResponse.json(
          { ok: false, message: "Partida de Truco inválida o expirada." },
          { status: 400 }
        );
      }

      const usedHands = Array.isArray(db.trucoUsedHands) ? db.trucoUsedHands : [];
      if (usedHands.includes(payload.handId)) {
        return NextResponse.json(
          { ok: false, message: "Esta partida de Truco ya fue cerrada." },
          { status: 409 }
        );
      }

      const trucoGame = db.juegos.truco;
      const sharedPool = db.premiosPool;
      const playerWon = Boolean(body.playerWon);

      if (payload.isDemo) {
        let winner: SlotPremioConfig | null = null;
        let codigoRecord: PremioEmitidoRecord | null = null;
        if (playerWon) {
          const activeWinningPrizes = (sharedPool.premios || []).filter(
            (p) => p.activo && p.tipo !== "siga_participando"
          );
          if (activeWinningPrizes.length > 0) {
            winner = activeWinningPrizes[crypto.randomInt(0, activeWinningPrizes.length)];
            const nowIso = new Date().toISOString();
            const expiresAt = new Date(
              Date.now() + Math.max(1, db.validezDiasCodigo) * 24 * 60 * 60 * 1000
            ).toISOString();
            const demoNum = String(crypto.randomInt(1000, 10000));
            codigoRecord = {
              id: `demo_${Date.now()}`,
              codigo: `${trucoGame.prefijoCodigo || "TR"}-DEMO-${demoNum}`,
              juegoKey: "truco",
              juegoNombre: trucoGame.nombre || "Truco",
              premioId: winner.id,
              premioNombre: winner.nombre,
              tipo: winner.tipo,
              valor: winner.valor,
              articuloId: winner.articuloId,
              articuloCodigo: winner.articuloCodigo,
              articuloNombre: winner.articuloNombre,
              articuloPrecio: winner.articuloPrecio,
              imagenUrl: winner.imagenUrl,
              participanteNumero: 0,
              clienteId: payload.clienteId,
              clienteCodigo: payload.clienteCodigo,
              clienteNombre: "DNI DE PRUEBA (22.523.947)",
              clienteDni: payload.dni,
              clienteRegistradoWeb: true,
              esDemo: true,
              origen: payload.origen,
              estado: "DEMO",
              createdAt: nowIso,
              expiresAt,
              redeemedAt: null,
              redeemedBy: null,
              comprobanteNumero: null,
            };
          }
        }
        return NextResponse.json({
          ok: true,
          esDemo: true,
          won: Boolean(playerWon && winner),
          premioGanado: winner ? buildPublicPremioView(winner) : null,
          codigoRecord,
          clienteRegistradoWeb: true,
          requiereRegistroWeb: false,
          validezDiasCodigo: db.validezDiasCodigo,
          jugadasUsadasHoy: 0,
          jugadasRestantesHoy: 999,
        });
      }

      // Partida real: registrar handId como cerrado y usar el pool compartido de premios
      db.trucoUsedHands = [payload.handId, ...usedHands].slice(0, 400);
      syncPremiosPoolState(sharedPool);
      sharedPool.totalParticipantes = cleanInt(sharedPool.totalParticipantes, 0) + 1;
      sharedPool.jugadasEnCiclo = cleanInt(sharedPool.jugadasEnCiclo, 0) + 1;
      const turn = sharedPool.totalParticipantes;

      let winner: SlotPremioConfig | null = null;
      let codigoRecord: PremioEmitidoRecord | null = null;
      let trucoPuntosAcreditados = false;
      let trucoPuntosAcreditadosCantidad = 0;
      let trucoNuevoSaldoPuntos: number | null = null;

      if (playerWon) {
        const liveCheck = await lookupClientWebStatusByDni(
          tenant,
          payload.dni,
          payload.clienteId,
          payload.clienteCodigo
        );
        const esMenorDe18Finish =
          Boolean(payload.esMenorDe18) ||
          Boolean(liveCheck.esMenorDe18) ||
          !(liveCheck.registeredWeb && liveCheck.found);
        const hasTrucoCatalogPrizes = (sharedPool.premios || []).some(
          (p) => p.activo && isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0
        );
        const trucoFinishCatalogMeta =
          esMenorDe18Finish || hasTrucoCatalogPrizes
            ? await loadLiveCanjeCatalogWithStock(tenant)
            : null;
        const trucoStockMap = trucoFinishCatalogMeta?.stockByArtId || null;
        const trucoAlcoholArtIds = trucoFinishCatalogMeta?.alcoholArtIds || null;

        // Sorteo ponderado sin reposición: los premios ya otorgados en el ciclo NO vuelven a otorgarse
        const activeWinning = (sharedPool.premios || []).filter((p) => {
          if (!p.activo || p.tipo === "siga_participando") return false;
          if (!isPremioEligibleForAge(p, esMenorDe18Finish, trucoAlcoholArtIds)) return false;
          if (isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0 && trucoStockMap) {
            return (trucoStockMap.get(Number(p.articuloId)) ?? 0) > 0;
          }
          return true;
        });
        const weightedPool = activeWinning
          .map((p) => ({
            premio: p,
            weight: Math.max(0, cleanInt(p.cantidadPorCiclo, 0) - cleanInt(p.otorgadosCiclo, 0)),
          }))
          .filter((it) => it.weight > 0);

        const totalWeight = weightedPool.reduce((acc, it) => acc + it.weight, 0);
        if (totalWeight > 0) {
          const roll = crypto.randomInt(0, totalWeight);
          let cursor = 0;
          for (const it of weightedPool) {
            cursor += it.weight;
            if (roll < cursor) {
              winner = it.premio;
              break;
            }
          }
        }

        if (winner) {
          winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
          winner.otorgadosCiclo = cleanInt(winner.otorgadosCiclo, 0) + 1;
          trucoGame.seqCodigo = cleanInt(trucoGame.seqCodigo, 0) + 1;
          const prefix = trucoGame.prefijoCodigo || "TR";
          const codigo = `${prefix}-${String(trucoGame.seqCodigo).padStart(4, "0")}`;
          const nowIso = new Date().toISOString();
          const isRegisteredNow = Boolean(liveCheck.registeredWeb && liveCheck.found);
          const validityDays = isRegisteredNow
            ? Math.max(1, db.validezDiasCodigo)
            : UNREGISTERED_REGISTRATION_DAYS;
          const expiresAt = new Date(
            Date.now() + validityDays * 24 * 60 * 60 * 1000
          ).toISOString();

          codigoRecord = {
            id: `tr_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
            codigo,
            juegoKey: "truco",
            juegoNombre: trucoGame.nombre || "Truco",
            premioId: winner.id,
            premioNombre: winner.nombre,
            tipo: winner.tipo,
            valor: winner.valor,
            articuloId: winner.articuloId,
            articuloCodigo: winner.articuloCodigo,
            articuloNombre: winner.articuloNombre,
            articuloPrecio: winner.articuloPrecio,
            imagenUrl: winner.imagenUrl,
            participanteNumero: turn,
            clienteId: isRegisteredNow ? liveCheck.clienteId : null,
            clienteCodigo: isRegisteredNow ? liveCheck.clienteCodigo : "",
            clienteNombre: isRegisteredNow ? liveCheck.clienteNombre : `DNI ${payload.dni}`,
            clienteDni: payload.dni,
            clienteRegistradoWeb: isRegisteredNow,
            esDemo: false,
            origen: payload.origen,
            estado: "PENDIENTE",
            createdAt: nowIso,
            expiresAt,
            redeemedAt: null,
            redeemedBy: null,
            comprobanteNumero: null,
          };

          if (winner.tipo === "puntos_club" && isRegisteredNow) {
            const cred = await creditClubFidelPrizePoints(
              tenant,
              codigoRecord,
              {
                clienteId: liveCheck.clienteId,
                clienteCodigo: liveCheck.clienteCodigo,
                clienteNombre: liveCheck.clienteNombre,
                clienteDni: payload.dni,
              },
              "auto_club_fidel"
            );
            if (cred.ok && cred.accredited) {
              trucoPuntosAcreditados = true;
              trucoPuntosAcreditadosCantidad = cred.puntos;
              trucoNuevoSaldoPuntos = cred.saldoPuntos ?? null;
              codigoRecord.estado = "CANJEADO";
              codigoRecord.redeemedAt = nowIso;
              codigoRecord.redeemedBy = "auto_club_fidel";
              codigoRecord.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
            }
          }

          db.codigos.unshift(codigoRecord);
          if (db.codigos.length > 2000) db.codigos = db.codigos.slice(0, 2000);
        }
      }
      if (!winner) {
        const siga = (sharedPool.premios || []).find(
          (p) => p.tipo === "siga_participando" && p.activo
        );
        if (siga) {
          siga.otorgados = cleanInt(siga.otorgados, 0) + 1;
          siga.otorgadosCiclo = cleanInt(siga.otorgadosCiclo, 0) + 1;
        }
      }

      const trucoCycleCompleted = sharedPool.jugadasEnCiclo >= sharedPool.jugadasPorCiclo;
      const trucoCompletedCycleReport = trucoCycleCompleted
        ? completeCycleAndRecordReport(db, trucoGame.nombre || "Truco")
        : null;

      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      return NextResponse.json({
        ok: true,
        esDemo: false,
        won: Boolean(playerWon && winner),
        turno: turn,
        cycleCompleted: trucoCycleCompleted,
        completedCycleReport: trucoCompletedCycleReport,
        premioGanado: winner ? buildPublicPremioView(winner) : null,
        codigoRecord,
        puntosAcreditados: trucoPuntosAcreditados,
        puntosAcreditadosCantidad: trucoPuntosAcreditadosCantidad,
        nuevoSaldoPuntos: trucoNuevoSaldoPuntos,
        clienteRegistradoWeb: Boolean(codigoRecord ? codigoRecord.clienteRegistradoWeb : payload.clienteRegistradoWeb),
        requiereRegistroWeb: Boolean(winner && codigoRecord && !codigoRecord.clienteRegistradoWeb),
        validezDiasCodigo:
          codigoRecord && !codigoRecord.clienteRegistradoWeb
            ? UNREGISTERED_REGISTRATION_DAYS
            : db.validezDiasCodigo,
        jugadasUsadasHoy: 1,
        jugadasRestantesHoy: 0,
      });
    }

    // Pool: iniciar jugada (valida DNI y límite diario, sortea posición/dirección 45° en tablero 8×5)
    if (action === "pool_start") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }

      const poolGame = db.juegos.pool;
      if (!poolGame || !poolGame.implementado) {
        return NextResponse.json(
          { ok: false, message: "El juego Pool no está habilitado." },
          { status: 400 }
        );
      }

      const clienteDni = cleanDniDigits(body.clienteDni || body.dni || "");
      if (!clienteDni || clienteDni.length < 6 || clienteDni.length > 10) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un número de documento (DNI) válido para jugar." },
          { status: 400 }
        );
      }

      const isDemoDni = clienteDni === DEMO_UNLIMITED_DNI;
      const origen: "app" | "kiosco_windows" =
        body.origen === "kiosco_windows" ? "kiosco_windows" : "app";

      const today = todayArgentinaIso();
      const dailyKey = `${today}|dni:${clienteDni}`;
      const usedToday = Number(db.jugadasDiarias[dailyKey] || 0);

      if (!isDemoDni && usedToday >= 1) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            jugadasUsadasHoy: usedToday,
            jugadasRestantesHoy: 0,
            message: "Próxima posibilidad mañana",
          },
          { status: 429 }
        );
      }

      const webStatus = await lookupClientWebStatusByDni(
        tenant,
        clienteDni,
        body.clienteId ? Number(body.clienteId) : null,
        String(body.clienteCodigo || "")
      );
      const clienteRegistradoWeb = Boolean(webStatus.registeredWeb && webStatus.found);
      const clienteId = clienteRegistradoWeb ? webStatus.clienteId : null;
      const clienteCodigo = clienteRegistradoWeb ? webStatus.clienteCodigo : "";
      const clienteNombre = clienteRegistradoWeb
        ? webStatus.clienteNombre
        : String(isDemoDni ? "DNI DE PRUEBA (22.523.947)" : `DNI ${clienteDni}`)
            .trim()
            .slice(0, 120);

      // Consumir la jugada diaria al iniciar para evitar recargas buscando otro tablero
      if (!isDemoDni) {
        db.jugadasDiarias[dailyKey] = usedToday + 1;
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }

      const esMenorDe18Pool =
        !isDemoDni && (Boolean(webStatus.esMenorDe18) || !clienteRegistradoWeb);
      const puzzle = generateRandomPoolPuzzle();
      const handId = `pl_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
      const poolToken = signPoolHandToken({
        handId,
        tenantSlug: tenant.slug,
        dni: clienteDni,
        isDemo: isDemoDni,
        origen,
        clienteId,
        clienteCodigo,
        clienteNombre,
        clienteRegistradoWeb,
        esMenorDe18: esMenorDe18Pool,
        width: puzzle.width,
        height: puzzle.height,
        x0: puzzle.x0,
        y0: puzzle.y0,
        dx0: puzzle.dx0,
        dy0: puzzle.dy0,
        correctPocket: puzzle.correctPocket,
        exp: Date.now() + 20 * 60 * 1000,
      });

      return NextResponse.json({
        ok: true,
        esDemo: isDemoDni,
        poolToken,
        width: puzzle.width,
        height: puzzle.height,
        x0: puzzle.x0,
        y0: puzzle.y0,
        dx0: puzzle.dx0,
        dy0: puzzle.dy0,
        clienteNombre,
        clienteRegistradoWeb,
        validezDiasCodigo: db.validezDiasCodigo,
        jugadasUsadasHoy: isDemoDni ? 0 : usedToday + 1,
        jugadasRestantesHoy: isDemoDni ? 999 : 0,
      });
    }

    // Pool: resolver jugada al elegir uno de los 6 agujeros (A..F)
    if (action === "pool_finish") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Premios no está activo en este momento." },
          { status: 403 }
        );
      }

      const payload = verifyPoolHandToken(String(body.poolToken || ""));
      if (!payload || payload.tenantSlug !== tenant.slug) {
        return NextResponse.json(
          { ok: false, message: "Partida de Pool inválida o expirada." },
          { status: 400 }
        );
      }

      const chosenPocketRaw = String(body.chosenPocket || "").trim().toUpperCase() as PoolPocketId;
      if (!VALID_POOL_POCKETS.includes(chosenPocketRaw)) {
        return NextResponse.json(
          { ok: false, message: "Elegí un agujero válido (A, B, C, D, E o F)." },
          { status: 400 }
        );
      }

      const usedPoolHands = Array.isArray(db.poolUsedHands) ? db.poolUsedHands : [];
      if (usedPoolHands.includes(payload.handId)) {
        return NextResponse.json(
          { ok: false, message: "Esta jugada de Pool ya fue resuelta." },
          { status: 409 }
        );
      }

      const poolGame = db.juegos.pool;
      const sharedPool = db.premiosPool;
      const playerWon = chosenPocketRaw === payload.correctPocket;

      if (payload.isDemo) {
        let winner: SlotPremioConfig | null = null;
        let codigoRecord: PremioEmitidoRecord | null = null;
        if (playerWon) {
          const activeWinningPrizes = (sharedPool.premios || []).filter(
            (p) => p.activo && p.tipo !== "siga_participando"
          );
          if (activeWinningPrizes.length > 0) {
            winner = activeWinningPrizes[crypto.randomInt(0, activeWinningPrizes.length)];
            const nowIso = new Date().toISOString();
            const expiresAt = new Date(
              Date.now() + Math.max(1, db.validezDiasCodigo) * 24 * 60 * 60 * 1000
            ).toISOString();
            const demoNum = String(crypto.randomInt(1000, 10000));
            codigoRecord = {
              id: `demo_${Date.now()}`,
              codigo: `${poolGame.prefijoCodigo || "PL"}-DEMO-${demoNum}`,
              juegoKey: "pool",
              juegoNombre: poolGame.nombre || "Pool",
              premioId: winner.id,
              premioNombre: winner.nombre,
              tipo: winner.tipo,
              valor: winner.valor,
              articuloId: winner.articuloId,
              articuloCodigo: winner.articuloCodigo,
              articuloNombre: winner.articuloNombre,
              articuloPrecio: winner.articuloPrecio,
              imagenUrl: winner.imagenUrl,
              participanteNumero: 0,
              clienteId: payload.clienteId,
              clienteCodigo: payload.clienteCodigo,
              clienteNombre: "DNI DE PRUEBA (22.523.947)",
              clienteDni: payload.dni,
              clienteRegistradoWeb: true,
              esDemo: true,
              origen: payload.origen,
              estado: "DEMO",
              createdAt: nowIso,
              expiresAt,
              redeemedAt: null,
              redeemedBy: null,
              comprobanteNumero: null,
            };
          }
        }
        return NextResponse.json({
          ok: true,
          esDemo: true,
          won: Boolean(playerWon && winner),
          matchedPocket: playerWon,
          chosenPocket: chosenPocketRaw,
          correctPocket: payload.correctPocket,
          premioGanado: winner ? buildPublicPremioView(winner) : null,
          codigoRecord,
          clienteRegistradoWeb: true,
          requiereRegistroWeb: false,
          validezDiasCodigo: db.validezDiasCodigo,
          jugadasUsadasHoy: 0,
          jugadasRestantesHoy: 999,
        });
      }

      // Jugada real: cerrar handId y actualizar el pool compartido de premios
      db.poolUsedHands = [payload.handId, ...usedPoolHands].slice(0, 400);
      syncPremiosPoolState(sharedPool);
      sharedPool.totalParticipantes = cleanInt(sharedPool.totalParticipantes, 0) + 1;
      sharedPool.jugadasEnCiclo = cleanInt(sharedPool.jugadasEnCiclo, 0) + 1;
      const turn = sharedPool.totalParticipantes;

      let winner: SlotPremioConfig | null = null;
      let codigoRecord: PremioEmitidoRecord | null = null;
      let poolPuntosAcreditados = false;
      let poolPuntosAcreditadosCantidad = 0;
      let poolNuevoSaldoPuntos: number | null = null;

      if (playerWon) {
        const liveCheck = await lookupClientWebStatusByDni(
          tenant,
          payload.dni,
          payload.clienteId,
          payload.clienteCodigo
        );
        const esMenorDe18Finish =
          Boolean(payload.esMenorDe18) ||
          Boolean(liveCheck.esMenorDe18) ||
          !(liveCheck.registeredWeb && liveCheck.found);
        const hasPoolCatalogPrizes = (sharedPool.premios || []).some(
          (p) => p.activo && isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0
        );
        const poolFinishCatalogMeta =
          esMenorDe18Finish || hasPoolCatalogPrizes
            ? await loadLiveCanjeCatalogWithStock(tenant)
            : null;
        const poolStockMap = poolFinishCatalogMeta?.stockByArtId || null;
        const poolAlcoholArtIds = poolFinishCatalogMeta?.alcoholArtIds || null;

        const activeWinning = (sharedPool.premios || []).filter((p) => {
          if (!p.activo || p.tipo === "siga_participando") return false;
          if (!isPremioEligibleForAge(p, esMenorDe18Finish, poolAlcoholArtIds)) return false;
          if (isArticlePremioTipo(p.tipo) && Number(p.articuloId) > 0 && poolStockMap) {
            return (poolStockMap.get(Number(p.articuloId)) ?? 0) > 0;
          }
          return true;
        });
        const weightedPool = activeWinning
          .map((p) => ({
            premio: p,
            weight: Math.max(0, cleanInt(p.cantidadPorCiclo, 0) - cleanInt(p.otorgadosCiclo, 0)),
          }))
          .filter((it) => it.weight > 0);

        const totalWeight = weightedPool.reduce((acc, it) => acc + it.weight, 0);
        if (totalWeight > 0) {
          const roll = crypto.randomInt(0, totalWeight);
          let cursor = 0;
          for (const it of weightedPool) {
            cursor += it.weight;
            if (roll < cursor) {
              winner = it.premio;
              break;
            }
          }
        }

        if (winner) {
          winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
          winner.otorgadosCiclo = cleanInt(winner.otorgadosCiclo, 0) + 1;
          poolGame.seqCodigo = cleanInt(poolGame.seqCodigo, 0) + 1;
          const prefix = poolGame.prefijoCodigo || "PL";
          const codigo = `${prefix}-${String(poolGame.seqCodigo).padStart(4, "0")}`;
          const nowIso = new Date().toISOString();
          const isRegisteredNow = Boolean(liveCheck.registeredWeb && liveCheck.found);
          const validityDays = isRegisteredNow
            ? Math.max(1, db.validezDiasCodigo)
            : UNREGISTERED_REGISTRATION_DAYS;
          const expiresAt = new Date(
            Date.now() + validityDays * 24 * 60 * 60 * 1000
          ).toISOString();

          codigoRecord = {
            id: `pl_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
            codigo,
            juegoKey: "pool",
            juegoNombre: poolGame.nombre || "Pool",
            premioId: winner.id,
            premioNombre: winner.nombre,
            tipo: winner.tipo,
            valor: winner.valor,
            articuloId: winner.articuloId,
            articuloCodigo: winner.articuloCodigo,
            articuloNombre: winner.articuloNombre,
            articuloPrecio: winner.articuloPrecio,
            imagenUrl: winner.imagenUrl,
            participanteNumero: turn,
            clienteId: isRegisteredNow ? liveCheck.clienteId : null,
            clienteCodigo: isRegisteredNow ? liveCheck.clienteCodigo : "",
            clienteNombre: isRegisteredNow ? liveCheck.clienteNombre : `DNI ${payload.dni}`,
            clienteDni: payload.dni,
            clienteRegistradoWeb: isRegisteredNow,
            esDemo: false,
            origen: payload.origen,
            estado: "PENDIENTE",
            createdAt: nowIso,
            expiresAt,
            redeemedAt: null,
            redeemedBy: null,
            comprobanteNumero: null,
          };

          if (winner.tipo === "puntos_club" && isRegisteredNow) {
            const cred = await creditClubFidelPrizePoints(
              tenant,
              codigoRecord,
              {
                clienteId: liveCheck.clienteId,
                clienteCodigo: liveCheck.clienteCodigo,
                clienteNombre: liveCheck.clienteNombre,
                clienteDni: payload.dni,
              },
              "auto_club_fidel"
            );
            if (cred.ok && cred.accredited) {
              poolPuntosAcreditados = true;
              poolPuntosAcreditadosCantidad = cred.puntos;
              poolNuevoSaldoPuntos = cred.saldoPuntos ?? null;
              codigoRecord.estado = "CANJEADO";
              codigoRecord.redeemedAt = nowIso;
              codigoRecord.redeemedBy = "auto_club_fidel";
              codigoRecord.comprobanteNumero = `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
            }
          }

          db.codigos.unshift(codigoRecord);
          if (db.codigos.length > 2000) db.codigos = db.codigos.slice(0, 2000);
        }
      }
      if (!winner) {
        const siga = (sharedPool.premios || []).find(
          (p) => p.tipo === "siga_participando" && p.activo
        );
        if (siga) {
          siga.otorgados = cleanInt(siga.otorgados, 0) + 1;
          siga.otorgadosCiclo = cleanInt(siga.otorgadosCiclo, 0) + 1;
        }
      }

      const poolCycleCompleted = sharedPool.jugadasEnCiclo >= sharedPool.jugadasPorCiclo;
      const poolCompletedCycleReport = poolCycleCompleted
        ? completeCycleAndRecordReport(db, poolGame.nombre || "Pool")
        : null;

      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      return NextResponse.json({
        ok: true,
        esDemo: false,
        won: Boolean(playerWon && winner),
        matchedPocket: playerWon,
        chosenPocket: chosenPocketRaw,
        correctPocket: payload.correctPocket,
        turno: turn,
        cycleCompleted: poolCycleCompleted,
        completedCycleReport: poolCompletedCycleReport,
        premioGanado: winner ? buildPublicPremioView(winner) : null,
        codigoRecord,
        puntosAcreditados: poolPuntosAcreditados,
        puntosAcreditadosCantidad: poolPuntosAcreditadosCantidad,
        nuevoSaldoPuntos: poolNuevoSaldoPuntos,
        clienteRegistradoWeb: Boolean(
          codigoRecord ? codigoRecord.clienteRegistradoWeb : payload.clienteRegistradoWeb
        ),
        requiereRegistroWeb: Boolean(winner && codigoRecord && !codigoRecord.clienteRegistradoWeb),
        validezDiasCodigo:
          codigoRecord && !codigoRecord.clienteRegistradoWeb
            ? UNREGISTERED_REGISTRATION_DAYS
            : db.validezDiasCodigo,
        jugadasUsadasHoy: 1,
        jugadasRestantesHoy: 0,
      });
    }

    // Authenticated ERP POST actions
    const session = extractErpSessionFromRequest(req, tenant.slug);
    if (!session) {
      return NextResponse.json(
        { ok: false, message: "Sesión ERP requerida." },
        { status: 401 }
      );
    }

    const actor = String(session.username || body.usuario || "sistema");

    if (action === "redeem_code") {
      const canPos = await canSessionAccessTenantModuleAsync(session, tenant, [
        "facturacion",
        "juegos_sorteos",
      ]);
      if (!canPos) {
        return NextResponse.json({ ok: false, message: "Sin permiso." }, { status: 403 });
      }
      const code = String(body.codigo || "").trim().toUpperCase();
      const comprobanteNumero = String(body.comprobanteNumero || "").trim().slice(0, 60);
      const rec = db.codigos.find((c) => c.codigo.toUpperCase() === code);
      if (!rec) {
        // Verificar si corresponde a un Canje de Club Fidel (CJ-XXXXX)
        const { cliDb, records: canjeRecords } = await loadClubFidelCanjePrizeRecords(tenant);
        const canjeRec = canjeRecords.find((c) => c.codigo.toUpperCase() === code) || null;
        if (!canjeRec) {
          return NextResponse.json(
            { ok: false, message: `No se encontró el código ${code}.` },
            { status: 404 }
          );
        }
        if (
          canjeRec.esDemo ||
          canjeRec.estado === "DEMO" ||
          cleanDniDigits(canjeRec.clienteDni) === DEMO_UNLIMITED_DNI
        ) {
          return NextResponse.json(
            { ok: false, message: `El código ${code} pertenece al DNI de prueba (22.523.947) y no es canjeable.` },
            { status: 403 }
          );
        }
        if (canjeRec.estado !== "PENDIENTE") {
          return NextResponse.json(
            { ok: false, message: `El canje Club Fidel ${code} ya fue entregado.` },
            { status: 409 }
          );
        }

        const { fmt: todayFmt, hora } = getArDatePartsForJuegos();
        const fechaEntregaStr = `${todayFmt} ${hora}`;
        const nowIso = new Date().toISOString();
        const targetIds = new Set<number>(canjeRec.canjeMovIds || []);
        let deliveredCount = 0;

        for (const mRef of cliDb.movimientosFidelizacion) {
          if (!mRef || String(mRef.tipo || "").toUpperCase() !== "CANJE") continue;
          const mId = Number(mRef.id || 0);
          const mTk = String(mRef.nroTicketCanje || "").trim().toUpperCase() ||
            (mId > 0 ? `CJ-${String(mId).padStart(5, "0")}` : "");
          if (mTk !== code && !targetIds.has(mId)) continue;
          if (String(mRef.estadoEntrega || "PENDIENTE").trim().toUpperCase() === "ENTREGADO") continue;
          if (!mRef.nroTicketCanje) mRef.nroTicketCanje = code;
          mRef.estadoEntrega = "ENTREGADO";
          // El stock ya fue descontado por el comprobante emitido en el Facturador (record_pos_sale)
          mRef.stockDescontado = true;
          mRef.fechaEntrega = fechaEntregaStr;
          mRef.entregadoAt = nowIso;
          mRef.entregadoPor = actor;
          if (comprobanteNumero) mRef.comprobanteEntrega = comprobanteNumero;
          deliveredCount++;
        }

        if (deliveredCount === 0) {
          return NextResponse.json(
            { ok: false, message: `El canje Club Fidel ${code} ya figura como ENTREGADO.` },
            { status: 409 }
          );
        }

        cliDb.updatedAt = nowIso;
        cliDb.lastModifiedBy = actor;
        cliDb.lastAction = "deliver_fidelizacion_canje_pos";
        await patchTenantDocKeys(
          tenant,
          "clientes_db",
          {
            updatedAt: cliDb.updatedAt,
            lastModifiedBy: actor,
            lastAction: "deliver_fidelizacion_canje_pos",
            movimientosFidelizacion: cliDb.movimientosFidelizacion,
          },
          cliDb,
          actor,
          "deliver_fidelizacion_canje_pos"
        );

        return NextResponse.json({
          ok: true,
          origen: "club_fidel_canje",
          record: {
            ...canjeRec,
            estado: "CANJEADO",
            redeemedAt: nowIso,
            redeemedBy: actor,
            comprobanteNumero: comprobanteNumero || null,
          },
        });
      }
      if (rec.esDemo || rec.estado === "DEMO" || cleanDniDigits(rec.clienteDni) === DEMO_UNLIMITED_DNI) {
        return NextResponse.json(
          { ok: false, message: `El código ${code} pertenece al DNI de prueba (22.523.947) y no es canjeable.` },
          { status: 403 }
        );
      }
      if (rec.estado !== "PENDIENTE") {
        return NextResponse.json(
          { ok: false, message: `El código ${code} no está pendiente (${rec.estado}).` },
          { status: 409 }
        );
      }

      const webCheck = await lookupClientWebStatusByDni(
        tenant,
        rec.clienteDni,
        body.clienteId ? Number(body.clienteId) : rec.clienteId,
        String(body.clienteCodigo || rec.clienteCodigo || "")
      );
      if (!webCheck.registeredWeb || !webCheck.found) {
        return NextResponse.json(
          {
            ok: false,
            message: `El DNI ${rec.clienteDni} debe estar registrado como cliente antes del ${fmtDateAr(rec.expiresAt)} para otorgar este premio.`,
          },
          { status: 403 }
        );
      }

      if (webCheck.esMenorDe18) {
        const redeemCatalogMeta = await loadLiveCanjeCatalogWithStock(tenant);
        if (isEmittedPrizeAlcoholic(rec, redeemCatalogMeta.alcoholArtIds)) {
          return NextResponse.json(
            {
              ok: false,
              minorBlocked: true,
              message: `⛔ Prohibida la entrega del premio ${code} (${rec.articuloNombre || rec.premioNombre}) a menores de 18 años (rubro Bebidas Alcohólicas).`,
            },
            { status: 403 }
          );
        }
      }

      rec.clienteRegistradoWeb = true;
      if (webCheck.clienteId) rec.clienteId = webCheck.clienteId;
      if (webCheck.clienteCodigo) rec.clienteCodigo = webCheck.clienteCodigo;
      if (webCheck.clienteNombre) rec.clienteNombre = webCheck.clienteNombre;
      if (rec.tipo === "puntos_club") {
        const cred = await creditClubFidelPrizePoints(
          tenant,
          rec,
          {
            clienteId: webCheck.clienteId,
            clienteCodigo: webCheck.clienteCodigo,
            clienteNombre: webCheck.clienteNombre,
            clienteDni: rec.clienteDni,
          },
          actor
        );
        if (!cred.ok || !cred.accredited) {
          return NextResponse.json(
            {
              ok: false,
              message: "No se pudieron acreditar los puntos en Club Fidel para este cliente.",
            },
            { status: 500 }
          );
        }
        rec.comprobanteNumero =
          comprobanteNumero || `CLUB FIDEL +${cred.puntos.toLocaleString("es-AR")} PTS`;
      } else {
        rec.comprobanteNumero = comprobanteNumero || null;
      }
      rec.estado = "CANJEADO";
      rec.redeemedAt = new Date().toISOString();
      rec.redeemedBy = actor;
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, record: rec, summary: buildSummary(db) });
    }

    // Module admin actions
    const canAdmin = await canSessionAccessTenantModuleAsync(session, tenant, [
      "juegos_sorteos",
    ]);
    if (!canAdmin) {
      return NextResponse.json(
        { ok: false, message: "Sin permiso para administrar Juegos y Sorteos." },
        { status: 403 }
      );
    }

    if (action === "upload_premio_image") {
      const dataUrl = String(body.dataUrl || "").trim();
      const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
      if (!match) {
        return NextResponse.json(
          { ok: false, message: "Formato de imagen inválido (usá PNG, JPG o WEBP)." },
          { status: 400 }
        );
      }
      const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
      const b64 = match[2];
      if (b64.length > 900_000) {
        return NextResponse.json(
          { ok: false, message: "La imagen supera el tamaño permitido." },
          { status: 400 }
        );
      }
      const mediaKey = `juegos_premio_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await putTenantMediaInDb(tenant, {
        media_key: mediaKey,
        category: "products",
        mime_type: mimeType,
        data_b64: b64,
        width: 300,
        height: 300,
      });
      const subpathPrefix = !tenant.is_base && tenant.option_type === 2 ? `/${encodeURIComponent(tenant.slug)}` : "/sistema";
      const imageUrl = `${subpathPrefix}/api/juegos.php?action=media&key=${encodeURIComponent(mediaKey)}`;
      return NextResponse.json({ ok: true, mediaKey, imageUrl });
    }

    if (action === "save_config") {
      const scope = String(body.scope || "").trim();
      const keepJuegoVigente = Boolean(body.keepJuegoVigente) || scope === "premios";
      const rawTargetKey = String(body.gameKey || body.juegoVigente || db.juegoVigente) as JuegoKey;
      const jv = keepJuegoVigente
        ? db.juegoVigente
        : (String(body.juegoVigente || db.juegoVigente) as JuegoKey);
      if (!VALID_JUEGO_KEYS.includes(rawTargetKey) || !VALID_JUEGO_KEYS.includes(jv)) {
        return NextResponse.json({ ok: false, message: "Juego inválido." }, { status: 400 });
      }
      if (scope !== "premios" && !db.juegos[rawTargetKey]?.implementado) {
        return NextResponse.json(
          { ok: false, message: `El juego "${db.juegos[rawTargetKey]?.nombre || rawTargetKey}" aún está en preparación.` },
          { status: 400 }
        );
      }
      const targetGame = db.juegos[rawTargetKey];
      const pool = db.premiosPool;
      if (body.jugadasPorCiclo !== undefined && body.jugadasPorCiclo !== null) {
        const nextCycle = cleanInt(body.jugadasPorCiclo, 10, 1000000);
        const assignedWinning = pool.premios
          .filter((p) => p.activo && p.tipo !== "siga_participando")
          .reduce((acc, p) => acc + cleanInt(p.cantidadPorCiclo, 0), 0);
        if (nextCycle < assignedWinning) {
          return NextResponse.json(
            {
              ok: false,
              message: `El ciclo de ${nextCycle.toLocaleString("es-AR")} jugadas no puede ser menor al total de premios activos asignados (${assignedWinning.toLocaleString("es-AR")}). Reducí primero las cantidades de premios.`,
            },
            { status: 400 }
          );
        }
        pool.jugadasPorCiclo = nextCycle;
        if (pool.jugadasEnCiclo >= pool.jugadasPorCiclo) {
          completeCycleAndRecordReport(db, "Ajuste de Ciclo");
        } else {
          syncPremiosPoolState(pool);
        }
      }
      if (
        rawTargetKey === "ruleta" &&
        body.casillerosRueda !== undefined &&
        body.casillerosRueda !== null
      ) {
        targetGame.casillerosRueda = cleanInt(body.casillerosRueda, 6, 24);
      }
      if (
        rawTargetKey === "ruleta_casino" &&
        body.plenosPorJugada !== undefined &&
        body.plenosPorJugada !== null
      ) {
        targetGame.plenosPorJugada = cleanInt(
          body.plenosPorJugada,
          MIN_PLENOS_RULETA,
          MAX_PLENOS_RULETA
        );
      }
      if (
        rawTargetKey === "bingo" &&
        body.bingoDuracionDias !== undefined &&
        body.bingoDuracionDias !== null
      ) {
        const todayAr = todayArgentinaIso();
        if (!db.bingoState) db.bingoState = buildDefaultBingoState(todayAr);
        const nextDur = cleanInt(
          body.bingoDuracionDias,
          MIN_BINGO_DURACION_DIAS,
          MAX_BINGO_DURACION_DIAS
        );
        db.bingoState.duracionDias = nextDur;
        db.bingoState.fechaFinIso = addDaysIsoBingo(
          db.bingoState.fechaInicioIso || todayAr,
          nextDur - 1
        );
      }
      if (!keepJuegoVigente) {
        db.juegoVigente = jv;
      }
      if (body.activo !== undefined) {
        db.activo = body.activo !== false;
      }
      if (body.validezDiasCodigo !== undefined && body.validezDiasCodigo !== null) {
        db.validezDiasCodigo = cleanInt(body.validezDiasCodigo, 1, 365);
      }
      if (body.tituloPublico) {
        db.tituloPublico = String(body.tituloPublico).trim().slice(0, 80) || "Juegos y Premios";
      }
      db.maxJugadasPorDia = 1;
      db.permitirModoKioscoSinLogin = true;
      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "bingo_cut") {
      const todayAr = todayArgentinaIso();
      if (!db.bingoState) db.bingoState = buildDefaultBingoState(todayAr);
      const bs = db.bingoState;
      const nowIso = new Date().toISOString();
      if (!bs.cortadoManualmente) {
        const stats = buildBingoEditionStats(bs, DEMO_UNLIMITED_DNI);
        bs.historialEdiciones.unshift({
          edicionNumero: bs.edicionNumero,
          iniciadoAt: bs.iniciadoAt,
          finalizadoAt: nowIso,
          duracionDias: bs.duracionDias,
          motivoCierre: "corte_manual",
          cerradoPor: String(session.username || "admin"),
          ...stats,
        });
        bs.historialEdiciones = bs.historialEdiciones.slice(0, 30);
      }
      bs.cortadoManualmente = true;
      bs.activo = false;
      bs.cortadoAt = nowIso;
      bs.cortadoPor = String(session.username || "admin");
      db.updatedAt = nowIso;
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "bingo_new_edition") {
      const todayAr = todayArgentinaIso();
      const prev = db.bingoState || buildDefaultBingoState(todayAr);
      const nextDur = cleanInt(
        body.duracionDias ?? body.bingoDuracionDias ?? prev.duracionDias ?? DEFAULT_BINGO_DURACION_DIAS,
        MIN_BINGO_DURACION_DIAS,
        MAX_BINGO_DURACION_DIAS
      );
      const nowIso = new Date().toISOString();
      const hist = Array.isArray(prev.historialEdiciones) ? prev.historialEdiciones.slice() : [];
      if (!prev.cortadoManualmente) {
        const stats = buildBingoEditionStats(prev, DEMO_UNLIMITED_DNI);
        if (stats.totalJugadores > 0 || stats.totalBolillasSacadas > 0) {
          hist.unshift({
            edicionNumero: prev.edicionNumero,
            iniciadoAt: prev.iniciadoAt,
            finalizadoAt: nowIso,
            duracionDias: prev.duracionDias,
            motivoCierre: todayAr > prev.fechaFinIso ? "plazo_cumplido" : "corte_manual",
            cerradoPor: String(session.username || "admin"),
            ...stats,
          });
        }
      }
      db.bingoState = {
        edicionNumero: Math.max(1, prev.edicionNumero + 1),
        activo: true,
        duracionDias: nextDur,
        iniciadoAt: nowIso,
        fechaInicioIso: todayAr,
        fechaFinIso: addDaysIsoBingo(todayAr, nextDur - 1),
        cortadoManualmente: false,
        cortadoAt: null,
        cortadoPor: null,
        cartonesPorDni: {},
        historialEdiciones: hist.slice(0, 30),
      };
      db.updatedAt = nowIso;
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "save_premio") {
      const pool = db.premiosPool;
      const incoming = (body.premio || {}) as AnyObj;
      if (String(incoming.tipo || "").trim() === "orden_compra") {
        return NextResponse.json(
          { ok: false, message: "El tipo de premio Orden de Compra fue deshabilitado." },
          { status: 400 }
        );
      }
      const nombre = String(incoming.nombre || "").trim();
      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un nombre para el premio." },
          { status: 400 }
        );
      }
      let existingIdx = incoming.id
        ? pool.premios.findIndex((p) => p.id === String(incoming.id))
        : -1;
      if (existingIdx < 0 && String(incoming.tipo || "").trim() === "siga_participando") {
        existingIdx = pool.premios.findIndex((p) => p.tipo === "siga_participando");
      }
      const prev = existingIdx >= 0 ? pool.premios[existingIdx] : null;
      const normalized = normalizePremio(
        {
          ...incoming,
          id: prev ? prev.id : `pr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          otorgados:
            incoming.resetOtorgados === true
              ? 0
              : incoming.otorgados !== undefined
                ? cleanInt(incoming.otorgados, 0, 9999999)
                : prev
                  ? prev.otorgados
                  : 0,
          otorgadosCiclo:
            incoming.resetOtorgados === true
              ? 0
              : prev
                ? prev.otorgadosCiclo
                : 0,
        },
        pool.premios.length,
        pool.jugadasPorCiclo
      );

      if (normalized.tipo === "descuento_pct" && normalized.valor <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un porcentaje de descuento mayor a 0." },
          { status: 400 }
        );
      }
      if (normalized.tipo === "puntos_club" && normalized.valor <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá una cantidad de puntos del Club Fidel mayor a 0." },
          { status: 400 }
        );
      }
      if (normalized.tipo === "premio_catalogo" && !normalized.articuloId) {
        return NextResponse.json(
          { ok: false, message: "Seleccioná un artículo del Catálogo de Canjes." },
          { status: 400 }
        );
      }
      if (normalized.tipo === "producto_venta" && !normalized.articuloId) {
        return NextResponse.json(
          { ok: false, message: "Seleccioná un Producto de Venta." },
          { status: 400 }
        );
      }
      if (normalized.tipo !== "siga_participando") {
        if (normalized.cantidadPorCiclo <= 0) {
          return NextResponse.json(
            {
              ok: false,
              message: `Indicá cuántas veces se otorga este premio en el ciclo de ${pool.jugadasPorCiclo.toLocaleString("es-AR")} jugadas.`,
            },
            { status: 400 }
          );
        }
        if (normalized.activo) {
          const otherActiveSum = pool.premios
            .filter(
              (p, i) =>
                i !== existingIdx &&
                p.activo &&
                p.tipo !== "siga_participando"
            )
            .reduce((acc, p) => acc + cleanInt(p.cantidadPorCiclo, 0), 0);
          const maxAllowed = Math.max(0, pool.jugadasPorCiclo - otherActiveSum);
          if (normalized.cantidadPorCiclo > maxAllowed) {
            return NextResponse.json(
              {
                ok: false,
                message: `La suma de premios supera el ciclo de ${pool.jugadasPorCiclo.toLocaleString("es-AR")} jugadas. Disponible para asignar: ${maxAllowed.toLocaleString("es-AR")}.`,
              },
              { status: 400 }
            );
          }
        }
      }

      if (existingIdx >= 0) {
        pool.premios[existingIdx] = normalized;
      } else {
        pool.premios.push(normalized);
      }

      syncPremiosPoolState(pool);
      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, premio: normalized, db, summary: buildSummary(db) });
    }

    if (action === "add_all_canje_premios") {
      const pool = db.premiosPool;
      const cantidadPorProducto = cleanInt(body.cantidadPorProducto ?? 1, 1, 100000);
      const { canjeArticulos } = await loadLiveCanjeCatalogWithStock(tenant);
      const usedArtIds = new Set<number>();
      for (const ep of pool.premios) {
        if (ep && Number(ep.articuloId) > 0) {
          usedArtIds.add(Number(ep.articuloId));
        }
      }
      const unlinked = canjeArticulos.filter((a) => !usedArtIds.has(Number(a.id)));
      if (unlinked.length === 0) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "No hay productos del Catálogo de Premios con stock positivo pendientes de vincular.",
          },
          { status: 400 }
        );
      }

      const currentActiveSum = pool.premios
        .filter((p) => p.activo && p.tipo !== "siga_participando")
        .reduce((acc, p) => acc + cleanInt(p.cantidadPorCiclo, 0), 0);
      const availableInCycle = Math.max(0, pool.jugadasPorCiclo - currentActiveSum);
      const neededTotal = unlinked.length * cantidadPorProducto;
      if (neededTotal > availableInCycle) {
        return NextResponse.json(
          {
            ok: false,
            message: `Agregar ${unlinked.length} productos (${cantidadPorProducto} c/u = ${neededTotal.toLocaleString("es-AR")}) supera el disponible del ciclo (${availableInCycle.toLocaleString("es-AR")} de ${pool.jugadasPorCiclo.toLocaleString("es-AR")}). Aumentá las jugadas por ciclo o reducí la cantidad por producto.`,
          },
          { status: 400 }
        );
      }

      const baseTs = Date.now();
      unlinked.forEach((art, idx) => {
        const normalized = normalizePremio(
          {
            id: `pr_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
            nombre: art.n,
            tipo: "premio_catalogo",
            valor: 0,
            articuloId: art.id,
            articuloCodigo: art.c,
            articuloNombre: art.n,
            articuloPrecio: art.p1f,
            imagenUrl: art.resolvedImageUrl,
            icono: "🎁",
            cantidadPorCiclo: cantidadPorProducto,
            otorgados: 0,
            otorgadosCiclo: 0,
            activo: true,
          },
          pool.premios.length + idx,
          pool.jugadasPorCiclo
        );
        pool.premios.push(normalized);
      });

      syncPremiosPoolState(pool);
      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({
        ok: true,
        addedCount: unlinked.length,
        db,
        summary: buildSummary(db),
      });
    }

    if (action === "delete_premio") {
      const pool = db.premiosPool;
      const premioId = String(body.premioId || "").trim();
      if (!premioId) {
        return NextResponse.json({ ok: false, message: "Premio no especificado." }, { status: 400 });
      }
      const target = pool.premios.find((p) => p.id === premioId);
      if (target && target.tipo === "siga_participando") {
        return NextResponse.json(
          { ok: false, message: "Siga Participando es automático del ciclo y no se puede eliminar." },
          { status: 400 }
        );
      }
      pool.premios = pool.premios.filter((p) => p.id !== premioId);
      syncPremiosPoolState(pool);
      mirrorPoolToGames(db);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "ack_cycle_reports") {
      if (!isSessionAdministrator(session)) {
        return NextResponse.json(
          { ok: false, message: "Solo el Administrador puede confirmar informes de ciclo." },
          { status: 403 }
        );
      }
      const reqIds = Array.isArray(body.reportIds)
        ? new Set(body.reportIds.map((x: unknown) => String(x || "").trim()).filter(Boolean))
        : null;
      const nowIso = new Date().toISOString();
      let changed = false;
      for (const rep of db.ciclosInformes || []) {
        if (!rep || rep.leidoPorAdmin) continue;
        if (!reqIds || reqIds.size === 0 || reqIds.has(rep.id)) {
          rep.leidoPorAdmin = true;
          rep.leidoAt = nowIso;
          rep.leidoPor = actor;
          changed = true;
        }
      }
      if (changed) {
        db.updatedAt = nowIso;
        await putTenantDoc(tenant, "juegos_sorteos_db", db);
      }
      return NextResponse.json({
        ok: true,
        db,
        summary: buildSummary(db),
        pendingCycleReports: (db.ciclosInformes || []).filter((r) => !r.leidoPorAdmin),
      });
    }

    if (action === "reset_counters") {
      const pool = db.premiosPool;
      pool.cicloNumero = 1;
      pool.jugadasEnCiclo = 0;
      pool.totalParticipantes = 0;
      pool.cicloIniciadoAt = new Date().toISOString();
      pool.premios.forEach((p) => {
        p.otorgados = 0;
        p.otorgadosCiclo = 0;
      });
      syncPremiosPoolState(pool);
      mirrorPoolToGames(db);
      db.jugadasDiarias = {};
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "cancel_code") {
      const code = String(body.codigo || "").trim().toUpperCase();
      const rec = db.codigos.find((c) => c.codigo.toUpperCase() === code);
      if (!rec) {
        return NextResponse.json({ ok: false, message: `Código ${code} no encontrado.` }, { status: 404 });
      }
      if (rec.estado !== "PENDIENTE") {
        return NextResponse.json(
          { ok: false, message: `Solo se pueden anular códigos pendientes (actual: ${rec.estado}).` },
          { status: 409 }
        );
      }
      rec.estado = "ANULADO";
      rec.redeemedAt = new Date().toISOString();
      rec.redeemedBy = actor;
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, record: rec, db, summary: buildSummary(db) });
    }

    return NextResponse.json({ ok: false, message: `Acción desconocida: ${action}` }, { status: 400 });
  }

  return NextResponse.json({ ok: false, message: "Método no permitido." }, { status: 405 });
}
