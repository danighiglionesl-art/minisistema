export interface SmartImageCandidate {
  label: string;
  url: string;
  thumbUrl: string;
  source: "google" | "ean" | "bing";
  domain: string;
  score: number;
}

export interface SmartImageSearchResult {
  effectiveQuery: string;
  usedGoogleGrounding: boolean;
  candidates: SmartImageCandidate[];
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const STOP_WORDS = new Set([
  "de",
  "del",
  "la",
  "el",
  "los",
  "las",
  "en",
  "con",
  "sin",
  "para",
  "por",
  "x",
  "un",
  "una",
  "y",
  "o",
  "a",
  "al",
  "g",
  "gr",
  "grs",
  "kg",
  "ml",
  "cc",
  "l",
  "lt",
  "lts",
  "u",
  "unid",
  "unidad",
  "unidades",
  "pack",
  "caja",
  "botella",
  "lata",
  "sobre",
  "bolsa",
  "envase",
  "producto",
  "argentina",
  "compra",
  "online",
  "tienda",
  "precio",
]);

const STOCK_OR_NOISE_RE =
  /shutterstock|istockphoto|alamy|depositphotos|dreamstime|gettyimages|123rf|freepik|vecteezy|pinterest|pinimg|pixabay|pexels|unsplash|canstockphoto|bigstockphoto|stock\.adobe/i;

const AR_STORE_BOOST_RE =
  /\.com\.ar|\.ar\/|mercadolibre|mlstatic|tiendanube|mitiendanube|d22fxaf9t8d39k\.cloudfront\.net|dcdn-us\.mitiendanube|vtexassets|vteximg|pricely\.ar|rappi\.com\.ar|farmacity|jumbo|disco|vea|diaonline|masonline|coto|carrefour|changomas|vital|makro|fragances|bagues|natura/i;

const FLYER_PENALTY_RE = /kimbino|kimbicdn|folleto|catalogo-desde|ofertas-catalogo|tiendeo/i;

const FOREIGN_NON_ES_RE =
  /\.(fr|de|ru|cn|jp|kr|pl|tr|it|nl|se|no|fi|cz|hu|ro|gr|ua|vn|th|id|my)\b|gioiapura|swarovski|bague-femme|bijoux/i;

function stripAccents(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function cleanProductQuery(raw: string): string {
  return String(raw || "")
    .replace(/\bX\s+(\d)/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCoreTokens(raw: string): string[] {
  const norm = stripAccents(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const tokens: string[] = [];
  for (const t of norm.split(/\s+/)) {
    if (t.length < 2) continue;
    if (STOP_WORDS.has(t)) continue;
    if (/^\d+$/.test(t)) continue;
    if (!tokens.includes(t)) tokens.push(t);
  }
  return tokens;
}

function extractNumericEan(barcode: string): string {
  const clean = String(barcode || "").trim();
  if (/^\d{8,14}$/.test(clean)) return clean;
  return "";
}

function safeDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function isSafePublicHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      host.startsWith("0.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^\[?(fe80|fc00|fd[0-9a-f]{2}):/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

interface RawCandidate {
  title: string;
  url: string;
  thumbUrl: string;
  pageUrl: string;
  source: "google" | "ean" | "bing";
}

async function fetchBingImagesAsync(
  query: string,
  count = 30
): Promise<RawCandidate[]> {
  if (!query.trim()) return [];
  try {
    const res = await fetch(
      `https://www.bing.com/images/async?q=${encodeURIComponent(
        query
      )}&first=1&count=${count}&mkt=es-AR&setlang=es`,
      {
        headers: {
          "User-Agent": BROWSER_UA,
          "Accept-Language": "es-AR,es;q=0.9",
        },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) return [];
    const html = await res.text();
    const out: RawCandidate[] = [];
    for (const m of html.matchAll(/m="([^"]+)"/g)) {
      const dec = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&");
      if (!dec.includes('"murl"')) continue;
      try {
        const obj = JSON.parse(dec) as {
          t?: string;
          murl?: string;
          turl?: string;
          purl?: string;
        };
        const murl = String(obj.murl || "").trim();
        if (!murl || !isSafePublicHttpUrl(murl)) continue;
        if (/\.(svg|ico|gif)(\?|$)/i.test(murl)) continue;
        out.push({
          title: String(obj.t || "").trim(),
          url: murl,
          thumbUrl:
            obj.turl && isSafePublicHttpUrl(obj.turl) ? String(obj.turl) : murl,
          pageUrl: String(obj.purl || "").trim(),
          source: "bing",
        });
      } catch {
        // Ignore malformed JSON snippet
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function checkPricelyEanImage(ean: string): Promise<RawCandidate | null> {
  if (!ean) return null;
  const url = `https://images.pricely.ar/images/1/${ean}.jpg`;
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(2000),
    });
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.startsWith("image/")) {
      return {
        title: `EAN ${ean} (Pricely Argentina)`,
        url,
        thumbUrl: url,
        pageUrl: `https://pricely.ar/product/${ean}`,
        source: "ean",
      };
    }
  } catch {
    // Ignore timeout / missing EAN
  }
  return null;
}

function extractProductImagesFromHtml(html: string, baseUrl: string): string[] {
  const urls: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    let u = raw.trim().replace(/&amp;/g, "&");
    if (!u) return;
    if (u.startsWith("//")) u = `https:${u}`;
    else if (u.startsWith("/") && baseUrl) {
      try {
        u = new URL(u, baseUrl).href;
      } catch {
        return;
      }
    }
    if (
      isSafePublicHttpUrl(u) &&
      !/\.(svg|ico|gif)(\?|$)/i.test(u) &&
      !/favicon|logo[-_]|icon[-_]|sprite|placeholder|avatar|banner[-_]/i.test(u)
    ) {
      urls.push(u);
    }
  };

  // 1) JSON-LD Product schema images (highest accuracy for e-commerce pages)
  for (const m of html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const visit = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        const rec = node as Record<string, unknown>;
        const typeVal = String(rec["@type"] || "");
        if (/Product/i.test(typeVal) && rec.image) {
          const imgs = Array.isArray(rec.image) ? rec.image : [rec.image];
          for (const im of imgs) {
            if (typeof im === "string") add(im);
            else if (im && typeof im === "object") {
              const imObj = im as Record<string, unknown>;
              add(imObj.url || imObj.contentUrl);
            }
          }
        }
        if (rec["@graph"]) visit(rec["@graph"]);
      };
      visit(parsed);
    } catch {
      // Ignore invalid JSON-LD
    }
  }

  // 2) OpenGraph & Twitter Card meta images
  for (const m of html.matchAll(
    /<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["'][^>]*>/gi
  )) {
    const contentMatch = m[0].match(/content=["']([^"']+)["']/i);
    if (contentMatch) add(contentMatch[1]);
  }

  return Array.from(new Set(urls));
}

function extractTitleFromHtml(html: string): string {
  const ogTitle = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
  );
  if (ogTitle?.[1]) return ogTitle[1].trim();
  const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return titleTag?.[1]?.trim() || "";
}

async function fetchGoogleGroundedProductImages(
  query: string
): Promise<RawCandidate[]> {
  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ""
  ).trim();
  if (!apiKey || !query.trim()) return [];

  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1/interactions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model: "gemini-3.5-flash-lite",
          store: false,
          tools: [{ type: "google_search" }],
          input: `Buscá en tiendas online de Argentina (Mercado Libre, Tiendanube, farmacias, perfumerías o supermercados argentinos) la página exacta del producto: "${query}". Respondé brevemente con los títulos exactos de los productos encontrados.`,
        }),
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, unknown>;

    // Extract grounded page URLs from Interactions API steps/outputs/grounding payloads
    const pageUrls = new Set<string>();
    const collectUrls = (node: unknown, depth = 0) => {
      if (!node || depth > 8) return;
      if (typeof node === "string") {
        for (const m of node.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) {
          const u = m[0].replace(/[.,;]+$/, "");
          if (isSafePublicHttpUrl(u)) pageUrls.add(u);
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) collectUrls(item, depth + 1);
        return;
      }
      if (typeof node === "object") {
        const rec = node as Record<string, unknown>;
        for (const k of ["url", "uri", "link", "href"]) {
          if (typeof rec[k] === "string" && isSafePublicHttpUrl(rec[k] as string)) {
            pageUrls.add(rec[k] as string);
          }
        }
        for (const v of Object.values(rec)) {
          collectUrls(v, depth + 1);
        }
      }
    };
    collectUrls(data.steps || data.outputs || data);

    const urlsToInspect = Array.from(pageUrls)
      .filter(
        (u) =>
          !/google\.com\/search|youtube\.com|facebook\.com|instagram\.com|tiktok\.com|wikipedia\.org/i.test(
            u
          )
      )
      .slice(0, 6);

    if (urlsToInspect.length === 0) return [];

    const pageResults = await Promise.allSettled(
      urlsToInspect.map(async (pageUrl): Promise<RawCandidate[]> => {
        const pageRes = await fetch(pageUrl, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept-Language": "es-AR,es;q=0.9",
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(3200),
        });
        if (!pageRes.ok) return [];
        const finalUrl = pageRes.url || pageUrl;
        const ct = (pageRes.headers.get("content-type") || "").toLowerCase();
        if (ct.startsWith("image/")) {
          return [
            {
              title: query,
              url: finalUrl,
              thumbUrl: finalUrl,
              pageUrl: finalUrl,
              source: "google",
            },
          ];
        }
        if (!ct.includes("html")) return [];
        const html = (await pageRes.text()).slice(0, 220_000);
        const pageTitle = extractTitleFromHtml(html) || query;
        const imgs = extractProductImagesFromHtml(html, finalUrl).slice(0, 2);
        return imgs.map((imgUrl) => ({
          title: pageTitle,
          url: imgUrl,
          thumbUrl: imgUrl,
          pageUrl: finalUrl,
          source: "google" as const,
        }));
      })
    );

    const out: RawCandidate[] = [];
    for (const r of pageResults) {
      if (r.status === "fulfilled" && Array.isArray(r.value)) {
        out.push(...r.value);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function scoreCandidate(
  cand: RawCandidate,
  tokens: string[],
  ean: string
): number {
  const hay = stripAccents(
    `${cand.title} ${cand.pageUrl} ${cand.url}`
  ).toLowerCase();
  let score = 0;

  if (cand.source === "ean") score += 18;
  if (cand.source === "google") score += 12;

  if (ean && hay.includes(ean)) {
    score += 15;
  }

  let matchedCount = 0;
  tokens.forEach((tok, idx) => {
    if (hay.includes(tok)) {
      matchedCount += 1;
      // Brand / first 2 distinctive words weigh most heavily
      score += idx === 0 ? 7 : idx === 1 ? 5 : 3;
    }
  });

  if (tokens.length >= 2 && matchedCount === 0 && cand.source === "bing") {
    score -= 6;
  }
  if (AR_STORE_BOOST_RE.test(hay)) {
    score += 4;
  }
  if (STOCK_OR_NOISE_RE.test(hay)) {
    score -= 16;
  }
  if (FLYER_PENALTY_RE.test(hay)) {
    score -= 5;
  }
  if (FOREIGN_NON_ES_RE.test(hay)) {
    score -= 12;
  }

  return score;
}

export async function searchSmartProductImages(params: {
  q?: string;
  nombre?: string;
  marca?: string;
  rubro?: string;
  barcode?: string;
}): Promise<SmartImageSearchResult> {
  const manualQ = cleanProductQuery(params.q || "");
  const nombreClean = cleanProductQuery(params.nombre || "");
  const marcaClean = cleanProductQuery(params.marca || "");
  const ean = extractNumericEan(params.barcode || "");

  // Build effective query without duplicating brand if nombre already contains it
  let effectiveQuery = manualQ;
  if (!effectiveQuery) {
    const normNom = stripAccents(nombreClean).toLowerCase();
    const normMarca = stripAccents(marcaClean).toLowerCase();
    if (
      marcaClean &&
      normMarca.length >= 2 &&
      !normNom.includes(normMarca) &&
      !/^sin marca$|^generico$|^generica$/i.test(normMarca)
    ) {
      effectiveQuery = `${marcaClean} ${nombreClean}`.trim();
    } else {
      effectiveQuery = nombreClean || ean;
    }
  }

  if (!effectiveQuery && !ean) {
    return { effectiveQuery: "", usedGoogleGrounding: false, candidates: [] };
  }

  const tokens = extractCoreTokens(effectiveQuery);
  const coreShortQuery = tokens.slice(0, 5).join(" ").trim();
  const bingMainQuery = manualQ
    ? effectiveQuery
    : `${effectiveQuery} argentina`.trim();

  // Phase 1: Instant parallel searches (EAN + Bing full + Bing concise core)
  const [pricelyHit, bingEanHits, bingMainHits, bingCoreHits] =
    await Promise.all([
      ean ? checkPricelyEanImage(ean) : Promise.resolve(null),
      ean
        ? fetchBingImagesAsync(ean, 16).then((list) =>
            list.map((c) => ({ ...c, source: "ean" as const }))
          )
        : Promise.resolve([] as RawCandidate[]),
      effectiveQuery ? fetchBingImagesAsync(bingMainQuery, 30) : Promise.resolve([]),
      coreShortQuery && coreShortQuery.toLowerCase() !== effectiveQuery.toLowerCase()
        ? fetchBingImagesAsync(coreShortQuery, 30)
        : Promise.resolve([]),
    ]);

  const rawList: RawCandidate[] = [];
  if (pricelyHit) rawList.push(pricelyHit);
  rawList.push(...bingEanHits, ...bingMainHits, ...bingCoreHits);

  // Check if Phase 1 already yielded strong matches for brand + product tokens
  const strongThreshold = tokens.length >= 2 ? 12 : 7;
  const strongCountPhase1 = rawList.filter(
    (c) => scoreCandidate(c, tokens, ean) >= strongThreshold
  ).length;

  // Phase 2: Invoke real Google Search Grounding (Gemini Interactions API) when
  // Bing didn't find >= 4 strong matches (e.g. niche Argentine brands like Bagués Nümina)
  let usedGoogleGrounding = false;
  if (strongCountPhase1 < 4 && effectiveQuery) {
    const googleHits = await fetchGoogleGroundedProductImages(effectiveQuery);
    if (googleHits.length > 0) {
      usedGoogleGrounding = true;
      rawList.push(...googleHits);
    }
  }

  // Deduplicate by normalized URL and rank by relevance score
  const byUrl = new Map<string, SmartImageCandidate>();
  for (const item of rawList) {
    const normKey = item.url.replace(/^http:\/\//i, "https://").split("#")[0];
    const score = scoreCandidate(item, tokens, ean);
    if (score < -4) continue;
    const prev = byUrl.get(normKey);
    if (!prev || score > prev.score) {
      byUrl.set(normKey, {
        label: item.title || effectiveQuery || "Imagen web",
        url: item.url,
        thumbUrl: item.thumbUrl || item.url,
        source: item.source,
        domain: safeDomain(item.pageUrl || item.url),
        score,
      });
    }
  }

  const ranked = Array.from(byUrl.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);

  return {
    effectiveQuery,
    usedGoogleGrounding,
    candidates: ranked,
  };
}

export async function downloadRemoteProductImage(
  imageUrl: string,
  fallbackUrl?: string
): Promise<{ mimeType: string; ext: string; base64: string } | null> {
  const candidates = [imageUrl, fallbackUrl].filter(
    (u): u is string => Boolean(u && isSafePublicHttpUrl(u))
  );
  for (const targetUrl of candidates) {
    try {
      const parsed = new URL(targetUrl);
      const res = await fetch(targetUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          Referer: `${parsed.protocol}//${parsed.host}/`,
        },
        redirect: "follow",
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) continue;
      const rawCt = (res.headers.get("content-type") || "").toLowerCase();
      let mimeType = "";
      if (rawCt.includes("image/png")) mimeType = "image/png";
      else if (rawCt.includes("image/webp")) mimeType = "image/webp";
      else if (rawCt.includes("image/jpeg") || rawCt.includes("image/jpg"))
        mimeType = "image/jpeg";
      else if (rawCt.startsWith("image/")) mimeType = "image/jpeg";
      else continue;

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 512 || buf.length > 2_600_000) continue;

      const ext =
        mimeType === "image/png"
          ? "png"
          : mimeType === "image/webp"
            ? "webp"
            : "jpg";
      return {
        mimeType,
        ext,
        base64: buf.toString("base64"),
      };
    } catch {
      // Try next URL fallback
    }
  }
  return null;
}
