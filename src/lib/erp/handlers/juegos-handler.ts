import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  canSessionAccessTenantModuleAsync,
  getTenantDoc,
  getTenantMediaFromDb,
  listCatalogDeltas,
  putTenantDoc,
  putTenantMediaInDb,
} from "../supabase-server";
import { applyCatalogDeltas } from "./catalog-handler";
import type { ErpTenantRecord } from "../types";

type AnyObj = Record<string, any>;

export type JuegoKey = "slots" | "ruleta" | "bingo";
export type PremioTipo =
  | "descuento_pct"
  | "orden_compra"
  | "premio_catalogo"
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
  totalParticipantes: number;
  seqCodigo: number;
  premios: SlotPremioConfig[];
}

export interface PremioEmitidoRecord {
  id: string;
  codigo: string;
  juegoKey: JuegoKey;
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
  origen: "app" | "kiosco_windows";
  estado: "PENDIENTE" | "CANJEADO" | "ANULADO" | "VENCIDO" | "DEMO";
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  redeemedBy: string | null;
  comprobanteNumero: string | null;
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
  juegos: Record<JuegoKey, JuegoConfigRecord>;
  codigos: PremioEmitidoRecord[];
  jugadasDiarias: Record<string, number>;
}

const VALID_JUEGO_KEYS: JuegoKey[] = ["slots", "ruleta", "bingo"];
const VALID_PREMIO_TIPOS: PremioTipo[] = [
  "descuento_pct",
  "orden_compra",
  "premio_catalogo",
  "siga_participando",
];

// DNI de prueba/demostración: siempre habilitado sin límite diario, pero sus premios NO son canjeables.
const DEMO_UNLIMITED_DNI = "22523947";

function todayArgentinaIso(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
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

function isClientRegisteredOnWeb(cli: AnyObj | null | undefined): boolean {
  if (!cli || typeof cli !== "object") return false;
  if (cli.googleSub && String(cli.googleSub).trim() !== "") return true;
  if (cli.claveWeb && String(cli.claveWeb).trim() !== "") return true;
  if (cli.usuarioWeb && String(cli.usuarioWeb).trim() !== "") return true;
  if (cli.registradoWeb === true || cli.registradoEnWeb === true) return true;
  const orig = String(cli.origenRegistro || "").trim().toUpperCase();
  if (orig === "WEB" || orig === "GOOGLE" || orig === "ONLINE" || orig === "APP" || orig === "CARRITO") {
    return true;
  }
  const email = String(cli.email || "").trim().toLowerCase();
  if (email.includes("@") && Boolean(cli.fechaRegistroWeb || cli.ultimoAccesoWeb || cli.bonoAppInstaladaOtorgado)) {
    return true;
  }
  return false;
}

async function lookupClientWebStatusByDni(
  tenant: ErpTenantRecord,
  rawDni: string
): Promise<{
  found: boolean;
  registeredWeb: boolean;
  clienteId: number | null;
  clienteCodigo: string;
  clienteNombre: string;
}> {
  const targetKeys = extractDocKeys(rawDni);
  if (targetKeys.length === 0) {
    return {
      found: false,
      registeredWeb: false,
      clienteId: null,
      clienteCodigo: "",
      clienteNombre: "",
    };
  }
  try {
    const { payload: cliDb } = await getTenantDoc<AnyObj>(tenant, "clientes_db", {
      clientes: [],
    });
    const list: AnyObj[] = Array.isArray(cliDb?.clientes) ? cliDb.clientes : [];
    let bestMatch: AnyObj | null = null;
    for (const c of list) {
      if (!c) continue;
      const cKeys = extractDocKeys(c.nroDoc || c.nd || c.cuit || c.dni || "");
      if (cKeys.length === 0) continue;
      if (targetKeys.some((k) => cKeys.includes(k))) {
        if (isClientRegisteredOnWeb(c)) {
          bestMatch = c;
          break;
        }
        if (!bestMatch) bestMatch = c;
      }
    }
    if (!bestMatch) {
      return {
        found: false,
        registeredWeb: false,
        clienteId: null,
        clienteCodigo: "",
        clienteNombre: "",
      };
    }
    return {
      found: true,
      registeredWeb: isClientRegisteredOnWeb(bestMatch),
      clienteId: bestMatch.id ? Number(bestMatch.id) : null,
      clienteCodigo: String(bestMatch.codigo || bestMatch.co || ""),
      clienteNombre: String(bestMatch.nombre || bestMatch.no || "").trim(),
    };
  } catch {
    return {
      found: false,
      registeredWeb: false,
      clienteId: null,
      clienteCodigo: "",
      clienteNombre: "",
    };
  }
}

function round2(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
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
      id: "sl_oc_5000",
      nombre: "Orden de Compra $ 5.000",
      tipo: "orden_compra",
      valor: 5000,
      articuloId: null,
      articuloCodigo: "",
      articuloNombre: "",
      articuloPrecio: 0,
      imagenUrl: "",
      icono: "$ 5.000",
      colorHex: "#0ea5e9",
      cantidadPorCiclo: 10,
      otorgadosCiclo: 0,
      cantidadMaxima: 10,
      otorgados: 0,
      cadaCuantos: 100,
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
      cantidadPorCiclo: 860,
      otorgadosCiclo: 0,
      cantidadMaxima: 860,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    },
  ];
}

function buildDefaultDb(): JuegosSorteosDb {
  return {
    version: 3,
    updatedAt: new Date().toISOString(),
    activo: true,
    juegoVigente: "slots",
    maxJugadasPorDia: 1,
    validezDiasCodigo: 7,
    permitirModoKioscoSinLogin: true,
    tituloPublico: "Juegos y Premios",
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
        premios: buildDefaultSlotsPremios(),
      },
      ruleta: {
        key: "ruleta",
        nombre: "Rueda de la Fortuna",
        prefijoCodigo: "RF",
        implementado: false,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: [],
      },
      bingo: {
        key: "bingo",
        nombre: "Bingo",
        prefijoCodigo: "BG",
        implementado: false,
        jugadasPorCiclo: DEFAULT_JUGADAS_POR_CICLO,
        cicloNumero: 1,
        jugadasEnCiclo: 0,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: [],
      },
    },
    codigos: [],
    jugadasDiarias: {},
  };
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
      : tipo === "orden_compra"
        ? Math.max(0, round2(raw?.valor))
        : 0;
  const defaultIcono =
    tipo === "descuento_pct"
      ? `${valor || 10}%`
      : tipo === "orden_compra"
        ? `$ ${Math.round(valor || 1000).toLocaleString("es-AR")}`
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

  return {
    id: String(raw?.id || `pr_${Date.now()}_${idx}`).trim(),
    nombre: String(raw?.nombre || "Premio").trim().slice(0, 120),
    tipo,
    valor,
    articuloId: raw?.articuloId ? Number(raw.articuloId) : null,
    articuloCodigo: String(raw?.articuloCodigo || "").trim().slice(0, 30),
    articuloNombre: String(raw?.articuloNombre || "").trim().slice(0, 140),
    articuloPrecio: Math.max(0, round2(raw?.articuloPrecio)),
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

function syncGameCycleState(game: JuegoConfigRecord): void {
  game.jugadasPorCiclo = cleanInt(game.jugadasPorCiclo || DEFAULT_JUGADAS_POR_CICLO, 10, 1000000);
  game.cicloNumero = cleanInt(game.cicloNumero || 1, 1, 9999999);
  game.jugadasEnCiclo = cleanInt(game.jugadasEnCiclo || 0, 0, game.jugadasPorCiclo);

  if (game.implementado) {
    // Asegurar exactamente un premio "Siga Participando" automático
    const sigas = game.premios.filter((p) => p.tipo === "siga_participando");
    if (sigas.length === 0) {
      game.premios.push({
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
      game.premios = game.premios.filter(
        (p) => p.tipo !== "siga_participando" || p.id === keepId
      );
    }
  }

  let sumActiveWinning = 0;
  for (const p of game.premios) {
    if (p.tipo === "siga_participando") continue;
    p.cantidadPorCiclo = cleanInt(p.cantidadPorCiclo, 0, game.jugadasPorCiclo);
    p.cantidadMaxima = p.cantidadPorCiclo;
    p.cadaCuantos =
      p.cantidadPorCiclo > 0
        ? Math.max(1, Math.round(game.jugadasPorCiclo / p.cantidadPorCiclo))
        : 0;
    if (p.activo) {
      sumActiveWinning += p.cantidadPorCiclo;
    }
  }

  // Si por migración legacy los premios activos superan el ciclo, ajustar sin romper el total
  if (sumActiveWinning > game.jugadasPorCiclo && sumActiveWinning > 0) {
    const scale = game.jugadasPorCiclo / sumActiveWinning;
    let adjustedSum = 0;
    for (const p of game.premios) {
      if (p.tipo === "siga_participando" || !p.activo) continue;
      const nextQty = Math.max(0, Math.floor(p.cantidadPorCiclo * scale));
      p.cantidadPorCiclo = nextQty;
      p.cantidadMaxima = nextQty;
      p.cadaCuantos =
        nextQty > 0 ? Math.max(1, Math.round(game.jugadasPorCiclo / nextQty)) : 0;
      adjustedSum += nextQty;
    }
    sumActiveWinning = adjustedSum;
  }

  const siga = game.premios.find((p) => p.tipo === "siga_participando");
  if (siga) {
    siga.activo = true;
    siga.cantidadPorCiclo = Math.max(0, game.jugadasPorCiclo - sumActiveWinning);
    siga.cantidadMaxima = siga.cantidadPorCiclo;
    siga.cadaCuantos = 0;
  }

  // Si el ciclo alcanzó el límite configurado, reiniciar automáticamente para el siguiente ciclo
  if (game.jugadasEnCiclo >= game.jugadasPorCiclo) {
    game.cicloNumero = cleanInt(game.cicloNumero, 1) + 1;
    game.jugadasEnCiclo = 0;
    for (const p of game.premios) {
      p.otorgadosCiclo = 0;
    }
  }
}

function computeCycleStats(game: JuegoConfigRecord) {
  const jugadasPorCiclo = cleanInt(game.jugadasPorCiclo || DEFAULT_JUGADAS_POR_CICLO, 10, 1000000);
  const jugadasEnCiclo = cleanInt(game.jugadasEnCiclo || 0, 0, jugadasPorCiclo);
  const jugadasRestantes = Math.max(0, jugadasPorCiclo - jugadasEnCiclo);
  let premiosAsignadosCiclo = 0;
  let premiosEntregadosCiclo = 0;
  let premiosRestantesCiclo = 0;

  for (const p of game.premios || []) {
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
    cicloNumero: cleanInt(game.cicloNumero || 1, 1, 9999999),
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
  for (const key of VALID_JUEGO_KEYS) {
    const src = raw.juegos && typeof raw.juegos === "object" ? raw.juegos[key] : null;
    if (src && typeof src === "object") {
      const jugadasPorCiclo = cleanInt(
        src.jugadasPorCiclo ?? def.juegos[key].jugadasPorCiclo,
        10,
        1000000
      );
      const totalParticipantes = cleanInt(src.totalParticipantes, 0, 99999999);
      const jugadasEnCiclo =
        src.jugadasEnCiclo !== undefined && src.jugadasEnCiclo !== null
          ? cleanInt(src.jugadasEnCiclo, 0, jugadasPorCiclo)
          : totalParticipantes % jugadasPorCiclo;
      const cicloNumero =
        src.cicloNumero !== undefined && src.cicloNumero !== null
          ? cleanInt(src.cicloNumero, 1, 9999999)
          : Math.floor(totalParticipantes / jugadasPorCiclo) + 1;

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
        totalParticipantes,
        seqCodigo: cleanInt(src.seqCodigo, 0, 99999999),
        premios: Array.isArray(src.premios)
          ? src.premios.map((p: AnyObj, i: number) =>
              normalizePremio(p, i, jugadasPorCiclo)
            )
          : def.juegos[key].premios,
      };
      syncGameCycleState(juegos[key]);
    } else {
      syncGameCycleState(juegos[key]);
    }
  }

  const nowMs = Date.now();
  const codigos: PremioEmitidoRecord[] = Array.isArray(raw.codigos)
    ? raw.codigos.slice(0, 2000).map((c: AnyObj) => {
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

  return {
    version: Number(raw.version) || 2,
    updatedAt: String(raw.updatedAt || def.updatedAt),
    activo: raw.activo !== false,
    juegoVigente,
    maxJugadasPorDia: 1, // Regla fija: 1 jugada por día por DNI (App + Salón unificados, no acumulativas)
    validezDiasCodigo: cleanInt(raw.validezDiasCodigo ?? 7, 1, 365),
    permitirModoKioscoSinLogin: raw.permitirModoKioscoSinLogin !== false,
    tituloPublico: String(raw.tituloPublico || "Juegos y Premios").trim().slice(0, 80),
    juegos,
    codigos,
    jugadasDiarias,
  };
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
  const effective =
    pool.length >= 2
      ? pool
      : [
          ...pool,
          {
            id: "_fallback_a",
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
          },
          {
            id: "_fallback_b",
            nombre: "Suerte Próxima",
            tipo: "siga_participando" as PremioTipo,
            valor: 0,
            articuloId: null,
            articuloCodigo: "",
            articuloNombre: "",
            imagenUrl: "",
            icono: "⭐",
            colorHex: "#d4a017",
            disponible: true,
          },
        ];

  const pick = () => effective[Math.floor(Math.random() * effective.length)];
  const r0 = pick();
  const r1 = pick();
  let r2 = pick();
  if (r0.id === r1.id && r1.id === r2.id) {
    const others = effective.filter((item) => item.id !== r0.id);
    if (others.length > 0) {
      r2 = others[Math.floor(Math.random() * others.length)];
    }
  }
  return [r0, r1, r2];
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
  const ciclo = computeCycleStats(activeGame || db.juegos.slots);
  return {
    juegoVigente: db.juegoVigente,
    juegoVigenteNombre: activeGame?.nombre || "Slots",
    totalParticipantes: activeGame?.totalParticipantes || 0,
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
      const premiosPublicos = (activeGame?.premios || [])
        .filter((p) => p.activo)
        .map(buildPublicPremioView);

      const misCodigos =
        clienteId > 0 || clienteDni
          ? db.codigos
              .filter(
                (c) =>
                  !c.esDemo &&
                  ((clienteDni && cleanDniDigits(c.clienteDni) === clienteDni) ||
                    (clienteId > 0 && Number(c.clienteId) === clienteId))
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
          jugadasUsadasHoy: usedToday,
          jugadasRestantesHoy: remainingToday,
          juegoActivo: {
            key: activeGame.key,
            nombre: activeGame.nombre,
            prefijoCodigo: activeGame.prefijoCodigo,
            implementado: activeGame.implementado,
            premios: premiosPublicos,
          },
          misCodigos,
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
      if (!code) {
        return NextResponse.json({ ok: false, message: "Ingresá un código de premio." }, { status: 400 });
      }
      const rec = db.codigos.find((c) => c.codigo.toUpperCase() === code) || null;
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
          reason: `El código ${code} ya fue canjeado${rec.comprobanteNumero ? ` en comprobante ${rec.comprobanteNumero}` : ""}.`,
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

      // Verificar en vivo si el DNI del ganador ya está registrado en la Web
      const webCheck = await lookupClientWebStatusByDni(tenant, rec.clienteDni);
      const isWebReg = webCheck.registeredWeb || rec.clienteRegistradoWeb;
      if (!isWebReg) {
        return NextResponse.json({
          ok: true,
          found: true,
          valid: false,
          requiresWebRegistration: true,
          reason: `El DNI ${rec.clienteDni} todavía no está registrado en la Web. Tiene plazo hasta el ${fmtDateAr(rec.expiresAt)} para registrarse y efectivizar el premio ${code}.`,
          record: { ...rec, clienteRegistradoWeb: false },
        });
      }

      return NextResponse.json({
        ok: true,
        found: true,
        valid: true,
        reason: "",
        record: { ...rec, clienteRegistradoWeb: true },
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

      const [{ payload: rawCatalog }, catalogDeltas] = await Promise.all([
        getTenantDoc<AnyObj>(tenant, "catalog_db", { articulos: [] }),
        listCatalogDeltas(tenant),
      ]);
      const mergedCatalog = applyCatalogDeltas(rawCatalog || { articulos: [] }, catalogDeltas);
      const arts: AnyObj[] = Array.isArray(mergedCatalog?.articulos)
        ? mergedCatalog.articulos
        : [];
      const canjeArticulos = arts
        .filter((a) => {
          if (!a || typeof a !== "object") return false;
          if (Number(a.bl ?? 0) === 1 || Number(a.id) === 4407) return false;
          return Number(a.cfid ?? 0) === 1;
        })
        .map((a) => ({
          id: Number(a.id || 0),
          c: String(a.c ?? a.co ?? "").trim(),
          n: String(a.n ?? a.no ?? "").trim(),
          p1f: round2(a.p1f ?? 0),
          im: String(a.im ?? "").trim(),
          ims: a.ims ? String(a.ims) : null,
          cfid: 1,
          bc: Array.isArray(a.bc) ? a.bc.slice(0, 1) : [],
        }))
        .sort((a, b) => a.n.localeCompare(b.n, "es-AR", { sensitivity: "base" }));

      return NextResponse.json(
        {
          ok: true,
          articulos: canjeArticulos,
          total: canjeArticulos.length,
        },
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

    return NextResponse.json(
      {
        ok: true,
        db,
        summary: buildSummary(db),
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

      const activeGame = db.juegos[db.juegoVigente] || db.juegos.slots;
      if (!activeGame || !activeGame.implementado) {
        return NextResponse.json(
          {
            ok: false,
            message: `El juego "${activeGame?.nombre || db.juegoVigente}" todavía no está disponible.`,
          },
          { status: 400 }
        );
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
            message: "Este DNI ya participó hoy (1 jugada por día entre la App y el Salón). ¡Volvé mañana!",
          },
          { status: 429 }
        );
      }

      // Consultar estado de registración Web en clientes_db
      const webStatus = await lookupClientWebStatusByDni(tenant, clienteDni);
      const clienteId = webStatus.clienteId || (body.clienteId ? Number(body.clienteId) : null);
      const clienteCodigo = webStatus.clienteCodigo || String(body.clienteCodigo || "").trim().slice(0, 30);
      const clienteNombre =
        webStatus.clienteNombre ||
        String(body.clienteNombre || (isDemoDni ? "MODO DEMO (22.523.947)" : `DNI ${clienteDni}`))
          .trim()
          .slice(0, 120);
      const clienteRegistradoWeb = Boolean(
        webStatus.registeredWeb || (origen === "app" && Boolean(body.clienteId))
      );

      const publicPool = activeGame.premios
        .filter((p) => p.activo)
        .map(buildPublicPremioView);

      let winner: SlotPremioConfig | null = null;
      let turn = activeGame.totalParticipantes;
      let codigoRecord: PremioEmitidoRecord | null = null;
      let reels: ReturnType<typeof buildPublicPremioView>[] = [];

      if (isDemoDni) {
        // Modo demostración ilimitado (DNI 22.523.947):
        // Alterna demostraciones ganadoras y no ganadoras (~50% win) SIN consumir cupos ni alterar contadores reales.
        const activeWinningPrizes = activeGame.premios.filter(
          (p) => p.activo && p.tipo !== "siga_participando"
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

        return NextResponse.json({
          ok: true,
          esDemo: true,
          won: Boolean(winner),
          turno: 0,
          reels,
          premioGanado: winner ? buildPublicPremioView(winner) : null,
          codigoRecord,
          clienteRegistradoWeb: true,
          requiereRegistroWeb: false,
          validezDiasCodigo: db.validezDiasCodigo,
          jugadasUsadasHoy: 0,
          jugadasRestantesHoy: 999,
        });
      }

      // Jugada real: sorteo tipo urna sin reposición dentro del ciclo configurado (reinicia al completar el ciclo)
      syncGameCycleState(activeGame);
      const remainingPlays = Math.max(1, activeGame.jugadasPorCiclo - activeGame.jugadasEnCiclo);
      const winningPool = activeGame.premios
        .filter((p) => p.activo && p.tipo !== "siga_participando")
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

      activeGame.totalParticipantes = cleanInt(activeGame.totalParticipantes, 0) + 1;
      activeGame.jugadasEnCiclo = cleanInt(activeGame.jugadasEnCiclo, 0) + 1;
      turn = activeGame.totalParticipantes;
      db.jugadasDiarias[dailyKey] = usedToday + 1;

      if (winner) {
        winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
        winner.otorgadosCiclo = cleanInt(winner.otorgadosCiclo, 0) + 1;
        activeGame.seqCodigo = cleanInt(activeGame.seqCodigo, 0) + 1;
        const prefix = activeGame.prefijoCodigo || "SL";
        const codigo = `${prefix}-${String(activeGame.seqCodigo).padStart(4, "0")}`;
        const nowIso = new Date().toISOString();
        const expiresAt = new Date(
          Date.now() + Math.max(1, db.validezDiasCodigo) * 24 * 60 * 60 * 1000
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

        db.codigos.unshift(codigoRecord);
        if (db.codigos.length > 2000) db.codigos = db.codigos.slice(0, 2000);

        const winPub = buildPublicPremioView(winner);
        reels = [winPub, winPub, winPub];
      } else {
        const siga = activeGame.premios.find(
          (p) => p.tipo === "siga_participando" && p.activo
        );
        if (siga) {
          siga.otorgados = cleanInt(siga.otorgados, 0) + 1;
          siga.otorgadosCiclo = cleanInt(siga.otorgadosCiclo, 0) + 1;
        }
        reels = pickNonWinningReels(publicPool);
      }

      // Al completarse el ciclo (ej. 1000/1000), reiniciar automáticamente para el siguiente ciclo
      const cycleCompleted = activeGame.jugadasEnCiclo >= activeGame.jugadasPorCiclo;
      if (cycleCompleted) {
        syncGameCycleState(activeGame);
      }

      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      return NextResponse.json({
        ok: true,
        esDemo: false,
        won: Boolean(winner),
        turno: turn,
        cicloNumero: activeGame.cicloNumero,
        jugadasEnCiclo: activeGame.jugadasEnCiclo,
        jugadasPorCiclo: activeGame.jugadasPorCiclo,
        cycleCompleted,
        reels,
        premioGanado: winner ? buildPublicPremioView(winner) : null,
        codigoRecord,
        clienteRegistradoWeb,
        requiereRegistroWeb: Boolean(winner && !clienteRegistradoWeb),
        validezDiasCodigo: db.validezDiasCodigo,
        jugadasUsadasHoy: usedToday + 1,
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
        return NextResponse.json(
          { ok: false, message: `No se encontró el código ${code}.` },
          { status: 404 }
        );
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

      const webCheck = await lookupClientWebStatusByDni(tenant, rec.clienteDni);
      if (!webCheck.registeredWeb && !rec.clienteRegistradoWeb) {
        return NextResponse.json(
          {
            ok: false,
            message: `El DNI ${rec.clienteDni} debe registrarse en la Web antes del ${fmtDateAr(rec.expiresAt)} para efectivizar este premio.`,
          },
          { status: 403 }
        );
      }

      rec.clienteRegistradoWeb = true;
      rec.estado = "CANJEADO";
      rec.redeemedAt = new Date().toISOString();
      rec.redeemedBy = actor;
      rec.comprobanteNumero = comprobanteNumero || null;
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
      const jv = String(body.juegoVigente || db.juegoVigente) as JuegoKey;
      if (!VALID_JUEGO_KEYS.includes(jv)) {
        return NextResponse.json({ ok: false, message: "Juego inválido." }, { status: 400 });
      }
      if (!db.juegos[jv]?.implementado) {
        return NextResponse.json(
          { ok: false, message: `El juego "${db.juegos[jv]?.nombre || jv}" aún está en preparación.` },
          { status: 400 }
        );
      }
      const targetGame = db.juegos[jv];
      if (body.jugadasPorCiclo !== undefined && body.jugadasPorCiclo !== null) {
        const nextCycle = cleanInt(body.jugadasPorCiclo, 10, 1000000);
        const assignedWinning = targetGame.premios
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
        targetGame.jugadasPorCiclo = nextCycle;
        syncGameCycleState(targetGame);
      }
      db.activo = body.activo !== false;
      db.juegoVigente = jv;
      db.maxJugadasPorDia = 1;
      db.validezDiasCodigo = cleanInt(body.validezDiasCodigo ?? db.validezDiasCodigo, 1, 365);
      db.permitirModoKioscoSinLogin = true;
      if (body.tituloPublico) {
        db.tituloPublico = String(body.tituloPublico).trim().slice(0, 80) || "Juegos y Premios";
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "save_premio") {
      const juegoKey = String(body.juegoKey || "slots") as JuegoKey;
      const game = db.juegos[juegoKey];
      if (!game) {
        return NextResponse.json({ ok: false, message: "Juego no encontrado." }, { status: 404 });
      }
      const incoming = (body.premio || {}) as AnyObj;
      const nombre = String(incoming.nombre || "").trim();
      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un nombre para el premio." },
          { status: 400 }
        );
      }
      let existingIdx = incoming.id
        ? game.premios.findIndex((p) => p.id === String(incoming.id))
        : -1;
      // Si intenta guardar Siga Participando, reutilizar siempre el único registro automático
      if (existingIdx < 0 && String(incoming.tipo || "").trim() === "siga_participando") {
        existingIdx = game.premios.findIndex((p) => p.tipo === "siga_participando");
      }
      const prev = existingIdx >= 0 ? game.premios[existingIdx] : null;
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
        game.premios.length,
        game.jugadasPorCiclo
      );

      if (normalized.tipo === "descuento_pct" && normalized.valor <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un porcentaje de descuento mayor a 0." },
          { status: 400 }
        );
      }
      if (normalized.tipo === "orden_compra" && normalized.valor <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un importe mayor a 0 para la orden de compra." },
          { status: 400 }
        );
      }
      if (normalized.tipo === "premio_catalogo" && !normalized.articuloId) {
        return NextResponse.json(
          { ok: false, message: "Seleccioná un artículo del Catálogo de Canjes." },
          { status: 400 }
        );
      }
      if (normalized.tipo !== "siga_participando") {
        if (normalized.cantidadPorCiclo <= 0) {
          return NextResponse.json(
            {
              ok: false,
              message: `Indicá cuántas veces se otorga este premio en el ciclo de ${game.jugadasPorCiclo.toLocaleString("es-AR")} jugadas.`,
            },
            { status: 400 }
          );
        }
        if (normalized.activo) {
          const otherActiveSum = game.premios
            .filter(
              (p, i) =>
                i !== existingIdx &&
                p.activo &&
                p.tipo !== "siga_participando"
            )
            .reduce((acc, p) => acc + cleanInt(p.cantidadPorCiclo, 0), 0);
          const maxAllowed = Math.max(0, game.jugadasPorCiclo - otherActiveSum);
          if (normalized.cantidadPorCiclo > maxAllowed) {
            return NextResponse.json(
              {
                ok: false,
                message: `La suma de premios supera el ciclo de ${game.jugadasPorCiclo.toLocaleString("es-AR")} jugadas. Disponible para asignar: ${maxAllowed.toLocaleString("es-AR")}.`,
              },
              { status: 400 }
            );
          }
        }
      }

      if (existingIdx >= 0) {
        game.premios[existingIdx] = normalized;
      } else {
        game.premios.push(normalized);
      }

      syncGameCycleState(game);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, premio: normalized, db, summary: buildSummary(db) });
    }

    if (action === "delete_premio") {
      const juegoKey = String(body.juegoKey || "slots") as JuegoKey;
      const game = db.juegos[juegoKey];
      const premioId = String(body.premioId || "").trim();
      if (!game || !premioId) {
        return NextResponse.json({ ok: false, message: "Premio no especificado." }, { status: 400 });
      }
      const target = game.premios.find((p) => p.id === premioId);
      if (target && target.tipo === "siga_participando") {
        return NextResponse.json(
          { ok: false, message: "Siga Participando es automático del ciclo y no se puede eliminar." },
          { status: 400 }
        );
      }
      game.premios = game.premios.filter((p) => p.id !== premioId);
      syncGameCycleState(game);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);
      return NextResponse.json({ ok: true, db, summary: buildSummary(db) });
    }

    if (action === "reset_counters") {
      const juegoKey = String(body.juegoKey || "slots") as JuegoKey;
      const game = db.juegos[juegoKey];
      if (!game) {
        return NextResponse.json({ ok: false, message: "Juego no encontrado." }, { status: 404 });
      }
      game.cicloNumero = 1;
      game.jugadasEnCiclo = 0;
      game.totalParticipantes = 0;
      game.premios.forEach((p) => {
        p.otorgados = 0;
        p.otorgadosCiclo = 0;
      });
      syncGameCycleState(game);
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
