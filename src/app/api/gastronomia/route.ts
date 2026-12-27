import { NextRequest, NextResponse } from "next/server";
import { getPublicCartaForTenant } from "@/lib/erp/handlers/gastronomia-handler";
import {
  getTenantBySlug,
  resolveActiveTenantFromRequest,
} from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const forcedSlug = (req.nextUrl.searchParams.get("tenant") || "").trim().toLowerCase();
  const tenant = forcedSlug
    ? (await getTenantBySlug(forcedSlug)) || (await resolveActiveTenantFromRequest(req))
    : await resolveActiveTenantFromRequest(req);
  const data = await getPublicCartaForTenant(tenant);
  return NextResponse.json({ ok: true, ...data });
}
