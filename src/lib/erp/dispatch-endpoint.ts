import { NextRequest, NextResponse } from "next/server";
import { handleErpAcademias } from "@/lib/erp/handlers/academias-handler";
import { handleErpGastronomia } from "@/lib/erp/handlers/gastronomia-handler";
import { handleErpAsistencia } from "@/lib/erp/handlers/asistencia-handler";
import { handleErpAuth } from "@/lib/erp/handlers/auth-handler";
import { handleErpCatalog } from "@/lib/erp/handlers/catalog-handler";
import { handleErpClientes } from "@/lib/erp/handlers/clientes-handler";
import { handleErpClubFidel } from "@/lib/erp/handlers/club-fidel-handler";
import { handleErpConsultorios } from "@/lib/erp/handlers/consultorios-handler";
import { handleErpCurriculum } from "@/lib/erp/handlers/cv-handler";
import { handleErpDonContador } from "@/lib/erp/handlers/don-contador-handler";
import { handleErpFeriarte } from "@/lib/erp/handlers/feriarte-handler";
import { handleErpAlertaHater } from "@/lib/erp/handlers/alertahater-handler";
import { handleErpInmobiliaria } from "@/lib/erp/handlers/inmobiliaria-handler";
import { handleErpJuegos } from "@/lib/erp/handlers/juegos-handler";
import { handleErpLaboratorio } from "@/lib/erp/handlers/laboratorio-handler";
import { handleErpMateMatica } from "@/lib/erp/handlers/mate-matica-handler";
import { handleErpPlanDevocional } from "@/lib/erp/handlers/plan-devocional-handler";
import { handleErpMercadoLibre } from "@/lib/erp/handlers/mercadolibre-handler";
import { handleErpReikiOnline } from "@/lib/erp/handlers/reiki-online-handler";
import { handleErpBibliotecaRoncedo } from "@/lib/erp/handlers/biblioteca-roncedo-handler";
import { handleErpAppCadi } from "@/lib/erp/handlers/appcadi-handler";
import {
  handleErpArcaComprobantes,
  handleErpBanners,
  handleErpDbStatus,
  handleErpManualAi,
  handleErpMercadoPagoPoint,
  handleErpOfertas,
  handleErpPadronArca,
  handleErpPedidosProveedores,
  handleErpWhatsappCloud,
} from "@/lib/erp/handlers/misc-handlers";
import { handleErpMiContador } from "@/lib/erp/handlers/mi-contador-handler";
import { handleErpServicios } from "@/lib/erp/handlers/servicios-handler";
import { handleErpSuperAdmin } from "@/lib/erp/handlers/superadmin-handler";
import { handleErpTurnos } from "@/lib/erp/handlers/turnos-handler";
import { handleErpVentas } from "@/lib/erp/handlers/ventas-handler";
import {
  getTenantBySlug,
  resolveActiveTenantFromRequest,
} from "@/lib/erp/tenant-service";

export async function dispatchErpEndpoint(
  req: NextRequest,
  endpointRaw: string,
  forcedTenantSlug?: string
): Promise<NextResponse> {
  try {
    const tenant = forcedTenantSlug
      ? (await getTenantBySlug(forcedTenantSlug)) ||
        (await resolveActiveTenantFromRequest(req))
      : await resolveActiveTenantFromRequest(req);

    const endpoint = endpointRaw.trim().toLowerCase().replace(/\.php$/i, "");

    let res: NextResponse;
    switch (endpoint) {
      case "auth":
        res = await handleErpAuth(req, tenant);
        break;
      case "catalog":
        res = await handleErpCatalog(req, tenant);
        break;
      case "clientes":
        res = await handleErpClientes(req, tenant);
        break;
      case "ventas":
        res = await handleErpVentas(req, tenant);
        break;
      case "db_status":
        res = await handleErpDbStatus(req, tenant);
        break;
      case "ofertas":
        res = await handleErpOfertas(req, tenant);
        break;
      case "pedidos_proveedores":
        res = await handleErpPedidosProveedores(req, tenant);
        break;
      case "banners":
        res = await handleErpBanners(req, tenant);
        break;
      case "arca_comprobantes":
        res = await handleErpArcaComprobantes(req, tenant);
        break;
      case "padron_arca":
        res = await handleErpPadronArca(req, tenant);
        break;
      case "mercadopago_point":
        res = await handleErpMercadoPagoPoint(req, tenant);
        break;
      case "mercadolibre":
      case "mercado_libre":
        res = await handleErpMercadoLibre(req, tenant);
        break;
      case "whatsapp_cloud":
        res = await handleErpWhatsappCloud(req, tenant);
        break;
      case "manual_ai":
        res = await handleErpManualAi(req, tenant);
        break;
      case "superadmin":
        res = await handleErpSuperAdmin(req, tenant);
        break;
      case "curriculum":
      case "cv":
        res = await handleErpCurriculum(req, tenant);
        break;
      case "asistencia":
      case "asistencias":
        res = await handleErpAsistencia(req, tenant);
        break;
      case "turnos":
        res = await handleErpTurnos(req, tenant);
        break;
      case "consultorios":
      case "historia_clinica":
      case "gestion_web":
        res = await handleErpConsultorios(req, tenant);
        break;
      case "laboratorio":
      case "laboratorio_bioquimico":
        res = await handleErpLaboratorio(req, tenant);
        break;
      case "inmobiliaria":
        res = await handleErpInmobiliaria(req, tenant);
        break;
      case "mi_contador":
      case "micontador":
        res = await handleErpMiContador(req, tenant);
        break;
      case "servicios":
      case "gestion_servicios":
        res = await handleErpServicios(req, tenant);
        break;
      case "academias":
      case "gestion_academias":
        res = await handleErpAcademias(req, tenant);
        break;
      case "gastronomia":
      case "gestion_gastronomia":
        res = await handleErpGastronomia(req, tenant);
        break;
      case "feriarte":
        res = await handleErpFeriarte(req, tenant);
        break;
      case "don_contador":
      case "doncontador":
        res = await handleErpDonContador(req, tenant);
        break;
      case "reiki_online":
      case "reikionline":
        res = await handleErpReikiOnline(req, tenant);
        break;
      case "biblioteca_roncedo":
      case "bibliotecaroncedo":
      case "roncedo":
        res = await handleErpBibliotecaRoncedo(req, tenant);
        break;
      case "mate_matica":
      case "matematica":
      case "minisistemas_medida":
        res = await handleErpMateMatica(req, tenant);
        break;
      case "plan_devocional":
      case "plandevocional":
        res = await handleErpPlanDevocional(req, tenant);
        break;
      case "appcadi":
      case "app_cadi":
      case "cadi":
        res = await handleErpAppCadi(req, tenant);
        break;
      case "club_fidel":
      case "clubfidel":
        res = await handleErpClubFidel(req, tenant);
        break;
      case "juegos":
      case "juegos_sorteos":
        res = await handleErpJuegos(req, tenant);
        break;
      case "alertahater":
      case "alerta_hater":
        res = await handleErpAlertaHater(req, tenant);
        break;
      default:
        res = NextResponse.json(
          { ok: false, message: `Endpoint ERP no encontrado: ${endpointRaw}` },
          { status: 404 }
        );
    }

    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    return res;
  } catch (err) {
    console.error("[ERP API Error]", endpointRaw, err);
    return NextResponse.json(
      {
        ok: false,
        message:
          err instanceof Error ? err.message : "Error interno del servidor ERP",
      },
      { status: 500 }
    );
  }
}
