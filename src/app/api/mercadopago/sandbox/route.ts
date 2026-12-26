import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      ok: false,
      error: "mp_sandbox_disabled",
      message:
        "El enlace de adhesión simulado fue deshabilitado. Generá un enlace real de Mercado Pago desde Administrador General → Comercios Habilitados luego de vincular el Access Token de producción en Credenciales API.",
    },
    { status: 410 }
  );
}
