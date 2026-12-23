import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getTenantMediaFromDb } from "@/lib/erp/supabase-server";
import { resolveActiveTenantFromRequest } from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

interface CachedMediaEntry {
  bytes: Uint8Array;
  mimeType: string;
  etag: string;
  expiresAt: number;
}

const MAX_MEDIA_CACHE_ENTRIES = 160;
const MAX_MEDIA_CACHE_BYTES = 28 * 1024 * 1024;
const mediaMemoryCache = new Map<string, CachedMediaEntry>();
let mediaMemoryCacheBytes = 0;

function getCachedMedia(key: string): CachedMediaEntry | null {
  const entry = mediaMemoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    mediaMemoryCache.delete(key);
    mediaMemoryCacheBytes = Math.max(0, mediaMemoryCacheBytes - entry.bytes.byteLength);
    return null;
  }
  // LRU bump
  mediaMemoryCache.delete(key);
  mediaMemoryCache.set(key, entry);
  return entry;
}

function setCachedMedia(key: string, entry: CachedMediaEntry): void {
  if (entry.bytes.byteLength > 4 * 1024 * 1024) return;
  const prev = mediaMemoryCache.get(key);
  if (prev) {
    mediaMemoryCache.delete(key);
    mediaMemoryCacheBytes = Math.max(0, mediaMemoryCacheBytes - prev.bytes.byteLength);
  }
  while (
    mediaMemoryCache.size >= MAX_MEDIA_CACHE_ENTRIES ||
    (mediaMemoryCacheBytes + entry.bytes.byteLength > MAX_MEDIA_CACHE_BYTES &&
      mediaMemoryCache.size > 0)
  ) {
    const oldestKey = mediaMemoryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = mediaMemoryCache.get(oldestKey);
    mediaMemoryCache.delete(oldestKey);
    if (oldest) {
      mediaMemoryCacheBytes = Math.max(0, mediaMemoryCacheBytes - oldest.bytes.byteLength);
    }
  }
  mediaMemoryCache.set(key, entry);
  mediaMemoryCacheBytes += entry.bytes.byteLength;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ category: string; filename: string }> }
) {
  const { filename } = await context.params;
  const tenant = await resolveActiveTenantFromRequest(req);
  const cacheKey = `${tenant.db_schema}:${filename}`;
  const isImmutableProductKey = /^prod_\d+_[a-z0-9]+\./i.test(filename);

  let cached = getCachedMedia(cacheKey);
  if (!cached) {
    const media = await getTenantMediaFromDb(tenant, filename);
    if (!media || !media.data_b64) {
      return new NextResponse("Not found", { status: 404 });
    }
    const buf = Buffer.from(media.data_b64, "base64");
    const isPdf =
      (media.mime_type || "").toLowerCase().includes("pdf") ||
      filename.toLowerCase().endsWith(".pdf");
    const mimeType = media.mime_type || (isPdf ? "application/pdf" : "image/jpeg");
    const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16);
    cached = {
      bytes: new Uint8Array(buf),
      mimeType,
      etag: `"m-${hash}"`,
      expiresAt: Date.now() + (isImmutableProductKey ? 60 * 60_000 : 10 * 60_000),
    };
    setCachedMedia(cacheKey, cached);
  }

  const ifNoneMatch = (req.headers.get("if-none-match") || "").trim();
  const cacheControl = isImmutableProductKey
    ? "public, max-age=31536000, immutable"
    : "public, max-age=86400";

  if (ifNoneMatch && ifNoneMatch === cached.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: cached.etag,
        "Cache-Control": cacheControl,
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
      },
    });
  }

  const isPdf =
    cached.mimeType.toLowerCase().includes("pdf") || filename.toLowerCase().endsWith(".pdf");
  const download = req.nextUrl.searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "Content-Type": cached.mimeType,
    "Content-Length": String(cached.bytes.byteLength),
    ETag: cached.etag,
    "Cache-Control": cacheControl,
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
  if (isPdf) {
    headers["Content-Disposition"] = `${download ? "attachment" : "inline"}; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`;
  }
  return new NextResponse(Buffer.from(cached.bytes), {
    status: 200,
    headers,
  });
}
