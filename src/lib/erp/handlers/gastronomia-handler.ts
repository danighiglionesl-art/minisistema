import { NextRequest, NextResponse } from "next/server";
import type {
  GastroCartaItem,
  GastroCategoria,
  GastroComandaEstado,
  GastroConfig,
  GastroEstacion,
  GastroMesa,
  GastroModificadorGrupo,
  GastroOrden,
  GastroOrdenItem,
  GastroOrdenItemMod,
  GastroPersonal,
  GastroPersonalRol,
  GastronomiaDatabase,
} from "../gastronomia-types";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  canSessionAccessTenantModuleAsync,
  getTenantDoc,
  putTenantDoc,
} from "../supabase-server";
import type { ErpTenantRecord } from "../types";

export const GASTRONOMIA_DOC_KEY = "gastronomia_db";

type AnyObj = Record<string, any>;

function round2(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function padOrderNum(n: number): string {
  return `COM-${String(Math.max(1, Math.floor(n))).padStart(4, "0")}`;
}

export function buildDefaultGastroConfig(tenant?: ErpTenantRecord): GastroConfig {
  return {
    nombreLocal: tenant?.fantasy_name || tenant?.business_name || "Cafetería y Bar",
    rubro: "Cafetería · Bar",
    modoOperacion: "caja_central",
    activarComandas: false,
    activarCartaQr: true,
    permitirPedidoWhatsapp: true,
    whatsapp: String(tenant?.branding?.whatsappDigits || "").replace(/\D/g, ""),
    direccion: String(tenant?.branding?.address || "").trim(),
    horario: "Lunes a Domingo · 08:00 a 21:00 hs",
    sectores: ["Salón Principal", "Barra", "Vereda"],
    cubiertoMonto: 0,
    moneda: "ARS",
  };
}

function buildDefaultCategorias(): GastroCategoria[] {
  return [
    { id: "cat_combos", nombre: "Combos y Promos", orden: 1, activa: true },
    { id: "cat_cafeteria", nombre: "Cafetería", orden: 2, activa: true },
    { id: "cat_licuados", nombre: "Licuados y Jugos", orden: 3, activa: true },
    { id: "cat_pasteleria", nombre: "Pastelería y Panadería", orden: 4, activa: true },
    { id: "cat_salados", nombre: "Sandwiches y Salados", orden: 5, activa: true },
    { id: "cat_bebidas", nombre: "Bebidas Frías", orden: 6, activa: true },
  ];
}

function buildDefaultModificadores(): GastroModificadorGrupo[] {
  return [
    {
      id: "mod_leche",
      nombre: "Tipo de Leche",
      obligatorio: false,
      multiple: false,
      activo: true,
      opciones: [
        { id: "lec_comun", nombre: "Leche Entera", precioExtra: 0 },
        { id: "lec_desc", nombre: "Leche Descremada", precioExtra: 0 },
        { id: "lec_deslac", nombre: "Leche Deslactosada", precioExtra: 400 },
        { id: "lec_almendra", nombre: "Leche de Almendras", precioExtra: 700 },
        { id: "lec_avena", nombre: "Leche de Avena", precioExtra: 700 },
      ],
    },
    {
      id: "mod_tamano",
      nombre: "Tamaño",
      obligatorio: false,
      multiple: false,
      activo: true,
      opciones: [
        { id: "tam_chico", nombre: "Chico", precioExtra: 0 },
        { id: "tam_med", nombre: "Mediano", precioExtra: 400 },
        { id: "tam_grande", nombre: "Grande / Jarrito", precioExtra: 800 },
      ],
    },
    {
      id: "mod_extras",
      nombre: "Temperatura / Extras",
      obligatorio: false,
      multiple: true,
      activo: true,
      opciones: [
        { id: "ext_hielo", nombre: "Con Hielo (Iced)", precioExtra: 300 },
        { id: "ext_shot", nombre: "Shot Extra de Café", precioExtra: 600 },
        { id: "ext_crema", nombre: "Con Crema / Canela", precioExtra: 400 },
        { id: "ext_edulc", nombre: "Con Edulcorante", precioExtra: 0 },
      ],
    },
  ];
}

function buildDefaultMesas(): GastroMesa[] {
  const mesas: GastroMesa[] = [];
  for (let i = 1; i <= 8; i++) {
    mesas.push({
      id: `mesa_${i}`,
      numero: i,
      nombre: `Mesa ${i}`,
      sector: i <= 6 ? "Salón Principal" : "Vereda",
      capacidad: i <= 4 ? 4 : 2,
      estado: "libre",
      activeOrderId: null,
      activa: true,
    });
  }
  mesas.push({
    id: "mesa_barra_1",
    numero: 9,
    nombre: "Barra 1",
    sector: "Barra",
    capacidad: 2,
    estado: "libre",
    activeOrderId: null,
    activa: true,
  });
  return mesas;
}

function buildCafeteriaStarterItems(): GastroCartaItem[] {
  return [
    {
      id: "item_combo_desayuno",
      codigo: "CMB-01",
      nombre: "Combo Clásico (Café c/ Leche + 2 Medialunas)",
      descripcion: "Café con leche a elección acompañado de 2 medialunas de manteca recién horneadas.",
      categoriaId: "cat_combos",
      esCombo: true,
      comboDetalle: "1 Café con Leche + 2 Medialunas",
      precioLista: 5400,
      precio: 4500,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_tamano", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_combo_tostado",
      codigo: "CMB-02",
      nombre: "Combo Merienda (Café + Tostado Jamón y Queso)",
      descripcion: "Café o cortado grande + tostado de miga en pan casero.",
      categoriaId: "cat_combos",
      esCombo: true,
      comboDetalle: "1 Café/Cortado + 1 Tostado JyQ",
      precioLista: 9200,
      precio: 7900,
      estacion: "cocina",
      modificadorIds: ["mod_leche", "mod_tamano"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_combo_licuado",
      codigo: "CMB-03",
      nombre: "Combo Fresco (Licuado + Porción de Budín)",
      descripcion: "Licuado frutal al agua o con leche + porción de budín artesanal.",
      categoriaId: "cat_combos",
      esCombo: true,
      comboDetalle: "1 Licuado 500ml + 1 Porción de Budín",
      precioLista: 8200,
      precio: 6900,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_cafe_espresso",
      codigo: "CAF-01",
      nombre: "Café Espresso / Cortado",
      descripcion: "Café molido en el momento, intenso y aromático.",
      categoriaId: "cat_cafeteria",
      esCombo: false,
      comboDetalle: "",
      precioLista: 2800,
      precio: 2800,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_tamano", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_cafe_leche",
      codigo: "CAF-02",
      nombre: "Café con Leche / Latte",
      descripcion: "Espresso doble con leche vaporizada cremosa.",
      categoriaId: "cat_cafeteria",
      esCombo: false,
      comboDetalle: "",
      precioLista: 3400,
      precio: 3400,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_tamano", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_capuccino",
      codigo: "CAF-03",
      nombre: "Capuccino Italiano",
      descripcion: "Café espresso, leche espumada, cacao y canela.",
      categoriaId: "cat_cafeteria",
      esCombo: false,
      comboDetalle: "",
      precioLista: 4100,
      precio: 4100,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_tamano", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_licuado_banana",
      codigo: "LIC-01",
      nombre: "Licuado de Banana / Frutilla",
      descripcion: "Fruta natural licuada en el momento (agua o leche).",
      categoriaId: "cat_licuados",
      esCombo: false,
      comboDetalle: "",
      precioLista: 4800,
      precio: 4800,
      estacion: "barra",
      modificadorIds: ["mod_leche", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_exprimido",
      codigo: "LIC-02",
      nombre: "Jugo de Naranja Exprimido",
      descripcion: "100% natural exprimido en el momento.",
      categoriaId: "cat_licuados",
      esCombo: false,
      comboDetalle: "",
      precioLista: 4200,
      precio: 4200,
      estacion: "barra",
      modificadorIds: ["mod_tamano", "mod_extras"],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_medialuna",
      codigo: "PAS-01",
      nombre: "Medialuna de Manteca / Grasa (c/u)",
      descripcion: "Horneado diario artesanal.",
      categoriaId: "cat_pasteleria",
      esCombo: false,
      comboDetalle: "",
      precioLista: 1000,
      precio: 1000,
      estacion: "barra",
      modificadorIds: [],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_budin",
      codigo: "PAS-02",
      nombre: "Porción de Budín (Limón / Marmolado)",
      descripcion: "Budín húmedo casero en porción abundante.",
      categoriaId: "cat_pasteleria",
      esCombo: false,
      comboDetalle: "",
      precioLista: 3400,
      precio: 3400,
      estacion: "barra",
      modificadorIds: [],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_tostado",
      codigo: "SAL-01",
      nombre: "Tostado de Jamón y Queso",
      descripcion: "Pan de miga tostado con jamón cocido natural y queso tybo.",
      categoriaId: "cat_salados",
      esCombo: false,
      comboDetalle: "",
      precioLista: 5800,
      precio: 5800,
      estacion: "cocina",
      modificadorIds: [],
      disponibleCartaQr: true,
      activo: true,
    },
    {
      id: "item_agua",
      codigo: "BEB-01",
      nombre: "Agua Mineral / Gaseosa 500 ml",
      descripcion: "Bien fría, con o sin gas.",
      categoriaId: "cat_bebidas",
      esCombo: false,
      comboDetalle: "",
      precioLista: 2500,
      precio: 2500,
      estacion: "barra",
      modificadorIds: [],
      disponibleCartaQr: true,
      activo: true,
    },
  ];
}

export function buildCleanGastronomiaDb(tenant?: ErpTenantRecord): GastronomiaDatabase {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    seqOrden: 1,
    seqMesa: 10,
    config: buildDefaultGastroConfig(tenant),
    mesas: buildDefaultMesas(),
    categorias: buildDefaultCategorias(),
    modificadores: buildDefaultModificadores(),
    cartaItems: [],
    personal: [
      {
        id: "pers_caja_1",
        nombre: "Caja Principal",
        rol: "Cajero",
        whatsapp: "",
        comisionPct: 0,
        activo: true,
      },
    ],
    ordenes: [],
  };
}

function normalizeDb(raw: AnyObj | null | undefined, tenant?: ErpTenantRecord): GastronomiaDatabase {
  const clean = buildCleanGastronomiaDb(tenant);
  if (!raw || typeof raw !== "object") return clean;
  const rawCfg = raw.config && typeof raw.config === "object" ? raw.config : {};
  return {
    version: Number(raw.version || 1),
    updatedAt: String(raw.updatedAt || new Date().toISOString()),
    seqOrden: Math.max(1, Math.floor(Number(raw.seqOrden || 1))),
    seqMesa: Math.max(1, Math.floor(Number(raw.seqMesa || 10))),
    config: {
      ...clean.config,
      ...rawCfg,
      sectores:
        Array.isArray(rawCfg.sectores) && rawCfg.sectores.length > 0
          ? rawCfg.sectores.map((s: unknown) => String(s || "").trim()).filter(Boolean)
          : clean.config.sectores,
      cubiertoMonto: Math.max(0, round2(rawCfg.cubiertoMonto ?? 0)),
      activarComandas: Boolean(rawCfg.activarComandas),
      activarCartaQr: rawCfg.activarCartaQr !== false,
      permitirPedidoWhatsapp: rawCfg.permitirPedidoWhatsapp !== false,
      modoOperacion: rawCfg.modoOperacion === "mozos_movil" ? "mozos_movil" : "caja_central",
    },
    mesas: Array.isArray(raw.mesas) && raw.mesas.length > 0 ? raw.mesas : clean.mesas,
    categorias:
      Array.isArray(raw.categorias) && raw.categorias.length > 0 ? raw.categorias : clean.categorias,
    modificadores: Array.isArray(raw.modificadores) ? raw.modificadores : clean.modificadores,
    cartaItems: Array.isArray(raw.cartaItems) ? raw.cartaItems : [],
    personal: Array.isArray(raw.personal) && raw.personal.length > 0 ? raw.personal : clean.personal,
    ordenes: Array.isArray(raw.ordenes) ? raw.ordenes : [],
  };
}

function recalcOrderTotals(order: GastroOrden): void {
  let sub = 0;
  for (const it of order.items) {
    const extras = (it.modificadores || []).reduce((acc, m) => acc + round2(m.precioExtra), 0);
    const qty = Math.max(1, round2(it.cantidad));
    it.subtotal = round2((round2(it.precioUnitario) + extras) * qty);
    sub += it.subtotal;
  }
  order.subtotal = round2(sub);
  const discPct = Math.min(100, Math.max(0, round2(order.descuentoPct || 0)));
  order.descuentoPct = discPct;
  order.descuentoMonto = round2((order.subtotal * discPct) / 100);
  order.total = Math.max(0, round2(order.subtotal - order.descuentoMonto));
}

function buildSummary(db: GastronomiaDatabase) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const openOrders = db.ordenes.filter((o) => o.estado === "abierta" || o.estado === "cuenta_pedida");
  const todayPaid = db.ordenes.filter(
    (o) => o.estado === "cobrada" && String(o.cerradaAt || o.abiertaAt || "").slice(0, 10) === todayStr
  );
  const mesasActivas = db.mesas.filter((m) => m.activa !== false);
  const mesasOcupadas = mesasActivas.filter((m) => m.estado !== "libre").length;
  const consumoAbierto = round2(openOrders.reduce((acc, o) => acc + round2(o.total), 0));
  const cobradoHoy = round2(todayPaid.reduce((acc, o) => acc + round2(o.total), 0));
  const comandasPendientes = openOrders.reduce(
    (acc, o) =>
      acc +
      o.items.filter((i) => i.comandaEstado === "pendiente" || i.comandaEstado === "preparando")
        .length,
    0
  );
  return {
    totalMesas: mesasActivas.length,
    mesasOcupadas,
    mesasLibres: Math.max(0, mesasActivas.length - mesasOcupadas),
    ordenesAbiertas: openOrders.length,
    consumoAbierto,
    cobradoHoy,
    ticketsHoy: todayPaid.length,
    comandasPendientes,
    totalItemsCarta: db.cartaItems.filter((i) => i.activo !== false).length,
    totalCombos: db.cartaItems.filter((i) => i.activo !== false && i.esCombo).length,
  };
}

export async function getPublicCartaForTenant(tenant: ErpTenantRecord) {
  const { payload } = await getTenantDoc<AnyObj>(tenant, GASTRONOMIA_DOC_KEY, {});
  const db = normalizeDb(payload, tenant);
  const categorias = db.categorias
    .filter((c) => c.activa !== false)
    .sort((a, b) => a.orden - b.orden);
  const items = db.cartaItems.filter((i) => i.activo !== false && i.disponibleCartaQr !== false);
  const modificadores = db.modificadores.filter((m) => m.activo !== false);
  return {
    tenant: {
      slug: tenant.slug,
      fantasyName: tenant.fantasy_name || tenant.business_name,
      logoUrl: tenant.branding?.logo1x1Url || tenant.branding?.logoHorizontalUrl || "",
      primaryColor: tenant.branding?.primaryHex || "#112D3A",
      accentColor: tenant.branding?.accentHex || "#56D7A1",
    },
    config: {
      nombreLocal: db.config.nombreLocal || tenant.fantasy_name,
      rubro: db.config.rubro,
      activarCartaQr: db.config.activarCartaQr,
      permitirPedidoWhatsapp: db.config.permitirPedidoWhatsapp,
      whatsapp: db.config.whatsapp || String(tenant.branding?.whatsappDigits || "").replace(/\D/g, ""),
      direccion: db.config.direccion,
      horario: db.config.horario,
      cubiertoMonto: db.config.cubiertoMonto,
    },
    categorias,
    items,
    modificadores,
  };
}

export async function handleErpGastronomia(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  // Lectura pública para Carta Digital QR
  if (req.method === "GET" && req.nextUrl.searchParams.get("public") === "1") {
    const publicData = await getPublicCartaForTenant(tenant);
    return NextResponse.json({ ok: true, ...publicData });
  }

  const session = extractErpSessionFromRequest(req, tenant.slug);
  const allowed = await canSessionAccessTenantModuleAsync(session, tenant, ["gastronomia"]);
  if (!allowed) {
    return NextResponse.json(
      { ok: false, message: "No tenés permisos habilitados para el módulo Gastronomía." },
      { status: 403 }
    );
  }

  const actor = String(session?.username || req.headers.get("x-erp-user") || "admin");
  const { payload: rawDb } = await getTenantDoc<AnyObj>(tenant, GASTRONOMIA_DOC_KEY, {});
  const db = normalizeDb(rawDb, tenant);

  if (req.method === "GET") {
    return NextResponse.json({
      ok: true,
      tenantSlug: tenant.slug,
      db,
      summary: buildSummary(db),
    });
  }

  if (req.method !== "POST") {
    return NextResponse.json({ ok: false, message: "Método no permitido." }, { status: 405 });
  }

  const body = ((await req.json().catch(() => null)) || {}) as AnyObj;
  const action = String(body.action || "").trim();

  async function saveAndRespond(message: string, extra: AnyObj = {}) {
    db.updatedAt = new Date().toISOString();
    await putTenantDoc(tenant, GASTRONOMIA_DOC_KEY, db, actor, `gastronomia:${action}`);
    return NextResponse.json({
      ok: true,
      message,
      db,
      summary: buildSummary(db),
      ...extra,
    });
  }

  // 1. Cargar plantilla inicial de Cafetería / Bar (1 clic)
  if (action === "load_cafeteria_template") {
    const starter = buildCafeteriaStarterItems();
    const existingIds = new Set(db.cartaItems.map((i) => i.id));
    let added = 0;
    for (const item of starter) {
      if (!existingIds.has(item.id)) {
        db.cartaItems.push(item);
        added++;
      }
    }
    return saveAndRespond(
      added > 0
        ? `Se cargaron ${added} productos y combos iniciales de Cafetería.`
        : "La plantilla inicial de Cafetería ya estaba cargada."
    );
  }

  // 2. Guardar configuración del local / Carta QR
  if (action === "save_config") {
    const c = (body.config || body) as AnyObj;
    if (c.nombreLocal !== undefined) db.config.nombreLocal = String(c.nombreLocal || "").trim() || db.config.nombreLocal;
    if (c.rubro !== undefined) db.config.rubro = String(c.rubro || "").trim();
    if (c.modoOperacion !== undefined) {
      db.config.modoOperacion = c.modoOperacion === "mozos_movil" ? "mozos_movil" : "caja_central";
    }
    if (c.activarComandas !== undefined) db.config.activarComandas = Boolean(c.activarComandas);
    if (c.activarCartaQr !== undefined) db.config.activarCartaQr = Boolean(c.activarCartaQr);
    if (c.permitirPedidoWhatsapp !== undefined) {
      db.config.permitirPedidoWhatsapp = Boolean(c.permitirPedidoWhatsapp);
    }
    if (c.whatsapp !== undefined) db.config.whatsapp = String(c.whatsapp || "").replace(/\D/g, "");
    if (c.direccion !== undefined) db.config.direccion = String(c.direccion || "").trim();
    if (c.horario !== undefined) db.config.horario = String(c.horario || "").trim();
    if (c.cubiertoMonto !== undefined) db.config.cubiertoMonto = Math.max(0, round2(c.cubiertoMonto));
    if (Array.isArray(c.sectores)) {
      const cleanSectors = c.sectores.map((s: unknown) => String(s || "").trim()).filter(Boolean);
      if (cleanSectors.length > 0) db.config.sectores = cleanSectors;
    }
    return saveAndRespond("Configuración de Gastronomía guardada.");
  }

  // 3. ABM Mesas
  if (action === "save_mesa") {
    const id = String(body.id || "").trim();
    const nombre = String(body.nombre || "").trim();
    const sector = String(body.sector || db.config.sectores[0] || "Salón Principal").trim();
    const capacidad = Math.max(1, Math.min(30, Math.floor(Number(body.capacidad || 4))));
    if (!nombre) {
      return NextResponse.json({ ok: false, message: "Ingresá el nombre o número de mesa." }, { status: 400 });
    }
    if (id) {
      const idx = db.mesas.findIndex((m) => m.id === id);
      if (idx >= 0) {
        db.mesas[idx].nombre = nombre;
        db.mesas[idx].sector = sector;
        db.mesas[idx].capacidad = capacidad;
        if (body.activa !== undefined) db.mesas[idx].activa = Boolean(body.activa);
        return saveAndRespond("Mesa actualizada.");
      }
    }
    const numero = db.seqMesa++;
    db.mesas.push({
      id: uid("mesa"),
      numero,
      nombre,
      sector,
      capacidad,
      estado: "libre",
      activeOrderId: null,
      activa: true,
    });
    return saveAndRespond(`Mesa "${nombre}" agregada.`);
  }

  if (action === "delete_mesa") {
    const id = String(body.id || "").trim();
    const mesa = db.mesas.find((m) => m.id === id);
    if (!mesa) return NextResponse.json({ ok: false, message: "Mesa no encontrada." }, { status: 404 });
    if (mesa.estado !== "libre" || mesa.activeOrderId) {
      return NextResponse.json(
        { ok: false, message: "No podés eliminar una mesa con consumo abierto." },
        { status: 400 }
      );
    }
    db.mesas = db.mesas.filter((m) => m.id !== id);
    return saveAndRespond(`Mesa "${mesa.nombre}" eliminada.`);
  }

  // 4. Abrir Mesa o Venta Mostrador / Take Away
  if (action === "open_order") {
    const tipo = body.tipo === "mostrador" ? "mostrador" : "mesa";
    const mesaId = tipo === "mesa" ? String(body.mesaId || "").trim() : null;
    const mozoId = String(body.mozoId || "").trim() || null;
    const mozo = db.personal.find((p) => p.id === mozoId) || null;
    const mozoNombre = String(body.mozoNombre || mozo?.nombre || "Caja Principal").trim();
    const comensales = Math.max(1, Math.min(30, Math.floor(Number(body.comensales || 1))));
    const clienteNombre = String(body.clienteNombre || "").trim();

    let mesaNombre = "Mostrador / Para Llevar";
    let sector = "Mostrador";

    if (tipo === "mesa") {
      const mesa = db.mesas.find((m) => m.id === mesaId);
      if (!mesa) {
        return NextResponse.json({ ok: false, message: "Mesa no encontrada." }, { status: 404 });
      }
      if (mesa.activeOrderId) {
        const existing = db.ordenes.find((o) => o.id === mesa.activeOrderId);
        if (existing && (existing.estado === "abierta" || existing.estado === "cuenta_pedida")) {
          return NextResponse.json({ ok: true, order: existing, db, summary: buildSummary(db) });
        }
      }
      mesaNombre = mesa.nombre;
      sector = mesa.sector;
    }

    const order: GastroOrden = {
      id: uid("ord"),
      numero: padOrderNum(db.seqOrden++),
      tipo,
      mesaId,
      mesaNombre,
      sector,
      mozoId: mozo?.id || null,
      mozoNombre,
      comensales,
      clienteNombre,
      estado: "abierta",
      items: [],
      descuentoPct: 0,
      subtotal: 0,
      descuentoMonto: 0,
      total: 0,
      medioPago: "",
      comprobanteNumero: "",
      observaciones: "",
      abiertaAt: new Date().toISOString(),
      cerradaAt: null,
      creadaPor: actor,
      cobradaPor: "",
    };

    if (tipo === "mesa" && mesaId) {
      const mesa = db.mesas.find((m) => m.id === mesaId);
      if (mesa) {
        mesa.estado = "ocupada";
        mesa.activeOrderId = order.id;
      }
    }

    db.ordenes.unshift(order);
    return saveAndRespond(
      tipo === "mesa" ? `${mesaNombre} abierta (${order.numero}).` : `Pedido de mostrador ${order.numero} iniciado.`,
      { order }
    );
  }

  // 5. Agregar ítem / combo con modificadores a una orden abierta
  if (action === "add_order_item") {
    const orderId = String(body.orderId || "").trim();
    const order = db.ordenes.find((o) => o.id === orderId);
    if (!order || (order.estado !== "abierta" && order.estado !== "cuenta_pedida")) {
      return NextResponse.json({ ok: false, message: "La orden no está abierta." }, { status: 400 });
    }
    const itemId = String(body.itemId || "").trim();
    const cartaItem = db.cartaItems.find((i) => i.id === itemId);
    const nombre = String(body.nombre || cartaItem?.nombre || "").trim();
    const precioUnitario = Math.max(0, round2(body.precioUnitario ?? cartaItem?.precio ?? 0));
    const cantidad = Math.max(1, Math.floor(Number(body.cantidad || 1)));
    const nota = String(body.nota || "").trim();
    const estacion: GastroEstacion =
      body.estacion === "cocina" || cartaItem?.estacion === "cocina" ? "cocina" : "barra";
    const mods: GastroOrdenItemMod[] = Array.isArray(body.modificadores)
      ? body.modificadores
          .filter((m: AnyObj) => m && m.opcionNombre)
          .map((m: AnyObj) => ({
            grupoNombre: String(m.grupoNombre || "").trim(),
            opcionNombre: String(m.opcionNombre || "").trim(),
            precioExtra: Math.max(0, round2(m.precioExtra)),
          }))
      : [];

    if (!nombre) {
      return NextResponse.json({ ok: false, message: "Seleccioná un producto o combo." }, { status: 400 });
    }

    const modSig = JSON.stringify(mods) + "|" + nota.toLowerCase();
    const existingItem = order.items.find(
      (x) =>
        x.itemId === (cartaItem?.id || itemId) &&
        x.nombre === nombre &&
        x.comandaEstado === "pendiente" &&
        JSON.stringify(x.modificadores) + "|" + x.nota.toLowerCase() === modSig
    );

    if (existingItem) {
      existingItem.cantidad = round2(existingItem.cantidad + cantidad);
    } else {
      const newItem: GastroOrdenItem = {
        uid: uid("oi"),
        itemId: cartaItem?.id || itemId || uid("custom"),
        codigo: String(cartaItem?.codigo || body.codigo || "GAS").toUpperCase(),
        nombre,
        esCombo: Boolean(body.esCombo ?? cartaItem?.esCombo),
        cantidad,
        precioUnitario,
        modificadores: mods,
        nota,
        estacion,
        comandaEstado: db.config.activarComandas ? "pendiente" : "entregado",
        subtotal: 0,
        agregadoAt: new Date().toISOString(),
      };
      order.items.push(newItem);
    }

    recalcOrderTotals(order);
    return saveAndRespond(`"${nombre}" agregado a ${order.mesaNombre}.`, { order });
  }

  // 6. Actualizar cantidad / eliminar ítem / descuento / mozo / pedir cuenta
  if (action === "update_order_item_qty") {
    const orderId = String(body.orderId || "").trim();
    const itemUid = String(body.itemUid || "").trim();
    const delta = Number(body.delta || 0);
    const order = db.ordenes.find((o) => o.id === orderId);
    if (!order || (order.estado !== "abierta" && order.estado !== "cuenta_pedida")) {
      return NextResponse.json({ ok: false, message: "Orden no disponible." }, { status: 400 });
    }
    const idx = order.items.findIndex((i) => i.uid === itemUid);
    if (idx < 0) return NextResponse.json({ ok: false, message: "Ítem no encontrado." }, { status: 404 });
    const nextQty = round2(order.items[idx].cantidad + delta);
    if (nextQty <= 0) {
      order.items.splice(idx, 1);
    } else {
      order.items[idx].cantidad = nextQty;
    }
    recalcOrderTotals(order);
    return saveAndRespond("Pedido actualizado.", { order });
  }

  if (action === "update_order_meta") {
    const orderId = String(body.orderId || "").trim();
    const order = db.ordenes.find((o) => o.id === orderId);
    if (!order) return NextResponse.json({ ok: false, message: "Orden no encontrada." }, { status: 404 });
    if (body.mozoId !== undefined) {
      const m = db.personal.find((p) => p.id === String(body.mozoId));
      order.mozoId = m ? m.id : null;
      order.mozoNombre = m ? m.nombre : String(body.mozoNombre || order.mozoNombre);
    }
    if (body.comensales !== undefined) {
      order.comensales = Math.max(1, Math.min(30, Math.floor(Number(body.comensales || 1))));
    }
    if (body.clienteNombre !== undefined) order.clienteNombre = String(body.clienteNombre || "").trim();
    if (body.descuentoPct !== undefined) {
      order.descuentoPct = Math.min(100, Math.max(0, round2(body.descuentoPct)));
    }
    if (body.estado === "cuenta_pedida" || body.estado === "abierta") {
      order.estado = body.estado;
      if (order.mesaId) {
        const mesa = db.mesas.find((m) => m.id === order.mesaId);
        if (mesa) mesa.estado = body.estado === "cuenta_pedida" ? "cuenta_pedida" : "ocupada";
      }
    }
    recalcOrderTotals(order);
    return saveAndRespond("Datos de mesa actualizados.", { order });
  }

  // 7. Cambiar estado de comanda (KDS Barra / Cocina)
  if (action === "update_comanda_estado") {
    const orderId = String(body.orderId || "").trim();
    const itemUid = String(body.itemUid || "").trim();
    const nextEst = String(body.estado || "").trim() as GastroComandaEstado;
    if (!["pendiente", "preparando", "listo", "entregado"].includes(nextEst)) {
      return NextResponse.json({ ok: false, message: "Estado de comanda inválido." }, { status: 400 });
    }
    const order = db.ordenes.find((o) => o.id === orderId);
    if (!order) return NextResponse.json({ ok: false, message: "Orden no encontrada." }, { status: 404 });
    if (itemUid === "ALL") {
      order.items.forEach((it) => {
        if (!body.estacion || it.estacion === body.estacion) it.comandaEstado = nextEst;
      });
    } else {
      const item = order.items.find((i) => i.uid === itemUid);
      if (item) item.comandaEstado = nextEst;
    }
    return saveAndRespond("Estado de comanda actualizado.", { order });
  }

  // 8. Cerrar / Cobrar orden (directo o tras facturar en POS ARCA) o Anular
  if (action === "close_order") {
    const orderId = String(body.orderId || "").trim();
    const anular = Boolean(body.anular);
    const order = db.ordenes.find((o) => o.id === orderId);
    if (!order) return NextResponse.json({ ok: false, message: "Orden no encontrada." }, { status: 404 });
    recalcOrderTotals(order);
    order.estado = anular ? "anulada" : "cobrada";
    order.medioPago = anular ? "" : String(body.medioPago || "Efectivo").trim();
    order.comprobanteNumero = String(body.comprobanteNumero || "").trim();
    order.observaciones = String(body.observaciones || order.observaciones || "").trim();
    order.cerradaAt = new Date().toISOString();
    order.cobradaPor = actor;
    order.items.forEach((i) => {
      if (!anular) i.comandaEstado = "entregado";
    });
    if (order.mesaId) {
      const mesa = db.mesas.find((m) => m.id === order.mesaId);
      if (mesa && mesa.activeOrderId === order.id) {
        mesa.estado = "libre";
        mesa.activeOrderId = null;
      }
    }
    // Mantener últimas 400 órdenes en documento para velocidad
    if (db.ordenes.length > 400) {
      const active = db.ordenes.filter((o) => o.estado === "abierta" || o.estado === "cuenta_pedida");
      const closed = db.ordenes
        .filter((o) => o.estado !== "abierta" && o.estado !== "cuenta_pedida")
        .slice(0, 350);
      db.ordenes = [...active, ...closed];
    }
    return saveAndRespond(
      anular
        ? `Pedido ${order.numero} anulado y mesa liberada.`
        : `Pedido ${order.numero} cobrado (${order.medioPago}) y mesa liberada.`,
      { order }
    );
  }

  // 9. ABM Carta / Combos
  if (action === "save_carta_item") {
    const id = String(body.id || "").trim();
    const nombre = String(body.nombre || "").trim();
    if (!nombre) {
      return NextResponse.json({ ok: false, message: "Ingresá el nombre del producto o combo." }, { status: 400 });
    }
    const precio = Math.max(0, round2(body.precio));
    const precioLista = Math.max(precio, round2(body.precioLista ?? precio));
    const esCombo = Boolean(body.esCombo);
    const categoriaId = String(
      body.categoriaId || (esCombo ? "cat_combos" : db.categorias[0]?.id || "cat_cafeteria")
    ).trim();
    const estacion: GastroEstacion = body.estacion === "cocina" ? "cocina" : "barra";
    const modificadorIds = Array.isArray(body.modificadorIds)
      ? body.modificadorIds.map((x: unknown) => String(x || "").trim()).filter(Boolean)
      : [];

    const rec: GastroCartaItem = {
      id: id || uid("item"),
      codigo:
        String(body.codigo || "").trim().toUpperCase() ||
        `${esCombo ? "CMB" : "ART"}-${String(db.cartaItems.length + 1).padStart(2, "0")}`,
      nombre,
      descripcion: String(body.descripcion || "").trim(),
      categoriaId,
      esCombo,
      comboDetalle: String(body.comboDetalle || "").trim(),
      precioLista,
      precio,
      estacion,
      modificadorIds,
      disponibleCartaQr: body.disponibleCartaQr !== false,
      activo: body.activo !== false,
    };

    const idx = id ? db.cartaItems.findIndex((i) => i.id === id) : -1;
    if (idx >= 0) {
      db.cartaItems[idx] = rec;
      return saveAndRespond(`"${rec.nombre}" actualizado en la carta.`);
    }
    db.cartaItems.unshift(rec);
    return saveAndRespond(`"${rec.nombre}" agregado a la carta.`);
  }

  if (action === "delete_carta_item") {
    const id = String(body.id || "").trim();
    db.cartaItems = db.cartaItems.filter((i) => i.id !== id);
    return saveAndRespond("Ítem eliminado de la carta.");
  }

  // 10. ABM Categorías
  if (action === "save_categoria") {
    const id = String(body.id || "").trim();
    const nombre = String(body.nombre || "").trim();
    if (!nombre) return NextResponse.json({ ok: false, message: "Ingresá el nombre de la categoría." }, { status: 400 });
    const idx = id ? db.categorias.findIndex((c) => c.id === id) : -1;
    if (idx >= 0) {
      db.categorias[idx].nombre = nombre;
      if (body.orden !== undefined) db.categorias[idx].orden = Math.max(1, Math.floor(Number(body.orden)));
      return saveAndRespond("Categoría actualizada.");
    }
    db.categorias.push({
      id: uid("cat"),
      nombre,
      orden: db.categorias.length + 1,
      activa: true,
    });
    return saveAndRespond(`Categoría "${nombre}" agregada.`);
  }

  // 11. ABM Grupos de Modificadores (Tipo de Leche, Tamaño, Agregados)
  if (action === "save_modificador") {
    const id = String(body.id || "").trim();
    const nombre = String(body.nombre || "").trim();
    if (!nombre) return NextResponse.json({ ok: false, message: "Ingresá el nombre del grupo de opciones." }, { status: 400 });
    const opciones = Array.isArray(body.opciones)
      ? body.opciones
          .filter((o: AnyObj) => o && String(o.nombre || "").trim())
          .map((o: AnyObj) => ({
            id: String(o.id || uid("opt")),
            nombre: String(o.nombre).trim(),
            precioExtra: Math.max(0, round2(o.precioExtra)),
          }))
      : [];
    if (opciones.length === 0) {
      return NextResponse.json({ ok: false, message: "Agregá al menos una opción al grupo." }, { status: 400 });
    }
    const rec: GastroModificadorGrupo = {
      id: id || uid("mod"),
      nombre,
      obligatorio: Boolean(body.obligatorio),
      multiple: Boolean(body.multiple),
      opciones,
      activo: body.activo !== false,
    };
    const idx = id ? db.modificadores.findIndex((m) => m.id === id) : -1;
    if (idx >= 0) {
      db.modificadores[idx] = rec;
      return saveAndRespond(`Grupo "${rec.nombre}" actualizado.`);
    }
    db.modificadores.push(rec);
    return saveAndRespond(`Grupo "${rec.nombre}" creado.`);
  }

  if (action === "delete_modificador") {
    const id = String(body.id || "").trim();
    db.modificadores = db.modificadores.filter((m) => m.id !== id);
    db.cartaItems.forEach((it) => {
      it.modificadorIds = (it.modificadorIds || []).filter((mid) => mid !== id);
    });
    return saveAndRespond("Grupo de modificadores eliminado.");
  }

  // 12. ABM Personal (Mozos, Cajeros, Baristas)
  if (action === "save_personal") {
    const id = String(body.id || "").trim();
    const nombre = String(body.nombre || "").trim();
    if (!nombre) return NextResponse.json({ ok: false, message: "Ingresá el nombre del integrante." }, { status: 400 });
    const rawRol = String(body.rol || "Mozo").trim();
    const rol: GastroPersonalRol =
      rawRol === "Cajero" || rawRol === "Barista" || rawRol === "Encargado" ? rawRol : "Mozo";
    const rec: GastroPersonal = {
      id: id || uid("pers"),
      nombre,
      rol,
      whatsapp: String(body.whatsapp || "").replace(/\D/g, ""),
      comisionPct: Math.min(50, Math.max(0, round2(body.comisionPct))),
      activo: body.activo !== false,
    };
    const idx = id ? db.personal.findIndex((p) => p.id === id) : -1;
    if (idx >= 0) {
      db.personal[idx] = rec;
      return saveAndRespond(`"${rec.nombre}" actualizado.`);
    }
    db.personal.push(rec);
    return saveAndRespond(`"${rec.nombre}" (${rec.rol}) agregado al equipo.`);
  }

  if (action === "delete_personal") {
    const id = String(body.id || "").trim();
    db.personal = db.personal.filter((p) => p.id !== id);
    return saveAndRespond("Integrante eliminado del equipo.");
  }

  return NextResponse.json({ ok: false, message: `Acción desconocida: ${action}` }, { status: 400 });
}
