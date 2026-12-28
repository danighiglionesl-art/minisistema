import { NextRequest, NextResponse } from "next/server";
import {
  PLAN_LAUNCH_DATE_ISO,
  getCurrentCycleNumber,
  getEffectiveStartDateIso,
  getTodayIsoArgentina,
  isValidIsoDate,
  normalizeWhatsappDigits,
  type DevocionalUserRecord,
} from "@/lib/plandevocional/readings";
import {
  cleanPersonPart,
  loadPlanDevocionalDb,
  normalizeDni,
  sanitizeChaptersDone,
  sanitizeNotesList,
  savePlanDevocionalDb,
  stripFutureChapters,
  stripFutureNotes,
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

      const defaultStart =
        todayArIso < PLAN_LAUNCH_DATE_ISO ? PLAN_LAUNCH_DATE_ISO : todayArIso;
      const requestedStart = isValidIsoDate(body.startDate)
        ? body.startDate.trim()
        : defaultStart;
      const startDate =
        requestedStart < PLAN_LAUNCH_DATE_ISO ? PLAN_LAUNCH_DATE_ISO : requestedStart;
      const chaptersDone = stripFutureChapters(
        sanitizeChaptersDone(body.chaptersDone, startDate),
        todayArIso
      );
      const notesList = stripFutureNotes(
        sanitizeNotesList(body.notesList, startDate),
        todayArIso
      );

      const newUser: DevocionalUserRecord = {
        dni,
        nombre,
        apellido,
        whatsapp,
        startDate,
        currentCycle: getCurrentCycleNumber(startDate, todayArIso),
        cycles: [],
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
      await savePlanDevocionalDb(
        tenant,
        db,
        `dni:${dni}`,
        "update_whatsapp_devocional"
      );
      return NextResponse.json(
        { ok: true, user: updated },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === "sync_progress") {
      const existing = db.users[dni];
      if (!existing) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "DNI no registrado. Registrate primero para guardar tu avance.",
          },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const nextChapters = stripFutureChapters(
        sanitizeChaptersDone(body.chaptersDone, existing.startDate),
        todayArIso
      );
      const nextNotes = stripFutureNotes(
        sanitizeNotesList(body.notesList, existing.startDate),
        todayArIso
      );

      const prevDoneCount = Object.keys(existing.chaptersDone).length;
      const nextDoneCount = Object.keys(nextChapters).length;
      const prevNotesCount = Object.values(existing.notesList).reduce(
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

      const effectiveStartDate = getEffectiveStartDateIso(
        nextChapters,
        todayArIso,
        existing.startDate
      );

      const updated: DevocionalUserRecord = {
        ...existing,
        startDate: effectiveStartDate,
        currentCycle: getCurrentCycleNumber(effectiveStartDate, todayArIso),
        chaptersDone: nextChapters,
        notesList: nextNotes,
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
