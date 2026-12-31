import { NextRequest, NextResponse } from "next/server";
import { resolveActiveTenantFromRequest } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

interface AssetLinkEntry {
  relation: string[];
  target: {
    namespace: "android_app";
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

function parseFingerprints(raw: string | undefined): string[] {
  return String(raw || "")
    .split(/[\s,;]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(s));
}

export async function GET(req: NextRequest) {
  const tenant = await resolveActiveTenantFromRequest(req);
  const slugKey = String(tenant.slug || "minisistema")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "_");

  const entries: AssetLinkEntry[] = [];

  // Override completo opcional vía JSON en env (PLAY_ASSETLINKS_JSON)
  const rawOverride = process.env.PLAY_ASSETLINKS_JSON;
  if (rawOverride) {
    try {
      const parsed = JSON.parse(rawOverride);
      if (Array.isArray(parsed)) {
        return NextResponse.json(parsed, {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }
    } catch {
      // Continuar con resolución por tenant
    }
  }

  if (tenant.slug === "casanueva") {
    const fingerprints = parseFingerprints(
      process.env.CASANUEVA_PLAY_SHA256 || process.env[`${slugKey}_PLAY_SHA256`]
    );
    const packageName = (
      process.env.CASANUEVA_PLAY_PACKAGE || "ar.com.cn.app"
    ).trim();
    if (fingerprints.length > 0) {
      entries.push({
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      });
    }
  } else {
    const fingerprints = parseFingerprints(process.env[`${slugKey}_PLAY_SHA256`]);
    const packageName = (process.env[`${slugKey}_PLAY_PACKAGE`] || "").trim();
    if (packageName && fingerprints.length > 0) {
      entries.push({
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      });
    }
  }

  return NextResponse.json(entries, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
