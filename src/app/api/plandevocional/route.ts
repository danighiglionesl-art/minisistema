import { NextRequest, NextResponse } from "next/server";
import { ensureBaseMiniSistemaTenant } from "@/lib/erp/tenant-service";
import { getTenantDoc, putTenantDoc } from "@/lib/erp/supabase-server";
import type { DevocionalUserRecord } from "@/lib/plandevocional/readings";

export const dynamic = "force-dynamic";

const DOC_KEY = "plan_devocional_db";

interface PlanDevocionalDb {
  updatedAt: string;
  users: Record<string, DevocionalUserRecord>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
};

function normalizeDni(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\D/g, "")
    .slice(0, 10);
}

function cleanPersonPart(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 80);
}

function sanitizeChaptersDone(raw: unknown): Record<string, boolean> {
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

function sanitizeNotesList(raw: unknown): Record<string, string[]> {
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

async function loadPlanDb(): Promise<{
  tenant: Awaited<ReturnType<typeof ensureBaseMiniSistemaTenant>>;
  db: PlanDevocionalDb;
}> {
  const tenant = await ensureBaseMiniSistemaTenant();
  const fallback: PlanDevocionalDb = {
    updatedAt: new Date().toISOString(),
    users: {},
  };
  const { payload } = await getTenantDoc<PlanDevocionalDb>(tenant, DOC_KEY, fallback);
  const db: PlanDevocionalDb = {
    updatedAt: String(payload?.updatedAt || fallback.updatedAt),
    users:
      payload?.users && typeof payload.users === "object"
        ? payload.users
        : {},
  };
  return { tenant, db };
}

export async function GET(req: NextRequest) {
  try {
    const dni = normalizeDni(req.nextUrl.searchParams.get("dni"));
    if (dni.length < 6 || dni.length > 10) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un número de DNI válido (6 a 10 dígitos)." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { db } = await loadPlanDb();
    const existing = db.users[dni];
    if (!existing) {
      return NextResponse.json(
        { ok: true, found: false, dni },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        found: true,
        user: {
          dni: existing.dni,
          nombre: existing.nombre,
          apellido: existing.apellido,
          chaptersDone: sanitizeChaptersDone(existing.chaptersDone),
          notesList: sanitizeNotesList(existing.notesList),
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
        },
      },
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

    const { tenant, db } = await loadPlanDb();
    const nowIso = new Date().toISOString();

    if (action === "register") {
      const existing = db.users[dni];
      if (existing) {
        return NextResponse.json(
          {
            ok: true,
            alreadyRegistered: true,
            user: {
              dni: existing.dni,
              nombre: existing.nombre,
              apellido: existing.apellido,
              chaptersDone: sanitizeChaptersDone(existing.chaptersDone),
              notesList: sanitizeNotesList(existing.notesList),
              createdAt: existing.createdAt,
              updatedAt: existing.updatedAt,
            },
          },
          { headers: NO_STORE_HEADERS }
        );
      }

      const nombre = cleanPersonPart(body.nombre);
      const apellido = cleanPersonPart(body.apellido);
      if (!nombre || !apellido) {
        return NextResponse.json(
          { ok: false, message: "Ingresá tu Nombre y Apellido para registrarte." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const newUser: DevocionalUserRecord = {
        dni,
        nombre,
        apellido,
        chaptersDone: sanitizeChaptersDone(body.chaptersDone),
        notesList: sanitizeNotesList(body.notesList),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      db.users[dni] = newUser;
      db.updatedAt = nowIso;

      await putTenantDoc(tenant, DOC_KEY, db, `dni:${dni}`, "register_devocional");
      return NextResponse.json(
        { ok: true, alreadyRegistered: false, user: newUser },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === "sync_progress") {
      const existing = db.users[dni];
      if (!existing) {
        return NextResponse.json(
          { ok: false, message: "DNI no registrado. Registrate primero con tu Nombre y Apellido." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const updated: DevocionalUserRecord = {
        ...existing,
        chaptersDone: sanitizeChaptersDone(body.chaptersDone),
        notesList: sanitizeNotesList(body.notesList),
        updatedAt: nowIso,
      };
      db.users[dni] = updated;
      db.updatedAt = nowIso;

      await putTenantDoc(tenant, DOC_KEY, db, `dni:${dni}`, "sync_devocional");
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
