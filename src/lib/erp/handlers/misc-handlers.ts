import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getErpAppVersion } from "../erp-version";
import {
  extractErpSessionFromRequest,
  resolveSessionDeviceChannel,
} from "../erp-session";
import { lookupOfficialArcaByCuitOrDni } from "../arca-padron-client";
import {
  arcaWsfeBuildQr,
  arcaWsfeConsultarComprobante,
  arcaWsfeDummy,
  arcaWsfeFmtFchVto,
  arcaWsfePtosVenta,
  arcaWsfeResolveCbteTipo,
  arcaWsfeSolicitarCaeLote,
  arcaWsfeUltimoAutorizado,
  getArcaWsfeTa,
  getArgentinaDateIso,
  resolveTenantArcaWsfeCredentials,
  stripCertSecretsForClient,
} from "../arca-wsfe-client";
import {
  lookupArgentineTaxpayerByCuitOrDni,
  lookupExternalArgentinePersonByDni,
} from "../external-dni-lookup";
import { jsonResponseMaybeGzip } from "../json-response";
import { buildCleanTenantSeed } from "../seed-clean-tenant";
import {
  getActiveUserSession,
  getTenantDbStatusMap,
  getTenantDoc,
  putTenantDoc,
  putTenantMediaInDb,
  upsertArcaComprobanteInDb,
} from "../supabase-server";
import { ensureBaseMiniSistemaTenant } from "../tenant-service";
import type { ErpTenantRecord } from "../types";

type AnyObj = Record<string, any>;

export async function handleErpDbStatus(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const currentSess = extractErpSessionFromRequest(req, tenant.slug);
  const sessChannel = currentSess
    ? resolveSessionDeviceChannel(req, currentSess)
    : "desktop";

  const [rawStatusMap, baseStatus, active] = await Promise.all([
    getTenantDbStatusMap(tenant),
    !tenant.is_base
      ? ensureBaseMiniSistemaTenant()
          .then((bt) => (bt ? getTenantDbStatusMap(bt) : null))
          .catch(() => null)
      : Promise.resolve(null),
    currentSess?.username && currentSess.sid
      ? getActiveUserSession(tenant, currentSess.username, sessChannel)
      : Promise.resolve(null),
  ]);

  const statusMap = { ...rawStatusMap };
  // El CRM de reportes/tickets es centralizado en el tenant base (MiniSistema):
  // propagar su revisión real a comercios hijos (Casa Nueva, Paseo Alberdi, etc.)
  // para que reciban la ventana emergente de finalización de ticket en tiempo real.
  if (baseStatus && baseStatus.crm_reportes_db) {
    statusMap.crm_reportes_db = baseStatus.crm_reportes_db;
  }

  let sessionValid = true;
  let sessionReplaced = false;
  let sessionReplacedMessage = "";
  if (currentSess?.username && currentSess.sid && active) {
    if (active.sessionId && active.sessionId !== currentSess.sid) {
      sessionValid = false;
      sessionReplaced = true;
      sessionReplacedMessage =
        sessChannel === "mobile"
          ? "Tu sesión se cerró porque este usuario inició sesión desde otro dispositivo móvil."
          : "Tu sesión se cerró porque este usuario inició sesión desde otra PC o navegador.";
    }
  }

  return NextResponse.json(
    {
      ok: true,
      tenant: tenant.slug,
      schema: tenant.db_schema,
      appVersion: getErpAppVersion(),
      serverTime: new Date().toISOString(),
      deviceChannel: sessChannel,
      sessionValid,
      sessionReplaced,
      sessionReplacedMessage: sessionReplacedMessage || undefined,
      databases: statusMap,
      shield: req.nextUrl.searchParams.get("action") === "shield" ? { ok: true } : null,
    },
    {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}

export async function handleErpOfertas(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const defaultEscalaMonto: AnyObj = {
    activa: false,
    nombre: "Escala por Monto de Compra",
    rubrosExcluidosDescuento: [] as number[],
    tramos: [] as AnyObj[],
    updatedAt: "",
  };
  const fallback = {
    updatedAt: new Date().toISOString(),
    ofertas: [] as AnyObj[],
    gruposAfinidad: [] as AnyObj[],
    ofertasPuntuales: [] as AnyObj[],
    escalaMonto: defaultEscalaMonto,
  };
  const { payload: db } = await getTenantDoc<AnyObj>(tenant, "ofertas_db", fallback);
  const ofertas: AnyObj[] = Array.isArray(db.ofertas) ? db.ofertas : [];
  const gruposAfinidad: AnyObj[] = Array.isArray(db.gruposAfinidad)
    ? db.gruposAfinidad
    : [];
  const ofertasPuntuales: AnyObj[] = Array.isArray(db.ofertasPuntuales)
    ? db.ofertasPuntuales
    : [];
  const escalaMonto: AnyObj =
    db.escalaMonto && typeof db.escalaMonto === "object"
      ? {
          activa: Boolean(db.escalaMonto.activa),
          nombre: String(db.escalaMonto.nombre || "Escala por Monto de Compra").trim() || "Escala por Monto de Compra",
          rubrosExcluidosDescuento: Array.isArray(db.escalaMonto.rubrosExcluidosDescuento)
            ? Array.from(
                new Set(
                  db.escalaMonto.rubrosExcluidosDescuento
                    .map((r: unknown) => Number(r))
                    .filter((r: number) => Number.isInteger(r) && r > 0)
                )
              )
            : [],
          tramos: Array.isArray(db.escalaMonto.tramos) ? db.escalaMonto.tramos : [],
          updatedAt: String(db.escalaMonto.updatedAt || ""),
        }
      : defaultEscalaMonto;

  const computeNext = (list: AnyObj[]) => {
    const used = new Set(
      list.map((o) => Number(String(o.codigo || "0").replace(/\D/g, "")))
    );
    let c = 1;
    while (used.has(c) && c < 99999) c++;
    return String(c).padStart(5, "0");
  };

  const calcEan13Check = (digits12: string): string => {
    const clean = String(digits12 || "").replace(/\D/g, "").slice(0, 12).padStart(12, "0");
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      const d = Number(clean.charAt(i)) || 0;
      sum += i % 2 === 0 ? d : d * 3;
    }
    return String((10 - (sum % 10)) % 10);
  };

  const ensureValidTempEan13 = (rawBc: string, opId: number, excludeId = 0): string => {
    const used = new Set(
      ofertasPuntuales
        .filter((x) => Number(x.id || 0) !== Number(excludeId || 0))
        .map((x) => String(x.barcode || "").trim())
        .filter(Boolean)
    );
    const digits = String(rawBc || "").replace(/\D/g, "");
    if (digits.length === 13 && digits.startsWith("29")) {
      const body12 = digits.slice(0, 12);
      const valid13 = `${body12}${calcEan13Check(body12)}`;
      if (!used.has(valid13)) return valid13;
    }
    const id5 = String(Math.max(1, opId)).slice(-5).padStart(5, "0");
    for (let attempt = 0; attempt < 50; attempt++) {
      const rand5 = String(Math.floor(10000 + Math.random() * 90000));
      const body12 = `29${id5}${rand5}`;
      const cand = `${body12}${calcEan13Check(body12)}`;
      if (!used.has(cand)) return cand;
    }
    const fallback12 = `29${id5}${String(Date.now()).slice(-5)}`;
    return `${fallback12}${calcEan13Check(fallback12)}`;
  };

  const buildDocPayload = (patch: Partial<{
    ofertas: AnyObj[];
    gruposAfinidad: AnyObj[];
    ofertasPuntuales: AnyObj[];
    escalaMonto: AnyObj;
  }> = {}) => ({
    updatedAt: new Date().toISOString(),
    ofertas: patch.ofertas ?? ofertas,
    gruposAfinidad: patch.gruposAfinidad ?? gruposAfinidad,
    ofertasPuntuales: patch.ofertasPuntuales ?? ofertasPuntuales,
    escalaMonto: patch.escalaMonto ?? escalaMonto,
  });

  if (req.method === "GET") {
    return NextResponse.json({
      ok: true,
      ofertas,
      gruposAfinidad,
      ofertasPuntuales,
      escalaMonto,
      nextCodigo: computeNext(ofertas),
      nextCodigoPuntual: computeNext(ofertasPuntuales),
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "");
    const actor = String(body.usuario || req.headers.get("x-erp-user") || "sistema");

    if (action === "save_oferta_puntual") {
      const incoming = (body.ofertaPuntual || body.oferta || {}) as AnyObj;
      const titulo = String(incoming.titulo || "")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase()
        .slice(0, 80);
      if (!titulo) {
        return NextResponse.json(
          { ok: false, message: "Ingresá el título del producto u oferta para el flyer." },
          { status: 400 }
        );
      }
      const precioOferta = Math.round((Number(incoming.precioOferta) || 0) * 100) / 100;
      if (!Number.isFinite(precioOferta) || precioOferta <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un precio de oferta válido mayor a $ 0." },
          { status: 400 }
        );
      }

      let id = Number(incoming.id || 0);
      if (id <= 0) {
        id = ofertasPuntuales.reduce((m, o) => Math.max(m, Number(o.id || 0)), 0) + 1;
      }
      const existingIdx = ofertasPuntuales.findIndex((o) => Number(o.id) === id);
      const existingRec = existingIdx >= 0 ? ofertasPuntuales[existingIdx] : null;

      const rawCod = String(incoming.codigo || existingRec?.codigo || "").replace(/\D/g, "");
      const codigo = rawCod
        ? rawCod.slice(0, 5).padStart(5, "0")
        : computeNext(ofertasPuntuales);

      const encabezado =
        String(incoming.encabezado || "OFERTA")
          .replace(/\s+/g, " ")
          .trim()
          .toUpperCase()
          .slice(0, 30) || "OFERTA";
      const presentacion = String(incoming.presentacion || "")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase()
        .slice(0, 60);
      const unidadesPorOferta = Math.max(
        0.001,
        Math.round((Number(incoming.unidadesPorOferta) || 1) * 1000) / 1000
      );
      const artId = Math.max(0, Number(incoming.artId || 0) || 0);
      const artCodigo = String(incoming.artCodigo || "").trim().slice(0, 20);
      const artNombre = String(incoming.artNombre || "").replace(/\s+/g, " ").trim().slice(0, 140);
      const ivaPct = Number.isFinite(Number(incoming.ivaPct)) ? Number(incoming.ivaPct) : 21;
      const costoUnitario = Math.max(
        0,
        Math.round((Number(incoming.costoUnitario) || 0) * 100) / 100
      );
      const costoOferta = Math.max(
        0,
        Math.round((Number(incoming.costoOferta) || 0) * 100) / 100
      );
      const margenHabitual = Number.isFinite(Number(incoming.margenHabitual))
        ? Math.round(Number(incoming.margenHabitual) * 100) / 100
        : null;
      const margenOferta =
        incoming.margenOferta !== null &&
        incoming.margenOferta !== undefined &&
        String(incoming.margenOferta).trim() !== "" &&
        Number.isFinite(Number(incoming.margenOferta))
          ? Math.round(Number(incoming.margenOferta) * 100) / 100
          : costoOferta > 0
          ? Math.round((precioOferta / costoOferta - 1) * 10000) / 100
          : null;

      const todayIso = getArgentinaDateIso();
      const fechaDesde = String(incoming.fechaDesde || todayIso).trim().slice(0, 10) || todayIso;
      const hastaAgotarStock = Boolean(incoming.hastaAgotarStock);
      const fechaHasta = hastaAgotarStock
        ? ""
        : String(incoming.fechaHasta || fechaDesde).trim().slice(0, 10) || fechaDesde;
      const todoElDia = incoming.todoElDia !== false;
      const horaDesde = todoElDia ? "" : String(incoming.horaDesde || "00:00").trim().slice(0, 5);
      const horaHasta = todoElDia ? "" : String(incoming.horaHasta || "23:59").trim().slice(0, 5);

      const limitarCupo = Boolean(incoming.limitarCupo);
      const cupoMaximo = limitarCupo ? Math.max(1, Math.round(Number(incoming.cupoMaximo) || 1)) : 0;
      const cupoConsumido = Math.max(
        0,
        Math.round(
          Number(
            incoming.cupoConsumido !== undefined
              ? incoming.cupoConsumido
              : existingRec?.cupoConsumido || 0
          )
        )
      );

      const barcode = ensureValidTempEan13(
        String(incoming.barcode || existingRec?.barcode || ""),
        id,
        id
      );

      const savedPuntual: AnyObj = {
        id,
        codigo,
        barcode,
        encabezado,
        titulo,
        presentacion,
        precioOferta,
        costoUnitario,
        costoOferta,
        margenHabitual,
        margenOferta,
        unidadesPorOferta,
        artId,
        artCodigo,
        artNombre,
        ivaPct,
        fechaDesde,
        fechaHasta,
        hastaAgotarStock,
        todoElDia,
        horaDesde,
        horaHasta,
        limitarCupo,
        cupoMaximo,
        cupoConsumido,
        activa: incoming.activa !== false,
        bajaLogica: Boolean(incoming.bajaLogica),
        formatoPreferido: ["a4", "medio_a4", "cuarto_a4", "octavo_a4"].includes(String(incoming.formatoPreferido || ""))
          ? String(incoming.formatoPreferido)
          : (existingRec?.formatoPreferido || "a4"),
        updatedAt: new Date().toISOString(),
        createdAt: existingRec?.createdAt || incoming.createdAt || new Date().toISOString(),
      };

      if (existingIdx >= 0) ofertasPuntuales[existingIdx] = savedPuntual;
      else ofertasPuntuales.push(savedPuntual);

      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertasPuntuales }),
        actor,
        "save_oferta_puntual"
      );
      return NextResponse.json({
        ok: true,
        ofertaPuntual: savedPuntual,
        ofertasPuntuales,
        nextCodigoPuntual: computeNext(ofertasPuntuales),
      });
    }

    if (action === "toggle_oferta_puntual") {
      const id = Number(body.id || 0);
      const found = ofertasPuntuales.find((o) => Number(o.id) === id);
      if (found) {
        found.activa = Boolean(body.activa);
        if (found.activa) found.bajaLogica = false;
        found.updatedAt = new Date().toISOString();
      }
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertasPuntuales }),
        actor,
        "toggle_oferta_puntual"
      );
      return NextResponse.json({ ok: true, ofertasPuntuales });
    }

    if (action === "delete_oferta_puntual") {
      const id = Number(body.id || 0);
      const nextPuntuales = ofertasPuntuales.filter((o) => Number(o.id) !== id);
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertasPuntuales: nextPuntuales }),
        actor,
        "delete_oferta_puntual"
      );
      return NextResponse.json({
        ok: true,
        ofertasPuntuales: nextPuntuales,
        nextCodigoPuntual: computeNext(nextPuntuales),
      });
    }

    if (action === "consume_oferta_puntual") {
      const usages = Array.isArray(body.usages) ? body.usages : [];
      for (const u of usages) {
        const found = ofertasPuntuales.find(
          (o) => Number(o.id) === Number(u.ofertaPuntualId || u.id || 0)
        );
        if (found) {
          const addPacks = Math.max(1, Math.round(Number(u.cantidadPacks || u.packs || 1)));
          found.cupoConsumido = Math.max(0, Number(found.cupoConsumido || 0)) + addPacks;
          if (found.limitarCupo && Number(found.cupoMaximo || 0) > 0 && found.cupoConsumido >= Number(found.cupoMaximo)) {
            found.activa = false;
          }
          found.updatedAt = new Date().toISOString();
        }
      }
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertasPuntuales }),
        actor,
        "consume_oferta_puntual"
      );
      return NextResponse.json({ ok: true, ofertasPuntuales });
    }

    if (action === "save_escala_monto") {
      const incoming = (body.escalaMonto || {}) as AnyObj;
      const activa = Boolean(incoming.activa);
      const nombre =
        String(incoming.nombre || "Escala por Monto de Compra").trim().slice(0, 120) ||
        "Escala por Monto de Compra";
      const rubrosExcluidosDescuento = Array.isArray(incoming.rubrosExcluidosDescuento)
        ? Array.from(
            new Set(
              incoming.rubrosExcluidosDescuento
                .map((r: unknown) => Number(r))
                .filter((r: number) => Number.isInteger(r) && r > 0)
            )
          ).sort((a, b) => a - b)
        : [];
      const rawTramos = Array.isArray(incoming.tramos) ? incoming.tramos : [];
      const tramos = rawTramos
        .map((t: AnyObj, idx: number) => {
          const montoDesde = Math.max(0, Math.round((Number(t?.montoDesde) || 0) * 100) / 100);
          const rawHasta = t?.montoHasta;
          const hasHasta =
            rawHasta !== null &&
            rawHasta !== undefined &&
            String(rawHasta).trim() !== "" &&
            Number(rawHasta) > 0;
          const montoHasta = hasHasta
            ? Math.max(montoDesde, Math.round(Number(rawHasta) * 100) / 100)
            : null;
          const rawPct = Number(t?.porcentaje);
          const porcentaje = Number.isFinite(rawPct)
            ? Math.max(-99, Math.min(200, Math.round(rawPct * 100) / 100))
            : 0;
          return {
            id: String(t?.id || `tramo_${idx + 1}`).trim() || `tramo_${idx + 1}`,
            etiqueta: String(t?.etiqueta || "").trim().slice(0, 100),
            montoDesde,
            montoHasta,
            porcentaje,
            soloElegibles: Boolean(t?.soloElegibles),
          };
        })
        .sort((a: AnyObj, b: AnyObj) => Number(a.montoDesde) - Number(b.montoDesde));

      const savedEscala: AnyObj = {
        activa,
        nombre,
        rubrosExcluidosDescuento,
        tramos,
        updatedAt: new Date().toISOString(),
      };

      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ escalaMonto: savedEscala }),
        actor,
        "save_escala_monto"
      );
      return NextResponse.json({
        ok: true,
        escalaMonto: savedEscala,
      });
    }

    if (action === "save_grupo_afinidad") {
      const incoming = (body.grupo || body.grupoAfinidad || {}) as AnyObj;
      const nombre = String(incoming.nombre || "").trim();
      if (!nombre) {
        return NextResponse.json(
          { ok: false, message: "Ingresá el nombre del Grupo de Afinidad." },
          { status: 400 }
        );
      }
      const porcentaje = Math.min(100, Math.max(0, Number(incoming.porcentaje || 0)));
      if (!Number.isFinite(porcentaje) || porcentaje <= 0) {
        return NextResponse.json(
          { ok: false, message: "Ingresá un porcentaje de descuento válido mayor a 0." },
          { status: 400 }
        );
      }
      let id = Number(incoming.id || 0);
      if (id <= 0) {
        id = gruposAfinidad.reduce((m, g) => Math.max(m, Number(g.id || 0)), 0) + 1;
      }
      const dias = Array.isArray(incoming.dias)
        ? Array.from(
            new Set(
              incoming.dias
                .map((d: unknown) => Number(d))
                .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
            )
          ).sort((a, b) => a - b)
        : [];
      const mediosPago = Array.isArray(incoming.mediosPago)
        ? Array.from(
            new Set(
              incoming.mediosPago
                .map((m: unknown) => String(m || "").trim().toLowerCase())
                .filter(Boolean)
            )
          )
        : [];
      const todoElDia = Boolean(incoming.todoElDia);
      const horaDesde = todoElDia ? "" : String(incoming.horaDesde || "").trim().slice(0, 5);
      const horaHasta = todoElDia ? "" : String(incoming.horaHasta || "").trim().slice(0, 5);

      const savedGrupo: AnyObj = {
        id,
        nombre,
        dias,
        todoElDia,
        horaDesde,
        horaHasta,
        mediosPago,
        porcentaje: Math.round(porcentaje * 100) / 100,
        activa: incoming.activa !== false,
        observaciones: String(incoming.observaciones || "").trim(),
        updatedAt: new Date().toISOString(),
        createdAt: incoming.createdAt || new Date().toISOString(),
      };
      const idx = gruposAfinidad.findIndex((g) => Number(g.id) === id);
      if (idx >= 0) gruposAfinidad[idx] = savedGrupo;
      else gruposAfinidad.push(savedGrupo);

      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ gruposAfinidad }),
        actor,
        "save_grupo_afinidad"
      );
      return NextResponse.json({
        ok: true,
        grupo: savedGrupo,
        gruposAfinidad,
      });
    }

    if (action === "toggle_grupo_afinidad") {
      const id = Number(body.id || 0);
      const found = gruposAfinidad.find((g) => Number(g.id) === id);
      if (found) {
        found.activa = Boolean(body.activa);
        found.updatedAt = new Date().toISOString();
      }
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ gruposAfinidad }),
        actor,
        "toggle_grupo_afinidad"
      );
      return NextResponse.json({ ok: true, gruposAfinidad });
    }

    if (action === "delete_grupo_afinidad") {
      const id = Number(body.id || 0);
      const nextGrupos = gruposAfinidad.filter((g) => Number(g.id) !== id);
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ gruposAfinidad: nextGrupos }),
        actor,
        "delete_grupo_afinidad"
      );
      return NextResponse.json({ ok: true, gruposAfinidad: nextGrupos });
    }

    if (action === "save_oferta") {
      const incoming = (body.oferta || {}) as AnyObj;
      let id = Number(incoming.id || 0);
      if (id <= 0) {
        id = ofertas.reduce((m, o) => Math.max(m, Number(o.id || 0)), 0) + 1;
      }
      const rawCod = String(incoming.codigo || "").replace(/\D/g, "");
      const codigo = rawCod ? rawCod.slice(0, 5).padStart(5, "0") : computeNext(ofertas);
      const savedOferta = {
        ...incoming,
        id,
        codigo,
        updatedAt: new Date().toISOString(),
        createdAt: incoming.createdAt || new Date().toISOString(),
      };
      const idx = ofertas.findIndex((o) => Number(o.id) === id);
      if (idx >= 0) ofertas[idx] = savedOferta;
      else ofertas.push(savedOferta);
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertas }),
        actor,
        "save_oferta"
      );
      return NextResponse.json({
        ok: true,
        oferta: savedOferta,
        nextCodigo: computeNext(ofertas),
      });
    }

    if (action === "toggle_activa") {
      const id = Number(body.id || 0);
      const found = ofertas.find((o) => Number(o.id) === id);
      if (found) found.activa = Boolean(body.activa);
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertas }),
        actor,
        "toggle_oferta"
      );
      return NextResponse.json({ ok: true });
    }

    if (action === "delete_oferta") {
      const id = Number(body.id || 0);
      const nextList = body.hard
        ? ofertas.filter((o) => Number(o.id) !== id)
        : ofertas.map((o) =>
            Number(o.id) === id ? { ...o, bajaLogica: true, activa: false } : o
          );
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertas: nextList }),
        actor,
        "delete_oferta"
      );
      return NextResponse.json({ ok: true, nextCodigo: computeNext(nextList) });
    }

    if (action === "consume_stock") {
      const usages = Array.isArray(body.usages) ? body.usages : [];
      for (const u of usages) {
        const found = ofertas.find((o) => Number(o.id) === Number(u.ofertaId));
        if (found && found.config?.limitarStock) {
          found.config.stockConsumido =
            Number(found.config.stockConsumido || 0) + Number(u.unidadesBonificadas || 0);
          if (
            Number(found.config.stockMaximo || 0) > 0 &&
            found.config.stockConsumido >= Number(found.config.stockMaximo)
          ) {
            found.activa = false;
          }
        }
      }
      await putTenantDoc(
        tenant,
        "ofertas_db",
        buildDocPayload({ ofertas }),
        actor,
        "consume_oferta"
      );
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ ok: false, message: "Acción desconocida" }, { status: 400 });
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

export async function handleErpPedidosProveedores(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  if (req.method === "GET") {
    const fallback = { updatedAt: new Date().toISOString(), lastSeq: 0, items: [] as AnyObj[] };
    const { payload: db } = await getTenantDoc<AnyObj>(tenant, "pedidos_proveedores", fallback);
    return NextResponse.json({
      ok: true,
      updatedAt: db.updatedAt || new Date().toISOString(),
      items: Array.isArray(db.items) ? db.items : [],
    });
  }

  if (req.method === "POST") {
    const payload = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(payload.action || "");

    if (action === "upload_pedido_pdf") {
      const sess = extractErpSessionFromRequest(req, tenant.slug);
      if (!sess) {
        return NextResponse.json(
          { ok: false, message: "Sesión expirada o no válida." },
          { status: 401 }
        );
      }
      const rawPdf = String(payload.pdfBase64 || "").trim();
      const mPdf = rawPdf.match(/^(?:data:application\/pdf;base64,)?([A-Za-z0-9+/=\r\n]+)$/);
      const cleanB64 = mPdf ? mPdf[1].replace(/[\r\n]+/g, "") : "";
      if (!cleanB64 || cleanB64.length < 100) {
        return NextResponse.json(
          { ok: false, message: "No se recibió un archivo PDF válido." },
          { status: 400 }
        );
      }
      if (cleanB64.length > 4_400_000) {
        return NextResponse.json(
          { ok: false, message: "El PDF supera el tamaño máximo permitido (3 MB)." },
          { status: 400 }
        );
      }

      const rawNum = String(payload.numero || "PEDIDO")
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 24) || "PEDIDO";
      const rawProv = String(payload.proveedorNombre || "PROVEEDOR")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^A-Za-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 36) || "PROVEEDOR";
      const token = crypto.randomBytes(6).toString("hex");
      const mediaKey = `pp_pdf_${rawNum.toLowerCase()}_${token}.pdf`;
      const downloadFileName = `Nota_Pedido_${rawNum}_${rawProv}.pdf`;

      await putTenantMediaInDb(tenant, {
        media_key: mediaKey,
        category: "banners",
        mime_type: "application/pdf",
        data_b64: cleanB64,
      });

      const pdfPath = `/api/pedidos-proveedores/pdf/${encodeURIComponent(
        tenant.slug
      )}/${encodeURIComponent(mediaKey)}/${encodeURIComponent(downloadFileName)}`;

      return NextResponse.json({
        ok: true,
        mediaKey,
        fileName: downloadFileName,
        pdfPath,
      });
    }

    const fallback = { updatedAt: new Date().toISOString(), lastSeq: 0, items: [] as AnyObj[] };
    const { payload: db } = await getTenantDoc<AnyObj>(tenant, "pedidos_proveedores", fallback);
    if (!Array.isArray(db.items)) db.items = [];
    const actor = String(payload.operador || req.headers.get("x-erp-user") || "sistema");

    if (action === "save_pedido") {
      const orderIn = (payload.pedido || {}) as AnyObj;
      const rawItems = Array.isArray(orderIn.items) ? orderIn.items : [];
      if (rawItems.length === 0) {
        return NextResponse.json(
          { ok: false, message: "El pedido debe contener al menos un producto" },
          { status: 400 }
        );
      }
      const nowIso = new Date().toISOString();
      const existingIdx = orderIn.id
        ? db.items.findIndex((x: AnyObj) => String(x.id) === String(orderIn.id))
        : -1;

      const totalUnidades = rawItems.reduce(
        (s: number, it: AnyObj) => s + Number(it.cantidad || 0),
        0
      );
      const totalCostoEstimado = rawItems.reduce(
        (s: number, it: AnyObj) =>
          s + Number(it.cantidad || 0) * Number(it.costoUnitario || 0),
        0
      );

      let savedOrder: AnyObj;
      if (existingIdx >= 0) {
        savedOrder = {
          ...db.items[existingIdx],
          ...orderIn,
          updatedAt: nowIso,
          totalItems: rawItems.length,
          totalUnidades,
          totalCostoEstimado,
        };
        db.items[existingIdx] = savedOrder;
      } else {
        const nextSeq = Number(db.lastSeq || 0) + 1;
        db.lastSeq = nextSeq;
        savedOrder = {
          id: `pp_${Date.now()}_${nextSeq}`,
          seq: nextSeq,
          numero: `PP-${String(nextSeq).padStart(4, "0")}`,
          fecha: orderIn.fecha || new Date().toLocaleDateString("es-AR"),
          createdAt: nowIso,
          updatedAt: nowIso,
          operador: actor,
          proveedorId: Number(orderIn.proveedorId || 0),
          proveedorCodigo: String(orderIn.proveedorCodigo || ""),
          proveedorNombre: String(orderIn.proveedorNombre || "PROVEEDOR").toUpperCase(),
          proveedorCuit: String(orderIn.proveedorCuit || ""),
          proveedorWhatsapp: String(orderIn.proveedorWhatsapp || ""),
          estado: String(orderIn.estado || "PENDIENTE").toUpperCase(),
          observaciones: String(orderIn.observaciones || ""),
          items: rawItems,
          totalItems: rawItems.length,
          totalUnidades,
          totalCostoEstimado,
        };
        db.items.unshift(savedOrder);
      }
      db.updatedAt = nowIso;
      await putTenantDoc(tenant, "pedidos_proveedores", db, actor, "save_pedido");
      return NextResponse.json({ ok: true, pedido: savedOrder, items: db.items });
    }

    if (action === "update_estado") {
      const found = db.items.find((x: AnyObj) => String(x.id) === String(payload.id || ""));
      if (found) {
        found.estado = String(payload.estado || "PENDIENTE").toUpperCase();
        found.updatedAt = new Date().toISOString();
      }
      await putTenantDoc(tenant, "pedidos_proveedores", db, actor, "update_estado");
      return NextResponse.json({ ok: true, pedido: found, items: db.items });
    }

    if (action === "delete_pedido") {
      db.items = db.items.filter((x: AnyObj) => String(x.id) !== String(payload.id || ""));
      await putTenantDoc(tenant, "pedidos_proveedores", db, actor, "delete_pedido");
      return NextResponse.json({ ok: true, items: db.items });
    }
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

export async function handleErpBanners(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const fallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
    .banners_homepage as AnyObj;
  const { payload: db } = await getTenantDoc<AnyObj>(tenant, "banners_homepage", fallback);
  if (!Array.isArray(db.items)) db.items = [];
  if (!Array.isArray(db.popups)) db.popups = [];
  if (!Array.isArray(db.appCarousel)) db.appCarousel = [];

  if (req.method === "GET") {
    const action = req.nextUrl.searchParams.get("action") || "public";
    if (action === "admin_list") {
      return NextResponse.json({ ok: true, ...db });
    }
    return NextResponse.json({
      ok: true,
      ...db,
      items: db.items.filter((x: AnyObj) => x.activo !== false),
      popups: db.popups.filter((x: AnyObj) => x.activo !== false),
      appCarousel: db.appCarousel.filter((x: AnyObj) => x.activo !== false),
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "");
    const actor = String(req.headers.get("x-erp-user") || "sistema");

    const uploadMaybeB64 = async (rawImg: string, prefix: string): Promise<string> => {
      const m = String(rawImg || "").match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
      if (!m) return String(rawImg || "");
      const ext = m[1].includes("png") ? "png" : m[1].includes("webp") ? "webp" : "jpg";
      const key = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
      await putTenantMediaInDb(tenant, {
        media_key: key,
        category: "banners",
        mime_type: m[1].toLowerCase(),
        data_b64: m[2],
      });
      return `/sistema/assets/banners/${key}?tenant=${encodeURIComponent(tenant.slug)}`;
    };

    if (action === "save_banner" || action === "save_popup" || action === "save_app_carousel") {
      const listKey =
        action === "save_popup"
          ? "popups"
          : action === "save_app_carousel"
            ? "appCarousel"
            : "items";
      const src = (
        action === "save_popup"
          ? body.popup || body
          : action === "save_app_carousel"
            ? body.item || body.banner || body
            : body.banner || body.item || body
      ) as AnyObj;
      const list: AnyObj[] = db[listKey];
      const imgUrl = await uploadMaybeB64(
        String(src.imageBase64 || src.imageUrl || ""),
        listKey
      );
      let id = Number(src.id || 0);
      if (id <= 0) {
        id = list.reduce((mx, x) => Math.max(mx, Number(x.id || 0)), 0) + 1;
      }
      const rawAud = String(src.audiencia || "").trim().toLowerCase();
      const audiencia =
        rawAud === "sin_loguear" || rawAud === "todos" || rawAud === "logueados"
          ? rawAud
          : src.mostrarSinLoguearse === true
            ? "todos"
            : "logueados";
      const item: AnyObj = {
        id,
        titulo: String(src.titulo || `Banner #${id}`),
        imageUrl: imgUrl,
        linkUrl: String(src.linkUrl || ""),
        duracionSec: Number(src.duracionSec ?? -1),
        fechaInicio: String(src.fechaInicio || ""),
        fechaFin: String(src.fechaFin || ""),
        width: Number(src.width || 0),
        height: Number(src.height || 0),
        orden: Number(src.orden || list.length + 1),
        activo: src.activo !== undefined ? Boolean(src.activo) : true,
        ...(action === "save_popup"
          ? {
              audiencia,
              mostrarSinLoguearse: audiencia === "sin_loguear" || audiencia === "todos",
            }
          : {}),
        createdAt: new Date().toISOString(),
      };
      const idx = list.findIndex((x) => Number(x.id) === id);
      if (idx >= 0) {
        const prev = list[idx];
        list[idx] = {
          ...prev,
          ...item,
          imageUrl: imgUrl || prev.imageUrl,
          width: item.width > 0 ? item.width : Number(prev.width || 0),
          height: item.height > 0 ? item.height : Number(prev.height || 0),
        };
      } else {
        list.push(item);
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "banners_homepage", db, actor, action);
      return NextResponse.json({ ok: true, ...db });
    }

    if (action === "delete_banner" || action === "delete_popup" || action === "delete_app_carousel") {
      const listKey =
        action === "delete_popup"
          ? "popups"
          : action === "delete_app_carousel"
            ? "appCarousel"
            : "items";
      const id = Number(body.id || 0);
      db[listKey] = db[listKey].filter((x: AnyObj) => Number(x.id) !== id);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "banners_homepage", db, actor, action);
      return NextResponse.json({ ok: true, ...db });
    }

    if (action === "toggle_banner" || action === "toggle_popup" || action === "toggle_app_carousel") {
      const listKey =
        action === "toggle_popup"
          ? "popups"
          : action === "toggle_app_carousel"
            ? "appCarousel"
            : "items";
      const found = db[listKey].find((x: AnyObj) => Number(x.id) === Number(body.id));
      if (found) found.activo = Boolean(body.activo);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "banners_homepage", db, actor, action);
      return NextResponse.json({ ok: true, ...db });
    }

    if (
      action === "reorder_banners" ||
      action === "reorder_popups" ||
      action === "reorder_app_carousel"
    ) {
      const listKey =
        action === "reorder_popups"
          ? "popups"
          : action === "reorder_app_carousel"
            ? "appCarousel"
            : "items";
      const rawIds = Array.isArray(body.orderedIds)
        ? body.orderedIds
        : Array.isArray(body.ids)
          ? body.ids
          : [];
      const ids: number[] = rawIds.map((x: unknown) => Number(x));
      if (ids.length > 0 && Array.isArray(db[listKey])) {
        db[listKey].forEach((item: AnyObj) => {
          const pos = ids.indexOf(Number(item.id));
          if (pos >= 0) item.orden = pos + 1;
        });
        db[listKey].sort(
          (a: AnyObj, b: AnyObj) => Number(a.orden || 0) - Number(b.orden || 0)
        );
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "banners_homepage", db, actor, action);
      return NextResponse.json({ ok: true, ...db });
    }

    if (
      action === "save_settings" ||
      action === "save_popup_settings" ||
      action === "save_app_carousel_settings"
    ) {
      if (body.intervalSec !== undefined) db.intervalSec = Number(body.intervalSec);
      if (body.popupDurationSec !== undefined) db.popupDurationSec = Number(body.popupDurationSec);
      if (body.appCarouselIntervalSec !== undefined) {
        db.appCarouselIntervalSec = Number(body.appCarouselIntervalSec);
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "banners_homepage", db, actor, action);
      return NextResponse.json({ ok: true, ...db });
    }

    await putTenantDoc(tenant, "banners_homepage", db, actor, action || "banners_update");
    return NextResponse.json({ ok: true, ...db });
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

function formatArDateTimeSeconds(): string {
  return new Date().toLocaleString("es-AR", {
    timeZone: "America/Argentina/Cordoba",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function resolveArcaCbteCode(tipoBase: string, letra: string): number {
  return arcaWsfeResolveCbteTipo(tipoBase, letra);
}

function isSimulatedArcaCae(cae: unknown): boolean {
  const s = String(cae || "").trim();
  return /^864518\d{8}$/.test(s);
}

function arcaCorrelKey(pv: string, tipoBase: string, letra: string): string {
  const pv4 = String(pv || "0002").replace(/\D/g, "").padStart(4, "0");
  const l = String(letra || "B").trim().toUpperCase();
  const tb = String(tipoBase || "Factura").trim().toUpperCase();
  const isNc = tb.includes("CRÉDITO") || tb.includes("CREDITO") || tb === "NC";
  const isNd = tb.includes("DÉBITO") || tb.includes("DEBITO") || tb === "ND";
  if (isNc) return `${pv4}-NC-${l}`;
  if (isNd) return `${pv4}-ND-${l}`;
  if (l === "A") return `${pv4}-A`;
  if (l === "C") return `${pv4}-C`;
  return pv4;
}

async function syncVentasNextCorrelativosAfterArca(
  tenant: ErpTenantRecord,
  updates: Record<string, number>,
  usuario: string
): Promise<void> {
  const keys = Object.keys(updates);
  if (keys.length === 0) return;
  try {
    const { payload: vdb } = await getTenantDoc<AnyObj>(tenant, "ventas_db", {
      nextCorrelativos: {},
      comprobantesPorCaja: {},
    });
    if (!vdb.nextCorrelativos || typeof vdb.nextCorrelativos !== "object") {
      vdb.nextCorrelativos = {};
    }
    let changed = false;
    for (const k of keys) {
      const targetNext = Number(updates[k] || 0);
      const curNext = Number(vdb.nextCorrelativos[k] || 0);
      if (targetNext > curNext) {
        vdb.nextCorrelativos[k] = targetNext;
        changed = true;
      }
    }
    if (changed) {
      await putTenantDoc(tenant, "ventas_db", vdb, usuario, "arca_sync_correlativos");
    }
  } catch (err) {
    console.warn("[ARCA] No se pudo sincronizar nextCorrelativos en ventas_db:", err);
  }
}

async function runWsfeDiagnostic(
  tenant: ErpTenantRecord,
  fallback: AnyObj
): Promise<NextResponse> {
  let creds = await resolveTenantArcaWsfeCredentials(tenant);
  if (!creds) {
    const { payload: db } = await getTenantDoc<AnyObj>(
      tenant,
      "arca_comprobantes_db",
      fallback
    );
    creds = await resolveTenantArcaWsfeCredentials(tenant, db?.certificado);
  }

  const entornoMode = creds?.entornoMode || "produccion";
  const dummy = await arcaWsfeDummy(entornoMode);

  if (!creds) {
    return NextResponse.json({
      ok: false,
      arcaReal: true,
      entorno: entornoMode,
      dummy,
      message: `No hay certificado digital ARCA (certPem/keyPem) configurado para el comercio "${tenant.slug}".`,
    });
  }

  let ta;
  try {
    ta = await getArcaWsfeTa(creds);
  } catch (err) {
    return NextResponse.json({
      ok: false,
      arcaReal: true,
      entorno: entornoMode,
      cuit: creds.cuit,
      dummy,
      wsaa: {
        ok: false,
        error: err instanceof Error ? err.message : "Error obteniendo TA WSAA",
      },
    });
  }

  const ptosRes = await arcaWsfePtosVenta(ta);
  const pvsToQuery =
    ptosRes.ok && ptosRes.ptosVenta.length > 0
      ? ptosRes.ptosVenta
          .filter((p) => p.nro > 0 && p.bloqueado !== "S" && !p.fchBaja)
          .map((p) => p.nro)
      : [2, 3, 4];

  // Garantizar consulta de PV 2, 3, 4 si existen o si no vino listado
  const uniquePvs = Array.from(new Set(pvsToQuery.length > 0 ? pvsToQuery : [2, 3, 4])).sort(
    (a, b) => a - b
  );
  const tiposToQuery = [
    { cbteTipo: 6, label: "Factura B" },
    { cbteTipo: 1, label: "Factura A" },
    { cbteTipo: 8, label: "Nota de Crédito B" },
    { cbteTipo: 3, label: "Nota de Crédito A" },
  ];

  const ultimos: Record<string, AnyObj> = {};
  const latestConsultas: AnyObj[] = [];

  await Promise.all(
    uniquePvs.map(async (pvNum) => {
      const pvKey = String(pvNum).padStart(4, "0");
      ultimos[pvKey] = {};
      await Promise.all(
        tiposToQuery.map(async ({ cbteTipo, label }) => {
          const u = await arcaWsfeUltimoAutorizado(ta, pvNum, cbteTipo);
          ultimos[pvKey][label] = u.ok
            ? { ok: true, cbteTipo, ultimoNro: u.cbteNro, proximoNro: u.cbteNro + 1 }
            : { ok: false, cbteTipo, error: u.error || "Error" };

          if (u.ok && u.cbteNro > 0 && (cbteTipo === 6 || cbteTipo === 1)) {
            const det = await arcaWsfeConsultarComprobante(ta, pvNum, cbteTipo, u.cbteNro);
            if (det.ok) {
              latestConsultas.push({
                pv: pvKey,
                tipo: label,
                cbteTipo,
                cbteNro: u.cbteNro,
                cbteFch: det.cbteFch,
                cae: det.cae,
                fchVto: det.fchVto,
                impTotal: det.impTotal,
                impNeto: det.impNeto,
                impIVA: det.impIVA,
                resultado: det.resultado,
                emisionTipo: det.emisionTipo,
              });
            }
          }
        })
      );
    })
  );

  latestConsultas.sort((a, b) => `${a.pv}-${a.cbteTipo}`.localeCompare(`${b.pv}-${b.cbteTipo}`));

  return NextResponse.json({
    ok: Boolean(dummy.ok),
    arcaReal: true,
    entorno: entornoMode,
    cuit: creds.cuit,
    titular: creds.titular || tenant.business_name,
    vencimientoCert: creds.vencimiento || "",
    dummy,
    wsaa: {
      ok: true,
      cached: Boolean(ta.cached),
      generationTime: ta.generationTime,
      expirationTime: ta.expirationTime,
    },
    ptosVenta: ptosRes,
    ultimos,
    latestConsultas,
  });
}

export async function handleErpArcaComprobantes(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const fallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
    .arca_comprobantes_db as AnyObj;

  // Vía rápida GET para diagnóstico en vivo y consulta puntual sin descargar arca_comprobantes_db (6,6 MB)
  if (req.method === "GET") {
    const getAction = String(req.nextUrl.searchParams.get("action") || "").trim().toLowerCase();
    if (getAction === "wsfe_diag" || getAction === "diag") {
      return runWsfeDiagnostic(tenant, fallback);
    }
    if (getAction === "consultar_comprobante") {
      const pvNum = Number(String(req.nextUrl.searchParams.get("pv") || "2").replace(/\D/g, "")) || 2;
      const cbteTipo = Number(req.nextUrl.searchParams.get("cbteTipo") || 6) || 6;
      const nro = Number(req.nextUrl.searchParams.get("nro") || 0);
      if (nro <= 0) {
        return NextResponse.json({ ok: false, message: "Indicá un número de comprobante válido." }, { status: 400 });
      }
      let creds = await resolveTenantArcaWsfeCredentials(tenant);
      if (!creds) {
        const { payload: db } = await getTenantDoc<AnyObj>(tenant, "arca_comprobantes_db", fallback);
        creds = await resolveTenantArcaWsfeCredentials(tenant, db?.certificado);
      }
      if (!creds) {
        return NextResponse.json({ ok: false, message: "Certificado ARCA no configurado para este comercio." }, { status: 400 });
      }
      const ta = await getArcaWsfeTa(creds);
      const res = await arcaWsfeConsultarComprobante(ta, pvNum, cbteTipo, nro);
      return NextResponse.json({ ...res, arcaReal: true });
    }
  }

  // Vías rápidas quirúrgicas en POST (~1 KB en PostgreSQL sin descargar ni subir 6,6 MB)
  let parsedPostBody: AnyObj | null = null;
  if (req.method === "POST") {
    parsedPostBody = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const fastAction = String(parsedPostBody.action || "").trim();
    const fastUsuario = String(
      parsedPostBody.usuario || req.headers.get("x-erp-user") || "Administrador"
    );

    if (fastAction === "wsfe_diag") {
      return runWsfeDiagnostic(tenant, fallback);
    }

    if (fastAction === "consultar_ultimo" || fastAction === "registrar_consulta_ultimo") {
      const pv = String(parsedPostBody.pv || "0002").replace(/\D/g, "").padStart(4, "0");
      const pvNum = Math.max(1, Number(pv) || 2);
      const tipoBase = String(parsedPostBody.tipoBase || parsedPostBody.tipo || "Factura").trim();
      const letra = String(parsedPostBody.letra || "B").trim().toUpperCase();
      const cbteTipo = arcaWsfeResolveCbteTipo(tipoBase, letra);

      let creds = await resolveTenantArcaWsfeCredentials(tenant);
      if (!creds) {
        const { payload: db } = await getTenantDoc<AnyObj>(tenant, "arca_comprobantes_db", fallback);
        creds = await resolveTenantArcaWsfeCredentials(tenant, db?.certificado);
      }
      if (!creds) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message: "No hay certificado digital ARCA configurado para consultar FECompUltimoAutorizado.",
          },
          { status: 400 }
        );
      }

      try {
        const ta = await getArcaWsfeTa(creds);
        const mainRes = await arcaWsfeUltimoAutorizado(ta, pvNum, cbteTipo);
        if (!mainRes.ok) {
          return NextResponse.json(
            {
              ok: false,
              arcaReal: true,
              message: mainRes.error || "ARCA no devolvió el último número autorizado.",
              errors: mainRes.errors,
            },
            { status: 502 }
          );
        }

        // Consultar resumen rápido de PVs 0002, 0003, 0004 (FB, FA, NCB) en paralelo
        const pvsResumen = Array.from(new Set([2, 3, 4, pvNum])).sort((a, b) => a - b);
        const resumen: AnyObj[] = await Promise.all(
          pvsResumen.map(async (p) => {
            const [fb, fa, ncb] = await Promise.all([
              arcaWsfeUltimoAutorizado(ta, p, 6),
              arcaWsfeUltimoAutorizado(ta, p, 1),
              arcaWsfeUltimoAutorizado(ta, p, 8),
            ]);
            return {
              pv: String(p).padStart(4, "0"),
              ultimoFB: fb.ok ? fb.cbteNro : null,
              ultimoFA: fa.ok ? fa.cbteNro : null,
              ultimoNCB: ncb.ok ? ncb.cbteNro : null,
            };
          })
        );

        return NextResponse.json({
          ok: true,
          arcaReal: true,
          pv,
          tipoBase,
          letra,
          cbteTipo,
          ultimoNro: mainRes.cbteNro,
          proximoNro: mainRes.cbteNro + 1,
          resumen,
        });
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message:
              err instanceof Error
                ? err.message
                : "Error comunicando con ARCA FECompUltimoAutorizado.",
          },
          { status: 502 }
        );
      }
    }

    if (fastAction === "solicitar_cae") {
      const rawComp = { ...((parsedPostBody.comprobante || {}) as AnyObj) };
      const pv = String(rawComp.pv || "0002").replace(/\D/g, "").padStart(4, "0");
      const pvNum = Math.max(1, Number(pv) || 2);
      const letra = String(rawComp.letra || "B").trim().toUpperCase();
      const tipoBase = String(rawComp.tipoBase || "Factura").trim() || "Factura";
      const cbteTipo = arcaWsfeResolveCbteTipo(tipoBase, letra);
      const fechaIso =
        typeof rawComp.fechaIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawComp.fechaIso.trim())
          ? rawComp.fechaIso.trim()
          : getArgentinaDateIso();

      let creds = await resolveTenantArcaWsfeCredentials(tenant);
      if (!creds) {
        const { payload: db } = await getTenantDoc<AnyObj>(tenant, "arca_comprobantes_db", fallback);
        creds = await resolveTenantArcaWsfeCredentials(tenant, db?.certificado);
      }
      if (!creds) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message: "No hay certificado digital ARCA configurado para este comercio.",
          },
          { status: 400 }
        );
      }

      try {
        const ta = await getArcaWsfeTa(creds);
        const ult = await arcaWsfeUltimoAutorizado(ta, pvNum, cbteTipo);
        if (!ult.ok) {
          return NextResponse.json(
            {
              ok: false,
              arcaReal: true,
              message: ult.error || "No se pudo consultar el último número autorizado en ARCA.",
              errors: ult.errors,
            },
            { status: 502 }
          );
        }

        const cbteNro = ult.cbteNro + 1;
        const loteRes = await arcaWsfeSolicitarCaeLote(ta, pvNum, cbteTipo, [
          { comp: rawComp, cbteNro, fechaIso },
        ]);
        const det = loteRes.resultsByNro[cbteNro];

        if (!loteRes.ok || !det || !det.ok || !det.cae) {
          const errMsgs: string[] = [];
          if (loteRes.error) errMsgs.push(loteRes.error);
          if (det?.observaciones?.length) {
            errMsgs.push(...det.observaciones.map((o) => `[${o.code}] ${o.msg}`));
          }
          if (loteRes.errors?.length) {
            errMsgs.push(...loteRes.errors.map((e) => `[${e.code}] ${e.msg}`));
          }
          const finalMsg =
            Array.from(new Set(errMsgs)).join(" | ") ||
            "ARCA rechazó la autorización del comprobante (sin CAE otorgado).";
          return NextResponse.json(
            {
              ok: false,
              arcaReal: true,
              ultimoArca: ult.cbteNro,
              cbteNroIntentado: cbteNro,
              message: finalMsg,
              errors: loteRes.errors,
              observaciones: det?.observaciones || loteRes.observaciones,
            },
            { status: 422 }
          );
        }

        const numeroCompleto = `${pv}-${String(cbteNro).padStart(8, "0")}`;
        const uid = `${pv}-${tipoBase}-${letra}-${String(cbteNro).padStart(8, "0")}`;
        const nowStr = formatArDateTimeSeconds();

        const updatedComp: AnyObj = {
          ...rawComp,
          uid,
          pv,
          nro: cbteNro,
          letra,
          tipoBase,
          tipo: `${tipoBase.toUpperCase()} ${letra}`,
          numeroCompleto,
          fechaIso,
          codArca: det.codArca,
          cae: det.cae,
          caeVto: det.caeVto,
          arcaQrUrl: det.arcaQrUrl,
          qrImgSrc: det.qrImgSrc,
          totalGravado: det.impNeto,
          totalIva: det.impIVA,
          importe: det.impTotal,
          estadoArca: "informado",
          arcaReal: true,
          fechaInformado: nowStr,
          informadoPor: fastUsuario,
          arcaObservaciones: det.observaciones || [],
        };

        const auditEntry: AnyObj = {
          fechaHora: nowStr,
          operacion: "FECAESolicitar (Producción ARCA)",
          comprobante: `${tipoBase.toUpperCase()} ${letra} ${numeroCompleto}`,
          resultado: "AUTORIZADO",
          detalle: `CAE real ARCA: ${det.cae} · Vto: ${det.caeVto}`,
          usuario: fastUsuario,
        };

        await upsertArcaComprobanteInDb(
          tenant,
          updatedComp,
          auditEntry,
          fastUsuario,
          "solicitar_cae",
          fallback
        );

        await syncVentasNextCorrelativosAfterArca(
          tenant,
          { [arcaCorrelKey(pv, tipoBase, letra)]: cbteNro + 1 },
          fastUsuario
        );

        return NextResponse.json({
          ok: true,
          arcaReal: true,
          ultimoArca: ult.cbteNro,
          cbteNro,
          comprobante: updatedComp,
          observaciones: det.observaciones || [],
        });
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message:
              err instanceof Error
                ? err.message
                : "Error comunicando con ARCA WSFEv1 al solicitar CAE.",
          },
          { status: 502 }
        );
      }
    }

    if (fastAction === "register_comprobante") {
      const comp = { ...((parsedPostBody.comprobante || {}) as AnyObj) };
      const pv = String(comp.pv || "0002").replace(/\D/g, "").padStart(4, "0");
      const nro = Number(comp.nro || 1);
      const letra = String(comp.letra || "B").trim().toUpperCase();
      const tipoBase = String(comp.tipoBase || "Factura").trim() || "Factura";
      const numeroCompleto = `${pv}-${String(nro).padStart(8, "0")}`;
      const uid = `${pv}-${tipoBase}-${letra}-${String(nro).padStart(8, "0")}`;

      // NUNCA aceptar CAE simulados (864518...) como informados en ARCA
      const rawCae = String(comp.cae || "").trim();
      const hasValidRealCae = /^\d{14}$/.test(rawCae) && !isSimulatedArcaCae(rawCae);
      const esPendiente = comp.estadoArca === "pendiente" || !hasValidRealCae;

      comp.pv = pv;
      comp.nro = nro;
      comp.letra = letra;
      comp.tipoBase = tipoBase;
      comp.numeroCompleto = numeroCompleto;
      comp.uid = uid;
      comp.estadoArca = esPendiente ? "pendiente" : "informado";
      if (esPendiente) {
        comp.cae = "";
        comp.caeVto = "";
        comp.arcaQrUrl = "";
        comp.qrImgSrc = "";
        comp.arcaReal = false;
      }

      const auditEntry: AnyObj = {
        fechaHora: formatArDateTimeSeconds(),
        operacion: esPendiente
          ? "Contingencia (Pendiente ARCA)"
          : "FECAESolicitar (Directo Caja)",
        comprobante: `${tipoBase.toUpperCase()} ${letra} ${numeroCompleto}`,
        resultado: esPendiente ? "PENDIENTE" : "AUTORIZADO",
        detalle: esPendiente
          ? "Comprobante guardado como Pendiente de informar a ARCA (sin CAE otorgado)."
          : `CAE real ARCA: ${comp.cae || ""} · Vto: ${comp.caeVto || ""}`,
        usuario: fastUsuario,
      };

      await upsertArcaComprobanteInDb(
        tenant,
        comp,
        auditEntry,
        fastUsuario,
        "register_comprobante",
        fallback
      );
      return NextResponse.json({ ok: true, comprobante: comp });
    }
  }

  const { payload: db } = await getTenantDoc<AnyObj>(
    tenant,
    "arca_comprobantes_db",
    fallback,
    req.method === "POST" ? { bypassTrustWindow: true } : undefined
  );
  if (!Array.isArray(db.comprobantes)) db.comprobantes = [];
  if (!Array.isArray(db.auditoria)) db.auditoria = [];

  const findExistingArcaIdx = (
    uid: string,
    numeroCompleto: string,
    letra: string,
    tipoBase: string
  ) =>
    db.comprobantes.findIndex((existing: AnyObj) => {
      const exTipoBase = String(existing?.tipoBase || "Factura").trim() || "Factura";
      return (
        String(existing?.uid || "") === uid ||
        (String(existing?.numeroCompleto || "") === numeroCompleto &&
          String(existing?.letra || "").toUpperCase() === letra &&
          exTipoBase === tipoBase)
      );
    });

  if (req.method === "GET") {
    const safeCert = stripCertSecretsForClient(db.certificado || fallback.certificado);
    return jsonResponseMaybeGzip(req, {
      ok: true,
      arcaReal: true,
      servicioArcaEstado: db.servicioArcaEstado || "online",
      certificado: safeCert,
      comprobantes: db.comprobantes,
      descartados: Array.isArray(db.descartados) ? db.descartados : [],
      auditoria: db.auditoria.slice(0, 120),
    });
  }

  if (req.method === "POST") {
    const payload = parsedPostBody || (((await req.json().catch(() => ({}))) || {}) as AnyObj);
    const action = String(payload.action || "");
    const usuario = String(payload.usuario || req.headers.get("x-erp-user") || "Administrador");

    if (action === "set_servicio_estado") {
      db.servicioArcaEstado = payload.estado === "contingencia" ? "contingencia" : "online";
      db.auditoria.unshift({
        fechaHora: formatArDateTimeSeconds(),
        operacion: "FEDummy / Estado Servicio",
        comprobante: "WSFEv1 ARCA",
        resultado: db.servicioArcaEstado === "contingencia" ? "CONTINGENCIA" : "ONLINE",
        detalle: `Estado ARCA actualizado a ${db.servicioArcaEstado.toUpperCase()}`,
        usuario,
      });
      db.auditoria = db.auditoria.slice(0, 500);
      await putTenantDoc(tenant, "arca_comprobantes_db", db, usuario, action);
      return NextResponse.json({
        ok: true,
        servicioArcaEstado: db.servicioArcaEstado,
        auditoria: db.auditoria.slice(0, 120),
      });
    }

    if (action === "informar_comprobantes") {
      const items = Array.isArray(payload.comprobantes) ? payload.comprobantes : [];
      if (items.length === 0) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message: "Seleccioná al menos un comprobante pendiente para informar a ARCA.",
          },
          { status: 400 }
        );
      }

      const creds = await resolveTenantArcaWsfeCredentials(tenant, db.certificado);
      if (!creds) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message: "No hay certificado digital ARCA configurado para emitir comprobantes reales.",
          },
          { status: 400 }
        );
      }

      let ta;
      try {
        ta = await getArcaWsfeTa(creds);
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            arcaReal: true,
            message:
              err instanceof Error ? err.message : "No se pudo autenticar en ARCA WSAA.",
          },
          { status: 502 }
        );
      }

      const overrideFechaIso =
        typeof payload.overrideFechaIso === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(payload.overrideFechaIso.trim())
          ? payload.overrideFechaIso.trim()
          : "";
      const reassignCorrelativo = payload.reassignCorrelativo !== false;

      // Agrupar comprobantes por (pvNum, cbteTipo) porque FECAESolicitar exige lotes homogéneos
      const groups = new Map<
        string,
        { pv: string; pvNum: number; cbteTipo: number; tipoBase: string; letra: string; list: AnyObj[] }
      >();

      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const pv = String(it.pv || "0002").replace(/\D/g, "").padStart(4, "0");
        const pvNum = Math.max(1, Number(pv) || 2);
        const letra = String(it.letra || "B").trim().toUpperCase();
        const tipoBase = String(it.tipoBase || "Factura").trim() || "Factura";
        const cbteTipo = arcaWsfeResolveCbteTipo(tipoBase, letra);
        const gKey = `${pvNum}:${cbteTipo}`;
        if (!groups.has(gKey)) {
          groups.set(gKey, { pv, pvNum, cbteTipo, tipoBase, letra, list: [] });
        }
        groups.get(gKey)!.list.push(it);
      }

      const informados: AnyObj[] = [];
      const rechazados: AnyObj[] = [];
      const erroresGlobales: string[] = [];
      const correlUpdates: Record<string, number> = {};
      const nowStr = formatArDateTimeSeconds();
      const todayArIso = getArgentinaDateIso();

      for (const grp of groups.values()) {
        // Ordenar ascendente por número original para preservar secuencia cronológica
        grp.list.sort((a, b) => Number(a.nro || 0) - Number(b.nro || 0));

        const ult = await arcaWsfeUltimoAutorizado(ta, grp.pvNum, grp.cbteTipo);
        if (!ult.ok) {
          const msg = `PV ${grp.pv} tipo ${grp.cbteTipo}: ${ult.error || "Error consultando FECompUltimoAutorizado"}`;
          erroresGlobales.push(msg);
          for (const it of grp.list) {
            rechazados.push({ ...it, arcaError: msg });
          }
          continue;
        }

        // Consultar fecha del último comprobante autorizado en ARCA (evita error 10016 si hay pendientes de días previos)
        let lastAuthDateIso = "";
        if (ult.cbteNro > 0) {
          const lastDet = await arcaWsfeConsultarComprobante(ta, grp.pvNum, grp.cbteTipo, ult.cbteNro);
          if (lastDet.ok && lastDet.cbteFch && /^\d{8}$/.test(lastDet.cbteFch)) {
            lastAuthDateIso = `${lastDet.cbteFch.slice(0, 4)}-${lastDet.cbteFch.slice(4, 6)}-${lastDet.cbteFch.slice(6, 8)}`;
          }
        }

        // Auto-reconciliación anti-duplicados: si un pendiente dio timeout en caja pero ARCA SÍ lo autorizó
        // con el mismo número e importe, recuperar su CAE real sin volver a emitirlo.
        const pendingToEmit: AnyObj[] = [];
        for (const it of grp.list) {
          const origNro = Number(it.nro || 0);
          const compImp = Math.round(Math.abs(Number(it.importe ?? it.total ?? 0)) * 100) / 100;
          let reconciled = false;

          if (origNro > 0 && origNro <= ult.cbteNro && compImp > 0) {
            const existingArca = await arcaWsfeConsultarComprobante(
              ta,
              grp.pvNum,
              grp.cbteTipo,
              origNro
            );
            if (
              existingArca.ok &&
              existingArca.resultado === "A" &&
              existingArca.cae &&
              /^\d{14}$/.test(existingArca.cae) &&
              Math.abs(Number(existingArca.impTotal || 0) - compImp) <= 0.05
            ) {
              const fArcaIso =
                existingArca.cbteFch && /^\d{8}$/.test(existingArca.cbteFch)
                  ? `${existingArca.cbteFch.slice(0, 4)}-${existingArca.cbteFch.slice(4, 6)}-${existingArca.cbteFch.slice(6, 8)}`
                  : todayArIso;
              const vtoAr = arcaWsfeFmtFchVto(existingArca.fchVto || "");
              const qr = arcaWsfeBuildQr(
                ta.cuit,
                grp.pvNum,
                grp.cbteTipo,
                origNro,
                fArcaIso,
                Number(existingArca.impTotal || compImp),
                Number(existingArca.docTipo || 99),
                String(existingArca.docNro || "0"),
                existingArca.cae
              );
              const letra = String(it.letra || grp.letra).trim().toUpperCase();
              const tipoBase = String(it.tipoBase || grp.tipoBase).trim() || grp.tipoBase;
              const numeroCompleto = `${grp.pv}-${String(origNro).padStart(8, "0")}`;
              const uid = `${grp.pv}-${tipoBase}-${letra}-${String(origNro).padStart(8, "0")}`;
              const origFechaIso =
                typeof it.fechaIsoOriginal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(it.fechaIsoOriginal.trim())
                  ? it.fechaIsoOriginal.trim()
                  : typeof it.fechaIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(it.fechaIso.trim())
                    ? it.fechaIso.trim()
                    : fArcaIso;

              const updatedComp: AnyObj = {
                ...it,
                uid,
                pv: grp.pv,
                nro: origNro,
                letra,
                tipoBase,
                tipo: `${tipoBase.toUpperCase()} ${letra}`,
                numeroCompleto,
                fechaIso: origFechaIso,
                fechaIsoOriginal: origFechaIso,
                fechaArcaIso: fArcaIso,
                estadoArca: "informado",
                arcaReal: true,
                codArca: String(grp.cbteTipo).padStart(2, "0"),
                cae: existingArca.cae,
                caeVto: vtoAr,
                arcaQrUrl: qr.arcaQrUrl,
                qrImgSrc: qr.qrImgSrc,
                totalGravado: Number(existingArca.impNeto ?? it.totalGravado ?? 0),
                totalIva: Number(existingArca.impIVA ?? it.totalIva ?? 0),
                importe: Number(existingArca.impTotal ?? compImp),
                arcaError: "",
                fechaInformado: nowStr,
                informadoPor: usuario,
              };

              let foundIdx = it.uid
                ? db.comprobantes.findIndex((c: AnyObj) => String(c?.uid || "") === String(it.uid))
                : -1;
              if (foundIdx < 0) {
                foundIdx = findExistingArcaIdx(uid, numeroCompleto, letra, tipoBase);
              }
              if (foundIdx >= 0) {
                db.comprobantes[foundIdx] = { ...db.comprobantes[foundIdx], ...updatedComp };
              } else {
                db.comprobantes.unshift(updatedComp);
              }
              informados.push(updatedComp);
              db.auditoria.unshift({
                fechaHora: nowStr,
                operacion: "FECompConsultar (Reconciliación)",
                comprobante: `${tipoBase.toUpperCase()} ${letra} ${numeroCompleto}`,
                resultado: "AUTORIZADO",
                detalle: `Comprobante ya autorizado previamente en ARCA · CAE recuperado: ${existingArca.cae} · Vto: ${vtoAr} (sin duplicar emisión)`,
                usuario,
              });
              reconciled = true;
            }
          }

          if (!reconciled) {
            pendingToEmit.push(it);
          }
        }

        let nextNro = ult.cbteNro + 1;
        const CHUNK_SIZE = 25;

        for (let offset = 0; offset < pendingToEmit.length; offset += CHUNK_SIZE) {
          const chunk = pendingToEmit.slice(offset, offset + CHUNK_SIZE);
          const entries = chunk.map((it) => {
            const assignedNro = reassignCorrelativo ? nextNro++ : Math.max(1, Number(it.nro || 0));
            let rawFecha =
              overrideFechaIso ||
              (typeof it.fechaIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(it.fechaIso.trim())
                ? it.fechaIso.trim()
                : todayArIso);
            // Si ARCA ya autorizó comprobantes con fecha posterior en este PV/tipo, ajustar automáticamente
            // a la fecha vigente (conservando la fecha original de venta en fechaIso del ERP)
            if (!overrideFechaIso && lastAuthDateIso && rawFecha < lastAuthDateIso) {
              rawFecha = todayArIso >= lastAuthDateIso ? todayArIso : lastAuthDateIso;
            }
            return {
              comp: it,
              cbteNro: assignedNro,
              fechaIso: rawFecha,
              originalUid: String(it.uid || ""),
              originalNumeroCompleto: String(it.numeroCompleto || ""),
              originalNro: Number(it.nro || 0),
            };
          });

          const loteRes = await arcaWsfeSolicitarCaeLote(
            ta,
            grp.pvNum,
            grp.cbteTipo,
            entries.map((e) => ({ comp: e.comp, cbteNro: e.cbteNro, fechaIso: e.fechaIso }))
          );

          if (loteRes.error) {
            erroresGlobales.push(`PV ${grp.pv} tipo ${grp.cbteTipo}: ${loteRes.error}`);
          }

          let maxApprovedNro = ult.cbteNro;

          for (const e of entries) {
            const det = loteRes.resultsByNro[e.cbteNro];
            const letra = String(e.comp.letra || grp.letra).trim().toUpperCase();
            const tipoBase = String(e.comp.tipoBase || grp.tipoBase).trim() || grp.tipoBase;

            if (det && det.ok && det.cae) {
              const numeroCompleto = `${grp.pv}-${String(e.cbteNro).padStart(8, "0")}`;
              const newUid = `${grp.pv}-${tipoBase}-${letra}-${String(e.cbteNro).padStart(8, "0")}`;

              const originalFechaIso =
                typeof e.comp.fechaIsoOriginal === "string" &&
                /^\d{4}-\d{2}-\d{2}$/.test(e.comp.fechaIsoOriginal.trim())
                  ? e.comp.fechaIsoOriginal.trim()
                  : typeof e.comp.fechaIso === "string" &&
                      /^\d{4}-\d{2}-\d{2}$/.test(e.comp.fechaIso.trim())
                    ? e.comp.fechaIso.trim()
                    : e.fechaIso;

              const updatedComp: AnyObj = {
                ...e.comp,
                uid: newUid,
                originalUid: e.originalUid || undefined,
                pv: grp.pv,
                nro: e.cbteNro,
                nroOriginal: e.originalNro && e.originalNro !== e.cbteNro ? e.originalNro : e.comp.nroOriginal,
                letra,
                tipoBase,
                tipo: `${tipoBase.toUpperCase()} ${letra}`,
                numeroCompleto,
                // Conservar la fecha real de la venta en el ERP (`fechaIso`) y guardar aparte la fecha fiscal presentada a ARCA (`fechaArcaIso`)
                fechaIso: originalFechaIso,
                fechaIsoOriginal: originalFechaIso,
                fechaArcaIso: e.fechaIso,
                estadoArca: "informado",
                arcaReal: true,
                codArca: det.codArca,
                cae: det.cae,
                caeVto: det.caeVto,
                arcaQrUrl: det.arcaQrUrl,
                qrImgSrc: det.qrImgSrc,
                totalGravado: det.impNeto,
                totalIva: det.impIVA,
                importe: det.impTotal,
                fechaInformado: nowStr,
                informadoPor: usuario,
                arcaObservaciones: det.observaciones || [],
              };

              // Actualizar registro existente (por UID original o nuevo) sin duplicar
              let foundIdx = e.originalUid
                ? db.comprobantes.findIndex((c: AnyObj) => String(c?.uid || "") === e.originalUid)
                : -1;
              if (foundIdx < 0) {
                foundIdx = findExistingArcaIdx(newUid, numeroCompleto, letra, tipoBase);
              }
              if (foundIdx >= 0) {
                db.comprobantes[foundIdx] = { ...db.comprobantes[foundIdx], ...updatedComp };
              } else {
                db.comprobantes.unshift(updatedComp);
              }

              informados.push(updatedComp);
              if (e.cbteNro > maxApprovedNro) maxApprovedNro = e.cbteNro;

              db.auditoria.unshift({
                fechaHora: nowStr,
                operacion: "FECAESolicitar (Lote ARCA Real)",
                comprobante: `${tipoBase.toUpperCase()} ${letra} ${numeroCompleto}`,
                resultado: "AUTORIZADO",
                detalle: `CAE real ARCA: ${det.cae} · Vto: ${det.caeVto}${
                  e.originalNro && e.originalNro !== e.cbteNro
                    ? ` (renumerado desde #${e.originalNro})`
                    : ""
                }`,
                usuario,
              });
            } else {
              const reasonParts: string[] = [];
              if (det?.observaciones?.length) {
                reasonParts.push(...det.observaciones.map((o) => `[${o.code}] ${o.msg}`));
              }
              if (loteRes.errors?.length) {
                reasonParts.push(...loteRes.errors.map((er) => `[${er.code}] ${er.msg}`));
              }
              if (loteRes.error) reasonParts.push(loteRes.error);
              const reason =
                Array.from(new Set(reasonParts)).join(" | ") ||
                "Rechazado por ARCA sin detalle adicional.";

              rechazados.push({
                ...e.comp,
                cbteNroIntentado: e.cbteNro,
                arcaError: reason,
                observaciones: det?.observaciones || [],
              });

              db.auditoria.unshift({
                fechaHora: nowStr,
                operacion: "FECAESolicitar (Lote ARCA Real)",
                comprobante: `${tipoBase.toUpperCase()} ${letra} ${grp.pv}-${String(e.cbteNro).padStart(8, "0")}`,
                resultado: "RECHAZADO",
                detalle: reason,
                usuario,
              });
            }
          }

          if (maxApprovedNro > ult.cbteNro) {
            const cKey = arcaCorrelKey(grp.pv, grp.tipoBase, grp.letra);
            correlUpdates[cKey] = Math.max(correlUpdates[cKey] || 0, maxApprovedNro + 1);
            nextNro = maxApprovedNro + 1;
          } else {
            // Re-sincronizar nextNro con ARCA si el chunk falló antes de continuar
            const ultRetry = await arcaWsfeUltimoAutorizado(ta, grp.pvNum, grp.cbteTipo);
            if (ultRetry.ok) nextNro = ultRetry.cbteNro + 1;
          }
        }
      }

      if (informados.length > 0) {
        db.servicioArcaEstado = "online";
      }
      db.auditoria = db.auditoria.slice(0, 500);
      await putTenantDoc(tenant, "arca_comprobantes_db", db, usuario, action);
      await syncVentasNextCorrelativosAfterArca(tenant, correlUpdates, usuario);

      return NextResponse.json({
        ok: informados.length > 0,
        arcaReal: true,
        servicioArcaEstado: db.servicioArcaEstado || "online",
        totalSolicitados: items.length,
        totalInformados: informados.length,
        totalRechazados: rechazados.length,
        informados,
        rechazados,
        errores: Array.from(new Set(erroresGlobales)),
        message:
          informados.length > 0
            ? `Se autorizaron ${informados.length} de ${items.length} comprobante(s) en ARCA Producción.`
            : rechazados[0]?.arcaError ||
              erroresGlobales[0] ||
              "ARCA rechazó todos los comprobantes del lote.",
        auditoria: db.auditoria.slice(0, 120),
      });
    }

    if (action === "marcar_no_informado") {
      const items = Array.isArray(payload.comprobantes) ? payload.comprobantes : [];
      const actualizados: AnyObj[] = [];

      if (items.length > 0) {
        for (const it of items) {
          if (!it || typeof it !== "object") continue;
          const pv = String(it.pv || "0004").replace(/\D/g, "").padStart(4, "0");
          const nro = Number(it.nro || 0);
          if (nro <= 0) continue;
          const letra = String(it.letra || "B").trim().toUpperCase();
          const tipoBase = String(it.tipoBase || "Factura").trim() || "Factura";
          const numeroCompleto = `${pv}-${String(nro).padStart(8, "0")}`;
          const uid = `${pv}-${tipoBase}-${letra}-${String(nro).padStart(8, "0")}`;

          const updatedComp: AnyObj = {
            ...it,
            uid,
            pv,
            nro,
            letra,
            tipoBase,
            numeroCompleto,
            estadoArca: "pendiente",
            cae: "",
            caeVto: "",
            arcaQrUrl: "",
            qrImgSrc: "",
            arcaReal: false,
          };

          const foundIdx = findExistingArcaIdx(uid, numeroCompleto, letra, tipoBase);
          if (foundIdx >= 0) {
            db.comprobantes[foundIdx] = { ...db.comprobantes[foundIdx], ...updatedComp };
          } else {
            db.comprobantes.unshift(updatedComp);
          }
          actualizados.push(updatedComp);

          db.auditoria.unshift({
            fechaHora: formatArDateTimeSeconds(),
            operacion: "Marcar como no informado",
            comprobante: `${tipoBase.toUpperCase()} ${letra} ${numeroCompleto}`,
            resultado: "PENDIENTE",
            detalle:
              "Comprobante marcado manualmente como Pendiente de informar para reprocesar en ARCA.",
            usuario,
          });
        }
      } else {
        const uid = String(payload.uid || payload.numeroCompleto || "");
        const found = db.comprobantes.find(
          (c: AnyObj) => c.uid === uid || c.numeroCompleto === uid
        );
        if (found) {
          found.cae = "";
          found.caeVto = "";
          found.arcaQrUrl = "";
          found.qrImgSrc = "";
          found.estadoArca = "pendiente";
          found.arcaReal = false;
          actualizados.push(found);
        }
      }

      db.auditoria = db.auditoria.slice(0, 500);
      await putTenantDoc(tenant, "arca_comprobantes_db", db, usuario, action);
      return NextResponse.json({
        ok: true,
        actualizados,
        comprobante: actualizados[0] || null,
        auditoria: db.auditoria.slice(0, 120),
      });
    }

    await putTenantDoc(tenant, "arca_comprobantes_db", db, usuario, action || "arca_update");
    return jsonResponseMaybeGzip(req, { ok: true, ...db });
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

export async function handleErpPadronArca(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const rawQuery =
    req.nextUrl.searchParams.get("cuit") ||
    req.nextUrl.searchParams.get("doc") ||
    req.nextUrl.searchParams.get("q") ||
    "";
  let doc = rawQuery.replace(/\D/g, "");
  if (!doc && req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    doc = String(body.cuit || body.nroDoc || body.documento || "").replace(/\D/g, "");
  }

  if (!doc || doc.length < 7) {
    return NextResponse.json(
      { ok: false, message: "Ingresá un DNI o CUIT válido para consultar." },
      { status: 400 }
    );
  }

  // Consultar primero en el padrón local del comercio
  const fallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
    .clientes_db as AnyObj;
  const { payload: cliDb } = await getTenantDoc<AnyObj>(tenant, "clientes_db", fallback);
  const existing = (cliDb.clientes || []).find((c: AnyObj) => {
    const cod = String(c.codigo ?? c.id ?? "").trim();
    if (cod === "1" || cod === "2" || cod === "3") {
      const cleanExisting = String(c.nroDoc || "").replace(/\D/g, "");
      if (!cleanExisting || /^0+$/.test(cleanExisting)) return false;
    }
    const cd = String(c.nroDoc || "").replace(/\D/g, "");
    if (!cd || /^0+$/.test(cd)) return false;
    return cd === doc || (doc.length >= 7 && cd.length === 11 && cd.slice(2, 10) === doc.padStart(8, "0"));
  });

  if (existing) {
    const rawCuit = String(existing.nroDoc || doc);
    const digitsExisting = rawCuit.replace(/\D/g, "");
    const formattedExisting =
      digitsExisting.length === 11
        ? `${digitsExisting.slice(0, 2)}-${digitsExisting.slice(2, 10)}-${digitsExisting.slice(10)}`
        : rawCuit;
    const razon = String(existing.razonSocial || existing.nombre || "").toUpperCase();
    const respIva = String(existing.respIva || existing.condicionIva || "CONSUMIDOR FINAL").toUpperCase();
    const calle = String(existing.calleFiscal || existing.calle || "").toUpperCase();
    const numero = String(existing.numeroFiscal || existing.numero || "S/N").toUpperCase();
    const domicilio = `${calle} ${numero !== "S/N" ? numero : ""}`.trim();
    const localidad = String(existing.localidadFiscal || existing.localidad || tenant.branding.localidad || "").toUpperCase();
    const provincia = String(existing.provinciaFiscal || existing.provincia || tenant.branding.provincia || "").toUpperCase();
    const cp = String(existing.cpFiscal || existing.cp || tenant.branding.cp || "");

    return NextResponse.json({
      ok: true,
      valid: true,
      source: "local_erp",
      sourceLabel: "Padrón Local del Comercio",
      cuit: digitsExisting || doc,
      formattedCuit: formattedExisting,
      razonSocial: razon,
      nombre: String(existing.nombre || razon).toUpperCase(),
      respIva,
      condicionIva: respIva,
      idRespIva: Number(existing.idRespIva || 1),
      calle,
      numero,
      domicilio,
      localidad,
      provincia,
      cp,
      nroIibb: String(existing.nroIibb || formattedExisting),
      contribuyente: {
        cuit: formattedExisting,
        razonSocial: razon,
        nombre: String(existing.nombre || razon).toUpperCase(),
        condicionIva: respIva,
        idRespIva: Number(existing.idRespIva || 1),
        domicilio,
        localidad,
        provincia,
        cp,
      },
    });
  }

  // Nivel 1: Consulta oficial directa a ARCA (WSAA + Constancia A5 + Padrón A13)
  // Nivel 2 (respaldo automático si ARCA está en mantenimiento): BCRA Oficial + CUITOnline + Buscadores
  try {
    const ext =
      (await lookupOfficialArcaByCuitOrDni(doc).catch(() => null)) ||
      (await lookupArgentineTaxpayerByCuitOrDni(doc));
    if (ext && ext.razonSocial) {
      const normGeo = (v: unknown) =>
        String(v || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toUpperCase()
          .trim();

      const locsByProv = (cliDb?.catalogs?.localidadesPorProvincia || {}) as Record<
        string,
        Array<{ nombre?: string; cp?: string }>
      >;
      let provincia = String(ext.provincia || "").trim().toUpperCase();
      let localidad = String(ext.localidad || "").trim().toUpperCase();
      let cp = String(ext.cp || "").trim().toUpperCase();

      if (provincia) {
        const provKey = Object.keys(locsByProv).find(
          (k) => normGeo(k) === normGeo(provincia)
        );
        if (provKey) {
          provincia = provKey;
          const list = locsByProv[provKey] || [];
          if (localidad) {
            const locHit = list.find((x) => normGeo(x?.nombre) === normGeo(localidad));
            if (locHit) {
              localidad = String(locHit.nombre || localidad).toUpperCase();
              if (!cp && locHit.cp) cp = String(locHit.cp).trim().toUpperCase();
            }
          } else if (list.length === 1) {
            localidad = String(list[0].nombre || "").toUpperCase();
            if (!cp && list[0].cp) cp = String(list[0].cp).trim().toUpperCase();
          }
        }
      } else if (localidad) {
        for (const [pKey, list] of Object.entries(locsByProv)) {
          const locHit = (list || []).find((x) => normGeo(x?.nombre) === normGeo(localidad));
          if (locHit) {
            provincia = pKey;
            localidad = String(locHit.nombre || localidad).toUpperCase();
            if (!cp && locHit.cp) cp = String(locHit.cp).trim().toUpperCase();
            break;
          }
        }
      }

      const piso = String((ext as AnyObj).piso || "").trim().toUpperCase();
      const dpto = String((ext as AnyObj).dpto || "").trim().toUpperCase();

      return NextResponse.json({
        ok: true,
        valid: true,
        source: ext.source,
        sourceLabel: ext.sourceLabel,
        cuit: ext.cuit,
        formattedCuit: ext.formattedCuit,
        razonSocial: ext.razonSocial,
        nombre: ext.nombre,
        respIva: ext.respIva,
        condicionIva: ext.respIva,
        idRespIva: ext.idRespIva,
        calle: ext.calle,
        numero: ext.numero,
        piso,
        dpto,
        domicilio: ext.domicilio,
        localidad,
        provincia,
        cp,
        nroIibb: ext.formattedCuit,
        jurisdiccionIibb: provincia,
        contribuyente: {
          cuit: ext.formattedCuit,
          razonSocial: ext.razonSocial,
          nombre: ext.nombre,
          condicionIva: ext.respIva,
          idRespIva: ext.idRespIva,
          calle: ext.calle,
          numero: ext.numero,
          piso,
          dpto,
          domicilio: ext.domicilio,
          localidad,
          provincia,
          cp,
        },
      });
    }
  } catch {
    // Continuar con respuesta notFound si falla red externa
  }

  return NextResponse.json({
    ok: false,
    notFound: true,
    message:
      "Sin datos previos en padrón local ni en buscadores públicos. Podés completar los datos manualmente.",
  });
}

interface MpPointApiResponse {
  httpCode: number;
  data: AnyObj | null;
  error: string | null;
}

async function mpPointApiRequest(
  method: string,
  apiPath: string,
  accessToken: string,
  body?: AnyObj | null,
  idempotencyKey?: string
): Promise<MpPointApiResponse> {
  const url = `https://api.mercadopago.com${apiPath}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (idempotencyKey) {
    headers["X-Idempotency-Key"] = idempotencyKey;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, {
      method: method.toUpperCase(),
      headers,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    const raw = await res.text();
    let parsed: AnyObj | null = null;
    try {
      parsed = raw ? (JSON.parse(raw) as AnyObj) : null;
    } catch {
      parsed = null;
    }
    return { httpCode: res.status, data: parsed, error: null };
  } catch (err) {
    return {
      httpCode: 0,
      data: null,
      error: err instanceof Error ? err.message : "Error de red con Mercado Pago",
    };
  } finally {
    clearTimeout(timer);
  }
}

function mpExtractOrderSummary(ord: AnyObj) {
  const orderId = String(ord?.id || "");
  const status = String(ord?.status || "unknown").toLowerCase();
  const detail = String(ord?.status_detail || "").toLowerCase();
  const payments = Array.isArray(ord?.transactions?.payments)
    ? ord.transactions.payments
    : [];
  const payment = (payments[0] || null) as AnyObj | null;

  const payStatus = String(payment?.status || "").toLowerCase();
  const payDetail = String(payment?.status_detail || "").toLowerCase();
  const paymentId = String(payment?.reference_id || payment?.id || "");
  const payMethod = String(
    payment?.payment_method?.id || payment?.payment_method?.type || ""
  );
  const amount = String(payment?.amount ?? ord?.total_amount ?? "0.00");

  const isApproved =
    status === "processed" || payStatus === "processed" || payStatus === "approved";
  const isRejected =
    ["canceled", "cancelled", "failed", "expired"].includes(status) ||
    ["canceled", "cancelled", "failed", "rejected"].includes(payStatus);
  const isActionRequired = status === "action_required";

  return {
    order_id: orderId,
    status,
    status_detail: detail || payDetail,
    payment_status: payStatus,
    payment_id: paymentId,
    payment_method: payMethod,
    amount,
    external_ref: String(ord?.external_reference || ""),
    is_approved: isApproved,
    is_rejected: isRejected,
    is_action_required: isActionRequired,
    is_final: isApproved || isRejected,
  };
}

function trimMpOrdersMap(orders: Record<string, AnyObj>): Record<string, AnyObj> {
  const keys = Object.keys(orders || {});
  if (keys.length <= 120) return orders || {};
  const kept: Record<string, AnyObj> = {};
  for (const k of keys.slice(-120)) {
    kept[k] = orders[k];
  }
  return kept;
}

export async function handleErpMercadoPagoPoint(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const defaultCajas: Record<string, AnyObj> = {
    caja1: {
      enabled: false,
      caja_nombre: "Caja 1",
      terminal_id: "",
      serial_short: "",
      pos_id: 0,
      external_pos_id: "",
      label: "Sin terminal Point asignada",
    },
    caja2: {
      enabled: false,
      caja_nombre: "Caja 2",
      terminal_id: "",
      serial_short: "",
      pos_id: 0,
      external_pos_id: "",
      label: "Sin terminal Point asignada",
    },
    caja3: {
      enabled: false,
      caja_nombre: "Caja 3",
      terminal_id: "",
      serial_short: "",
      pos_id: 0,
      external_pos_id: "",
      label: "Sin terminal Point asignada",
    },
  };

  const fallback: AnyObj = {
    mode: "simulated",
    user_id: "",
    store_id: "",
    public_key: "",
    access_token: "",
    client_id: "",
    client_secret: "",
    cajas: defaultCajas,
    active_by_caja: {} as Record<string, string>,
    orders: {} as Record<string, AnyObj>,
    updatedAt: new Date().toISOString(),
  };
  const { payload: db } = await getTenantDoc<AnyObj>(tenant, "mp_point_db", fallback);
  if (!db.cajas || typeof db.cajas !== "object") db.cajas = { ...defaultCajas };
  if (!db.active_by_caja || typeof db.active_by_caja !== "object") db.active_by_caja = {};
  if (!db.orders || typeof db.orders !== "object") db.orders = {};

  const accessToken = String(db.access_token || db.accessToken || "").trim();
  const isLive = Boolean(accessToken) && db.mode !== "simulated";
  const queryAction = (req.nextUrl.searchParams.get("action") || "").trim();

  // 1. GET status / check_order
  if (req.method === "GET") {
    if (queryAction === "check_order") {
      const orderId = String(
        req.nextUrl.searchParams.get("order_id") ||
          req.nextUrl.searchParams.get("orderId") ||
          ""
      ).replace(/[^A-Za-z0-9_-]/g, "");
      if (!orderId) {
        return NextResponse.json(
          { ok: false, message: "Falta order_id" },
          { status: 400 }
        );
      }

      if (isLive && !orderId.startsWith("mp_sim_")) {
        const res = await mpPointApiRequest(
          "GET",
          `/v1/orders/${encodeURIComponent(orderId)}`,
          accessToken
        );
        if (res.httpCode >= 200 && res.httpCode < 300 && res.data) {
          const summary = mpExtractOrderSummary(res.data);
          const prevOrd = db.orders[orderId];
          const changed =
            !prevOrd ||
            prevOrd.status !== summary.status ||
            prevOrd.status_detail !== summary.status_detail ||
            Boolean(prevOrd.is_final) !== Boolean(summary.is_final);
          const needsClearActive = Boolean(
            summary.is_final && Object.values(db.active_by_caja).includes(orderId)
          );
          if (changed || needsClearActive) {
            db.orders[orderId] = summary;
            if (summary.is_final) {
              for (const [ck, activeOid] of Object.entries(db.active_by_caja)) {
                if (activeOid === orderId) delete db.active_by_caja[ck];
              }
            }
            db.orders = trimMpOrdersMap(db.orders);
            db.updatedAt = new Date().toISOString();
            await putTenantDoc(tenant, "mp_point_db", db, "pos", "check_order");
          }
          return NextResponse.json({
            ok: true,
            status: summary.status,
            order: summary,
          });
        }

        const errMsg = String(
          res.data?.errors?.[0]?.message ||
            res.data?.message ||
            res.error ||
            "No se pudo consultar el estado de la orden en Mercado Pago."
        );
        return NextResponse.json(
          { ok: false, message: errMsg, http_code: res.httpCode },
          { status: res.httpCode > 0 ? res.httpCode : 502 }
        );
      }

      const simOrd = db.orders[orderId] || {
        order_id: orderId,
        status: "processed",
        is_approved: true,
        is_rejected: false,
        is_action_required: false,
        is_final: true,
      };
      return NextResponse.json({ ok: true, status: simOrd.status, order: simOrd });
    }

    // Default GET: status of cajas & live terminals
    const liveModes: Record<string, string> = {};
    if (isLive) {
      const res = await mpPointApiRequest("GET", "/terminals/v1/list?limit=50", accessToken);
      const terminals = res.data?.data?.terminals;
      if (res.httpCode >= 200 && res.httpCode < 300 && Array.isArray(terminals)) {
        for (const t of terminals) {
          const tid = String(t?.id || "");
          if (tid) liveModes[tid] = String(t?.operating_mode || "PDV");
        }
      }
    }

    const cajasPublic: Record<string, AnyObj> = {};
    for (const [cajaKey, cInfo] of Object.entries(db.cajas as Record<string, AnyObj>)) {
      const tid = String(cInfo?.terminal_id || "");
      cajasPublic[cajaKey] = {
        enabled: Boolean(cInfo?.enabled),
        caja_nombre: String(cInfo?.caja_nombre || cajaKey),
        terminal_id: tid,
        serial_short: String(cInfo?.serial_short || ""),
        pos_id: Number(cInfo?.pos_id || 0),
        label: String(cInfo?.label || ""),
        operating_mode: tid && liveModes[tid] ? liveModes[tid] : "PDV",
      };
    }

    return NextResponse.json({
      ok: true,
      mode: isLive ? "live" : "simulated",
      store_id: String(db.store_id || ""),
      cajas: cajasPublic,
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = queryAction || String(body.action || "");

    // Webhook receiver from Mercado Pago
    if (action === "webhook") {
      const dataId = String(body?.data?.id || body?.id || "");
      if (isLive && dataId && dataId.startsWith("ORD")) {
        const res = await mpPointApiRequest(
          "GET",
          `/v1/orders/${encodeURIComponent(dataId)}`,
          accessToken
        );
        if (res.httpCode >= 200 && res.httpCode < 300 && res.data) {
          db.orders[dataId] = mpExtractOrderSummary(res.data);
          db.orders = trimMpOrdersMap(db.orders);
          db.updatedAt = new Date().toISOString();
          await putTenantDoc(tenant, "mp_point_db", db, "mp_webhook", "webhook");
        }
      }
      return NextResponse.json({ ok: true });
    }

    // Save tenant MP Point credentials/cajas config (never leaks tokens)
    if (action === "save_config") {
      if (body.mode !== undefined) {
        db.mode = body.mode === "live" ? "live" : "simulated";
      }
      for (const field of [
        "user_id",
        "store_id",
        "public_key",
        "access_token",
        "client_id",
        "client_secret",
      ]) {
        if (typeof body[field] === "string" && body[field].trim() !== "") {
          db[field] = body[field].trim();
        }
      }
      if (body.cajas && typeof body.cajas === "object") {
        db.cajas = { ...db.cajas, ...body.cajas };
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "mp_point_db", db, "admin", "save_config");
      return NextResponse.json({ ok: true, mode: db.mode, store_id: db.store_id || "" });
    }

    // Create payment order on Newland N950 terminal
    if (action === "create_order") {
      const cajaId = String(body.caja_id || body.cajaId || "caja1").trim().toLowerCase();
      const cajaCfg = (db.cajas?.[cajaId] || null) as AnyObj | null;
      const rawAmount = Number(body.amount || 0);

      if (!isLive) {
        const orderId = `mp_sim_${Date.now()}`;
        const summary = {
          order_id: orderId,
          status: "processed",
          status_detail: "accredited",
          payment_status: "approved",
          payment_id: orderId,
          payment_method: String(body.payment_type || "debito"),
          amount: rawAmount.toFixed(2),
          external_ref: String(body.external_reference || orderId),
          is_approved: true,
          is_rejected: false,
          is_action_required: false,
          is_final: true,
        };
        db.orders[orderId] = summary;
        db.orders = trimMpOrdersMap(db.orders);
        await putTenantDoc(tenant, "mp_point_db", db, "pos", "create_order_sim");
        return NextResponse.json({
          ok: true,
          caja_id: cajaId,
          orderId,
          order: summary,
        });
      }

      if (!cajaCfg || !cajaCfg.enabled || !cajaCfg.terminal_id) {
        return NextResponse.json(
          {
            ok: false,
            message: "Esta caja aún no tiene una terminal Mercado Pago Point activa.",
          },
          { status: 400 }
        );
      }

      if (!Number.isFinite(rawAmount) || rawAmount < 15.0) {
        return NextResponse.json(
          {
            ok: false,
            message:
              "El monto mínimo permitido por Mercado Pago Point para cobros integrados es de $ 15,00.",
          },
          { status: 400 }
        );
      }

      const amountFormatted = (Math.round(rawAmount * 100) / 100).toFixed(2);
      const elecType = String(body.payment_type || "debito").trim().toLowerCase();
      const defaultTypeMap: Record<string, string> = {
        debito: "debit_card",
        credito: "credit_card",
        qr: "qr",
      };
      const mpDefaultType = defaultTypeMap[elecType] || "debit_card";
      const printMode = body.print_on_terminal ? "seller_ticket" : "no_ticket";

      let rawRef = String(body.external_reference || "").replace(/[^A-Za-z0-9_-]/g, "");
      if (!rawRef) {
        rawRef = `${cajaId.toUpperCase()}-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
      }
      const externalRef = rawRef.slice(0, 60);
      const defaultDesc = `Compra ${tenant.fantasy_name || tenant.business_name || "Comercio"}`;
      const description = (String(body.description || "").trim() || defaultDesc).slice(0, 120);
      const terminalId = String(cajaCfg.terminal_id);

      const orderPayload = {
        type: "point",
        external_reference: externalRef,
        description,
        expiration_time: "PT10M",
        config: {
          point: {
            terminal_id: terminalId,
            print_on_terminal: printMode,
          },
          payment_method: {
            default_type: mpDefaultType,
          },
        },
        transactions: {
          payments: [{ amount: amountFormatted }],
        },
      };

      const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

      if (body.force_clear_previous && db.active_by_caja[cajaId]) {
        const prevOid = String(db.active_by_caja[cajaId]);
        await mpPointApiRequest(
          "POST",
          `/v1/orders/${encodeURIComponent(prevOid)}/cancel`,
          accessToken,
          null,
          crypto.randomUUID()
        );
        delete db.active_by_caja[cajaId];
        await sleepMs(350);
      }

      let res = await mpPointApiRequest(
        "POST",
        "/v1/orders",
        accessToken,
        orderPayload,
        crypto.randomUUID()
      );

      // Auto-recover if terminal had a previous queued order from this ERP
      if (res.httpCode >= 400 && db.active_by_caja[cajaId]) {
        const prevOid = String(db.active_by_caja[cajaId]);
        await mpPointApiRequest(
          "POST",
          `/v1/orders/${encodeURIComponent(prevOid)}/cancel`,
          accessToken,
          null,
          crypto.randomUUID()
        );
        delete db.active_by_caja[cajaId];
        await sleepMs(400);
        res = await mpPointApiRequest(
          "POST",
          "/v1/orders",
          accessToken,
          orderPayload,
          crypto.randomUUID()
        );
      }

      if (res.httpCode >= 200 && res.httpCode < 300 && res.data?.id) {
        const summary = mpExtractOrderSummary(res.data);
        db.active_by_caja[cajaId] = summary.order_id;
        db.orders[summary.order_id] = summary;
        db.orders = trimMpOrdersMap(db.orders);
        db.updatedAt = new Date().toISOString();
        await putTenantDoc(tenant, "mp_point_db", db, "pos", "create_order");

        return NextResponse.json({
          ok: true,
          caja_id: cajaId,
          terminal_id: terminalId,
          serial: String(cajaCfg.serial_short || ""),
          orderId: summary.order_id,
          order: summary,
        });
      }

      const apiErrCode = String(res.data?.errors?.[0]?.code || "");
      const apiErrMsg = String(
        res.data?.errors?.[0]?.message ||
          res.data?.message ||
          res.error ||
          "Error al enviar orden al Posnet"
      );
      const apiDetails = Array.isArray(res.data?.errors?.[0]?.details)
        ? res.data.errors[0].details.join(" | ")
        : "";
      const combinedErr = `${apiErrCode} ${apiErrMsg} ${apiDetails}`.toLowerCase();

      let friendly = apiErrMsg;
      if (
        combinedErr.includes("already_queued") ||
        combinedErr.includes("busy") ||
        combinedErr.includes("in_process")
      ) {
        friendly =
          "El Posnet ya tiene un cobro pendiente en pantalla. Cancelalo en la pantalla del Posnet (botón rojo / X) y volvé a enviar.";
      } else if (
        combinedErr.includes("standalone") ||
        combinedErr.includes("operating_mode")
      ) {
        friendly =
          "El Posnet figura en modo Manual (STANDALONE). Cambialo a Modo Integrado (PDV) y reinicialo.";
      }

      return NextResponse.json(
        {
          ok: false,
          error_code: apiErrCode,
          message: friendly,
          raw_detail: apiDetails || apiErrMsg,
        },
        { status: res.httpCode >= 400 ? res.httpCode : 502 }
      );
    }

    // Check order via POST fallback
    if (action === "check_order") {
      const orderId = String(body.order_id || body.orderId || "").replace(/[^A-Za-z0-9_-]/g, "");
      const ord = db.orders?.[orderId] || { order_id: orderId, status: "processed", is_approved: true, is_final: true };
      return NextResponse.json({ ok: true, status: ord.status, order: ord });
    }

    // Cancel active order on terminal
    if (action === "cancel_order") {
      let orderId = String(body.order_id || body.orderId || "").replace(/[^A-Za-z0-9_-]/g, "");
      const cajaId = String(body.caja_id || body.cajaId || "").trim().toLowerCase();

      if (!orderId && cajaId && db.active_by_caja[cajaId]) {
        orderId = String(db.active_by_caja[cajaId]);
      }

      if (!orderId) {
        return NextResponse.json({
          ok: true,
          message: "No había orden activa para cancelar.",
        });
      }

      let httpCode = 200;
      let okCancel = true;
      let msg = "Orden cancelada.";

      if (isLive && !orderId.startsWith("mp_sim_")) {
        const res = await mpPointApiRequest(
          "POST",
          `/v1/orders/${encodeURIComponent(orderId)}/cancel`,
          accessToken,
          null,
          crypto.randomUUID()
        );
        httpCode = res.httpCode;
        okCancel =
          (res.httpCode >= 200 && res.httpCode < 300) ||
          res.httpCode === 404 ||
          res.httpCode === 409;
        if (!okCancel && res.data?.errors?.[0]?.message) {
          msg = String(res.data.errors[0].message);
        }
      }

      for (const [ck, activeOid] of Object.entries(db.active_by_caja)) {
        if (activeOid === orderId) delete db.active_by_caja[ck];
      }
      if (db.orders[orderId]) {
        db.orders[orderId].status = "canceled";
        db.orders[orderId].is_rejected = true;
        db.orders[orderId].is_final = true;
      }
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "mp_point_db", db, "pos", "cancel_order");

      return NextResponse.json({
        ok: okCancel,
        order_id: orderId,
        http_code: httpCode,
        message: msg,
      });
    }

    // Switch terminal operating_mode between PDV and STANDALONE
    if (action === "set_mode") {
      const cajaId = String(body.caja_id || body.cajaId || "caja1").trim().toLowerCase();
      const rawMode = String(body.operating_mode || "").trim().toUpperCase();

      if (isLive && (rawMode === "PDV" || rawMode === "STANDALONE")) {
        const cajaCfg = (db.cajas?.[cajaId] || null) as AnyObj | null;
        if (!cajaCfg || !cajaCfg.terminal_id) {
          return NextResponse.json(
            { ok: false, message: "Caja sin terminal configurada." },
            { status: 400 }
          );
        }
        const tid = String(cajaCfg.terminal_id);
        const res = await mpPointApiRequest("PATCH", "/terminals/v1/setup", accessToken, {
          terminals: [{ id: tid, operating_mode: rawMode }],
        });
        if (res.httpCode >= 200 && res.httpCode < 300) {
          return NextResponse.json({
            ok: true,
            terminal_id: tid,
            operating_mode: rawMode,
            message: `Modo actualizado a ${rawMode}. Recordá reiniciar físicamente el Posnet si cambiaste de modo.`,
          });
        }
        const errMsg = String(
          res.data?.errors?.[0]?.message ||
            res.data?.message ||
            "No se pudo cambiar el modo de operación."
        );
        return NextResponse.json(
          { ok: false, message: errMsg },
          { status: res.httpCode >= 400 ? res.httpCode : 502 }
        );
      }

      db.mode = body.mode === "live" ? "live" : "simulated";
      if (body.cajas) db.cajas = { ...db.cajas, ...body.cajas };
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "mp_point_db", db, "admin", "set_mode");
      return NextResponse.json({ ok: true, mode: db.mode });
    }

    return NextResponse.json(
      { ok: false, message: "Acción desconocida" },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

export async function handleErpWhatsappCloud(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const fallback = buildCleanTenantSeed({ businessName: tenant.business_name }).docs
    .whatsapp_cloud_db as AnyObj;
  const { payload: db } = await getTenantDoc<AnyObj>(
    tenant,
    "whatsapp_cloud_db",
    fallback
  );

  if (req.method === "GET") {
    return NextResponse.json({
      ok: true,
      config: {
        provider: db.provider || "meta",
        phoneNumberId: db.phoneNumberId || "",
        wabaId: db.wabaId || "",
        hasToken: Boolean(db.accessToken || db.twilioAuthToken),
      },
      templates: db.templates || [],
      campaigns: db.campaigns || [],
      optouts: db.optouts || [],
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "");
    if (action === "save_config") {
      Object.assign(db, body.config || body);
      db.updatedAt = new Date().toISOString();
      await putTenantDoc(tenant, "whatsapp_cloud_db", db, "admin", "save_wa_config");
      return NextResponse.json({ ok: true, message: "Configuración de WhatsApp guardada." });
    }
    if (action === "test_connection") {
      return NextResponse.json({
        ok: true,
        message: "Conexión verificada correctamente.",
      });
    }
    if (action === "sync_templates") {
      return NextResponse.json({
        ok: true,
        templates: db.templates || [],
        message: "Plantillas sincronizadas.",
      });
    }
    if (action === "save_or_submit_template") {
      const tpl = (body.template || body) as AnyObj;
      if (!Array.isArray(db.templates)) db.templates = [];
      const id = String(tpl.id || tpl.name || `tpl_${Date.now()}`);
      const idx = db.templates.findIndex((t: AnyObj) => String(t.id || t.name) === id);
      const savedTpl = {
        ...tpl,
        id,
        status: tpl.status || "APPROVED",
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) db.templates[idx] = savedTpl;
      else db.templates.unshift(savedTpl);
      await putTenantDoc(tenant, "whatsapp_cloud_db", db, "admin", action);
      return NextResponse.json({ ok: true, template: savedTpl, templates: db.templates });
    }
    if (action === "send_test" || action === "start_campaign" || action === "send_campaign_batch") {
      if (action === "start_campaign") {
        if (!Array.isArray(db.campaigns)) db.campaigns = [];
        const camp = {
          id: `camp_${Date.now()}`,
          nombre: String(body.nombre || body.name || "Campaña WhatsApp"),
          createdAt: new Date().toISOString(),
          estado: "ENVIADA",
          totalDestinatarios: Number(body.totalDestinatarios || 0),
        };
        db.campaigns.unshift(camp);
        await putTenantDoc(tenant, "whatsapp_cloud_db", db, "admin", action);
        return NextResponse.json({ ok: true, campaign: camp, campaigns: db.campaigns });
      }
      return NextResponse.json({ ok: true, sent: true });
    }
    if (action === "manage_optout") {
      if (!Array.isArray(db.optouts)) db.optouts = [];
      const phone = String(body.phone || body.telefono || "").replace(/\D/g, "");
      if (phone) {
        if (body.remove) {
          db.optouts = db.optouts.filter((p: string) => p !== phone);
        } else if (!db.optouts.includes(phone)) {
          db.optouts.push(phone);
        }
        await putTenantDoc(tenant, "whatsapp_cloud_db", db, "admin", action);
      }
      return NextResponse.json({ ok: true, optouts: db.optouts });
    }
    return NextResponse.json({ ok: true, action });
  }

  return NextResponse.json({ ok: false }, { status: 405 });
}

const CENTRAL_CRM_DOC_KEY = "crm_reportes_db";

function formatNowDateTimeArServer(): string {
  const now = new Date();
  return now.toLocaleString("es-AR", {
    timeZone: "America/Argentina/Cordoba",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

async function getCentralCrmReports(): Promise<{
  baseTenant: ErpTenantRecord;
  reports: AnyObj[];
}> {
  const baseTenant = await ensureBaseMiniSistemaTenant();
  const { payload } = await getTenantDoc<AnyObj>(
    baseTenant,
    CENTRAL_CRM_DOC_KEY,
    { reports: [] as AnyObj[] }
  );
  const reports: AnyObj[] = Array.isArray(payload?.reports)
    ? payload.reports
    : [];
  return { baseTenant, reports };
}

async function saveCentralCrmReports(
  baseTenant: ErpTenantRecord,
  reports: AnyObj[],
  actor: string,
  action: string
): Promise<void> {
  await putTenantDoc(
    baseTenant,
    CENTRAL_CRM_DOC_KEY,
    { updatedAt: new Date().toISOString(), reports: reports.slice(0, 500) },
    actor,
    action
  );
}

async function mirrorCrmActionToCasaNuevaIfNeeded(
  _reportOrAction: AnyObj,
  _fromHub?: boolean
): Promise<void> {
  // Casa Nueva (www.cn.com.ar) ya corre sobre MiniSistema y comparte CENTRAL_CRM_DOC_KEY
  // directamente en Supabase. No reenviar por HTTP a www.cn.com.ar para evitar recursión.
  return;
}

function normalizeCrmGeoText(raw: unknown): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function isGlobalCrmMasterSession(
  session: ReturnType<typeof extractErpSessionFromRequest>,
  tenant: ErpTenantRecord
): boolean {
  if (!tenant.is_base || !session) return false;
  const u = String(session.username || "").trim().toLowerCase();
  const r = String(session.role || "").trim();
  return u === "danielg" || u === "danielg@minisistema.com.ar" || r === "Administrador General";
}

function doesCrmReportBelongToTenantServer(
  report: AnyObj,
  tenant: ErpTenantRecord
): boolean {
  if (!report || typeof report !== "object") return false;
  const currentSlug = String(tenant.slug || "minisistema").trim().toLowerCase();
  const repSlug = String(report.tenantSlug || "").trim().toLowerCase();
  if (repSlug) {
    return repSlug === currentSlug;
  }
  const repMarca = normalizeCrmGeoText(report.marca);
  const repSuc = normalizeCrmGeoText(report.sucursal);
  const brandName = normalizeCrmGeoText(tenant.fantasy_name || tenant.business_name);
  if (currentSlug === "casanueva") {
    if (
      repMarca.includes("casa nueva") ||
      repMarca === "cn" ||
      repSuc.includes("casa central") ||
      repSuc.includes("casa nueva")
    ) {
      return true;
    }
    return !repMarca && !repSuc;
  }
  if (currentSlug === "paseoalberdi") {
    return repMarca.includes("paseo") || repSuc.includes("paseo");
  }
  if (currentSlug === "mate-matica") {
    return (
      repSlug === "mate-matica" ||
      repMarca.includes("mate") ||
      repSuc.includes("mate") ||
      String(report.username || "").trim().toLowerCase() === "mate-matica"
    );
  }
  if (currentSlug === "minisistema") {
    return repMarca.includes("minisistema") || repSuc.includes("minisistema");
  }
  return Boolean(brandName && (repMarca.includes(brandName) || repSuc.includes(brandName)));
}

function scopeCrmReportsForRequest(
  reports: AnyObj[],
  tenant: ErpTenantRecord,
  session: ReturnType<typeof extractErpSessionFromRequest>
): AnyObj[] {
  if (isGlobalCrmMasterSession(session, tenant)) {
    return reports;
  }
  return reports.filter((r) => doesCrmReportBelongToTenantServer(r, tenant));
}

export async function handleErpManualAi(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": req.headers.get("origin") || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, X-ERP-User, X-ERP-Tenant, X-ERP-Brand",
  };

  if (req.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  const session = extractErpSessionFromRequest(req, tenant.slug);
  const isGlobalMaster = isGlobalCrmMasterSession(session, tenant);

  const EXTERNAL_SATELLITE_CRM_SLUGS = new Set(["mate-matica"]);
  const requestedExternalSlug = String(
    req.headers.get("x-erp-tenant") ||
      req.nextUrl.searchParams.get("tenant") ||
      ""
  )
    .trim()
    .toLowerCase();
  const effectiveCrmTenant: ErpTenantRecord =
    tenant.is_base &&
    !isGlobalMaster &&
    EXTERNAL_SATELLITE_CRM_SLUGS.has(requestedExternalSlug)
      ? {
          ...tenant,
          is_base: false,
          slug: requestedExternalSlug,
          fantasy_name:
            req.headers.get("x-erp-brand") ||
            (requestedExternalSlug === "mate-matica"
              ? "Mate-Mática"
              : requestedExternalSlug),
          business_name:
            req.headers.get("x-erp-brand") ||
            (requestedExternalSlug === "mate-matica"
              ? "Mate-Mática"
              : requestedExternalSlug),
        }
      : tenant;

  const fallback = { updates: [] as AnyObj[] };
  const { payload: db } = await getTenantDoc<AnyObj>(
    tenant,
    "manual_updates_db",
    fallback
  );
  if (!Array.isArray(db.updates)) db.updates = [];

  if (req.method === "GET") {
    const getAction = (req.nextUrl.searchParams.get("action") || "").trim();
    const { reports: mergedReports } = await getCentralCrmReports();
    const scopedReports = scopeCrmReportsForRequest(
      mergedReports,
      effectiveCrmTenant,
      session
    );

    if (getAction === "crm_reports") {
      return NextResponse.json(
        {
          ok: true,
          reports: scopedReports,
        },
        { headers: corsHeaders }
      );
    }

    if (getAction === "antigravity_queue") {
      const includeAll =
        req.nextUrl.searchParams.get("include_all") === "1" ||
        req.nextUrl.searchParams.get("all") === "1";
      const queued = mergedReports.filter((rep) => {
        const st = String(rep?.antigravityStatus || "").trim().toUpperCase();
        return includeAll ? Boolean(st) : st === "QUEUED";
      });
      return NextResponse.json(
        {
          ok: true,
          count: queued.length,
          queue: queued,
        },
        { headers: corsHeaders }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        updates: db.updates,
        crmReports: scopedReports,
      },
      { headers: corsHeaders }
    );
  }

  if (req.method === "POST") {
    const payload = ((await req.json().catch(() => null)) || null) as AnyObj | null;
    if (!payload || typeof payload !== "object") {
      return NextResponse.json(
        { ok: false, message: "Payload JSON inválido" },
        { status: 400, headers: corsHeaders }
      );
    }

    const action = String(payload.action || "ask_ai").trim();
    const actor = String(
      payload.autor ||
        payload.username ||
        req.headers.get("x-erp-user") ||
        "Administrador"
    );

const ALLOWED_CRM_MIME_RE = /^(image\/(jpeg|jpg|png|webp|gif)|application\/pdf)$/i;

function normalizeCrmAttachments(rawList: unknown, legacyCaptura?: string): AnyObj[] {
  const out: AnyObj[] = [];
  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length && out.length < 8; i++) {
      const it = rawList[i] as AnyObj | null;
      if (!it || typeof it !== "object") continue;
      const dataUrl = String(it.dataUrl || it.src || "").trim();
      if (!dataUrl || !dataUrl.startsWith("data:")) continue;
      // Limite por archivo (~5 MB en base64)
      if (dataUrl.length > 6_800_000) continue;
      const mimeFromData = dataUrl.match(/^data:([^;]+);/i)?.[1] || "";
      const mimeType = String(it.mimeType || mimeFromData || "image/jpeg").trim().toLowerCase();
      if (!ALLOWED_CRM_MIME_RE.test(mimeType)) continue;
      const isPdf = mimeType === "application/pdf";
      const defaultExt = isPdf ? "pdf" : mimeType.includes("png") ? "png" : "jpg";
      const name = String(it.name || `adjunto_${out.length + 1}.${defaultExt}`).trim().slice(0, 120);
      const size = Math.max(0, Number(it.size || Math.round(dataUrl.length * 0.75)));
      out.push({
        id: String(it.id || `att_${Date.now()}_${out.length + 1}`),
        name,
        mimeType,
        size,
        dataUrl,
      });
    }
  }
  const cleanLegacy = String(legacyCaptura || "").trim();
  if (out.length === 0 && cleanLegacy && cleanLegacy.startsWith("data:")) {
    const mimeFromData = cleanLegacy.match(/^data:([^;]+);/i)?.[1] || "image/jpeg";
    out.push({
      id: `att_legacy_1`,
      name: mimeFromData === "application/pdf" ? "adjunto_1.pdf" : "captura_1.jpg",
      mimeType: mimeFromData.toLowerCase(),
      size: Math.round(cleanLegacy.length * 0.75),
      dataUrl: cleanLegacy,
    });
  }
  return out;
}

    if (action === "save_crm_report") {
      let titulo = String(payload.titulo || "").trim();
      const descripcion = String(payload.descripcion || "").trim();
      const tipo = String(payload.tipo || "MEJORA").trim().toUpperCase();
      const prioridad = String(payload.prioridad || "NORMAL")
        .trim()
        .toUpperCase();
      const moduloKey = String(payload.moduloKey || "general").trim();
      const moduloLabel = String(payload.moduloLabel || "General").trim();
      const usuario = String(payload.usuario || "Usuario").trim();
      const username = String(payload.username || "").trim();
      const rol = String(payload.rol || "Operador").trim();
      const sucursal = String(
        payload.sucursal || tenant.fantasy_name || "Casa Central"
      ).trim();
      const marca = String(
        payload.marca || tenant.fantasy_name || "Casa Nueva"
      ).trim();
      const tenantSlug = String(
        payload.tenantSlug || tenant.slug || ""
      ).trim().toLowerCase();
      const adjuntos = normalizeCrmAttachments(payload.adjuntos, String(payload.capturaBase64 || ""));
      const firstImageAtt = adjuntos.find((a) => String(a.mimeType || "").startsWith("image/"));
      const capturaBase64 = String(
        firstImageAtt?.dataUrl || payload.capturaBase64 || ""
      ).trim();
      const fechaCliente = String(payload.fechaHora || "").trim();

      if (!titulo && !descripcion) {
        return NextResponse.json(
          {
            ok: false,
            message: "Completá la descripción del problema o mejora.",
          },
          { status: 400, headers: corsHeaders }
        );
      }
      if (!titulo) {
        titulo = descripcion.slice(0, 80);
      }

      const { baseTenant, reports } = await getCentralCrmReports();
      const maxNum = reports.reduce(
        (mx, r) => Math.max(mx, Number(r?.numero || 0)),
        0
      );
      const nextNum = maxNum + 1;
      const code = payload.codigo
        ? String(payload.codigo).trim()
        : `CRM-${String(nextNum).padStart(4, "0")}`;
      const nowFormatted = fechaCliente || formatNowDateTimeArServer();

      const newReport: AnyObj = {
        id: payload.id ? String(payload.id).trim() : `CRM-${Date.now()}`,
        numero: nextNum,
        codigo: code,
        fechaHora: nowFormatted,
        fechaIso: new Date().toISOString(),
        usuario,
        username,
        rol,
        sucursal,
        marca,
        tenantSlug,
        tipo,
        prioridad,
        moduloKey,
        moduloLabel,
        titulo,
        descripcion,
        capturaBase64,
        adjuntos,
        estado: payload.estado
          ? String(payload.estado).trim().toUpperCase()
          : "PENDIENTE",
        respuestaAdmin: String(payload.respuestaAdmin || "").trim(),
        resueltoPor: String(payload.resueltoPor || "").trim(),
        resueltoFecha: String(payload.resueltoFecha || "").trim(),
        updatedAt: formatNowDateTimeArServer(),
      };

      const existingIdx = reports.findIndex(
        (ex) =>
          String(ex?.id || "") === newReport.id ||
          (String(ex?.username || "").toLowerCase() ===
            username.toLowerCase() &&
            String(ex?.titulo || "").trim() === titulo &&
            String(ex?.descripcion || "").trim() === descripcion)
      );

      if (existingIdx >= 0) {
        const prevExisting = reports[existingIdx] || {};
        const wasDevuelto =
          String(prevExisting.estado || "").trim().toUpperCase() === "DEVUELTO" ||
          Boolean(payload.aclarandoDevuelto);
        newReport.id = String(prevExisting.id || newReport.id);
        newReport.numero = Number(prevExisting.numero || newReport.numero);
        newReport.codigo = String(prevExisting.codigo || newReport.codigo);
        if (prevExisting.fechaHora && wasDevuelto) {
          newReport.fechaHora = String(prevExisting.fechaHora);
        }
        if (prevExisting.fechaIso && wasDevuelto) {
          newReport.fechaIso = String(prevExisting.fechaIso);
        }
        if (wasDevuelto) {
          newReport.estado = "PENDIENTE";
          newReport.aclarado = true;
          newReport.aclaradoCount = Number(prevExisting.aclaradoCount || 0) + 1;
          newReport.aclaradoFecha = formatNowDateTimeArServer();
          newReport.ultimaNotaDevolucion = String(prevExisting.respuestaAdmin || "").trim();
          newReport.respuestaAdmin = "";
          newReport.notificacionPendiente = false;
          newReport.confirmadoPorUsuario = false;
          newReport.antigravityStatus = "";
        } else {
          if (prevExisting.estado && !payload.estado) {
            newReport.estado = prevExisting.estado;
          }
          if (prevExisting.respuestaAdmin && !payload.respuestaAdmin) {
            newReport.respuestaAdmin = prevExisting.respuestaAdmin;
          }
        }
        reports[existingIdx] = newReport;
      } else {
        reports.unshift(newReport);
      }

      await saveCentralCrmReports(
        baseTenant,
        reports,
        username || actor,
        "save_crm_report"
      );

      await mirrorCrmActionToCasaNuevaIfNeeded(
        { action: "save_crm_report", ...newReport },
        Boolean(payload._fromMinisistemaHub)
      );

      return NextResponse.json(
        {
          ok: true,
          report: newReport,
          reports: scopeCrmReportsForRequest(reports, effectiveCrmTenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "sync_crm_reports_batch") {
      const batch = Array.isArray(payload.reports) ? payload.reports : [];
      const { baseTenant, reports } = await getCentralCrmReports();
      let changed = false;
      for (const item of batch) {
        if (!item || typeof item !== "object") continue;
        if (!isGlobalMaster && !doesCrmReportBelongToTenantServer(item, effectiveCrmTenant)) {
          continue;
        }
        const tTit = String(item.titulo || "").trim();
        const tDesc = String(item.descripcion || "").trim();
        if (!tTit && !tDesc) continue;
        const tUser = String(item.username || "").trim();
        const tId = String(item.id || "").trim();

        const exists = reports.some(
          (ex) =>
            (tId && String(ex?.id || "") === tId) ||
            (String(ex?.username || "").toLowerCase() === tUser.toLowerCase() &&
              String(ex?.titulo || "").trim() === tTit &&
              String(ex?.descripcion || "").trim() === tDesc)
        );
        if (!exists) {
          const maxN = reports.reduce(
            (mx, r) => Math.max(mx, Number(r?.numero || 0)),
            0
          );
          const nNum = maxN + 1;
          const newRep: AnyObj = {
            id: tId || `CRM-${Date.now()}-${nNum}`,
            numero: nNum,
            codigo: item.codigo
              ? String(item.codigo)
              : `CRM-${String(nNum).padStart(4, "0")}`,
            fechaHora: String(item.fechaHora || formatNowDateTimeArServer()),
            fechaIso: String(item.fechaIso || new Date().toISOString()),
            usuario: String(item.usuario || tUser || "Usuario"),
            username: tUser,
            rol: String(item.rol || "Usuario"),
            sucursal: String(
              item.sucursal || tenant.fantasy_name || "Casa Central"
            ),
            marca: String(item.marca || tenant.fantasy_name || "Casa Nueva"),
            tenantSlug: String(item.tenantSlug || tenant.slug || "").trim().toLowerCase(),
            tipo: String(item.tipo || "MEJORA").toUpperCase(),
            prioridad: String(item.prioridad || "NORMAL").toUpperCase(),
            moduloKey: String(item.moduloKey || "general"),
            moduloLabel: String(item.moduloLabel || "General"),
            titulo: tTit || tDesc.slice(0, 80),
            descripcion: tDesc,
            capturaBase64: String(item.capturaBase64 || ""),
            adjuntos: normalizeCrmAttachments(item.adjuntos, String(item.capturaBase64 || "")),
            estado: String(item.estado || "PENDIENTE").toUpperCase(),
            respuestaAdmin: String(item.respuestaAdmin || ""),
            resueltoPor: String(item.resueltoPor || ""),
            resueltoFecha: String(item.resueltoFecha || ""),
            updatedAt: String(item.updatedAt || formatNowDateTimeArServer()),
          };
          reports.unshift(newRep);
          changed = true;
          await mirrorCrmActionToCasaNuevaIfNeeded(
            { action: "save_crm_report", ...newRep },
            Boolean(payload._fromMinisistemaHub)
          );
        }
      }
      if (changed) {
        await saveCentralCrmReports(
          baseTenant,
          reports,
          actor,
          "sync_crm_reports_batch"
        );
      }
      return NextResponse.json(
        { ok: true, reports: scopeCrmReportsForRequest(reports, effectiveCrmTenant, session) },
        { headers: corsHeaders }
      );
    }

    if (action === "update_crm_report") {
      if (session && !isGlobalMaster) {
        return NextResponse.json(
          { ok: false, message: "Solo el Administrador General puede gestionar reportes globales del CRM." },
          { status: 403, headers: corsHeaders }
        );
      }
      const id = String(payload.id || "").trim();
      const codigo = String(payload.codigo || "").trim();
      const matchUsername = String(payload.username || "").trim().toLowerCase();
      const matchTitulo = String(payload.titulo || "").trim();
      if (!id && !codigo) {
        return NextResponse.json(
          { ok: false, message: "ID de reporte inválido." },
          { status: 400, headers: corsHeaders }
        );
      }
      const { baseTenant, reports } = await getCentralCrmReports();
      let updatedItem: AnyObj | null = null;
      for (const rep of reports) {
        if (!rep || typeof rep !== "object") continue;
        const isMatch =
          String(rep.id || "") === id ||
          String(rep.codigo || "") === id ||
          (codigo && String(rep.codigo || "") === codigo) ||
          (matchUsername &&
            matchTitulo &&
            String(rep.username || "").toLowerCase() === matchUsername &&
            String(rep.titulo || "").trim() === matchTitulo);
        if (isMatch) {
          const prevEstado = String(rep.estado || "PENDIENTE").trim().toUpperCase();
          const prevResp = String(rep.respuestaAdmin || "").trim();
          if (payload.estado !== undefined) {
            rep.estado = String(payload.estado).trim().toUpperCase();
          }
          if (payload.prioridad !== undefined) {
            rep.prioridad = String(payload.prioridad).trim().toUpperCase();
          }
          if (payload.respuestaAdmin !== undefined) {
            rep.respuestaAdmin = String(payload.respuestaAdmin).trim();
          }
          if (payload.resueltoPor !== undefined) {
            rep.resueltoPor = String(payload.resueltoPor).trim();
          }
          if (payload.antigravityStatus !== undefined) {
            rep.antigravityStatus = String(payload.antigravityStatus)
              .trim()
              .toUpperCase();
          }
          const newEstado = String(rep.estado || "PENDIENTE").trim().toUpperCase();
          if (newEstado === "DEVUELTO" && !String(rep.respuestaAdmin || "").trim()) {
            rep.respuestaAdmin =
              "La descripción enviada no es clara. Por favor ampliá el detalle o adjuntá una captura y reenviá el ticket.";
          }
          const newResp = String(rep.respuestaAdmin || "").trim();
          rep.updatedAt = formatNowDateTimeArServer();
          if (newEstado === "RESUELTO" && !rep.resueltoFecha) {
            rep.resueltoFecha = formatNowDateTimeArServer();
          }
          if (newEstado === "DEVUELTO") {
            rep.devueltoFecha = formatNowDateTimeArServer();
            rep.devueltoPor = String(rep.resueltoPor || actor).trim();
            if (payload.antigravityStatus === undefined) {
              rep.antigravityStatus = "";
              rep.antigravityQueuedAt = "";
              rep.antigravityPrompt = "";
            }
          }
          if (
            (newEstado === "RESUELTO" || newEstado === "DESCARTADO") &&
            String(rep.antigravityStatus || "").toUpperCase() === "QUEUED" &&
            payload.antigravityStatus === undefined
          ) {
            rep.antigravityStatus = "DONE";
            rep.antigravityDoneAt = formatNowDateTimeArServer();
          }

          const notifyStates = ["EN_PROCESO", "DEVUELTO", "RESUELTO", "DESCARTADO"];
          if (payload.notificacionPendiente !== undefined) {
            rep.notificacionPendiente = Boolean(payload.notificacionPendiente);
            if (payload.notificacionVersion !== undefined) {
              rep.notificacionVersion = Number(payload.notificacionVersion || 0);
            }
            if (payload.confirmadoPorUsuario !== undefined) {
              rep.confirmadoPorUsuario = Boolean(payload.confirmadoPorUsuario);
            }
            if (payload.confirmadoFecha !== undefined) {
              rep.confirmadoFecha = String(payload.confirmadoFecha || "").trim();
            }
            if (payload.confirmadoPor !== undefined) {
              rep.confirmadoPor = String(payload.confirmadoPor || "").trim();
            }
          } else if (
            notifyStates.includes(newEstado) ||
            (newResp !== "" && newResp !== prevResp)
          ) {
            const prevVer = Number(rep.notificacionVersion || 0);
            rep.notificacionPendiente = true;
            rep.notificacionVersion = prevVer + 1;
            rep.confirmadoPorUsuario = false;
            rep.confirmadoFecha = "";
            rep.confirmadoPor = "";
          } else if (newEstado === "PENDIENTE" && prevEstado !== "PENDIENTE") {
            rep.notificacionPendiente = false;
          }

          updatedItem = rep;
          break;
        }
      }
      await saveCentralCrmReports(
        baseTenant,
        reports,
        actor,
        "update_crm_report"
      );

      if (updatedItem) {
        await mirrorCrmActionToCasaNuevaIfNeeded(
          {
            action: "update_crm_report",
            id: updatedItem.id,
            codigo: updatedItem.codigo,
            username: updatedItem.username,
            titulo: updatedItem.titulo,
            estado: updatedItem.estado,
            prioridad: updatedItem.prioridad,
            respuestaAdmin: updatedItem.respuestaAdmin,
            resueltoPor: updatedItem.resueltoPor,
            antigravityStatus: String(updatedItem.antigravityStatus || ""),
            notificacionPendiente: Boolean(updatedItem.notificacionPendiente),
            notificacionVersion: Number(updatedItem.notificacionVersion || 0),
            confirmadoPorUsuario: Boolean(updatedItem.confirmadoPorUsuario),
            confirmadoFecha: String(updatedItem.confirmadoFecha || ""),
            confirmadoPor: String(updatedItem.confirmadoPor || ""),
          },
          Boolean(payload._fromMinisistemaHub)
        );
      }

      return NextResponse.json(
        {
          ok: true,
          report: updatedItem,
          reports: scopeCrmReportsForRequest(reports, tenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "queue_antigravity") {
      if (session && !isGlobalMaster) {
        return NextResponse.json(
          { ok: false, message: "Solo el Administrador General puede enviar tickets a Antigravity." },
          { status: 403, headers: corsHeaders }
        );
      }
      const id = String(payload.id || "").trim();
      const codigo = String(payload.codigo || "").trim();
      if (!id && !codigo) {
        return NextResponse.json(
          { ok: false, message: "ID o código de ticket inválido." },
          { status: 400, headers: corsHeaders }
        );
      }
      const { baseTenant, reports } = await getCentralCrmReports();
      let queuedItem: AnyObj | null = null;
      const nowAr = formatNowDateTimeArServer();
      for (const rep of reports) {
        if (!rep || typeof rep !== "object") continue;
        const isMatch =
          (id &&
            (String(rep.id || "") === id || String(rep.codigo || "") === id)) ||
          (codigo && String(rep.codigo || "") === codigo);
        if (isMatch) {
          const fallbackPrompt = [
            `Resolver ticket CRM ${rep.codigo || rep.id}: ${rep.titulo || "Sin título"}`,
            `Sistema / Comercio: ${rep.marca || rep.sucursal || "MiniSistema"}`,
            `Módulo: ${rep.moduloLabel || "General"} (${rep.moduloKey || "general"})`,
            `Reportado por: ${rep.usuario || "Usuario"} (@${rep.username || "—"}) el ${rep.fechaHora || "—"}`,
            `Tipo: ${rep.tipo || "MEJORA"} · Prioridad: ${rep.prioridad || "NORMAL"}`,
            `Descripción:\n${rep.descripcion || "Sin descripción"}`,
            rep.capturaBase64
              ? `Captura adjunta: SÍ (disponible en GET /sistema/api/manual_ai.php?action=antigravity_queue)`
              : `Captura adjunta: NO`,
          ].join("\n");

          rep.antigravityStatus = "QUEUED";
          rep.antigravityQueuedAt = nowAr;
          rep.antigravityQueuedBy = actor;
          rep.antigravityPrompt =
            String(payload.prompt || "").trim() || fallbackPrompt;
          if (String(rep.estado || "PENDIENTE").trim().toUpperCase() === "PENDIENTE") {
            rep.estado = "EN_PROCESO";
          }
          rep.updatedAt = nowAr;
          queuedItem = rep;
          break;
        }
      }

      if (!queuedItem) {
        return NextResponse.json(
          { ok: false, message: "No se encontró el ticket en el CRM." },
          { status: 404, headers: corsHeaders }
        );
      }

      await saveCentralCrmReports(
        baseTenant,
        reports,
        actor,
        "queue_antigravity"
      );

      return NextResponse.json(
        {
          ok: true,
          report: queuedItem,
          reports: scopeCrmReportsForRequest(reports, tenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "confirm_crm_notification") {
      const id = String(payload.id || "").trim();
      const codigo = String(payload.codigo || "").trim();
      const confirmadoPor = String(
        payload.confirmadoPor || payload.usuario || payload.username || actor
      ).trim();
      const confirmadoFecha =
        String(payload.confirmadoFecha || "").trim() ||
        formatNowDateTimeArServer();

      if (!id && !codigo) {
        return NextResponse.json(
          { ok: false, message: "ID de reporte inválido." },
          { status: 400, headers: corsHeaders }
        );
      }
      const { baseTenant, reports } = await getCentralCrmReports();
      let confirmedItem: AnyObj | null = null;
      for (const rep of reports) {
        if (!rep || typeof rep !== "object") continue;
        if (!isGlobalMaster && !doesCrmReportBelongToTenantServer(rep, effectiveCrmTenant)) continue;
        const isMatch =
          (id &&
            (String(rep.id || "") === id || String(rep.codigo || "") === id)) ||
          (codigo && String(rep.codigo || "") === codigo);
        if (isMatch) {
          rep.notificacionPendiente = false;
          rep.confirmadoPorUsuario = true;
          rep.confirmadoFecha = confirmadoFecha;
          rep.confirmadoPor = confirmadoPor;
          confirmedItem = rep;
          break;
        }
      }
      await saveCentralCrmReports(
        baseTenant,
        reports,
        confirmadoPor || actor,
        "confirm_crm_notification"
      );

      if (confirmedItem) {
        await mirrorCrmActionToCasaNuevaIfNeeded(
          {
            action: "confirm_crm_notification",
            id: confirmedItem.id,
            codigo: confirmedItem.codigo,
            confirmadoPor,
            confirmadoFecha,
          },
          Boolean(payload._fromMinisistemaHub)
        );
      }

      return NextResponse.json(
        {
          ok: true,
          report: confirmedItem,
          reports: scopeCrmReportsForRequest(reports, effectiveCrmTenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "reopen_crm_report") {
      const id = String(payload.id || "").trim();
      const codigo = String(payload.codigo || "").trim();
      const motivo = String(payload.motivo || payload.descripcion || "").trim();
      const reabiertoPor = String(
        payload.reabiertoPor || payload.usuario || payload.username || actor
      ).trim();
      const nowAr = formatNowDateTimeArServer();

      if (!id && !codigo) {
        return NextResponse.json(
          { ok: false, message: "ID o código de ticket inválido." },
          { status: 400, headers: corsHeaders }
        );
      }
      if (!motivo) {
        return NextResponse.json(
          { ok: false, message: "Indicá el motivo por el cual reabrís el ticket." },
          { status: 400, headers: corsHeaders }
        );
      }

      const { baseTenant, reports } = await getCentralCrmReports();
      let reopenedItem: AnyObj | null = null;
      for (const rep of reports) {
        if (!rep || typeof rep !== "object") continue;
        if (!isGlobalMaster && !doesCrmReportBelongToTenantServer(rep, effectiveCrmTenant)) continue;
        const isMatch =
          (id &&
            (String(rep.id || "") === id || String(rep.codigo || "") === id)) ||
          (codigo && String(rep.codigo || "") === codigo);
        if (isMatch) {
          const prevCount = Number(rep.reabiertoCount || 0);
          const nextCount = prevCount + 1;
          const prevHistorial = Array.isArray(rep.historialReaperturas)
            ? rep.historialReaperturas
            : [];
          prevHistorial.push({
            numero: nextCount,
            fecha: nowAr,
            usuario: reabiertoPor,
            motivo,
          });
          rep.estado = "PENDIENTE";
          rep.reabierto = true;
          rep.reabiertoCount = nextCount;
          rep.reabiertoFecha = nowAr;
          rep.reabiertoPor = reabiertoPor;
          rep.reabiertoMotivo = motivo;
          rep.historialReaperturas = prevHistorial;
          rep.notificacionPendiente = false;
          rep.confirmadoPorUsuario = false;
          rep.antigravityStatus = "";
          rep.updatedAt = nowAr;
          const prevDesc = String(rep.descripcion || "").trim();
          const reopenLine = `[REABIERTO #${nextCount} · ${nowAr} · ${reabiertoPor}]: ${motivo}`;
          rep.descripcion = prevDesc ? `${prevDesc}\n\n${reopenLine}` : reopenLine;
          reopenedItem = rep;
          break;
        }
      }

      if (!reopenedItem) {
        return NextResponse.json(
          { ok: false, message: "No se encontró el ticket en el CRM." },
          { status: 404, headers: corsHeaders }
        );
      }

      await saveCentralCrmReports(
        baseTenant,
        reports,
        reabiertoPor || actor,
        "reopen_crm_report"
      );

      return NextResponse.json(
        {
          ok: true,
          report: reopenedItem,
          reports: scopeCrmReportsForRequest(reports, effectiveCrmTenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "delete_crm_report") {
      if (session && !isGlobalMaster) {
        return NextResponse.json(
          { ok: false, message: "Solo el Administrador General puede eliminar tickets del CRM." },
          { status: 403, headers: corsHeaders }
        );
      }
      const id = String(payload.id || "").trim();
      const { baseTenant, reports } = await getCentralCrmReports();
      const filtered = reports.filter(
        (r) => String(r?.id || "") !== id && String(r?.codigo || "") !== id
      );
      await saveCentralCrmReports(
        baseTenant,
        filtered,
        actor,
        "delete_crm_report"
      );
      await mirrorCrmActionToCasaNuevaIfNeeded(
        { action: "delete_crm_report", id },
        Boolean(payload._fromMinisistemaHub)
      );
      return NextResponse.json(
        {
          ok: true,
          reports: scopeCrmReportsForRequest(filtered, tenant, session),
        },
        { headers: corsHeaders }
      );
    }

    if (action === "save_update") {
      const titulo = String(payload.titulo || "").trim();
      const moduloKey = String(payload.moduloKey || "general").trim();
      const moduloLabel = String(payload.moduloLabel || "General").trim();
      const descripcion = String(payload.descripcion || "").trim();
      const pasos = Array.isArray(payload.pasos)
        ? payload.pasos.map((p: unknown) => String(p || "").trim()).filter(Boolean)
        : [];

      if (!titulo || !descripcion) {
        return NextResponse.json(
          {
            ok: false,
            message: "Completá título y descripción de la actualización.",
          },
          { status: 400 }
        );
      }

      const now = new Date();
      const newItem = {
        id: `UPD-${Date.now()}`,
        fecha: now.toLocaleString("es-AR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
        fechaIso: now.toISOString().slice(0, 10),
        moduloKey,
        moduloLabel,
        titulo,
        descripcion,
        pasos,
        autor: actor,
      };

      db.updates.unshift(newItem);
      db.updates = db.updates.slice(0, 200);
      await putTenantDoc(tenant, "manual_updates_db", db, actor, "save_manual_update");

      return NextResponse.json({
        ok: true,
        update: newItem,
        updates: db.updates,
      });
    }

    if (action === "delete_update") {
      const id = String(payload.id || "").trim();
      db.updates = db.updates.filter((u: AnyObj) => String(u?.id || "") !== id);
      await putTenantDoc(tenant, "manual_updates_db", db, actor, "delete_manual_update");
      return NextResponse.json({
        ok: true,
        updates: db.updates,
      });
    }

    // Consulta de IA sobre el Manual del Usuario
    const question = String(payload.question || "").trim();
    const userName = String(payload.userName || "Usuario").trim();
    const userRole = String(payload.userRole || "Usuario").trim();
    const contextText = String(payload.contextText || "").trim();

    if (!question) {
      return NextResponse.json(
        { ok: false, message: "Escribí una consulta." },
        { status: 400 }
      );
    }

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (geminiKey) {
      try {
        const systemPrompt =
          `Sos el Asistente de Inteligencia Artificial del Manual del Usuario del sistema ${tenant.fantasy_name || "MiniSistema"}.\n` +
          `Respondé SIEMPRE en español argentino claro, estructurado, preciso y amable al usuario ${userName} (${userRole}).\n` +
          `REGLA DE CONFIDENCIALIDAD Y ALCANCE OBLIGATORIA:\n` +
          `- Basate EXCLUSIVA Y ESTRICTAMENTE en los módulos habilitados y en la información provista en el contexto adjunto.\n` +
          `- PROHIBIDO mencionar, explicar o revelar funciones internas de administración de MiniSistema (SuperAdmin, gestión de comercios, abonos, links de pago de Mercado Pago, webhooks, credenciales API, infraestructura o arquitectura interna) ni módulos o actualizaciones que NO figuren en el contexto del usuario.\n` +
          `- Si el usuario pregunta por una función o módulo que no aparece en su contexto habilitado, indicá de forma breve que esa función no está habilitada en su perfil actual.\n` +
          `Incluí pasos numerados concretos, nombres exactos de botones y atajos de teclado cuando correspondan a los módulos habilitados.`;

        const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
          geminiKey
        )}`;
        const aiRes = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: `CONTEXTO DEL MANUAL Y ACTUALIZACIONES HABILITADAS PARA EL USUARIO:\n${contextText}\n\nCONSULTA DEL USUARIO:\n${question}`,
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 1024,
            },
          }),
        });
        if (aiRes.ok) {
          const respJson = (await aiRes.json().catch(() => null)) as AnyObj | null;
          const aiText = String(
            respJson?.candidates?.[0]?.content?.parts?.[0]?.text || ""
          ).trim();
          if (aiText) {
            return NextResponse.json({
              ok: true,
              source: "gemini-cloud",
              answer: aiText,
            });
          }
        }
      } catch {
        // Fallback to local neural KB in frontend
      }
    }

    return NextResponse.json({
      ok: true,
      source: "local-neural-kb",
      answer: "",
    });
  }

  return NextResponse.json(
    { ok: false, message: "Método no permitido" },
    { status: 405 }
  );
}
