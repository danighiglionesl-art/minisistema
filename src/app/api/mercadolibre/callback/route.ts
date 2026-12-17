import { NextRequest, NextResponse } from "next/server";
import { completeMercadoLibreOAuthCallback } from "@/lib/erp/mercadolibre-service";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const code = String(req.nextUrl.searchParams.get("code") || "").trim();
  const state = String(req.nextUrl.searchParams.get("state") || "").trim();
  const oauthError = String(req.nextUrl.searchParams.get("error") || "").trim();
  const oauthErrorDesc = String(
    req.nextUrl.searchParams.get("error_description") || ""
  ).trim();

  if (oauthError) {
    const fallbackUrl = new URL("https://www.minisistema.com.ar/sistema");
    fallbackUrl.searchParams.set("ml_error", oauthErrorDesc || oauthError);
    return NextResponse.redirect(fallbackUrl);
  }

  try {
    const result = await completeMercadoLibreOAuthCallback(code, state);
    const target = new URL(`${result.returnOrigin}/sistema`);

    if (result.ok) {
      target.searchParams.set("ml_connected", "1");
      if (result.nickname) {
        target.searchParams.set("ml_user", result.nickname);
      }
    } else {
      target.searchParams.set(
        "ml_error",
        result.message || "No se pudo completar la vinculación con Mercado Libre."
      );
    }

    return NextResponse.redirect(target);
  } catch (err) {
    const fallbackUrl = new URL("https://www.minisistema.com.ar/sistema");
    fallbackUrl.searchParams.set(
      "ml_error",
      err instanceof Error ? err.message : "Error inesperado al vincular con Mercado Libre."
    );
    return NextResponse.redirect(fallbackUrl);
  }
}
