import { NextRequest, NextResponse } from "next/server";
import {
  formatIsoDate,
  getDateForCycleDay,
  getTodayIsoArgentina,
  isValidIsoDate,
  normalizeWhatsappDigits,
  type DevocionalCycleRecord,
  type DevocionalUserRecord,
} from "@/lib/plandevocional/readings";
import {
  cleanPersonPart,
  countCompletedDays,
  loadPlanDevocionalDb,
  normalizeDni,
  sanitizeChaptersDone,
  sanitizeNotesList,
  savePlanDevocionalDb,
  stripFutureChapters,
} from "@/lib/plandevocional/store";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
};

export async function GET(req: NextRequest) {
  try {
    const dni = normalizeDni(req.nextUrl.searchParams.get("dni"));
    if (dni.length < 6 || dni.length > 10) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un número de DNI válido (6 a 10 dígitos)." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { db } = await loadPlanDevocionalDb();
    const existing = db.users[dni];
    if (!existing) {
      return NextResponse.json(
        { ok: true, found: false, dni },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: true, found: true, user: existing },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : "No se pudo consultar el Plan Devocional.",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { ok: false, message: "Solicitud inválida." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const action = String(body.action || "").trim();
    const dni = normalizeDni(body.dni);
    if (dni.length < 6 || dni.length > 10) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un número de DNI válido (6 a 10 dígitos)." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { tenant, db } = await loadPlanDevocionalDb();
    const nowIso = new Date().toISOString();
    const todayArIso = getTodayIsoArgentina();

    if (action === "register") {
      const existing = db.users[dni];
      if (existing) {
        return NextResponse.json(
          { ok: true, alreadyRegistered: true, user: existing },
          { headers: NO_STORE_HEADERS }
        );
      }

      const nombre = cleanPersonPart(body.nombre);
      const apellido = cleanPersonPart(body.apellido);
      const whatsapp = normalizeWhatsappDigits(body.whatsapp);
      if (!nombre || !apellido) {
        return NextResponse.json(
          { ok: false, message: "Ingresá tu Nombre y Apellido para registrarte." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (whatsapp.length < 8 || whatsapp.length > 15) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Ingresá un número de WhatsApp válido (con código de área, sin 0 ni 15).",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const startDate = isValidIsoDate(body.startDate)
        ? body.startDate.trim()
        : todayArIso;
      const chaptersDone = sanitizeChaptersDone(body.chaptersDone);
      const notesList = sanitizeNotesList(body.notesList);
      const firstCycle: DevocionalCycleRecord = {
        cycle: 1,
        startDate,
        chaptersDone,
        notesList,
        completedAt: null,
        createdAt: nowIso,
      };

      const newUser: DevocionalUserRecord = {
        dni,
        nombre,
        apellido,
        whatsapp,
        startDate,
        currentCycle: 1,
        cycles: [firstCycle],
        chaptersDone,
        notesList,
        lastReadingAt: null,
        lastReadingDate: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      db.users[dni] = newUser;

      await savePlanDevocionalDb(tenant, db, `dni:${dni}`, "register_devocional");
      return NextResponse.json(
        { ok: true, alreadyRegistered: false, user: newUser },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === "update_whatsapp") {
      const existing = db.users[dni];
      if (!existing) {
        return NextResponse.json(
          { ok: false, message: "DNI no registrado." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      const whatsapp = normalizeWhatsappDigits(body.whatsapp);
      if (whatsapp.length < 8 || whatsapp.length > 15) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Ingresá un número de WhatsApp válido (con código de área, sin 0 ni 15).",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const updated: DevocionalUserRecord = {
        ...existing,
        whatsapp,
        updatedAt: nowIso,
      };
      db.users[dni] = updated;
      await savePlanDevocionalDb(tenant, db, `dni:${dni}`, "update_whatsapp_devocional");
      return NextResponse.json(
        { ok: true, user: updated },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === "sync_progress") {
      const existing = db.users[dni];
      if (!existing) {
        return NextResponse.json(
          { ok: false, message: "DNI no registrado. Registrate primero para guardar tu avance." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const targetCycleNum = Number(body.cycle) || existing.currentCycle;
      const prevCycle =
        existing.cycles.find((c) => c.cycle === targetCycleNum) ||
        existing.cycles[existing.cycles.length - 1];
      const nextChapters = stripFutureChapters(
        sanitizeChaptersDone(body.chaptersDone),
        prevCycle.startDate,
        todayArIso
      );
      const nextNotes = sanitizeNotesList(body.notesList);

      const prevDoneCount = Object.keys(prevCycle.chaptersDone).length;
      const nextDoneCount = Object.keys(nextChapters).length;
      const prevNotesCount = Object.values(prevCycle.notesList).reduce(
        (acc, arr) => acc + arr.length,
        0
      );
      const nextNotesCount = Object.values(nextNotes).reduce(
        (acc, arr) => acc + arr.length,
        0
      );
      const hasNewActivity =
        Boolean(body.didReadNow) ||
        nextDoneCount > prevDoneCount ||
        nextNotesCount > prevNotesCount;

      const completedDaysCount = countCompletedDays(
        nextChapters,
        prevCycle.startDate
      ).length;
      const updatedCycles = existing.cycles.map((c) =>
        c.cycle === prevCycle.cycle
          ? {
              ...c,
              chaptersDone: nextChapters,
              notesList: nextNotes,
              completedAt:
                completedDaysCount >= 365
                  ? c.completedAt || nowIso
                  : null,
            }
          : c
      );

      const activeCycle =
        updatedCycles.find((c) => c.cycle === existing.currentCycle) ||
        updatedCycles[updatedCycles.length - 1];

      const updated: DevocionalUserRecord = {
        ...existing,
        cycles: updatedCycles,
        startDate: activeCycle.startDate,
        chaptersDone: activeCycle.chaptersDone,
        notesList: activeCycle.notesList,
        lastReadingAt: hasNewActivity ? nowIso : existing.lastReadingAt,
        lastReadingDate: hasNewActivity ? todayArIso : existing.lastReadingDate,
        updatedAt: nowIso,
      };
      db.users[dni] = updated;

      await savePlanDevocionalDb(tenant, db, `dni:${dni}`, "sync_devocional");
      return NextResponse.json(
        { ok: true, user: updated },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === "start_next_cycle") {
      const existing = db.users[dni];
      if (!existing) {
        return NextResponse.json(
          { ok: false, message: "DNI no registrado." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const maxCycle = existing.cycles.reduce(
        (max, c) => Math.max(max, c.cycle),
        existing.currentCycle
      );
      const nextCycleNum = maxCycle + 1;
      const lastCycle = existing.cycles[existing.cycles.length - 1];
      const dayAfterLast = formatIsoDate(getDateForCycleDay(lastCycle.startDate, 365));
      const requestedStart = isValidIsoDate(body.startDate)
        ? body.startDate.trim()
        : todayArIso > dayAfterLast
          ? todayArIso
          : dayAfterLast;

      const newCycle: DevocionalCycleRecord = {
        cycle: nextCycleNum,
        startDate: requestedStart,
        chaptersDone: {},
        notesList: {},
        completedAt: null,
        createdAt: nowIso,
      };

      const updated: DevocionalUserRecord = {
        ...existing,
        currentCycle: nextCycleNum,
        startDate: requestedStart,
        cycles: [...existing.cycles, newCycle],
        chaptersDone: {},
        notesList: {},
        updatedAt: nowIso,
      };
      db.users[dni] = updated;

      await savePlanDevocionalDb(tenant, db, `dni:${dni}`, "start_next_cycle_devocional");
      return NextResponse.json(
        { ok: true, user: updated },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: false, message: "Acción desconocida." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : "No se pudo guardar el progreso del Plan Devocional.",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
