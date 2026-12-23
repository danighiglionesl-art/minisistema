import {
  extractClientBirthDateRaw,
  parseBirthDateYmd,
  todayArgentinaIsoDate,
} from "./alcohol-age-guard";

type AnyObj = Record<string, any>;

export interface CumpleanosConfig {
  activo: boolean;
  descuentoPct: number;
  diasAnticipacion: number;
  excluirCigarrillos: boolean;
  mostrarFlyerFacturacion: boolean;
  mostrarFlyerApp: boolean;
  mostrarPopupUsuarios: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface CumpleanosUsoRecord {
  id: string;
  clientId: number;
  clientCodigo: string;
  clientNombre: string;
  clientDni: string;
  year: number;
  fechaIso: string;
  canal: "POS" | "WEB";
  comprobante: string;
  descuentoPct: number;
  descuentoImporte: number;
  totalCompra: number;
  usuario: string;
  redeemedAt: string;
}

export interface ClientCumpleanosEstado {
  activo: boolean;
  hasBirthdate: boolean;
  birthYmd: string;
  day: number | null;
  month: number | null;
  daysUntil: number | null;
  isBirthdayToday: boolean;
  inCountdown: boolean;
  year: number;
  alreadyUsedThisYear: boolean;
  usedRecord: CumpleanosUsoRecord | null;
  discountAvailable: boolean;
  descuentoPct: number;
  diasAnticipacion: number;
  excluirCigarrillos: boolean;
  mostrarFlyerApp: boolean;
  mostrarFlyerFacturacion: boolean;
  firstName: string;
  headline: string;
  subline: string;
}

export const DEFAULT_CUMPLEANOS_CONFIG: CumpleanosConfig = {
  activo: true,
  descuentoPct: 20,
  diasAnticipacion: 7,
  excluirCigarrillos: true,
  mostrarFlyerFacturacion: true,
  mostrarFlyerApp: true,
  mostrarPopupUsuarios: true,
};

export function normalizeCumpleanosConfig(raw: AnyObj | null | undefined): CumpleanosConfig {
  const src = raw && typeof raw === "object" ? raw : {};
  const pct = Number(src.descuentoPct);
  const dias = Number(src.diasAnticipacion);
  return {
    activo: src.activo === undefined ? true : Boolean(src.activo),
    descuentoPct: Number.isFinite(pct) && pct >= 1 && pct <= 100 ? Math.round(pct * 100) / 100 : 20,
    diasAnticipacion: Number.isFinite(dias) && dias >= 0 && dias <= 30 ? Math.round(dias) : 7,
    excluirCigarrillos: src.excluirCigarrillos === undefined ? true : Boolean(src.excluirCigarrillos),
    mostrarFlyerFacturacion:
      src.mostrarFlyerFacturacion === undefined ? true : Boolean(src.mostrarFlyerFacturacion),
    mostrarFlyerApp: src.mostrarFlyerApp === undefined ? true : Boolean(src.mostrarFlyerApp),
    mostrarPopupUsuarios:
      src.mostrarPopupUsuarios === undefined ? true : Boolean(src.mostrarPopupUsuarios),
    ...(src.updatedAt ? { updatedAt: String(src.updatedAt) } : {}),
    ...(src.updatedBy ? { updatedBy: String(src.updatedBy) } : {}),
  };
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function computeDaysUntilBirthdayArgentina(
  rawBirthDate: unknown,
  todayIso?: string
): { daysUntil: number; day: number; month: number; year: number } | null {
  const bd = parseBirthDateYmd(rawBirthDate);
  if (!bd) return null;
  const iso = todayIso || todayArgentinaIsoDate();
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [ty, tm, td] = parts;

  const todayUtc = Date.UTC(ty, tm - 1, td);
  const targetDayThisYear = bd.m === 2 && bd.d === 29 && !isLeapYear(ty) ? 28 : bd.d;
  let nextUtc = Date.UTC(ty, bd.m - 1, targetDayThisYear);
  if (nextUtc < todayUtc) {
    const ny = ty + 1;
    const targetDayNextYear = bd.m === 2 && bd.d === 29 && !isLeapYear(ny) ? 28 : bd.d;
    nextUtc = Date.UTC(ny, bd.m - 1, targetDayNextYear);
  }
  const daysUntil = Math.round((nextUtc - todayUtc) / 86400000);
  return { daysUntil, day: bd.d, month: bd.m, year: ty };
}

export function extractClientFirstNameForFlyer(cli: AnyObj | null | undefined): string {
  if (!cli || typeof cli !== "object") return "Cliente";
  const nombrePila = String(cli.nombrePila || "").trim();
  if (nombrePila) {
    const first = nombrePila.split(/\s+/)[0] || nombrePila;
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  }
  const full = String(cli.nombre || cli.razonSocial || "").trim();
  if (!full) return "Cliente";
  let candidate = full;
  if (full.includes(",")) {
    const parts = full.split(",");
    candidate = String(parts[1] || parts[0] || "").trim();
  }
  const first = candidate.split(/\s+/)[0] || candidate;
  if (!first) return "Cliente";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

export function findCumpleanosUsoForYear(
  usos: CumpleanosUsoRecord[] | unknown,
  clientId: number,
  clientDni: string,
  year: number
): CumpleanosUsoRecord | null {
  if (!Array.isArray(usos)) return null;
  const normDni = String(clientDni || "").replace(/\D+/g, "");
  for (const u of usos) {
    if (!u || typeof u !== "object") continue;
    if (Number(u.year) !== Number(year)) continue;
    if (clientId > 0 && Number(u.clientId) === Number(clientId)) {
      return u as CumpleanosUsoRecord;
    }
    const uDni = String(u.clientDni || "").replace(/\D+/g, "");
    if (normDni && uDni && uDni === normDni) {
      return u as CumpleanosUsoRecord;
    }
  }
  return null;
}

export function buildClientCumpleanosEstado(params: {
  client: AnyObj | null | undefined;
  config?: AnyObj | null;
  usos?: CumpleanosUsoRecord[] | unknown;
  todayIso?: string;
}): ClientCumpleanosEstado {
  const cfg = normalizeCumpleanosConfig(params.config);
  const todayIso = params.todayIso || todayArgentinaIsoDate();
  const todayYear = Number(todayIso.slice(0, 4)) || new Date().getFullYear();
  const cli = params.client || null;
  const firstName = extractClientFirstNameForFlyer(cli);
  const rawBirth = extractClientBirthDateRaw(cli);
  const calc = computeDaysUntilBirthdayArgentina(rawBirth, todayIso);

  if (!cli || !calc) {
    return {
      activo: cfg.activo,
      hasBirthdate: false,
      birthYmd: "",
      day: null,
      month: null,
      daysUntil: null,
      isBirthdayToday: false,
      inCountdown: false,
      year: todayYear,
      alreadyUsedThisYear: false,
      usedRecord: null,
      discountAvailable: false,
      descuentoPct: cfg.descuentoPct,
      diasAnticipacion: cfg.diasAnticipacion,
      excluirCigarrillos: cfg.excluirCigarrillos,
      mostrarFlyerApp: cfg.mostrarFlyerApp,
      mostrarFlyerFacturacion: cfg.mostrarFlyerFacturacion,
      firstName,
      headline: "",
      subline: "",
    };
  }

  const isBirthdayToday = calc.daysUntil === 0;
  const inCountdown = calc.daysUntil >= 1 && calc.daysUntil <= cfg.diasAnticipacion;
  const usedRecord = findCumpleanosUsoForYear(
    params.usos,
    Number(cli.id || 0),
    String(cli.nroDoc || ""),
    calc.year
  );
  const alreadyUsedThisYear = Boolean(usedRecord);
  const discountAvailable = cfg.activo && isBirthdayToday && !alreadyUsedThisYear;

  let headline = "";
  let subline = "";
  if (isBirthdayToday) {
    headline = `¡Feliz Cumple ${firstName}!`;
    subline = `En las compras para tu celebración gozás del ${cfg.descuentoPct}% de descuento`;
  } else if (inCountdown) {
    headline =
      calc.daysUntil === 1
        ? "Falta 1 día para tu cumple, se vienen sorpresas"
        : `Faltan ${calc.daysUntil} días para tu cumple, se vienen sorpresas`;
    subline = `¡Hola ${firstName}!`;
  }

  return {
    activo: cfg.activo,
    hasBirthdate: true,
    birthYmd: rawBirth,
    day: calc.day,
    month: calc.month,
    daysUntil: calc.daysUntil,
    isBirthdayToday,
    inCountdown,
    year: calc.year,
    alreadyUsedThisYear,
    usedRecord,
    discountAvailable,
    descuentoPct: cfg.descuentoPct,
    diasAnticipacion: cfg.diasAnticipacion,
    excluirCigarrillos: cfg.excluirCigarrillos,
    mostrarFlyerApp: cfg.mostrarFlyerApp,
    mostrarFlyerFacturacion: cfg.mostrarFlyerFacturacion,
    firstName,
    headline,
    subline,
  };
}

const CIGARRILLOS_RE = /CIGARRILL|TABACO|TABACALERA|\bCIGARROS?\b/;

export function isCigarrillosArticleBackend(
  art: AnyObj | null | undefined,
  rubrosById?: Map<number, string> | null,
  fallbackName?: unknown
): boolean {
  const norm = (v: unknown) =>
    String(v || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .trim();

  if (art && typeof art === "object") {
    const rId = Number(art.r || art.rubroId || 0);
    if (rId > 0 && rubrosById && rubrosById.has(rId)) {
      const rName = norm(rubrosById.get(rId));
      if (CIGARRILLOS_RE.test(rName)) return true;
    }
    const directRubro = norm(art.rubroNombre || art.rubro || "");
    if (directRubro && CIGARRILLOS_RE.test(directRubro)) return true;
    const artName = norm(art.n || art.nombre || "");
    if (artName && /CIGARRILL|\bTABACOS?\b/.test(artName)) return true;
  }
  const fb = norm(fallbackName);
  if (fb && /CIGARRILL|\bTABACOS?\b/.test(fb)) return true;
  return false;
}
