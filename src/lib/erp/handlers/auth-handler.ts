import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { hashPassword } from "@/lib/server/crypto-auth";
import {
  assertRoleManagementPermission,
  detectErpDeviceChannel,
  extractErpSessionFromRequest,
  getErpCookieName,
  resolveSessionDeviceChannel,
  signErpSession,
  verifyErpUserPassword,
} from "../erp-session";
import {
  clearActiveUserSession,
  getActiveUserSession,
  getTenantDoc,
  listTenantUsersFromDb,
  putTenantDoc,
  setActiveUserSession,
  softDeleteTenantUserInDb,
  upsertTenantUserInDb,
} from "../supabase-server";
import { evaluateAndSyncTenantTrial } from "../tenant-service";
import {
  ALL_ERP_MODULE_KEYS,
  type ErpTenantRecord,
  type ErpUserRecord,
  GENERAL_ADMIN_DEFAULT_PASS,
  GENERAL_ADMIN_USERNAME,
  normalizeErpRole,
} from "../types";

function getTenantMaxUsersLimit(tenant: ErpTenantRecord): number {
  if (tenant.is_base) return 0; // Sin límite para MiniSistema Base
  const raw = Number(tenant.subscription?.maxUsers ?? 0);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

function countCommerceUsers(byKey: Map<string, ErpUserRecord>): number {
  let count = 0;
  for (const [uKey] of byKey.entries()) {
    if (uKey === GENERAL_ADMIN_USERNAME) continue;
    count++;
  }
  return count;
}

function buildTenantAllowedModulesSet(tenant: ErpTenantRecord): Set<string> {
  const baseList =
    tenant.is_base ||
    !Array.isArray(tenant.enabled_modules) ||
    tenant.enabled_modules.length === 0
      ? ALL_ERP_MODULE_KEYS
      : tenant.enabled_modules;

  const allowed = new Set<string>([
    ...baseList,
    "perfil",
    "tema",
    "atajos",
    "ayuda",
    "ayuda:atajos",
    "ayuda:manual_usuario",
    "ayuda:reporte_mejoras",
    "manual_usuario",
    "crm",
    "crm:bandeja",
    "crm:gestion",
    "crm:eliminar",
  ]);

  // Si un módulo padre está habilitado en el comercio, permitir sus submódulos del organigrama,
  // EXCEPTO contenedores de sistemas independientes (minisistema_medida, mega_sistemas), donde
  // cada submódulo es un producto/cliente distinto y JAMÁS debe heredarse automáticamente.
  const STRICT_EXPLICIT_CHILD_PARENTS = new Set([
    "minisistema_medida",
    "mega_sistemas",
  ]);
  const hasExplicitFactCajas = Array.from(allowed).some((k) =>
    /^facturacion:caja\d+$/i.test(String(k || ""))
  );
  const enabledParents = new Set<string>();
  for (const key of Array.from(allowed)) {
    const idx = key.indexOf(":");
    if (idx > 0) {
      enabledParents.add(key.slice(0, idx));
    } else {
      enabledParents.add(key);
    }
  }
  for (const fullKey of ALL_ERP_MODULE_KEYS) {
    const idx = fullKey.indexOf(":");
    if (idx > 0) {
      const parent = fullKey.slice(0, idx);
      if (STRICT_EXPLICIT_CHILD_PARENTS.has(parent)) continue;
      if (hasExplicitFactCajas && /^facturacion:caja\d+$/i.test(fullKey)) continue;
      if (enabledParents.has(parent)) {
        allowed.add(fullKey);
      }
    }
  }
  if (enabledParents.has("cv") || allowed.has("administracion_personal")) {
    allowed.add("personal:asistencias");
  }

  return allowed;
}

async function bumpUsersCustomRevision(
  tenant: ErpTenantRecord,
  actorUsername: string,
  targetUsername: string,
  reason: string
): Promise<void> {
  try {
    const { payload: customDb } = await getTenantDoc<Record<string, unknown>>(
      tenant,
      "users_custom",
      {}
    );
    customDb._users_meta = {
      revTs: Date.now(),
      updatedAt: new Date().toISOString(),
      updatedBy: actorUsername,
      targetUsername,
      reason,
    };
    await putTenantDoc(tenant, "users_custom", customDb, actorUsername, reason);
  } catch {
    // No bloquear el guardado principal si falla el toque de revisión auxiliar
  }
}

function buildPublicUserProfile(
  record: ErpUserRecord,
  tenant: ErpTenantRecord,
  loginAt?: string,
  sessionId?: string
) {
  const cleanRole = normalizeErpRole(record.role, record.username);
  const tenantAllowed = buildTenantAllowedModulesSet(tenant);

  let effectiveModules: string[];
  if (cleanRole === "Administrador General") {
    effectiveModules = tenant.is_base
      ? [...ALL_ERP_MODULE_KEYS]
      : Array.from(tenantAllowed);
  } else if (cleanRole === "Administrador") {
    effectiveModules = Array.from(tenantAllowed);
  } else {
    const rawMods =
      Array.isArray(record.modules) && record.modules.length > 0
        ? [...record.modules]
        : Array.from(tenantAllowed);
    const hasExplicitCarritoSubs = rawMods.some(
      (m) => m.startsWith("carrito:") && m !== "carrito:abrir_tienda"
    );
    if (rawMods.includes("carrito") && !hasExplicitCarritoSubs) {
      for (const k of ALL_ERP_MODULE_KEYS) {
        if (k.startsWith("carrito:") && tenantAllowed.has(k)) {
          rawMods.push(k);
        }
      }
    }
    effectiveModules = rawMods.filter((m) => tenantAllowed.has(m));
    if (!effectiveModules.includes("perfil")) effectiveModules.push("perfil");
  }

  return {
    username: record.username,
    name: record.name,
    vendedor: record.vendedor || record.name.toUpperCase(),
    role: cleanRole,
    isGeneralAdmin: cleanRole === "Administrador General",
    active: record.active !== false,
    branch: record.branch || tenant.fantasy_name || "Casa Central",
    whatsapp: record.whatsapp || "",
    avatar: record.avatar || "",
    modules: effectiveModules,
    tenantAllowedModules: Array.from(tenantAllowed),
    tenantSlug: tenant.slug,
    cajaAbierta: record.cajaAbierta ?? null,
    cajaAbiertaAt: record.cajaAbiertaAt ?? null,
    loginAt: loginAt || new Date().toISOString(),
    sessionId: sessionId || undefined,
    maxUsers: getTenantMaxUsersLimit(tenant),
    trial:
      tenant.deployment?.trial?.isTrial
        ? {
            isTrial: true,
            status: tenant.deployment.trial.status,
            trialHours: tenant.deployment.trial.trialHours,
            startedAt: tenant.deployment.trial.startedAt,
            endsAt: tenant.deployment.trial.endsAt,
            autoCancelAt: tenant.deployment.trial.autoCancelAt,
            remainingHours: Math.max(
              0,
              Math.ceil(
                (Date.parse(tenant.deployment.trial.endsAt || "") - Date.now()) /
                  3600_000
              )
            ),
          }
        : null,
  };
}

async function ensureGeneralAdminPresent(
  tenant: ErpTenantRecord,
  users: ErpUserRecord[]
): Promise<ErpUserRecord[]> {
  const hasDaniel = users.some(
    (u) => u.username.toLowerCase() === GENERAL_ADMIN_USERNAME
  );
  if (hasDaniel) return users;

  const created = await upsertTenantUserInDb(tenant, {
    username: GENERAL_ADMIN_USERNAME,
    password_hash: hashPassword(GENERAL_ADMIN_DEFAULT_PASS),
    plain_compat: GENERAL_ADMIN_DEFAULT_PASS,
    name: "Daniel G.",
    vendedor: "DANIEL G.",
    role: "Administrador General",
    branch: "Casa Central",
    whatsapp: "+5493585095475",
    avatar: "",
    modules: ALL_ERP_MODULE_KEYS,
    active: true,
    actor: "system",
  });
  return [created, ...users];
}

export async function handleErpAuth(
  req: NextRequest,
  rawTenant: ErpTenantRecord
): Promise<NextResponse> {
  const { tenant } = rawTenant.deployment?.trial?.isTrial
    ? await evaluateAndSyncTenantTrial(rawTenant)
    : { tenant: rawTenant };

  const activeTrial = tenant.deployment?.trial;
  const isTrialExpired =
    Boolean(activeTrial?.isTrial) &&
    (activeTrial?.status === "expired_trial" ||
      (activeTrial?.status === "active_trial" &&
        Number.isFinite(Date.parse(activeTrial.endsAt || "")) &&
        Date.now() >= Date.parse(activeTrial.endsAt)));

  if (
    tenant.status === "suspended" ||
    tenant.status === "cancelled" ||
    isTrialExpired
  ) {
    // Permitir únicamente a @danielg (Administrador General) ingresar a sistemas suspendidos o con prueba vencida
    const sessCheck = extractErpSessionFromRequest(req, tenant.slug);
    if (req.method === "GET" && sessCheck?.username !== GENERAL_ADMIN_USERNAME) {
      const trialMsg =
        activeTrial?.status === "cancelled_baja"
          ? "El período de prueba y el plazo de 10 días finalizaron, dándose de baja la demo automáticamente. Contactate con MiniSistema."
          : isTrialExpired
            ? `El período de prueba de ${activeTrial?.trialHours || 72} horas ha finalizado. Contactate con MiniSistema para confirmar el Plan o extender la prueba.`
            : "Este sistema se encuentra temporalmente suspendido por administración.";
      return NextResponse.json(
        {
          ok: false,
          trialExpired: isTrialExpired,
          message: trialMsg,
        },
        { status: 403 }
      );
    }
  }

  // Atajo rápido: get_global_atajos no necesita cargar toda la tabla de usuarios
  if (req.method === "GET" && req.nextUrl.searchParams.get("action") === "get_global_atajos") {
    const { payload: customDb } = await getTenantDoc<Record<string, unknown>>(
      tenant,
      "users_custom",
      {}
    );
    const rawAtajos =
      (customDb._global_atajos as Record<string, unknown>) || null;
    const list =
      rawAtajos && typeof rawAtajos === "object"
        ? Array.isArray(rawAtajos.list)
          ? rawAtajos.list
          : Array.isArray(rawAtajos.atajos)
            ? rawAtajos.atajos
            : []
        : [];
    return NextResponse.json({
      ok: true,
      atajos: list,
      seededFromFedericod: Boolean(
        rawAtajos &&
          typeof rawAtajos === "object" &&
          (rawAtajos.seededFromFedericod || list.length > 0)
      ),
      updatedBy:
        rawAtajos && typeof rawAtajos === "object"
          ? String(rawAtajos.updatedBy || "")
          : "",
      updatedAt:
        rawAtajos && typeof rawAtajos === "object"
          ? String(rawAtajos.updatedAt || "")
          : "",
    });
  }

  const shouldBypassUsersCache =
    req.method === "POST" ||
    req.nextUrl.searchParams.get("action") === "list_users";
  let users = await listTenantUsersFromDb(tenant, {
    bypassCache: shouldBypassUsersCache,
  });
  users = await ensureGeneralAdminPresent(tenant, users);
  const { payload: suspMetaDoc } = await getTenantDoc<
    Record<string, { reason?: string; note?: string; exactUsername?: string; email?: string }>
  >(tenant, "users_suspension_meta", {});
  const byKey = new Map<string, ErpUserRecord>();
  for (const u of users) {
    const uKeyLower = u.username.toLowerCase();
    const exactUsername =
      uKeyLower === GENERAL_ADMIN_USERNAME
        ? GENERAL_ADMIN_USERNAME
        : suspMetaDoc?.[uKeyLower]?.exactUsername || u.username;
    byKey.set(uKeyLower, {
      ...u,
      username: exactUsername,
      role: normalizeErpRole(u.role, u.username),
    });
  }

  const currentSess = extractErpSessionFromRequest(req, tenant.slug);
  const actorFromHeader = (req.headers.get("x-erp-user") || "").trim().toLowerCase();
  const effectiveActorKey =
    currentSess?.username?.toLowerCase() || actorFromHeader || "";
  const effectiveActorRecord = effectiveActorKey
    ? byKey.get(effectiveActorKey) || null
    : null;

  if (req.method === "GET") {
    const action = req.nextUrl.searchParams.get("action") || "session";

    if (action === "logout") {
      if (effectiveActorRecord) {
        const logoutChannel = resolveSessionDeviceChannel(req, currentSess);
        await clearActiveUserSession(
          tenant,
          effectiveActorRecord.username,
          currentSess?.sid || null,
          logoutChannel
        );
        if (effectiveActorRecord.cajaAbierta) {
          await upsertTenantUserInDb(tenant, {
            ...effectiveActorRecord,
            cajaAbierta: null,
            cajaAbiertaAt: null,
            actor: effectiveActorRecord.username,
          });
        }
      }
      const res = NextResponse.json({ ok: true });
      res.cookies.set(getErpCookieName(tenant.slug), "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
      return res;
    }

    if (action === "get_global_atajos") {
      const { payload: customDb } = await getTenantDoc<Record<string, unknown>>(
        tenant,
        "users_custom",
        {}
      );
      const rawAtajos =
        (customDb._global_atajos as Record<string, unknown>) || null;
      const list =
        rawAtajos && typeof rawAtajos === "object"
          ? Array.isArray(rawAtajos.list)
            ? rawAtajos.list
            : Array.isArray(rawAtajos.atajos)
              ? rawAtajos.atajos
              : []
          : [];
      return NextResponse.json({
        ok: true,
        atajos: list,
        seededFromFedericod: Boolean(
          rawAtajos &&
            typeof rawAtajos === "object" &&
            (rawAtajos.seededFromFedericod || list.length > 0)
        ),
        updatedBy:
          rawAtajos && typeof rawAtajos === "object"
            ? String(rawAtajos.updatedBy || "")
            : "",
        updatedAt:
          rawAtajos && typeof rawAtajos === "object"
            ? String(rawAtajos.updatedAt || "")
            : "",
      });
    }

    if (action === "list_users") {
      const actorIsGeneralAdmin =
        effectiveActorRecord?.username === GENERAL_ADMIN_USERNAME ||
        currentSess?.role === "Administrador General";

      const usersMap: Record<string, unknown> = {};
      for (const [uKey, uRec] of byKey.entries()) {
        // Si quien consulta NO es @danielg (Administrador General), no exponer nunca la clave ni permitir editar a @danielg
        if (uKey === GENERAL_ADMIN_USERNAME && !actorIsGeneralAdmin) {
          continue;
        }
        const canSeePass =
          actorIsGeneralAdmin ||
          (effectiveActorRecord?.role === "Administrador" &&
            uRec.role === "Usuario");

        usersMap[uKey] = {
          username: uRec.username,
          pass: canSeePass ? uRec.plain_compat || "" : "",
          name: uRec.name,
          vendedor: uRec.vendedor,
          role: normalizeErpRole(uRec.role, uRec.username),
          active: uRec.active !== false,
          branch: uRec.branch,
          whatsapp: uRec.whatsapp || "",
          avatar: uRec.avatar || "",
          modules:
            uRec.role === "Administrador General" || uKey === GENERAL_ADMIN_USERNAME
              ? ALL_ERP_MODULE_KEYS
              : Array.from(
                  new Set([
                    ...(Array.isArray(uRec.modules) && uRec.modules.length > 0
                      ? uRec.modules
                      : tenant.enabled_modules || ALL_ERP_MODULE_KEYS),
                    "perfil",
                  ])
                ),
          cajaAbierta: uRec.cajaAbierta ?? null,
          cajaAbiertaAt: uRec.cajaAbiertaAt ?? null,
        };
      }
      const maxUsers = getTenantMaxUsersLimit(tenant);
      const usedUsersCount = countCommerceUsers(byKey);
      return NextResponse.json({
        ok: true,
        users: usersMap,
        maxUsers,
        usedUsersCount,
        remainingUsers: maxUsers > 0 ? Math.max(0, maxUsers - usedUsersCount) : null,
      });
    }

    if (currentSess) {
      const found = byKey.get(currentSess.username.toLowerCase());
      if (found && (found.active !== false || found.username === GENERAL_ADMIN_USERNAME)) {
        const sessChannel = resolveSessionDeviceChannel(req, currentSess);
        if (currentSess.sid) {
          const active = await getActiveUserSession(tenant, found.username, sessChannel);
          if (active.sessionId && active.sessionId !== currentSess.sid) {
            const kickedMsg =
              sessChannel === "mobile"
                ? "Tu sesión se cerró porque este usuario inició sesión desde otro dispositivo móvil."
                : "Tu sesión se cerró porque este usuario inició sesión desde otra PC o navegador.";
            const kickedRes = NextResponse.json(
              {
                ok: false,
                sessionReplaced: true,
                deviceChannel: sessChannel,
                message: kickedMsg,
              },
              { status: 401 }
            );
            kickedRes.cookies.set(getErpCookieName(tenant.slug), "", {
              httpOnly: true,
              sameSite: "lax",
              secure: process.env.NODE_ENV === "production",
              path: "/",
              maxAge: 0,
            });
            return kickedRes;
          }
        }
        const okRes = NextResponse.json({
          ok: true,
          deviceChannel: sessChannel,
          user: buildPublicUserProfile(found, tenant, currentSess.loginAt, currentSess.sid),
        });
        // Auto-actualizar cookies viejas (anteriores a la separación desktop/mobile) con su deviceChannel fijo
        if (!currentSess.deviceChannel) {
          const upgradedToken = signErpSession({
            tenantSlug: currentSess.tenantSlug || tenant.slug,
            username: found.username,
            role: currentSess.role,
            loginAt: currentSess.loginAt,
            sid: currentSess.sid,
            deviceChannel: sessChannel,
          });
          okRes.cookies.set(getErpCookieName(tenant.slug), upgradedToken, {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
            maxAge: 60 * 60 * 24 * 30,
          });
        }
        return okRes;
      }
    }

    return NextResponse.json(
      { ok: false, message: "Sin sesión activa" },
      { status: 401 }
    );
  }

  if (req.method === "POST") {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let payload: Record<string, unknown> = {};
    let isNativeForm = false;

    if (contentType.includes("application/json")) {
      payload = ((await req.json().catch(() => ({}))) || {}) as Record<
        string,
        unknown
      >;
    } else {
      isNativeForm = true;
      const fd = await req.formData().catch(() => null);
      if (fd) {
        fd.forEach((v, k) => {
          payload[k] = typeof v === "string" ? v : "";
        });
      }
    }

    const action = String(payload.action || "login").trim();

    if (action === "save_global_atajos") {
      const incoming = payload.atajos;
      if (!incoming || typeof incoming !== "object") {
        return NextResponse.json(
          { ok: false, message: "Lista de atajos inválida." },
          { status: 400 }
        );
      }
      const cleanList = Array.isArray(incoming)
        ? incoming
            .filter((item) => item && typeof item === "object")
            .slice(0, 80)
        : [];
      const { payload: customDb } = await getTenantDoc<Record<string, unknown>>(
        tenant,
        "users_custom",
        {}
      );
      const updatedBy = String(
        payload.username || currentSess?.username || "federicod"
      )
        .trim()
        .toLowerCase();
      const prevMeta = (customDb._global_atajos as Record<string, unknown>) || null;
      const prevList =
        prevMeta && Array.isArray(prevMeta.list) ? prevMeta.list : [];
      const seededFromFedericod = Boolean(
        (prevMeta && prevMeta.seededFromFedericod) ||
          updatedBy === "federicod" ||
          payload.hasCustom ||
          !payload.isAutoSync
      );

      // Evitar escrituras redundantes en Supabase si los atajos no cambiaron
      if (
        prevList.length > 0 &&
        JSON.stringify(prevList) === JSON.stringify(cleanList) &&
        Boolean(prevMeta?.seededFromFedericod) === seededFromFedericod
      ) {
        return NextResponse.json({
          ok: true,
          atajos: prevList,
          seededFromFedericod,
          updatedBy: String(prevMeta?.updatedBy || updatedBy),
        });
      }

      customDb._global_atajos = {
        list: cleanList,
        seededFromFedericod,
        updatedBy,
        updatedAt: new Date().toISOString(),
      };
      await putTenantDoc(
        tenant,
        "users_custom",
        customDb,
        updatedBy,
        "save_global_atajos"
      );
      return NextResponse.json({
        ok: true,
        atajos: cleanList,
        seededFromFedericod,
        updatedBy,
      });
    }

    if (action === "update_profile") {
      const username = String(
        payload.username || currentSess?.username || ""
      )
        .trim()
        .toLowerCase();
      const rec = byKey.get(username);
      if (!rec) {
        return NextResponse.json(
          { ok: false, message: "Usuario inválido." },
          { status: 400 }
        );
      }
      const name = String(payload.name ?? rec.name).trim();
      if (!name) {
        return NextResponse.json(
          { ok: false, message: "El Nombre y Apellido es obligatorio." },
          { status: 400 }
        );
      }
      const updated = await upsertTenantUserInDb(tenant, {
        username: rec.username,
        password_hash: rec.password_hash || "",
        plain_compat: rec.plain_compat || "",
        name,
        vendedor: name.toUpperCase(),
        role: normalizeErpRole(rec.role, rec.username),
        branch: String(payload.branch ?? rec.branch).trim() || "Casa Central",
        whatsapp: String(payload.whatsapp ?? rec.whatsapp ?? "").trim(),
        avatar:
          "avatar" in payload
            ? String(payload.avatar || "").trim()
            : rec.avatar || "",
        modules: rec.modules,
        active: rec.active !== false,
        cajaAbierta: rec.cajaAbierta,
        cajaAbiertaAt: rec.cajaAbiertaAt,
        actor: username,
      });

      return NextResponse.json({
        ok: true,
        message: "Datos de perfil actualizados correctamente.",
        user: buildPublicUserProfile(updated, tenant, currentSess?.loginAt),
      });
    }

    if (action === "admin_save_user") {
      const actorRec =
        effectiveActorRecord ||
        (String(payload.actorUsername || "").toLowerCase()
          ? byKey.get(String(payload.actorUsername || "").toLowerCase()) || null
          : null);

      if (!actorRec) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "Sesión expirada o sin permisos para gestionar usuarios. Volvé a iniciar sesión.",
          },
          { status: 401 }
        );
      }

      const prevUserRaw = String(payload.previousUsername || "")
        .trim()
        .replace(/^@+/, "")
        .replace(/[^A-Za-z0-9._@-]/g, "");
      const prevUser = prevUserRaw.toLowerCase();
      const targetUserExact = String(payload.targetUsername || "")
        .trim()
        .replace(/^@+/, "")
        .replace(/[^A-Za-z0-9._@-]/g, "");
      const targetUser = targetUserExact.toLowerCase();

      if (!targetUser || targetUser.length < 3) {
        return NextResponse.json(
          { ok: false, message: "Nombre de usuario (@login) no válido." },
          { status: 400 }
        );
      }

      const existingTarget = byKey.get(prevUser || targetUser) || byKey.get(targetUser) || null;
      const requestedRole = normalizeErpRole(
        payload.role ?? existingTarget?.role ?? "Usuario",
        targetUser
      );

      const perm = assertRoleManagementPermission({
        actorUsername: actorRec.username,
        actorRole: normalizeErpRole(actorRec.role, actorRec.username),
        targetUsername: targetUser,
        targetCurrentRole: existingTarget
          ? normalizeErpRole(existingTarget.role, existingTarget.username)
          : null,
        targetNextRole: requestedRole,
      });

      if (!perm.allowed) {
        return NextResponse.json(
          { ok: false, message: perm.reason || "Operación no autorizada por jerarquía de roles." },
          { status: 403 }
        );
      }

      // Control estricto de límite máximo de usuarios contratados por sistema (aplica al Administrador del comercio al crear un usuario nuevo)
      const maxUsersLimit = getTenantMaxUsersLimit(tenant);
      const currentUsedUsers = countCommerceUsers(byKey);
      const actorIsGeneralAdmin =
        actorRec.username.toLowerCase() === GENERAL_ADMIN_USERNAME;
      if (
        !existingTarget &&
        !actorIsGeneralAdmin &&
        maxUsersLimit > 0 &&
        currentUsedUsers >= maxUsersLimit
      ) {
        return NextResponse.json(
          {
            ok: false,
            limitReached: true,
            maxUsers: maxUsersLimit,
            usedUsersCount: currentUsedUsers,
            message: `Alcanzaste el límite máximo de ${maxUsersLimit} ${maxUsersLimit === 1 ? "usuario" : "usuarios"} contratados para este sistema. Eliminá un usuario existente o contactá a MiniSistema para ampliar el cupo.`,
          },
          { status: 403 }
        );
      }

      const name = String(payload.name ?? existingTarget?.name ?? targetUserExact).trim();
      const newPass = String(payload.pass ?? "");
      if (!existingTarget && newPass.length < 4) {
        return NextResponse.json(
          {
            ok: false,
            message: "Ingresá una contraseña inicial de al menos 4 caracteres.",
          },
          { status: 400 }
        );
      }

      const tenantAllowed = buildTenantAllowedModulesSet(tenant);

      const rawModules = Array.isArray(payload.modules)
        ? payload.modules.map((m) => String(m))
        : existingTarget?.modules || Array.from(tenantAllowed);

      const finalModules =
        targetUser === GENERAL_ADMIN_USERNAME
          ? ALL_ERP_MODULE_KEYS
          : Array.from(
              new Set([
                ...rawModules.filter((m) => tenantAllowed.has(m) && m !== "manual_usuario" && m !== "atajos"),
                "perfil",
              ])
            );

      const nextActive =
        targetUser === GENERAL_ADMIN_USERNAME
          ? true
          : payload.active !== undefined
            ? Boolean(payload.active)
            : existingTarget?.active !== false;

      const finalExactUsername =
        targetUser === GENERAL_ADMIN_USERNAME
          ? GENERAL_ADMIN_USERNAME
          : targetUserExact;

      const saved = await upsertTenantUserInDb(tenant, {
        previousUsername: prevUser,
        username: finalExactUsername,
        password_hash:
          newPass.length >= 4
            ? hashPassword(newPass)
            : existingTarget?.password_hash || "",
        plain_compat:
          newPass.length >= 4 ? newPass : existingTarget?.plain_compat || "",
        name,
        vendedor: name.toUpperCase(),
        role: requestedRole,
        branch:
          String(payload.branch ?? existingTarget?.branch ?? "").trim() ||
          tenant.fantasy_name ||
          "Casa Central",
        whatsapp: String(payload.whatsapp ?? existingTarget?.whatsapp ?? "").trim(),
        avatar:
          "avatar" in payload
            ? String(payload.avatar || "").trim()
            : existingTarget?.avatar || "",
        modules: finalModules,
        active: nextActive,
        cajaAbierta: existingTarget?.cajaAbierta ?? null,
        cajaAbiertaAt: existingTarget?.cajaAbiertaAt ?? null,
        actor: actorRec.username,
      });

      if (prevUser && prevUser !== targetUser && suspMetaDoc[prevUser]) {
        delete suspMetaDoc[prevUser];
      }
      suspMetaDoc[targetUser] = {
        ...(suspMetaDoc[targetUser] || {}),
        exactUsername: finalExactUsername,
      };
      await putTenantDoc(
        tenant,
        "users_suspension_meta",
        suspMetaDoc,
        actorRec.username,
        "save_user_exact_case"
      );
      await bumpUsersCustomRevision(
        tenant,
        actorRec.username,
        targetUser,
        "admin_save_user"
      );

      return NextResponse.json({
        ok: true,
        message: `Usuario @${finalExactUsername} (${saved.role}) guardado por @${actorRec.username}.`,
        user: {
          username: finalExactUsername,
          pass: saved.plain_compat || "",
          name: saved.name,
          vendedor: saved.vendedor,
          role: normalizeErpRole(saved.role, saved.username),
          active: saved.active !== false,
          branch: saved.branch,
          whatsapp: saved.whatsapp || "",
          avatar: saved.avatar || "",
          modules: saved.modules || finalModules,
          cajaAbierta: saved.cajaAbierta ?? null,
          cajaAbiertaAt: saved.cajaAbiertaAt ?? null,
        },
      });
    }

    if (action === "toggle_user_active" || action === "delete_user") {
      const actorRec = effectiveActorRecord;
      if (!actorRec) {
        return NextResponse.json(
          { ok: false, message: "Sin sesión activa." },
          { status: 401 }
        );
      }
      const targetUser = String(payload.targetUsername || payload.username || "")
        .trim()
        .toLowerCase();
      const targetRec = byKey.get(targetUser);
      if (!targetRec) {
        return NextResponse.json(
          { ok: false, message: "Usuario no encontrado." },
          { status: 404 }
        );
      }
      const targetRole = normalizeErpRole(targetRec.role, targetRec.username);
      const perm = assertRoleManagementPermission({
        actorUsername: actorRec.username,
        actorRole: normalizeErpRole(actorRec.role, actorRec.username),
        targetUsername: targetUser,
        targetCurrentRole: targetRole,
        targetNextRole: targetRole,
      });
      if (!perm.allowed) {
        return NextResponse.json(
          { ok: false, message: perm.reason || "No autorizado." },
          { status: 403 }
        );
      }

      if (action === "delete_user") {
        if (targetUser === GENERAL_ADMIN_USERNAME) {
          return NextResponse.json(
            { ok: false, message: "No se puede eliminar al Administrador General (@danielg)." },
            { status: 403 }
          );
        }
        if (targetUser === actorRec.username.toLowerCase()) {
          return NextResponse.json(
            { ok: false, message: "No podés eliminar tu propio usuario mientras estás conectado." },
            { status: 400 }
          );
        }
        await clearActiveUserSession(tenant, targetUser, null);
        await softDeleteTenantUserInDb(tenant, targetUser);
        await bumpUsersCustomRevision(
          tenant,
          actorRec.username,
          targetUser,
          "delete_user"
        );
        byKey.delete(targetUser);
        const maxUsers = getTenantMaxUsersLimit(tenant);
        const usedUsersCount = countCommerceUsers(byKey);
        return NextResponse.json({
          ok: true,
          deletedUsername: targetUser,
          maxUsers,
          usedUsersCount,
          remainingUsers: maxUsers > 0 ? Math.max(0, maxUsers - usedUsersCount) : null,
          message: `Usuario @${targetUser} eliminado correctamente.`,
        });
      }

      const nextActive = Boolean(payload.active);
      if (!nextActive) {
        await clearActiveUserSession(tenant, targetUser, null, "all");
      }
      await upsertTenantUserInDb(tenant, {
        ...targetRec,
        active: nextActive,
        actor: actorRec.username,
      });
      await bumpUsersCustomRevision(
        tenant,
        actorRec.username,
        targetUser,
        "toggle_user_active"
      );
      return NextResponse.json({
        ok: true,
        active: nextActive,
        message: nextActive
          ? `Usuario @${targetUser} habilitado.`
          : `Usuario @${targetUser} deshabilitado.`,
      });
    }

    if (action === "restore_session") {
      const username = String(payload.username || "").trim().toLowerCase();
      const rec = byKey.get(username);
      if (!rec || (rec.active === false && username !== GENERAL_ADMIN_USERNAME)) {
        return NextResponse.json(
          { ok: false, message: "Usuario inválido o deshabilitado." },
          { status: 401 }
        );
      }
      // Si había cookie válida, refrescar; si no, requerir login salvo sesión activa
      if (!currentSess || currentSess.username.toLowerCase() !== username) {
        return NextResponse.json(
          { ok: false, message: "Sesión expirada. Ingresá nuevamente." },
          { status: 401 }
        );
      }
      if (currentSess.sid) {
        const sessChannel = resolveSessionDeviceChannel(
          req,
          currentSess,
          payload.deviceChannel
        );
        const active = await getActiveUserSession(tenant, rec.username, sessChannel);
        if (active.sessionId && active.sessionId !== currentSess.sid) {
          const kickedMsg =
            sessChannel === "mobile"
              ? "Tu sesión se cerró porque este usuario inició sesión desde otro dispositivo móvil."
              : "Tu sesión se cerró porque este usuario inició sesión desde otra PC o navegador.";
          const kickedRes = NextResponse.json(
            {
              ok: false,
              sessionReplaced: true,
              message: kickedMsg,
            },
            { status: 401 }
          );
          kickedRes.cookies.set(getErpCookieName(tenant.slug), "", {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
            maxAge: 0,
          });
          return kickedRes;
        }
      }
      const profile = buildPublicUserProfile(
        rec,
        tenant,
        String(payload.loginAt || currentSess.loginAt || new Date().toISOString()),
        currentSess.sid
      );
      return NextResponse.json({ ok: true, user: profile });
    }

    if (action === "set_active_caja") {
      const username = String(
        payload.username || currentSess?.username || ""
      )
        .trim()
        .toLowerCase();
      const cajaId =
        payload.cajaId && String(payload.cajaId).trim() !== ""
          ? String(payload.cajaId).trim()
          : null;
      const closedCajaId =
        payload.closedCajaId && String(payload.closedCajaId).trim() !== ""
          ? String(payload.closedCajaId).trim()
          : null;

      // Si se cierra una caja o un nuevo usuario toma una caja, liberar a cualquier otro usuario que la tuviera asignada
      for (const [otherKey, otherRec] of byKey.entries()) {
        if (otherKey === username) continue;
        if (
          (closedCajaId && otherRec.cajaAbierta === closedCajaId) ||
          (cajaId && otherRec.cajaAbierta === cajaId)
        ) {
          await upsertTenantUserInDb(tenant, {
            ...otherRec,
            cajaAbierta: null,
            cajaAbiertaAt: null,
            actor: username || "sistema",
          });
        }
      }

      const rec = username ? byKey.get(username) : null;
      if (!rec) {
        if (closedCajaId) {
          return NextResponse.json({ ok: true, closedCajaId, cajaAbierta: null });
        }
        return NextResponse.json(
          { ok: false, message: "Usuario inválido." },
          { status: 400 }
        );
      }

      await upsertTenantUserInDb(tenant, {
        ...rec,
        whatsapp:
          rec.whatsapp && String(rec.whatsapp).trim() !== ""
            ? rec.whatsapp
            : payload.whatsapp
              ? String(payload.whatsapp).trim()
              : "",
        cajaAbierta: cajaId,
        cajaAbiertaAt: cajaId ? new Date().toISOString() : null,
        actor: username,
      });
      return NextResponse.json({ ok: true, username, cajaAbierta: cajaId });
    }

    if (action === "change_password") {
      const username = String(
        payload.username || currentSess?.username || ""
      )
        .trim()
        .toLowerCase();
      const rec = byKey.get(username);
      const currentPassword = String(payload.currentPassword || "");
      const newPassword = String(payload.newPassword || "");
      if (!rec) {
        return NextResponse.json(
          { ok: false, message: "Usuario inválido." },
          { status: 400 }
        );
      }
      if (!verifyErpUserPassword(currentPassword, rec)) {
        return NextResponse.json(
          { ok: false, message: "La contraseña actual ingresada es incorrecta." },
          { status: 401 }
        );
      }
      if (newPassword.length < 4) {
        return NextResponse.json(
          {
            ok: false,
            message: "La nueva contraseña debe tener al menos 4 caracteres.",
          },
          { status: 400 }
        );
      }
      await upsertTenantUserInDb(tenant, {
        ...rec,
        password_hash: hashPassword(newPassword),
        plain_compat: newPassword,
        actor: username,
      });
      return NextResponse.json({
        ok: true,
        message: "Contraseña actualizada correctamente.",
      });
    }

    // Default POST action: LOGIN (Usuario y Contraseña distinguen mayúsculas de minúsculas)
    const typedUsername = String(payload.username || "")
      .trim()
      .replace(/^@+/, "");
    const username = typedUsername.toLowerCase();
    const password = String(payload.password || "");

    if (!typedUsername || !password) {
      return NextResponse.json(
        { ok: false, message: "Por favor ingresá tu usuario y contraseña." },
        { status: 400 }
      );
    }

    const rec = byKey.get(username);
    if (
      !rec ||
      typedUsername !== rec.username ||
      !verifyErpUserPassword(password, rec)
    ) {
      return NextResponse.json(
        {
          ok: false,
          message:
            "Usuario o contraseña incorrectos. Verificá las mayúsculas, minúsculas y números.",
        },
        { status: 401 }
      );
    }

    if (rec.active === false && username !== GENERAL_ADMIN_USERNAME) {
      const { payload: suspDb } = await getTenantDoc<
        Record<string, { reason?: string; note?: string }>
      >(tenant, "users_suspension_meta", {});
      const suspInfo = suspDb[username];
      const msg =
        suspInfo?.reason === "falta_pago"
          ? "Tu usuario se encuentra deshabilitado transitoriamente por falta de pago. Contactate con Administración para regularizar el abono."
          : "Tu usuario aún no está habilitado o fue suspendido. Consultá con el Administrador.";
      return NextResponse.json({ ok: false, message: msg }, { status: 403 });
    }

    if (
      (tenant.status === "suspended" ||
        tenant.status === "cancelled" ||
        isTrialExpired) &&
      username !== GENERAL_ADMIN_USERNAME
    ) {
      const loginBlockMsg =
        activeTrial?.status === "cancelled_baja"
          ? "El período de prueba y los 10 días posteriores sin confirmación finalizaron (demo dada de baja automáticamente). Contactate con MiniSistema."
          : isTrialExpired
            ? `El período de prueba de ${activeTrial?.trialHours || 72} horas ha finalizado. Contactate con MiniSistema para confirmar la habilitación del Plan o solicitar una extensión.`
            : "El sistema de este comercio se encuentra suspendido. Contactate con MiniSistema.";
      return NextResponse.json(
        {
          ok: false,
          trialExpired: isTrialExpired,
          message: loginBlockMsg,
        },
        { status: 403 }
      );
    }

    const loginAt = new Date().toISOString();
    const sid = crypto.randomUUID();
    const deviceChannel = detectErpDeviceChannel(req, payload.deviceChannel);
    await setActiveUserSession(
      tenant,
      rec.username,
      sid,
      req.headers.get("user-agent") || "",
      deviceChannel
    );
    const profile = buildPublicUserProfile(rec, tenant, loginAt, sid);
    const sessionToken = signErpSession({
      tenantSlug: tenant.slug,
      username: rec.username,
      role: profile.role,
      loginAt,
      sid,
      deviceChannel,
    });

    if (isNativeForm) {
      const storageKey = `ms_${tenant.slug}_erp_active_admin_v1`;
      const html = `<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="0; url=../"><title>Ingresando a ${tenant.fantasy_name}...</title></head><body><script>try{var _u=JSON.stringify(${JSON.stringify(profile)});sessionStorage.setItem(${JSON.stringify(storageKey)},_u);localStorage.setItem(${JSON.stringify(storageKey)},_u);}catch(e){}window.location.replace("../");</script></body></html>`;
      const htmlRes = new NextResponse(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
      htmlRes.cookies.set(getErpCookieName(tenant.slug), sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
      return htmlRes;
    }

    const res = NextResponse.json({
      ok: true,
      user: profile,
    });
    res.cookies.set(getErpCookieName(tenant.slug), sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  }

  return NextResponse.json(
    { ok: false, message: "Método no permitido" },
    { status: 405 }
  );
}
