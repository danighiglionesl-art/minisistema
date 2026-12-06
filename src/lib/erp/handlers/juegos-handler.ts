import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  canSessionAccessTenantModuleAsync,
  getTenantDoc,
  putTenantDoc,
} from "../supabase-server";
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
  origen: "app" | "kiosco_windows";
  estado: "PENDIENTE" | "CANJEADO" | "ANULADO" | "VENCIDO";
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

function todayArgentinaIso(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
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
      cantidadMaxima: 50,
      otorgados: 0,
      cadaCuantos: 5,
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
      cantidadMaxima: 20,
      otorgados: 0,
      cadaCuantos: 15,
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
      cantidadMaxima: 10,
      otorgados: 0,
      cadaCuantos: 30,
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
      cantidadMaxima: 0,
      otorgados: 0,
      cadaCuantos: 0,
      activo: true,
    },
  ];
}

function buildDefaultDb(): JuegosSorteosDb {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    activo: true,
    juegoVigente: "slots",
    maxJugadasPorDia: 1,
    validezDiasCodigo: 7,
    permitirModoKioscoSinLogin: true,
    tituloPublico: "Juegos y Sorteos",
    juegos: {
      slots: {
        key: "slots",
        nombre: "Slots",
        prefijoCodigo: "SL",
        implementado: true,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: buildDefaultSlotsPremios(),
      },
      ruleta: {
        key: "ruleta",
        nombre: "Rueda de la Fortuna",
        prefijoCodigo: "RF",
        implementado: false,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: [],
      },
      bingo: {
        key: "bingo",
        nombre: "Bingo",
        prefijoCodigo: "BG",
        implementado: false,
        totalParticipantes: 0,
        seqCodigo: 0,
        premios: [],
      },
    },
    codigos: [],
    jugadasDiarias: {},
  };
}

function normalizePremio(raw: AnyObj, idx: number): SlotPremioConfig {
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
    cantidadMaxima:
      tipo === "siga_participando" ? 0 : cleanInt(raw?.cantidadMaxima, 0, 999999),
    otorgados: cleanInt(raw?.otorgados, 0, 9999999),
    cadaCuantos:
      tipo === "siga_participando" ? 0 : cleanInt(raw?.cadaCuantos, 0, 999999),
    activo: raw?.activo !== false,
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
      juegos[key] = {
        key,
        nombre: String(src.nombre || def.juegos[key].nombre).trim(),
        prefijoCodigo: String(src.prefijoCodigo || def.juegos[key].prefijoCodigo)
          .trim()
          .toUpperCase()
          .slice(0, 6),
        implementado: def.juegos[key].implementado,
        totalParticipantes: cleanInt(src.totalParticipantes, 0, 99999999),
        seqCodigo: cleanInt(src.seqCodigo, 0, 99999999),
        premios: Array.isArray(src.premios)
          ? src.premios.map((p: AnyObj, i: number) => normalizePremio(p, i))
          : def.juegos[key].premios,
      };
    }
  }

  const nowMs = Date.now();
  const codigos: PremioEmitidoRecord[] = Array.isArray(raw.codigos)
    ? raw.codigos.slice(0, 2000).map((c: AnyObj) => {
        let estado = String(c?.estado || "PENDIENTE").toUpperCase() as PremioEmitidoRecord["estado"];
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
          clienteDni: String(c?.clienteDni || ""),
          origen: c?.origen === "kiosco_windows" ? "kiosco_windows" : "app",
          estado,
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
    version: Number(raw.version) || 1,
    updatedAt: String(raw.updatedAt || def.updatedAt),
    activo: raw.activo !== false,
    juegoVigente,
    maxJugadasPorDia: cleanInt(raw.maxJugadasPorDia ?? 1, 0, 999),
    validezDiasCodigo: cleanInt(raw.validezDiasCodigo ?? 7, 1, 365),
    permitirModoKioscoSinLogin: raw.permitirModoKioscoSinLogin !== false,
    tituloPublico: String(raw.tituloPublico || "Juegos y Sorteos").trim().slice(0, 80),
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
        p.cantidadMaxima === 0 ||
        p.otorgados < p.cantidadMaxima),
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
  // Ensure 3 reels are NEVER identical on a losing spin
  if (r0.id === r1.id && r1.id === r2.id) {
    const others = effective.filter((item) => item.id !== r0.id);
    if (others.length > 0) {
      r2 = others[Math.floor(Math.random() * others.length)];
    }
  }
  return [r0, r1, r2];
}

function buildSummary(db: JuegosSorteosDb) {
  const codigos = db.codigos || [];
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
  return {
    juegoVigente: db.juegoVigente,
    juegoVigenteNombre: activeGame?.nombre || "Slots",
    totalParticipantes: activeGame?.totalParticipantes || 0,
    totalCodigosEmitidos: codigos.length,
    pendientes,
    canjeados,
    vencidos,
    anulados,
  };
}

export async function handleErpJuegos(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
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
      const clienteIdRaw = req.nextUrl.searchParams.get("clienteId") || "";
      const clienteDniRaw = String(req.nextUrl.searchParams.get("clienteDni") || "").replace(/\D/g, "");
      const clienteId = Number(clienteIdRaw) || 0;
      const today = todayArgentinaIso();
      const cliKey = clienteId > 0 ? `id:${clienteId}` : clienteDniRaw ? `dni:${clienteDniRaw}` : "";
      const usedToday = cliKey ? Number(db.jugadasDiarias[`${today}|${cliKey}`] || 0) : 0;
      const maxPerDay = db.maxJugadasPorDia;
      const remainingToday = maxPerDay === 0 ? 999 : Math.max(0, maxPerDay - usedToday);

      const activeGame = db.juegos[db.juegoVigente] || db.juegos.slots;
      const premiosPublicos = (activeGame?.premios || [])
        .filter((p) => p.activo)
        .map(buildPublicPremioView);

      const misCodigos =
        clienteId > 0 || clienteDniRaw
          ? db.codigos
              .filter(
                (c) =>
                  (clienteId > 0 && Number(c.clienteId) === clienteId) ||
                  (clienteDniRaw && c.clienteDni.replace(/\D/g, "") === clienteDniRaw)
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
          maxJugadasPorDia: maxPerDay,
          validezDiasCodigo: db.validezDiasCodigo,
          permitirModoKioscoSinLogin: db.permitirModoKioscoSinLogin,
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
          reason: `El código ${code} venció el ${rec.expiresAt.slice(0, 10)}.`,
          record: rec,
        });
      }
      return NextResponse.json({
        ok: true,
        found: true,
        valid: true,
        reason: "",
        record: rec,
      });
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

    // Public play action (Carrito / App / Kiosco Windows)
    if (action === "play") {
      if (!moduleEnabled || !db.activo) {
        return NextResponse.json(
          { ok: false, message: "Juegos y Sorteos no está activo en este momento." },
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

      const origen: "app" | "kiosco_windows" =
        body.origen === "kiosco_windows" ? "kiosco_windows" : "app";
      const clienteId = body.clienteId ? Number(body.clienteId) : null;
      const clienteCodigo = String(body.clienteCodigo || "").trim().slice(0, 30);
      const clienteNombre = String(body.clienteNombre || (origen === "kiosco_windows" ? "SALÓN / KIOSCO" : "CLIENTE"))
        .trim()
        .slice(0, 120);
      const clienteDni = String(body.clienteDni || "").replace(/\D/g, "").slice(0, 20);

      if (!clienteId && !clienteDni && !(origen === "kiosco_windows" && db.permitirModoKioscoSinLogin)) {
        return NextResponse.json(
          { ok: false, message: "Iniciá sesión para participar y guardar tus códigos de premio." },
          { status: 401 }
        );
      }

      const today = todayArgentinaIso();
      const cliKey = clienteId ? `id:${clienteId}` : clienteDni ? `dni:${clienteDni}` : "";
      const dailyKey = cliKey ? `${today}|${cliKey}` : "";
      const usedToday = dailyKey ? Number(db.jugadasDiarias[dailyKey] || 0) : 0;

      // In kiosk mode without specific customer or when maxJugadasPorDia === 0, allow continuous play
      if (
        db.maxJugadasPorDia > 0 &&
        dailyKey &&
        origen !== "kiosco_windows" &&
        usedToday >= db.maxJugadasPorDia
      ) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            jugadasUsadasHoy: usedToday,
            jugadasRestantesHoy: 0,
            message: `Ya utilizaste ${db.maxJugadasPorDia === 1 ? "tu jugada" : `tus ${db.maxJugadasPorDia} jugadas`} de hoy. ¡Volvé mañana!`,
          },
          { status: 429 }
        );
      }

      // Increment participant counter
      activeGame.totalParticipantes = cleanInt(activeGame.totalParticipantes, 0) + 1;
      const turn = activeGame.totalParticipantes;
      if (dailyKey && origen !== "kiosco_windows") {
        db.jugadasDiarias[dailyKey] = usedToday + 1;
      }

      // Evaluate deterministic frequency prizes:
      // Every prize with activo=true, tipo != siga_participando, cadaCuantos > 0, and remaining quota
      const winningCandidates = activeGame.premios.filter(
        (p) =>
          p.activo &&
          p.tipo !== "siga_participando" &&
          p.cadaCuantos > 0 &&
          (p.cantidadMaxima === 0 || p.otorgados < p.cantidadMaxima) &&
          turn % p.cadaCuantos === 0
      );

      // Prioritize rarest prize (highest cadaCuantos), tie-break by lowest otorgados
      winningCandidates.sort((a, b) =>
        b.cadaCuantos !== a.cadaCuantos
          ? b.cadaCuantos - a.cadaCuantos
          : a.otorgados - b.otorgados
      );

      const winner = winningCandidates[0] || null;
      const publicPool = activeGame.premios
        .filter((p) => p.activo)
        .map(buildPublicPremioView);

      let codigoRecord: PremioEmitidoRecord | null = null;
      let reels: ReturnType<typeof buildPublicPremioView>[] = [];

      if (winner) {
        winner.otorgados = cleanInt(winner.otorgados, 0) + 1;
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
        }
        reels = pickNonWinningReels(publicPool);
      }

      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "juegos_sorteos_db", db);

      const newUsed = dailyKey && origen !== "kiosco_windows" ? usedToday + 1 : usedToday;
      const remaining =
        db.maxJugadasPorDia === 0 || origen === "kiosco_windows"
          ? 999
          : Math.max(0, db.maxJugadasPorDia - newUsed);

      return NextResponse.json({
        ok: true,
        won: Boolean(winner),
        turno: turn,
        reels,
        premioGanado: winner ? buildPublicPremioView(winner) : null,
        codigoRecord,
        jugadasUsadasHoy: newUsed,
        jugadasRestantesHoy: remaining,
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
      if (rec.estado !== "PENDIENTE") {
        return NextResponse.json(
          { ok: false, message: `El código ${code} no está pendiente (${rec.estado}).` },
          { status: 409 }
        );
      }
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
      db.activo = body.activo !== false;
      db.juegoVigente = jv;
      db.maxJugadasPorDia = cleanInt(body.maxJugadasPorDia ?? db.maxJugadasPorDia, 0, 999);
      db.validezDiasCodigo = cleanInt(body.validezDiasCodigo ?? db.validezDiasCodigo, 1, 365);
      db.permitirModoKioscoSinLogin = body.permitirModoKioscoSinLogin !== false;
      if (body.tituloPublico) {
        db.tituloPublico = String(body.tituloPublico).trim().slice(0, 80) || "Juegos y Sorteos";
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
      const existingIdx = incoming.id
        ? game.premios.findIndex((p) => p.id === String(incoming.id))
        : -1;
      const prevOtorgados = existingIdx >= 0 ? game.premios[existingIdx].otorgados : 0;
      const normalized = normalizePremio(
        {
          ...incoming,
          id: existingIdx >= 0 ? game.premios[existingIdx].id : `pr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          otorgados:
            incoming.resetOtorgados === true
              ? 0
              : incoming.otorgados !== undefined
                ? cleanInt(incoming.otorgados, 0, 9999999)
                : prevOtorgados,
        },
        game.premios.length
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
          { ok: false, message: "Seleccioná un artículo del Catálogo de Premios." },
          { status: 400 }
        );
      }
      if (normalized.tipo !== "siga_participando" && normalized.cadaCuantos <= 0) {
        return NextResponse.json(
          { ok: false, message: "Indicá cada cuántos participantes sale este premio (ej. 5, 10, 20)." },
          { status: 400 }
        );
      }

      if (existingIdx >= 0) {
        game.premios[existingIdx] = normalized;
      } else {
        game.premios.push(normalized);
      }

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
      game.premios = game.premios.filter((p) => p.id !== premioId);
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
      game.totalParticipantes = 0;
      game.premios.forEach((p) => {
        p.otorgados = 0;
      });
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
