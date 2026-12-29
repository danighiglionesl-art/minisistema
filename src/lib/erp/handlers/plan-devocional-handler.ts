import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import { canSessionAccessTenantModuleAsync } from "../supabase-server";
import { type ErpTenantRecord } from "../types";
import {
  DAILY_VERSES,
  PARSED_DAYS_PLAN,
  PLAN_LAUNCH_DATE_ISO,
  READINGS_PLAN,
  getTodayIsoArgentina,
  isValidIsoDate,
  normalizeWhatsappDigits,
} from "@/lib/plandevocional/readings";
import {
  cleanPersonPart,
  computeAdminReaderMetrics,
  loadPlanDevocionalDb,
  normalizeDni,
  sanitizeSettings,
  savePlanDevocionalDb,
} from "@/lib/plandevocional/store";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
};

export async function handleErpPlanDevocional(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const session =
    extractErpSessionFromRequest(req, tenant.slug) ||
    extractErpSessionFromRequest(req, "minisistema");

  if (
    !(await canSessionAccessTenantModuleAsync(session, tenant, [
      "minisistema_medida:plan_devocional",
    ]))
  ) {
    return NextResponse.json(
      {
        ok: false,
        message:
          "Acceso no autorizado al módulo Plan Devocional. Habilitalo desde el Administrador General.",
      },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const { tenant: baseTenant, db } = await loadPlanDevocionalDb();
    const todayIso = getTodayIsoArgentina();

    if (req.method === "GET") {
      const readers = Object.values(db.users)
        .map((u) =>
          computeAdminReaderMetrics(u, db.settings.alertDaysThreshold, todayIso)
        )
        .sort((a, b) => {
          if (a.isAlert !== b.isAlert) return a.isAlert ? -1 : 1;
          if (a.daysInactive !== b.daysInactive) return b.daysInactive - a.daysInactive;
          return `${a.apellido} ${a.nombre}`.localeCompare(`${b.apellido} ${b.nombre}`);
        });

      const totalReaders = readers.length;
      const alertReaders = readers.filter((r) => r.isAlert).length;
      const activeReaders = totalReaders - alertReaders;
      const avgProgressPct =
        totalReaders > 0
          ? Math.round(
              readers.reduce((acc, r) => acc + r.progressPct, 0) / totalReaders
            )
          : 0;
      const totalCompletedDays = readers.reduce(
        (acc, r) => acc + r.completedDaysCount,
        0
      );
      const multiYearReaders = readers.filter((r) => r.currentCycle > 1).length;

      return NextResponse.json(
        {
          ok: true,
          todayIso,
          planLaunchDate: PLAN_LAUNCH_DATE_ISO,
          readingsPlan: READINGS_PLAN,
          parsedDaysPlan: PARSED_DAYS_PLAN,
          dailyVerses: DAILY_VERSES,
          settings: db.settings,
          summary: {
            totalReaders,
            activeReaders,
            alertReaders,
            avgProgressPct,
            totalCompletedDays,
            multiYearReaders,
          },
          readers,
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (req.method === "POST") {
      const body = (await req.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!body || typeof body !== "object") {
        return NextResponse.json(
          { ok: false, message: "Solicitud inválida." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const action = String(body.action || "").trim();
      const actor = String(session?.username || "admin");

      if (action === "save_settings") {
        db.settings = sanitizeSettings({
          alertDaysThreshold: body.alertDaysThreshold,
          whatsappTemplate: body.whatsappTemplate,
        });
        await savePlanDevocionalDb(
          baseTenant,
          db,
          actor,
          "save_settings_devocional"
        );
        return NextResponse.json(
          { ok: true, settings: db.settings },
          { headers: NO_STORE_HEADERS }
        );
      }

      if (action === "update_reader") {
        const dni = normalizeDni(body.dni);
        const existing = db.users[dni];
        if (!existing) {
          return NextResponse.json(
            { ok: false, message: "Lector no encontrado." },
            { status: 404, headers: NO_STORE_HEADERS }
          );
        }

        const nombre = cleanPersonPart(body.nombre || existing.nombre);
        const apellido = cleanPersonPart(body.apellido || existing.apellido);
        const whatsapp = normalizeWhatsappDigits(
          body.whatsapp !== undefined ? body.whatsapp : existing.whatsapp
        );
        const rawNextStart = isValidIsoDate(body.startDate)
          ? body.startDate.trim()
          : existing.startDate;
        const nextStartDate =
          rawNextStart < PLAN_LAUNCH_DATE_ISO ? PLAN_LAUNCH_DATE_ISO : rawNextStart;

        const updatedCycles = existing.cycles.map((c) =>
          c.cycle === existing.currentCycle
            ? { ...c, startDate: nextStartDate }
            : c
        );

        db.users[dni] = {
          ...existing,
          nombre: nombre || existing.nombre,
          apellido: apellido || existing.apellido,
          whatsapp,
          startDate: nextStartDate,
          cycles: updatedCycles,
          updatedAt: new Date().toISOString(),
        };

        await savePlanDevocionalDb(
          baseTenant,
          db,
          actor,
          "update_reader_devocional"
        );
        return NextResponse.json(
          {
            ok: true,
            reader: computeAdminReaderMetrics(
              db.users[dni],
              db.settings.alertDaysThreshold,
              todayIso
            ),
          },
          { headers: NO_STORE_HEADERS }
        );
      }

      if (action === "delete_reader") {
        const dni = normalizeDni(body.dni);
        if (!db.users[dni]) {
          return NextResponse.json(
            { ok: false, message: "Lector no encontrado." },
            { status: 404, headers: NO_STORE_HEADERS }
          );
        }
        delete db.users[dni];
        await savePlanDevocionalDb(
          baseTenant,
          db,
          actor,
          "delete_reader_devocional"
        );
        return NextResponse.json(
          { ok: true, deletedDni: dni },
          { headers: NO_STORE_HEADERS }
        );
      }

      return NextResponse.json(
        { ok: false, message: "Acción desconocida." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: false, message: "Método no permitido." },
      { status: 405, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : "Error interno en módulo Plan Devocional.",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
