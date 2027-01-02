import { ensureBaseMiniSistemaTenant } from "@/lib/erp/tenant-service";
import { getTenantDoc, putTenantDoc } from "@/lib/erp/supabase-server";
import {
  DEFAULT_PLAN_SETTINGS,
  PLAN_LAUNCH_DATE_ISO,
  diffDaysIso,
  formatIsoDate,
  getCompletedIsoDates,
  getCurrentCycleNumber,
  getCycleDateRange,
  getDateForCycleDay,
  getPersonalPlanDayInfo,
  getReadingIndexForIsoDate,
  getTodayIsoArgentina,
  isValidIsoDate,
  normalizeWhatsappDigits,
  shiftIsoDate,
  type DevocionalUserRecord,
  type PlanDevocionalDb,
  type PlanDevocionalSettings,
} from "./readings";

export const PLAN_DEVOCIONAL_DOC_KEY = "plan_devocional_db";

export function normalizeDni(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\D/g, "")
    .slice(0, 10);
}

export function cleanPersonPart(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleUpperCase("es-AR")
    .slice(0, 80);
}

/**
 * Sanitiza el mapa perpetuo de capítulos leídos ("YYYY-MM-DD_<cIdx>" -> true).
 * Migra automáticamente claves heredadas ("<dayIdx>_<cIdx>") si existieran.
 */
export function sanitizeChaptersDone(
  raw: unknown,
  legacyStartDateIso?: string
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== true) continue;
    const isoMatch = /^(\d{4}-\d{2}-\d{2})_(\d{1,2})$/.exec(k);
    if (isoMatch) {
      const dateIso = isoMatch[1];
      if (getReadingIndexForIsoDate(dateIso) !== null) {
        out[k] = true;
      }
      continue;
    }
    if (legacyStartDateIso) {
      const legacyMatch = /^(\d{1,3})_(\d{1,2})$/.exec(k);
      if (legacyMatch) {
        const dNum = Number(legacyMatch[1]);
        const cNum = legacyMatch[2];
        if (Number.isInteger(dNum) && dNum >= 0 && dNum < 365) {
          const dateIso = formatIsoDate(
            getDateForCycleDay(legacyStartDateIso, dNum)
          );
          if (getReadingIndexForIsoDate(dateIso) !== null) {
            out[`${dateIso}_${cNum}`] = true;
          }
        }
      }
    }
  }
  return out;
}

/**
 * Sanitiza el mapa perpetuo de reflexiones ("YYYY-MM-DD" -> string[]).
 * Migra automáticamente claves heredadas ("<dayIdx>") si existieran.
 */
export function sanitizeNotesList(
  raw: unknown,
  legacyStartDateIso?: string
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    const cleaned = v
      .map((item) => String(item ?? "").trim().slice(0, 1200))
      .filter(Boolean)
      .slice(0, 30);
    if (cleaned.length === 0) continue;

    if (/^\d{4}-\d{2}-\d{2}$/.test(k)) {
      out[k] = cleaned;
      continue;
    }
    if (legacyStartDateIso && /^\d{1,3}$/.test(k)) {
      const dNum = Number(k);
      if (Number.isInteger(dNum) && dNum >= 0 && dNum < 365) {
        const dateIso = formatIsoDate(
          getDateForCycleDay(legacyStartDateIso, dNum)
        );
        out[dateIso] = [...(out[dateIso] || []), ...cleaned].slice(0, 30);
      }
    }
  }
  return out;
}

/**
 * Impide marcar capítulos en días futuros (> hoy) o el 29 de febrero (sin lectura asignada).
 */
export function stripFutureChapters(
  chaptersDone: Record<string, boolean>,
  todayIso = getTodayIsoArgentina()
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(chaptersDone)) {
    if (v !== true) continue;
    const match = /^(\d{4}-\d{2}-\d{2})_\d{1,2}$/.exec(k);
    if (!match) continue;
    const dateIso = match[1];
    if (
      dateIso >= PLAN_LAUNCH_DATE_ISO &&
      dateIso <= todayIso &&
      getReadingIndexForIsoDate(dateIso) !== null
    ) {
      out[k] = true;
    }
  }
  return out;
}

export function stripFutureNotes(
  notesList: Record<string, string[]>,
  todayIso = getTodayIsoArgentina()
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [dateIso, arr] of Object.entries(notesList)) {
    if (
      dateIso >= PLAN_LAUNCH_DATE_ISO &&
      dateIso <= todayIso &&
      Array.isArray(arr) &&
      arr.length > 0
    ) {
      out[dateIso] = arr;
    }
  }
  return out;
}

export function sanitizeSettings(raw: unknown): PlanDevocionalSettings {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawDays = Number(obj.alertDaysThreshold);
  const alertDaysThreshold = Number.isFinite(rawDays)
    ? Math.max(1, Math.min(60, Math.round(rawDays)))
    : DEFAULT_PLAN_SETTINGS.alertDaysThreshold;
  const tpl = String(obj.whatsappTemplate || "").trim().slice(0, 600);
  return {
    alertDaysThreshold,
    whatsappTemplate: tpl || DEFAULT_PLAN_SETTINGS.whatsappTemplate,
  };
}

export function normalizeUserRecord(raw: unknown): DevocionalUserRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const dni = normalizeDni(u.dni);
  if (dni.length < 6) return null;

  const todayIso = getTodayIsoArgentina();
  const createdAt =
    typeof u.createdAt === "string" && u.createdAt.trim()
      ? u.createdAt.trim()
      : new Date().toISOString();
  const updatedAt =
    typeof u.updatedAt === "string" && u.updatedAt.trim()
      ? u.updatedAt.trim()
      : createdAt;

  // Base startDate del lector (primer ciclo, piso oficial 01/01/2027)
  let baseStartDate = isValidIsoDate(u.startDate)
    ? u.startDate.trim()
    : todayIso < PLAN_LAUNCH_DATE_ISO
      ? PLAN_LAUNCH_DATE_ISO
      : todayIso;
  if (baseStartDate < PLAN_LAUNCH_DATE_ISO) {
    baseStartDate = PLAN_LAUNCH_DATE_ISO;
  }

  // Combinar capítulos y notas del nivel raíz + ciclos heredados
  const mergedChapters: Record<string, boolean> = {};
  const mergedNotes: Record<string, string[]> = {};

  if (Array.isArray(u.cycles) && u.cycles.length > 0) {
    const sortedCycles = [...u.cycles]
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
      .sort((a, b) => (Number(a.cycle) || 1) - (Number(b.cycle) || 1));
    const firstStart = sortedCycles[0]?.startDate;
    if (isValidIsoDate(firstStart)) {
      baseStartDate = firstStart.trim();
    }
    for (const c of sortedCycles) {
      const cStart = isValidIsoDate(c.startDate) ? c.startDate.trim() : baseStartDate;
      Object.assign(mergedChapters, sanitizeChaptersDone(c.chaptersDone, cStart));
      const cNotes = sanitizeNotesList(c.notesList, cStart);
      for (const [dIso, arr] of Object.entries(cNotes)) {
        mergedNotes[dIso] = arr;
      }
    }
  }

  Object.assign(mergedChapters, sanitizeChaptersDone(u.chaptersDone, baseStartDate));
  const rootNotes = sanitizeNotesList(u.notesList, baseStartDate);
  for (const [dIso, arr] of Object.entries(rootNotes)) {
    mergedNotes[dIso] = arr;
  }

  const currentCycle = getCurrentCycleNumber(PLAN_LAUNCH_DATE_ISO, todayIso);

  const lastReadingAt =
    typeof u.lastReadingAt === "string" && u.lastReadingAt.trim()
      ? u.lastReadingAt.trim()
      : Object.keys(mergedChapters).length > 0
        ? updatedAt
        : null;

  const lastReadingDate = isValidIsoDate(u.lastReadingDate)
    ? u.lastReadingDate.trim()
    : lastReadingAt && isValidIsoDate(lastReadingAt.slice(0, 10))
      ? lastReadingAt.slice(0, 10)
      : null;

  return {
    dni,
    nombre: cleanPersonPart(u.nombre),
    apellido: cleanPersonPart(u.apellido),
    whatsapp: normalizeWhatsappDigits(u.whatsapp),
    startDate: baseStartDate,
    currentCycle,
    cycles: [],
    chaptersDone: mergedChapters,
    notesList: mergedNotes,
    lastReadingAt,
    lastReadingDate,
    createdAt,
    updatedAt,
  };
}

export async function loadPlanDevocionalDb(): Promise<{
  tenant: Awaited<ReturnType<typeof ensureBaseMiniSistemaTenant>>;
  db: PlanDevocionalDb;
}> {
  const tenant = await ensureBaseMiniSistemaTenant();
  const fallback: PlanDevocionalDb = {
    updatedAt: new Date().toISOString(),
    settings: { ...DEFAULT_PLAN_SETTINGS },
    users: {},
  };
  const { payload } = await getTenantDoc<PlanDevocionalDb>(
    tenant,
    PLAN_DEVOCIONAL_DOC_KEY,
    fallback
  );
  const rawUsers =
    payload?.users && typeof payload.users === "object" ? payload.users : {};
  const users: Record<string, DevocionalUserRecord> = {};
  for (const [k, v] of Object.entries(rawUsers)) {
    const norm = normalizeUserRecord({
      ...(v as object),
      dni: (v as DevocionalUserRecord)?.dni || k,
    });
    if (norm) users[norm.dni] = norm;
  }

  const db: PlanDevocionalDb = {
    updatedAt: String(payload?.updatedAt || fallback.updatedAt),
    settings: sanitizeSettings(payload?.settings),
    users,
  };
  return { tenant, db };
}

export async function savePlanDevocionalDb(
  tenant: Awaited<ReturnType<typeof ensureBaseMiniSistemaTenant>>,
  db: PlanDevocionalDb,
  actor: string,
  action: string
): Promise<void> {
  db.updatedAt = new Date().toISOString();
  await putTenantDoc(tenant, PLAN_DEVOCIONAL_DOC_KEY, db, actor, action);
}

export interface AdminReaderMetrics {
  dni: string;
  nombre: string;
  apellido: string;
  whatsapp: string;
  joinedDate: string;
  startDate: string;
  endDate: string;
  currentCycle: number;
  cyclesCount: number;
  completedCyclesCount: number;
  completedDaysCount: number;
  totalCompletedDaysAllTime: number;
  progressPct: number;
  currentPlanDay: number;
  totalReflections: number;
  lastReadingAt: string | null;
  lastReadingDate: string | null;
  daysInactive: number;
  isAlert: boolean;
  createdAt: string;
  updatedAt: string;
  cycles: Array<{
    cycle: number;
    startDate: string;
    endDate: string;
    completedDaysCount: number;
    progressPct: number;
    completedAt: string | null;
  }>;
}

export function computeAdminReaderMetrics(
  user: DevocionalUserRecord,
  alertDaysThreshold: number,
  todayIso = getTodayIsoArgentina()
): AdminReaderMetrics {
  const joinedDate =
    isValidIsoDate(user.startDate) && user.startDate >= PLAN_LAUNCH_DATE_ISO
      ? user.startDate
      : PLAN_LAUNCH_DATE_ISO;
  const currentCycle = getCurrentCycleNumber(PLAN_LAUNCH_DATE_ISO, todayIso);
  const { startIso: activeStart, endIso: activeEnd } = getCycleDateRange(
    PLAN_LAUNCH_DATE_ISO,
    currentCycle
  );

  const activeDoneDates = getCompletedIsoDates(
    user.chaptersDone,
    activeStart,
    activeEnd
  );
  const allDoneDates = getCompletedIsoDates(user.chaptersDone);

  const completedDaysCount = activeDoneDates.length;
  const progressPct = Math.round((completedDaysCount / 365) * 100);
  const scheduleToday =
    getPersonalPlanDayInfo(PLAN_LAUNCH_DATE_ISO, todayIso) ||
    (todayIso >= PLAN_LAUNCH_DATE_ISO
      ? getPersonalPlanDayInfo(PLAN_LAUNCH_DATE_ISO, shiftIsoDate(todayIso, -1))
      : null);
  const currentPlanDay = scheduleToday ? scheduleToday.dayInCycle : 1;

  let totalReflections = 0;
  for (const arr of Object.values(user.notesList)) {
    totalReflections += Array.isArray(arr) ? arr.length : 0;
  }

  const inactivityAnchor = user.lastReadingDate || joinedDate;
  const daysInactive =
    todayIso < inactivityAnchor
      ? 0
      : Math.max(0, diffDaysIso(inactivityAnchor, todayIso));
  const isAlert = daysInactive >= alertDaysThreshold;

  const cyclesSummary: AdminReaderMetrics["cycles"] = [];
  for (let c = 1; c <= currentCycle; c++) {
    const range = getCycleDateRange(PLAN_LAUNCH_DATE_ISO, c);
    const doneInCycle = getCompletedIsoDates(
      user.chaptersDone,
      range.startIso,
      range.endIso
    );
    cyclesSummary.push({
      cycle: c,
      startDate: range.startIso,
      endDate: range.endIso,
      completedDaysCount: doneInCycle.length,
      progressPct: Math.round((doneInCycle.length / 365) * 100),
      completedAt:
        doneInCycle.length >= 365 ? doneInCycle[doneInCycle.length - 1] : null,
    });
  }

  const completedCyclesCount = cyclesSummary.filter(
    (c) => c.completedDaysCount >= 365
  ).length;

  return {
    dni: user.dni,
    nombre: user.nombre,
    apellido: user.apellido,
    whatsapp: user.whatsapp,
    joinedDate,
    startDate: activeStart,
    endDate: activeEnd,
    currentCycle,
    cyclesCount: cyclesSummary.length,
    completedCyclesCount,
    completedDaysCount,
    totalCompletedDaysAllTime: allDoneDates.length,
    progressPct,
    currentPlanDay,
    totalReflections,
    lastReadingAt: user.lastReadingAt,
    lastReadingDate: user.lastReadingDate,
    daysInactive,
    isAlert,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    cycles: cyclesSummary,
  };
}
