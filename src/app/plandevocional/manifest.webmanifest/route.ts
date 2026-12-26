import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const host = (
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");

  const isDedicatedDomain =
    host === "plandevocional.com.ar" || host === "www.plandevocional.com.ar";

  return NextResponse.json(
    {
      id: "minisistema-plandevocional",
      name: "Plan Devocional • Centro Cristiano Nueva Vida",
      short_name: "Plan Devocional",
      description:
        "Plan de lectura bíblica continua de 365 días. Centro Cristiano Nueva Vida.",
      start_url: isDedicatedDomain ? "/" : "/plandevocional",
      scope: isDedicatedDomain ? "/" : "/plandevocional",
      display: "standalone",
      orientation: "portrait",
      background_color: "#F4F7F9",
      theme_color: "#112D3A",
      lang: "es-AR",
      icons: [
        {
          src: "/sistema/assets/img/minisistema/icon-192.png?v=4",
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/sistema/assets/img/minisistema/icon-512.png?v=4",
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/sistema/assets/img/minisistema/icon-maskable-192.png?v=4",
          sizes: "192x192",
          type: "image/png",
          purpose: "maskable",
        },
        {
          src: "/sistema/assets/img/minisistema/icon-maskable-512.png?v=4",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}
