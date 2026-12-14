import { NextRequest, NextResponse } from "next/server";
import { getTenantMediaFromDb } from "@/lib/erp/supabase-server";
import { getTenantBySlug } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: {
    params: Promise<{
      tenantSlug: string;
      mediaKey: string;
      filename: string;
    }>;
  }
): Promise<NextResponse> {
  const { tenantSlug, mediaKey, filename } = await context.params;
  const cleanSlug = String(tenantSlug || "").trim().toLowerCase();
  const cleanKey = String(mediaKey || "").trim();

  if (
    !cleanSlug ||
    !cleanKey.startsWith("pp_pdf_") ||
    !cleanKey.toLowerCase().endsWith(".pdf") ||
    /[^a-zA-Z0-9._-]/.test(cleanKey)
  ) {
    return new NextResponse("PDF no válido", { status: 400 });
  }

  const tenant = await getTenantBySlug(cleanSlug);
  if (!tenant) {
    return new NextResponse("Comercio no encontrado", { status: 404 });
  }

  const media = await getTenantMediaFromDb(tenant, cleanKey);
  if (!media || !media.data_b64) {
    return new NextResponse("Documento PDF no encontrado", { status: 404 });
  }

  const bytes = Buffer.from(media.data_b64, "base64");
  const safeFileName =
    String(filename || cleanKey)
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/_{2,}/g, "_") || "Nota_de_Pedido.pdf";
  const finalFileName = safeFileName.toLowerCase().endsWith(".pdf")
    ? safeFileName
    : `${safeFileName}.pdf`;
  const forceDownload = req.nextUrl.searchParams.get("download") === "1";

  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${forceDownload ? "attachment" : "inline"}; filename="${finalFileName}"`,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=604800, immutable",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
