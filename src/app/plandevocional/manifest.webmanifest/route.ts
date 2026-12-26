import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    {
      name: "Plan Devocional 2027 • Centro Cristiano Nueva Vida",
      short_name: "Devocional 2027",
      description:
        "Plan de lectura bíblica de 365 días de Centro Cristiano Nueva Vida.",
      start_url: "/plandevocional",
      scope: "/plandevocional",
      display: "standalone",
      orientation: "portrait",
      background_color: "#f8f6f0",
      theme_color: "#3b3629",
      icons: [
        {
          src: "/plandevocional-icon.svg",
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any maskable",
        },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    }
  );
}
