import { NextRequest, NextResponse } from "next/server";
import { handleErpClientes } from "@/lib/erp/handlers/clientes-handler";
import { handleErpPadronArca } from "@/lib/erp/handlers/misc-handlers";
import { buildCleanTenantSeed } from "@/lib/erp/seed-clean-tenant";
import { getTenantDoc } from "@/lib/erp/supabase-server";
import { ensureBaseMiniSistemaTenant } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";
export const preferredRegion = "gru1";

type AnyObj = Record<string, unknown>;

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string, maxRequests: number): boolean {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

function cleanDocDigits(raw: unknown): string {
  return String(raw || "").replace(/\D/g, "");
}

function extractDocKeys(raw: unknown): string[] {
  const digits = cleanDocDigits(raw).replace(/^0+/, "");
  if (digits.length < 6) return [];
  const keys = new Set<string>([digits]);
  if (digits.length === 11 && /^(20|23|24|27|30|33|34)/.test(digits)) {
    const inner = digits.slice(2, 10).replace(/^0+/, "");
    if (inner.length >= 6) keys.add(inner);
  }
  return Array.from(keys);
}

function pickPublicClientFields(c: AnyObj) {
  return {
    id: Number(c.id || 0),
    codigo: Number(c.codigo || 0),
    nombre: String(c.nombre || ""),
    nombrePila: String(c.nombrePila || ""),
    apellido: String(c.apellido || ""),
    calle: String(c.calle || ""),
    numero: String(c.numero || ""),
    piso: String(c.piso || ""),
    depto: String(c.depto || c.dpto || ""),
    torre: String(c.torre || ""),
    barrio: String(c.barrio || ""),
    pais: String(c.pais || "ARGENTINA"),
    provincia: String(c.provincia || "CÓRDOBA"),
    localidad: String(c.localidad || "RÍO CUARTO"),
    cp: String(c.cp || ""),
    celular: String(c.celular || ""),
    telefono: String(c.telefono || ""),
    fechaNacimiento: String(c.fechaNacimiento || ""),
    email: String(c.email || "").trim().toLowerCase(),
    razonSocial: String(c.razonSocial || ""),
    calleFiscal: String(c.calleFiscal || ""),
    numeroFiscal: String(c.numeroFiscal || ""),
    pisoFiscal: String(c.pisoFiscal || ""),
    deptoFiscal: String(c.deptoFiscal || c.dptoFiscal || ""),
    torreFiscal: String(c.torreFiscal || ""),
    barrioFiscal: String(c.barrioFiscal || ""),
    paisFiscal: String(c.paisFiscal || "ARGENTINA"),
    provinciaFiscal: String(c.provinciaFiscal || "CÓRDOBA"),
    localidadFiscal: String(c.localidadFiscal || "RÍO CUARTO"),
    cpFiscal: String(c.cpFiscal || ""),
    respIva: String(c.respIva || c.condicionIva || "CONSUMIDOR FINAL"),
    tipoDoc: String(c.tipoDoc || "CUIT"),
    nroDoc: String(c.nroDoc || ""),
    regimenIibb: String(c.regimenIibb || "NO INSCRIPTO"),
    nroIibb: String(c.nroIibb || ""),
  };
}

export async function GET(req: NextRequest) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    if (!checkRateLimit(`lookup:${ip}`, 25)) {
      return NextResponse.json(
        { ok: false, message: "Demasiadas consultas seguidas. Aguardá un minuto." },
        { status: 429 }
      );
    }

    const rawDoc =
      req.nextUrl.searchParams.get("doc") ||
      req.nextUrl.searchParams.get("cuit") ||
      "";
    const digits = cleanDocDigits(rawDoc);
    if (digits.length < 7) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un DNI o CUIT válido (mínimo 7 dígitos)." },
        { status: 400 }
      );
    }

    const tenant = await ensureBaseMiniSistemaTenant();

    // 1. Verificar primero si el cliente ya existe en MiniSistema ERP (sin exponer datos financieros)
    const fallback = buildCleanTenantSeed({
      businessName: tenant.business_name,
      localidad: tenant.branding.localidad,
      provincia: tenant.branding.provincia,
      cp: tenant.branding.cp,
    }).docs.clientes_db as AnyObj;

    const { payload: cliDb } = await getTenantDoc<AnyObj>(
      tenant,
      "clientes_db",
      fallback
    );
    const targetKeys = extractDocKeys(digits);
    const clientesList = Array.isArray(cliDb?.clientes)
      ? (cliDb.clientes as AnyObj[])
      : [];
    const existing = clientesList.find((c) => {
      if (!c) return false;
      const cod = Number(c.codigo || 0);
      if (cod === 1 || cod === 2) return false;
      const cKeys = extractDocKeys(c.nroDoc);
      return cKeys.some((k) => targetKeys.includes(k));
    });

    if (existing) {
      return NextResponse.json(
        {
          ok: true,
          foundInErp: true,
          source: "local_erp",
          sourceLabel: "Padrón de Clientes MiniSistema",
          client: pickPublicClientFields(existing),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // 2. Si no está en ERP, consultar Padrón ARCA oficial
    const arcaRes = await handleErpPadronArca(req, tenant);
    const arcaJson = (await arcaRes.json().catch(() => null)) as AnyObj | null;
    if (arcaRes.ok && arcaJson?.ok && arcaJson?.razonSocial) {
      return NextResponse.json(
        {
          ok: true,
          foundInErp: false,
          foundInArca: true,
          source: String(arcaJson.source || "arca"),
          sourceLabel: String(arcaJson.sourceLabel || "Padrón ARCA"),
          taxpayer: {
            cuit: String(arcaJson.formattedCuit || arcaJson.cuit || digits),
            razonSocial: String(arcaJson.razonSocial || ""),
            nombre: String(arcaJson.nombre || arcaJson.razonSocial || ""),
            respIva: String(arcaJson.respIva || arcaJson.condicionIva || "CONSUMIDOR FINAL"),
            calle: String(arcaJson.calle || ""),
            numero: String(arcaJson.numero || ""),
            piso: String(arcaJson.piso || ""),
            dpto: String(arcaJson.dpto || ""),
            localidad: String(arcaJson.localidad || ""),
            provincia: String(arcaJson.provincia || ""),
            cp: String(arcaJson.cp || ""),
            nroIibb: String(arcaJson.nroIibb || ""),
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        foundInErp: false,
        foundInArca: false,
        message: "No se encontraron datos previos. Completá el formulario manualmente.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[registro-cliente GET]", err);
    return NextResponse.json(
      { ok: false, message: "No se pudo consultar el documento en este momento." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    if (!checkRateLimit(`submit:${ip}`, 10)) {
      return NextResponse.json(
        {
          ok: false,
          message: "Demasiados envíos en poco tiempo. Aguardá un minuto e intentá nuevamente.",
        },
        { status: 429 }
      );
    }

    const body = (await req.json().catch(() => null)) as AnyObj | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { ok: false, message: "Datos inválidos." },
        { status: 400 }
      );
    }

    // Honeypot anti-spam
    if (String(body.honeypot || "").trim() !== "") {
      return NextResponse.json(
        { ok: false, message: "Solicitud rechazada." },
        { status: 400 }
      );
    }

    const rawClient = (body.client && typeof body.client === "object"
      ? body.client
      : body) as AnyObj;

    const nroDoc = String(rawClient.nroDoc || "").trim();
    const docDigits = cleanDocDigits(nroDoc);
    const nombrePila = String(rawClient.nombrePila || "").trim().toUpperCase();
    const apellido = String(rawClient.apellido || "").trim().toUpperCase();
    const razonSocial = String(rawClient.razonSocial || "").trim().toUpperCase();
    const celular = String(rawClient.celular || "").trim();
    const email = String(rawClient.email || "").trim().toLowerCase();
    const calle = String(rawClient.calle || "").trim().toUpperCase();
    const calleFiscal = String(rawClient.calleFiscal || calle).trim().toUpperCase();

    if (docDigits.length < 7) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un DNI o CUIT válido." },
        { status: 400 }
      );
    }
    if (!nombrePila || !apellido) {
      return NextResponse.json(
        { ok: false, message: "Completá Nombre y Apellido." },
        { status: 400 }
      );
    }
    if (!calle) {
      return NextResponse.json(
        { ok: false, message: "Completá el domicilio (Calle)." },
        { status: 400 }
      );
    }
    if (!celular) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un Teléfono Celular / WhatsApp." },
        { status: 400 }
      );
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { ok: false, message: "Ingresá un correo electrónico válido." },
        { status: 400 }
      );
    }
    if (!razonSocial) {
      return NextResponse.json(
        { ok: false, message: "Completá la Razón Social en Datos Impositivos." },
        { status: 400 }
      );
    }
    if (!calleFiscal) {
      return NextResponse.json(
        { ok: false, message: "Completá el domicilio fiscal en Datos Impositivos." },
        { status: 400 }
      );
    }

    const tipoDoc = String(rawClient.tipoDoc || (docDigits.length === 11 ? "CUIT" : "DNI"))
      .trim()
      .toUpperCase();
    const formattedNroDoc =
      tipoDoc === "CUIT" && docDigits.length === 11
        ? `${docDigits.slice(0, 2)}-${docDigits.slice(2, 10)}-${docDigits.slice(10)}`
        : nroDoc.toUpperCase();

    const nombreCompleto = `${apellido}, ${nombrePila}`;
    const safeClientPayload: AnyObj = {
      ...(Number(rawClient.id || 0) > 0 ? { id: Number(rawClient.id) } : {}),
      nombre: nombreCompleto,
      nombrePila,
      apellido,
      contacto: nombreCompleto,
      calle,
      numero: String(rawClient.numero || "S/N").trim().toUpperCase(),
      piso: String(rawClient.piso || "").trim().toUpperCase(),
      depto: String(rawClient.depto || "").trim().toUpperCase(),
      dpto: String(rawClient.depto || "").trim().toUpperCase(),
      torre: String(rawClient.torre || "").trim().toUpperCase(),
      barrio: String(rawClient.barrio || "").trim().toUpperCase(),
      pais: String(rawClient.pais || "ARGENTINA").trim().toUpperCase(),
      provincia: String(rawClient.provincia || "CÓRDOBA").trim().toUpperCase(),
      localidad: String(rawClient.localidad || "RÍO CUARTO").trim().toUpperCase(),
      cp: String(rawClient.cp || "").trim().toUpperCase(),
      celular,
      telefono: String(rawClient.telefono || "").trim(),
      fechaNacimiento: String(rawClient.fechaNacimiento || "").trim(),
      email,
      razonSocial,
      nombreFantasia: razonSocial,
      calleFiscal,
      numeroFiscal: String(rawClient.numeroFiscal || rawClient.numero || "S/N")
        .trim()
        .toUpperCase(),
      pisoFiscal: String(rawClient.pisoFiscal || "").trim().toUpperCase(),
      deptoFiscal: String(rawClient.deptoFiscal || "").trim().toUpperCase(),
      dptoFiscal: String(rawClient.deptoFiscal || "").trim().toUpperCase(),
      torreFiscal: String(rawClient.torreFiscal || "").trim().toUpperCase(),
      barrioFiscal: String(rawClient.barrioFiscal || "").trim().toUpperCase(),
      paisFiscal: String(rawClient.paisFiscal || rawClient.pais || "ARGENTINA")
        .trim()
        .toUpperCase(),
      provinciaFiscal: String(
        rawClient.provinciaFiscal || rawClient.provincia || "CÓRDOBA"
      )
        .trim()
        .toUpperCase(),
      localidadFiscal: String(
        rawClient.localidadFiscal || rawClient.localidad || "RÍO CUARTO"
      )
        .trim()
        .toUpperCase(),
      cpFiscal: String(rawClient.cpFiscal || rawClient.cp || "")
        .trim()
        .toUpperCase(),
      respIva: String(rawClient.respIva || "CONSUMIDOR FINAL")
        .trim()
        .toUpperCase(),
      tipoDoc,
      nroDoc: formattedNroDoc,
      regimenIibb: String(rawClient.regimenIibb || "NO INSCRIPTO")
        .trim()
        .toUpperCase(),
      nroIibb: String(rawClient.nroIibb || "").trim().toUpperCase(),
      esCliente: true,
    };

    const tenant = await ensureBaseMiniSistemaTenant();
    const internalReq = new NextRequest(req.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-erp-user": "registro-web",
      },
      body: JSON.stringify({
        action: "register_budget_client",
        usuario: "registro-web",
        client: safeClientPayload,
      }),
    });

    const erpRes = await handleErpClientes(internalReq, tenant);
    const erpJson = (await erpRes.json().catch(() => null)) as AnyObj | null;
    if (!erpRes.ok || !erpJson?.ok) {
      return NextResponse.json(
        {
          ok: false,
          message: String(
            erpJson?.message || "No se pudieron guardar tus datos en este momento."
          ),
        },
        { status: erpRes.status >= 400 ? erpRes.status : 500 }
      );
    }

    const savedCli = (erpJson.client || erpJson.cliente || {}) as AnyObj;
    return NextResponse.json(
      {
        ok: true,
        isNew: Boolean(erpJson.isNew),
        client: {
          codigo: Number(savedCli.codigo || 0),
          nombre: String(savedCli.nombre || nombreCompleto),
          razonSocial: String(savedCli.razonSocial || razonSocial),
          nroDoc: String(savedCli.nroDoc || formattedNroDoc),
          respIva: String(savedCli.respIva || safeClientPayload.respIva),
          email: String(savedCli.email || email).trim().toLowerCase(),
          localidad: String(savedCli.localidad || safeClientPayload.localidad),
          provincia: String(savedCli.provincia || safeClientPayload.provincia),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[registro-cliente POST]", err);
    return NextResponse.json(
      { ok: false, message: "Error al registrar los datos del cliente." },
      { status: 500 }
    );
  }
}
