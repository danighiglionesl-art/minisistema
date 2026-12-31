import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getErpAppVersion, getErpAssetVersion } from "./erp-version";
import { extractErpSessionFromRequest } from "./erp-session";
import { enforceOptionBranding } from "./tenant-service";
import {
  type ErpTenantRecord,
  MINISISTEMA_OFFICIAL_COLORS as MS_COLORS,
} from "./types";

const templateCache = new Map<string, string>();

function readTemplate(kind: "sistema" | "carrito" | "verificador"): string {
  const cached = templateCache.get(kind);
  if (cached && process.env.NODE_ENV === "production") return cached;
  const fullPath = path.join(
    process.cwd(),
    "src",
    "lib",
    "erp",
    "templates",
    `${kind}.html`
  );
  const raw = fs.readFileSync(fullPath, "utf8");
  templateCache.set(kind, raw);
  return raw;
}

function upgradeStaticLogoToWebp(url: string, tenantSlug: string): string {
  const raw = String(url || "").trim();
  if (!raw) return raw;
  const [pathname, query] = raw.split("?");
  const suffix = query ? `?${query}` : "";
  if (pathname === "/sistema/assets/img/logo-full.png") {
    return tenantSlug === "casanueva"
      ? `/sistema/assets/img/casanueva/logo-full.webp${suffix}`
      : `/sistema/assets/img/logo-full.webp${suffix}`;
  }
  const webpMap: Record<string, string> = {
    "/sistema/assets/img/casanueva/logo-full.png": "/sistema/assets/img/casanueva/logo-full.webp",
    "/sistema/assets/img/minisistema/logo-1x1.png": "/sistema/assets/img/minisistema/logo-1x1.webp",
    "/sistema/assets/img/minisistema/logo-horizontal.png": "/sistema/assets/img/minisistema/logo-horizontal.webp",
    "/sistema/assets/img/minisistema/logo-symbol.png": "/sistema/assets/img/minisistema/logo-symbol.webp",
    "/sistema/assets/img/paseo-alberdi/logo-1x1.png": "/sistema/assets/img/paseo-alberdi/logo-1x1.webp",
    "/sistema/assets/img/paseo-alberdi/logo-horizontal.png": "/sistema/assets/img/paseo-alberdi/logo-horizontal.webp",
    "/sistema/assets/img/paseo-alberdi/logo-symbol.png": "/sistema/assets/img/paseo-alberdi/logo-symbol.webp",
  };
  const mapped = webpMap[pathname];
  return mapped ? `${mapped}${suffix}` : raw;
}

function resolveBrandForRender(tenant: ErpTenantRecord) {
  const rawBrand = enforceOptionBranding(
    tenant.option_type,
    tenant.is_base,
    tenant.branding
  );
  const logo1x1Url = upgradeStaticLogoToWebp(rawBrand.logo1x1Url, tenant.slug);
  const logoHorizontalUrl = upgradeStaticLogoToWebp(
    rawBrand.logoHorizontalUrl,
    tenant.slug
  );
  const logoSymbolUrl =
    tenant.slug === "casanueva" &&
    rawBrand.logoSymbolUrl === "/sistema/assets/img/icon-192.png"
      ? "/sistema/assets/img/casanueva/icon-192.png"
      : upgradeStaticLogoToWebp(rawBrand.logoSymbolUrl, tenant.slug);

  return {
    ...rawBrand,
    logo1x1Url,
    logoHorizontalUrl,
    logoSymbolUrl,
  };
}

function replaceVisibleCopy(str: string, tenant: ErpTenantRecord): string {
  if (!str) return str;
  const brand = resolveBrandForRender(tenant);
  const fantasy = tenant.fantasy_name || tenant.business_name || "MiniSistema";
  const upperFantasy = fantasy.toUpperCase();
  const erpTitle = tenant.is_base ? "MiniSistema ERP" : `${fantasy} · ERP`;

  const cleanDomain = (tenant.custom_domain || "www.minisistema.com.ar")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const bareDomain = cleanDomain.replace(/^www\./i, "");

  // Para Casa Nueva la plantilla ya lleva su propia copia oficial; evitar doble reemplazo ("Supermercadomercado")
  if (tenant.slug === "casanueva") {
    return str
      .replace(/CLUB CACHITA/g, (brand.clubName || "CLUB FIDEL").toUpperCase())
      .replace(/Club Cachita/g, brand.clubName || "Club Fidel");
  }

  return str
    .replace(/CASA NUEVA SUPERMERCADO/g, upperFantasy)
    .replace(/Casa Nueva Supermercado/g, fantasy)
    .replace(/CASA NUEVA SUPER/g, upperFantasy)
    .replace(/Casa Nueva Super/g, fantasy)
    .replace(/CASA NUEVA ERP/g, erpTitle.toUpperCase())
    .replace(/Casa Nueva ERP/g, erpTitle)
    .replace(/Casa Nueva CN/g, fantasy)
    .replace(/CASA NUEVA/g, upperFantasy)
    .replace(/Casa Nueva/g, fantasy)
    .replace(/CLUB CACHITA/g, (brand.clubName || "CLUB MINISISTEMA").toUpperCase())
    .replace(/Club Cachita/g, brand.clubName || "Club MiniSistema")
    .replace(/Cachita/g, tenant.slug === "casanueva" ? "Cachita" : fantasy)
    .replace(/fidelizacion@cn\.com\.ar/gi, brand.emailInfo)
    .replace(/ventas@cn\.com\.ar/gi, brand.emailInfo)
    .replace(/\+54\s*9\s*3584\s*19-8605/g, brand.whatsappDisplay)
    .replace(/5493584198605/g, brand.whatsappDigits)
    .replace(/3584198605/g, brand.whatsappDigits)
    .replace(
      /Riveros Gigena N° 50 - Alcira Gigena \(Córdoba\)/g,
      brand.address
    )
    .replace(/www\.cn\.com\.ar/gi, cleanDomain)
    .replace(/https?:\/\/cn\.com\.ar/gi, `https://${cleanDomain}`)
    .replace(/\bcn\.com\.ar/gi, bareDomain);
}

function transformHtmlOutsideScripts(
  html: string,
  tenant: ErpTenantRecord
): string {
  const blockRe =
    /(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->)/gi;
  const parts = html.split(blockRe);
  for (let i = 0; i < parts.length; i += 2) {
    const tokens = parts[i].split(/(<[^>]+>)/g);
    for (let j = 0; j < tokens.length; j++) {
      if (j % 2 === 0) {
        tokens[j] = replaceVisibleCopy(tokens[j], tenant);
      } else {
        tokens[j] = tokens[j].replace(
          /\b(alt|title|placeholder|aria-label)="([^"]*)"/gi,
          (_m, attr, val) => `${attr}="${replaceVisibleCopy(val, tenant)}"`
        );
      }
    }
    parts[i] = tokens.join("");
  }
  return parts.join("");
}

export function renderErpHtmlResponse(params: {
  kind: "sistema" | "carrito" | "verificador";
  tenant: ErpTenantRecord;
  siteOrigin: string;
  useSubpathRouting?: boolean;
  req?: NextRequest;
}): NextResponse {
  const { kind, tenant, siteOrigin, useSubpathRouting = false, req } = params;
  const serverSession = req ? extractErpSessionFromRequest(req, tenant.slug) : null;
  const isServerDanielAdmin = Boolean(
    tenant.is_base &&
      serverSession &&
      String(serverSession.username || "").trim().toLowerCase() === "danielg"
  );

  // Validar si el módulo carrito / verificador está contratado en este comercio
  if (
    !tenant.is_base &&
    kind === "carrito" &&
    Array.isArray(tenant.enabled_modules) &&
    !tenant.enabled_modules.includes("carrito")
  ) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8"><title>Módulo no habilitado</title></head><body style="font-family:system-ui;background:#112D3A;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:2rem;"><div><h1 style="color:#56D7A1;">Tienda Online / Carrito no contratado</h1><p>Este módulo no se encuentra activo en el plan actual de <strong>${tenant.fantasy_name}</strong>.</p><a href="${tenant.deployment.publicErpUrl}" style="color:#56D7A1;font-weight:700;">Ir al Sistema ERP</a></div></body></html>`,
      { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  if (
    !tenant.is_base &&
    kind === "verificador" &&
    Array.isArray(tenant.enabled_modules) &&
    !tenant.enabled_modules.includes("verificador")
  ) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8"><title>Módulo no habilitado</title></head><body style="font-family:system-ui;background:#112D3A;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:2rem;"><div><h1 style="color:#56D7A1;">Verificador de Precios no contratado</h1><p>Este módulo no se encuentra activo en el plan actual de <strong>${tenant.fantasy_name}</strong>.</p></div></body></html>`,
      { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  let html = readTemplate(kind);
  const brand = resolveBrandForRender(tenant);

  const primaryHex = brand.primaryHex || MS_COLORS.primaryHex;
  const accentHex = brand.accentHex || MS_COLORS.accentHex;
  const baseHref = kind === "carrito" ? "/carrito/" : "/sistema/";

  const subpathMode = !tenant.is_base && (tenant.option_type === 2 || useSubpathRouting);
  const erpPath = subpathMode ? `/${tenant.slug}` : "/sistema";
  const carritoPath = subpathMode ? `/${tenant.slug}/carrito` : "/carrito";
  const verificadorPath = subpathMode ? `/${tenant.slug}/verificador` : "/verificador";
  const turnosPath = subpathMode ? `/${tenant.slug}/turnos` : "/turnos";
  const laboratorioPath = subpathMode ? `/${tenant.slug}/laboratorio` : "/laboratorio";
  const cemepPath = subpathMode ? `/${tenant.slug}/cemep` : "/cemep";
  const inmobiliariaPath = subpathMode ? `/${tenant.slug}/inmobiliaria` : "/inmobiliaria";
  const asistenciaPath = subpathMode ? `/${tenant.slug}/asistencia` : "/asistencia";

  const assetVer = getErpAssetVersion();
  const appVersion = getErpAppVersion();
  const actividadNegocio =
    tenant.deployment?.actividadNegocio === "servicios" ||
    tenant.deployment?.actividadNegocio === "mixta"
      ? tenant.deployment.actividadNegocio
      : "comercial";

  const enabledCajaNums = (Array.isArray(tenant.enabled_modules) ? tenant.enabled_modules : [])
    .map((m) => {
      const match = /^facturacion:caja(\d+)$/i.exec(String(m || "").trim());
      return match ? Number(match[1]) : 0;
    })
    .filter((n) => n > 0);
  const resolvedCajasCount = tenant.is_base
    ? Math.max(3, enabledCajaNums.length > 0 ? Math.max(...enabledCajaNums) : 3)
    : enabledCajaNums.length > 0
      ? Math.max(...enabledCajaNums)
      : Number(tenant.subscription?.cajasCount ?? 0) > 0
        ? Math.max(1, Math.min(20, Math.round(Number(tenant.subscription?.cajasCount))))
        : 3;

  const bootPayload = {
    slug: tenant.slug,
    isBase: tenant.is_base,
    optionType: tenant.option_type,
    actividadNegocio,
    cajasCount: resolvedCajasCount,
    businessName: tenant.business_name,
    fantasyName: tenant.fantasy_name,
    status: tenant.status,
    primaryHex,
    accentHex,
    logo1x1Url: brand.logo1x1Url,
    logoHorizontalUrl: brand.logoHorizontalUrl,
    logoSymbolUrl: brand.logoSymbolUrl,
    clubName: brand.clubName,
    address: brand.address,
    localidad: brand.localidad,
    provincia: brand.provincia,
    cp: brand.cp,
    whatsappDigits: brand.whatsappDigits,
    whatsappDisplay: brand.whatsappDisplay,
    emailInfo: brand.emailInfo,
    cuitFmt: brand.cuitFmt,
    condIva: brand.condIva,
    iibb: brand.iibb,
    inicioAct: brand.inicioAct,
    erpUrl: `${siteOrigin}${erpPath}`,
    carritoUrl: `${siteOrigin}${carritoPath}`,
    verificadorUrl: `${siteOrigin}${verificadorPath}`,
    turnosUrl: `${siteOrigin}${turnosPath}`,
    laboratorioUrl: `${siteOrigin}${laboratorioPath}`,
    cemepUrl: `${siteOrigin}${cemepPath}`,
    inmobiliariaUrl: `${siteOrigin}${inmobiliariaPath}`,
    asistenciaUrl: `${siteOrigin}${asistenciaPath}`,
    enabledModules: tenant.enabled_modules,
    appVersion,
    initialUser: serverSession
      ? {
          username: serverSession.username,
          role: serverSession.role,
        }
      : null,
  };

  const headBootInjection = `
  <base href="${baseHref}">
  <script>window.__ERP_TENANT_BOOT__ = ${JSON.stringify(bootPayload)};</script>`;

  const headStyleInjection =
    kind === "carrito" && tenant.slug === "casanueva"
      ? ""
      : `
  <link rel="stylesheet" id="ms-brand-stylesheet" href="/sistema/assets/css/brand-minisistema.css?v=${assetVer}">
  <style id="ms-tenant-tokens">
    :root, html[data-brand="minisistema"], html[data-tenant="${tenant.slug}"] {
      --ms-primary: ${primaryHex};
      --ms-accent: ${accentHex};
      --ms-surface: #FFFFFF;
    }
  </style>`;

  // 1. Marcar data-brand y data-tenant desde el byte 0 en <html>
  if (kind === "carrito") {
    if (tenant.slug === "casanueva") {
      html = html.replace(
        /<html\b[^>]*>/i,
        `<html lang="es-AR" data-tenant="casanueva" data-theme="black-bg">`
      );
    } else {
      html = html.replace(
        /<html\b[^>]*>/i,
        `<html lang="es-AR" data-brand="minisistema" data-tenant="${tenant.slug}" data-theme="light">`
      );
      // Ocultar banner estático residual de Casa Nueva hasta cargar banners propios del tenant
      html = html.replace(
        /<div class="productos-hero-wrap" id="productos-hero-wrap">/i,
        '<div class="productos-hero-wrap" id="productos-hero-wrap" hidden>'
      );
      html = html.replace(
        /<div class="hero-carousel-track" id="hero-carousel-track">[\s\S]*?<\/div>\s*(?=<button type="button" class="hero-carousel-nav)/i,
        '<div class="hero-carousel-track" id="hero-carousel-track"></div>\n          '
      );
    }
    html = html.replace(
      /window\.CARRITO_APP_VERSION\s*=\s*['"][^'"]*['"];?/gi,
      `window.CARRITO_APP_VERSION = ${JSON.stringify(assetVer)};`
    );
    html = html.replace(
      /href="assets\/css\/carrito\.css(?:\?v=[^"]*)?"/gi,
      `href="assets/css/carrito.css?v=${assetVer}"`
    );
    html = html.replace(
      /src="\/sistema\/assets\/js\/truco-engine\.js(?:\?v=[^"]*)?"/gi,
      `src="/sistema/assets/js/truco-engine.js?v=${assetVer}"`
    );
    html = html.replace(
      /src="\/sistema\/assets\/js\/ruleta-engine\.js(?:\?v=[^"]*)?"/gi,
      `src="/sistema/assets/js/ruleta-engine.js?v=${assetVer}"`
    );
    html = html.replace(
      /src="\/sistema\/assets\/js\/ruleta-casino-engine\.js(?:\?v=[^"]*)?"/gi,
      `src="/sistema/assets/js/ruleta-casino-engine.js?v=${assetVer}"`
    );
    html = html.replace(
      /src="\/sistema\/assets\/js\/bingo-engine\.js(?:\?v=[^"]*)?"/gi,
      `src="/sistema/assets/js/bingo-engine.js?v=${assetVer}"`
    );
    html = html.replace(
      /src="\/sistema\/assets\/js\/pool-engine\.js(?:\?v=[^"]*)?"/gi,
      `src="/sistema/assets/js/pool-engine.js?v=${assetVer}"`
    );
    html = html.replace(
      /src="assets\/js\/carrito\.js(?:\?v=[^"]*)?"/gi,
      `src="assets/js/carrito.js?v=${assetVer}"`
    );
  } else {
    html = html.replace(
      /<html\b[^>]*>/i,
      `<html lang="es-AR" data-brand="minisistema" data-tenant="${tenant.slug}" data-actividad="${actividadNegocio}">`
    );
  }

  // 2. Inyectar <base> y boot justo después de <meta charset...>, y hoja brand-minisistema.css antes de </head>
  html = html.replace(/(<meta\s+charset="[^"]*"\s*\/?>)/i, `$1${headBootInjection}`);
  html = html.replace(/<\/head>/i, `${headStyleInjection}\n</head>`);

  // 3. Meta theme-color, favicons y manifest dinámico
  const initialThemeColor =
    kind === "carrito" && tenant.slug === "casanueva" ? "#f7f6f2" : primaryHex;
  html = html.replace(
    /<meta\s+name="theme-color"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="theme-color" content="${initialThemeColor}">`
  );
  const withAssetVer = (url: string) =>
    `${url}${url.includes("?") ? "&" : "?"}v=${assetVer}`;
  const isCasaNuevaErp = tenant.slug === "casanueva" && kind !== "carrito";
  const faviconHref = tenant.is_base
    ? `/sistema/assets/img/minisistema/favicon-64.png?v=4`
    : isCasaNuevaErp
      ? `/sistema/assets/img/casanueva/erp-favicon-64.png?v=27`
      : tenant.slug === "casanueva"
        ? `/sistema/assets/img/casanueva/favicon-64.png?v=29`
        : withAssetVer(brand.logoSymbolUrl);
  const icon192Href = tenant.is_base
    ? `/sistema/assets/img/minisistema/icon-192.png?v=4`
    : isCasaNuevaErp
      ? `/sistema/assets/img/casanueva/erp-icon-192.png?v=27`
      : tenant.slug === "casanueva"
        ? `/sistema/assets/img/casanueva/icon-192.png?v=29`
        : withAssetVer(brand.logoSymbolUrl);
  html = html.replace(
    /<link\s+rel="icon"[^>]*>/gi,
    `<link rel="icon" type="image/png" sizes="64x64" href="${faviconHref}">\n  <link rel="icon" type="image/png" sizes="192x192" href="${icon192Href}">`
  );
  const appleTouchIconHref = tenant.is_base
    ? `/sistema/assets/img/minisistema/apple-touch-icon.png?v=4`
    : isCasaNuevaErp
      ? `/sistema/assets/img/casanueva/erp-apple-touch-icon.png?v=27`
      : tenant.slug === "casanueva"
        ? `/sistema/assets/img/casanueva/apple-touch-icon.png?v=29`
        : withAssetVer(brand.logoSymbolUrl);
  html = html.replace(
    /<link\s+rel="apple-touch-icon"[^>]*>/gi,
    `<link rel="apple-touch-icon" sizes="180x180" href="${appleTouchIconHref}">`
  );
  const manifestVer = kind === "carrito" ? "29" : "27";
  html = html.replace(
    /<link\s+rel="manifest"\s+href="[^"]*"\s*\/?>/i,
    `<link rel="manifest" href="/${kind === "carrito" ? "carrito" : "sistema"}/manifest.webmanifest?tenant=${encodeURIComponent(tenant.slug)}&v=${manifestVer}">`
  );

  // 4. Reemplazar logos estáticos iniciales por la identidad oficial activa (MiniSistema u Opción 1)
  const topbarLogoUrl =
    tenant.slug === "casanueva" ? brand.logoSymbolUrl : brand.logoHorizontalUrl;
  html = html.replace(
    /<img([^>]*class="[^"]*topbar-icon[^"]*"[^>]*)>/gi,
    (tag) =>
      tag
        .replace(/src="[^"]*"/i, `src="${topbarLogoUrl}"`)
        .replace(/alt="[^"]*"/i, `alt="${tenant.fantasy_name}"`)
  );
  html = html.replace(
    /<img([^>]*class="[^"]*store-brand-logo[^"]*"[^>]*)>/gi,
    (tag) =>
      tag
        .replace(/src="[^"]*"/i, `src="${brand.logoHorizontalUrl}"`)
        .replace(/alt="[^"]*"/i, `alt="${tenant.fantasy_name}"`)
  );
  const verificadorMascotUrl =
    tenant.slug === "casanueva"
      ? `/sistema/assets/img/casanueva/cachita.jpg?v=${assetVer}`
      : brand.logo1x1Url;
  const clubMascotUrl =
    tenant.slug === "casanueva"
      ? `/sistema/assets/img/casanueva/cachita-club.jpg?v=${assetVer}`
      : brand.logo1x1Url;
  html = html.replace(
    /<img([^>]*class="[^"]*brand-emblem[^"]*"[^>]*)>/gi,
    (tag) =>
      tag
        .replace(/src="[^"]*"/i, `src="${brand.logo1x1Url}"`)
        .replace(/alt="[^"]*"/i, `alt="${tenant.fantasy_name}"`)
  );
  html = html.replace(
    /<img([^>]*class="[^"]*verificador-cachita-img[^"]*"[^>]*)>/gi,
    (tag) =>
      tag
        .replace(/src="[^"]*"/i, `src="${verificadorMascotUrl}"`)
        .replace(
          /alt="[^"]*"/i,
          tenant.slug === "casanueva"
            ? 'alt="Cachita - Mascota de Casa Nueva"'
            : `alt="${tenant.fantasy_name}"`
        )
  );
  html = html.replace(
    /<img([^>]*class="[^"]*club-previo-mascot[^"]*"[^>]*)>/gi,
    (tag) =>
      tag
        .replace(/src="[^"]*"/i, `src="${clubMascotUrl}"`)
        .replace(
          /alt="[^"]*"/i,
          tenant.slug === "casanueva"
            ? 'alt="Fidel - Mascota de Club Fidel"'
            : `alt="${tenant.fantasy_name}"`
        )
  );
  html = html.replace(
    /(<div class="footer-brand-row">\s*<img\s+)src="[^"]*"(\s+alt=")[^"]*(")/i,
    `$1src="${brand.logoHorizontalUrl}"$2${tenant.fantasy_name}$3`
  );
  html = html.replace(
    /(<(?:div|span)\s+class="(?:reiki-brand-badge|floating-login-brand|nx-avatar-badge)"[^>]*>\s*<img\s+)src="[^"]*"/gi,
    `$1src="${brand.logoSymbolUrl}"`
  );
  html = html.replace(
    /(<img\s+id="(?:store-req-bday-logo|crm-res-brand-logo)"[^>]*\s)src="[^"]*"/gi,
    `$1src="${withAssetVer(brand.logo1x1Url)}"`
  );
  html = html.replace(
    /(<img\s+id="nx-install-app-logo"[^>]*\s)src="[^"]*"/gi,
    `$1src="${icon192Href}"`
  );
  html = html.replace(
    /src="(?:\.\.\/sistema\/)?assets\/img\/icon-192\.png(?:\?v=[^"]*)?"/gi,
    `src="${icon192Href}"`
  );

  // 5. Asegurar carga de brand.js, offline-pos.js (Capa 3 Contingencia) y superadmin-panel.js con la versión sincronizada del ERP
  html = html.replace(
    /src="(?:\.\.\/sistema\/)?assets\/js\/brand\.js[^"]*"/gi,
    `src="/sistema/assets/js/brand.js?v=${assetVer}"`
  );

  if (kind === "sistema") {
    html = html.replace(
      /(<script\s+src="\/sistema\/assets\/js\/brand\.js[^"]*"[^>]*><\/script>)/i,
      `$1\n  <script src="/sistema/assets/js/offline-pos.js?v=${assetVer}"></script>`
    );
    html = html.replace(
      /href="assets\/css\/styles\.css(?:\?v=[^"]*)?"/gi,
      `href="assets/css/styles.css?v=${assetVer}"`
    );
    html = html.replace(
      /src="assets\/js\/app\.js(?:\?v=[^"]*)?"/gi,
      `src="assets/js/app.js?v=${assetVer}"`
    );
    html = html.replace(
      /\s*<script\s+src="assets\/js\/mi-contador-module\.js[^"]*"[^>]*><\/script>/gi,
      ""
    );

    const enabledList = Array.isArray(tenant.enabled_modules)
      ? tenant.enabled_modules
      : [];
    const hasMod = (prefix: string) =>
      tenant.is_base ||
      enabledList.some((k) => k === prefix || String(k).startsWith(`${prefix}:`));
    const hasExactOrUnscoped = (parent: string, subKey: string) => {
      if (tenant.is_base) return true;
      const full = `${parent}:${subKey}`;
      if (enabledList.includes(full)) return true;
      const hasAnyChild = enabledList.some((k) => String(k).startsWith(`${parent}:`));
      return enabledList.includes(parent) && !hasAnyChild;
    };

    const extraScripts: string[] = [];
    // Panel Maestro Único y productos globales de MiniSistema Base (www.minisistema.com.ar/sistema)
    if (tenant.is_base) {
      extraScripts.push(`/sistema/assets/js/superadmin-panel.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/mega-sistemas-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/feriarte-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/don-contador-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/reiki-online-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/biblioteca-roncedo-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/minisistemas-medida-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/plan-devocional-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/appcadi-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/campo-directo-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/alertahater-module.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/club-fidel-module.js?v=${assetVer}`);
    }
    if (hasMod("mega_sistemas")) {
      extraScripts.push(`/sistema/assets/js/mega-sistemas-module.js?v=${assetVer}`);
    }
    if (hasExactOrUnscoped("mega_sistemas", "reikionline") || hasMod("reikionline")) {
      extraScripts.push(`/sistema/assets/js/reiki-online-module.js?v=${assetVer}`);
    }
    if (hasExactOrUnscoped("mega_sistemas", "feriarte") || hasMod("feriarte")) {
      extraScripts.push(`/sistema/assets/js/feriarte-module.js?v=${assetVer}`);
    }
    if (hasExactOrUnscoped("mega_sistemas", "doncontador") || hasMod("doncontador")) {
      extraScripts.push(`/sistema/assets/js/don-contador-module.js?v=${assetVer}`);
    }
    if (
      hasExactOrUnscoped("mega_sistemas", "bibliotecaroncedo") ||
      hasMod("biblioteca_roncedo") ||
      hasMod("roncedo")
    ) {
      extraScripts.push(`/sistema/assets/js/biblioteca-roncedo-module.js?v=${assetVer}`);
    }
    if (
      hasExactOrUnscoped("mega_sistemas", "appcadi") ||
      hasMod("appcadi") ||
      hasMod("cadi")
    ) {
      extraScripts.push(`/sistema/assets/js/appcadi-module.js?v=${assetVer}`);
    }
    if (
      hasExactOrUnscoped("mega_sistemas", "clubfidel") ||
      hasMod("club_fidel") ||
      hasMod("clubfidel")
    ) {
      extraScripts.push(`/sistema/assets/js/club-fidel-module.js?v=${assetVer}`);
    }
    if (
      hasExactOrUnscoped("mega_sistemas", "campodirecto") ||
      hasMod("campo_directo") ||
      hasMod("campodirecto")
    ) {
      extraScripts.push(`/sistema/assets/js/campo-directo-module.js?v=${assetVer}`);
    }
    if (
      hasExactOrUnscoped("mega_sistemas", "alertahater") ||
      hasMod("alertahater") ||
      hasMod("alerta_hater")
    ) {
      extraScripts.push(`/sistema/assets/js/alertahater-module.js?v=${assetVer}`);
    }
    if (hasMod("minisistema_medida")) {
      extraScripts.push(`/sistema/assets/js/minisistemas-medida-module.js?v=${assetVer}`);
    }
    if (enabledList.includes("minisistema_medida:plan_devocional")) {
      extraScripts.push(`/sistema/assets/js/plan-devocional-module.js?v=${assetVer}`);
    }
    if (hasMod("cv") || hasMod("personal") || hasMod("administracion_personal")) {
      extraScripts.push(`/sistema/assets/js/cv-module.js?v=${assetVer}`);
    }
    if (hasMod("asistencia") || hasMod("personal") || hasMod("administracion_personal") || hasMod("cv")) {
      extraScripts.push(`/sistema/assets/js/asistencia-module.js?v=${assetVer}`);
    }
    if (hasMod("personal") || hasMod("administracion_personal") || hasMod("cv") || hasMod("asistencia")) {
      extraScripts.push(`/sistema/assets/js/personal-module.js?v=${assetVer}`);
    }
    if (hasMod("turnos") || hasMod("gestion_consultorios")) {
      extraScripts.push(`/sistema/assets/js/turnos-module.js?v=${assetVer}`);
    }
    if (
      hasMod("consultorios") ||
      hasMod("gestion_consultorios") ||
      hasMod("turnos") ||
      hasMod("historia_clinica") ||
      hasMod("laboratorio")
    ) {
      extraScripts.push(`/sistema/assets/js/gestion-consultorios-module.js?v=${assetVer}`);
    }
    if (
      hasMod("consultorios") ||
      hasMod("gestion_consultorios") ||
      hasMod("turnos") ||
      hasMod("laboratorio")
    ) {
      extraScripts.push(`/sistema/assets/js/laboratorio-module.js?v=${assetVer}`);
    }
    if (hasMod("gestion_web")) {
      extraScripts.push(`/sistema/assets/js/gestion-web-module.js?v=${assetVer}`);
    }
    if (hasMod("inmobiliaria")) {
      extraScripts.push(`/sistema/assets/js/inmobiliaria-module.js?v=${assetVer}`);
    }
    if (hasMod("mi_contador")) {
      extraScripts.push(`/sistema/assets/js/mi-contador-module.js?v=${assetVer}`);
    }
    if (hasMod("servicios")) {
      extraScripts.push(`/sistema/assets/js/servicios-module.js?v=${assetVer}`);
    }
    if (hasMod("academias") || hasMod("gestion_academias")) {
      extraScripts.push(`/sistema/assets/js/academias-module.js?v=${assetVer}`);
    }
    if (hasMod("gastronomia") || hasMod("gestion_gastronomia")) {
      extraScripts.push(`/sistema/assets/js/gastronomia-module.js?v=${assetVer}`);
    }
    if (hasMod("juegos_sorteos") || tenant.slug === "casanueva") {
      extraScripts.push(`/sistema/assets/js/truco-engine.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/ruleta-engine.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/ruleta-casino-engine.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/pool-engine.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/bingo-engine.js?v=${assetVer}`);
      extraScripts.push(`/sistema/assets/js/juegos-module.js?v=${assetVer}`);
    }
    if (hasMod("articulos") || hasMod("proveedores")) {
      extraScripts.push(`/sistema/assets/js/actualizacion-masiva-module.js?v=${assetVer}`);
    }
    if (hasMod("carrito") || hasMod("carrito:mercadolibre")) {
      extraScripts.push(`/sistema/assets/js/mercadolibre-module.js?v=${assetVer}`);
    }

    if (tenant.is_base) {
      const hiddenAttr = isServerDanielAdmin ? "" : " hidden";
      const hiddenStyle = isServerDanielAdmin ? "" : "display:none;";
      const baseAdminHomeCardsHtml = `
          <article id="ms-superadmin-home-card" class="module-card" role="button" tabindex="0"${hiddenAttr} style="border:2px solid #56D7A1;background:linear-gradient(135deg, #112D3A 0%, #183f52 100%);color:#FFFFFF;cursor:pointer;${hiddenStyle}">
            <div class="module-icon" aria-hidden="true" style="background:#56D7A1;color:#112D3A;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
              </svg>
            </div>
            <h3 style="margin:0;color:#FFFFFF;">Administrador General</h3>
          </article>

          <article id="ms-megasistemas-home-card" class="module-card" role="button" tabindex="0"${hiddenAttr}${hiddenStyle ? ` style="${hiddenStyle}"` : ""}>
            <div class="module-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
                <polyline points="2 17 12 22 22 17"></polyline>
                <polyline points="2 12 12 17 22 12"></polyline>
              </svg>
            </div>
            <h3>Mega Sistemas</h3>
          </article>

          <article id="ms-minisistemas-medida-home-card" class="module-card" role="button" tabindex="0"${hiddenAttr}${hiddenStyle ? ` style="${hiddenStyle}"` : ""}>
            <div class="module-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
                <line x1="8" y1="21" x2="16" y2="21"></line>
                <line x1="12" y1="17" x2="12" y2="21"></line>
                <path d="M9 10l2 2 4-4"></path>
              </svg>
            </div>
            <h3>MiniSistemas a Medida</h3>
          </article>`;

      html = html.replace(
        /(<section\s+id="sec-inicio"\s+class="erp-section">\s*<div\s+class="modules-grid"[^>]*>)/i,
        `$1${baseAdminHomeCardsHtml}`
      );

      const inlineFastSyncScript = `<script>(function(){try{var b=window.__ERP_TENANT_BOOT__||{};var u=(b.initialUser&&b.initialUser.username)||"";if(!u){var keys=["ms_minisistema_erp_active_admin_v1","erp_active_admin_v1"];for(var i=0;i<keys.length&&!u;i++){var r=sessionStorage.getItem(keys[i])||localStorage.getItem(keys[i]);if(r){try{var p=JSON.parse(r);u=p&&p.username||"";}catch(_e){}}}}var isDan=String(u).trim().toLowerCase()==="danielg";var ids=["ms-superadmin-home-card","ms-megasistemas-home-card","ms-minisistemas-medida-home-card"];ids.forEach(function(id){var el=document.getElementById(id);if(!el)return;el.hidden=!isDan;el.style.display=isDan?"":"none";el.addEventListener("click",function(){if(!el.__msBound){window.__MS_PENDING_HOME_CARD__=id;}});});}catch(_err){}})();</script>`;
      html = html.replace(
        /(<section\s+id="sec-inicio"[\s\S]*?<\/section>)/i,
        `$1\n      ${inlineFastSyncScript}`
      );
    }

    const uniqueExtraScripts = Array.from(new Set(extraScripts));
    const scriptsBlock = uniqueExtraScripts
      .map((src) => `  <script src="${src}"></script>`)
      .join("\n");
    html = html.replace("</body>", `${scriptsBlock}\n</body>`);
  }

  // 6. Reemplazar textos visibles fuera de <script>/<style>
  html = transformHtmlOutsideScripts(html, tenant);

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "CDN-Cache-Control": "no-store",
      "Vercel-CDN-Cache-Control": "no-store",
      Pragma: "no-cache",
      Expires: "0",
    },
  });
}
