/* ==========================================================================
   SUBMÓDULO CARRITO WEB · MERCADO LIBRE (STOCK, PRECIOS Y PEDIDOS)
   Integración multi-tenant OAuth 2.0 + PKCE + Webhooks · MiniSistema ERP
   ========================================================================== */
(function () {
  'use strict';

  var ML_STATE = {
    loading: false,
    loaded: false,
    tab: 'links', // 'links' | 'publish' | 'orders' | 'config'
    platformConfigured: false,
    redirectUri: 'https://www.minisistema.com.ar/api/mercadolibre/callback',
    webhookUrl: 'https://www.minisistema.com.ar/api/webhooks/mercadolibre',
    config: null,
    links: [],
    orders: [],
    summary: {
      totalLinks: 0,
      matchedLinks: 0,
      unmatchedLinks: 0,
      totalOrders: 0,
      deductedOrders: 0
    },
    search: '',
    filterStatus: 'all', // 'all' | 'matched' | 'unmatched' | 'error'
    bannerMsg: '',
    bannerIsError: false,
    pub: {
      loaded: false,
      loading: false,
      q: '',
      rubroId: 0,
      marcaId: 0,
      proveedorId: 0,
      minStock: 1,
      minPrice: 0,
      onlyUnpublished: true,
      onlyWithGtin: false,
      onlyWithImage: false,
      page: 1,
      pageSize: 25,
      total: 0,
      totalPages: 1,
      items: [],
      facets: { rubros: [], marcas: [], proveedores: [] },
      selectedMap: {}
    }
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtArs(num) {
    var n = Number(num);
    if (!Number.isFinite(n)) return '—';
    return '$ ' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  var DEFAULT_ML_TIERS = [
    { maxPrice: 14999, fee: 1330 },
    { maxPrice: 23999, fee: 2740 },
    { maxPrice: 32999, fee: 3320 }
  ];

  function fmtNum(num) {
    var n = Number(num);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  }

  function fmtMoneyInputAr(num) {
    var n = Number(num);
    if (!Number.isFinite(n) || n <= 0) return '0';
    var hasDec = Math.abs(n - Math.round(n)) > 0.001;
    return n.toLocaleString('es-AR', {
      minimumFractionDigits: hasDec ? 2 : 0,
      maximumFractionDigits: hasDec ? 2 : 0
    });
  }

  function formatLiveMoneyAr(raw) {
    var s = String(raw == null ? '' : raw).replace(/[^0-9,]/g, '');
    if (!s) return '';
    var parts = s.split(',');
    var intPart = (parts[0] || '').replace(/^0+(?=\d)/, '');
    if (!intPart && parts.length > 1) intPart = '0';
    var withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    if (parts.length > 1) {
      return withDots + ',' + parts.slice(1).join('').slice(0, 2);
    }
    return withDots;
  }

  function parseMoneyAr(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return 0;
    var cleaned = s.replace(/\./g, '').replace(',', '.').replace(/[^0-9.-]/g, '');
    var n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  function getRuleTiers(rule) {
    var raw = rule && Array.isArray(rule.mlFixedFeeTiers) && rule.mlFixedFeeTiers.length > 0
      ? rule.mlFixedFeeTiers
      : DEFAULT_ML_TIERS;
    var out = [];
    for (var i = 0; i < 3; i++) {
      var src = raw[i] || DEFAULT_ML_TIERS[i];
      out.push({
        maxPrice: Math.max(0, Number(src && src.maxPrice) || DEFAULT_ML_TIERS[i].maxPrice),
        fee: Math.max(0, Number(src && src.fee) || 0)
      });
    }
    return out;
  }

  function computeMlPricePreview(base, rule) {
    var b = Number(base);
    if (!Number.isFinite(b) || b <= 0) return 0;
    var pct = Number(rule.markupPct || 0);
    var mult = 1 + pct / 100;
    var extraFixed = Math.max(0, Number(rule.extraFixedFee || 0));
    var useTiers = Boolean(rule.useMlFixedFeeTiers);
    var freeShip = Math.max(0, Number(rule.freeShippingOffset || 0));
    var raw = (b + extraFixed) * mult;

    if (useTiers && Array.isArray(rule.mlFixedFeeTiers) && rule.mlFixedFeeTiers.length > 0) {
      var sorted = rule.mlFixedFeeTiers
        .filter(function (t) { return Number(t.maxPrice) > 0; })
        .slice()
        .sort(function (a, c) { return Number(a.maxPrice) - Number(c.maxPrice); });
      if (sorted.length > 0) {
        var matched = null;
        for (var i = 0; i < sorted.length; i++) {
          var cand = (b + extraFixed + Math.max(0, Number(sorted[i].fee || 0))) * mult;
          if (cand <= Number(sorted[i].maxPrice)) {
            matched = cand;
            break;
          }
        }
        if (matched !== null) {
          raw = matched;
        } else {
          var lastMax = Number(sorted[sorted.length - 1].maxPrice);
          raw = Math.max(lastMax + 1, (b + extraFixed + freeShip) * mult);
        }
      }
    }

    var step = Number(rule.roundingStep || 0);
    if (step >= 1) {
      return Math.max(step, Math.round(raw / step) * step);
    }
    return Math.round(raw * 100) / 100;
  }

  function fmtDateAr(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('es-AR', {
      timeZone: 'America/Argentina/Cordoba',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  }

  function getApiBase() {
    var base = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.apiBase) || '/sistema/api';
    return String(base).replace(/\/+$/, '');
  }

  async function apiMl(method, bodyOrQuery) {
    var url = getApiBase() + '/mercadolibre.php';
    var opts = {
      method: method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }
    };
    if (method === 'GET' && bodyOrQuery) {
      url += '?' + new URLSearchParams(bodyOrQuery).toString();
      delete opts.headers['Content-Type'];
    } else if (method === 'POST') {
      opts.body = JSON.stringify(bodyOrQuery || {});
    }
    var res = await fetch(url, opts);
    return res.json().catch(function () {
      return { ok: false, message: 'Respuesta inválida del servidor.' };
    });
  }

  function setBanner(msg, isError) {
    ML_STATE.bannerMsg = String(msg || '');
    ML_STATE.bannerIsError = Boolean(isError);
    var wasSearchFocused = document.activeElement && document.activeElement.id === 'ml-pub-q';
    var selPos = wasSearchFocused ? (document.activeElement.selectionStart || 0) : 0;
    renderMlModule();
    if (wasSearchFocused) {
      var nextQ = document.getElementById('ml-pub-q');
      if (nextQ) {
        nextQ.focus();
        try { nextQ.setSelectionRange(selPos, selPos); } catch (_e) {}
      }
    }
  }

  async function loadMlStatus(silent) {
    if (!silent) {
      ML_STATE.loading = true;
      renderMlModule();
    }
    var res = await apiMl('GET', { action: 'status' });
    ML_STATE.loading = false;
    if (res && res.ok) {
      ML_STATE.loaded = true;
      ML_STATE.platformConfigured = Boolean(res.platformConfigured);
      ML_STATE.redirectUri = res.redirectUri || ML_STATE.redirectUri;
      ML_STATE.webhookUrl = res.webhookUrl || ML_STATE.webhookUrl;
      ML_STATE.config = res.config || null;
      ML_STATE.links = Array.isArray(res.links) ? res.links : [];
      ML_STATE.orders = Array.isArray(res.orders) ? res.orders : [];
      ML_STATE.summary = res.summary || ML_STATE.summary;
    } else {
      ML_STATE.bannerMsg = (res && res.message) || 'No se pudo cargar el estado de Mercado Libre.';
      ML_STATE.bannerIsError = true;
    }
    var wasSearchFocused = document.activeElement && document.activeElement.id === 'ml-pub-q';
    var selPos = wasSearchFocused ? (document.activeElement.selectionStart || 0) : 0;
    renderMlModule();
    if (wasSearchFocused) {
      var nextQ = document.getElementById('ml-pub-q');
      if (nextQ) {
        nextQ.focus();
        try { nextQ.setSelectionRange(selPos, selPos); } catch (_e) {}
      }
    }
  }

  function injectMlStyles() {
    if (document.getElementById('ms-ml-module-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-ml-module-styles';
    st.textContent =
      '.ml-wrap{display:grid;gap:1rem;}' +
      '.ml-card{background:var(--bg-card,#fff);border:1.5px solid var(--border-subtle,#dbe7ec);border-radius:14px;padding:1rem 1.15rem;color:var(--text-primary,#112D3A);box-shadow:0 4px 14px rgba(15,23,42,0.04);}' +
      '.ml-header-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;}' +
      '.ml-actions-row{display:flex;align-items:center;flex-wrap:wrap;gap:0.5rem;}' +
      '.ml-btn{display:inline-flex;align-items:center;justify-content:center;gap:0.4rem;height:38px;padding:0 0.95rem;border-radius:10px;font-weight:800;font-size:0.83rem;cursor:pointer;border:1.5px solid transparent;transition:opacity 0.15s,transform 0.1s;white-space:nowrap;}' +
      '.ml-btn:disabled{opacity:0.55;cursor:not-allowed;}' +
      '.ml-btn--primary{background:var(--gold-main,#56D7A1);color:#112D3A;border-color:var(--gold-main,#56D7A1);}' +
      '.ml-btn--outline{background:var(--ms-primary,#112D3A);color:#ffffff;border-color:var(--ms-primary,#112D3A);}' +
      '.ml-btn--outline:hover:not(:disabled){opacity:0.92;border-color:var(--gold-main,#56D7A1);}' +
      '.ml-btn--danger{background:#fee2e2;color:#991b1b;border-color:#ef4444;}' +
      '.ml-btn--sm{height:32px;padding:0 0.65rem;font-size:0.76rem;border-radius:8px;}' +
      '.ml-pill{display:inline-flex;align-items:center;gap:0.35rem;padding:0.25rem 0.65rem;border-radius:999px;font-size:0.75rem;font-weight:800;}' +
      '.ml-pill--ok{background:rgba(16,185,129,0.14);color:#065f46;border:1px solid rgba(16,185,129,0.35);}' +
      '.ml-pill--warn{background:rgba(245,158,11,0.14);color:#92400e;border:1px solid rgba(245,158,11,0.38);}' +
      '.ml-pill--err{background:rgba(239,68,68,0.12);color:#991b1b;border:1px solid rgba(239,68,68,0.35);}' +
      '.ml-pill--muted{background:rgba(148,163,184,0.14);color:var(--text-secondary,#475569);border:1px solid rgba(148,163,184,0.35);}' +
      '.ml-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0.75rem;}' +
      '@media(max-width:780px){.ml-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}}' +
      '.ml-kpi{background:var(--bg-card,#fff);border:1.5px solid var(--border-subtle,#dbe7ec);border-radius:12px;padding:0.8rem 0.95rem;}' +
      '.ml-kpi-label{font-size:0.72rem;font-weight:800;text-transform:uppercase;color:var(--text-secondary,#64748b);}' +
      '.ml-kpi-val{font-size:1.5rem;font-weight:900;color:var(--text-primary,#112D3A);margin-top:0.15rem;}' +
      '.ml-tabs{display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;}' +
      '.ml-cmd-bar{display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;}' +
      '.ml-cmd-bar .ml-tab,.ml-cmd-bar .ml-btn{height:38px;padding:0 0.8rem;border-radius:10px;font-size:0.81rem;font-weight:800;white-space:nowrap;}' +
      '.ml-tab{height:38px;padding:0 0.85rem;border-radius:10px;border:1.5px solid var(--ms-primary,#112D3A);background:color-mix(in srgb,var(--ms-primary,#112D3A) 85%,#ffffff);color:#ffffff;font-weight:800;font-size:0.81rem;cursor:pointer;white-space:nowrap;}' +
      '.ml-tab.is-active{background:var(--gold-main,#56D7A1);color:#112D3A;border-color:var(--gold-main,#56D7A1);}' +
      '.ml-input,.ml-select{width:100%;height:38px;padding:0 0.75rem;border-radius:10px;border:1.5px solid var(--border-subtle,#cbd5e1);background:#f4f8fa;color:var(--text-primary,#112D3A);font-size:0.86rem;box-sizing:border-box;text-align:left;}' +
      '.ml-input:focus,.ml-select:focus{background:#ffffff;border-color:var(--gold-main,#56D7A1);outline:none;}' +
      '.ml-input--num{text-align:right !important;font-variant-numeric:tabular-nums;}' +
      '.ml-tier-box{border:1.5px solid var(--border-subtle,#dbe7ec);border-radius:12px;padding:0.85rem 1rem;display:grid;gap:0.65rem;background:rgba(148,163,184,0.05);}' +
      '.ml-tier-row{display:grid;grid-template-columns:130px 1fr 1fr;gap:0.65rem;align-items:center;}' +
      '@media(max-width:640px){.ml-tier-row{grid-template-columns:1fr;}}' +
      '.ml-preview-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;padding-top:0.65rem;border-top:1px solid var(--border-subtle,#e2e8f0);}' +
      '.ml-label{display:block;font-size:0.76rem;font-weight:800;color:var(--text-secondary,#334155);margin-bottom:0.28rem;}' +
      '.ml-table{width:100%;border-collapse:collapse;font-size:0.83rem;}' +
      '.ml-table th{text-align:left;padding:0.55rem 0.6rem;border-bottom:2px solid var(--border-subtle,#cbd5e1);font-size:0.74rem;text-transform:uppercase;color:var(--text-secondary,#475569);}' +
      '.ml-table td{padding:0.55rem 0.6rem;border-bottom:1px solid var(--border-subtle,#e2e8f0);vertical-align:middle;}' +
      '.ml-check-row{display:flex;align-items:center;gap:0.55rem;padding:0.55rem 0.75rem;border:1.5px solid var(--border-subtle,#e2e8f0);border-radius:10px;cursor:pointer;font-size:0.84rem;font-weight:700;}' +
      '.ml-check-row input{width:17px;height:17px;cursor:pointer;}' +
      '.ml-modal-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.6);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:1rem;}' +
      '.ml-modal-box{width:100%;max-width:680px;max-height:86vh;background:var(--bg-card,#fff);border-radius:16px;border:1.5px solid var(--border-subtle,#cbd5e1);box-shadow:0 24px 64px rgba(15,23,42,0.34);display:flex;flex-direction:column;overflow:hidden;}' +
      '.ml-modal-hd{display:flex;align-items:center;justify-content:space-between;padding:0.9rem 1.15rem;background:#112D3A;color:#fff;}' +
      '.ml-modal-bd{padding:1rem 1.15rem;overflow-y:auto;display:grid;gap:0.75rem;}' +
      '.ml-modal-ft{display:flex;justify-content:flex-end;gap:0.5rem;padding:0.8rem 1.15rem;border-top:1px solid var(--border-subtle,#e2e8f0);}' +
      '.ml-modal-box--wide{max-width:980px;max-height:90vh;}' +
      '.ml-pub-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:0.65rem;align-items:end;}' +
      '.ml-pub-checks{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.55rem;}' +
      '.ml-pub-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;padding-top:0.65rem;border-top:1px solid var(--border-subtle,#e2e8f0);}' +
      '.ml-pager{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;padding-top:0.65rem;border-top:1px solid var(--border-subtle,#e2e8f0);}' +
      '.ml-pill--info{background:rgba(14,165,233,0.14);color:#0369a1;border:1px solid rgba(14,165,233,0.35);}';
    document.head.appendChild(st);
  }

  function openBrandConfirmModal(title, message, confirmLabel, onConfirm) {
    var existing = document.getElementById('ms-ml-confirm-modal');
    if (existing) existing.remove();
    var ov = document.createElement('div');
    ov.id = 'ms-ml-confirm-modal';
    ov.className = 'ml-modal-backdrop';
    ov.innerHTML =
      '<div class="ml-modal-box" style="max-width:460px;">' +
        '<div class="ml-modal-hd">' +
          '<strong style="font-size:0.95rem;">' + esc(title) + '</strong>' +
          '<button type="button" data-ml-close style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,0.28);background:transparent;color:#fff;cursor:pointer;font-weight:800;">✕</button>' +
        '</div>' +
        '<div class="ml-modal-bd"><p style="margin:0;font-size:0.88rem;line-height:1.45;">' + esc(message) + '</p></div>' +
        '<div class="ml-modal-ft">' +
          '<button type="button" class="ml-btn ml-btn--outline" data-ml-close>Cancelar</button>' +
          '<button type="button" class="ml-btn ml-btn--danger" data-ml-ok>' + esc(confirmLabel) + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    function close() { ov.remove(); }
    ov.querySelectorAll('[data-ml-close]').forEach(function (b) { b.addEventListener('click', close); });
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    ov.querySelector('[data-ml-ok]').addEventListener('click', function () {
      close();
      if (typeof onConfirm === 'function') onConfirm();
    });
  }

  function openLinkArticleModal(linkItem) {
    var existing = document.getElementById('ms-ml-link-modal');
    if (existing) existing.remove();

    var ov = document.createElement('div');
    ov.id = 'ms-ml-link-modal';
    ov.className = 'ml-modal-backdrop';
    ov.innerHTML =
      '<div class="ml-modal-box">' +
        '<div class="ml-modal-hd">' +
          '<strong style="font-size:0.95rem;">Vincular publicación ' + esc(linkItem.mlItemId) + '</strong>' +
          '<button type="button" data-ml-close style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,0.28);background:transparent;color:#fff;cursor:pointer;font-weight:800;">✕</button>' +
        '</div>' +
        '<div class="ml-modal-bd">' +
          '<div style="font-size:0.84rem;font-weight:700;">' + esc(linkItem.mlTitle) + '</div>' +
          '<div style="display:flex;gap:0.5rem;">' +
            '<input type="text" class="ml-input" id="ml-art-search-inp" placeholder="Buscar artículo ERP por código, nombre o código de barras..." value="' + esc(linkItem.mlSku || '') + '">' +
            '<button type="button" class="ml-btn ml-btn--primary" id="ml-art-search-btn">Buscar</button>' +
          '</div>' +
          '<div id="ml-art-search-results" style="display:grid;gap:0.45rem;max-height:340px;overflow-y:auto;"></div>' +
        '</div>' +
        '<div class="ml-modal-ft">' +
          (linkItem.erpArtId
            ? '<button type="button" class="ml-btn ml-btn--danger" id="ml-art-unlink-btn" style="margin-right:auto;">Desvincular</button>'
            : '') +
          '<button type="button" class="ml-btn ml-btn--outline" data-ml-close>Cerrar</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(ov);
    function close() { ov.remove(); }
    ov.querySelectorAll('[data-ml-close]').forEach(function (b) { b.addEventListener('click', close); });
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });

    var inp = ov.querySelector('#ml-art-search-inp');
    var btn = ov.querySelector('#ml-art-search-btn');
    var resWrap = ov.querySelector('#ml-art-search-results');

    async function doSearch() {
      resWrap.innerHTML = '<div style="padding:0.75rem;font-size:0.82rem;opacity:0.7;">Buscando artículos...</div>';
      var r = await apiMl('GET', { action: 'search_articles', q: inp.value || '' });
      var list = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
      if (list.length === 0) {
        resWrap.innerHTML = '<div style="padding:0.75rem;font-size:0.82rem;opacity:0.7;">Sin coincidencias en el catálogo ERP.</div>';
        return;
      }
      resWrap.innerHTML = list
        .map(function (a) {
          return (
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;padding:0.55rem 0.7rem;border:1px solid var(--border-subtle,#e2e8f0);border-radius:10px;">' +
              '<div style="min-width:0;">' +
                '<div style="font-weight:800;font-size:0.82rem;"><code>' + esc(a.c) + '</code> · ' + esc(a.n) + '</div>' +
                '<div style="font-size:0.75rem;opacity:0.78;">Stock ERP: ' + esc(fmtNum(a.sf)) + ' · Precio ML est.: ' + esc(fmtArs(a.mlPricePreview)) + '</div>' +
              '</div>' +
              '<button type="button" class="ml-btn ml-btn--primary ml-btn--sm" data-pick-art="' + esc(a.id) + '">Elegir</button>' +
            '</div>'
          );
        })
        .join('');

      resWrap.querySelectorAll('[data-pick-art]').forEach(function (pickBtn) {
        pickBtn.addEventListener('click', async function () {
          pickBtn.disabled = true;
          var artId = Number(pickBtn.getAttribute('data-pick-art') || 0);
          var saveRes = await apiMl('POST', {
            action: 'link_item',
            linkId: linkItem.id,
            erpArtId: artId
          });
          close();
          if (saveRes && saveRes.ok) {
            setBanner(saveRes.message || 'Artículo vinculado.', false);
            await loadMlStatus(true);
          } else {
            setBanner((saveRes && saveRes.message) || 'No se pudo vincular.', true);
          }
        });
      });
    }

    btn.addEventListener('click', doSearch);
    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        doSearch();
      }
    });

    var unlinkBtn = ov.querySelector('#ml-art-unlink-btn');
    if (unlinkBtn) {
      unlinkBtn.addEventListener('click', async function () {
        unlinkBtn.disabled = true;
        var r = await apiMl('POST', { action: 'link_item', linkId: linkItem.id, erpArtId: 0 });
        close();
        if (r && r.ok) {
          setBanner(r.message || 'Desvinculado.', false);
          await loadMlStatus(true);
        } else {
          setBanner((r && r.message) || 'No se pudo desvincular.', true);
        }
      });
    }

    doSearch();
  }

  function renderLinksTab(cfg) {
    var q = String(ML_STATE.search || '').trim().toLowerCase();
    var filtered = ML_STATE.links.filter(function (l) {
      if (ML_STATE.filterStatus === 'matched' && !l.erpArtId) return false;
      if (ML_STATE.filterStatus === 'unmatched' && l.erpArtId) return false;
      if (ML_STATE.filterStatus === 'error' && l.lastSyncStatus !== 'error') return false;
      if (!q) return true;
      var hay = [l.mlItemId, l.mlTitle, l.mlSku, l.mlBarcode, l.erpCode, l.erpName]
        .join(' ')
        .toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var rowsHtml = filtered
      .map(function (l) {
        var syncPill =
          l.lastSyncStatus === 'ok'
            ? '<span class="ml-pill ml-pill--ok">OK</span>'
            : l.lastSyncStatus === 'error'
              ? '<span class="ml-pill ml-pill--err" title="' + esc(l.lastSyncError || '') + '">Error</span>'
              : '<span class="ml-pill ml-pill--muted">Sin sync</span>';

        return (
          '<tr>' +
            '<td>' +
              '<div style="display:flex;align-items:center;gap:0.55rem;">' +
                (l.mlThumbnail
                  ? '<img src="' + esc(l.mlThumbnail) + '" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:8px;border:1px solid var(--border-subtle,#e2e8f0);flex-shrink:0;">'
                  : '') +
                '<div style="min-width:0;">' +
                  '<div style="font-weight:800;">' + esc(l.mlTitle || l.mlItemId) + '</div>' +
                  '<div style="font-size:0.74rem;opacity:0.8;">' +
                    (l.mlPermalink
                      ? '<a href="' + esc(l.mlPermalink) + '" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline;">' + esc(l.mlItemId) + ' ↗</a>'
                      : '<code>' + esc(l.mlItemId) + '</code>') +
                    ' · ' + esc(l.mlStatus || '—') +
                    (l.mlSku ? ' · SKU: <code>' + esc(l.mlSku) + '</code>' : '') +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</td>' +
            '<td>' +
              (l.erpArtId
                ? '<div style="font-weight:800;"><code>' + esc(l.erpCode) + '</code> · ' + esc(l.erpName) + '</div>'
                : '<span class="ml-pill ml-pill--warn">Sin vincular</span>') +
            '</td>' +
            '<td style="white-space:nowrap;">' +
              (l.erpArtId
                ? '<strong>' + esc(fmtNum(l.erpStock)) + '</strong> → ' + esc(fmtNum(l.mlStock))
                : esc(fmtNum(l.mlStock))) +
            '</td>' +
            '<td style="white-space:nowrap;">' +
              (l.erpArtId
                ? '<strong>' + esc(fmtArs(l.erpTargetMlPrice)) + '</strong><div style="font-size:0.72rem;opacity:0.75;">ML: ' + esc(fmtArs(l.mlPrice)) + '</div>'
                : esc(fmtArs(l.mlPrice))) +
            '</td>' +
            '<td>' +
              syncPill +
              (l.lastSyncError ? '<div style="font-size:0.71rem;color:#b91c1c;margin-top:0.2rem;max-width:180px;">' + esc(l.lastSyncError) + '</div>' : '') +
            '</td>' +
            '<td style="white-space:nowrap;">' +
              '<div class="ml-actions-row">' +
                '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" data-ml-link="' + esc(l.id) + '">Vincular</button>' +
                (l.erpArtId && cfg && cfg.connected
                  ? '<button type="button" class="ml-btn ml-btn--primary ml-btn--sm" data-ml-sync-one="' + esc(l.id) + '">Sincronizar</button>'
                  : '') +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<div class="ml-card" style="display:grid;gap:0.85rem;">' +
        '<div style="display:grid;grid-template-columns:1fr 220px;gap:0.6rem;align-items:center;">' +
          '<input type="text" class="ml-input" id="ml-links-search" value="' + esc(ML_STATE.search) + '" placeholder="Buscar por MLA-ID, título, SKU o código ERP...">' +
          '<select class="ml-select" id="ml-links-filter">' +
            '<option value="all"' + (ML_STATE.filterStatus === 'all' ? ' selected' : '') + '>Todas (' + ML_STATE.links.length + ')</option>' +
            '<option value="matched"' + (ML_STATE.filterStatus === 'matched' ? ' selected' : '') + '>Vinculadas (' + ML_STATE.summary.matchedLinks + ')</option>' +
            '<option value="unmatched"' + (ML_STATE.filterStatus === 'unmatched' ? ' selected' : '') + '>Sin vincular (' + ML_STATE.summary.unmatchedLinks + ')</option>' +
            '<option value="error"' + (ML_STATE.filterStatus === 'error' ? ' selected' : '') + '>Con error</option>' +
          '</select>' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
          '<table class="ml-table">' +
            '<thead><tr>' +
              '<th>Publicación Mercado Libre</th>' +
              '<th>Artículo ERP</th>' +
              '<th>Stock (ERP → ML)</th>' +
              '<th>Precio (Calc. → ML)</th>' +
              '<th>Sync</th>' +
              '<th>Acciones</th>' +
            '</tr></thead>' +
            '<tbody>' +
              (rowsHtml || '<tr><td colspan="6" style="text-align:center;padding:1.4rem;opacity:0.75;">' +
                (cfg && cfg.connected
                  ? 'Todavía no hay publicaciones importadas. Usá el botón "Importar Publicaciones ML".'
                  : 'Conectá tu cuenta de Mercado Libre para importar y vincular tus publicaciones.') +
              '</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  var pubSearchTimer = null;

  function getSelectedPubIds() {
    return Object.keys(ML_STATE.pub.selectedMap)
      .filter(function (k) { return Boolean(ML_STATE.pub.selectedMap[k]); })
      .map(function (k) { return Number(k); })
      .filter(function (n) { return n > 0; });
  }

  async function loadPublishCandidates(resetPage) {
    var pub = ML_STATE.pub;
    if (resetPage) pub.page = 1;
    pub.loading = true;
    renderMlModule();

    var res = await apiMl('GET', {
      action: 'export_candidates',
      q: pub.q || '',
      rubroId: String(pub.rubroId || 0),
      marcaId: String(pub.marcaId || 0),
      proveedorId: String(pub.proveedorId || 0),
      minStock: String(pub.minStock != null ? pub.minStock : 1),
      minPrice: String(pub.minPrice || 0),
      onlyUnpublished: pub.onlyUnpublished ? '1' : '0',
      onlyWithGtin: pub.onlyWithGtin ? '1' : '0',
      onlyWithImage: pub.onlyWithImage ? '1' : '0',
      page: String(pub.page || 1),
      pageSize: String(pub.pageSize || 25)
    });

    pub.loading = false;
    pub.loaded = true;
    if (res && res.ok) {
      pub.items = Array.isArray(res.items) ? res.items : [];
      pub.total = Number(res.total || 0);
      pub.page = Number(res.page || 1);
      pub.totalPages = Math.max(1, Number(res.totalPages || 1));
      pub.facets = res.facets || { rubros: [], marcas: [], proveedores: [] };
    } else {
      ML_STATE.bannerMsg = (res && res.message) || 'No se pudieron cargar artículos del ERP.';
      ML_STATE.bannerIsError = true;
    }
    var wasSearchFocused = document.activeElement && document.activeElement.id === 'ml-pub-q';
    var selPos = wasSearchFocused ? (document.activeElement.selectionStart || 0) : 0;
    renderMlModule();
    if (wasSearchFocused) {
      var nextQ = document.getElementById('ml-pub-q');
      if (nextQ) {
        nextQ.focus();
        try { nextQ.setSelectionRange(selPos, selPos); } catch (_e) {}
      }
    }
  }

  function renderPublishTab(cfg) {
    var pub = ML_STATE.pub;
    var isConnected = Boolean(cfg && cfg.connected);
    var selectedIds = getSelectedPubIds();
    var selectedCount = selectedIds.length;

    var buildOpts = function (list, currentId, allLabel) {
      var html = '<option value="0">' + esc(allLabel) + '</option>';
      (list || []).forEach(function (f) {
        html += '<option value="' + esc(f.id) + '"' + (Number(currentId) === Number(f.id) ? ' selected' : '') + '>' + esc(f.name) + ' (' + esc(fmtNum(f.count)) + ')</option>';
      });
      return html;
    };

    var rowsHtml = (pub.items || [])
      .map(function (it) {
        var checked = Boolean(pub.selectedMap[String(it.id)]);
        var thumb = it.imageUrl
          ? '<img src="' + esc(it.imageUrl) + '" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:8px;border:1px solid var(--border-subtle,#cbd5e1);flex-shrink:0;" onerror="this.style.display=\'none\'">'
          : '<div style="width:40px;height:40px;border-radius:8px;background:rgba(148,163,184,0.16);display:flex;align-items:center;justify-content:center;font-size:0.72rem;font-weight:800;flex-shrink:0;">—</div>';
        return (
          '<tr>' +
            '<td style="width:34px;text-align:center;">' +
              '<input type="checkbox" data-ml-pub-chk="' + esc(it.id) + '" style="width:17px;height:17px;cursor:pointer;"' + (checked ? ' checked' : '') + (it.alreadyPublished ? ' disabled' : '') + '>' +
            '</td>' +
            '<td>' +
              '<div style="display:flex;align-items:center;gap:0.6rem;">' +
                thumb +
                '<div style="min-width:0;">' +
                  '<div style="font-weight:800;">' + esc(it.name) + '</div>' +
                  '<div style="font-size:0.74rem;opacity:0.78;">Cód: ' + esc(it.code || '—') + (it.gtin ? ' · EAN: ' + esc(it.gtin) : '') + '</div>' +
                '</div>' +
              '</div>' +
            '</td>' +
            '<td>' +
              '<div style="font-weight:700;font-size:0.8rem;">' + esc(it.rubroName || '—') + '</div>' +
              '<div style="font-size:0.74rem;opacity:0.75;">' + esc(it.marcaName || '—') + '</div>' +
            '</td>' +
            '<td style="white-space:nowrap;">' +
              '<strong>' + esc(fmtNum(it.mlStock)) + '</strong>' +
              '<div style="font-size:0.72rem;opacity:0.72;">ERP: ' + esc(fmtNum(it.erpStock)) + '</div>' +
            '</td>' +
            '<td style="white-space:nowrap;">' + esc(fmtArs(it.erpPrice)) + '</td>' +
            '<td style="white-space:nowrap;font-weight:900;">' + esc(fmtArs(it.mlPrice)) + '</td>' +
            '<td style="white-space:nowrap;">' +
              (it.alreadyPublished
                ? '<span class="ml-pill ml-pill--ok">Publicado</span>'
                : it.gtin
                  ? '<span class="ml-pill ml-pill--info">EAN Catálogo</span>'
                  : '<span class="ml-pill ml-pill--muted">Tradicional</span>') +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<div class="ml-card" style="display:grid;gap:0.85rem;">' +
        '<div class="ml-pub-filters">' +
          '<div>' +
            '<label class="ml-label">Rubro</label>' +
            '<select class="ml-select" id="ml-pub-rubro">' + buildOpts(pub.facets.rubros, pub.rubroId, 'Todos los rubros') + '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Marca</label>' +
            '<select class="ml-select" id="ml-pub-marca">' + buildOpts(pub.facets.marcas, pub.marcaId, 'Todas las marcas') + '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Proveedor</label>' +
            '<select class="ml-select" id="ml-pub-prov">' + buildOpts(pub.facets.proveedores, pub.proveedorId, 'Todos los proveedores') + '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Buscar artículo</label>' +
            '<input type="search" class="ml-input" id="ml-pub-q" placeholder="Nombre, código o EAN..." value="' + esc(pub.q) + '">' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Stock ML mínimo</label>' +
            '<input type="number" min="0" step="1" class="ml-input ml-input--num" id="ml-pub-min-stock" value="' + esc(pub.minStock) + '">' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Precio ML mínimo ($)</label>' +
            '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" id="ml-pub-min-price" value="' + esc(pub.minPrice > 0 ? fmtMoneyInputAr(pub.minPrice) : '') + '" placeholder="0">' +
          '</div>' +
        '</div>' +
        '<div class="ml-pub-checks">' +
          '<label class="ml-check-row"><input type="checkbox" id="ml-pub-only-unpub"' + (pub.onlyUnpublished ? ' checked' : '') + '><span>Solo sin publicar en ML</span></label>' +
          '<label class="ml-check-row"><input type="checkbox" id="ml-pub-only-gtin"' + (pub.onlyWithGtin ? ' checked' : '') + '><span>Solo con código de barras (EAN)</span></label>' +
          '<label class="ml-check-row"><input type="checkbox" id="ml-pub-only-img"' + (pub.onlyWithImage ? ' checked' : '') + '><span>Solo con foto en ERP</span></label>' +
        '</div>' +
        '<div class="ml-pub-bar">' +
          '<div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">' +
            '<span class="ml-pill ' + (selectedCount > 0 ? 'ml-pill--ok' : 'ml-pill--muted') + '">' + esc(fmtNum(selectedCount)) + ' seleccionados (máx. 25)</span>' +
            '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" id="ml-pub-select-page">Seleccionar página</button>' +
            (selectedCount > 0 ? '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" id="ml-pub-clear-sel">Limpiar</button>' : '') +
          '</div>' +
          '<button type="button" class="ml-btn ml-btn--primary" id="ml-pub-open-preview"' + (selectedCount > 0 && isConnected ? '' : ' disabled') + '>Analizar y Publicar Lote (' + esc(fmtNum(selectedCount)) + ')</button>' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
          '<table class="ml-table">' +
            '<thead><tr>' +
              '<th style="width:34px;"></th>' +
              '<th>Artículo ERP</th>' +
              '<th>Rubro / Marca</th>' +
              '<th>Stock ML</th>' +
              '<th>Precio ERP</th>' +
              '<th>Precio ML</th>' +
              '<th>Tipo</th>' +
            '</tr></thead>' +
            '<tbody>' +
              (pub.loading
                ? '<tr><td colspan="7" style="text-align:center;padding:1.4rem;opacity:0.75;">Cargando artículos...</td></tr>'
                : rowsHtml || '<tr><td colspan="7" style="text-align:center;padding:1.4rem;opacity:0.75;">Sin artículos para los filtros aplicados.</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="ml-pager">' +
          '<div style="font-size:0.8rem;font-weight:700;opacity:0.8;">Mostrando página ' + esc(fmtNum(pub.page)) + ' de ' + esc(fmtNum(pub.totalPages)) + ' · ' + esc(fmtNum(pub.total)) + ' artículos</div>' +
          '<div class="ml-actions-row">' +
            '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" id="ml-pub-prev"' + (pub.page <= 1 ? ' disabled' : '') + '>Anterior</button>' +
            '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" id="ml-pub-next"' + (pub.page >= pub.totalPages ? ' disabled' : '') + '>Siguiente</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function openPublishBatchModal() {
    var artIds = getSelectedPubIds().slice(0, 25);
    if (artIds.length === 0) return;

    var existing = document.getElementById('ms-ml-publish-modal');
    if (existing) existing.remove();

    var backdrop = document.createElement('div');
    backdrop.id = 'ms-ml-publish-modal';
    backdrop.className = 'ml-modal-backdrop';
    backdrop.innerHTML =
      '<div class="ml-modal-box ml-modal-box--wide">' +
        '<div class="ml-modal-hd">' +
          '<strong style="font-size:0.95rem;">Publicar Lote en Mercado Libre (' + esc(fmtNum(artIds.length)) + ')</strong>' +
          '<button type="button" id="ml-pubm-close" style="border:none;background:transparent;color:#fff;font-size:1.1rem;cursor:pointer;">✕</button>' +
        '</div>' +
        '<div class="ml-modal-bd" id="ml-pubm-body">' +
          '<div style="text-align:center;padding:2rem 1rem;font-weight:700;">Analizando códigos de barras en Catálogo de Mercado Libre y categorías...</div>' +
        '</div>' +
        '<div class="ml-modal-ft" id="ml-pubm-footer">' +
          '<button type="button" class="ml-btn ml-btn--outline" id="ml-pubm-cancel">Cerrar</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(backdrop);

    function close() {
      backdrop.remove();
    }
    backdrop.querySelector('#ml-pubm-close').addEventListener('click', close);
    backdrop.querySelector('#ml-pubm-cancel').addEventListener('click', close);
    backdrop.addEventListener('click', function (ev) {
      if (ev.target === backdrop) close();
    });

    var previewItems = [];

    function renderPreviewTable() {
      var bodyEl = backdrop.querySelector('#ml-pubm-body');
      var footEl = backdrop.querySelector('#ml-pubm-footer');
      if (!bodyEl || !footEl) return;

      var catCount = previewItems.filter(function (i) { return i.mode === 'catalog'; }).length;
      var tradCount = previewItems.filter(function (i) { return i.mode === 'traditional'; }).length;
      var readyCount = previewItems.filter(function (i) { return i.ready; }).length;

      var rows = previewItems
        .map(function (it, idx) {
          var pic = it.catalogPicture || it.imageUrl;
          var thumb = pic
            ? '<img src="' + esc(pic) + '" alt="" style="width:42px;height:42px;object-fit:cover;border-radius:8px;border:1px solid var(--border-subtle,#cbd5e1);flex-shrink:0;" onerror="this.style.display=\'none\'">'
            : '<div style="width:42px;height:42px;border-radius:8px;background:rgba(148,163,184,0.16);display:flex;align-items:center;justify-content:center;font-size:0.72rem;font-weight:800;flex-shrink:0;">—</div>';
          var modePill = it.mode === 'catalog'
            ? '<span class="ml-pill ml-pill--ok">Catálogo ML</span><div style="font-size:0.71rem;opacity:0.75;margin-top:0.15rem;">' + esc(it.catalogProductId) + '</div>'
            : '<span class="ml-pill ml-pill--info">Tradicional</span><div style="font-size:0.71rem;opacity:0.75;margin-top:0.15rem;">' + esc(it.categoryName || it.categoryId || 'Sin categoría') + '</div>';
          var warnHtml = (it.warnings || []).length > 0
            ? '<div style="color:#b45309;font-size:0.72rem;font-weight:700;margin-top:0.2rem;">' + esc(it.warnings.join(' · ')) + '</div>'
            : '';

          return (
            '<tr data-preview-idx="' + idx + '">' +
              '<td style="width:32px;text-align:center;">' +
                '<input type="checkbox" data-pubm-include="' + idx + '" style="width:17px;height:17px;cursor:pointer;"' + (it.ready ? ' checked' : '') + (it.alreadyPublished ? ' disabled' : '') + '>' +
              '</td>' +
              '<td>' +
                '<div style="display:flex;align-items:flex-start;gap:0.55rem;">' +
                  thumb +
                  '<div style="flex:1;min-width:190px;display:grid;gap:0.25rem;">' +
                    '<input type="text" maxlength="60" class="ml-input" data-pubm-title="' + idx + '" value="' + esc(it.title) + '" style="height:34px;font-size:0.8rem;">' +
                    '<div style="font-size:0.72rem;opacity:0.75;">Cód: ' + esc(it.code) + (it.gtin ? ' · EAN: ' + esc(it.gtin) : '') + '</div>' +
                    warnHtml +
                  '</div>' +
                '</div>' +
              '</td>' +
              '<td style="white-space:nowrap;">' + modePill + '</td>' +
              '<td style="width:92px;">' +
                '<input type="number" min="1" step="1" class="ml-input ml-input--num" data-pubm-stock="' + idx + '" value="' + esc(it.mlStock) + '" style="height:34px;font-size:0.82rem;">' +
              '</td>' +
              '<td style="width:132px;">' +
                '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-pubm-price="' + idx + '" value="' + esc(fmtMoneyInputAr(it.mlPrice)) + '" style="height:34px;font-size:0.82rem;">' +
              '</td>' +
            '</tr>'
          );
        })
        .join('');

      bodyEl.innerHTML =
        '<div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">' +
          '<span class="ml-pill ml-pill--ok">Catálogo ML (EAN): ' + esc(fmtNum(catCount)) + '</span>' +
          '<span class="ml-pill ml-pill--info">Tradicional: ' + esc(fmtNum(tradCount)) + '</span>' +
          '<span class="ml-pill ml-pill--muted">Listos para publicar: ' + esc(fmtNum(readyCount)) + '</span>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.65rem;">' +
          '<div>' +
            '<label class="ml-label">Tipo de publicación</label>' +
            '<select class="ml-select" id="ml-pubm-listing-type">' +
              '<option value="gold_special" selected>Clásica (comisión estándar)</option>' +
              '<option value="gold_pro">Premium (cuotas sin interés)</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Estado inicial en ML</label>' +
            '<select class="ml-select" id="ml-pubm-init-status">' +
              '<option value="paused" selected>En pausa (para revisar antes)</option>' +
              '<option value="active">Activa (visible al instante)</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Garantía</label>' +
            '<select class="ml-select" id="ml-pubm-warranty">' +
              '<option value="sin_garantia" selected>Sin garantía</option>' +
              '<option value="vendedor">Garantía del vendedor (30 días)</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
          '<table class="ml-table">' +
            '<thead><tr>' +
              '<th style="width:32px;"></th>' +
              '<th>Título ML (máx. 60 caracteres)</th>' +
              '<th>Modo / Categoría</th>' +
              '<th>Stock ML</th>' +
              '<th>Precio ML ($)</th>' +
            '</tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>';

      footEl.innerHTML =
        '<button type="button" class="ml-btn ml-btn--outline" id="ml-pubm-cancel2">Cancelar</button>' +
        '<button type="button" class="ml-btn ml-btn--primary" id="ml-pubm-confirm">Publicar Seleccionados en ML</button>';

      footEl.querySelector('#ml-pubm-cancel2').addEventListener('click', close);

      bodyEl.querySelectorAll('[data-pubm-price]').forEach(function (inp) {
        inp.addEventListener('input', function () {
          inp.value = formatLiveMoneyAr(inp.value);
        });
        inp.addEventListener('blur', function () {
          inp.value = fmtMoneyInputAr(parseMoneyAr(inp.value));
        });
      });

      var confirmBtn = footEl.querySelector('#ml-pubm-confirm');
      confirmBtn.addEventListener('click', async function () {
        var payloadItems = [];
        previewItems.forEach(function (it, idx) {
          var chk = bodyEl.querySelector('[data-pubm-include="' + idx + '"]');
          if (!chk || !chk.checked) return;
          var titleInp = bodyEl.querySelector('[data-pubm-title="' + idx + '"]');
          var stockInp = bodyEl.querySelector('[data-pubm-stock="' + idx + '"]');
          var priceInp = bodyEl.querySelector('[data-pubm-price="' + idx + '"]');
          payloadItems.push({
            artId: it.artId,
            mode: it.mode,
            catalogProductId: it.catalogProductId,
            categoryId: it.categoryId,
            title: titleInp ? titleInp.value.trim() : it.title,
            stock: stockInp ? Math.floor(Number(stockInp.value || 0)) : it.mlStock,
            price: priceInp ? parseMoneyAr(priceInp.value) : it.mlPrice,
            predictedAttributes: it.predictedAttributes || []
          });
        });

        if (payloadItems.length === 0) return;
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Publicando en Mercado Libre...';

        var res = await apiMl('POST', {
          action: 'publish_batch',
          items: payloadItems,
          listingTypeId: (bodyEl.querySelector('#ml-pubm-listing-type') || {}).value || 'gold_special',
          initialStatus: (bodyEl.querySelector('#ml-pubm-init-status') || {}).value || 'paused',
          warrantyText: (bodyEl.querySelector('#ml-pubm-warranty') || {}).value || 'sin_garantia'
        });

        var results = Array.isArray(res && res.results) ? res.results : [];
        results.forEach(function (r) {
          if (r && r.ok) {
            delete ML_STATE.pub.selectedMap[String(r.artId)];
          }
        });

        var resRows = results
          .map(function (r) {
            return (
              '<tr>' +
                '<td><strong>' + esc(r.name) + '</strong><div style="font-size:0.73rem;opacity:0.75;">Cód: ' + esc(r.code || '—') + '</div></td>' +
                '<td>' + (r.mode === 'catalog' ? '<span class="ml-pill ml-pill--ok">Catálogo ML</span>' : '<span class="ml-pill ml-pill--info">Tradicional</span>') + '</td>' +
                '<td>' +
                  (r.ok
                    ? '<span class="ml-pill ml-pill--ok">Publicado (' + esc(r.mlStatus || 'active') + ')</span>'
                    : r.skipped
                      ? '<span class="ml-pill ml-pill--warn">Omitido</span>'
                      : '<span class="ml-pill ml-pill--err">Error</span>') +
                '</td>' +
                '<td>' +
                  (r.ok && r.mlItemId
                    ? (r.mlPermalink
                        ? '<a href="' + esc(r.mlPermalink) + '" target="_blank" rel="noopener" style="font-weight:800;color:inherit;">' + esc(r.mlItemId) + ' ↗</a>'
                        : '<strong>' + esc(r.mlItemId) + '</strong>')
                    : '<span style="color:#b91c1c;font-size:0.78rem;font-weight:700;">' + esc(r.error || 'Rechazado por Mercado Libre') + '</span>') +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        bodyEl.innerHTML =
          '<div class="ml-card" style="padding:0.75rem 0.95rem;border-color:' + (res && res.published > 0 ? '#10b981' : '#ef4444') + ';font-weight:800;font-size:0.85rem;">' +
            esc((res && res.message) || 'Proceso finalizado.') +
          '</div>' +
          '<div style="overflow-x:auto;">' +
            '<table class="ml-table">' +
              '<thead><tr><th>Artículo</th><th>Modo</th><th>Resultado</th><th>Detalle / Enlace ML</th></tr></thead>' +
              '<tbody>' + (resRows || '<tr><td colspan="4" style="text-align:center;padding:1rem;">Sin resultados.</td></tr>') + '</tbody>' +
            '</table>' +
          '</div>';

        footEl.innerHTML =
          '<button type="button" class="ml-btn ml-btn--primary" id="ml-pubm-done">Cerrar y Actualizar</button>';
        footEl.querySelector('#ml-pubm-done').addEventListener('click', function () {
          close();
          loadMlStatus(true);
          loadPublishCandidates(false);
        });
      });
    }

    apiMl('POST', { action: 'preview_publish_batch', artIds: artIds }).then(function (res) {
      var bodyEl = backdrop.querySelector('#ml-pubm-body');
      if (!res || !res.ok || !Array.isArray(res.items)) {
        if (bodyEl) {
          bodyEl.innerHTML =
            '<div style="color:#b91c1c;font-weight:800;padding:1rem;text-align:center;">' +
              esc((res && res.message) || 'No se pudo analizar el lote en Mercado Libre.') +
            '</div>';
        }
        return;
      }
      previewItems = res.items;
      renderPreviewTable();
    });
  }

  function renderOrdersTab(cfg) {
    var rowsHtml = ML_STATE.orders
      .map(function (o) {
        var itemsHtml = (o.items || [])
          .map(function (it) {
            return (
              '<div style="font-size:0.77rem;">' +
                '<strong>' + esc(fmtNum(it.quantity)) + 'x</strong> ' + esc(it.title) +
                (it.erpCode ? ' <code>(' + esc(it.erpCode) + ')</code>' : ' <span style="color:#b45309;">(sin vínculo ERP)</span>') +
              '</div>'
            );
          })
          .join('');
        return (
          '<tr>' +
            '<td style="white-space:nowrap;"><strong>#' + esc(o.mlOrderId) + '</strong><div style="font-size:0.73rem;opacity:0.75;">' + esc(fmtDateAr(o.dateCreated)) + '</div></td>' +
            '<td><strong>' + esc(o.buyerName || o.buyerNickname || '—') + '</strong>' + (o.buyerNickname ? '<div style="font-size:0.73rem;opacity:0.75;">@' + esc(o.buyerNickname) + '</div>' : '') + '</td>' +
            '<td>' + itemsHtml + '</td>' +
            '<td style="white-space:nowrap;font-weight:800;">' + esc(fmtArs(o.totalAmount)) + '</td>' +
            '<td><span class="ml-pill ' + (o.status === 'paid' ? 'ml-pill--ok' : 'ml-pill--muted') + '">' + esc(o.status || '—') + '</span></td>' +
            '<td>' +
              (o.stockDeducted
                ? '<span class="ml-pill ml-pill--ok">Descontado</span>'
                : '<span class="ml-pill ml-pill--warn">Pendiente</span>') +
            '</td>' +
            '<td style="white-space:nowrap;">' +
              (!o.stockDeducted && cfg && cfg.connected
                ? '<button type="button" class="ml-btn ml-btn--primary ml-btn--sm" data-ml-deduct="' + esc(o.mlOrderId) + '">Descontar Stock</button>'
                : '<span style="font-size:0.74rem;opacity:0.7;">' + esc(o.stockDeducted ? fmtDateAr(o.stockDeductedAt) : '—') + '</span>') +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<div class="ml-card" style="display:grid;gap:0.85rem;">' +
        '<div class="ml-header-bar">' +
          '<div style="font-size:0.82rem;opacity:0.8;">Último Webhook recibido: <strong>' + esc(cfg && cfg.lastWebhookAt ? fmtDateAr(cfg.lastWebhookAt) : 'Sin eventos aún') + '</strong></div>' +
          '<button type="button" class="ml-btn ml-btn--outline" id="ml-btn-sync-orders"' + (cfg && cfg.connected ? '' : ' disabled') + '>Traer Últimos Pedidos</button>' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
          '<table class="ml-table">' +
            '<thead><tr>' +
              '<th>Orden ML</th>' +
              '<th>Comprador</th>' +
              '<th>Artículos</th>' +
              '<th>Total</th>' +
              '<th>Pago</th>' +
              '<th>Stock ERP / Carrito</th>' +
              '<th>Acción</th>' +
            '</tr></thead>' +
            '<tbody>' +
              (rowsHtml || '<tr><td colspan="7" style="text-align:center;padding:1.4rem;opacity:0.75;">Sin pedidos registrados todavía.</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function renderConfigTab(cfg) {
    var rule = (cfg && cfg.priceRule) || {
      baseList: 'minorista',
      markupPct: 22,
      roundingStep: 100,
      extraFixedFee: 0,
      useMlFixedFeeTiers: true,
      mlFixedFeeTiers: DEFAULT_ML_TIERS,
      freeShippingOffset: 0
    };
    var useTiers = rule.useMlFixedFeeTiers !== false;
    var tiers = getRuleTiers(rule);
    var lastThreshold = Math.max(0, Number(tiers[tiers.length - 1].maxPrice || 32999)) + 1;
    var sampleBase = 3870;
    var samplePreview = computeMlPricePreview(sampleBase, {
      markupPct: rule.markupPct,
      roundingStep: rule.roundingStep,
      extraFixedFee: rule.extraFixedFee || 0,
      useMlFixedFeeTiers: useTiers,
      mlFixedFeeTiers: tiers,
      freeShippingOffset: rule.freeShippingOffset || 0
    });

    var tierRowsHtml = tiers
      .map(function (t, idx) {
        return (
          '<div class="ml-tier-row">' +
            '<strong style="font-size:0.82rem;">Tramo ' + (idx + 1) + '</strong>' +
            '<div>' +
              '<label class="ml-label">Hasta precio ML ($)</label>' +
              '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-ml-money data-tier-max="' + idx + '" value="' + esc(fmtMoneyInputAr(t.maxPrice)) + '">' +
            '</div>' +
            '<div>' +
              '<label class="ml-label">Cargo fijo ML ($)</label>' +
              '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-ml-money data-tier-fee="' + idx + '" value="' + esc(fmtMoneyInputAr(t.fee)) + '">' +
            '</div>' +
          '</div>'
        );
      })
      .join('');

    return (
      '<form id="ml-config-form" class="ml-card" style="display:grid;gap:1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:0.75rem;">' +
          '<div>' +
            '<label class="ml-label">Lista de precio base ERP</label>' +
            '<select class="ml-select" name="baseList">' +
              '<option value="minorista"' + (rule.baseList !== 'mayorista' ? ' selected' : '') + '>Minorista (Lista 1)</option>' +
              '<option value="mayorista"' + (rule.baseList === 'mayorista' ? ' selected' : '') + '>Mayorista (Lista 2)</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Recargo para Mercado Libre (%)</label>' +
            '<input type="number" step="0.5" min="-90" max="500" class="ml-input ml-input--num" name="markupPct" value="' + esc(rule.markupPct) + '">' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Cargo fijo adicional ($)</label>' +
            '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-ml-money name="extraFixedFee" value="' + esc(fmtMoneyInputAr(rule.extraFixedFee || 0)) + '">' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Redondeo de precio</label>' +
            '<select class="ml-select" name="roundingStep">' +
              '<option value="0"' + (Number(rule.roundingStep) === 0 ? ' selected' : '') + '>Exacto (2 decimales)</option>' +
              '<option value="1"' + (Number(rule.roundingStep) === 1 ? ' selected' : '') + '>Entero ($ 1)</option>' +
              '<option value="10"' + (Number(rule.roundingStep) === 10 ? ' selected' : '') + '>Múltiplos de $ 10</option>' +
              '<option value="50"' + (Number(rule.roundingStep) === 50 ? ' selected' : '') + '>Múltiplos de $ 50</option>' +
              '<option value="100"' + (Number(rule.roundingStep) === 100 ? ' selected' : '') + '>Múltiplos de $ 100</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Stock de resguardo (mostrador)</label>' +
            '<input type="number" step="1" min="0" max="999" class="ml-input ml-input--num" name="minStockBuffer" value="' + esc((cfg && cfg.minStockBuffer) || 0) + '">' +
          '</div>' +
        '</div>' +
        '<div class="ml-tier-box">' +
          '<div class="ml-header-bar">' +
            '<label style="display:flex;align-items:center;gap:0.55rem;cursor:pointer;font-size:0.86rem;font-weight:800;">' +
              '<input type="checkbox" name="useMlFixedFeeTiers" id="ml-chk-use-tiers" style="width:17px;height:17px;cursor:pointer;"' + (useTiers ? ' checked' : '') + '>' +
              '<span>Tramos automáticos de cargo fijo ML</span>' +
            '</label>' +
            '<button type="button" class="ml-btn ml-btn--outline ml-btn--sm" id="ml-btn-reset-tiers">Restaurar ML 2026</button>' +
          '</div>' +
          '<div id="ml-tiers-fields" style="display:' + (useTiers ? 'grid' : 'none') + ';gap:0.65rem;">' +
            tierRowsHtml +
            '<div class="ml-tier-row">' +
              '<strong style="font-size:0.82rem;">Envío gratis</strong>' +
              '<div>' +
                '<label class="ml-label">Desde precio ML ($)</label>' +
                '<input type="text" inputmode="decimal" class="ml-input ml-input--num" id="ml-free-ship-from" readonly value="' + esc(fmtMoneyInputAr(lastThreshold)) + '">' +
              '</div>' +
              '<div>' +
                '<label class="ml-label">Plus envío gratis ($)</label>' +
                '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-ml-money name="freeShippingOffset" value="' + esc(fmtMoneyInputAr(rule.freeShippingOffset || 0)) + '">' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="ml-preview-bar">' +
            '<div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">' +
              '<label class="ml-label" style="margin:0;">Simular precio ERP ($)</label>' +
              '<input type="text" inputmode="decimal" autocomplete="off" class="ml-input ml-input--num" data-ml-money id="ml-sim-base" value="' + esc(fmtMoneyInputAr(sampleBase)) + '" style="width:140px;">' +
            '</div>' +
            '<div style="font-size:0.88rem;font-weight:800;">Precio ML calculado: <span id="ml-sim-result" style="font-size:1rem;">' + esc(fmtArs(samplePreview)) + '</span></div>' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:0.6rem;">' +
          '<label class="ml-check-row"><input type="checkbox" name="autoSyncStock"' + (!cfg || cfg.autoSyncStock ? ' checked' : '') + '><span>Sincronizar stock automáticamente (ERP → ML)</span></label>' +
          '<label class="ml-check-row"><input type="checkbox" name="autoSyncPrice"' + (!cfg || cfg.autoSyncPrice ? ' checked' : '') + '><span>Sincronizar precios automáticamente (ERP → ML)</span></label>' +
          '<label class="ml-check-row"><input type="checkbox" name="autoPauseOnZeroStock"' + (!cfg || cfg.autoPauseOnZeroStock ? ' checked' : '') + '><span>Pausar publicación cuando el stock llega a 0</span></label>' +
          '<label class="ml-check-row"><input type="checkbox" name="autoDeductStockOnOrder"' + (!cfg || cfg.autoDeductStockOnOrder ? ' checked' : '') + '><span>Descontar stock en ERP y Carrito al recibir venta ML</span></label>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:0.75rem;padding-top:0.5rem;border-top:1px solid var(--border-subtle,#e2e8f0);">' +
          '<div><label class="ml-label">Redirect URI (OAuth DevCenter)</label><input class="ml-input" readonly value="' + esc(ML_STATE.redirectUri) + '" onclick="this.select()"></div>' +
          '<div><label class="ml-label">Webhook URL (Notificaciones DevCenter)</label><input class="ml-input" readonly value="' + esc(ML_STATE.webhookUrl) + '" onclick="this.select()"></div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;">' +
          '<button type="submit" class="ml-btn ml-btn--primary" id="ml-btn-save-cfg">Guardar Reglas</button>' +
        '</div>' +
      '</form>'
    );
  }

  function renderMlModule() {
    injectMlStyles();
    var root = document.getElementById('ml-module-root');
    if (!root) return;

    var cfg = ML_STATE.config;
    var isConnected = Boolean(cfg && cfg.connected);

    var statusPill = isConnected
      ? '<span class="ml-pill ml-pill--ok">Conectado · @' + esc(cfg.mlNickname || cfg.mlUserId) + '</span>'
      : ML_STATE.platformConfigured
        ? '<span class="ml-pill ml-pill--warn">Cuenta sin conectar</span>'
        : '<span class="ml-pill ml-pill--muted">Faltan credenciales en Administrador General → Credenciales API</span>';

    var bannerHtml = ML_STATE.bannerMsg
      ? '<div class="ml-card" style="padding:0.7rem 1rem;border-color:' +
        (ML_STATE.bannerIsError ? '#ef4444' : '#10b981') +
        ';background:' +
        (ML_STATE.bannerIsError ? 'rgba(239,68,68,0.08)' : 'rgba(16,185,129,0.08)') +
        ';font-weight:700;font-size:0.84rem;display:flex;justify-content:space-between;align-items:center;gap:0.6rem;">' +
          '<span>' + esc(ML_STATE.bannerMsg) + '</span>' +
          '<button type="button" id="ml-dismiss-banner" style="border:none;background:transparent;cursor:pointer;font-weight:900;color:inherit;">✕</button>' +
        '</div>'
      : '';

    var tabContent =
      ML_STATE.tab === 'publish'
        ? renderPublishTab(cfg)
        : ML_STATE.tab === 'orders'
          ? renderOrdersTab(cfg)
          : ML_STATE.tab === 'config'
            ? renderConfigTab(cfg)
            : renderLinksTab(cfg);

    root.innerHTML =
      '<div class="ml-wrap">' +
        bannerHtml +
        '<div class="ml-card" style="padding:0.65rem 1rem;">' +
          '<div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">' +
            '<strong style="font-size:1rem;">Mercado Libre</strong>' +
            statusPill +
          '</div>' +
        '</div>' +
        '<div class="ml-kpis">' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Publicaciones ML</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.totalLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Vinculadas al ERP</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.matchedLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Sin Vincular</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.unmatchedLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Pedidos ML</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.totalOrders)) + '</div></div>' +
        '</div>' +
        '<div class="ml-cmd-bar">' +
          '<div class="ml-tabs">' +
            '<button type="button" class="ml-tab' + (ML_STATE.tab === 'links' ? ' is-active' : '') + '" data-ml-tab="links">Publicaciones y Vínculos</button>' +
            '<button type="button" class="ml-tab' + (ML_STATE.tab === 'publish' ? ' is-active' : '') + '" data-ml-tab="publish">Publicar en ML</button>' +
            '<button type="button" class="ml-tab' + (ML_STATE.tab === 'orders' ? ' is-active' : '') + '" data-ml-tab="orders">Pedidos ML</button>' +
            '<button type="button" class="ml-tab' + (ML_STATE.tab === 'config' ? ' is-active' : '') + '" data-ml-tab="config">Reglas</button>' +
          '</div>' +
          '<div class="ml-actions-row">' +
            (isConnected
              ? '<button type="button" class="ml-btn ml-btn--outline" id="ml-btn-import">Importar ML</button>' +
                '<button type="button" class="ml-btn ml-btn--primary" id="ml-btn-sync-all">Sincronizar Todo</button>' +
                '<button type="button" class="ml-btn ml-btn--danger" id="ml-btn-disconnect">Desconectar</button>'
              : '<button type="button" class="ml-btn ml-btn--primary" id="ml-btn-connect"' + (ML_STATE.platformConfigured ? '' : ' disabled') + '>Conectar Mercado Libre</button>') +
          '</div>' +
        '</div>' +
        (ML_STATE.loading && !ML_STATE.loaded
          ? '<div class="ml-card" style="text-align:center;padding:1.5rem;">Cargando estado de Mercado Libre...</div>'
          : tabContent) +
      '</div>';

    bindMlEvents(root);
  }

  function bindMlEvents(root) {
    var dismissBtn = root.querySelector('#ml-dismiss-banner');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', function () {
        ML_STATE.bannerMsg = '';
        renderMlModule();
      });
    }

    root.querySelectorAll('[data-ml-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        ML_STATE.tab = b.getAttribute('data-ml-tab') || 'links';
        if (ML_STATE.tab === 'publish' && !ML_STATE.pub.loaded) {
          loadPublishCandidates(true);
          return;
        }
        renderMlModule();
      });
    });

    // Eventos pestaña Publicar en ML
    var pubRubro = root.querySelector('#ml-pub-rubro');
    if (pubRubro) {
      pubRubro.addEventListener('change', function () {
        ML_STATE.pub.rubroId = Number(pubRubro.value || 0);
        loadPublishCandidates(true);
      });
    }
    var pubMarca = root.querySelector('#ml-pub-marca');
    if (pubMarca) {
      pubMarca.addEventListener('change', function () {
        ML_STATE.pub.marcaId = Number(pubMarca.value || 0);
        loadPublishCandidates(true);
      });
    }
    var pubProv = root.querySelector('#ml-pub-prov');
    if (pubProv) {
      pubProv.addEventListener('change', function () {
        ML_STATE.pub.proveedorId = Number(pubProv.value || 0);
        loadPublishCandidates(true);
      });
    }
    var pubQ = root.querySelector('#ml-pub-q');
    if (pubQ) {
      pubQ.addEventListener('input', function () {
        ML_STATE.pub.q = pubQ.value;
        clearTimeout(pubSearchTimer);
        pubSearchTimer = setTimeout(function () {
          loadPublishCandidates(true);
        }, 320);
      });
    }
    var pubMinStock = root.querySelector('#ml-pub-min-stock');
    if (pubMinStock) {
      pubMinStock.addEventListener('change', function () {
        ML_STATE.pub.minStock = Math.max(0, Math.floor(Number(pubMinStock.value || 0)));
        loadPublishCandidates(true);
      });
    }
    var pubMinPrice = root.querySelector('#ml-pub-min-price');
    if (pubMinPrice) {
      pubMinPrice.addEventListener('input', function () {
        pubMinPrice.value = formatLiveMoneyAr(pubMinPrice.value);
      });
      pubMinPrice.addEventListener('change', function () {
        ML_STATE.pub.minPrice = parseMoneyAr(pubMinPrice.value);
        loadPublishCandidates(true);
      });
    }
    var pubOnlyUnpub = root.querySelector('#ml-pub-only-unpub');
    if (pubOnlyUnpub) {
      pubOnlyUnpub.addEventListener('change', function () {
        ML_STATE.pub.onlyUnpublished = Boolean(pubOnlyUnpub.checked);
        loadPublishCandidates(true);
      });
    }
    var pubOnlyGtin = root.querySelector('#ml-pub-only-gtin');
    if (pubOnlyGtin) {
      pubOnlyGtin.addEventListener('change', function () {
        ML_STATE.pub.onlyWithGtin = Boolean(pubOnlyGtin.checked);
        loadPublishCandidates(true);
      });
    }
    var pubOnlyImg = root.querySelector('#ml-pub-only-img');
    if (pubOnlyImg) {
      pubOnlyImg.addEventListener('change', function () {
        ML_STATE.pub.onlyWithImage = Boolean(pubOnlyImg.checked);
        loadPublishCandidates(true);
      });
    }
    root.querySelectorAll('[data-ml-pub-chk]').forEach(function (chk) {
      chk.addEventListener('change', function () {
        var idStr = chk.getAttribute('data-ml-pub-chk');
        if (!idStr) return;
        if (chk.checked) {
          if (getSelectedPubIds().length >= 25) {
            chk.checked = false;
            setBanner('Máximo 25 artículos por lote de publicación.', true);
            return;
          }
          ML_STATE.pub.selectedMap[idStr] = true;
        } else {
          delete ML_STATE.pub.selectedMap[idStr];
        }
        renderMlModule();
      });
    });
    var pubSelPage = root.querySelector('#ml-pub-select-page');
    if (pubSelPage) {
      pubSelPage.addEventListener('click', function () {
        var curCount = getSelectedPubIds().length;
        (ML_STATE.pub.items || []).forEach(function (it) {
          if (curCount >= 25 || it.alreadyPublished) return;
          if (!ML_STATE.pub.selectedMap[String(it.id)]) {
            ML_STATE.pub.selectedMap[String(it.id)] = true;
            curCount += 1;
          }
        });
        renderMlModule();
      });
    }
    var pubClearSel = root.querySelector('#ml-pub-clear-sel');
    if (pubClearSel) {
      pubClearSel.addEventListener('click', function () {
        ML_STATE.pub.selectedMap = {};
        renderMlModule();
      });
    }
    var pubOpenPreview = root.querySelector('#ml-pub-open-preview');
    if (pubOpenPreview) {
      pubOpenPreview.addEventListener('click', function () {
        openPublishBatchModal();
      });
    }
    var pubPrev = root.querySelector('#ml-pub-prev');
    if (pubPrev) {
      pubPrev.addEventListener('click', function () {
        if (ML_STATE.pub.page > 1) {
          ML_STATE.pub.page -= 1;
          loadPublishCandidates(false);
        }
      });
    }
    var pubNext = root.querySelector('#ml-pub-next');
    if (pubNext) {
      pubNext.addEventListener('click', function () {
        if (ML_STATE.pub.page < ML_STATE.pub.totalPages) {
          ML_STATE.pub.page += 1;
          loadPublishCandidates(false);
        }
      });
    }

    var connectBtn = root.querySelector('#ml-btn-connect');
    if (connectBtn) {
      connectBtn.addEventListener('click', async function () {
        connectBtn.disabled = true;
        connectBtn.textContent = 'Conectando...';
        var res = await apiMl('POST', { action: 'start_oauth' });
        if (res && res.ok && res.authUrl) {
          window.location.href = res.authUrl;
        } else {
          setBanner((res && res.message) || 'No se pudo iniciar la autorización con Mercado Libre.', true);
        }
      });
    }

    var disconnectBtn = root.querySelector('#ml-btn-disconnect');
    if (disconnectBtn) {
      disconnectBtn.addEventListener('click', function () {
        openBrandConfirmModal(
          'Desconectar Mercado Libre',
          '¿Confirmás desconectar la cuenta de Mercado Libre? Se detendrá la sincronización automática hasta volver a vincularla.',
          'Desconectar',
          async function () {
            var res = await apiMl('POST', { action: 'disconnect' });
            setBanner((res && res.message) || 'Cuenta desconectada.', !(res && res.ok));
            await loadMlStatus(true);
          }
        );
      });
    }

    var importBtn = root.querySelector('#ml-btn-import');
    if (importBtn) {
      importBtn.addEventListener('click', async function () {
        importBtn.disabled = true;
        importBtn.textContent = 'Importando...';
        var res = await apiMl('POST', { action: 'import_items' });
        if (res && res.ok) {
          setBanner(
            'Importadas ' + (res.totalMlItems || 0) + ' publicaciones (' + (res.matchedCount || 0) + ' vinculadas automáticamente por SKU/código).',
            false
          );
          await loadMlStatus(true);
        } else {
          setBanner((res && res.message) || 'No se pudieron importar publicaciones.', true);
        }
      });
    }

    var syncAllBtn = root.querySelector('#ml-btn-sync-all');
    if (syncAllBtn) {
      syncAllBtn.addEventListener('click', async function () {
        syncAllBtn.disabled = true;
        syncAllBtn.textContent = 'Sincronizando...';
        var res = await apiMl('POST', { action: 'sync_items' });
        setBanner((res && res.message) || 'Sincronización finalizada.', !(res && res.ok));
        await loadMlStatus(true);
      });
    }

    var searchInp = root.querySelector('#ml-links-search');
    if (searchInp) {
      searchInp.addEventListener('input', function () {
        var pos = searchInp.selectionStart || 0;
        ML_STATE.search = searchInp.value;
        renderMlModule();
        var next = document.getElementById('ml-links-search');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (_e) {}
        }
      });
    }

    var filterSel = root.querySelector('#ml-links-filter');
    if (filterSel) {
      filterSel.addEventListener('change', function () {
        ML_STATE.filterStatus = filterSel.value || 'all';
        renderMlModule();
      });
    }

    root.querySelectorAll('[data-ml-link]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-ml-link');
        var found = ML_STATE.links.find(function (l) { return l.id === id; });
        if (found) openLinkArticleModal(found);
      });
    });

    root.querySelectorAll('[data-ml-sync-one]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-ml-sync-one');
        btn.disabled = true;
        btn.textContent = '...';
        var res = await apiMl('POST', { action: 'sync_items', linkIds: [id] });
        setBanner((res && res.message) || 'Publicación sincronizada.', !(res && res.ok));
        await loadMlStatus(true);
      });
    });

    var syncOrdersBtn = root.querySelector('#ml-btn-sync-orders');
    if (syncOrdersBtn) {
      syncOrdersBtn.addEventListener('click', async function () {
        syncOrdersBtn.disabled = true;
        syncOrdersBtn.textContent = 'Consultando...';
        var res = await apiMl('POST', { action: 'sync_orders' });
        setBanner((res && res.message) || 'Pedidos actualizados.', !(res && res.ok));
        await loadMlStatus(true);
      });
    }

    root.querySelectorAll('[data-ml-deduct]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var oid = btn.getAttribute('data-ml-deduct');
        btn.disabled = true;
        btn.textContent = '...';
        var res = await apiMl('POST', { action: 'deduct_order_stock', mlOrderId: oid });
        setBanner((res && res.message) || 'Proceso finalizado.', !(res && res.ok));
        await loadMlStatus(true);
      });
    });

    var cfgForm = root.querySelector('#ml-config-form');
    if (cfgForm) {
      function readTiersFromForm() {
        var tiers = [];
        for (var i = 0; i < 3; i++) {
          var maxEl = cfgForm.querySelector('[data-tier-max="' + i + '"]');
          var feeEl = cfgForm.querySelector('[data-tier-fee="' + i + '"]');
          var maxVal = maxEl ? parseMoneyAr(maxEl.value) : 0;
          var feeVal = feeEl ? parseMoneyAr(feeEl.value) : 0;
          if (maxVal > 0) {
            tiers.push({ maxPrice: maxVal, fee: feeVal });
          }
        }
        return tiers;
      }

      function refreshPriceSim() {
        var tiers = readTiersFromForm();
        var fromEl = cfgForm.querySelector('#ml-free-ship-from');
        if (fromEl && tiers.length > 0) {
          var maxMax = tiers.reduce(function (acc, t) { return Math.max(acc, t.maxPrice); }, 0);
          fromEl.value = fmtMoneyInputAr(maxMax + 1);
        }
        var simBaseEl = cfgForm.querySelector('#ml-sim-base');
        var simResEl = cfgForm.querySelector('#ml-sim-result');
        if (!simBaseEl || !simResEl) return;
        var baseVal = parseMoneyAr(simBaseEl.value);
        var preview = computeMlPricePreview(baseVal, {
          markupPct: Number((cfgForm.querySelector('[name="markupPct"]') || {}).value || 0),
          roundingStep: Number((cfgForm.querySelector('[name="roundingStep"]') || {}).value || 0),
          extraFixedFee: parseMoneyAr((cfgForm.querySelector('[name="extraFixedFee"]') || {}).value || 0),
          useMlFixedFeeTiers: Boolean((cfgForm.querySelector('#ml-chk-use-tiers') || {}).checked),
          mlFixedFeeTiers: tiers,
          freeShippingOffset: parseMoneyAr((cfgForm.querySelector('[name="freeShippingOffset"]') || {}).value || 0)
        });
        simResEl.textContent = fmtArs(preview);
      }

      cfgForm.querySelectorAll('[data-ml-money]').forEach(function (inp) {
        inp.addEventListener('input', function () {
          var formatted = formatLiveMoneyAr(inp.value);
          inp.value = formatted;
          refreshPriceSim();
        });
        inp.addEventListener('blur', function () {
          inp.value = fmtMoneyInputAr(parseMoneyAr(inp.value));
          refreshPriceSim();
        });
      });

      var chkTiers = cfgForm.querySelector('#ml-chk-use-tiers');
      var tiersFields = cfgForm.querySelector('#ml-tiers-fields');
      if (chkTiers && tiersFields) {
        chkTiers.addEventListener('change', function () {
          tiersFields.style.display = chkTiers.checked ? 'grid' : 'none';
          refreshPriceSim();
        });
      }

      var resetTiersBtn = cfgForm.querySelector('#ml-btn-reset-tiers');
      if (resetTiersBtn) {
        resetTiersBtn.addEventListener('click', function () {
          DEFAULT_ML_TIERS.forEach(function (t, idx) {
            var maxEl = cfgForm.querySelector('[data-tier-max="' + idx + '"]');
            var feeEl = cfgForm.querySelector('[data-tier-fee="' + idx + '"]');
            if (maxEl) maxEl.value = fmtMoneyInputAr(t.maxPrice);
            if (feeEl) feeEl.value = fmtMoneyInputAr(t.fee);
          });
          var fsEl = cfgForm.querySelector('[name="freeShippingOffset"]');
          if (fsEl) fsEl.value = '0';
          if (chkTiers && !chkTiers.checked) {
            chkTiers.checked = true;
            if (tiersFields) tiersFields.style.display = 'grid';
          }
          refreshPriceSim();
        });
      }

      ['[name="markupPct"]', '[name="roundingStep"]'].forEach(function (sel) {
        var el = cfgForm.querySelector(sel);
        if (el) {
          el.addEventListener('input', refreshPriceSim);
          el.addEventListener('change', refreshPriceSim);
        }
      });

      cfgForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        var submitBtn = cfgForm.querySelector('#ml-btn-save-cfg');
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Guardando...';
        }
        var fd = new FormData(cfgForm);
        var res = await apiMl('POST', {
          action: 'save_config',
          baseList: String(fd.get('baseList') || 'minorista'),
          markupPct: Number(fd.get('markupPct') || 0),
          roundingStep: Number(fd.get('roundingStep') || 100),
          extraFixedFee: parseMoneyAr((cfgForm.querySelector('[name="extraFixedFee"]') || {}).value || 0),
          useMlFixedFeeTiers: Boolean((cfgForm.querySelector('#ml-chk-use-tiers') || {}).checked),
          mlFixedFeeTiers: readTiersFromForm(),
          freeShippingOffset: parseMoneyAr((cfgForm.querySelector('[name="freeShippingOffset"]') || {}).value || 0),
          minStockBuffer: Number(fd.get('minStockBuffer') || 0),
          autoSyncStock: Boolean(cfgForm.querySelector('[name="autoSyncStock"]').checked),
          autoSyncPrice: Boolean(cfgForm.querySelector('[name="autoSyncPrice"]').checked),
          autoPauseOnZeroStock: Boolean(cfgForm.querySelector('[name="autoPauseOnZeroStock"]').checked),
          autoDeductStockOnOrder: Boolean(cfgForm.querySelector('[name="autoDeductStockOnOrder"]').checked)
        });
        setBanner((res && res.message) || 'Reglas guardadas.', !(res && res.ok));
        await loadMlStatus(true);
      });
    }
  }

  function handleOAuthReturnParams() {
    try {
      var sp = new URLSearchParams(window.location.search || '');
      var mlConnected = sp.get('ml_connected');
      var mlError = sp.get('ml_error');
      var mlUser = sp.get('ml_user') || '';
      if (!mlConnected && !mlError) return;

      if (mlConnected === '1') {
        ML_STATE.bannerMsg = 'Cuenta de Mercado Libre conectada correctamente' + (mlUser ? ' (@' + mlUser + ').' : '.');
        ML_STATE.bannerIsError = false;
      } else if (mlError) {
        ML_STATE.bannerMsg = mlError;
        ML_STATE.bannerIsError = true;
      }

      sp.delete('ml_connected');
      sp.delete('ml_error');
      sp.delete('ml_user');
      var cleanUrl = window.location.pathname + (sp.toString() ? '?' + sp.toString() : '') + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);

      setTimeout(function () {
        var card = document.getElementById('card-carrito-mercadolibre');
        if (card) card.click();
      }, 650);
    } catch (_e) {}
  }

  function initMercadoLibreModule() {
    document.addEventListener('click', function (ev) {
      var target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      var opener = target.closest('[data-open-section="sec-carrito-mercadolibre"]');
      if (opener) {
        setTimeout(function () {
          loadMlStatus(false);
        }, 40);
      }
    });
    handleOAuthReturnParams();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMercadoLibreModule);
  } else {
    initMercadoLibreModule();
  }
})();
