import { ensureBaseMiniSistemaTenant } from "@/lib/erp/tenant-service";
import { getTenantDoc, putTenantDoc } from "@/lib/erp/supabase-server";
import {
  DEFAULT_PLAN_SETTINGS,
  diffDaysIso,
  formatIsoDate,
  getDateForCycleDay,
  getTodayDayIndexForCycle,
  getTodayIsoArgentina,
  isCycleDayFuture,
  isDayCompleted,
  isValidIsoDate,
  normalizeWhatsappDigits,
  type DevocionalCycleRecord,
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
    .slice(0, 80);
}

export function sanitizeChaptersDone(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === true && /^\d{1,3}_\d{1,2}$/.test(k)) {
      const [dStr] = k.split("_");
      const dNum = Number(dStr);
      if (Number.isInteger(dNum) && dNum >= 0 && dNum < 365) {
        out[k] = true;
      }
    }
  }
  return out;
}

export function sanitizeNotesList(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,3}$/.test(k) || !Array.isArray(v)) continue;
    const dNum = Number(k);
    if (!Number.isInteger(dNum) || dNum < 0 || dNum >= 365) continue;
    const cleaned = v
      .map((item) => String(item ?? "").trim().slice(0, 1200))
      .filter(Boolean)
      .slice(0, 30);
    if (cleaned.length > 0) {
      out[k] = cleaned;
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

  const fallbackStartDate = isValidIsoDate(u.startDate)
    ? u.startDate.trim()
    : isValidIsoDate(createdAt.slice(0, 10))
      ? createdAt.slice(0, 10)
      : todayIso;

  const legacyChapters = sanitizeChaptersDone(u.chaptersDone);
  const legacyNotes = sanitizeNotesList(u.notesList);

  let cycles: DevocionalCycleRecord[] = [];
  if (Array.isArray(u.cycles) && u.cycles.length > 0) {
    cycles = u.cycles
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
      .map((c, idx) => {
        const cNum = Number(c.cycle);
        const startDate = isValidIsoDate(c.startDate)
          ? c.startDate.trim()
          : fallbackStartDate;
        return {
          cycle: Number.isInteger(cNum) && cNum > 0 ? cNum : idx + 1,
          startDate,
          chaptersDone: sanitizeChaptersDone(c.chaptersDone),
          notesList: sanitizeNotesList(c.notesList),
          completedAt:
            typeof c.completedAt === "string" && c.completedAt.trim()
              ? c.completedAt.trim()
              : null,
          createdAt:
            typeof c.createdAt === "string" && c.createdAt.trim()
              ? c.createdAt.trim()
              : createdAt,
        };
      })
      .sort((a, b) => a.cycle - b.cycle);
  }

  if (cycles.length === 0) {
    cycles = [
      {
        cycle: 1,
        startDate: fallbackStartDate,
        chaptersDone: legacyChapters,
        notesList: legacyNotes,
        completedAt: null,
        createdAt,
      },
    ];
  }

  const rawCur = Number(u.currentCycle);
  const activeCycle =
    cycles.find((c) => c.cycle === rawCur) || cycles[cycles.length - 1];

  const lastReadingAt =
    typeof u.lastReadingAt === "string" && u.lastReadingAt.trim()
      ? u.lastReadingAt.trim()
      : Object.keys(activeCycle.chaptersDone).length > 0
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
    startDate: activeCycle.startDate,
    currentCycle: activeCycle.cycle,
    cycles,
    chaptersDone: activeCycle.chaptersDone,
    notesList: activeCycle.notesList,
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
    const norm = normalizeUserRecord({ ...(v as object), dni: (v as DevocionalUserRecord)?.dni || k });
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

export function stripFutureChapters(
  chaptersDone: Record<string, boolean>,
  startDateIso: string,
  todayIso = getTodayIsoArgentina()
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(chaptersDone)) {
    if (v !== true) continue;
    const [dStr] = k.split("_");
    const dNum = Number(dStr);
    if (!Number.isInteger(dNum) || dNum < 0 || dNum >= 365) continue;
    if (!isCycleDayFuture(startDateIso, dNum, todayIso)) {
      out[k] = true;
    }
  }
  return out;
}

export function countCompletedDays(
  chaptersDone: Record<string, boolean>,
  startDateIso?: string
): number[] {
  const list: number[] = [];
  for (let i = 0; i < 365; i++) {
    if (isDayCompleted(i, chaptersDone, startDateIso)) list.push(i);
  }
  return list;
}

export interface AdminReaderMetrics {
  dni: string;
  nombre: string;
  apellido: string;
  whatsapp: string;
  startDate: string;
  endDate: string;
  currentCycle: number;
  cyclesCount: number;
  completedCyclesCount: number;
  completedDaysCount: number;
  completedDayIndices: number[];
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
  const activeCycle =
    user.cycles.find((c) => c.cycle === user.currentCycle) ||
    user.cycles[user.cycles.length - 1];
  const completedDayIndices = countCompletedDays(
    activeCycle.chaptersDone,
    activeCycle.startDate
  );
  const completedDaysCount = completedDayIndices.length;
  const progressPct = Math.round((completedDaysCount / 365) * 100);
  const currentPlanDay = getTodayDayIndexForCycle(activeCycle.startDate, todayIso) + 1;

  let totalReflections = 0;
  for (const arr of Object.values(activeCycle.notesList)) {
    totalReflections += Array.isArray(arr) ? arr.length : 0;
  }

  const refDate =
    user.lastReadingDate ||
    (user.createdAt && isValidIsoDate(user.createdAt.slice(0, 10))
      ? user.createdAt.slice(0, 10)
      : activeCycle.startDate);

  const daysInactive = Math.max(0, diffDaysIso(refDate, todayIso));
  const isCompletedAll = completedDaysCount >= 365;
  const isAlert = !isCompletedAll && daysInactive >= alertDaysThreshold;

  const endDate = formatIsoDate(getDateForCycleDay(activeCycle.startDate, 364));

  const cyclesSummary = user.cycles.map((c) => {
    const doneCount = countCompletedDays(c.chaptersDone, c.startDate).length;
    return {
      cycle: c.cycle,
      startDate: c.startDate,
      endDate: formatIsoDate(getDateForCycleDay(c.startDate, 364)),
      completedDaysCount: doneCount,
      progressPct: Math.round((doneCount / 365) * 100),
      completedAt: c.completedAt || (doneCount >= 365 ? user.updatedAt : null),
    };
  });

  const completedCyclesCount = cyclesSummary.filter(
    (c) => c.completedDaysCount >= 365
  ).length;

  return {
    dni: user.dni,
    nombre: user.nombre,
    apellido: user.apellido,
    whatsapp: user.whatsapp,
    startDate: activeCycle.startDate,
    endDate,
    currentCycle: activeCycle.cycle,
    cyclesCount: user.cycles.length,
    completedCyclesCount,
    completedDaysCount,
    completedDayIndices,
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
