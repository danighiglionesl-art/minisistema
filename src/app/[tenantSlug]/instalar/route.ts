import { NextRequest, NextResponse } from "next/server";
import { renderInstalarAppHtmlResponse } from "@/lib/erp/render-instalar-app";
import { getTenantBySlug } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantSlug: string }> }
) {
  const { tenantSlug } = await context.params;
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) {
    return NextResponse.json(
      { ok: false, message: "Comercio no encontrado." },
      { status: 404 }
    );
  }
  const host =
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    "www.minisistema.com.ar";
  const proto =
    host.includes("localhost") || host.startsWith("127.") ? "http" : "https";
  return renderInstalarAppHtmlResponse({
    tenant,
    siteOrigin: `${proto}://${host}`,
    useSubpathRouting: true,
    userAgent: req.headers.get("user-agent") || "",
  });
}
