/* ==========================================================================
   MÓDULO COMERCIAL: GASTRONOMÍA (CAFETERÍAS, BARES Y RESTOS) — MINISISTEMA ERP
   Capas 2 y 3 integradas:
   - Salón, Mesas y Mostrador (Caja Central o Mozos Móvil)
   - Carta, Combos y Modificadores (Tipo de Leche, Tamaño, Extras)
   - Comandas Barra / Cocina (KDS en vivo e impresión térmica 58/80mm)
   - Mozos, Cajeros y Rendimiento por Fecha
   - Configuración y Carta Digital QR Pública (/carta o /<slug>/carta)
   - Integración directa con Facturador POS (ARCA/AFIP) con cierre automático de mesa
   ========================================================================== */
(function () {
  'use strict';

  var SUBMODULES = [
    {
      key: 'mesas',
      label: 'Salón, Mesas y Mostrador',
      icon:
        '<rect x="3" y="4" width="18" height="10" rx="2"></rect>' +
        '<line x1="7" y1="14" x2="7" y2="20"></line>' +
        '<line x1="17" y1="14" x2="17" y2="20"></line>' +
        '<line x1="4" y1="20" x2="10" y2="20"></line>' +
        '<line x1="14" y1="20" x2="20" y2="20"></line>'
    },
    {
      key: 'carta_combos',
      label: 'Carta, Combos y Modificadores',
      icon:
        '<path d="M18 8h1a4 4 0 0 1 0 8h-1"></path>' +
        '<path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path>' +
        '<line x1="6" y1="1" x2="6" y2="4"></line>' +
        '<line x1="10" y1="1" x2="10" y2="4"></line>' +
        '<line x1="14" y1="1" x2="14" y2="4"></line>'
    },
    {
      key: 'comandas',
      label: 'Comandas Barra y Cocina',
      icon:
        '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
        '<polyline points="14 2 14 8 20 8"></polyline>' +
        '<line x1="8" y1="13" x2="16" y2="13"></line>' +
        '<line x1="8" y1="17" x2="13" y2="17"></line>'
    },
    {
      key: 'mozos',
      label: 'Mozos, Cajeros y Turnos',
      icon:
        '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>' +
        '<circle cx="9" cy="7" r="4"></circle>' +
        '<path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>' +
        '<path d="M16 3.13a4 4 0 0 1 0 7.75"></path>'
    },
    {
      key: 'config',
      label: 'Configuración y Carta QR',
      icon:
        '<rect x="3" y="3" width="7" height="7" rx="1"></rect>' +
        '<rect x="14" y="3" width="7" height="7" rx="1"></rect>' +
        '<rect x="3" y="14" width="7" height="7" rx="1"></rect>' +
        '<path d="M14 14h3v3h-3zM19 19h2v2h-2zM14 19h3v2h-3zM19 14h2v3h-2z"></path>'
    }
  ];

  var STATE = {
    view: 'menu',
    loading: false,
    db: null,
    summary: null,
    tenantSlug: '',
    sectorFilter: 'ALL',
    activeOrderId: null,
    orderSearch: '',
    orderCatFilter: 'ALL',
    cartaTab: 'productos', // 'productos' | 'combos' | 'modificadores'
    cartaSearch: '',
    kdsStation: 'ALL',
    mozosFecha: todayIso(),
    feedback: '',
    feedbackError: false,
    globalNavBound: false,
    kdsTimer: null
  };

  var fmtArs = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0
  });

  function fmtMoney(v) {
    return fmtArs.format(Math.round(Number(v) || 0));
  }

  function fmtThousands(v) {
    return Math.round(Number(v) || 0).toLocaleString('es-AR');
  }

  function parseMoneyInput(raw) {
    if (typeof raw === 'number') return Math.max(0, Math.round(raw * 100) / 100);
    var s = String(raw == null ? '' : raw)
      .replace(/\./g, '')
      .replace(/[^0-9,]/g, '')
      .replace(',', '.');
    var n = parseFloat(s);
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : 0;
  }

  function bindLiveMoneyInput(inp) {
    if (!inp || inp.__msMoneyBound) return;
    inp.__msMoneyBound = true;
    inp.addEventListener('keydown', function (ev) {
      if (ev.code === 'NumpadDecimal') {
        ev.preventDefault();
        var start = inp.selectionStart || inp.value.length;
        var end = inp.selectionEnd || inp.value.length;
        if (inp.value.indexOf(',') === -1) {
          inp.value = inp.value.slice(0, start) + ',' + inp.value.slice(end);
          try { inp.setSelectionRange(start + 1, start + 1); } catch (_e) {}
        }
      }
    });
    inp.addEventListener('input', function () {
      var raw = String(inp.value || '').replace(/\./g, '').replace(/[^0-9,]/g, '');
      var parts = raw.split(',');
      var intPart = parts[0].replace(/^0+(?=\d)/, '');
      var formattedInt = intPart ? Number(intPart).toLocaleString('es-AR') : '';
      var decPart = parts.length > 1 ? ',' + parts[1].slice(0, 2) : '';
      inp.value = formattedInt + decPart;
    });
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayIso() {
    var d = new Date();
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  function formatElapsed(iso) {
    var ms = Date.now() - Date.parse(iso || '');
    if (!Number.isFinite(ms) || ms < 0) return '0 min';
    var mins = Math.floor(ms / 60000);
    if (mins < 60) return mins + ' min';
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    return h + 'h ' + String(m).padStart(2, '0') + 'm';
  }

  function getActiveUser() {
    if (typeof window.__MS_GET_ACTIVE_USER__ === 'function') {
      var u = window.__MS_GET_ACTIVE_USER__();
      if (u && u.username) return u;
    }
    try {
      var pfx = (window.ERP_BRAND && window.ERP_BRAND.storagePrefix) || 'ms_minisistema_';
      var raw =
        sessionStorage.getItem(pfx + 'erp_active_admin_v1') ||
        localStorage.getItem(pfx + 'erp_active_admin_v1');
      if (raw) return JSON.parse(raw);
    } catch (_e) {}
    return null;
  }

  function isGastroAllowed() {
    if (typeof window.__MS_HAS_MODULE_ACCESS__ === 'function') {
      return Boolean(window.__MS_HAS_MODULE_ACCESS__('gastronomia'));
    }
    var u = getActiveUser();
    if (!u || !u.username) return false;
    return String(u.username).toLowerCase() === 'danielg';
  }

  function isSubAllowed(subKey) {
    if (typeof window.__MS_HAS_MODULE_ACCESS__ === 'function') {
      return Boolean(window.__MS_HAS_MODULE_ACCESS__('gastronomia', 'gastronomia:' + subKey));
    }
    return isGastroAllowed();
  }

  function getApiBase() {
    var boot = window.__ERP_TENANT_BOOT__;
    if (boot && !boot.isBase && boot.optionType === 2 && boot.slug) {
      return '/' + encodeURIComponent(boot.slug) + '/api/gastronomia';
    }
    return '/sistema/api/gastronomia';
  }

  function getPublicCartaUrl() {
    var boot = window.__ERP_TENANT_BOOT__;
    var origin = window.location.origin;
    if (boot && !boot.isBase && boot.optionType === 2 && boot.slug) {
      return origin + '/' + encodeURIComponent(boot.slug) + '/carta';
    }
    return origin + '/carta';
  }

  async function apiGastro(method, payload) {
    var u = getActiveUser();
    var headers = { 'Content-Type': 'application/json' };
    if (u && u.username) headers['X-ERP-User'] = u.username;
    var opts = { method: method || 'GET', credentials: 'include', headers: headers };
    if (payload) opts.body = JSON.stringify(payload);
    var res = await fetch(getApiBase(), opts);
    return res.json();
  }

  function ensureStyles() {
    if (document.getElementById('ms-gastro-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-gastro-styles';
    st.textContent =
      '.ga-wrap{display:grid;gap:14px;}' +
      '.ga-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));grid-auto-rows:1fr;align-items:stretch;gap:12px;}' +
      '.ga-kpi{background:var(--bg-card,#ffffff);border:1px solid var(--border-subtle,#e2e8f0);border-radius:14px;padding:14px 16px;display:grid;gap:4px;height:100%;box-sizing:border-box;}' +
      '.ga-kpi-lbl{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--text-secondary,#64748b);}' +
      '.ga-kpi-val{font-size:22px;font-weight:800;color:var(--text-primary,#112D3A);}' +
      '.ga-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;background:var(--bg-card,#ffffff);border:1px solid var(--border-subtle,#e2e8f0);border-radius:14px;padding:12px 14px;}' +
      '.ga-btn-group{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}' +
      '.ga-btn{height:38px;padding:0 14px;border-radius:10px;border:1px solid transparent;font-size:13px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;text-decoration:none;transition:all .15s ease;box-sizing:border-box;white-space:nowrap;}' +
      '.ga-btn--primary{background:var(--gold,#112D3A);color:#ffffff;}' +
      '.ga-btn--accent{background:#56D7A1;color:#112D3A;}' +
      '.ga-btn--outline{background:var(--bg-card,#ffffff);color:var(--text-primary,#112D3A);border-color:var(--border-subtle,#cbd5e1);}' +
      '.ga-btn--danger{background:#fef2f2;color:#b91c1c;border-color:#fecaca;}' +
      '.ga-btn--sm{height:32px;padding:0 10px;font-size:12px;border-radius:8px;}' +
      '.ga-btn.is-active{background:#112D3A;color:#56D7A1;border-color:#112D3A;}' +
      '.ga-input,.ga-select{height:38px;padding:0 12px;border-radius:10px;border:1px solid var(--border-subtle,#cbd5e1);background:var(--bg-card,#ffffff);color:var(--text-primary,#112D3A);font-size:13.5px;box-sizing:border-box;}' +
      '.ga-textarea{padding:10px 12px;border-radius:10px;border:1px solid var(--border-subtle,#cbd5e1);background:var(--bg-card,#ffffff);color:var(--text-primary,#112D3A);font-size:13.5px;box-sizing:border-box;width:100%;font-family:inherit;}' +
      '.ga-mesas-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));grid-auto-rows:1fr;align-items:stretch;gap:12px;}' +
      '.ga-mesa-card{background:var(--bg-card,#ffffff);border:2px solid #cbd5e1;border-radius:14px;padding:14px;cursor:pointer;display:flex;flex-direction:column;justify-content:space-between;min-height:132px;height:100%;box-sizing:border-box;gap:8px;transition:transform .12s ease,box-shadow .12s ease;}' +
      '.ga-mesa-card:hover{transform:translateY(-2px);box-shadow:0 8px 20px rgba(17,45,58,.1);}' +
      '.ga-mesa-card--libre{border-color:#56D7A1;background:linear-gradient(180deg,rgba(86,215,161,.08),var(--bg-card,#ffffff));}' +
      '.ga-mesa-card--ocupada{border-color:#f59e0b;background:linear-gradient(180deg,rgba(245,158,11,.1),var(--bg-card,#ffffff));}' +
      '.ga-mesa-card--cuenta_pedida{border-color:#2563eb;background:linear-gradient(180deg,rgba(37,99,235,.1),var(--bg-card,#ffffff));}' +
      '.ga-status-pill{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:800;}' +
      '.ga-order-layout{display:grid;grid-template-columns:1.25fr 1fr;gap:14px;align-items:start;}' +
      '@media(max-width:960px){.ga-order-layout{grid-template-columns:1fr;}}' +
      '.ga-panel{background:var(--bg-card,#ffffff);border:1px solid var(--border-subtle,#e2e8f0);border-radius:14px;padding:14px;display:grid;gap:12px;}' +
      '.ga-cat-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(156px,1fr));grid-auto-rows:1fr;align-items:stretch;gap:8px;}' +
      '.ga-cat-grid .ga-btn{width:100%;height:36px;padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.ga-items-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));grid-auto-rows:1fr;align-items:stretch;gap:10px;max-height:560px;overflow-y:auto;padding-right:2px;}' +
      '.ga-item-tile{background:var(--surface-elevated,#f8fafc);border:1.5px solid var(--border-subtle,#e2e8f0);border-radius:12px;padding:11px;cursor:pointer;display:flex;flex-direction:column;justify-content:space-between;gap:6px;min-height:118px;height:100%;width:100%;box-sizing:border-box;text-align:left;transition:border-color .12s ease;}' +
      '.ga-item-tile:hover{border-color:#56D7A1;}' +
      '.ga-item-tile--combo{border-color:rgba(217,119,6,.45);background:rgba(254,243,199,.22);}' +
      '.ga-ledger-row{display:grid;grid-template-columns:1fr auto auto;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border-subtle,#e2e8f0);}' +
      '.ga-actions-2col{display:grid;grid-template-columns:1fr 1fr;gap:8px;}' +
      '.ga-actions-2col .ga-btn{width:100%;}' +
      '.ga-table{width:100%;border-collapse:collapse;font-size:13px;}' +
      '.ga-table th{text-align:left;padding:10px 12px;background:#112D3A;color:#ffffff;font-size:11.5px;text-transform:uppercase;letter-spacing:.03em;}' +
      '.ga-table th:first-child{border-top-left-radius:10px;}' +
      '.ga-table th:last-child{border-top-right-radius:10px;}' +
      '.ga-table td{padding:10px 12px;border-bottom:1px solid var(--border-subtle,#e2e8f0);vertical-align:middle;}' +
      '.ga-num{text-align:right!important;font-variant-numeric:tabular-nums;}' +
      '.ga-kds-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px;}' +
      '.ga-modal-backdrop{position:fixed;inset:0;background:rgba(11,34,45,.62);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px;}' +
      '.ga-modal{background:var(--bg-card,#ffffff);color:var(--text-primary,#112D3A);border-radius:16px;width:100%;max-width:480px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35);}' +
      '.ga-modal-head{background:#112D3A;color:#ffffff;padding:14px 18px;display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #56D7A1;}' +
      '.ga-modal-body{padding:16px 18px;display:grid;gap:12px;max-height:74vh;overflow-y:auto;}' +
      '.ga-modal-foot{padding:12px 18px;background:var(--surface-elevated,#f8fafc);border-top:1px solid var(--border-subtle,#e2e8f0);display:grid;grid-template-columns:1fr 1fr;gap:8px;}' +
      '.ga-modal-foot .ga-btn{width:100%;}' +
      '.ga-feedback{padding:10px 14px;border-radius:10px;font-size:13px;font-weight:700;}';
    document.head.appendChild(st);
  }

  function showToastMsg(msg, isErr) {
    STATE.feedback = msg || '';
    STATE.feedbackError = Boolean(isErr);
    if (typeof window.showToast === 'function' && msg) {
      window.showToast(msg, isErr ? 'error' : 'success');
    }
    var fb = document.getElementById('ga-feedback-bar');
    if (fb) {
      if (!msg) {
        fb.hidden = true;
      } else {
        fb.hidden = false;
        fb.textContent = msg;
        fb.style.background = isErr ? '#fee2e2' : '#dcfce7';
        fb.style.color = isErr ? '#991b1b' : '#065f46';
        fb.style.border = isErr ? '1px solid #fca5a5' : '1px solid #86efac';
      }
    }
  }

  function openBrandedModal(opts) {
    var existing = document.getElementById('ga-branded-modal');
    if (existing) existing.remove();
    var bd = document.createElement('div');
    bd.id = 'ga-branded-modal';
    bd.className = 'ga-modal-backdrop';
    bd.innerHTML =
      '<div class="ga-modal" style="max-width:' + esc(opts.maxWidth || '480px') + ';">' +
        '<div class="ga-modal-head">' +
          '<strong style="font-size:15px;">' + esc(opts.title || 'Gastronomía') + '</strong>' +
          '<button type="button" id="ga-m-close" style="width:30px;height:30px;border-radius:8px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.1);color:#fff;cursor:pointer;font-weight:800;">✕</button>' +
        '</div>' +
        '<div class="ga-modal-body" id="ga-m-body">' + (opts.bodyHtml || '') + '</div>' +
        (opts.hideFooter
          ? ''
          : '<div class="ga-modal-foot">' +
              '<button type="button" class="ga-btn ga-btn--outline" id="ga-m-cancel">' + esc(opts.cancelLabel || 'Cancelar') + '</button>' +
              '<button type="button" class="ga-btn ga-btn--accent" id="ga-m-ok">' + esc(opts.confirmLabel || 'Confirmar') + '</button>' +
            '</div>') +
      '</div>';
    document.body.appendChild(bd);

    function closeModal() {
      bd.remove();
    }
    bd.querySelector('#ga-m-close').addEventListener('click', closeModal);
    var cancelBtn = bd.querySelector('#ga-m-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    bd.addEventListener('click', function (ev) {
      if (ev.target === bd) closeModal();
    });
    bd.querySelectorAll('[data-money-live]').forEach(bindLiveMoneyInput);
    var okBtn = bd.querySelector('#ga-m-ok');
    if (okBtn && typeof opts.onConfirm === 'function') {
      okBtn.addEventListener('click', async function () {
        okBtn.disabled = true;
        var shouldClose = await opts.onConfirm(bd);
        okBtn.disabled = false;
        if (shouldClose !== false) closeModal();
      });
    }
    if (typeof opts.onMount === 'function') opts.onMount(bd, closeModal);
    return { el: bd, close: closeModal };
  }

  function hideAllErpSections() {
    document.querySelectorAll('.erp-main > .erp-section, section.erp-section').forEach(function (s) {
      s.hidden = true;
    });
  }

  function stopKdsTimer() {
    if (STATE.kdsTimer) {
      clearInterval(STATE.kdsTimer);
      STATE.kdsTimer = null;
    }
  }

  function closeToHome() {
    stopKdsTimer();
    hideAllErpSections();
    var home = document.getElementById('sec-inicio');
    if (home) home.hidden = false;
    var backBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backBtn) backBtn.hidden = true;
    var topInd = document.getElementById('topbar-caja-indicator');
    if (topInd) topInd.hidden = true;
  }

  function ensureSections() {
    ensureStyles();
    var erpMain = document.querySelector('.erp-main');
    if (!erpMain) return null;

    var secMenu = document.getElementById('sec-menu-gastronomia');
    if (!secMenu) {
      secMenu = document.createElement('section');
      secMenu.id = 'sec-menu-gastronomia';
      secMenu.className = 'erp-section';
      secMenu.hidden = true;
      secMenu.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">' +
          '<div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ga-back-home">← Volver a Pantalla Principal</button>' +
            '<span class="module-breadcrumb"><strong>Gastronomía</strong></span>' +
          '</div>' +
        '</div>' +
        '<div class="modules-grid" id="ga-submodules-grid" aria-label="Submódulos de Gastronomía"></div>';
      erpMain.appendChild(secMenu);
      secMenu.querySelector('#ga-back-home').addEventListener('click', closeToHome);
    }

    var secDetail = document.getElementById('sec-gastronomia-detail');
    if (!secDetail) {
      secDetail = document.createElement('section');
      secDetail.id = 'sec-gastronomia-detail';
      secDetail.className = 'erp-section';
      secDetail.hidden = true;
      secDetail.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">' +
          '<div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ga-back-menu">← Volver a Gastronomía</button>' +
            '<span class="module-breadcrumb">Gastronomía · <strong id="ga-breadcrumb"></strong></span>' +
          '</div>' +
          '<div id="ga-header-actions" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"></div>' +
        '</div>' +
        '<div id="ga-feedback-bar" class="ga-feedback" hidden style="margin-bottom:10px;"></div>' +
        '<div id="ga-detail-body"></div>';
      erpMain.appendChild(secDetail);
      secDetail.querySelector('#ga-back-menu').addEventListener('click', function () {
        if (STATE.activeOrderId && STATE.view === 'mesas') {
          STATE.activeOrderId = null;
          renderActiveView();
        } else {
          openGastroView('menu');
        }
      });
    }

    return { menuSec: secMenu, detailSec: secDetail };
  }

  function bindGlobalNavIntegration() {
    if (STATE.globalNavBound) return;
    STATE.globalNavBound = true;

    document.addEventListener(
      'click',
      function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== 'function') return;
        var navEl = target.closest(
          '#topbar-home-btn, #btn-topbar-back-facturacion, [data-open-section], #ms-superadmin-home-card, #ms-megasistemas-home-card, #ms-minisistemas-medida-home-card, #ms-academias-home-card, #ms-servicios-home-card, #ms-turnos-home-card, #ms-inmo-home-card'
        );
        if (!navEl) return;
        var menuSec = document.getElementById('sec-menu-gastronomia');
        var detailSec = document.getElementById('sec-gastronomia-detail');
        var active = Boolean((menuSec && !menuSec.hidden) || (detailSec && !detailSec.hidden));
        if (navEl.id === 'btn-topbar-back-facturacion' && active) {
          ev.preventDefault();
          ev.stopPropagation();
          if (detailSec && !detailSec.hidden) {
            if (STATE.activeOrderId && STATE.view === 'mesas') {
              STATE.activeOrderId = null;
              renderActiveView();
            } else {
              openGastroView('menu');
            }
          } else {
            closeToHome();
          }
          return;
        }
        stopKdsTimer();
        if (menuSec) menuSec.hidden = true;
        if (detailSec) detailSec.hidden = true;
      },
      true
    );
  }

  async function reloadGastroData(silent) {
    if (!silent) STATE.loading = true;
    try {
      var res = await apiGastro('GET');
      if (res && res.ok) {
        STATE.db = res.db;
        STATE.summary = res.summary;
        STATE.tenantSlug = res.tenantSlug || '';
      } else if (res && res.message) {
        showToastMsg(res.message, true);
      }
    } catch (_e) {
      showToastMsg('No se pudo conectar con el módulo Gastronomía.', true);
    } finally {
      STATE.loading = false;
    }
  }

  async function runAction(payload, opts) {
    var res = await apiGastro('POST', payload);
    if (res && res.ok) {
      STATE.db = res.db;
      STATE.summary = res.summary;
      if (!(opts && opts.silent) && res.message) showToastMsg(res.message, false);
      renderActiveView();
      return res;
    }
    showToastMsg((res && res.message) || 'No se pudo completar la operación.', true);
    return res;
  }

  function renderSubmodulesMenu() {
    var grid = document.getElementById('ga-submodules-grid');
    if (!grid) return;
    var visible = SUBMODULES.filter(function (s) {
      return isSubAllowed(s.key);
    });
    grid.innerHTML = visible
      .map(function (s) {
        return (
          '<article class="module-card" role="button" tabindex="0" data-ga-sub="' + esc(s.key) + '">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                s.icon +
              '</svg>' +
            '</div>' +
            '<h3>' + esc(s.label) + '</h3>' +
          '</article>'
        );
      })
      .join('');
    grid.querySelectorAll('[data-ga-sub]').forEach(function (card) {
      var key = card.getAttribute('data-ga-sub');
      card.addEventListener('click', function () {
        openGastroView(key);
      });
      card.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openGastroView(key);
        }
      });
    });
  }

  // ---------- IMPRESIÓN TÉRMICA 80mm (PRE-CUENTA Y COMANDA) ----------
  function printThermalTicket(order, mode) {
    var cfg = (STATE.db && STATE.db.config) || {};
    var isComanda = mode === 'comanda';
    var nowStr = new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
    var rowsHtml = (order.items || [])
      .map(function (it) {
        var modsTxt = (it.modificadores || [])
          .map(function (m) {
            return m.opcionNombre + (m.precioExtra > 0 ? ' (+' + fmtMoney(m.precioExtra) + ')' : '');
          })
          .join(', ');
        return (
          '<div style="padding:4px 0;border-bottom:1px dashed #999;">' +
            '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:' + (isComanda ? '14px' : '12px') + ';">' +
              '<span>' + esc(it.cantidad) + 'x ' + esc(it.nombre) + '</span>' +
              (isComanda ? '' : '<span>' + esc(fmtMoney(it.subtotal)) + '</span>') +
            '</div>' +
            (modsTxt ? '<div style="font-size:11px;padding-left:10px;">• ' + esc(modsTxt) + '</div>' : '') +
            (it.nota ? '<div style="font-size:11px;font-weight:700;padding-left:10px;">Nota: ' + esc(it.nota) + '</div>' : '') +
          '</div>'
        );
      })
      .join('');

    var w = window.open('', '_blank', 'width=360,height=640');
    if (!w) {
      showToastMsg('Habilitá las ventanas emergentes para imprimir el ticket.', true);
      return;
    }
    w.document.write(
      '<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8"><title>' +
        esc(isComanda ? 'Comanda ' : 'Pre-Cuenta ') +
        esc(order.numero) +
      '</title><style>@page{margin:4mm;}body{font-family:monospace;font-size:12px;color:#000;width:72mm;margin:0 auto;padding:6px;}h2{margin:0;font-size:15px;text-align:center;}p{margin:2px 0;}</style></head><body>' +
        '<h2>' + esc(cfg.nombreLocal || 'Cafetería / Bar') + '</h2>' +
        '<p style="text-align:center;font-weight:700;">' + (isComanda ? 'COMANDA DE PREPARACIÓN' : 'PRE-CUENTA (NO VÁLIDO COMO FACTURA)') + '</p>' +
        '<p style="border-top:1px solid #000;border-bottom:1px solid #000;padding:4px 0;margin:6px 0;">' +
          '<strong>' + esc(order.mesaNombre) + '</strong> · ' + esc(order.numero) + '<br>' +
          'Mozo/Caja: ' + esc(order.mozoNombre || 'Caja') + ' · ' + esc(nowStr) +
          (order.clienteNombre ? '<br>Cliente: ' + esc(order.clienteNombre) : '') +
        '</p>' +
        rowsHtml +
        (isComanda
          ? ''
          : '<div style="margin-top:8px;font-size:13px;">' +
              '<div style="display:flex;justify-content:space-between;"><span>Subtotal:</span><span>' + esc(fmtMoney(order.subtotal)) + '</span></div>' +
              (order.descuentoMonto > 0
                ? '<div style="display:flex;justify-content:space-between;"><span>Descuento (' + esc(order.descuentoPct) + '%):</span><span>-' + esc(fmtMoney(order.descuentoMonto)) + '</span></div>'
                : '') +
              '<div style="display:flex;justify-content:space-between;font-weight:800;font-size:16px;border-top:2px solid #000;padding-top:4px;margin-top:4px;"><span>TOTAL:</span><span>' + esc(fmtMoney(order.total)) + '</span></div>' +
            '</div>' +
            '<p style="text-align:center;margin-top:10px;font-size:11px;">¡Gracias por su visita!</p>') +
        '<script>window.onload=function(){setTimeout(function(){window.print();},180);};<\/script>' +
      '</body></html>'
    );
    w.document.close();
  }

  // ---------- PUENTE DIRECTO AL FACTURADOR POS (ARCA/AFIP) ----------
  async function sendOrderToPosArca(order) {
    if (!order || !order.items || order.items.length === 0) {
      showToastMsg('Agregá al menos un producto antes de facturar.', true);
      return;
    }
    if (typeof window.__MS_LOAD_SERVICES_INTO_POS__ !== 'function') {
      showToastMsg('El módulo Facturación Electrónica (Caja POS) no está habilitado en este usuario.', true);
      return;
    }

    var posItems = order.items.map(function (it) {
      var extrasSum = (it.modificadores || []).reduce(function (a, m) {
        return a + (Number(m.precioExtra) || 0);
      }, 0);
      var modDesc = (it.modificadores || [])
        .map(function (m) { return m.opcionNombre; })
        .join(', ');
      var label = it.nombre + (modDesc ? ' (' + modDesc + ')' : '');
      return {
        codigo: it.codigo || 'GAS',
        nombre: label,
        cantidad: Number(it.cantidad) || 1,
        precioFinal: Math.max(0, (Number(it.precioUnitario) || 0) + extrasSum),
        descPct: Number(order.descuentoPct) || 0,
        ivaPct: 21,
        unidadMedida: 'Unidad',
        serviceLink: { kind: 'gastronomia_order', orderId: order.id }
      };
    });

    window.__MS_PENDING_GASTRO_ORDER__ = {
      orderId: order.id,
      mesaNombre: order.mesaNombre,
      numero: order.numero
    };

    var menuSec = document.getElementById('sec-menu-gastronomia');
    var detSec = document.getElementById('sec-gastronomia-detail');
    if (menuSec) menuSec.hidden = true;
    if (detSec) detSec.hidden = true;

    await window.__MS_LOAD_SERVICES_INTO_POS__({
      cajaId: 'caja1',
      items: posItems,
      observacion: order.mesaNombre + ' · ' + order.numero + ' · ' + (order.mozoNombre || 'Caja'),
      context: { kind: 'gastronomia_order', orderId: order.id, numero: order.numero }
    });
  }

  // Callback automático cuando el Facturador POS emite el comprobante ARCA
  window.__MS_ON_GASTRO_POS_COMPLETED__ = async function (info) {
    var pending = window.__MS_PENDING_GASTRO_ORDER__;
    var orderId = (info && info.orderId) || (pending && pending.orderId);
    if (!orderId) return;
    window.__MS_PENDING_GASTRO_ORDER__ = null;
    try {
      await apiGastro('POST', {
        action: 'close_order',
        orderId: orderId,
        medioPago: (info && info.medioPago) || 'Facturador POS ARCA',
        comprobanteNumero: (info && info.comprobanteNumero) || ''
      });
      if (STATE.activeOrderId === orderId) STATE.activeOrderId = null;
    } catch (_e) {}
  };

  // ---------- VISTA 1: SALÓN, MESAS Y MOSTRADOR ----------
  function renderMesasView(body) {
    var db = STATE.db;
    var sum = STATE.summary || {};
    if (STATE.activeOrderId) {
      var openOrd = (db.ordenes || []).find(function (o) {
        return o.id === STATE.activeOrderId && (o.estado === 'abierta' || o.estado === 'cuenta_pedida');
      });
      if (openOrd) {
        renderOrderWorkspace(body, openOrd);
        return;
      }
      STATE.activeOrderId = null;
    }

    var sectores = (db.config && db.config.sectores) || ['Salón Principal'];
    var mesas = (db.mesas || []).filter(function (m) {
      return m.activa !== false && (STATE.sectorFilter === 'ALL' || m.sector === STATE.sectorFilter);
    });
    var mostradorOrders = (db.ordenes || []).filter(function (o) {
      return o.tipo === 'mostrador' && (o.estado === 'abierta' || o.estado === 'cuenta_pedida');
    });

    body.innerHTML =
      '<div class="ga-wrap">' +
        '<div class="ga-kpi-grid">' +
          '<div class="ga-kpi"><span class="ga-kpi-lbl">Mesas Ocupadas</span><span class="ga-kpi-val">' + esc(sum.mesasOcupadas || 0) + ' / ' + esc(sum.totalMesas || 0) + '</span></div>' +
          '<div class="ga-kpi"><span class="ga-kpi-lbl">Consumo Abierto</span><span class="ga-kpi-val">' + esc(fmtMoney(sum.consumoAbierto || 0)) + '</span></div>' +
          '<div class="ga-kpi"><span class="ga-kpi-lbl">Cobrado Hoy</span><span class="ga-kpi-val" style="color:#0f766e;">' + esc(fmtMoney(sum.cobradoHoy || 0)) + '</span></div>' +
          '<div class="ga-kpi"><span class="ga-kpi-lbl">Tickets Hoy</span><span class="ga-kpi-val">' + esc(sum.ticketsHoy || 0) + '</span></div>' +
        '</div>' +

        '<div class="ga-toolbar">' +
          '<div class="ga-btn-group">' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.sectorFilter === 'ALL' ? ' is-active' : '') + '" data-ga-sec="ALL">Todos</button>' +
            sectores
              .map(function (s) {
                return '<button type="button" class="ga-btn ga-btn--outline' + (STATE.sectorFilter === s ? ' is-active' : '') + '" data-ga-sec="' + esc(s) + '">' + esc(s) + '</button>';
              })
              .join('') +
          '</div>' +
          '<div class="ga-btn-group">' +
            '<button type="button" class="ga-btn ga-btn--accent" id="ga-new-mostrador">+ Venta Mostrador</button>' +
            '<button type="button" class="ga-btn ga-btn--primary" id="ga-new-mesa">+ Nueva Mesa</button>' +
          '</div>' +
        '</div>' +

        (mostradorOrders.length > 0
          ? '<div class="ga-panel">' +
              '<strong style="font-size:13.5px;">Pedidos en Mostrador / Para Llevar Abiertos (' + mostradorOrders.length + ')</strong>' +
              '<div class="ga-btn-group">' +
                mostradorOrders
                  .map(function (o) {
                    return (
                      '<button type="button" class="ga-btn ga-btn--outline" data-ga-open-ord="' + esc(o.id) + '" style="border-color:#f59e0b;">' +
                        esc(o.numero) + (o.clienteNombre ? ' · ' + esc(o.clienteNombre) : '') + ' · ' + esc(fmtMoney(o.total)) +
                      '</button>'
                    );
                  })
                  .join('') +
              '</div>' +
            '</div>'
          : '') +

        '<div class="ga-mesas-grid">' +
          mesas
            .map(function (m) {
              var ord = m.activeOrderId
                ? (db.ordenes || []).find(function (o) { return o.id === m.activeOrderId; })
                : null;
              var pillStyle =
                m.estado === 'libre'
                  ? 'background:#dcfce7;color:#065f46;'
                  : m.estado === 'cuenta_pedida'
                    ? 'background:#dbeafe;color:#1e40af;'
                    : 'background:#fef3c7;color:#92400e;';
              var pillTxt =
                m.estado === 'libre' ? 'Libre' : m.estado === 'cuenta_pedida' ? 'Cuenta pedida' : 'Ocupada';
              return (
                '<article class="ga-mesa-card ga-mesa-card--' + esc(m.estado) + '" data-ga-mesa="' + esc(m.id) + '">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                    '<strong style="font-size:16px;">' + esc(m.nombre) + '</strong>' +
                    '<span class="ga-status-pill" style="' + pillStyle + '">' + pillTxt + '</span>' +
                  '</div>' +
                  '<div style="font-size:12px;color:var(--text-secondary,#64748b);">' +
                    esc(m.sector) + ' · ' + esc(m.capacidad) + ' pers.' +
                  '</div>' +
                  (ord
                    ? '<div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:4px;">' +
                        '<div style="font-size:12px;"><strong>' + esc(ord.mozoNombre || 'Caja') + '</strong><br><span style="opacity:.75;">' + esc(formatElapsed(ord.abiertaAt)) + ' · ' + esc((ord.items || []).length) + ' ítems</span></div>' +
                        '<strong style="font-size:17px;color:#112D3A;">' + esc(fmtMoney(ord.total)) + '</strong>' +
                      '</div>'
                    : '<div style="font-size:12px;font-weight:700;color:#0f766e;">Tocá para abrir mesa</div>') +
                '</article>'
              );
            })
            .join('') +
        '</div>' +
      '</div>';

    body.querySelectorAll('[data-ga-sec]').forEach(function (b) {
      b.addEventListener('click', function () {
        STATE.sectorFilter = b.getAttribute('data-ga-sec') || 'ALL';
        renderMesasView(body);
      });
    });

    body.querySelectorAll('[data-ga-open-ord]').forEach(function (b) {
      b.addEventListener('click', function () {
        STATE.activeOrderId = b.getAttribute('data-ga-open-ord');
        renderMesasView(body);
      });
    });

    body.querySelectorAll('[data-ga-mesa]').forEach(function (card) {
      card.addEventListener('click', function () {
        var mesaId = card.getAttribute('data-ga-mesa');
        var mesa = (db.mesas || []).find(function (x) { return x.id === mesaId; });
        if (!mesa) return;
        if (mesa.activeOrderId) {
          STATE.activeOrderId = mesa.activeOrderId;
          renderMesasView(body);
          return;
        }
        openMesaDialog(mesa);
      });
    });

    var btnMost = body.querySelector('#ga-new-mostrador');
    if (btnMost) {
      btnMost.addEventListener('click', function () {
        openMostradorDialog();
      });
    }

    var btnNewMesa = body.querySelector('#ga-new-mesa');
    if (btnNewMesa) {
      btnNewMesa.addEventListener('click', function () {
        openNewMesaDialog();
      });
    }
  }

  function openMesaDialog(mesa) {
    var personal = (STATE.db.personal || []).filter(function (p) { return p.activo !== false; });
    openBrandedModal({
      title: 'Abrir ' + mesa.nombre + ' (' + mesa.sector + ')',
      confirmLabel: 'Abrir Mesa',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Mozo / Cajero</label>' +
          '<select id="ga-open-mozo" class="ga-select" style="width:100%;">' +
            personal.map(function (p) {
              return '<option value="' + esc(p.id) + '">' + esc(p.nombre) + ' (' + esc(p.rol) + ')</option>';
            }).join('') +
          '</select></div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Comensales</label>' +
            '<input id="ga-open-comensales" type="number" min="1" max="30" class="ga-input" style="width:100%;" value="' + esc(Math.min(mesa.capacidad || 2, 2)) + '"></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Cliente (opcional)</label>' +
            '<input id="ga-open-cliente" type="text" class="ga-input" style="width:100%;" placeholder="Nombre"></div>' +
        '</div>',
      onConfirm: async function (modal) {
        var mozoId = modal.querySelector('#ga-open-mozo').value;
        var comensales = Number(modal.querySelector('#ga-open-comensales').value) || 1;
        var clienteNombre = modal.querySelector('#ga-open-cliente').value.trim();
        var res = await runAction({
          action: 'open_order',
          tipo: 'mesa',
          mesaId: mesa.id,
          mozoId: mozoId,
          comensales: comensales,
          clienteNombre: clienteNombre
        });
        if (res && res.ok && res.order) {
          STATE.activeOrderId = res.order.id;
          renderActiveView();
        }
      }
    });
  }

  function openMostradorDialog() {
    var personal = (STATE.db.personal || []).filter(function (p) { return p.activo !== false; });
    openBrandedModal({
      title: 'Nuevo Pedido Mostrador / Para Llevar',
      confirmLabel: 'Iniciar Pedido',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre del Cliente (opcional)</label>' +
          '<input id="ga-most-cli" type="text" class="ga-input" style="width:100%;" placeholder="Ej: Juan / Para llevar"></div>' +
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Atiende</label>' +
          '<select id="ga-most-mozo" class="ga-select" style="width:100%;">' +
            personal.map(function (p) {
              return '<option value="' + esc(p.id) + '">' + esc(p.nombre) + ' (' + esc(p.rol) + ')</option>';
            }).join('') +
          '</select></div>',
      onConfirm: async function (modal) {
        var res = await runAction({
          action: 'open_order',
          tipo: 'mostrador',
          clienteNombre: modal.querySelector('#ga-most-cli').value.trim(),
          mozoId: modal.querySelector('#ga-most-mozo').value
        });
        if (res && res.ok && res.order) {
          STATE.activeOrderId = res.order.id;
          renderActiveView();
        }
      }
    });
  }

  function openNewMesaDialog() {
    var sectores = (STATE.db.config && STATE.db.config.sectores) || ['Salón Principal'];
    openBrandedModal({
      title: 'Nueva Mesa / Ubicación',
      confirmLabel: 'Guardar Mesa',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre / Número *</label>' +
          '<input id="ga-nm-nombre" type="text" class="ga-input" style="width:100%;" placeholder="Ej: Mesa 10"></div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Sector</label>' +
            '<select id="ga-nm-sector" class="ga-select" style="width:100%;">' +
              sectores.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join('') +
            '</select></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Capacidad</label>' +
            '<input id="ga-nm-cap" type="number" min="1" max="30" class="ga-input" style="width:100%;" value="4"></div>' +
        '</div>',
      onConfirm: async function (modal) {
        var nombre = modal.querySelector('#ga-nm-nombre').value.trim();
        if (!nombre) {
          showToastMsg('Ingresá el nombre de la mesa.', true);
          return false;
        }
        await runAction({
          action: 'save_mesa',
          nombre: nombre,
          sector: modal.querySelector('#ga-nm-sector').value,
          capacidad: Number(modal.querySelector('#ga-nm-cap').value) || 4
        });
      }
    });
  }

  // ---------- WORKSPACE DE PEDIDO DE MESA / MOSTRADOR ----------
  function renderOrderWorkspace(body, order) {
    var db = STATE.db;
    var cats = (db.categorias || []).filter(function (c) { return c.activa !== false; });
    var allItems = (db.cartaItems || []).filter(function (i) { return i.activo !== false; });
    var q = String(STATE.orderSearch || '').trim().toLowerCase();
    var filteredItems = allItems.filter(function (it) {
      if (STATE.orderCatFilter !== 'ALL' && it.categoriaId !== STATE.orderCatFilter) return false;
      if (q) {
        var hay = (it.nombre + ' ' + it.codigo + ' ' + it.comboDetalle).toLowerCase();
        return hay.indexOf(q) !== -1;
      }
      return true;
    });
    var personal = (db.personal || []).filter(function (p) { return p.activo !== false; });

    body.innerHTML =
      '<div class="ga-wrap">' +
        '<div class="ga-toolbar">' +
          '<div class="ga-btn-group">' +
            '<button type="button" class="ga-btn ga-btn--outline" id="ga-ord-back">← Volver al Salón</button>' +
            '<strong style="font-size:16px;">' + esc(order.mesaNombre) + '</strong>' +
            '<span class="ga-status-pill" style="background:#fef3c7;color:#92400e;">' + esc(order.numero) + ' · ' + esc(formatElapsed(order.abiertaAt)) + '</span>' +
          '</div>' +
          '<div class="ga-btn-group">' +
            '<select id="ga-ord-mozo" class="ga-select">' +
              personal.map(function (p) {
                return '<option value="' + esc(p.id) + '"' + (p.id === order.mozoId ? ' selected' : '') + '>' + esc(p.nombre) + ' (' + esc(p.rol) + ')</option>';
              }).join('') +
            '</select>' +
            '<input id="ga-ord-desc" type="number" min="0" max="100" step="1" class="ga-input" style="width:95px;" value="' + esc(order.descuentoPct || 0) + '" title="Descuento (%)" placeholder="Desc %">' +
          '</div>' +
        '</div>' +

        '<div class="ga-order-layout">' +
          // Columna izquierda: Carta y Combos
          '<div class="ga-panel">' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
              '<input id="ga-ord-search" type="search" class="ga-input" style="flex:1;min-width:180px;" placeholder="Buscar café, combo, licuado..." value="' + esc(STATE.orderSearch) + '">' +
              (allItems.length === 0
                ? '<button type="button" class="ga-btn ga-btn--accent" id="ga-ord-load-tpl">✨ Cargar Carta Cafetería</button>'
                : '') +
            '</div>' +
            '<div class="ga-cat-grid">' +
              '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline' + (STATE.orderCatFilter === 'ALL' ? ' is-active' : '') + '" data-ga-ocat="ALL">Todos</button>' +
              cats.map(function (c) {
                return '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline' + (STATE.orderCatFilter === c.id ? ' is-active' : '') + '" data-ga-ocat="' + esc(c.id) + '">' + esc(c.nombre) + '</button>';
              }).join('') +
            '</div>' +
            (filteredItems.length === 0
              ? '<div style="padding:24px;text-align:center;color:var(--text-secondary,#64748b);">No hay ítems en la carta. Cargá la plantilla inicial o agregá productos en <strong>Carta, Combos y Modificadores</strong>.</div>'
              : '<div class="ga-items-grid">' +
                  filteredItems.map(function (it) {
                    var hasMods = Array.isArray(it.modificadorIds) && it.modificadorIds.length > 0;
                    return (
                      '<button type="button" class="ga-item-tile' + (it.esCombo ? ' ga-item-tile--combo' : '') + '" data-ga-add-item="' + esc(it.id) + '">' +
                        '<div>' +
                          '<div style="font-size:13px;font-weight:800;color:var(--text-primary,#112D3A);line-height:1.25;">' +
                            (it.esCombo ? '★ ' : '') + esc(it.nombre) +
                          '</div>' +
                          (it.comboDetalle ? '<div style="font-size:11px;color:#92400e;margin-top:2px;">' + esc(it.comboDetalle) + '</div>' : '') +
                        '</div>' +
                        '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;">' +
                          '<strong style="font-size:14.5px;color:#0f766e;">' + esc(fmtMoney(it.precio)) + '</strong>' +
                          (hasMods ? '<span style="font-size:10.5px;font-weight:700;color:#64748b;">+ Opciones</span>' : '') +
                        '</div>' +
                      '</button>'
                    );
                  }).join('') +
                '</div>') +
          '</div>' +

          // Columna derecha: Cuenta de la mesa
          '<div class="ga-panel">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;">' +
              '<strong style="font-size:15px;">Consumo de la Cuenta</strong>' +
              '<span style="font-size:12px;color:var(--text-secondary,#64748b);">' + esc((order.items || []).length) + ' renglones</span>' +
            '</div>' +
            '<div style="max-height:330px;overflow-y:auto;">' +
              ((order.items || []).length === 0
                ? '<div style="padding:20px 0;text-align:center;color:var(--text-secondary,#64748b);font-size:13px;">Tocá productos o combos de la izquierda para cargar la cuenta.</div>'
                : order.items.map(function (it) {
                    var modsTxt = (it.modificadores || []).map(function (m) {
                      return m.opcionNombre + (m.precioExtra > 0 ? ' (+' + fmtMoney(m.precioExtra) + ')' : '');
                    }).join(' · ');
                    return (
                      '<div class="ga-ledger-row">' +
                        '<div>' +
                          '<div style="font-size:13px;font-weight:700;">' + esc(it.nombre) + '</div>' +
                          (modsTxt ? '<div style="font-size:11px;color:#0f766e;">' + esc(modsTxt) + '</div>' : '') +
                          (it.nota ? '<div style="font-size:11px;color:#b45309;">Nota: ' + esc(it.nota) + '</div>' : '') +
                        '</div>' +
                        '<div style="display:flex;align-items:center;gap:4px;">' +
                          '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-qty="' + esc(it.uid) + '" data-delta="-1" style="width:28px;padding:0;">−</button>' +
                          '<strong style="min-width:22px;text-align:center;">' + esc(it.cantidad) + '</strong>' +
                          '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-qty="' + esc(it.uid) + '" data-delta="1" style="width:28px;padding:0;">+</button>' +
                        '</div>' +
                        '<strong class="ga-num" style="min-width:74px;">' + esc(fmtMoney(it.subtotal)) + '</strong>' +
                      '</div>'
                    );
                  }).join('')) +
            '</div>' +

            '<div style="padding-top:8px;border-top:2px solid var(--border-subtle,#e2e8f0);display:grid;gap:4px;">' +
              '<div style="display:flex;justify-content:space-between;font-size:13px;"><span>Subtotal</span><strong class="ga-num">' + esc(fmtMoney(order.subtotal)) + '</strong></div>' +
              (order.descuentoMonto > 0
                ? '<div style="display:flex;justify-content:space-between;font-size:13px;color:#b91c1c;"><span>Descuento (' + esc(order.descuentoPct) + '%)</span><strong class="ga-num">− ' + esc(fmtMoney(order.descuentoMonto)) + '</strong></div>'
                : '') +
              '<div style="display:flex;justify-content:space-between;font-size:19px;font-weight:800;color:#112D3A;margin-top:4px;"><span>TOTAL</span><span class="ga-num">' + esc(fmtMoney(order.total)) + '</span></div>' +
            '</div>' +

            '<div class="ga-actions-2col">' +
              '<button type="button" class="ga-btn ga-btn--accent" id="ga-ord-pos">💳 Facturar ARCA (POS)</button>' +
              '<button type="button" class="ga-btn ga-btn--primary" id="ga-ord-pay">✅ Cobro Rápido</button>' +
              '<button type="button" class="ga-btn ga-btn--outline" id="ga-ord-pre">🧾 Pre-Cuenta 80mm</button>' +
              '<button type="button" class="ga-btn ga-btn--outline" id="ga-ord-comanda">🖨️ Comanda</button>' +
              '<button type="button" class="ga-btn ga-btn--outline" id="ga-ord-askbill">' + (order.estado === 'cuenta_pedida' ? '🔓 Reabrir Mesa' : '🔔 Cuenta Pedida') + '</button>' +
              '<button type="button" class="ga-btn ga-btn--danger" id="ga-ord-void">✕ Anular Pedido</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    body.querySelector('#ga-ord-back').addEventListener('click', function () {
      STATE.activeOrderId = null;
      renderMesasView(body);
    });

    var sInp = body.querySelector('#ga-ord-search');
    if (sInp) {
      sInp.addEventListener('input', function () {
        STATE.orderSearch = sInp.value;
        renderOrderWorkspace(body, order);
        var nextInp = body.querySelector('#ga-ord-search');
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length); } catch (_e) {}
        }
      });
    }

    var tplBtn = body.querySelector('#ga-ord-load-tpl');
    if (tplBtn) {
      tplBtn.addEventListener('click', function () {
        runAction({ action: 'load_cafeteria_template' });
      });
    }

    body.querySelectorAll('[data-ga-ocat]').forEach(function (b) {
      b.addEventListener('click', function () {
        STATE.orderCatFilter = b.getAttribute('data-ga-ocat') || 'ALL';
        renderOrderWorkspace(body, order);
      });
    });

    body.querySelector('#ga-ord-mozo').addEventListener('change', function (ev) {
      runAction({ action: 'update_order_meta', orderId: order.id, mozoId: ev.target.value }, { silent: true });
    });

    body.querySelector('#ga-ord-desc').addEventListener('change', function (ev) {
      runAction({ action: 'update_order_meta', orderId: order.id, descuentoPct: Number(ev.target.value) || 0 }, { silent: true });
    });

    body.querySelectorAll('[data-ga-add-item]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var itemId = btn.getAttribute('data-ga-add-item');
        var item = allItems.find(function (x) { return x.id === itemId; });
        if (!item) return;
        var modGroups = (item.modificadorIds || [])
          .map(function (mid) {
            return (db.modificadores || []).find(function (g) { return g.id === mid && g.activo !== false; });
          })
          .filter(Boolean);
        if (modGroups.length === 0) {
          runAction({ action: 'add_order_item', orderId: order.id, itemId: item.id, cantidad: 1 }, { silent: true });
        } else {
          openItemModifiersModal(order, item, modGroups);
        }
      });
    });

    body.querySelectorAll('[data-ga-qty]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        runAction(
          {
            action: 'update_order_item_qty',
            orderId: order.id,
            itemUid: btn.getAttribute('data-ga-qty'),
            delta: Number(btn.getAttribute('data-delta')) || 0
          },
          { silent: true }
        );
      });
    });

    body.querySelector('#ga-ord-pre').addEventListener('click', function () {
      printThermalTicket(order, 'precuenta');
    });
    body.querySelector('#ga-ord-comanda').addEventListener('click', function () {
      printThermalTicket(order, 'comanda');
    });
    body.querySelector('#ga-ord-pos').addEventListener('click', function () {
      sendOrderToPosArca(order);
    });
    body.querySelector('#ga-ord-pay').addEventListener('click', function () {
      openQuickPayModal(order);
    });
    body.querySelector('#ga-ord-askbill').addEventListener('click', function () {
      runAction({
        action: 'update_order_meta',
        orderId: order.id,
        estado: order.estado === 'cuenta_pedida' ? 'abierta' : 'cuenta_pedida'
      });
    });
    body.querySelector('#ga-ord-void').addEventListener('click', function () {
      openBrandedModal({
        title: 'Anular Pedido ' + order.numero,
        confirmLabel: 'Sí, Anular',
        bodyHtml: '<div>¿Confirmás anular el pedido de <strong>' + esc(order.mesaNombre) + '</strong> y liberar la mesa?</div>',
        onConfirm: async function () {
          await runAction({ action: 'close_order', orderId: order.id, anular: true });
          STATE.activeOrderId = null;
          renderActiveView();
        }
      });
    });
  }

  function openItemModifiersModal(order, item, modGroups) {
    var groupsHtml = modGroups
      .map(function (g) {
        var inpType = g.multiple ? 'checkbox' : 'radio';
        return (
          '<div style="display:grid;gap:6px;">' +
            '<strong style="font-size:13px;">' + esc(g.nombre) + '</strong>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">' +
              (g.opciones || []).map(function (o, idx) {
                var checked = !g.multiple && idx === 0 ? ' checked' : '';
                return (
                  '<label style="display:flex;align-items:center;gap:6px;padding:7px 9px;border:1px solid #cbd5e1;border-radius:9px;cursor:pointer;font-size:12.5px;">' +
                    '<input type="' + inpType + '" name="gamod_' + esc(g.id) + '" data-grp="' + esc(g.nombre) + '" data-opt="' + esc(o.nombre) + '" data-extra="' + esc(o.precioExtra || 0) + '"' + checked + '>' +
                    '<span>' + esc(o.nombre) + (o.precioExtra > 0 ? ' <strong>(+' + esc(fmtMoney(o.precioExtra)) + ')</strong>' : '') + '</span>' +
                  '</label>'
                );
              }).join('') +
            '</div>' +
          '</div>'
        );
      })
      .join('');

    openBrandedModal({
      title: item.nombre + ' · ' + fmtMoney(item.precio),
      confirmLabel: 'Agregar al Pedido',
      maxWidth: '520px',
      bodyHtml:
        groupsHtml +
        '<div style="display:grid;grid-template-columns:100px 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Cantidad</label>' +
            '<input id="ga-mi-qty" type="number" min="1" max="50" class="ga-input" style="width:100%;" value="1"></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nota para barra/cocina</label>' +
            '<input id="ga-mi-nota" type="text" class="ga-input" style="width:100%;" placeholder="Ej: bien caliente, sin azúcar..."></div>' +
        '</div>',
      onConfirm: async function (modal) {
        var mods = [];
        modal.querySelectorAll('input[data-opt]:checked').forEach(function (el) {
          mods.push({
            grupoNombre: el.getAttribute('data-grp') || '',
            opcionNombre: el.getAttribute('data-opt') || '',
            precioExtra: Number(el.getAttribute('data-extra')) || 0
          });
        });
        await runAction(
          {
            action: 'add_order_item',
            orderId: order.id,
            itemId: item.id,
            cantidad: Math.max(1, Number(modal.querySelector('#ga-mi-qty').value) || 1),
            modificadores: mods,
            nota: modal.querySelector('#ga-mi-nota').value.trim()
          },
          { silent: true }
        );
      }
    });
  }

  function openQuickPayModal(order) {
    if (!order.items || order.items.length === 0) {
      showToastMsg('No hay consumos cargados en esta cuenta.', true);
      return;
    }
    openBrandedModal({
      title: 'Cobrar ' + order.mesaNombre + ' · ' + fmtMoney(order.total),
      confirmLabel: 'Confirmar Cobro',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Medio de Pago</label>' +
          '<select id="ga-pay-medio" class="ga-select" style="width:100%;">' +
            '<option value="Efectivo">Efectivo</option>' +
            '<option value="QR Mercado Pago">QR Mercado Pago</option>' +
            '<option value="Tarjeta Débito">Tarjeta Débito</option>' +
            '<option value="Tarjeta Crédito">Tarjeta Crédito</option>' +
            '<option value="Transferencia">Transferencia</option>' +
          '</select></div>' +
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Observaciones (opcional)</label>' +
          '<input id="ga-pay-obs" type="text" class="ga-input" style="width:100%;" placeholder="Ej: Propina aparte, pago dividido..."></div>',
      onConfirm: async function (modal) {
        await runAction({
          action: 'close_order',
          orderId: order.id,
          medioPago: modal.querySelector('#ga-pay-medio').value,
          observaciones: modal.querySelector('#ga-pay-obs').value.trim()
        });
        STATE.activeOrderId = null;
        renderActiveView();
      }
    });
  }

  // ---------- VISTA 2: CARTA, COMBOS Y MODIFICADORES ----------
  function renderCartaCombosView(body) {
    var db = STATE.db;
    var items = db.cartaItems || [];
    var cats = db.categorias || [];
    var mods = db.modificadores || [];
    var catName = function (cid) {
      var c = cats.find(function (x) { return x.id === cid; });
      return c ? c.nombre : 'General';
    };

    var contentHtml = '';
    if (STATE.cartaTab === 'modificadores') {
      contentHtml =
        '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;">' +
          mods.map(function (g) {
            return (
              '<div class="ga-panel">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                  '<strong>' + esc(g.nombre) + '</strong>' +
                  '<span style="font-size:11.5px;color:#64748b;">' + (g.multiple ? 'Múltiple' : 'Única') + '</span>' +
                '</div>' +
                '<div style="display:grid;gap:4px;font-size:12.5px;">' +
                  (g.opciones || []).map(function (o) {
                    return '<div style="display:flex;justify-content:space-between;"><span>' + esc(o.nombre) + '</span><strong class="ga-num">' + (o.precioExtra > 0 ? '+' + esc(fmtMoney(o.precioExtra)) : 'Sin cargo') + '</strong></div>';
                  }).join('') +
                '</div>' +
                '<div class="ga-actions-2col">' +
                  '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-edit-mod="' + esc(g.id) + '">Editar</button>' +
                  '<button type="button" class="ga-btn ga-btn--sm ga-btn--danger" data-ga-del-mod="' + esc(g.id) + '">Eliminar</button>' +
                '</div>' +
              '</div>'
            );
          }).join('') +
        '</div>';
    } else {
      var wantCombos = STATE.cartaTab === 'combos';
      var q = String(STATE.cartaSearch || '').trim().toLowerCase();
      var list = items.filter(function (i) {
        if (Boolean(i.esCombo) !== wantCombos) return false;
        if (q) return (i.nombre + ' ' + i.codigo + ' ' + i.comboDetalle).toLowerCase().indexOf(q) !== -1;
        return true;
      });
      contentHtml =
        '<div class="ga-panel" style="overflow-x:auto;">' +
          (list.length === 0
            ? '<div style="padding:24px;text-align:center;color:var(--text-secondary,#64748b);">Todavía no hay ' + (wantCombos ? 'combos' : 'productos') + ' cargados. Usá <strong>+ Nuevo</strong> o <strong>✨ Cargar Plantilla Cafetería</strong>.</div>'
            : '<table class="ga-table"><thead><tr>' +
                '<th>Código</th><th>Nombre</th><th>' + (wantCombos ? 'Detalle del Combo' : 'Categoría') + '</th><th>Estación</th><th class="ga-num">Precio</th><th style="width:170px;">Acciones</th>' +
              '</tr></thead><tbody>' +
              list.map(function (it) {
                var ahorro = it.esCombo && it.precioLista > it.precio ? it.precioLista - it.precio : 0;
                return (
                  '<tr>' +
                    '<td><code>' + esc(it.codigo) + '</code></td>' +
                    '<td><strong>' + esc(it.nombre) + '</strong>' + (it.descripcion ? '<div style="font-size:11.5px;color:#64748b;">' + esc(it.descripcion) + '</div>' : '') + '</td>' +
                    '<td>' + esc(wantCombos ? (it.comboDetalle || '—') : catName(it.categoriaId)) + '</td>' +
                    '<td>' + (it.estacion === 'cocina' ? 'Cocina' : 'Barra') + '</td>' +
                    '<td class="ga-num"><strong>' + esc(fmtMoney(it.precio)) + '</strong>' + (ahorro > 0 ? '<div style="font-size:11px;color:#0f766e;">Ahorro ' + esc(fmtMoney(ahorro)) + '</div>' : '') + '</td>' +
                    '<td><div class="ga-actions-2col">' +
                      '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-edit-item="' + esc(it.id) + '">Editar</button>' +
                      '<button type="button" class="ga-btn ga-btn--sm ga-btn--danger" data-ga-del-item="' + esc(it.id) + '">Eliminar</button>' +
                    '</div></td>' +
                  '</tr>'
                );
              }).join('') +
              '</tbody></table>') +
        '</div>';
    }

    body.innerHTML =
      '<div class="ga-wrap">' +
        '<div class="ga-toolbar">' +
          '<div class="ga-btn-group">' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.cartaTab === 'productos' ? ' is-active' : '') + '" data-ga-ctab="productos">Productos</button>' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.cartaTab === 'combos' ? ' is-active' : '') + '" data-ga-ctab="combos">Combos y Promos</button>' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.cartaTab === 'modificadores' ? ' is-active' : '') + '" data-ga-ctab="modificadores">Modificadores (Leche / Tamaño)</button>' +
          '</div>' +
          '<div class="ga-btn-group">' +
            (items.length === 0 ? '<button type="button" class="ga-btn ga-btn--accent" id="ga-load-starter">✨ Cargar Plantilla Cafetería</button>' : '') +
            (STATE.cartaTab === 'modificadores'
              ? '<button type="button" class="ga-btn ga-btn--primary" id="ga-new-mod">+ Nuevo Grupo</button>'
              : '<button type="button" class="ga-btn ga-btn--primary" id="ga-new-item">+ ' + (STATE.cartaTab === 'combos' ? 'Nuevo Combo' : 'Nuevo Producto') + '</button>') +
          '</div>' +
        '</div>' +
        (STATE.cartaTab !== 'modificadores'
          ? '<input id="ga-carta-search" type="search" class="ga-input" style="max-width:360px;" placeholder="Buscar en la carta..." value="' + esc(STATE.cartaSearch) + '">'
          : '') +
        contentHtml +
      '</div>';

    body.querySelectorAll('[data-ga-ctab]').forEach(function (b) {
      b.addEventListener('click', function () {
        STATE.cartaTab = b.getAttribute('data-ga-ctab');
        renderCartaCombosView(body);
      });
    });

    var csInp = body.querySelector('#ga-carta-search');
    if (csInp) {
      csInp.addEventListener('input', function () {
        STATE.cartaSearch = csInp.value;
        renderCartaCombosView(body);
        var nx = body.querySelector('#ga-carta-search');
        if (nx) {
          nx.focus();
          try { nx.setSelectionRange(nx.value.length, nx.value.length); } catch (_e) {}
        }
      });
    }

    var stBtn = body.querySelector('#ga-load-starter');
    if (stBtn) stBtn.addEventListener('click', function () { runAction({ action: 'load_cafeteria_template' }); });

    var newItemBtn = body.querySelector('#ga-new-item');
    if (newItemBtn) newItemBtn.addEventListener('click', function () { openCartaItemModal(null, STATE.cartaTab === 'combos'); });

    var newModBtn = body.querySelector('#ga-new-mod');
    if (newModBtn) newModBtn.addEventListener('click', function () { openModificadorModal(null); });

    body.querySelectorAll('[data-ga-edit-item]').forEach(function (b) {
      b.addEventListener('click', function () {
        var it = items.find(function (x) { return x.id === b.getAttribute('data-ga-edit-item'); });
        if (it) openCartaItemModal(it, Boolean(it.esCombo));
      });
    });
    body.querySelectorAll('[data-ga-del-item]').forEach(function (b) {
      b.addEventListener('click', function () {
        runAction({ action: 'delete_carta_item', id: b.getAttribute('data-ga-del-item') });
      });
    });
    body.querySelectorAll('[data-ga-edit-mod]').forEach(function (b) {
      b.addEventListener('click', function () {
        var m = mods.find(function (x) { return x.id === b.getAttribute('data-ga-edit-mod'); });
        if (m) openModificadorModal(m);
      });
    });
    body.querySelectorAll('[data-ga-del-mod]').forEach(function (b) {
      b.addEventListener('click', function () {
        runAction({ action: 'delete_modificador', id: b.getAttribute('data-ga-del-mod') });
      });
    });
  }

  function openCartaItemModal(item, isCombo) {
    var cats = STATE.db.categorias || [];
    var mods = STATE.db.modificadores || [];
    var curMods = (item && item.modificadorIds) || [];
    openBrandedModal({
      title: (item ? 'Editar ' : 'Nuevo ') + (isCombo ? 'Combo / Promo' : 'Producto de Carta'),
      confirmLabel: 'Guardar',
      maxWidth: '540px',
      bodyHtml:
        '<div style="display:grid;grid-template-columns:120px 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Código</label>' +
            '<input id="ga-ci-cod" type="text" class="ga-input" style="width:100%;" value="' + esc((item && item.codigo) || '') + '" placeholder="Auto"></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre *</label>' +
            '<input id="ga-ci-nom" type="text" class="ga-input" style="width:100%;" value="' + esc((item && item.nombre) || '') + '" placeholder="Ej: Café con Leche + 2 Medialunas"></div>' +
        '</div>' +
        (isCombo
          ? '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Detalle del Combo</label>' +
              '<input id="ga-ci-det" type="text" class="ga-input" style="width:100%;" value="' + esc((item && item.comboDetalle) || '') + '" placeholder="Ej: 1 Café c/ Leche + 2 Medialunas"></div>'
          : '') +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Categoría</label>' +
            '<select id="ga-ci-cat" class="ga-select" style="width:100%;">' +
              cats.map(function (c) {
                var sel = item ? item.categoriaId === c.id : isCombo && c.id === 'cat_combos';
                return '<option value="' + esc(c.id) + '"' + (sel ? ' selected' : '') + '>' + esc(c.nombre) + '</option>';
              }).join('') +
            '</select></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Estación</label>' +
            '<select id="ga-ci-est" class="ga-select" style="width:100%;">' +
              '<option value="barra"' + (!item || item.estacion !== 'cocina' ? ' selected' : '') + '>Barra / Cafetería</option>' +
              '<option value="cocina"' + (item && item.estacion === 'cocina' ? ' selected' : '') + '>Cocina</option>' +
            '</select></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">' + (isCombo ? 'Precio Combo ($)*' : 'Precio Venta ($)*') + '</label>' +
            '<input id="ga-ci-precio" type="text" inputmode="decimal" data-money-live="1" class="ga-input ga-num" style="width:100%;" value="' + esc(item ? fmtThousands(item.precio) : '') + '" placeholder="4.500"></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">' + (isCombo ? 'Precio Regular ($)' : 'Mostrar en Carta QR') + '</label>' +
            (isCombo
              ? '<input id="ga-ci-lista" type="text" inputmode="decimal" data-money-live="1" class="ga-input ga-num" style="width:100%;" value="' + esc(item ? fmtThousands(item.precioLista) : '') + '" placeholder="5.400">'
              : '<label style="display:flex;align-items:center;gap:8px;height:38px;font-size:13px;"><input id="ga-ci-qr" type="checkbox"' + (!item || item.disponibleCartaQr !== false ? ' checked' : '') + '> Visible en Carta QR</label>') +
          '</div>' +
        '</div>' +
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Descripción breve (Carta QR)</label>' +
          '<input id="ga-ci-desc" type="text" class="ga-input" style="width:100%;" value="' + esc((item && item.descripcion) || '') + '"></div>' +
        (mods.length > 0
          ? '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:6px;">Modificadores habilitados</label>' +
              '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
                mods.map(function (m) {
                  return '<label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;"><input type="checkbox" class="ga-ci-mod" value="' + esc(m.id) + '"' + (curMods.indexOf(m.id) !== -1 ? ' checked' : '') + '> ' + esc(m.nombre) + '</label>';
                }).join('') +
              '</div></div>'
          : ''),
      onConfirm: async function (modal) {
        var nombre = modal.querySelector('#ga-ci-nom').value.trim();
        if (!nombre) {
          showToastMsg('Ingresá el nombre del ítem.', true);
          return false;
        }
        var modIds = [];
        modal.querySelectorAll('.ga-ci-mod:checked').forEach(function (c) { modIds.push(c.value); });
        var precio = parseMoneyInput(modal.querySelector('#ga-ci-precio').value);
        var listaEl = modal.querySelector('#ga-ci-lista');
        var qrEl = modal.querySelector('#ga-ci-qr');
        await runAction({
          action: 'save_carta_item',
          id: item ? item.id : '',
          codigo: modal.querySelector('#ga-ci-cod').value.trim(),
          nombre: nombre,
          descripcion: modal.querySelector('#ga-ci-desc').value.trim(),
          categoriaId: modal.querySelector('#ga-ci-cat').value,
          estacion: modal.querySelector('#ga-ci-est').value,
          esCombo: isCombo,
          comboDetalle: isCombo ? modal.querySelector('#ga-ci-det').value.trim() : '',
          precio: precio,
          precioLista: listaEl ? parseMoneyInput(listaEl.value) || precio : precio,
          modificadorIds: modIds,
          disponibleCartaQr: qrEl ? qrEl.checked : true
        });
      }
    });
  }

  function openModificadorModal(mod) {
    var lines = mod
      ? (mod.opciones || []).map(function (o) { return o.nombre + (o.precioExtra > 0 ? ' | ' + Math.round(o.precioExtra) : ''); }).join('\n')
      : 'Leche Entera\nLeche Descremada\nLeche de Almendras | 700';
    openBrandedModal({
      title: mod ? 'Editar Modificador' : 'Nuevo Grupo de Modificadores',
      confirmLabel: 'Guardar Grupo',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre del Grupo *</label>' +
          '<input id="ga-mg-nom" type="text" class="ga-input" style="width:100%;" value="' + esc((mod && mod.nombre) || '') + '" placeholder="Ej: Tipo de Leche"></div>' +
        '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input id="ga-mg-mult" type="checkbox"' + (mod && mod.multiple ? ' checked' : '') + '> Permitir elegir varias opciones</label>' +
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Opciones (una por renglón · opcional "| precio extra")</label>' +
          '<textarea id="ga-mg-opts" class="ga-textarea" rows="5">' + esc(lines) + '</textarea></div>',
      onConfirm: async function (modal) {
        var nombre = modal.querySelector('#ga-mg-nom').value.trim();
        var rawLines = modal.querySelector('#ga-mg-opts').value.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
        var opciones = rawLines.map(function (l) {
          var parts = l.split('|');
          return { nombre: parts[0].trim(), precioExtra: parts[1] ? parseMoneyInput(parts[1]) : 0 };
        }).filter(function (o) { return o.nombre; });
        if (!nombre || opciones.length === 0) {
          showToastMsg('Completá nombre y al menos una opción.', true);
          return false;
        }
        await runAction({
          action: 'save_modificador',
          id: mod ? mod.id : '',
          nombre: nombre,
          multiple: modal.querySelector('#ga-mg-mult').checked,
          opciones: opciones
        });
      }
    });
  }

  // ---------- VISTA 3: COMANDAS BARRA / COCINA (KDS) ----------
  function renderComandasView(body) {
    var db = STATE.db;
    var openOrders = (db.ordenes || []).filter(function (o) {
      return o.estado === 'abierta' || o.estado === 'cuenta_pedida';
    });
    var cards = [];
    openOrders.forEach(function (o) {
      var pendItems = (o.items || []).filter(function (it) {
        var estMatch = STATE.kdsStation === 'ALL' || it.estacion === STATE.kdsStation;
        return estMatch && it.comandaEstado !== 'entregado';
      });
      if (pendItems.length > 0) cards.push({ order: o, items: pendItems });
    });

    body.innerHTML =
      '<div class="ga-wrap">' +
        '<div class="ga-toolbar">' +
          '<div class="ga-btn-group">' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.kdsStation === 'ALL' ? ' is-active' : '') + '" data-ga-kds="ALL">Todas las Estaciones</button>' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.kdsStation === 'barra' ? ' is-active' : '') + '" data-ga-kds="barra">☕ Barra / Cafetería</button>' +
            '<button type="button" class="ga-btn ga-btn--outline' + (STATE.kdsStation === 'cocina' ? ' is-active' : '') + '" data-ga-kds="cocina">🍽️ Cocina</button>' +
          '</div>' +
          '<button type="button" class="ga-btn ga-btn--primary" id="ga-kds-refresh">🔄 Actualizar</button>' +
        '</div>' +
        (cards.length === 0
          ? '<div class="ga-panel" style="text-align:center;padding:30px;color:var(--text-secondary,#64748b);">No hay comandas pendientes de preparación.</div>'
          : '<div class="ga-kds-grid">' +
              cards.map(function (c) {
                var o = c.order;
                return (
                  '<div class="ga-panel" style="border-top:4px solid #f59e0b;">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                      '<strong>' + esc(o.mesaNombre) + ' · ' + esc(o.numero) + '</strong>' +
                      '<span style="font-size:12px;color:#64748b;">' + esc(formatElapsed(o.abiertaAt)) + '</span>' +
                    '</div>' +
                    '<div style="display:grid;gap:8px;">' +
                      c.items.map(function (it) {
                        var nextEst = it.comandaEstado === 'pendiente' ? 'preparando' : it.comandaEstado === 'preparando' ? 'listo' : 'entregado';
                        var nextLbl = it.comandaEstado === 'pendiente' ? 'Preparar' : it.comandaEstado === 'preparando' ? 'Listo' : 'Entregar';
                        var modsTxt = (it.modificadores || []).map(function (m) { return m.opcionNombre; }).join(', ');
                        return (
                          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 9px;background:#f8fafc;border-radius:9px;">' +
                            '<div><strong>' + esc(it.cantidad) + 'x ' + esc(it.nombre) + '</strong>' +
                              (modsTxt ? '<div style="font-size:11px;color:#0f766e;">' + esc(modsTxt) + '</div>' : '') +
                              (it.nota ? '<div style="font-size:11px;color:#b45309;">' + esc(it.nota) + '</div>' : '') +
                            '</div>' +
                            '<button type="button" class="ga-btn ga-btn--sm ga-btn--accent" data-ga-kds-step="' + esc(o.id) + '" data-uid="' + esc(it.uid) + '" data-next="' + esc(nextEst) + '">' + nextLbl + '</button>' +
                          '</div>'
                        );
                      }).join('') +
                    '</div>' +
                    '<div class="ga-actions-2col">' +
                      '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-kds-print="' + esc(o.id) + '">🖨️ Imprimir</button>' +
                      '<button type="button" class="ga-btn ga-btn--sm ga-btn--primary" data-ga-kds-done="' + esc(o.id) + '">✅ Todo Entregado</button>' +
                    '</div>' +
                  '</div>'
                );
              }).join('') +
            '</div>') +
      '</div>';

    body.querySelectorAll('[data-ga-kds]').forEach(function (b) {
      b.addEventListener('click', function () {
        STATE.kdsStation = b.getAttribute('data-ga-kds');
        renderComandasView(body);
      });
    });
    body.querySelector('#ga-kds-refresh').addEventListener('click', async function () {
      await reloadGastroData(true);
      renderComandasView(body);
    });
    body.querySelectorAll('[data-ga-kds-step]').forEach(function (b) {
      b.addEventListener('click', function () {
        runAction({
          action: 'update_comanda_estado',
          orderId: b.getAttribute('data-ga-kds-step'),
          itemUid: b.getAttribute('data-uid'),
          estado: b.getAttribute('data-next')
        }, { silent: true });
      });
    });
    body.querySelectorAll('[data-ga-kds-done]').forEach(function (b) {
      b.addEventListener('click', function () {
        runAction({
          action: 'update_comanda_estado',
          orderId: b.getAttribute('data-ga-kds-done'),
          itemUid: 'ALL',
          estacion: STATE.kdsStation === 'ALL' ? '' : STATE.kdsStation,
          estado: 'entregado'
        });
      });
    });
    body.querySelectorAll('[data-ga-kds-print]').forEach(function (b) {
      b.addEventListener('click', function () {
        var o = openOrders.find(function (x) { return x.id === b.getAttribute('data-ga-kds-print'); });
        if (o) printThermalTicket(o, 'comanda');
      });
    });
  }

  // ---------- VISTA 4: MOZOS, CAJEROS Y TURNOS ----------
  function renderMozosView(body) {
    var db = STATE.db;
    var personal = db.personal || [];
    var fecha = STATE.mozosFecha || todayIso();
    var paidDay = (db.ordenes || []).filter(function (o) {
      return o.estado === 'cobrada' && String(o.cerradaAt || o.abiertaAt || '').slice(0, 10) === fecha;
    });

    body.innerHTML =
      '<div class="ga-wrap">' +
        '<div class="ga-toolbar">' +
          '<div class="ga-btn-group">' +
            '<label style="font-size:12.5px;font-weight:700;">Fecha:</label>' +
            '<input id="ga-moz-fecha" type="date" class="ga-input" value="' + esc(fecha) + '">' +
          '</div>' +
          '<button type="button" class="ga-btn ga-btn--primary" id="ga-new-pers">+ Nuevo Mozo / Cajero</button>' +
        '</div>' +
        '<div class="ga-panel" style="overflow-x:auto;">' +
          '<table class="ga-table"><thead><tr>' +
            '<th>Nombre</th><th>Rol</th><th class="ga-num">Tickets (' + esc(fecha) + ')</th><th class="ga-num">Facturado</th><th class="ga-num">Comisión %</th><th style="width:170px;">Acciones</th>' +
          '</tr></thead><tbody>' +
          personal.map(function (p) {
            var myOrders = paidDay.filter(function (o) { return o.mozoId === p.id || o.mozoNombre === p.nombre; });
            var sumTot = myOrders.reduce(function (a, o) { return a + (Number(o.total) || 0); }, 0);
            var comi = Math.round((sumTot * (Number(p.comisionPct) || 0)) / 100);
            return (
              '<tr>' +
                '<td><strong>' + esc(p.nombre) + '</strong></td>' +
                '<td>' + esc(p.rol) + '</td>' +
                '<td class="ga-num">' + esc(myOrders.length) + '</td>' +
                '<td class="ga-num"><strong>' + esc(fmtMoney(sumTot)) + '</strong></td>' +
                '<td class="ga-num">' + esc(p.comisionPct || 0) + '%' + (comi > 0 ? ' (' + esc(fmtMoney(comi)) + ')' : '') + '</td>' +
                '<td><div class="ga-actions-2col">' +
                  '<button type="button" class="ga-btn ga-btn--sm ga-btn--outline" data-ga-edit-p="' + esc(p.id) + '">Editar</button>' +
                  '<button type="button" class="ga-btn ga-btn--sm ga-btn--danger" data-ga-del-p="' + esc(p.id) + '">Eliminar</button>' +
                '</div></td>' +
              '</tr>'
            );
          }).join('') +
          '</tbody></table>' +
        '</div>' +
      '</div>';

    body.querySelector('#ga-moz-fecha').addEventListener('change', function (ev) {
      STATE.mozosFecha = ev.target.value || todayIso();
      renderMozosView(body);
    });
    body.querySelector('#ga-new-pers').addEventListener('click', function () { openPersonalModal(null); });
    body.querySelectorAll('[data-ga-edit-p]').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = personal.find(function (x) { return x.id === b.getAttribute('data-ga-edit-p'); });
        if (p) openPersonalModal(p);
      });
    });
    body.querySelectorAll('[data-ga-del-p]').forEach(function (b) {
      b.addEventListener('click', function () {
        runAction({ action: 'delete_personal', id: b.getAttribute('data-ga-del-p') });
      });
    });
  }

  function openPersonalModal(pers) {
    openBrandedModal({
      title: pers ? 'Editar Integrante' : 'Nuevo Mozo / Cajero',
      confirmLabel: 'Guardar',
      bodyHtml:
        '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre *</label>' +
          '<input id="ga-p-nom" type="text" class="ga-input" style="width:100%;" value="' + esc((pers && pers.nombre) || '') + '" placeholder="Ej: Lucas"></div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Rol</label>' +
            '<select id="ga-p-rol" class="ga-select" style="width:100%;">' +
              ['Mozo', 'Cajero', 'Barista', 'Encargado'].map(function (r) {
                return '<option value="' + r + '"' + (pers && pers.rol === r ? ' selected' : '') + '>' + r + '</option>';
              }).join('') +
            '</select></div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Comisión (%)</label>' +
            '<input id="ga-p-com" type="number" min="0" max="50" step="0.5" class="ga-input ga-num" style="width:100%;" value="' + esc((pers && pers.comisionPct) || 0) + '"></div>' +
        '</div>',
      onConfirm: async function (modal) {
        var nombre = modal.querySelector('#ga-p-nom').value.trim();
        if (!nombre) {
          showToastMsg('Ingresá el nombre.', true);
          return false;
        }
        await runAction({
          action: 'save_personal',
          id: pers ? pers.id : '',
          nombre: nombre,
          rol: modal.querySelector('#ga-p-rol').value,
          comisionPct: Number(modal.querySelector('#ga-p-com').value) || 0
        });
      }
    });
  }

  // ---------- VISTA 5: CONFIGURACIÓN Y CARTA DIGITAL QR ----------
  function renderConfigView(body) {
    var cfg = STATE.db.config || {};
    var cartaUrl = getPublicCartaUrl();
    var qrImgUrl =
      'https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=8&data=' +
      encodeURIComponent(cartaUrl);

    body.innerHTML =
      '<div class="ga-wrap" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start;">' +
        '<form id="ga-cfg-form" class="ga-panel">' +
          '<strong style="font-size:15px;">Parámetros del Local</strong>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Nombre del Local</label>' +
              '<input name="nombreLocal" class="ga-input" style="width:100%;" value="' + esc(cfg.nombreLocal || '') + '"></div>' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Rubro</label>' +
              '<input name="rubro" class="ga-input" style="width:100%;" value="' + esc(cfg.rubro || '') + '"></div>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Modo Operativo</label>' +
              '<select name="modoOperacion" class="ga-select" style="width:100%;">' +
                '<option value="caja_central"' + (cfg.modoOperacion !== 'mozos_movil' ? ' selected' : '') + '>Todo desde PC de Caja</option>' +
                '<option value="mozos_movil"' + (cfg.modoOperacion === 'mozos_movil' ? ' selected' : '') + '>Mozos desde Celular / Tablet</option>' +
              '</select></div>' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">WhatsApp Pedidos</label>' +
              '<input name="whatsapp" class="ga-input" style="width:100%;" value="' + esc(cfg.whatsapp || '') + '" placeholder="54911..."></div>' +
          '</div>' +
          '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Sectores de Mesas (separados por coma)</label>' +
            '<input name="sectores" class="ga-input" style="width:100%;" value="' + esc((cfg.sectores || []).join(', ')) + '"></div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Dirección</label>' +
              '<input name="direccion" class="ga-input" style="width:100%;" value="' + esc(cfg.direccion || '') + '"></div>' +
            '<div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Horario</label>' +
              '<input name="horario" class="ga-input" style="width:100%;" value="' + esc(cfg.horario || '') + '"></div>' +
          '</div>' +
          '<div style="display:grid;gap:6px;font-size:13px;">' +
            '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" name="activarComandas"' + (cfg.activarComandas ? ' checked' : '') + '> Enviar comandas automáticas a pantalla Barra/Cocina</label>' +
            '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" name="activarCartaQr"' + (cfg.activarCartaQr !== false ? ' checked' : '') + '> Habilitar Carta Digital QR pública</label>' +
            '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" name="permitirPedidoWhatsapp"' + (cfg.permitirPedidoWhatsapp !== false ? ' checked' : '') + '> Permitir pedido/consulta por WhatsApp desde la Carta QR</label>' +
          '</div>' +
          '<button type="submit" class="ga-btn ga-btn--primary" style="width:100%;">💾 Guardar Configuración</button>' +
        '</form>' +

        '<div class="ga-panel" style="text-align:center;">' +
          '<strong style="font-size:15px;">Carta Digital QR para Mesas</strong>' +
          '<div style="display:flex;justify-content:center;padding:8px 0;">' +
            '<img src="' + esc(qrImgUrl) + '" alt="QR Carta Digital" width="210" height="210" style="border-radius:12px;border:1px solid #cbd5e1;background:#fff;padding:6px;">' +
          '</div>' +
          '<input type="text" readonly class="ga-input" value="' + esc(cartaUrl) + '" onclick="this.select()" style="text-align:center;font-weight:700;color:#0f766e;">' +
          '<div class="ga-actions-2col">' +
            '<a class="ga-btn ga-btn--accent" href="' + esc(cartaUrl) + '" target="_blank" rel="noopener noreferrer">Abrir Carta QR ↗</a>' +
            '<button type="button" class="ga-btn ga-btn--outline" id="ga-print-qr">🖨️ Imprimir QR Mesa</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    body.querySelector('#ga-cfg-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var fd = new FormData(ev.target);
      runAction({
        action: 'save_config',
        config: {
          nombreLocal: String(fd.get('nombreLocal') || '').trim(),
          rubro: String(fd.get('rubro') || '').trim(),
          modoOperacion: String(fd.get('modoOperacion') || 'caja_central'),
          whatsapp: String(fd.get('whatsapp') || '').replace(/\D/g, ''),
          direccion: String(fd.get('direccion') || '').trim(),
          horario: String(fd.get('horario') || '').trim(),
          sectores: String(fd.get('sectores') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
          activarComandas: Boolean(fd.get('activarComandas')),
          activarCartaQr: Boolean(fd.get('activarCartaQr')),
          permitirPedidoWhatsapp: Boolean(fd.get('permitirPedidoWhatsapp'))
        }
      });
    });

    body.querySelector('#ga-print-qr').addEventListener('click', function () {
      var w = window.open('', '_blank', 'width=460,height=640');
      if (!w) return;
      w.document.write(
        '<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8"><title>QR Carta Digital</title>' +
        '<style>body{font-family:system-ui,sans-serif;text-align:center;padding:30px;color:#112D3A;}.box{border:3px solid #112D3A;border-radius:20px;padding:28px;max-width:320px;margin:0 auto;}h1{margin:0 0 6px;font-size:22px;}p{margin:6px 0;font-size:14px;color:#475569;}</style></head><body>' +
        '<div class="box"><h1>' + esc(cfg.nombreLocal || 'Nuestra Carta') + '</h1><p>Escaneá el código QR para ver la carta y combos</p>' +
        '<img src="' + esc(qrImgUrl) + '" width="230" height="230" style="margin:14px 0;"><p style="font-size:12px;word-break:break-all;">' + esc(cartaUrl) + '</p></div>' +
        '<script>window.onload=function(){setTimeout(function(){window.print();},250);};<\/script></body></html>'
      );
      w.document.close();
    });
  }

  function renderActiveView() {
    var body = document.getElementById('ga-detail-body');
    if (!body || !STATE.db) return;
    if (STATE.view === 'mesas') renderMesasView(body);
    else if (STATE.view === 'carta_combos') renderCartaCombosView(body);
    else if (STATE.view === 'comandas') renderComandasView(body);
    else if (STATE.view === 'mozos') renderMozosView(body);
    else if (STATE.view === 'config') renderConfigView(body);
  }

  async function openGastroView(viewKey) {
    var secs = ensureSections();
    if (!secs) return;
    stopKdsTimer();
    hideAllErpSections();
    STATE.view = viewKey || 'menu';
    if (STATE.view !== 'menu' && !isSubAllowed(STATE.view)) STATE.view = 'menu';

    var backTopBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backTopBtn) {
      backTopBtn.hidden = false;
      backTopBtn.textContent = '← Atrás';
    }
    var meta = SUBMODULES.find(function (s) { return s.key === STATE.view; });
    var topInd = document.getElementById('topbar-caja-indicator');
    if (topInd) {
      topInd.hidden = false;
      topInd.textContent = STATE.view === 'menu' ? 'Gastronomía' : 'Gastronomía · ' + (meta ? meta.label : '');
    }

    if (STATE.view === 'menu') {
      renderSubmodulesMenu();
      secs.menuSec.hidden = false;
      secs.detailSec.hidden = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    var bc = document.getElementById('ga-breadcrumb');
    if (bc) bc.textContent = meta ? meta.label : '';
    secs.menuSec.hidden = true;
    secs.detailSec.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });

    var body = document.getElementById('ga-detail-body');
    if (!STATE.db && body) {
      body.innerHTML = '<div class="ga-panel" style="text-align:center;padding:24px;">Cargando módulo Gastronomía...</div>';
    }
    await reloadGastroData(Boolean(STATE.db));
    renderActiveView();

    if (STATE.view === 'comandas') {
      STATE.kdsTimer = setInterval(async function () {
        var det = document.getElementById('sec-gastronomia-detail');
        if (!det || det.hidden || STATE.view !== 'comandas') {
          stopKdsTimer();
          return;
        }
        await reloadGastroData(true);
        renderComandasView(document.getElementById('ga-detail-body'));
      }, 15000);
    }
  }

  function bindHomeCardEvents(card) {
    if (!card || card.__msBound) return;
    card.__msBound = true;
    card.addEventListener('click', function () {
      openGastroView('menu');
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openGastroView('menu');
      }
    });
  }

  function syncHomeCard() {
    bindGlobalNavIntegration();
    var allowed = isGastroAllowed();
    var grid = document.querySelector('#sec-inicio .modules-grid');
    var existing = document.getElementById('ms-gastronomia-home-card');
    if (allowed && grid && !existing) {
      var card = document.createElement('article');
      card.id = 'ms-gastronomia-home-card';
      card.className = 'module-card';
      card.setAttribute('data-module-key', 'gastronomia');
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.innerHTML =
        '<div class="module-icon" aria-hidden="true">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M18 8h1a4 4 0 0 1 0 8h-1"></path>' +
            '<path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path>' +
            '<line x1="6" y1="1" x2="6" y2="4"></line>' +
            '<line x1="10" y1="1" x2="10" y2="4"></line>' +
            '<line x1="14" y1="1" x2="14" y2="4"></line>' +
          '</svg>' +
        '</div>' +
        '<h3>Gastronomía</h3>';
      bindHomeCardEvents(card);
      var tailAnchor =
        grid.querySelector('[data-module-key="perfil"]') ||
        grid.querySelector('[data-module-key="ayuda"]') ||
        document.getElementById('card-inicio-crm') ||
        grid.querySelector('[data-module-key="crm"]');
      if (tailAnchor && tailAnchor.parentNode === grid) {
        grid.insertBefore(card, tailAnchor);
      } else {
        grid.appendChild(card);
      }
    } else if (existing) {
      bindHomeCardEvents(existing);
      existing.hidden = !allowed;
      existing.style.display = allowed ? '' : 'none';
      if (allowed && grid && existing.parentNode === grid) {
        var existingAnchor =
          grid.querySelector('[data-module-key="perfil"]') ||
          grid.querySelector('[data-module-key="ayuda"]') ||
          document.getElementById('card-inicio-crm') ||
          grid.querySelector('[data-module-key="crm"]');
        if (
          existingAnchor &&
          existingAnchor.parentNode === grid &&
          Boolean(existingAnchor.compareDocumentPosition(existing) & Node.DOCUMENT_POSITION_FOLLOWING)
        ) {
          grid.insertBefore(existing, existingAnchor);
        }
      }
    }
    if (allowed && window.__MS_PENDING_HOME_CARD__ === 'ms-gastronomia-home-card') {
      window.__MS_PENDING_HOME_CARD__ = '';
      openGastroView('menu');
    }
  }

  window.__MS_GASTRONOMIA_OPEN__ = openGastroView;

  syncHomeCard();
  setInterval(syncHomeCard, 1200);
  document.addEventListener('DOMContentLoaded', syncHomeCard);
  window.addEventListener('pageshow', syncHomeCard);
})();
