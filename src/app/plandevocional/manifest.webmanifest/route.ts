import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    {
      id: "minisistema-plandevocional",
      name: "Plan Devocional 2027 • Centro Cristiano Nueva Vida",
      short_name: "Devocional 2027",
      description:
        "Plan de lectura bíblica de 365 días de Centro Cristiano Nueva Vida.",
      start_url: "/plandevocional",
      scope: "/plandevocional",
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
