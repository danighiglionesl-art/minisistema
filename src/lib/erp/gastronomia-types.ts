export type GastroMesaEstado = "libre" | "ocupada" | "cuenta_pedida";
export type GastroEstacion = "barra" | "cocina";
export type GastroComandaEstado = "pendiente" | "preparando" | "listo" | "entregado";
export type GastroOrdenEstado = "abierta" | "cuenta_pedida" | "cobrada" | "anulada";
export type GastroOrdenTipo = "mesa" | "mostrador";
export type GastroPersonalRol = "Mozo" | "Cajero" | "Barista" | "Encargado";

export interface GastroConfig {
  nombreLocal: string;
  rubro: string;
  modoOperacion: "caja_central" | "mozos_movil";
  activarComandas: boolean;
  activarCartaQr: boolean;
  permitirPedidoWhatsapp: boolean;
  whatsapp: string;
  direccion: string;
  horario: string;
  sectores: string[];
  cubiertoMonto: number;
  moneda: "ARS";
}

export interface GastroMesa {
  id: string;
  numero: number;
  nombre: string;
  sector: string;
  capacidad: number;
  estado: GastroMesaEstado;
  activeOrderId: string | null;
  activa: boolean;
}

export interface GastroCategoria {
  id: string;
  nombre: string;
  orden: number;
  activa: boolean;
}

export interface GastroModificadorOpcion {
  id: string;
  nombre: string;
  precioExtra: number;
}

export interface GastroModificadorGrupo {
  id: string;
  nombre: string;
  obligatorio: boolean;
  multiple: boolean;
  opciones: GastroModificadorOpcion[];
  activo: boolean;
}

export interface GastroCartaItem {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string;
  categoriaId: string;
  esCombo: boolean;
  comboDetalle: string;
  precioLista: number;
  precio: number;
  estacion: GastroEstacion;
  modificadorIds: string[];
  disponibleCartaQr: boolean;
  activo: boolean;
}

export interface GastroPersonal {
  id: string;
  nombre: string;
  rol: GastroPersonalRol;
  whatsapp: string;
  comisionPct: number;
  activo: boolean;
}

export interface GastroOrdenItemMod {
  grupoNombre: string;
  opcionNombre: string;
  precioExtra: number;
}

export interface GastroOrdenItem {
  uid: string;
  itemId: string;
  codigo: string;
  nombre: string;
  esCombo: boolean;
  cantidad: number;
  precioUnitario: number;
  modificadores: GastroOrdenItemMod[];
  nota: string;
  estacion: GastroEstacion;
  comandaEstado: GastroComandaEstado;
  subtotal: number;
  agregadoAt: string;
}

export interface GastroOrden {
  id: string;
  numero: string;
  tipo: GastroOrdenTipo;
  mesaId: string | null;
  mesaNombre: string;
  sector: string;
  mozoId: string | null;
  mozoNombre: string;
  comensales: number;
  clienteNombre: string;
  estado: GastroOrdenEstado;
  items: GastroOrdenItem[];
  descuentoPct: number;
  subtotal: number;
  descuentoMonto: number;
  total: number;
  medioPago: string;
  comprobanteNumero: string;
  observaciones: string;
  abiertaAt: string;
  cerradaAt: string | null;
  creadaPor: string;
  cobradaPor: string;
}

export interface GastronomiaDatabase {
  version: number;
  updatedAt: string;
  seqOrden: number;
  seqMesa: number;
  config: GastroConfig;
  mesas: GastroMesa[];
  categorias: GastroCategoria[];
  modificadores: GastroModificadorGrupo[];
  cartaItems: GastroCartaItem[];
  personal: GastroPersonal[];
  ordenes: GastroOrden[];
}
