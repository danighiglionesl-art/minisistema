import { after, NextRequest, NextResponse } from "next/server";
import { handleMercadoLibreWebhookNotification } from "@/lib/erp/mercadolibre-service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "minisistema-mercadolibre-webhook",
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) || {};
  after(async () => {
    await handleMercadoLibreWebhookNotification(body as Record<string, unknown>);
  });
  return NextResponse.json({ ok: true, received: true }, { status: 200 });
}
