import { NextResponse } from "next/server";
import {
  ERP_ASSET_MAJOR,
  ERP_ASSET_MINOR,
  getErpAppVersion,
  getErpAssetVersion,
  getErpDeploySha,
} from "@/lib/erp/erp-version";

export const dynamic = "force-dynamic";
export const preferredRegion = "gru1";

export async function GET() {
  const assetVer = getErpAssetVersion();
  const appVer = getErpAppVersion();
  return NextResponse.json(
    {
      ok: true,
      version: assetVer,
      appVersion: appVer,
      major: ERP_ASSET_MAJOR,
      minor: ERP_ASSET_MINOR,
      sha: getErpDeploySha(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "CDN-Cache-Control": "no-store",
        "Vercel-CDN-Cache-Control": "no-store",
        Pragma: "no-cache",
        Expires: "0",
      },
    }
  );
}
