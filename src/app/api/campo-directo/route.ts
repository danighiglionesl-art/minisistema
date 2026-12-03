import { NextRequest, NextResponse } from "next/server";
import {
  handleCampoDirectoGet,
  handleCampoDirectoPost,
} from "@/lib/erp/handlers/campo-directo-handler";
import {
  ensureBaseMiniSistemaTenant,
  getTenantBySlug,
} from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}

async function resolveCampoDirectoTenant(req: NextRequest) {
  const forcedSlug = (req.nextUrl.searchParams.get("tenant") || "").trim().toLowerCase();
  if (forcedSlug && forcedSlug !== "minisistema") {
    const custom = await getTenantBySlug(forcedSlug);
    if (custom) return custom;
  }
  return ensureBaseMiniSistemaTenant();
}

export async function GET(req: NextRequest) {
  const tenant = await resolveCampoDirectoTenant(req);
  return handleCampoDirectoGet(req, tenant);
}

export async function POST(req: NextRequest) {
  const tenant = await resolveCampoDirectoTenant(req);
  return handleCampoDirectoPost(req, tenant);
}
