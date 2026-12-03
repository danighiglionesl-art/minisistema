export type CampoDirectoRubro = "Insumos" | "Semillas";

export interface CampoDirectoItemCotizacion {
  productoId: string;
  nombre: string;
  categoria: string;
  empresa?: string;
  tipo?: "insumo" | "semilla" | "grano";
  dosis: string;
  cantidad: number;
  unidad: string;
  precioUnitarioUsd: number;
  subtotalUsd: number;
  detalle?: string;
}

export type CampoDirectoEstadoCotizacion =
  | "PENDIENTE"
  | "EN_COTIZACION"
  | "APROBADA"
  | "RECHAZADA"
  | "FACTURADA";

export interface CampoDirectoCotizacionRecord {
  id: string;
  numero: string;
  fecha: string;
  tipo: "RECIBIDA" | "ENVIADA";
  operacion?: "COMPRA" | "VENTA";
  cuit: string;
  razonSocial: string;
  productorNombre: string;
  productorEmail: string;
  productorWhatsapp: string;
  establecimientoNombre: string;
  establecimientoLocalidad: string;
  coordenadasGps?: string;
  linkMaps?: string;
  referenciaAcceso?: string;
  tipoDescarga?: string;
  items: CampoDirectoItemCotizacion[];
  totalUsd: number;
  formaPago: string;
  plazoDias: number;
  estado: CampoDirectoEstadoCotizacion;
  observaciones?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CampoDirectoProductoRecord {
  id: string;
  rubro: CampoDirectoRubro;
  nombre: string;
  categoria: string;
  principioActivo: string;
  formulacion: string;
  empresaId: string;
  empresaNombre: string;
  presentacion: string;
  precioDolar: number;
  activo: boolean;
  dosisRecomendada?: string;
  cultivosDestino?: string;
  cultivoSemilla?: string;
  tecnologia?: string;
  caracteristicas?: string;
  imagenUrl?: string;
  imagenSource?: "oficial" | "web" | "upload" | "";
}

export interface CampoDirectoEmpresaRecord {
  id: string;
  nombre: string;
  razonSocial?: string;
  rubroPrincipal: CampoDirectoRubro;
  cuit: string;
  contacto: string;
  telefono: string;
  email: string;
  direccion?: string;
  localidad?: string;
  provincia?: string;
  usuario: string;
  claveActiva: string;
  fechaAlta?: string;
  activo: boolean;
  productosCount?: number;
  logoUrl?: string;
}

export interface CampoDirectoEstablecimientoRecord {
  id: string;
  nombre: string;
  provincia: string;
  localidad: string;
  hectareas: number;
  cultivoPrincipal: string;
  actividad?: string;
  coordenadas?: string;
  linkMaps?: string;
  referenciaAcceso?: string;
  tipoDescarga?: string;
  esPrincipal?: boolean;
}

export interface CampoDirectoProductorRecord {
  id: string;
  usuario?: string;
  passwordHash?: string;
  authProvider?: "local" | "google";
  cuit: string;
  razonSocial: string;
  apellidos: string;
  nombres: string;
  fechaNacimiento?: string;
  dni: string;
  condicionIva?: string;
  email: string;
  telefono?: string;
  whatsapp: string;
  provincia: string;
  localidad: string;
  codigoPostal: string;
  direccion?: string;
  actividadPrincipal?: string;
  horariosPreferidos?: string[];
  validadoAfip: boolean;
  estado?: "ACTIVO" | "INACTIVO";
  observaciones?: string;
  avatarUrl?: string;
  establecimientos: CampoDirectoEstablecimientoRecord[];
  createdAt: string;
  updatedAt?: string;
}

export interface CampoDirectoCondicionPagoRecord {
  id: string;
  tipo: "CANJE_CEREAL" | "PLAZO_DIAS" | "TARJETA_AGRO" | "TRANSFERENCIA" | "ECHEQ";
  titulo: string;
  descripcion: string;
  recargoDescPct: number;
  activo: boolean;
}

export interface CampoDirectoConfigRecord {
  appUrl: string;
  telefonoSoporte: string;
  emailSoporte: string;
  diasValidezCotizacion: number;
  autoValidarCuitAfip: boolean;
  notificarWhatsapp: boolean;
  notificarEmail: boolean;
  monedaPredeterminada: "USD" | "ARS";
}

export interface CampoDirectoDbDoc {
  cotizaciones: CampoDirectoCotizacionRecord[];
  productos: CampoDirectoProductoRecord[];
  empresas: CampoDirectoEmpresaRecord[];
  productores: CampoDirectoProductorRecord[];
  condicionesPago: CampoDirectoCondicionPagoRecord[];
  config: CampoDirectoConfigRecord;
  updatedAt: string;
}
