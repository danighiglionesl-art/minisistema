import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  canSessionAccessTenantModuleAsync,
  getPlatformSupabase,
} from "../supabase-server";
import { type ErpTenantRecord, GENERAL_ADMIN_USERNAME } from "../types";

type AnyObj = Record<string, unknown>;

async function syncProfileCounters(sb: Awaited<ReturnType<typeof getPlatformSupabase>>, profileId: string) {
  const [pubRes, rectRes, suspRes] = await Promise.all([
    sb
      .from("ah_reports")
      .select("incident_date")
      .eq("profile_id", profileId)
      .in("status", ["aprobado_publicacion", "en_rectificacion", "impugnado"])
      .eq("preventive_suspension", false)
      .eq("involves_minor_flag", false)
      .order("incident_date", { ascending: false }),
    sb
      .from("ah_rectification_requests")
      .select("id", { count: "exact", head: true })
      .eq("profile_id", profileId)
      .in("status", ["recibida", "verificando_titularidad", "en_revision"]),
    sb
      .from("ah_reports")
      .select("id", { count: "exact", head: true })
      .eq("profile_id", profileId)
      .eq("preventive_suspension", true),
  ]);

  const rows = pubRes.data || [];
  await sb
    .from("ah_profiles")
    .update({
      published_incidents_count: rows.length,
      active_rectifications_count: rectRes.count || 0,
      has_preventive_suspension: (suspRes.count || 0) > 0,
      last_incident_at: rows[0]?.incident_date || null,
      last_updated_at: new Date().toISOString(),
    })
    .eq("id", profileId);
}

async function callGeminiModeratorHelper(params: {
  description: string;
  platformName: string;
  categories: string[];
}): Promise<{
  suggested_category_slug: string | null;
  threat_flags: string[];
  pii_flags: string[];
  minor_risk_detected: boolean;
  objective_summary: string;
  model_used: string;
}> {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  const model = (process.env.GEMINI_VISION_MODEL || "gemini-4-hydrogen").trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY no está configurada en MiniSistema.");
  }

  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      model,
      store: false,
      system_instruction:
        "Sos asistente técnico de moderación para ALERTAhater. Tu salida es orientativa para un moderador humano; jamás apruebes denuncias ni determines culpabilidad.",
      input: `Plataforma: ${params.platformName}\nCategorías válidas: ${params.categories.join(", ")}\nTexto del reporte:\n${params.description}\n\nDevolvé JSON estricto con suggested_category_slug, threat_flags (array), pii_flags (array), minor_risk_detected (boolean) y objective_summary (string neutral en español rioplatense).`,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            suggested_category_slug: { type: "string" },
            threat_flags: { type: "array", items: { type: "string" } },
            pii_flags: { type: "array", items: { type: "string" } },
            minor_risk_detected: { type: "boolean" },
            objective_summary: { type: "string" },
          },
          required: ["threat_flags", "pii_flags", "minor_risk_detected", "objective_summary"],
        },
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Gemini respondió HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    output_text?: string;
    outputs?: Array<{ text?: string }>;
  };
  const raw = data.output_text || data.outputs?.[0]?.text || "{}";
  const parsed = JSON.parse(raw) as AnyObj;
  return {
    suggested_category_slug: parsed.suggested_category_slug ? String(parsed.suggested_category_slug) : null,
    threat_flags: Array.isArray(parsed.threat_flags) ? parsed.threat_flags.map(String) : [],
    pii_flags: Array.isArray(parsed.pii_flags) ? parsed.pii_flags.map(String) : [],
    minor_risk_detected: Boolean(parsed.minor_risk_detected),
    objective_summary: String(parsed.objective_summary || ""),
    model_used: model,
  };
}

export async function handleErpAlertaHater(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const session = extractErpSessionFromRequest(req, tenant.slug);
  if (!(await canSessionAccessTenantModuleAsync(session, tenant, ["mega_sistemas:alertahater"]))) {
    return NextResponse.json(
      {
        ok: false,
        message:
          "Acceso no autorizado al módulo ALERTAhater. Habilitalo desde el Administrador General.",
      },
      { status: 403 }
    );
  }

  const actor = session?.username || GENERAL_ADMIN_USERNAME;
  const sb = await getPlatformSupabase();

  if (req.method === "GET") {
    const sp = req.nextUrl.searchParams;
    const mode = String(sp.get("mode") || "dashboard").trim().toLowerCase();

    if (mode === "evidence_url") {
      const evidenceId = String(sp.get("evidenceId") || "").trim();
      const { data: ev } = await sb
        .from("ah_report_evidences")
        .select("id, report_id, original_storage_path, redacted_storage_path, external_url")
        .eq("id", evidenceId)
        .maybeSingle();

      if (!ev) {
        return NextResponse.json({ ok: false, message: "Evidencia no encontrada." }, { status: 404 });
      }
      if (ev.external_url && !ev.original_storage_path) {
        return NextResponse.json({ ok: true, signedUrl: ev.external_url, isExternal: true });
      }

      const targetPath = ev.original_storage_path;
      const { data: signed, error: signErr } = await sb.storage
        .from("ah-evidences-private")
        .createSignedUrl(targetPath, 300);

      if (signErr || !signed?.signedUrl) {
        return NextResponse.json(
          { ok: false, message: `No se pudo generar URL firmada: ${signErr?.message}` },
          { status: 500 }
        );
      }

      await sb.from("ah_audit_logs").insert({
        actor_id: actor,
        actor_role: session?.role || "admin",
        actor_source: "minisistema",
        action: "EVIDENCE_ORIGINAL_VIEWED",
        entity_type: "ah_report_evidences",
        entity_id: ev.id,
        details_json: { reportId: ev.report_id },
      });

      return NextResponse.json({ ok: true, signedUrl: signed.signedUrl, expiresInSeconds: 300 });
    }

    // Carga integral para el panel de Mega Sistemas -> ALERTAhater
    const [
      usersRes,
      profilesRes,
      reportsRes,
      evidencesRes,
      rectRes,
      platformsRes,
      categoriesRes,
      plansRes,
      couponsRes,
      subsRes,
      paymentsRes,
      invoicesRes,
      queriesRes,
      templatesRes,
      cmsRes,
      settingsRes,
      auditRes,
    ] = await Promise.all([
      sb
        .from("ah_users")
        .select("id, email, full_name, role, status, email_verified_at, totp_enabled, last_login_at, created_at")
        .order("created_at", { ascending: false })
        .limit(200),
      sb
        .from("ah_profiles")
        .select("id, normalized_handle, raw_handle, public_url, published_incidents_count, active_rectifications_count, has_preventive_suspension, last_incident_at, last_updated_at, platform:ah_platforms(id, slug, name)")
        .order("last_updated_at", { ascending: false })
        .limit(200),
      sb
        .from("ah_reports")
        .select("*, profile:ah_profiles(id, normalized_handle, platform:ah_platforms(slug, name)), category:ah_conduct_categories(id, slug, name), reporter:ah_users(email, full_name), evidences:ah_report_evidences(id, evidence_type, original_filename, external_url, sha256_hash, pii_detected, is_redacted, created_at), ai:ah_report_ai_analyses(id, suggested_category_slug, threat_flags, pii_flags, minor_risk_detected, objective_summary, created_at)")
        .order("created_at", { ascending: false })
        .limit(200),
      sb
        .from("ah_report_evidences")
        .select("id, report_id, evidence_type, original_filename, external_url, file_size_bytes, sha256_hash, pii_detected, is_redacted, created_at")
        .order("created_at", { ascending: false })
        .limit(150),
      sb
        .from("ah_rectification_requests")
        .select("*, profile:ah_profiles(id, normalized_handle, platform:ah_platforms(slug, name))")
        .order("created_at", { ascending: false })
        .limit(150),
      sb.from("ah_platforms").select("*").order("sort_order", { ascending: true }),
      sb.from("ah_conduct_categories").select("*").order("sort_order", { ascending: true }),
      sb.from("ah_plans").select("*").order("sort_order", { ascending: true }),
      sb.from("ah_coupons").select("*").order("created_at", { ascending: false }),
      sb
        .from("ah_subscriptions")
        .select("*, user:ah_users(email, full_name), plan:ah_plans(code, name, price_cents)")
        .order("created_at", { ascending: false })
        .limit(150),
      sb
        .from("ah_payments")
        .select("*, user:ah_users(email, full_name), plan:ah_plans(code, name)")
        .order("created_at", { ascending: false })
        .limit(150),
      sb
        .from("ah_invoices")
        .select("*")
        .order("issued_at", { ascending: false })
        .limit(150),
      sb
        .from("ah_profile_queries")
        .select("id, query_tier, created_at")
        .order("created_at", { ascending: false })
        .limit(500),
      sb.from("ah_notification_templates").select("*").order("code", { ascending: true }),
      sb.from("ah_cms_pages").select("*").order("slug", { ascending: true }),
      sb.from("ah_platform_settings").select("*").order("key", { ascending: true }),
      sb.from("ah_audit_logs").select("*").order("created_at", { ascending: false }).limit(200),
    ]);

    const users = usersRes.data || [];
    const reports = reportsRes.data || [];
    const subs = subsRes.data || [];
    const payments = paymentsRes.data || [];
    const queries = queriesRes.data || [];
    const rectifications = rectRes.data || [];

    const approvedPayments = payments.filter((p) => p.status === "approved");
    const singleQueryRevenueCents = approvedPayments
      .filter((p) => p.payment_kind === "single_query" || p.payment_kind === "extra_query")
      .reduce((acc, p) => acc + Number(p.total_cents || 0), 0);
    const subscriptionRevenueCents = approvedPayments
      .filter((p) => p.payment_kind === "subscription_initial" || p.payment_kind === "subscription_renewal")
      .reduce((acc, p) => acc + Number(p.total_cents || 0), 0);
    const activeSubs = subs.filter((s) => s.status === "active" || s.status === "trialing");
    const mrrCents = activeSubs.reduce((acc, s) => {
      const pl = Array.isArray(s.plan) ? s.plan[0] : s.plan;
      return acc + Number(pl?.price_cents || 0);
    }, 0);

    // Tiempo promedio de moderación (horas)
    const modDurations = reports
      .filter((r) => r.submitted_at && r.reviewed_at)
      .map(
        (r) =>
          (new Date(r.reviewed_at).getTime() - new Date(r.submitted_at).getTime()) /
          (1000 * 60 * 60)
      )
      .filter((h) => Number.isFinite(h) && h >= 0);
    const avgModHours =
      modDurations.length > 0
        ? Number((modDurations.reduce((a, b) => a + b, 0) / modDurations.length).toFixed(1))
        : 0;

    // Redes y categorías más reportadas
    const byPlatform: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const r of reports) {
      const prof = Array.isArray(r.profile) ? r.profile[0] : r.profile;
      const plat = prof ? (Array.isArray(prof.platform) ? prof.platform[0] : prof.platform) : null;
      const cat = Array.isArray(r.category) ? r.category[0] : r.category;
      const pName = String(plat?.name || "Otra");
      const cName = String(cat?.name || "Sin categoría");
      byPlatform[pName] = (byPlatform[pName] || 0) + 1;
      byCategory[cName] = (byCategory[cName] || 0) + 1;
    }

    const paidUsersCount = new Set(approvedPayments.map((p) => p.user_id)).size;
    const conversionPct = users.length > 0 ? Number(((paidUsersCount / users.length) * 100).toFixed(1)) : 0;

    return NextResponse.json({
      ok: true,
      stats: {
        usersTotal: users.length,
        activeSubscribers: activeSubs.length,
        freeQueriesCount: queries.filter((q) => q.query_tier === "free_public").length,
        paidQueriesCount: queries.filter((q) => q.query_tier !== "free_public").length,
        singleQueryRevenueCents,
        subscriptionRevenueCents,
        mrrCents,
        reportsTotal: reports.length,
        reportsPending: reports.filter((r) =>
          ["recibido", "en_revision", "info_adicional_requerida", "evidencia_revisada"].includes(r.status)
        ).length,
        reportsApproved: reports.filter((r) => r.status === "aprobado_publicacion").length,
        reportsRejected: reports.filter((r) => r.status === "rechazado").length,
        avgModerationHours: avgModHours,
        rectificationsTotal: rectifications.length,
        rectificationsOpen: rectifications.filter((r) =>
          ["recibida", "verificando_titularidad", "en_revision"].includes(r.status)
        ).length,
        conversionPct,
        cancelledSubscriptions: subs.filter((s) => s.status === "cancelled" || s.cancel_at_period_end).length,
        topPlatforms: Object.entries(byPlatform)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8),
        topCategories: Object.entries(byCategory)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8),
      },
      users,
      profiles: profilesRes.data || [],
      reports,
      evidences: evidencesRes.data || [],
      rectifications,
      platforms: platformsRes.data || [],
      categories: categoriesRes.data || [],
      plans: plansRes.data || [],
      coupons: couponsRes.data || [],
      subscriptions: subs,
      payments,
      invoices: invoicesRes.data || [],
      templates: templatesRes.data || [],
      cmsPages: cmsRes.data || [],
      settings: settingsRes.data || [],
      auditLogs: auditRes.data || [],
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "").trim();
    const nowIso = new Date().toISOString();

    try {
      // 1. Moderación de reporte (11 estados, fundamento obligatorio)
      if (action === "moderate_report") {
        const reportId = String(body.reportId || "").trim();
        const nextStatus = String(body.status || "").trim();
        const rationale = String(body.rationale || "").trim();
        const publishedSummary = body.publishedSummary !== undefined ? String(body.publishedSummary).trim() : undefined;
        const additionalInfoRequest =
          body.additionalInfoRequest !== undefined ? String(body.additionalInfoRequest).trim() : undefined;
        const involvesMinor = Boolean(body.involvesMinor);
        const preventiveSuspension = Boolean(body.preventiveSuspension);

        if (!reportId || !nextStatus || rationale.length < 5) {
          return NextResponse.json(
            { ok: false, message: "Indicá estado y fundamento obligatorio (mínimo 5 caracteres)." },
            { status: 400 }
          );
        }

        const { data: rep } = await sb
          .from("ah_reports")
          .select("id, report_code, status, profile_id, reporter_user_id")
          .eq("id", reportId)
          .maybeSingle();

        if (!rep) {
          return NextResponse.json({ ok: false, message: "Reporte no encontrado." }, { status: 404 });
        }

        if (nextStatus === "aprobado_publicacion" && (!publishedSummary || publishedSummary.length < 15)) {
          return NextResponse.json(
            {
              ok: false,
              message:
                "Para aprobar para publicación debés redactar un resumen objetivo verificable (mínimo 15 caracteres).",
            },
            { status: 400 }
          );
        }

        const updatePayload: AnyObj = {
          status: involvesMinor ? "rechazado" : nextStatus,
          involves_minor_flag: involvesMinor,
          preventive_suspension: preventiveSuspension,
          assigned_moderator_id: actor,
          reviewed_at: nowIso,
          updated_at: nowIso,
        };
        if (publishedSummary !== undefined) updatePayload.published_summary = publishedSummary;
        if (additionalInfoRequest !== undefined)
          updatePayload.additional_info_request = additionalInfoRequest;
        if (nextStatus === "aprobado_publicacion" && !involvesMinor) {
          updatePayload.published_at = nowIso;
        }

        await sb.from("ah_reports").update(updatePayload).eq("id", rep.id);
        await sb.from("ah_report_status_history").insert({
          report_id: rep.id,
          from_status: rep.status,
          to_status: updatePayload.status,
          actor_user_id: actor,
          actor_source: "minisistema",
          rationale,
        });

        await syncProfileCounters(sb, rep.profile_id);

        await sb.from("ah_notifications").insert({
          user_id: rep.reporter_user_id,
          channel: "in_app",
          title: `Actualización de tu reporte ${rep.report_code}`,
          body:
            nextStatus === "info_adicional_requerida" && additionalInfoRequest
              ? `Moderación solicitó información adicional: ${additionalInfoRequest}`
              : `Tu reporte cambió al estado: ${updatePayload.status}.`,
          action_url: "/panel",
          delivery_status: "sent",
        });

        await sb.from("ah_audit_logs").insert({
          actor_id: actor,
          actor_role: session?.role || "admin",
          actor_source: "minisistema",
          action: "REPORT_MODERATED",
          entity_type: "ah_reports",
          entity_id: rep.id,
          details_json: { from: rep.status, to: updatePayload.status, rationale },
        });

        return NextResponse.json({ ok: true, message: "Decisión de moderación registrada." });
      }

      // 2. Asistencia IA orientativa para moderador (no cambia estado)
      if (action === "run_ai_assist") {
        const reportId = String(body.reportId || "").trim();
        const { data: rep } = await sb
          .from("ah_reports")
          .select("id, reporter_description, profile:ah_profiles(platform:ah_platforms(name))")
          .eq("id", reportId)
          .maybeSingle();

        if (!rep) {
          return NextResponse.json({ ok: false, message: "Reporte no encontrado." }, { status: 404 });
        }

        const { data: cats } = await sb.from("ah_conduct_categories").select("slug").eq("is_active", true);
        const profObj = Array.isArray(rep.profile) ? rep.profile[0] : rep.profile;
        const platObj = profObj
          ? Array.isArray(profObj.platform)
            ? profObj.platform[0]
            : profObj.platform
          : null;

        const ai = await callGeminiModeratorHelper({
          description: rep.reporter_description,
          platformName: String(platObj?.name || "Red social"),
          categories: (cats || []).map((c) => c.slug),
        });

        const { data: saved } = await sb
          .from("ah_report_ai_analyses")
          .insert({
            report_id: rep.id,
            model_used: ai.model_used,
            suggested_category_slug: ai.suggested_category_slug,
            threat_flags: ai.threat_flags,
            pii_flags: ai.pii_flags,
            minor_risk_detected: ai.minor_risk_detected,
            objective_summary: ai.objective_summary,
            raw_response_json: ai,
          })
          .select("*")
          .single();

        return NextResponse.json({ ok: true, analysis: saved });
      }

      // 3. Resolver solicitud de rectificación / suspensión preventiva
      if (action === "resolve_rectification") {
        const rectId = String(body.rectId || "").trim();
        const status = String(body.status || "en_revision").trim();
        const rationale = String(body.rationale || "").trim();
        const publicReplyText = body.publicReplyText ? String(body.publicReplyText).trim() : null;
        const preventiveSuspension = Boolean(body.preventiveSuspension);
        const verifyOwnership = Boolean(body.verifyOwnership);

        const { data: rec } = await sb
          .from("ah_rectification_requests")
          .select("*")
          .eq("id", rectId)
          .maybeSingle();
        if (!rec) {
          return NextResponse.json({ ok: false, message: "Solicitud no encontrada." }, { status: 404 });
        }

        const isFinal = ["resuelta_procedente", "resuelta_parcial", "rechazada"].includes(status);
        await sb
          .from("ah_rectification_requests")
          .update({
            status,
            resolution_rationale: rationale || rec.resolution_rationale,
            public_reply_text: publicReplyText !== null ? publicReplyText : rec.public_reply_text,
            preventive_suspension_applied: preventiveSuspension,
            ownership_verified_at: verifyOwnership ? nowIso : rec.ownership_verified_at,
            resolved_by: isFinal ? actor : rec.resolved_by,
            resolved_at: isFinal ? nowIso : rec.resolved_at,
            updated_at: nowIso,
          })
          .eq("id", rec.id);

        if (rec.report_id) {
          const repUpdate: AnyObj = {
            preventive_suspension: preventiveSuspension,
            updated_at: nowIso,
          };
          if (status === "resuelta_procedente" && rec.request_type === "eliminacion") {
            repUpdate.status = "retirado";
          } else if (status === "en_revision") {
            repUpdate.status = "en_rectificacion";
          }
          await sb.from("ah_reports").update(repUpdate).eq("id", rec.report_id);
        }

        await syncProfileCounters(sb, rec.profile_id);

        await sb.from("ah_audit_logs").insert({
          actor_id: actor,
          actor_role: session?.role || "admin",
          actor_source: "minisistema",
          action: "RECTIFICATION_UPDATED",
          entity_type: "ah_rectification_requests",
          entity_id: rec.id,
          details_json: { status, preventiveSuspension, rationale },
        });

        return NextResponse.json({ ok: true, message: "Rectificación actualizada." });
      }

      // 4. Gestión de usuarios y moderadores
      if (action === "update_user") {
        const userId = String(body.userId || "").trim();
        const role = String(body.role || "user").trim();
        const status = String(body.status || "active").trim();
        await sb
          .from("ah_users")
          .update({ role, status, updated_at: nowIso })
          .eq("id", userId);
        await sb.from("ah_audit_logs").insert({
          actor_id: actor,
          actor_role: session?.role || "admin",
          actor_source: "minisistema",
          action: "USER_ROLE_STATUS_UPDATED",
          entity_type: "ah_users",
          entity_id: userId,
          details_json: { role, status },
        });
        return NextResponse.json({ ok: true, message: "Usuario actualizado." });
      }

      // 5. ABM Redes Sociales (sin tocar código)
      if (action === "save_platform") {
        const id = body.id ? String(body.id) : null;
        const payload = {
          slug: String(body.slug || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, ""),
          name: String(body.name || "").trim(),
          icon_key: String(body.icon_key || "globe").trim(),
          handle_prefix: String(body.handle_prefix ?? "@"),
          handle_regex: String(body.handle_regex || "^[a-z0-9._-]{1,64}$"),
          url_pattern_regex: body.url_pattern_regex ? String(body.url_pattern_regex) : null,
          profile_url_template: body.profile_url_template ? String(body.profile_url_template) : null,
          is_private_messaging: Boolean(body.is_private_messaging),
          sort_order: Number(body.sort_order ?? 100),
          is_active: body.is_active !== false,
          updated_at: nowIso,
        };
        if (id) {
          await sb.from("ah_platforms").update(payload).eq("id", id);
        } else {
          await sb.from("ah_platforms").insert(payload);
        }
        return NextResponse.json({ ok: true, message: "Red social guardada." });
      }

      // 6. ABM Categorías de conductas
      if (action === "save_category") {
        const id = body.id ? String(body.id) : null;
        const payload = {
          slug: String(body.slug || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-"),
          name: String(body.name || "").trim(),
          description: String(body.description || "").trim(),
          severity_weight: Math.max(1, Math.min(5, Number(body.severity_weight ?? 2))),
          sort_order: Number(body.sort_order ?? 100),
          is_active: body.is_active !== false,
          updated_at: nowIso,
        };
        if (id) {
          await sb.from("ah_conduct_categories").update(payload).eq("id", id);
        } else {
          await sb.from("ah_conduct_categories").insert(payload);
        }
        return NextResponse.json({ ok: true, message: "Categoría guardada." });
      }

      // 7. ABM Planes y Precios (Modalidades A-F sin tocar código)
      if (action === "save_plan") {
        const id = body.id ? String(body.id) : null;
        const payload = {
          code: String(body.code || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_"),
          modality: String(body.modality || "F").toUpperCase(),
          name: String(body.name || "").trim(),
          description: String(body.description || "").trim(),
          price_cents: Math.max(0, Math.round(Number(body.priceArs || 0) * 100)),
          currency: String(body.currency || "ARS").toUpperCase(),
          tax_rate_bps: Math.max(0, Math.round(Number(body.taxPct || 0) * 100)),
          queries_included:
            body.queries_included === "" || body.queries_included === null || body.queries_included === undefined
              ? null
              : Math.max(0, Number(body.queries_included)),
          billing_period_days: Math.max(1, Number(body.billing_period_days ?? 30)),
          access_validity_days: Math.max(1, Number(body.access_validity_days ?? 30)),
          allow_pdf_download: Boolean(body.allow_pdf_download),
          allow_re_view: body.allow_re_view !== false,
          auto_renew: Boolean(body.auto_renew),
          rollover_unused: Boolean(body.rollover_unused),
          trial_days: Math.max(0, Number(body.trial_days ?? 0)),
          fair_use_daily_limit: body.fair_use_daily_limit ? Number(body.fair_use_daily_limit) : null,
          fair_use_hourly_limit: body.fair_use_hourly_limit ? Number(body.fair_use_hourly_limit) : null,
          conditions_text: String(body.conditions_text || "").trim(),
          is_active: body.is_active !== false,
          is_public: body.is_public !== false,
          sort_order: Number(body.sort_order ?? 100),
          updated_at: nowIso,
        };
        if (id) {
          await sb.from("ah_plans").update(payload).eq("id", id);
        } else {
          await sb.from("ah_plans").insert(payload);
        }
        await sb.from("ah_audit_logs").insert({
          actor_id: actor,
          actor_role: session?.role || "admin",
          actor_source: "minisistema",
          action: "PLAN_SAVED",
          entity_type: "ah_plans",
          entity_id: id || payload.code,
          details_json: payload,
        });
        return NextResponse.json({ ok: true, message: "Plan comercial guardado." });
      }

      // 8. ABM Cupones promocionales
      if (action === "save_coupon") {
        const id = body.id ? String(body.id) : null;
        const payload = {
          code: String(body.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ""),
          discount_type: body.discount_type === "fixed_cents" ? "fixed_cents" : "percent",
          discount_value: Math.max(1, Number(body.discount_value || 10)),
          max_uses: body.max_uses ? Number(body.max_uses) : null,
          valid_until: body.valid_until ? String(body.valid_until) : null,
          is_active: body.is_active !== false,
          updated_at: nowIso,
        };
        if (id) {
          await sb.from("ah_coupons").update(payload).eq("id", id);
        } else {
          await sb.from("ah_coupons").insert(payload);
        }
        return NextResponse.json({ ok: true, message: "Cupón guardado." });
      }

      // 9. Contenidos institucionales / legales
      if (action === "save_cms_page") {
        const slug = String(body.slug || "").trim().toLowerCase();
        await sb.from("ah_cms_pages").upsert({
          slug,
          title: String(body.title || slug).trim(),
          body_markdown: String(body.body_markdown || ""),
          category: String(body.category || "legal"),
          is_published: body.is_published !== false,
          updated_by: actor,
          updated_at: nowIso,
        });
        return NextResponse.json({ ok: true, message: "Contenido actualizado." });
      }

      // 10. Plantillas de notificaciones
      if (action === "save_template") {
        const code = String(body.code || "").trim();
        await sb.from("ah_notification_templates").upsert({
          code,
          name: String(body.name || code).trim(),
          channel: String(body.channel || "email"),
          subject_template: String(body.subject_template || ""),
          body_template: String(body.body_template || ""),
          is_active: body.is_active !== false,
          updated_by: actor,
          updated_at: nowIso,
        });
        return NextResponse.json({ ok: true, message: "Plantilla guardada." });
      }

      // 11. Parámetros generales
      if (action === "save_setting") {
        const key = String(body.key || "").trim();
        const valueJson =
          typeof body.value_json === "string" ? JSON.parse(body.value_json) : body.value_json;
        await sb.from("ah_platform_settings").upsert({
          key,
          value_json: valueJson,
          description: String(body.description || ""),
          updated_by: actor,
          updated_at: nowIso,
        });
        return NextResponse.json({ ok: true, message: "Parámetro guardado." });
      }

      // 12. Reembolso de pago / ajuste técnico de consulta
      if (action === "refund_payment") {
        const paymentId = String(body.paymentId || "").trim();
        const { data: pay } = await sb
          .from("ah_payments")
          .select("*")
          .eq("id", paymentId)
          .maybeSingle();
        if (!pay) {
          return NextResponse.json({ ok: false, message: "Pago no encontrado." }, { status: 404 });
        }
        await sb
          .from("ah_payments")
          .update({
            status: "refunded",
            refund_amount_cents: pay.total_cents,
            updated_at: nowIso,
          })
          .eq("id", pay.id);
        await sb.from("ah_audit_logs").insert({
          actor_id: actor,
          actor_role: session?.role || "admin",
          actor_source: "minisistema",
          action: "PAYMENT_REFUNDED",
          entity_type: "ah_payments",
          entity_id: pay.id,
          details_json: { amountCents: pay.total_cents },
        });
        return NextResponse.json({ ok: true, message: "Reembolso registrado." });
      }

      return NextResponse.json({ ok: false, message: `Acción no soportada: ${action}` }, { status: 400 });
    } catch (err) {
      return NextResponse.json(
        { ok: false, message: err instanceof Error ? err.message : "Error al ejecutar acción." },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ ok: false, message: "Método no permitido." }, { status: 405 });
}
