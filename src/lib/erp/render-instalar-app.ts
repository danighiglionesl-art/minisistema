import { NextResponse } from "next/server";
import { getErpAssetVersion } from "./erp-version";
import { enforceOptionBranding } from "./tenant-service";
import type { ErpTenantRecord } from "./types";

function escHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderInstalarAppHtmlResponse(params: {
  tenant: ErpTenantRecord;
  siteOrigin: string;
  useSubpathRouting?: boolean;
  userAgent?: string;
}): NextResponse {
  const { tenant, siteOrigin, useSubpathRouting = false, userAgent = "" } = params;
  const assetVer = getErpAssetVersion();
  const isCasaNueva = tenant.slug === "casanueva";
  const rawBrand = enforceOptionBranding(
    tenant.option_type,
    tenant.is_base,
    tenant.branding
  );

  const fantasyName = isCasaNueva
    ? "Casa Nueva Súper"
    : tenant.fantasy_name || tenant.business_name || "MiniSistema";
  const clubName = rawBrand.clubName || (isCasaNueva ? "Club Fidel" : "Club MiniSistema");

  const subpathMode = !tenant.is_base && (tenant.option_type === 2 || useSubpathRouting);
  const carritoPath = subpathMode ? `/${tenant.slug}/carrito` : "/carrito";
  const canonicalInstallPath = subpathMode ? `/${tenant.slug}/instalar` : "/instalar";
  const canonicalInstallUrl = `${siteOrigin}${canonicalInstallPath}`;
  const manifestHref = `/carrito/manifest.webmanifest?tenant=${encodeURIComponent(tenant.slug)}`;
  const swUrl = "/carrito/sw.js";
  const swScope = subpathMode ? `/${tenant.slug}/` : "/";

  const uaServer = String(userAgent || "");
  const serverIsIos = /iPad|iPhone|iPod/i.test(uaServer);
  const serverIsAndroid = !serverIsIos && /Android/i.test(uaServer);
  const initialTarget: "android" | "ios" | "pc" = serverIsIos
    ? "ios"
    : serverIsAndroid
      ? "android"
      : "pc";
  const initialBadgeIcon =
    initialTarget === "ios" ? "🍎" : initialTarget === "android" ? "🤖" : "💻";
  const initialBadgeText =
    initialTarget === "ios"
      ? "Estás en iPhone / iPad"
      : initialTarget === "android"
        ? "Estás en Android"
        : "Estás en Computadora";

  const bgPrimary = isCasaNueva ? "#0e1015" : rawBrand.primaryHex || "#112D3A";
  const accentColor = isCasaNueva ? "#d4af37" : rawBrand.accentHex || "#56D7A1";
  const accentLight = isCasaNueva ? "#f3d56b" : rawBrand.accentHex || "#7be6b8";
  const accentTextOnBtn = "#0b0d11";

  const logoSrc = isCasaNueva
    ? `/sistema/assets/img/casanueva/logo-full.webp?v=${assetVer}`
    : `${rawBrand.logo1x1Url}?v=${assetVer}`;
  const mascotSrc = isCasaNueva
    ? `/sistema/assets/img/casanueva/cachita-club.jpg?v=${assetVer}`
    : "";
  const appleTouchHref = isCasaNueva
    ? `/sistema/assets/img/casanueva/apple-touch-icon.png?v=${assetVer}`
    : tenant.is_base
      ? `/sistema/assets/img/minisistema/apple-touch-icon.png?v=${assetVer}`
      : `${rawBrand.logoSymbolUrl}?v=${assetVer}`;
  const faviconHref = isCasaNueva
    ? `/sistema/assets/img/casanueva/favicon-64.png?v=${assetVer}`
    : tenant.is_base
      ? `/sistema/assets/img/minisistema/favicon-64.png?v=${assetVer}`
      : `${rawBrand.logoSymbolUrl}?v=${assetVer}`;

  const canonicalAppUrl = `${siteOrigin}${carritoPath}`;
  const canonicalAppPanelUrl = `${siteOrigin}${carritoPath}?panel=1`;
  const subtitleCopy = isCasaNueva
    ? `Te guiamos paso a paso para instalar la app oficial de ${fantasyName} en tu celular, comprar online y sumar puntos en ${clubName}.`
    : `Te guiamos paso a paso para tener la aplicación oficial de ${fantasyName} en la pantalla de tu celular.`;

  const html = `<!DOCTYPE html>
<html lang="es-AR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>Instalar ${escHtml(fantasyName)}</title>
  <meta name="description" content="Instalá la aplicación oficial de ${escHtml(fantasyName)} en tu celular Android o iPhone.">
  <meta name="theme-color" content="${escHtml(bgPrimary)}">

  <!-- PWA Manifest & iOS Web App -->
  <link rel="manifest" href="${escHtml(manifestHref)}">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="${escHtml(fantasyName)}">
  <link rel="apple-touch-icon" sizes="180x180" href="${escHtml(appleTouchHref)}">
  <link rel="icon" type="image/png" sizes="64x64" href="${escHtml(faviconHref)}">
  <script>
    window.__earlyInstallPrompt = null;
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      window.__earlyInstallPrompt = ev;
    });
    (function () {
      try {
        var qs = new URLSearchParams(window.location.search || '');
        var forceGuide = qs.get('guia') === '1' || qs.get('forzar') === '1';
        var ua0 = navigator.userAgent || '';
        var isMob0 = /Android|iPhone|iPad|iPod/i.test(ua0) ||
          (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1);
        var isStandalone0 = Boolean(
          (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
          window.navigator.standalone === true
        );
        var hasCookie0 = /(?:^|;\\s*)ms_pwa_installed=1(?:;|$)/.test(document.cookie || '');
        var hasLs0 = localStorage.getItem('ms_pwa_installed_v1') === '1';
        var refParam = qs.get('ref') || qs.get('codigo') || '';
        var targetAppUrl = ${JSON.stringify(canonicalAppPanelUrl)} +
          (refParam ? '&ref=' + encodeURIComponent(refParam) : '');

        if (isStandalone0) {
          localStorage.setItem('ms_pwa_installed_v1', '1');
          document.cookie = 'ms_pwa_installed=1; path=/; max-age=31536000; SameSite=Lax';
          window.location.replace(targetAppUrl);
          return;
        }
        if (!forceGuide && isMob0 && (hasLs0 || hasCookie0)) {
          window.location.replace(targetAppUrl);
          return;
        }
        if (!forceGuide && typeof navigator.getInstalledRelatedApps === 'function') {
          navigator.getInstalledRelatedApps().then(function (apps) {
            if (Array.isArray(apps) && apps.length > 0) {
              try {
                localStorage.setItem('ms_pwa_installed_v1', '1');
                document.cookie = 'ms_pwa_installed=1; path=/; max-age=31536000; SameSite=Lax';
              } catch (_e2) {}
              window.location.replace(targetAppUrl);
            }
          }).catch(function () {});
        }
      } catch (_e) {}
    })();
  </script>

  <style>
    :root {
      --bg-base: ${escHtml(bgPrimary)};
      --accent: ${escHtml(accentColor)};
      --accent-light: ${escHtml(accentLight)};
      --accent-ink: ${escHtml(accentTextOnBtn)};
      --card-bg: rgba(255, 255, 255, 0.06);
      --card-border: rgba(255, 255, 255, 0.14);
      --text-main: #f8fafc;
      --text-muted: #cbd5e1;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      min-height: 100dvh;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top center, rgba(255,255,255,0.08) 0%, transparent 55%), var(--bg-base);
      color: var(--text-main);
      display: flex;
      justify-content: center;
      padding: max(18px, env(safe-area-inset-top)) 16px max(28px, env(safe-area-inset-bottom));
      -webkit-font-smoothing: antialiased;
    }

    .safe-container {
      width: 100%;
      max-width: 480px;
    }

    .install-hero {
      text-align: center;
      padding: 8px 0 18px;
    }

    .install-hero-avatars {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 14px;
      margin-bottom: 14px;
    }

    .brand-avatar {
      width: 92px;
      height: 92px;
      border-radius: 22px;
      background: #ffffff;
      border: 2px solid var(--accent);
      box-shadow: 0 8px 26px rgba(0, 0, 0, 0.42);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
    }

    .brand-avatar img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }

    .mascot-avatar {
      width: 82px;
      height: 92px;
      border-radius: 18px;
      background: #fbf6ef;
      border: 2px solid var(--accent);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
      overflow: hidden;
    }

    .mascot-avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .install-device-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      background: rgba(255, 255, 255, 0.09);
      border: 1px solid var(--accent);
      border-radius: 999px;
      font-size: 0.84rem;
      font-weight: 700;
      color: var(--accent-light);
      margin-bottom: 12px;
    }

    .app-headline {
      font-size: 1.55rem;
      font-weight: 900;
      line-height: 1.2;
      margin-bottom: 8px;
      color: #ffffff;
    }

    .app-sub {
      color: var(--text-muted);
      font-size: 0.92rem;
      line-height: 1.45;
      max-width: 390px;
      margin: 0 auto;
    }

    .bonus-pill {
      margin: 14px auto 0;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 12px;
      background: rgba(86, 215, 161, 0.14);
      border: 1px solid rgba(86, 215, 161, 0.45);
      color: #86efac;
      font-size: 0.83rem;
      font-weight: 700;
    }

    .tabs-nav {
      display: flex;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid var(--card-border);
      border-radius: 14px;
      padding: 4px;
      margin-bottom: 18px;
      gap: 4px;
    }

    .tab-btn {
      flex: 1;
      padding: 10px 6px;
      background: transparent;
      border: none;
      color: var(--text-muted);
      font-size: 0.88rem;
      font-weight: 700;
      border-radius: 10px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: background 0.18s ease, color 0.18s ease;
    }

    .tab-btn.active {
      background: linear-gradient(135deg, var(--accent) 0%, var(--accent-light) 100%);
      color: var(--accent-ink);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
    }

    .device-guide-panel {
      display: none;
      background: var(--card-bg);
      border: 1.5px solid var(--card-border);
      border-radius: 18px;
      padding: 20px 18px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
      margin-bottom: 18px;
    }

    .device-guide-panel.active {
      display: block;
    }

    .guide-title {
      font-size: 1.15rem;
      font-weight: 800;
      color: #ffffff;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .guide-subtitle {
      font-size: 0.86rem;
      color: var(--text-muted);
      margin-bottom: 16px;
      line-height: 1.42;
    }

    .btn-install-now {
      width: 100%;
      padding: 15px 18px;
      background: linear-gradient(135deg, var(--accent) 0%, var(--accent-light) 100%);
      color: var(--accent-ink);
      border: none;
      border-radius: 14px;
      font-size: 1.04rem;
      font-weight: 900;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      cursor: pointer;
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.35);
      transition: transform 0.15s ease, opacity 0.15s ease;
    }

    .btn-install-now:active { transform: scale(0.98); }

    .install-status-box {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 0.84rem;
      font-weight: 700;
      line-height: 1.4;
      background: rgba(86, 215, 161, 0.14);
      border: 1px solid rgba(86, 215, 161, 0.45);
      color: #bbf7d0;
    }

    .install-status-box.is-warn {
      background: rgba(251, 191, 36, 0.14);
      border-color: rgba(251, 191, 36, 0.45);
      color: #fde68a;
    }

    .steps-list {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 11px;
      margin-top: 16px;
    }

    .step-card {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      padding: 12px;
    }

    .step-index {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: linear-gradient(135deg, var(--accent) 0%, var(--accent-light) 100%);
      color: var(--accent-ink);
      font-weight: 900;
      font-size: 0.85rem;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .step-text {
      font-size: 0.9rem;
      color: #e2e8f0;
      line-height: 1.45;
    }

    .step-text strong { color: #ffffff; }
    .step-text em { color: var(--accent-light); font-style: normal; font-weight: 700; }

    .inline-ico {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      vertical-align: middle;
      padding: 2px 5px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
      margin: 0 2px;
    }

    .inapp-warning {
      margin-bottom: 14px;
      padding: 12px 14px;
      border-radius: 12px;
      background: rgba(251, 191, 36, 0.16);
      border: 1px solid rgba(251, 191, 36, 0.55);
      color: #fef08a;
      font-size: 0.86rem;
      line-height: 1.45;
    }

    .btn-copy-safari {
      width: 100%;
      margin-top: 10px;
      padding: 12px 14px;
      border-radius: 11px;
      border: 1.5px solid var(--accent);
      background: linear-gradient(135deg, var(--accent) 0%, var(--accent-light) 100%);
      color: var(--accent-ink);
      font-size: 0.9rem;
      font-weight: 900;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }

    .ios-safari-pointer {
      position: fixed;
      left: 50%;
      bottom: max(10px, env(safe-area-inset-bottom));
      transform: translateX(-50%);
      z-index: 999;
      width: min(360px, calc(100vw - 24px));
      background: #0f172a;
      border: 2px solid var(--accent);
      border-radius: 16px;
      padding: 11px 14px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.58);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      color: #ffffff;
      font-size: 0.84rem;
      line-height: 1.35;
    }

    .ios-safari-pointer[hidden] { display: none !important; }

    .ios-safari-pointer::after {
      content: "";
      position: absolute;
      left: 50%;
      bottom: -9px;
      transform: translateX(-50%) rotate(45deg);
      width: 15px;
      height: 15px;
      background: #0f172a;
      border-right: 2px solid var(--accent);
      border-bottom: 2px solid var(--accent);
    }

    .ios-pointer-close {
      background: rgba(255, 255, 255, 0.12);
      color: #e2e8f0;
      border: none;
      border-radius: 8px;
      width: 28px;
      height: 28px;
      font-weight: 800;
      cursor: pointer;
      flex-shrink: 0;
    }

    @keyframes iosBounceDown {
      0%, 100% { transform: translateY(0); }
      50% { transform: translateY(4px); }
    }

    .ios-bounce-arrow {
      display: inline-block;
      font-size: 1.15rem;
      animation: iosBounceDown 1.15s infinite;
      color: var(--accent-light);
    }

    .qr-box-container {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 14px;
    }

    .qr-wrap {
      background: #ffffff;
      padding: 12px;
      border-radius: 16px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      display: inline-flex;
    }

    .qr-wrap img {
      display: block;
      width: 190px;
      height: 190px;
    }

    .install-actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 20px;
    }

    .btn-open-app {
      width: 100%;
      padding: 14px 18px;
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
      border: 1.5px solid var(--accent);
      border-radius: 14px;
      font-size: 0.98rem;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      text-decoration: none;
    }

    .btn-whatsapp {
      width: 100%;
      padding: 13px 18px;
      background: #25d366;
      color: #072914;
      border: none;
      border-radius: 14px;
      font-size: 0.96rem;
      font-weight: 900;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      text-decoration: none;
    }

    .app-footer {
      text-align: center;
      font-size: 0.78rem;
      color: #94a3b8;
      padding-top: 6px;
    }
  </style>
</head>
<body>
  <main class="safe-container">
    <header class="install-hero">
      <div class="install-hero-avatars">
        <div class="brand-avatar">
          <img src="${escHtml(logoSrc)}" alt="${escHtml(fantasyName)}" width="84" height="84">
        </div>
        ${
          mascotSrc
            ? `<div class="mascot-avatar"><img src="${escHtml(mascotSrc)}" alt="${escHtml(clubName)}" width="82" height="92"></div>`
            : ""
        }
      </div>
      <div id="deviceBadge" class="install-device-badge">
        <span id="badgeIcon">${initialBadgeIcon}</span>
        <span id="badgeText">${escHtml(initialBadgeText)}</span>
      </div>
      <h1 class="app-headline">Instalá ${escHtml(fantasyName)}</h1>
      <p class="app-sub">${escHtml(subtitleCopy)}</p>
      ${
        isCasaNueva
          ? `<a href="${escHtml(`${carritoPath}?instalar=1#registro`)}" class="bonus-pill" style="text-decoration:none;">🎁 Registrate en ${escHtml(clubName)} y sumá +1.000 puntos al instalar la App</a>`
          : ""
      }
    </header>

    <div id="inAppWarning" class="inapp-warning" hidden>
      <div id="inAppWarningText">
        ⚠️ Abriste este enlace dentro de una app (WhatsApp / Instagram / Facebook). Para poder instalarla, tocá los <strong>tres puntos (⋮)</strong> o el ícono de navegador y elegí <strong>"Abrir en Chrome"</strong> (Android) o <strong>"Abrir en Safari"</strong> (iPhone).
      </div>
      <button id="btnCopyUrlForSafari" class="btn-copy-safari" type="button" hidden>
        📋 Copiar enlace para abrir en Safari
      </button>
    </div>

    <nav class="tabs-nav" aria-label="Elegí tu dispositivo">
      <button id="tabAndroid" class="tab-btn${initialTarget === "android" ? " active" : ""}" type="button">🤖 Android</button>
      <button id="tabIos" class="tab-btn${initialTarget === "ios" ? " active" : ""}" type="button">🍎 iPhone / iOS</button>
      <button id="tabPc" class="tab-btn${initialTarget === "pc" ? " active" : ""}" type="button">💻 PC / Mac</button>
    </nav>

    <!-- 1. ANDROID -->
    <section id="panelAndroid" class="device-guide-panel${initialTarget === "android" ? " active" : ""}">
      <h2 class="guide-title">🤖 Instalación en Android</h2>
      <p class="guide-subtitle">Se instala al instante como una aplicación en tu pantalla principal sin ocupar espacio de Play Store.</p>

      <button id="btnAndroidPrompt" class="btn-install-now" type="button">
        <span>📲</span>
        <span id="btnAndroidPromptLabel">INSTALAR APP AHORA</span>
      </button>
      <div id="androidStatusBox" class="install-status-box" hidden></div>

      <ol class="steps-list">
        <li class="step-card">
          <span class="step-index">1</span>
          <p class="step-text">Tocá el botón <strong>INSTALAR APP AHORA</strong>. Si no aparece el cartel automático, abrí el menú de Chrome (los <strong>tres puntos ⋮</strong> arriba a la derecha).</p>
        </li>
        <li class="step-card">
          <span class="step-index">2</span>
          <p class="step-text">Elegí <strong>“Instalar aplicación”</strong> o <strong>“Agregar a la pantalla principal”</strong>.</p>
        </li>
        <li class="step-card">
          <span class="step-index">3</span>
          <p class="step-text">Confirmá tocando <em>Instalar</em>. ¡Listo! Ya tenés el ícono oficial de <strong>${escHtml(fantasyName)}</strong> en tu celular.</p>
        </li>
      </ol>
    </section>

    <!-- 2. IPHONE / IOS -->
    <section id="panelIos" class="device-guide-panel${initialTarget === "ios" ? " active" : ""}">
      <h2 class="guide-title">🍎 Instalación en iPhone</h2>
      <p id="iosGuideSubtitle" class="guide-subtitle">Seguí estos 3 pasos desde la barra de <strong>Safari</strong> (tarda 5 segundos):</p>

      <div id="iosStatusBox" class="install-status-box" hidden></div>

      <ol class="steps-list">
        <li class="step-card">
          <span class="step-index">1</span>
          <p id="iosStep1Text" class="step-text">Tocá el botón <strong>Compartir</strong>
            <span class="inline-ico" aria-hidden="true" style="background:#007AFF; color:#fff;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
            </span>
            en la barra inferior de <strong>Safari</strong> <em>(si no lo ves, tocá <strong>···</strong> abajo a la derecha y luego Compartir)</em>.
          </p>
        </li>
        <li class="step-card">
          <span class="step-index">2</span>
          <p class="step-text">Deslizá hacia abajo y tocá <strong>“Agregar a pantalla de inicio”</strong>
            <span class="inline-ico" aria-hidden="true">＋</span>
            <em>(o “Agregar a Inicio”)</em>.
          </p>
        </li>
        <li class="step-card">
          <span class="step-index">3</span>
          <p class="step-text">Tocá <em>Agregar</em> arriba a la derecha. ¡Listo! Ya tenés el ícono oficial de <strong>${escHtml(fantasyName)}</strong> en tu iPhone.</p>
        </li>
      </ol>

      <button id="btnIosCopyLink" class="btn-copy-safari" type="button" style="margin-top:14px;" hidden>
        📋 Copiar enlace para abrir en Safari
      </button>
    </section>

    <!-- 3. PC / MAC -->
    <section id="panelPc" class="device-guide-panel${initialTarget === "pc" ? " active" : ""}">
      <h2 class="guide-title" style="justify-content:center;">📷 Escaneá desde tu Celular</h2>
      <div class="qr-box-container">
        <p class="guide-subtitle" style="margin-bottom:0;max-width:340px;">Apuntá la cámara de tu teléfono a este código QR para instalar la app al instante (compatible con Android y iPhone):</p>
        <div class="qr-wrap">
          <img id="qrImg" alt="Código QR para instalar ${escHtml(fantasyName)}" width="190" height="190">
        </div>
        <button id="btnPcInstall" class="btn-install-now" type="button" hidden>
          <span>💻</span>
          <span>INSTALAR EN ESTA COMPUTADORA</span>
        </button>
      </div>
    </section>

    <div class="install-actions">
      <a href="${escHtml(carritoPath)}" class="btn-open-app">
        <span>🚀</span>
        <span>Abrir Aplicación Web Ahora</span>
      </a>
      <a id="btnShareWhatsApp" href="#" class="btn-whatsapp" target="_blank" rel="noopener noreferrer">
        <span>💬</span>
        <span>Compartir App por WhatsApp</span>
      </a>
    </div>

    <footer class="app-footer">
      © ${escHtml(fantasyName)} · Aplicación Web Oficial (PWA)
    </footer>
  </main>

  <div id="iosBottomPointer" class="ios-safari-pointer" hidden>
    <div style="display:flex; align-items:center; gap:9px;">
      <span class="ios-bounce-arrow" aria-hidden="true">⬇️</span>
      <span>Tocá <strong>Compartir (□↑)</strong> aquí abajo y elegí <strong>Agregar a Inicio (+)</strong></span>
    </div>
    <button type="button" id="btnCloseIosPointer" class="ios-pointer-close" aria-label="Cerrar aviso">✕</button>
  </div>

  <script>
    (function () {
      'use strict';

      var FANTASY = ${JSON.stringify(fantasyName)};
      var CARRITO_URL = ${JSON.stringify(canonicalAppUrl)};
      var CANONICAL_INSTALL_PATH = ${JSON.stringify(canonicalInstallPath)};
      var CANONICAL_INSTALL_URL = ${JSON.stringify(canonicalInstallUrl)};
      var SW_URL = ${JSON.stringify(swUrl)};
      var SW_SCOPE = ${JSON.stringify(swScope)};

      // Limpiar rutas heredadas del QR impreso (/instalar/instalar.html -> /instalar) sin recargar
      try {
        if (/\\/instalar\\/instalar(\\.html)?\\/?$/i.test(window.location.pathname || '')) {
          window.history.replaceState(null, '', CANONICAL_INSTALL_PATH + (window.location.search || '') + (window.location.hash || ''));
        }
      } catch (_e) {}

      // 1. Registrar Service Worker con scope raíz para habilitar instalación PWA directa desde /instalar
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE }).catch(function () {});
      }

      // 2. Detección de dispositivo y navegadores embebidos (Instagram / Facebook / TikTok)
      var ua = navigator.userAgent || '';
      var isIos = (/iPad|iPhone|iPod/.test(ua) && !window.MSStream) ||
        (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1);
      var isAndroid = /Android/i.test(ua);
      var isChromeIos = isIos && /CriOS/i.test(ua);
      var isFirefoxIos = isIos && /FxiOS/i.test(ua);
      var isEdgeIos = isIos && /EdgiOS/i.test(ua);
      var isInAppBrowser = /FBAN|FBAV|Instagram|WhatsApp|GSA|Line\\/|TikTok|Snapchat/i.test(ua);
      var isStandalone = Boolean(
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true
      );

      var inAppWarn = document.getElementById('inAppWarning');
      var inAppWarnText = document.getElementById('inAppWarningText');
      var btnCopySafariTop = document.getElementById('btnCopyUrlForSafari');
      if (inAppWarn && isInAppBrowser) {
        inAppWarn.hidden = false;
        if (isIos) {
          if (inAppWarnText) {
            inAppWarnText.innerHTML = '⚠️ Abriste este enlace dentro de otra app en tu iPhone. Tocá el ícono de <strong>Safari (brújula)</strong> abajo a la derecha o copiá el enlace y abrilo en <strong>Safari</strong> para instalarla.';
          }
          if (btnCopySafariTop) btnCopySafariTop.hidden = false;
        }
      }

      var badgeIcon = document.getElementById('badgeIcon');
      var badgeText = document.getElementById('badgeText');
      var tabAndroid = document.getElementById('tabAndroid');
      var tabIos = document.getElementById('tabIos');
      var tabPc = document.getElementById('tabPc');
      var panelAndroid = document.getElementById('panelAndroid');
      var panelIos = document.getElementById('panelIos');
      var panelPc = document.getElementById('panelPc');

      function switchTab(target) {
        [tabAndroid, tabIos, tabPc].forEach(function (t) { if (t) t.classList.remove('active'); });
        [panelAndroid, panelIos, panelPc].forEach(function (p) { if (p) p.classList.remove('active'); });
        if (target === 'android') {
          tabAndroid.classList.add('active');
          panelAndroid.classList.add('active');
        } else if (target === 'ios') {
          tabIos.classList.add('active');
          panelIos.classList.add('active');
        } else {
          tabPc.classList.add('active');
          panelPc.classList.add('active');
        }
      }

      tabAndroid.addEventListener('click', function () { switchTab('android'); });
      tabIos.addEventListener('click', function () { switchTab('ios'); });
      tabPc.addEventListener('click', function () { switchTab('pc'); });

      if (isIos) {
        badgeIcon.textContent = '🍎';
        badgeText.textContent = 'Estás en iPhone / iPad';
        switchTab('ios');
      } else if (isAndroid) {
        badgeIcon.textContent = '🤖';
        badgeText.textContent = 'Estás en Android';
        switchTab('android');
      } else {
        badgeIcon.textContent = '💻';
        badgeText.textContent = 'Estás en Computadora';
        switchTab('pc');
      }

      // 3. Manejo nativo de beforeinstallprompt (Android Chrome / Edge / Samsung Internet / Desktop)
      var deferredPrompt = window.__earlyInstallPrompt || null;
      var btnAndroid = document.getElementById('btnAndroidPrompt');
      var btnAndroidLbl = document.getElementById('btnAndroidPromptLabel');
      var androidStatus = document.getElementById('androidStatusBox');
      var btnPcInstall = document.getElementById('btnPcInstall');

      if (deferredPrompt) {
        if (btnAndroidLbl) btnAndroidLbl.textContent = 'INSTALAR APP AHORA (1 CLIC)';
        if (btnPcInstall) btnPcInstall.hidden = false;
      }

      function showAndroidStatus(msg, isWarn) {
        if (!androidStatus) return;
        androidStatus.textContent = msg;
        androidStatus.className = 'install-status-box' + (isWarn ? ' is-warn' : '');
        androidStatus.hidden = false;
      }

      if (isStandalone) {
        if (btnAndroidLbl) btnAndroidLbl.textContent = '✅ APP YA INSTALADA';
        showAndroidStatus('¡Ya tenés instalada la App Oficial de ' + FANTASY + '! Podés tocar "Abrir Aplicación Web Ahora".', false);
      }

      window.addEventListener('beforeinstallprompt', function (ev) {
        ev.preventDefault();
        deferredPrompt = ev;
        if (btnAndroidLbl) btnAndroidLbl.textContent = 'INSTALAR APP AHORA (1 CLIC)';
        if (btnPcInstall) btnPcInstall.hidden = false;
      });

      window.addEventListener('appinstalled', function () {
        deferredPrompt = null;
        try {
          localStorage.setItem('ms_pwa_installed_v1', '1');
          document.cookie = 'ms_pwa_installed=1; path=/; max-age=31536000; SameSite=Lax';
        } catch (_e) {}
        if (btnAndroidLbl) btnAndroidLbl.textContent = '✅ APP INSTALADA CORRECTAMENTE';
        showAndroidStatus('🎉 ¡Listo! Ya quedó instalada la App Oficial de ' + FANTASY + ' en tu pantalla principal.', false);
        if (btnPcInstall) btnPcInstall.hidden = true;
      });

      async function triggerInstallPrompt() {
        if (deferredPrompt) {
          try {
            deferredPrompt.prompt();
            var choice = await deferredPrompt.userChoice;
            if (choice && choice.outcome === 'accepted') {
              deferredPrompt = null;
              showAndroidStatus('⏳ Instalando ' + FANTASY + ' en tu dispositivo...', false);
              return;
            }
          } catch (_e) {}
        }
        showAndroidStatus(
          '📲 Si no apareció el cartel automático, tocá los tres puntos (⋮) arriba a la derecha de Chrome y elegí "Instalar aplicación" o "Agregar a la pantalla principal".',
          true
        );
      }

      if (btnAndroid) btnAndroid.addEventListener('click', triggerInstallPrompt);
      if (btnPcInstall) btnPcInstall.addEventListener('click', triggerInstallPrompt);

      // Guía contextual y ayudas para iPhone (Safari vs Chrome iOS vs navegador interno)
      var iosSubtitle = document.getElementById('iosGuideSubtitle');
      var iosStep1Text = document.getElementById('iosStep1Text');
      var iosStatus = document.getElementById('iosStatusBox');
      var btnIosCopy = document.getElementById('btnIosCopyLink');
      var iosPointer = document.getElementById('iosBottomPointer');
      var btnCloseIosPointer = document.getElementById('btnCloseIosPointer');

      function copyLinkForSafari(btnEl) {
        var linkToCopy = CANONICAL_INSTALL_URL || window.location.href.split('#')[0];
        var doneMsg = '✅ Enlace copiado. Abrí Safari en tu iPhone, pegalo en la barra y tocá Compartir (□↑) → Agregar a Inicio.';
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(linkToCopy).catch(function () {});
        }
        if (btnEl) btnEl.textContent = '✅ ¡Enlace copiado! Pegalo en Safari';
        if (iosStatus) {
          iosStatus.textContent = doneMsg;
          iosStatus.hidden = false;
        }
      }

      if (btnCopySafariTop) {
        btnCopySafariTop.addEventListener('click', function () { copyLinkForSafari(btnCopySafariTop); });
      }
      if (btnIosCopy) {
        btnIosCopy.addEventListener('click', function () { copyLinkForSafari(btnIosCopy); });
      }
      if (btnCloseIosPointer && iosPointer) {
        btnCloseIosPointer.addEventListener('click', function () { iosPointer.hidden = true; });
      }

      if (isIos && !isStandalone) {
        if (isChromeIos || isEdgeIos || isFirefoxIos) {
          var brName = isChromeIos ? 'Chrome' : isEdgeIos ? 'Edge' : 'Firefox';
          if (iosSubtitle) {
            iosSubtitle.innerHTML = 'Estás usando <strong>' + brName + ' en iPhone</strong>. Seguí estos 3 pasos:';
          }
          if (iosStep1Text) {
            iosStep1Text.innerHTML = 'Tocá el ícono <strong>Compartir (□↑)</strong> <em>arriba a la derecha</em>, dentro de la barra de direcciones de <strong>' + brName + '</strong>.';
          }
          if (btnIosCopy) btnIosCopy.hidden = false;
        } else if (isInAppBrowser) {
          if (btnIosCopy) btnIosCopy.hidden = false;
        } else if (iosPointer) {
          // Safari en iPhone: mostrar señalador animado hacia la barra inferior
          iosPointer.hidden = false;
          document.body.style.paddingBottom = '92px';
        }
      }

      // 4. WhatsApp Share y QR para PC
      var shareUrl = CANONICAL_INSTALL_URL || window.location.href.split('#')[0];
      var btnWa = document.getElementById('btnShareWhatsApp');
      if (btnWa) {
        var waText = '¡Hola! Te comparto el enlace para instalar la App oficial de *' + FANTASY + '* en tu celular:\\n' + shareUrl;
        btnWa.href = 'https://api.whatsapp.com/send?text=' + encodeURIComponent(waText);
      }
      var qrImg = document.getElementById('qrImg');
      if (qrImg) {
        qrImg.src = 'https://api.qrserver.com/v1/create-qr-code/?size=190x190&margin=0&data=' + encodeURIComponent(shareUrl);
      }
    })();
  </script>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
