/* ==========================================================================
   SUBMÓDULO CARRITO WEB · MERCADO LIBRE (STOCK, PRECIOS Y PEDIDOS)
   Integración multi-tenant OAuth 2.0 + PKCE + Webhooks · MiniSistema ERP
   ========================================================================== */
(function () {
  'use strict';

  var ML_STATE = {
    loading: false,
    loaded: false,
    tab: 'links', // 'links' | 'orders' | 'config'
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
    bannerIsError: false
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

  function fmtNum(num) {
    var n = Number(num);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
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
    renderMlModule();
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
    renderMlModule();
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
      '.ml-btn--outline{background:var(--bg-card,#fff);color:var(--text-primary,#112D3A);border-color:var(--border-subtle,#cbd5e1);}' +
      '.ml-btn--danger{background:rgba(239,68,68,0.08);color:#b91c1c;border-color:rgba(239,68,68,0.35);}' +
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
      '.ml-tabs{display:flex;gap:0.45rem;flex-wrap:wrap;}' +
      '.ml-tab{height:38px;padding:0 1rem;border-radius:10px;border:1.5px solid var(--border-subtle,#cbd5e1);background:var(--bg-card,#fff);color:var(--text-primary,#112D3A);font-weight:800;font-size:0.83rem;cursor:pointer;}' +
      '.ml-tab.is-active{background:#112D3A;color:#fff;border-color:#112D3A;}' +
      '.ml-input,.ml-select{width:100%;height:38px;padding:0 0.75rem;border-radius:10px;border:1.5px solid var(--border-subtle,#cbd5e1);background:var(--bg-card,#fff);color:var(--text-primary,#112D3A);font-size:0.86rem;box-sizing:border-box;}' +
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
      '.ml-modal-ft{display:flex;justify-content:flex-end;gap:0.5rem;padding:0.8rem 1.15rem;border-top:1px solid var(--border-subtle,#e2e8f0);}';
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
    var rule = (cfg && cfg.priceRule) || { baseList: 'minorista', markupPct: 20, roundingStep: 10 };
    return (
      '<form id="ml-config-form" class="ml-card" style="display:grid;gap:1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0.75rem;">' +
          '<div>' +
            '<label class="ml-label">Lista de precio base ERP</label>' +
            '<select class="ml-select" name="baseList">' +
              '<option value="minorista"' + (rule.baseList !== 'mayorista' ? ' selected' : '') + '>Minorista (Lista 1)</option>' +
              '<option value="mayorista"' + (rule.baseList === 'mayorista' ? ' selected' : '') + '>Mayorista (Lista 2)</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ml-label">Recargo para Mercado Libre (%)</label>' +
            '<input type="number" step="0.5" min="-90" max="500" class="ml-input" name="markupPct" value="' + esc(rule.markupPct) + '">' +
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
            '<input type="number" step="1" min="0" max="999" class="ml-input" name="minStockBuffer" value="' + esc((cfg && cfg.minStockBuffer) || 0) + '">' +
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
      ML_STATE.tab === 'orders'
        ? renderOrdersTab(cfg)
        : ML_STATE.tab === 'config'
          ? renderConfigTab(cfg)
          : renderLinksTab(cfg);

    root.innerHTML =
      '<div class="ml-wrap">' +
        bannerHtml +
        '<div class="ml-card">' +
          '<div class="ml-header-bar">' +
            '<div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">' +
              '<strong style="font-size:1.02rem;">Mercado Libre</strong>' +
              statusPill +
            '</div>' +
            '<div class="ml-actions-row">' +
              (isConnected
                ? '<button type="button" class="ml-btn ml-btn--outline" id="ml-btn-import">Importar Publicaciones ML</button>' +
                  '<button type="button" class="ml-btn ml-btn--primary" id="ml-btn-sync-all">Sincronizar Todo</button>' +
                  '<button type="button" class="ml-btn ml-btn--danger" id="ml-btn-disconnect">Desconectar</button>'
                : '<button type="button" class="ml-btn ml-btn--primary" id="ml-btn-connect"' + (ML_STATE.platformConfigured ? '' : ' disabled') + '>Conectar Mercado Libre</button>') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="ml-kpis">' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Publicaciones ML</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.totalLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Vinculadas al ERP</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.matchedLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Sin Vincular</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.unmatchedLinks)) + '</div></div>' +
          '<div class="ml-kpi"><div class="ml-kpi-label">Pedidos ML</div><div class="ml-kpi-val">' + esc(fmtNum(ML_STATE.summary.totalOrders)) + '</div></div>' +
        '</div>' +
        '<div class="ml-tabs">' +
          '<button type="button" class="ml-tab' + (ML_STATE.tab === 'links' ? ' is-active' : '') + '" data-ml-tab="links">Publicaciones y Vínculos</button>' +
          '<button type="button" class="ml-tab' + (ML_STATE.tab === 'orders' ? ' is-active' : '') + '" data-ml-tab="orders">Pedidos Mercado Libre</button>' +
          '<button type="button" class="ml-tab' + (ML_STATE.tab === 'config' ? ' is-active' : '') + '" data-ml-tab="config">Reglas de Sincronización</button>' +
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
        renderMlModule();
      });
    });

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
          roundingStep: Number(fd.get('roundingStep') || 10),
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
