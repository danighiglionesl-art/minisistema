import { NextRequest, NextResponse } from "next/server";
import { buildInitialCampoDirectoDb } from "../campo-directo-seed";
import {
  CampoDirectoDbDoc,
  CampoDirectoCotizacionRecord,
  CampoDirectoProductoRecord,
  CampoDirectoEmpresaRecord,
  CampoDirectoProductorRecord,
  CampoDirectoCondicionPagoRecord,
  CampoDirectoConfigRecord,
} from "../campo-directo-types";
import {
  getTenantDoc,
  putTenantDoc,
  putTenantMediaInDb,
} from "../supabase-server";
import { ErpTenantRecord } from "../types";

export const CAMPO_DIRECTO_DOC_KEY = "campo_directo_db";

function recountEmpresaProductos(db: CampoDirectoDbDoc): void {
  const countsById = new Map<string, number>();
  const countsByName = new Map<string, number>();
  for (const p of db.productos || []) {
    if (p.empresaId) {
      countsById.set(p.empresaId, (countsById.get(p.empresaId) || 0) + 1);
    }
    const nameKey = String(p.empresaNombre || "").trim().toUpperCase();
    if (nameKey) {
      countsByName.set(nameKey, (countsByName.get(nameKey) || 0) + 1);
    }
  }
  for (const emp of db.empresas || []) {
    const byId = countsById.get(emp.id);
    const byName = countsByName.get(String(emp.nombre || "").trim().toUpperCase());
    emp.productosCount = byId ?? byName ?? 0;
  }
}

async function offloadInlineProductImage(
  tenant: ErpTenantRecord | null,
  imagenRaw: unknown,
  sourceRaw?: unknown
): Promise<{ imagenUrl: string; imagenSource: "oficial" | "web" | "upload" | "" }> {
  const imgStr = String(imagenRaw ?? "").trim();
  if (!imgStr) {
    return { imagenUrl: "", imagenSource: "" };
  }
  const m = imgStr.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
  if (m && tenant) {
    try {
      const mimeType = m[1].toLowerCase();
      const ext = mimeType.includes("png")
        ? "png"
        : mimeType.includes("webp")
          ? "webp"
          : "jpg";
      const fileKey = `cd_prod_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}.${ext}`;
      await putTenantMediaInDb(tenant, {
        media_key: fileKey,
        category: "products",
        mime_type: mimeType,
        data_b64: m[2],
      });
      const publicUrl = `/sistema/assets/products/${fileKey}?tenant=${encodeURIComponent(
        tenant.slug
      )}`;
      return { imagenUrl: publicUrl, imagenSource: "upload" };
    } catch (err) {
      console.warn("[campo-directo-handler] Error subiendo imagen a media DB:", err);
    }
  }
  const src = String(sourceRaw || "").trim();
  const validSource: "oficial" | "web" | "upload" | "" =
    src === "oficial" || src === "web" || src === "upload"
      ? src
      : imgStr.includes("campodirecto.ar")
        ? "oficial"
        : imgStr.startsWith("/sistema/assets/")
          ? "upload"
          : "web";
  return { imagenUrl: imgStr, imagenSource: validSource };
}

function buildSmartImageCandidates(params: {
  q?: string;
  nombre?: string;
  empresa?: string;
  rubro?: string;
  categoria?: string;
}): Array<{ label: string; url: string; query: string }> {
  const customQ = String(params.q || "").trim();
  const nombre = String(params.nombre || "").trim();
  const empresa = String(params.empresa || "").trim();
  const rubro = String(params.rubro || "").trim();
  const categoria = String(params.categoria || "").trim();

  const base = customQ || [empresa, nombre].filter(Boolean).join(" ").trim();
  if (!base) return [];

  const isSemilla = rubro.toLowerCase() === "semillas";

  const queries = isSemilla
    ? [
        { label: "Bolsa oficial", query: `${base} bolsa semilla ${categoria} argentina fondo blanco`.trim() },
        { label: "Envase / pack", query: `${base} semilla ${categoria} argentina`.trim() },
        { label: "Criadero bolsa", query: `${empresa || base} bolsa semillas ${categoria} argentina`.trim() },
        { label: "Catálogo agro", query: `${base} variedad hibrido agro argentina`.trim() },
        { label: "Producto web", query: `${base} ${categoria} packshot`.trim() },
        { label: "Alternativa", query: `${nombre || base} ${empresa} semilla`.trim() },
      ]
    : [
        { label: "Envase fondo blanco", query: `${base} envase bidon producto fondo blanco`.trim() },
        { label: "Packshot agro", query: `${base} ${categoria} argentina bidon`.trim() },
        { label: "Producto oficial", query: `${base} agroinsumo argentina`.trim() },
        { label: "Catálogo distribuidor", query: `${base} ${categoria} envase`.trim() },
        { label: "Etiqueta / presentación", query: `${nombre || base} ${empresa} fitosanitario`.trim() },
        { label: "Búsqueda amplia", query: `${base} producto agro`.trim() },
      ];

  const hosts = ["tse1.mm.bing.net", "tse2.mm.bing.net", "tse3.mm.bing.net", "tse4.mm.bing.net"];
  const seen = new Set<string>();
  const out: Array<{ label: string; url: string; query: string }> = [];

  queries.forEach((item, idx) => {
    const cleanQ = item.query.replace(/\s+/g, " ").trim();
    if (!cleanQ || seen.has(cleanQ.toLowerCase())) return;
    seen.add(cleanQ.toLowerCase());
    const host = hosts[idx % hosts.length];
    out.push({
      label: item.label,
      query: cleanQ,
      url: `https://${host}/th?q=${encodeURIComponent(cleanQ)}&w=500&h=500&c=7&rs=1&p=0`,
    });
  });

  return out;
}

export async function getCampoDirectoDb(tenant: ErpTenantRecord | null): Promise<CampoDirectoDbDoc> {
  const fallback = buildInitialCampoDirectoDb();
  if (!tenant) return fallback;

  try {
    const { payload } = await getTenantDoc<CampoDirectoDbDoc>(
      tenant,
      CAMPO_DIRECTO_DOC_KEY,
      fallback
    );
    if (!payload || !Array.isArray(payload.cotizaciones)) {
      return fallback;
    }
    return payload;
  } catch (err) {
    console.warn("[campo-directo-handler] Error cargando DB:", err);
    return fallback;
  }
}

export async function saveCampoDirectoDb(
  tenant: ErpTenantRecord | null,
  db: CampoDirectoDbDoc,
  actor = "admin"
): Promise<boolean> {
  if (!tenant) return false;
  try {
    recountEmpresaProductos(db);
    db.updatedAt = new Date().toISOString();
    await putTenantDoc(tenant, CAMPO_DIRECTO_DOC_KEY, db, actor, "update");
    return true;
  } catch (err) {
    console.error("[campo-directo-handler] Error guardando DB:", err);
    return false;
  }
}

const CAMPO_DIRECTO_API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function handleCampoDirectoGet(req: NextRequest, tenant: ErpTenantRecord | null) {
  const action = (req.nextUrl.searchParams.get("action") || "").trim().toLowerCase();

  if (action === "smart_images") {
    const candidates = buildSmartImageCandidates({
      q: req.nextUrl.searchParams.get("q") || "",
      nombre: req.nextUrl.searchParams.get("nombre") || "",
      empresa: req.nextUrl.searchParams.get("empresa") || "",
      rubro: req.nextUrl.searchParams.get("rubro") || "",
      categoria: req.nextUrl.searchParams.get("categoria") || "",
    });
    return NextResponse.json(
      {
        success: true,
        ok: true,
        candidates,
      },
      { headers: CAMPO_DIRECTO_API_HEADERS }
    );
  }

  const db = await getCampoDirectoDb(tenant);

  // Endpoint liviano para sincronizar el catálogo público (www.campodirecto.ar) en tiempo real
  if (action === "catalog") {
    return NextResponse.json(
      {
        success: true,
        productos: db.productos || [],
        empresas: (db.empresas || []).map((e) => ({
          id: e.id,
          nombre: e.nombre,
          razonSocial: e.razonSocial,
          rubroPrincipal: e.rubroPrincipal,
          activo: e.activo,
          productosCount: e.productosCount,
          logoUrl: e.logoUrl,
        })),
        updatedAt: db.updatedAt || new Date().toISOString(),
        tenantSlug: tenant?.slug || "minisistema",
      },
      { headers: CAMPO_DIRECTO_API_HEADERS }
    );
  }

  return NextResponse.json(
    {
      success: true,
      data: db,
      tenantSlug: tenant?.slug || "general",
    },
    { headers: CAMPO_DIRECTO_API_HEADERS }
  );
}

export async function handleCampoDirectoPost(req: NextRequest, tenant: ErpTenantRecord | null) {
  try {
    const body = await req.json();
    const action = body.action;

    // Acción liviana de subida de imagen de producto (no requiere re-escribir todo el doc)
    if (action === "upload_product_image") {
      const dataUrl = String(body.dataUrl || "").trim();
      if (!dataUrl.startsWith("data:image/")) {
        return NextResponse.json(
          { success: false, error: "Formato de imagen inválido." },
          { status: 400 }
        );
      }
      const offloaded = await offloadInlineProductImage(tenant, dataUrl, "upload");
      return NextResponse.json({
        success: true,
        ok: true,
        imageUrl: offloaded.imagenUrl,
        imagenSource: offloaded.imagenSource,
      });
    }

    const db = await getCampoDirectoDb(tenant);

    switch (action) {
      // 1. Guardar o actualizar cotización
      case "save_cotizacion": {
        const item: CampoDirectoCotizacionRecord = body.cotizacion;
        if (!item || !item.cuit) {
          return NextResponse.json(
            { success: false, error: "Datos de cotización inválidos." },
            { status: 400 }
          );
        }
        const existingIdx = db.cotizaciones.findIndex((c) => c.id === item.id);
        if (existingIdx >= 0) {
          db.cotizaciones[existingIdx] = { ...item, updatedAt: new Date().toISOString() };
        } else {
          db.cotizaciones.unshift({
            ...item,
            id: item.id || `cd-cot-${Date.now()}`,
            numero:
              item.numero ||
              `COT-${new Date().getFullYear()}-${String(db.cotizaciones.length + 1).padStart(4, "0")}`,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, cotizaciones: db.cotizaciones });
      }

      // 2. Cambiar estado de cotización
      case "update_cotizacion_status": {
        const { id, estado } = body;
        const target = db.cotizaciones.find((c) => c.id === id);
        if (!target) {
          return NextResponse.json(
            { success: false, error: "Cotización no encontrada." },
            { status: 404 }
          );
        }
        target.estado = estado;
        target.updatedAt = new Date().toISOString();
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, cotizacion: target });
      }

      // 3. Eliminar cotización
      case "delete_cotizacion": {
        const { id } = body;
        db.cotizaciones = db.cotizaciones.filter((c) => c.id !== id);
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, cotizaciones: db.cotizaciones });
      }

      // 4. Guardar o actualizar producto del catálogo (Insumo o Variedad de Semilla)
      case "save_producto": {
        const rawProd: CampoDirectoProductoRecord = body.producto;
        if (!rawProd || !String(rawProd.nombre || "").trim()) {
          return NextResponse.json(
            { success: false, error: "Nombre de producto obligatorio." },
            { status: 400 }
          );
        }
        const offloadedImg = await offloadInlineProductImage(
          tenant,
          rawProd.imagenUrl,
          rawProd.imagenSource
        );
        const linkedEmp = db.empresas.find(
          (e) =>
            e.id === rawProd.empresaId ||
            String(e.nombre || "").trim().toUpperCase() ===
              String(rawProd.empresaNombre || "").trim().toUpperCase()
        );
        const cleanProd: CampoDirectoProductoRecord = {
          ...rawProd,
          id: rawProd.id || `${rawProd.rubro === "Semillas" ? "sem" : "ins"}-${Date.now()}`,
          rubro: rawProd.rubro === "Semillas" ? "Semillas" : "Insumos",
          nombre: String(rawProd.nombre).trim(),
          categoria: String(rawProd.categoria || (rawProd.rubro === "Semillas" ? "SOJA" : "INSUMOS")).trim(),
          principioActivo: String(rawProd.principioActivo || "-").trim(),
          formulacion: String(rawProd.formulacion || "").trim(),
          empresaId: linkedEmp ? linkedEmp.id : String(rawProd.empresaId || ""),
          empresaNombre: linkedEmp ? linkedEmp.nombre : String(rawProd.empresaNombre || "").trim(),
          presentacion: String(rawProd.presentacion || "").trim(),
          precioDolar: Number(rawProd.precioDolar) || 0,
          activo: rawProd.activo ?? true,
          dosisRecomendada: String(rawProd.dosisRecomendada || "").trim(),
          cultivosDestino: String(rawProd.cultivosDestino || "").trim(),
          cultivoSemilla: String(rawProd.cultivoSemilla || "").trim(),
          tecnologia: String(rawProd.tecnologia || "").trim(),
          caracteristicas: String(rawProd.caracteristicas || "").trim(),
          imagenUrl: offloadedImg.imagenUrl,
          imagenSource: offloadedImg.imagenSource,
        };

        const existingIdx = db.productos.findIndex((p) => p.id === cleanProd.id);
        if (existingIdx >= 0) {
          db.productos[existingIdx] = cleanProd;
        } else {
          db.productos.unshift(cleanProd);
        }
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({
          success: true,
          producto: cleanProd,
          productosCount: db.productos.length,
        });
      }

      // 5. Eliminar producto
      case "delete_producto": {
        const { id } = body;
        db.productos = db.productos.filter((p) => p.id !== id);
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({
          success: true,
          deletedId: id,
          productosCount: db.productos.length,
        });
      }

      // 6. Guardar o actualizar empresa / fábrica / criadero (incluyendo usuario y contraseña gestionables)
      case "save_empresa": {
        const rawEmp: CampoDirectoEmpresaRecord = body.empresa;
        if (!rawEmp || !String(rawEmp.nombre || "").trim()) {
          return NextResponse.json(
            { success: false, error: "Nombre de empresa obligatorio." },
            { status: 400 }
          );
        }
        const cleanUsuario = String(rawEmp.usuario || "").trim().toLowerCase();
        const cleanClave = String(rawEmp.claveActiva || "").trim();

        // Verificar que el usuario no esté duplicado en otra fábrica/criadero
        if (cleanUsuario) {
          const dupUser = db.empresas.find(
            (e) =>
              e.id !== rawEmp.id &&
              String(e.usuario || "").trim().toLowerCase() === cleanUsuario
          );
          if (dupUser) {
            return NextResponse.json(
              {
                success: false,
                error: `El usuario "${cleanUsuario}" ya pertenece a ${dupUser.nombre}. Elegí otro nombre de usuario.`,
              },
              { status: 400 }
            );
          }
        }

        const empId = rawEmp.id || `fab-${Date.now()}`;
        const existingIdx = db.empresas.findIndex((e) => e.id === empId);
        const prevEmp = existingIdx >= 0 ? db.empresas[existingIdx] : null;

        const cleanEmp: CampoDirectoEmpresaRecord = {
          ...(prevEmp || {}),
          ...rawEmp,
          id: empId,
          nombre: String(rawEmp.nombre).trim(),
          razonSocial: String(rawEmp.razonSocial || rawEmp.nombre).trim(),
          rubroPrincipal: rawEmp.rubroPrincipal === "Semillas" ? "Semillas" : "Insumos",
          cuit: String(rawEmp.cuit || "").trim(),
          contacto: String(rawEmp.contacto || "").trim(),
          telefono: String(rawEmp.telefono || "").trim(),
          email: String(rawEmp.email || "").trim(),
          direccion: String(rawEmp.direccion || "").trim(),
          localidad: String(rawEmp.localidad || "").trim(),
          provincia: String(rawEmp.provincia || "").trim(),
          usuario: cleanUsuario,
          claveActiva: cleanClave,
          fechaAlta:
            rawEmp.fechaAlta ||
            prevEmp?.fechaAlta ||
            new Date().toLocaleDateString("es-AR"),
          activo: rawEmp.activo ?? true,
        };

        if (existingIdx >= 0) {
          db.empresas[existingIdx] = cleanEmp;
          // Si cambió el nombre comercial, actualizar empresaNombre en los productos vinculados
          if (prevEmp && prevEmp.nombre !== cleanEmp.nombre) {
            for (const p of db.productos) {
              if (p.empresaId === cleanEmp.id) {
                p.empresaNombre = cleanEmp.nombre;
              }
            }
          }
        } else {
          db.empresas.push(cleanEmp);
        }

        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({
          success: true,
          empresa: cleanEmp,
          empresas: db.empresas,
        });
      }

      // 6b. Eliminar empresa / fábrica / criadero
      case "delete_empresa": {
        const { id } = body;
        db.empresas = db.empresas.filter((e) => e.id !== id);
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, empresas: db.empresas });
      }

      // 7. Guardar o actualizar productor / cliente
      case "save_productor": {
        const prod: CampoDirectoProductorRecord = body.productor;
        if (!prod || !prod.cuit || !prod.razonSocial) {
          return NextResponse.json(
            { success: false, error: "CUIT y Razón Social obligatorios." },
            { status: 400 }
          );
        }
        const existingIdx = db.productores.findIndex(
          (p) => p.id === prod.id || p.cuit === prod.cuit
        );
        if (existingIdx >= 0) {
          db.productores[existingIdx] = { ...prod, id: db.productores[existingIdx].id };
        } else {
          db.productores.unshift({
            ...prod,
            id: prod.id || `prod-cl-${Date.now()}`,
            createdAt: new Date().toISOString(),
          });
        }
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, productores: db.productores });
      }

      // 8. Eliminar productor
      case "delete_productor": {
        const { id } = body;
        db.productores = db.productores.filter((p) => p.id !== id);
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, productores: db.productores });
      }

      // 9. Guardar condición de pago
      case "save_condicion_pago": {
        const cond: CampoDirectoCondicionPagoRecord = body.condicion;
        if (!cond || !cond.titulo) {
          return NextResponse.json(
            { success: false, error: "Título de condición obligatorio." },
            { status: 400 }
          );
        }
        const existingIdx = db.condicionesPago.findIndex((c) => c.id === cond.id);
        if (existingIdx >= 0) {
          db.condicionesPago[existingIdx] = cond;
        } else {
          db.condicionesPago.push({
            ...cond,
            id: cond.id || `pago-${Date.now()}`,
            activo: cond.activo ?? true,
          });
        }
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, condicionesPago: db.condicionesPago });
      }

      // 10. Guardar configuración
      case "save_config": {
        const config: Partial<CampoDirectoConfigRecord> = body.config;
        db.config = { ...db.config, ...config };
        await saveCampoDirectoDb(tenant, db);
        return NextResponse.json({ success: true, config: db.config });
      }

      // 11. Restablecer con datos iniciales reales (44 empresas y 1.115 productos)
      case "reset_db": {
        const fresh = buildInitialCampoDirectoDb();
        await saveCampoDirectoDb(tenant, fresh);
        return NextResponse.json({ success: true, data: fresh });
      }

      default:
        return NextResponse.json(
          { success: false, error: "Acción no reconocida." },
          { status: 400 }
        );
    }
  } catch (error: any) {
    console.error("[campo-directo-handler] Error en POST:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Error interno." },
      { status: 500 }
    );
  }
}
