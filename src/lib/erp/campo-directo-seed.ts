import catalogData from "./campo-directo-catalog.json";
import {
  CampoDirectoDbDoc,
  CampoDirectoEmpresaRecord,
  CampoDirectoProductoRecord,
} from "./campo-directo-types";

export function buildRealCampoDirectoCatalog(): {
  empresas: CampoDirectoEmpresaRecord[];
  productos: CampoDirectoProductoRecord[];
} {
  const empresas = (catalogData.empresas as CampoDirectoEmpresaRecord[]).map((e) => ({
    ...e,
  }));
  const productos = (catalogData.productos as CampoDirectoProductoRecord[]).map((p) => ({
    ...p,
  }));
  return { empresas, productos };
}

export function buildInitialCampoDirectoDb(): CampoDirectoDbDoc {
  const { empresas, productos } = buildRealCampoDirectoCatalog();

  return {
    cotizaciones: [],
    empresas,
    productos,
    productores: [],
    condicionesPago: [
      {
        id: "pago-01",
        tipo: "CANJE_CEREAL",
        titulo: "Canje de Granos (Disponible / Futuro / Forward)",
        descripcion:
          "Entrega contra carta de porte o certificado de depósito. Ahorro fiscal de retenciones e IVA.",
        recargoDescPct: 0.0,
        activo: true,
      },
      {
        id: "pago-02",
        tipo: "ECHEQ",
        titulo: "e-Cheq de Pago Diferido (30 a 180 días)",
        descripcion:
          "Cheques electrónicos directos con plazos acordes al ciclo biológico del cultivo.",
        recargoDescPct: 1.5,
        activo: true,
      },
      {
        id: "pago-03",
        tipo: "TRANSFERENCIA",
        titulo: "Transferencia Bancaria Inmediata / Contado",
        descripcion:
          "Pago directo a cuentas recaudadoras oficiales con descuento comercial por pago anticipado.",
        recargoDescPct: -5.0,
        activo: true,
      },
      {
        id: "pago-04",
        tipo: "TARJETA_AGRO",
        titulo: "Tarjetas Agropecuarias (Galicia Rural / AgroNación / Procampo)",
        descripcion:
          "Compra directa con diferimiento de pago y tasas subsidiadas de convenio oficial.",
        recargoDescPct: 0.0,
        activo: true,
      },
      {
        id: "pago-05",
        tipo: "PLAZO_DIAS",
        titulo: "Líneas Crediticias y Convenios Bancarios (hasta 270 / 360 días)",
        descripcion:
          "Financiación bancaria precalificada con entidades adheridas en USD o ARS.",
        recargoDescPct: 2.0,
        activo: true,
      },
    ],
    config: {
      appUrl: "https://campodirecto.ar",
      telefonoSoporte: "+54 9 358 4123456",
      emailSoporte: "info@campodirecto.ar",
      diasValidezCotizacion: 15,
      autoValidarCuitAfip: true,
      notificarWhatsapp: true,
      notificarEmail: true,
      monedaPredeterminada: "USD",
    },
    updatedAt: new Date().toISOString(),
  };
}
