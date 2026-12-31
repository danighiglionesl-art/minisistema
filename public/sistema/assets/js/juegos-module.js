/* ==========================================================================
   MÓDULO: JUEGOS Y SORTEOS — MINISISTEMA ERP
   Orden anclado:
     1. Jugar Ahora (siempre vinculado al juego vigente, con DNI + 3x3 vertical + Pantalla Completa Windows)
     2. Códigos y Canjes (seguimiento SL-0001, DNI, estado Web, canje en Facturador)
     3+. Cada juego y sus parámetros (Slots, Rueda de la Fortuna, Bingo...)
   ========================================================================== */
(function () {
  'use strict';

  var JSTATE = {
    sub: 'jugar',
    playGameOverride: null,
    trucoInstance: null,
    ruletaInstance: null,
    ruletaCasinoInstance: null,
    poolInstance: null,
    db: null,
    summary: null,
    loading: false,
    codeSearch: '',
    codeFilter: 'ALL',
    spinning: false,
    canjeArticulos: null,
    saleArticulos: null,
    negro11Data: null,
    negro11Loading: false,
    negro11Search: '',
    negro11Drawing: false
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtArs(v) {
    var n = Number(v) || 0;
    return n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtInt(v) {
    return (Number(v) || 0).toLocaleString('es-AR');
  }

  function fmtPct(qty, total) {
    var t = Number(total) || 0;
    if (t <= 0) return '0,0%';
    var pct = ((Number(qty) || 0) / t) * 100;
    return pct.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + '%';
  }

  function fmtDateShort(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    return (
      String(d.getDate()).padStart(2, '0') + '/' +
      String(d.getMonth() + 1).padStart(2, '0') + '/' +
      d.getFullYear() + ' ' +
      String(d.getHours()).padStart(2, '0') + ':' +
      String(d.getMinutes()).padStart(2, '0')
    );
  }

  function fmtDateOnly(iso) {
    if (!iso) return '—';
    var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + '/' + m[2] + '/' + m[1];
    return String(iso).slice(0, 10);
  }

  function isBaseTenant() {
    return Boolean(window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.isBase);
  }

  function isCasaNuevaTenant() {
    var boot = window.__ERP_TENANT_BOOT__;
    if (boot && boot.slug) return String(boot.slug).toLowerCase() === 'casanueva';
    return /cn\.com\.ar/i.test(window.location.hostname || '');
  }

  function getClientesApiUrl() {
    var boot = window.__ERP_TENANT_BOOT__;
    if (boot && !boot.isBase && boot.optionType === 2 && boot.slug) {
      return '/' + encodeURIComponent(boot.slug) + '/api/clientes.php';
    }
    return '/sistema/api/clientes.php';
  }

  async function apiClientesConvenio(payload) {
    var u = getActiveUser();
    var headers = { 'Content-Type': 'application/json' };
    if (u && u.username) headers['X-ERP-User'] = u.username;
    var res = await fetch(getClientesApiUrl(), {
      method: 'POST',
      credentials: 'include',
      headers: headers,
      body: JSON.stringify(payload || {})
    });
    var json = await res.json().catch(function () {
      return { ok: false, message: 'Respuesta inválida del servidor' };
    });
    if (!res.ok && json.ok !== false) json.ok = false;
    return json;
  }

  function getAccentColor() {
    return isBaseTenant() ? '#56D7A1' : 'var(--gold-main, var(--ms-accent, #d4a017))';
  }

  function getApiUrl() {
    var boot = window.__ERP_TENANT_BOOT__;
    if (boot && !boot.isBase && boot.optionType === 2 && boot.slug) {
      return '/' + encodeURIComponent(boot.slug) + '/api/juegos.php';
    }
    return '/sistema/api/juegos.php';
  }

  function getCarritoJuegosUrl(fullscreen) {
    var boot = window.__ERP_TENANT_BOOT__;
    var base = (boot && boot.carritoUrl) || (window.location.origin + '/carrito');
    return base.replace(/\/$/, '') + '?sec=juegos-sorteos' + (fullscreen ? '&kiosco=1' : '');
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

  async function apiJuegos(method, payload, query) {
    var u = getActiveUser();
    var headers = { 'Content-Type': 'application/json' };
    if (u && u.username) headers['X-ERP-User'] = u.username;
    var url = getApiUrl() + (query ? '?' + query : '');
    var opts = { method: method || 'GET', credentials: 'include', headers: headers };
    if (payload) opts.body = JSON.stringify(payload);
    var res = await fetch(url, opts);
    var json = await res.json().catch(function () {
      return { ok: false, message: 'Respuesta inválida del servidor' };
    });
    if (!res.ok && json.ok !== false) json.ok = false;
    return json;
  }

  function showToast(msg, isErr) {
    var hostParent = document.fullscreenElement || document.body;
    var el = document.getElementById('ms-juegos-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ms-juegos-toast';
      el.style.cssText =
        'position:fixed;bottom:1.25rem;right:1.25rem;z-index:99999;padding:0.75rem 1.15rem;border-radius:10px;font-weight:700;font-size:0.86rem;box-shadow:0 10px 28px rgba(0,0,0,0.22);max-width:440px;transition:opacity 0.2s;';
    }
    if (el.parentNode !== hostParent) {
      hostParent.appendChild(el);
    }
    var base = isBaseTenant();
    el.style.background = isErr ? '#dc2626' : (base ? '#112D3A' : 'var(--bg-card, #18181b)');
    el.style.color = isErr ? '#ffffff' : (base ? '#ffffff' : 'var(--text-primary, #ffffff)');
    el.style.borderLeft = isErr ? '4px solid #fecaca' : '4px solid ' + (base ? '#56D7A1' : 'var(--gold, #d4a017)');
    el.textContent = msg;
    el.style.opacity = '1';
    el.style.display = 'block';
    clearTimeout(window.__MS_JUEGOS_TOAST_T);
    window.__MS_JUEGOS_TOAST_T = setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () { el.style.display = 'none'; }, 220);
    }, 3400);
  }

  function openConfirmDialog(title, message, confirmLabel, onConfirm) {
    var dlg = document.getElementById('ms-juegos-confirm-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-confirm-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '440px';
      document.body.appendChild(dlg);
    }
    var brandLogo = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.logoSymbolUrl) || '';
    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;gap:0.65rem;">' +
        (brandLogo ? '<img src="' + esc(brandLogo) + '" alt="" style="width:28px;height:28px;object-fit:contain;border-radius:6px;">' : '') +
        '<h3 style="margin:0;font-size:1rem;">' + esc(title) + '</h3>' +
      '</div>' +
      '<div class="dialog-body" style="padding:1rem 1.25rem;font-size:0.9rem;color:var(--text-primary);">' +
        esc(message) +
      '</div>' +
      '<div class="dialog-footer" style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;padding:0.85rem 1.25rem;border-top:1px solid var(--border-subtle);">' +
        '<button type="button" class="btn-secondary" id="ms-jg-cfm-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
        '<button type="button" class="btn-primary" id="ms-jg-cfm-ok" style="width:100%;height:40px;justify-content:center;">' + esc(confirmLabel || 'Confirmar') + '</button>' +
      '</div>';
    dlg.querySelector('#ms-jg-cfm-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#ms-jg-cfm-ok').addEventListener('click', function () {
      dlg.close();
      if (typeof onConfirm === 'function') onConfirm();
    });
    if (!dlg.open) dlg.showModal();
  }

  function injectSlots3x3Styles() {
    if (document.getElementById('ms-slots-3x3-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-slots-3x3-styles';
    style.textContent =
      '.erp-slots-cabinet{--slot-cell:clamp(84px,13vw,122px);position:relative;background:#1c1c1e;color:#f8fafc;border:none;border-radius:20px;padding:1.35rem;display:flex;flex-direction:column;align-items:center;gap:1.1rem;max-width:780px;margin:0 auto;box-shadow:0 16px 40px rgba(0,0,0,0.28);}' +
      '.erp-slots-cabinet .ms-rc-counter{background:rgba(255,255,255,0.08);border-color:rgba(255,255,255,0.22);color:#f8fafc;}' +
      '.erp-slots-cabinet .ms-rc-status{color:#f8fafc;}' +
      '.erp-slots-cabinet:fullscreen{--slot-cell:clamp(96px,15.5vh,148px);max-width:none;width:100vw;height:100dvh;border-radius:0;border:none;justify-content:center;padding:clamp(1rem,2.5vw,2rem);overflow-y:auto;background:var(--bg-page,#111827);}' +
      '@media (min-width:900px){' +
        '.erp-slots-cabinet{--slot-cell:clamp(130px,17vh,176px);max-width:940px;padding:1.5rem 1.75rem;}' +
        '.erp-slots-cabinet:fullscreen{--slot-cell:clamp(150px,21vh,214px);}' +
      '}' +
      '.erp-slots-topbar{width:100%;display:flex;align-items:center;justify-content:flex-end;gap:0.5rem;}' +
      '.erp-slots-cabinet:fullscreen .erp-slots-topbar{position:fixed;top:1rem;right:1.25rem;width:auto;z-index:20;}' +
      '.erp-slots-controls{width:min(100%,calc(var(--slot-cell) * 3 + 36px));display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;box-sizing:border-box;}' +
      '.erp-slots-controls-field{display:flex;flex-direction:column;gap:0.35rem;min-width:0;}' +
      '.erp-slots-frame{position:relative;width:min(100%,calc(var(--slot-cell) * 3 + 36px));padding:10px;border-radius:18px;background:linear-gradient(180deg,#18181b 0%,#27272a 50%,#18181b 100%);border:3px solid var(--slots-accent,#d4a017);box-shadow:inset 0 0 24px rgba(0,0,0,0.65),0 10px 28px rgba(0,0,0,0.28);box-sizing:border-box;}' +
      '.erp-slots-payline{position:absolute;left:-6px;right:-6px;top:calc(10px + var(--slot-cell));height:var(--slot-cell);border-top:2.5px solid var(--slots-accent,#d4a017);border-bottom:2.5px solid var(--slots-accent,#d4a017);background:rgba(212,160,23,0.08);pointer-events:none;z-index:4;border-radius:8px;transition:border-color 0.25s,box-shadow 0.25s,background 0.25s;}' +
      '.erp-slots-payline.is-win{border-color:#22c55e;background:rgba(34,197,94,0.14);box-shadow:0 0 24px rgba(34,197,94,0.45);}' +
      '.erp-slots-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;position:relative;z-index:2;}' +
      '.erp-slots-col{height:calc(var(--slot-cell) * 3);overflow:hidden;border-radius:12px;background:#ffffff;box-shadow:inset 0 12px 18px rgba(0,0,0,0.18),inset 0 -12px 18px rgba(0,0,0,0.18);position:relative;}' +
      '.erp-slots-strip{display:flex;flex-direction:column;will-change:transform;}' +
      '.erp-slots-cell{height:var(--slot-cell);width:100%;flex:0 0 var(--slot-cell);box-sizing:border-box;padding:6px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border-bottom:1px solid #f1f5f9;text-align:center;background:#ffffff;overflow:hidden;}' +
      '.erp-slots-cell-media{width:calc(var(--slot-cell) - 28px);height:calc(var(--slot-cell) - 28px);max-width:100%;max-height:calc(var(--slot-cell) - 24px);aspect-ratio:1/1;flex:0 0 auto;border-radius:10px;border:1px solid #e5e7eb;background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden;padding:3px;box-sizing:border-box;}' +
      '.erp-slots-cell-media img{width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;object-position:center;display:block;}' +
      '.erp-slots-cell > img{width:calc(var(--slot-cell) - 28px);height:calc(var(--slot-cell) - 28px);max-width:100%;aspect-ratio:1/1;object-fit:contain;object-position:center;border-radius:10px;border:1px solid #e5e7eb;background:#ffffff;padding:3px;box-sizing:border-box;}' +
      '.erp-slots-cell-ico{font-size:clamp(1.25rem,2.6vw,1.95rem);font-weight:900;line-height:1.05;color:#111827;}' +
      '.erp-slots-cell-lbl{font-size:0.68rem;font-weight:800;line-height:1.1;color:#374151;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
      '#ms-juegos-premio-dialog [hidden],#sec-juegos-workspace [hidden]{display:none !important;}' +
      '#jg-pm-form .jg-pm-row{display:grid;gap:0.75rem;align-items:end;}' +
      '#jg-pm-form .jg-pm-row > div{min-width:0;}' +
      '#jg-pm-form .form-label{display:block;font-size:0.76rem;line-height:1.25;margin-block-end:0.3rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#jg-pm-val-wrap{gap:0.65rem;align-items:end;}' +
      '#jg-pm-val-wrap .form-label{font-size:0.72rem;letter-spacing:-0.01em;}' +
      '#sec-juegos-workspace .catalog-toolbar{align-items:end;}' +
      '#sec-juegos-workspace .catalog-toolbar > div{min-width:0;}' +
      '#sec-juegos-workspace .catalog-toolbar .toolbar-label{display:block;font-size:0.76rem;line-height:1.25;margin-block-end:0.3rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}';
    document.head.appendChild(style);
  }

  var PRODUCT_IMG_BASE =
    'https://ghrxmirhilrlveqyyscq.supabase.co/storage/v1/object/public/erp-product-images/';

  function resolveArticleImageUrl(art) {
    if (!art) return '';
    if (
      window.__ERP_AM_BRIDGE__ &&
      typeof window.__ERP_AM_BRIDGE__.resolveArticleImageUrl === 'function'
    ) {
      try {
        var resolved = window.__ERP_AM_BRIDGE__.resolveArticleImageUrl(art);
        if (resolved && resolved.url) return String(resolved.url);
      } catch (_e) {}
    }
    if (art.im) {
      var raw = String(art.im).trim();
      if (
        /^https?:\/\//i.test(raw) ||
        raw.indexOf('/') === 0 ||
        raw.indexOf('assets/') === 0 ||
        raw.indexOf('data:image/') === 0
      ) {
        return raw;
      }
      return PRODUCT_IMG_BASE + encodeURIComponent(raw);
    }
    return '';
  }

  function cropImageFileToSquareDataUrl(file, size) {
    var target = size || 400;
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('No se pudo leer la imagen.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Imagen inválida.')); };
        img.onload = function () {
          var canvas = document.createElement('canvas');
          canvas.width = target;
          canvas.height = target;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, target, target);
          var iw = img.naturalWidth || img.width || 1;
          var ih = img.naturalHeight || img.height || 1;
          var isNearlySquare = Math.abs(iw / ih - 1) <= 0.03;
          var pad = isNearlySquare ? 0 : Math.round(target * 0.04);
          var maxDim = target - pad * 2;
          var scale = Math.min(maxDim / iw, maxDim / ih);
          var dw = Math.round(iw * scale);
          var dh = Math.round(ih * scale);
          var dx = Math.floor((target - dw) / 2);
          var dy = Math.floor((target - dh) / 2);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, iw, ih, dx, dy, dw, dh);
          var out = canvas.toDataURL('image/webp', 0.88);
          if (!out || out.indexOf('data:image/webp') !== 0) {
            out = canvas.toDataURL('image/jpeg', 0.88);
          }
          resolve(out);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function getCatalogArticlesForPicker() {
    var byId = new Map();
    if (Array.isArray(JSTATE.canjeArticulos)) {
      JSTATE.canjeArticulos.forEach(function (a) {
        if (
          a &&
          Number(a.id) > 0 &&
          Number(a.bl) !== 1 &&
          Number(a.cfid) === 1 &&
          Number(a.sf) > 0
        ) {
          byId.set(Number(a.id), a);
        }
      });
    }
    var bridgeState =
      window.__ERP_AM_BRIDGE__ && typeof window.__ERP_AM_BRIDGE__.getState === 'function'
        ? window.__ERP_AM_BRIDGE__.getState()
        : null;
    var memList =
      bridgeState && Array.isArray(bridgeState.articulos) ? bridgeState.articulos : [];
    if (memList.length > 0) {
      memList.forEach(function (a) {
        if (!a || Number(a.id) <= 0) return;
        if (Number(a.bl) === 1 || Number(a.cfid) !== 1 || Number(a.sf) <= 0) {
          byId.delete(Number(a.id));
        } else {
          byId.set(Number(a.id), a);
        }
      });
    }
    var cfid = Array.from(byId.values()).sort(function (a, b) {
      return String(a.n || '').localeCompare(String(b.n || ''), 'es-AR', { sensitivity: 'base' });
    });
    return { all: cfid, cfid: cfid };
  }

  async function ensureCatalogLoadedForPicker(forceRefresh) {
    try {
      var res = await apiJuegos('GET', null, 'action=canje_catalog');
      if (res && res.ok && Array.isArray(res.articulos)) {
        JSTATE.canjeArticulos = res.articulos;
        return;
      }
    } catch (_e) {}
    if (
      forceRefresh ||
      !Array.isArray(JSTATE.canjeArticulos) ||
      JSTATE.canjeArticulos.length === 0
    ) {
      if (
        window.__ERP_AM_BRIDGE__ &&
        typeof window.__ERP_AM_BRIDGE__.loadCatalogDatabase === 'function'
      ) {
        try {
          await window.__ERP_AM_BRIDGE__.loadCatalogDatabase();
        } catch (_e2) {}
      }
    }
  }

  function isCurrentUserAdmin() {
    var u = getActiveUser();
    if (!u) return false;
    var uname = String(u.username || '').trim().toLowerCase();
    if (uname === 'danielg') return true;
    var role = String(u.role || '').trim().toLowerCase();
    return role === 'administrador general' || role === 'administrador';
  }

  function openCycleReportPopup(reports, opts) {
    var list = Array.isArray(reports) ? reports.filter(Boolean) : (reports ? [reports] : []);
    if (list.length === 0) return;
    if (document.fullscreenElement) return;
    var isHistoricalView = Boolean(opts && opts.historicalView);

    var dlg = document.getElementById('ms-juegos-cycle-report-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-cycle-report-dialog';
      dlg.className = 'erp-dialog';
      document.body.appendChild(dlg);
    }
    if (dlg.open && !isHistoricalView) return;
    dlg.style.maxWidth = '640px';
    dlg.style.width = 'min(95vw, 640px)';

    var boot = window.__ERP_TENANT_BOOT__ || {};
    var brandLogo = boot.logoSymbolUrl || (boot.isBase ? '/sistema/assets/img/minisistema/icon-192.png' : '/sistema/assets/img/casanueva/icon-192.png');
    var activeIdx = 0;

    function renderReportContent() {
      var rep = list[activeIdx] || list[0];
      var detList = Array.isArray(rep.detallePremios) ? rep.detallePremios : [];
      var rowsHtml = detList.length === 0
        ? '<tr><td colspan="4" class="table-loading-cell">Sin premios ganadores configurados en el ciclo.</td></tr>'
        : detList.map(function (d) {
            return (
              '<tr>' +
                '<td><strong>' + esc(d.nombre) + '</strong></td>' +
                '<td style="white-space:nowrap;">' + esc(tipoLabel(d.tipo)) + '</td>' +
                '<td style="text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;">' + fmtInt(d.previstos) + '</td>' +
                '<td style="text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;"><strong>' + fmtInt(d.otorgados) + '</strong></td>' +
              '</tr>'
            );
          }).join('');

      var switcherHtml = list.length > 1
        ? '<div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.75rem;">' +
            list.map(function (r, idx) {
              var cls = idx === activeIdx ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
              return '<button type="button" class="' + cls + '" data-jg-rep-tab="' + idx + '" style="height:32px;padding:0 0.7rem;width:auto;">Ciclo #' + fmtInt(r.cicloNumero) + '</button>';
            }).join('') +
          '</div>'
        : '';

      var footerBtnsHtml = isHistoricalView
        ? '<button type="button" class="btn-primary" id="jg-cr-ok" style="width:100%;height:40px;justify-content:center;">Cerrar</button>'
        : '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;width:100%;">' +
            '<button type="button" class="btn-secondary" id="jg-cr-go-premios" style="width:100%;height:40px;justify-content:center;">Ir a Premios</button>' +
            '<button type="button" class="btn-primary" id="jg-cr-ok" style="width:100%;height:40px;justify-content:center;">Entendido</button>' +
          '</div>';

      dlg.innerHTML =
        '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
          '<div style="display:flex;align-items:center;gap:0.6rem;">' +
            '<img src="' + esc(brandLogo) + '" alt="" style="width:30px;height:30px;object-fit:contain;border-radius:7px;">' +
            '<h3 style="margin:0;font-size:1.02rem;">Ciclo #' + fmtInt(rep.cicloNumero) + ' Completado · Juegos y Sorteos</h3>' +
          '</div>' +
          '<button type="button" class="btn-close-dialog" id="jg-cr-close" aria-label="Cerrar">✕</button>' +
        '</div>' +
        '<div class="dialog-body" style="padding:1rem 1.15rem;max-height:70vh;overflow-y:auto;">' +
          switcherHtml +
          '<div class="kpi-strip" style="margin-bottom:0.85rem;grid-template-columns:repeat(2,minmax(0,1fr));gap:0.6rem;">' +
            '<div class="kpi-box kpi-box--gold">' +
              '<span class="kpi-label">Nuevo Ciclo Activo</span>' +
              '<strong class="kpi-value">Ciclo #' + fmtInt(rep.siguienteCicloNumero || (Number(rep.cicloNumero) + 1)) + '</strong>' +
              '<span class="kpi-sub">Reiniciado automáticamente</span>' +
            '</div>' +
            '<div class="kpi-box">' +
              '<span class="kpi-label">Jugadas del Ciclo</span>' +
              '<strong class="kpi-value">' + fmtInt(rep.jugadasRealizadas) + ' / ' + fmtInt(rep.jugadasPrevistas) + '</strong>' +
              '<span class="kpi-sub">Cierre: ' + esc(rep.juegoFinalNombre || 'Juegos') + '</span>' +
            '</div>' +
            '<div class="kpi-box">' +
              '<span class="kpi-label">Premios Otorgados</span>' +
              '<strong class="kpi-value">' + fmtInt(rep.totalPremiosOtorgados) + ' / ' + fmtInt(rep.totalPremiosPrevistos) + '</strong>' +
              '<span class="kpi-sub">' + esc(fmtPct(rep.totalPremiosOtorgados, rep.jugadasRealizadas)) + ' de las jugadas</span>' +
            '</div>' +
            '<div class="kpi-box">' +
              '<span class="kpi-label">Siga Participando</span>' +
              '<strong class="kpi-value">' + fmtInt(rep.totalSigaParticipando) + '</strong>' +
              '<span class="kpi-sub">' + esc(fmtPct(rep.totalSigaParticipando, rep.jugadasRealizadas)) + ' de las jugadas</span>' +
            '</div>' +
          '</div>' +
          '<div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:0.75rem;display:flex;justify-content:space-between;flex-wrap:wrap;gap:0.4rem;">' +
            '<span>Inicio: <strong>' + esc(fmtDateShort(rep.iniciadoAt)) + '</strong></span>' +
            '<span>Cierre: <strong>' + esc(fmtDateShort(rep.finalizadoAt)) + '</strong></span>' +
          '</div>' +
          '<div class="table-wrapper" style="max-height:260px;overflow-y:auto;">' +
            '<table class="catalog-table">' +
              '<thead><tr>' +
                '<th>Premio</th>' +
                '<th>Tipo</th>' +
                '<th style="text-align:right;">Previstos</th>' +
                '<th style="text-align:right;">Otorgados</th>' +
              '</tr></thead>' +
              '<tbody>' + rowsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>' +
        '<div class="dialog-footer" style="padding:0.85rem 1.15rem;border-top:1px solid var(--border-subtle);display:flex;justify-content:center;">' +
          footerBtnsHtml +
        '</div>';

      dlg.querySelectorAll('[data-jg-rep-tab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          activeIdx = parseInt(btn.getAttribute('data-jg-rep-tab') || '0', 10) || 0;
          renderReportContent();
        });
      });

      var ackAndClose = async function (openPremiosAfter) {
        if (!isHistoricalView) {
          var ids = list.map(function (r) { return r && r.id; }).filter(Boolean);
          try {
            var ackRes = await apiJuegos('POST', { action: 'ack_cycle_reports', reportIds: ids });
            if (ackRes && ackRes.ok && ackRes.db) {
              JSTATE.db = ackRes.db;
              JSTATE.summary = ackRes.summary || JSTATE.summary;
            }
          } catch (_e) {}
        }
        try { if (dlg.open) dlg.close(); } catch (_e2) {}
        if (openPremiosAfter) {
          openJuegosSubmodule('premios');
        }
      };

      var closeX = dlg.querySelector('#jg-cr-close');
      var okBtn = dlg.querySelector('#jg-cr-ok');
      var goBtn = dlg.querySelector('#jg-cr-go-premios');
      if (closeX) closeX.addEventListener('click', function () { ackAndClose(false); });
      if (okBtn) okBtn.addEventListener('click', function () { ackAndClose(false); });
      if (goBtn) goBtn.addEventListener('click', function () { ackAndClose(true); });
    }

    renderReportContent();
    if (!dlg.open) dlg.showModal();
  }

  async function checkJuegosCycleReportsForAdmin() {
    if (!isCurrentUserAdmin()) return;
    if (document.fullscreenElement) return;
    try {
      var res = await apiJuegos('GET', null, 'action=pending_cycle_reports');
      if (res && res.ok && Array.isArray(res.reports) && res.reports.length > 0) {
        openCycleReportPopup(res.reports, { historicalView: false });
      }
    } catch (_e) {}
  }

  async function refreshAdminState() {
    JSTATE.loading = true;
    renderWorkspace();
    var res = await apiJuegos('GET', null, 'action=admin_state');
    JSTATE.loading = false;
    if (!res.ok) {
      showToast(res.message || 'No se pudo cargar Juegos y Sorteos.', true);
      renderWorkspace();
      return;
    }
    JSTATE.db = res.db;
    JSTATE.summary = res.summary;
    renderWorkspace();
    if (
      JSTATE.sub !== 'jugar' &&
      isCurrentUserAdmin() &&
      Array.isArray(res.pendingCycleReports) &&
      res.pendingCycleReports.length > 0
    ) {
      openCycleReportPopup(res.pendingCycleReports, { historicalView: false });
    }
  }

  function openJuegosSubmodule(subKey, opts) {
    if (
      subKey === 'convenio_negro11' &&
      typeof window.__MS_HAS_MODULE_ACCESS__ === 'function' &&
      !window.__MS_HAS_MODULE_ACCESS__('juegos_sorteos', 'juegos_sorteos:convenio_negro11')
    ) {
      showToast('No tenés permiso asignado para acceder a Convenio Negro el 11.', true);
      return;
    }
    JSTATE.sub = subKey || 'jugar';
    if (JSTATE.sub === 'vigente') JSTATE.sub = 'slots';
    if (JSTATE.sub === 'jugar') {
      JSTATE.playGameOverride = (opts && opts.playGame) ? opts.playGame : null;
    } else {
      JSTATE.playGameOverride = null;
    }
    if (JSTATE.trucoInstance && typeof JSTATE.trucoInstance.destroy === 'function') {
      JSTATE.trucoInstance.destroy();
      JSTATE.trucoInstance = null;
    }
    if (JSTATE.ruletaInstance && typeof JSTATE.ruletaInstance.destroy === 'function') {
      JSTATE.ruletaInstance.destroy();
      JSTATE.ruletaInstance = null;
    }
    if (JSTATE.ruletaCasinoInstance && typeof JSTATE.ruletaCasinoInstance.destroy === 'function') {
      JSTATE.ruletaCasinoInstance.destroy();
      JSTATE.ruletaCasinoInstance = null;
    }
    if (JSTATE.poolInstance && typeof JSTATE.poolInstance.destroy === 'function') {
      JSTATE.poolInstance.destroy();
      JSTATE.poolInstance = null;
    }
    if (JSTATE.bingoInstance && typeof JSTATE.bingoInstance.destroy === 'function') {
      JSTATE.bingoInstance.destroy();
      JSTATE.bingoInstance = null;
    }
    if (typeof window.__MS_SWITCH_SECTION__ === 'function') {
      window.__MS_SWITCH_SECTION__('sec-juegos-workspace');
    } else {
      var menuSec = document.getElementById('sec-menu-juegos');
      var wsSec = document.getElementById('sec-juegos-workspace');
      document.querySelectorAll('.erp-section').forEach(function (s) { s.hidden = true; });
      if (menuSec) menuSec.hidden = true;
      if (wsSec) wsSec.hidden = false;
    }

    var titles = {
      jugar: 'Jugar Ahora',
      codigos: 'Códigos y Canjes',
      premios: 'Premios',
      slots: 'Slots',
      truco: 'Truco',
      ruleta: 'Rueda de la Fortuna',
      ruleta_casino: 'Ruleta',
      pool: 'Pool',
      bingo: 'Bingo',
      convenio_negro11: 'Convenio Negro el 11'
    };
    var subTitle = titles[JSTATE.sub] || 'Jugar Ahora';
    var bc = document.getElementById('juegos-workspace-breadcrumb');
    if (bc) {
      bc.innerHTML = 'Juegos y Sorteos · <strong>' + esc(subTitle) + '</strong>';
    }
    var topbarBackBtn = document.getElementById('btn-topbar-back-facturacion');
    if (topbarBackBtn) {
      topbarBackBtn.hidden = false;
      topbarBackBtn.setAttribute('data-open-section', 'sec-menu-juegos');
      topbarBackBtn.textContent = '← Atrás';
    }
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) {
      topbarModInd.hidden = false;
      topbarModInd.textContent = 'Juegos y Sorteos · ' + subTitle;
    }
    refreshAdminState();
  }

  function normalizeSearchText(str) {
    try {
      return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    } catch (_e) {
      return String(str || '').toLowerCase();
    }
  }

  function getMemSaleArticles() {
    var bridgeState =
      window.__ERP_AM_BRIDGE__ && typeof window.__ERP_AM_BRIDGE__.getState === 'function'
        ? window.__ERP_AM_BRIDGE__.getState()
        : null;
    var memList =
      bridgeState && Array.isArray(bridgeState.articulos) ? bridgeState.articulos : [];
    if (memList.length === 0) return null;
    return memList.filter(function (a) {
      return a && Number(a.id) > 0 && Number(a.id) !== 4407 && Number(a.bl) !== 1 && Number(a.sf) > 0;
    });
  }

  async function searchSaleArticlesForPicker(queryStr, usedArtIds, selectedArt) {
    var q = normalizeSearchText(String(queryStr || '').trim());
    var tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    var memSales = getMemSaleArticles();
    var source = [];
    var totalMatched = 0;

    if (Array.isArray(memSales) && memSales.length > 0) {
      var filtered = memSales.filter(function (a) {
        var aid = Number(a.id);
        if (usedArtIds && usedArtIds[aid] && (!selectedArt || Number(selectedArt.id) !== aid)) {
          return false;
        }
        if (tokens.length === 0) return true;
        var bcStr = Array.isArray(a.bc) ? a.bc.map(function (b) { return String((b && b.c) || ''); }).join(' ') : '';
        var hay = normalizeSearchText(String(a.c || '') + ' ' + String(a.n || '') + ' ' + bcStr);
        for (var i = 0; i < tokens.length; i++) {
          if (hay.indexOf(tokens[i]) < 0) return false;
        }
        return true;
      });
      filtered.sort(function (a, b) {
        return String(a.n || '').localeCompare(String(b.n || ''), 'es-AR', { sensitivity: 'base' });
      });
      totalMatched = filtered.length;
      source = filtered.slice(0, 120);
    } else {
      try {
        var res = await apiJuegos(
          'GET',
          null,
          'action=sale_catalog&limit=120&q=' + encodeURIComponent(String(queryStr || '').trim())
        );
        if (res && res.ok && Array.isArray(res.articulos)) {
          JSTATE.saleArticulos = res.articulos;
          source = res.articulos.filter(function (a) {
            var aid = Number(a.id);
            return !(usedArtIds && usedArtIds[aid] && (!selectedArt || Number(selectedArt.id) !== aid));
          });
          totalMatched = Number(res.total || source.length);
        }
      } catch (_e) {}
    }

    if (
      selectedArt &&
      Number(selectedArt.id) > 0 &&
      !source.some(function (a) { return Number(a.id) === Number(selectedArt.id); })
    ) {
      source.unshift(selectedArt);
    }
    return { items: source, total: totalMatched };
  }

  function tipoLabel(tipo) {
    if (tipo === 'descuento_pct') return '% Descuento';
    if (tipo === 'puntos_club') return 'Puntos Club Fidel';
    if (tipo === 'premio_catalogo') return 'Catálogo de Premios';
    if (tipo === 'producto_venta') return 'Producto de Venta';
    return 'Siga Participando';
  }

  function premioTipoOrder(tipo) {
    if (tipo === 'descuento_pct') return 0;
    if (tipo === 'puntos_club') return 1;
    if (tipo === 'premio_catalogo') return 2;
    if (tipo === 'producto_venta') return 3;
    return 4;
  }

  function sortPremiosByTipo(list) {
    return (Array.isArray(list) ? list.slice() : []).sort(function (a, b) {
      var oa = premioTipoOrder(a && a.tipo);
      var ob = premioTipoOrder(b && b.tipo);
      if (oa !== ob) return oa - ob;
      if (a && b && (a.tipo === 'descuento_pct' || a.tipo === 'puntos_club')) {
        var va = Number(a.valor) || 0;
        var vb = Number(b.valor) || 0;
        if (va !== vb) return vb - va;
      }
      var na = String((a && a.nombre) || '');
      var nb = String((b && b.nombre) || '');
      return na.localeCompare(nb, 'es', { sensitivity: 'base' });
    });
  }

  function isWindowsClient() {
    try {
      return /Windows|Win32|Win64|WOW64/i.test(String(navigator.userAgent || '') + ' ' + String(navigator.platform || ''));
    } catch (_e) {
      return false;
    }
  }

  function buildSlotCellHtml(item) {
    if (!item) {
      return '<div class="erp-slots-cell"><span class="erp-slots-cell-ico">🎰</span></div>';
    }
    if (item.imagenUrl) {
      return (
        '<div class="erp-slots-cell">' +
          '<div class="erp-slots-cell-media"><img src="' + esc(item.imagenUrl) + '" alt="' + esc(item.nombre || '') + '"></div>' +
          '<span class="erp-slots-cell-lbl">' + esc(item.nombre || '') + '</span>' +
        '</div>'
      );
    }
    return (
      '<div class="erp-slots-cell">' +
        '<span class="erp-slots-cell-ico">' + esc(item.icono || '🎁') + '</span>' +
        '<span class="erp-slots-cell-lbl">' + esc(item.nombre || '') + '</span>' +
      '</div>'
    );
  }

  function pickNeighborItem(pool, avoidId) {
    if (!pool || pool.length === 0) return null;
    if (pool.length === 1) return pool[0];
    var others = pool.filter(function (x) { return x.id !== avoidId; });
    var src = others.length > 0 ? others : pool;
    return src[Math.floor(Math.random() * src.length)];
  }

  function setStatic3x3Column(colIdx, topItem, midItem, botItem) {
    var strip = document.getElementById('erp-slot-strip-' + colIdx);
    if (!strip) return;
    strip.style.transition = 'none';
    strip.style.transform = 'translateY(0)';
    strip.innerHTML = buildSlotCellHtml(topItem) + buildSlotCellHtml(midItem) + buildSlotCellHtml(botItem);
  }

  function animate3x3VerticalColumns(pool, midReels, isWin) {
    var safePool = pool && pool.length > 0
      ? pool
      : [{ id: '_a', icono: '10%', nombre: '10% OFF' }, { id: '_b', icono: '20%', nombre: '20% OFF' }, { id: '_c', icono: '🍀', nombre: 'Siga Participando' }];
    var counts = [54, 68, 82];
    var durations = [4900, 6100, 7300];

    return Promise.all([0, 1, 2].map(function (colIdx) {
      return new Promise(function (resolve) {
        var strip = document.getElementById('erp-slot-strip-' + colIdx);
        var col = document.getElementById('erp-slot-col-' + colIdx);
        if (!strip || !col) { resolve(); return; }

        var finalMid = midReels[colIdx] || safePool[colIdx % safePool.length];
        var finalTop = pickNeighborItem(safePool, finalMid.id);
        var finalBot = pickNeighborItem(safePool, finalMid.id);

        // Construir tira vertical: arriba quedan las 3 celdas finales [finalTop, finalMid, finalBot],
        // debajo N celdas aleatorias, arrancando en la parte inferior y bajando verticalmente hasta frenar en 0!
        var totalExtra = counts[colIdx];
        var items = [finalTop, finalMid, finalBot];
        for (var i = 0; i < totalExtra; i++) {
          items.push(safePool[Math.floor(Math.random() * safePool.length)]);
        }

        var cellH = col.clientHeight / 3;
        strip.style.transition = 'none';
        strip.innerHTML = items.map(buildSlotCellHtml).join('');
        var startY = -(totalExtra * cellH);
        strip.style.transform = 'translateY(' + startY + 'px)';
        // Force reflow
        void strip.offsetHeight;

        requestAnimationFrame(function () {
          strip.style.transition = 'transform ' + durations[colIdx] + 'ms cubic-bezier(0.12, 0.86, 0.22, 1)';
          strip.style.transform = 'translateY(0px)';
        });

        setTimeout(function () {
          setStatic3x3Column(colIdx, finalTop, finalMid, finalBot);
          resolve();
        }, durations[colIdx] + 60);
      });
    })).then(function () {
      var payline = document.getElementById('erp-slots-payline');
      if (payline) payline.classList.toggle('is-win', Boolean(isWin));
    });
  }

  function getAppInstallQrInfo() {
    var boot = window.__ERP_TENANT_BOOT__ || {};
    var isCasaNueva = String(boot.slug || '').toLowerCase() === 'casanueva' || /cn\.com\.ar/i.test(window.location.hostname || '');
    var subpath = !boot.isBase && Number(boot.optionType) === 2 && boot.slug;
    var installUrl = window.location.origin + (subpath ? ('/' + encodeURIComponent(boot.slug) + '/instalar') : '/instalar');
    var dynamicQr = 'https://api.qrserver.com/v1/create-qr-code/?size=210x210&margin=6&data=' + encodeURIComponent(installUrl);
    var qrSrc = isCasaNueva ? '/carrito/assets/img/qr-instalar-app.png?v=26' : dynamicQr;
    return { installUrl: installUrl, qrSrc: qrSrc, fallbackQr: dynamicQr };
  }

  function hasRealWinnerName(rawName, dni) {
    var n = String(rawName || '').trim();
    if (!n) return false;
    var upper = n.toUpperCase();
    if (upper === 'PARTICIPANTE' || upper.indexOf('DNI ') === 0 || upper.indexOf('MODO DEMO') === 0 || upper.indexOf('DNI DE PRUEBA') === 0) {
      return false;
    }
    var cleanD = String(dni || '').replace(/\D/g, '');
    if (cleanD && n.replace(/\D/g, '') === cleanD && n.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '').length < 3) {
      return false;
    }
    return true;
  }

  function openWinnerPopup(resp, onCloseFocus) {
    if (!resp || !resp.won || !resp.codigoRecord) return;
    var rec = resp.codigoRecord;
    var hostParent = document.fullscreenElement || document.body;
    var dlg = document.getElementById('ms-juegos-winner-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-winner-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '460px';
      dlg.style.width = 'min(94vw, 460px)';
    }
    if (dlg.parentNode !== hostParent) {
      hostParent.appendChild(dlg);
    }

    var boot = window.__ERP_TENANT_BOOT__ || {};
    var brandLogo = boot.logoSymbolUrl || (boot.isBase ? '/sistema/assets/img/minisistema/icon-192.png' : '/sistema/assets/img/casanueva/icon-192.png');
    var accent = getAccentColor();
    var needsReg = Boolean(resp.requiereRegistroWeb) || !hasRealWinnerName(rec.clienteNombre, rec.clienteDni);
    var winnerNameHtml = hasRealWinnerName(rec.clienteNombre, rec.clienteDni)
      ? '<div style="font-size:1.15rem;font-weight:900;color:var(--text-primary);margin-bottom:0.35rem;">¡Felicitaciones, ' + esc(rec.clienteNombre) + '!</div>'
      : '';
    var sharedPoolRef = getSharedPremiosPool(JSTATE.db);
    var fallbackPremio = sharedPoolRef && Array.isArray(sharedPoolRef.premios)
      ? sharedPoolRef.premios.find(function (p) { return p && p.id === rec.premioId; })
      : null;
    var prizeImgUrl = String(
      rec.imagenUrl ||
      (resp.winner && resp.winner.imagenUrl) ||
      (Array.isArray(resp.reels) && resp.reels[1] && resp.reels[1].imagenUrl) ||
      (fallbackPremio && fallbackPremio.imagenUrl) ||
      ''
    ).trim();
    var prizeImgHtml = prizeImgUrl
      ? '<div style="display:flex;justify-content:center;margin:0.55rem 0 0.7rem;">' +
          '<div style="width:116px;height:116px;border-radius:14px;background:#ffffff;border:1.5px solid var(--border-subtle,#e5e7eb);padding:6px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(0,0,0,0.08);">' +
            '<img src="' + esc(prizeImgUrl) + '" alt="' + esc(rec.premioNombre || 'Premio') + '" style="width:100%;height:100%;object-fit:contain;border-radius:10px;display:block;">' +
          '</div>' +
        '</div>'
      : '';
    var qrInfo = getAppInstallQrInfo();
    var expStr = fmtDateOnly(rec.expiresAt);
    var isPuntosClub = rec.tipo === 'puntos_club';
    var ptsCount = Math.max(0, Math.round(Number(resp.puntosAcreditadosCantidad || rec.valor || 0)));
    var extraBody = resp.esDemo
      ? '<div style="margin-top:0.65rem;padding:0.55rem 0.75rem;border-radius:10px;background:rgba(245,158,11,0.14);color:#b45309;font-size:0.84rem;font-weight:800;">MODO PRUEBA (DNI 22.523.947) · NO CANJEABLE</div>'
      : needsReg
        ? '<div style="margin-top:0.85rem;padding:0.85rem;border-radius:12px;background:rgba(212,160,23,0.1);border:1.5px solid ' + accent + ';">' +
            '<div style="font-size:0.9rem;font-weight:800;color:var(--text-primary);margin-bottom:0.65rem;">' +
              (isPuntosClub
                ? 'Para acreditar tus <strong>' + fmtInt(ptsCount) + ' puntos</strong> en Club Fidel debés registrarte en la App con tu DNI <strong>' + esc(rec.clienteDni) + '</strong> (tenés ' + (resp.validezDiasCodigo || 7) + ' días, hasta el ' + esc(expStr) + ').'
                : 'Para obtener tu premio debés registrarte en la App con tu DNI <strong>' + esc(rec.clienteDni) + '</strong> (tenés ' + (resp.validezDiasCodigo || 7) + ' días, hasta el ' + esc(expStr) + ').') +
            '</div>' +
            '<div style="display:inline-flex;padding:8px;border-radius:12px;background:#ffffff;border:1px solid #e5e7eb;box-shadow:0 4px 12px rgba(0,0,0,0.12);">' +
              '<img src="' + esc(qrInfo.qrSrc) + '" alt="QR App" width="168" height="168" style="display:block;width:168px;height:168px;object-fit:contain;" onerror="this.onerror=null;this.src=\'' + esc(qrInfo.fallbackQr) + '\';">' +
            '</div>' +
            '<div style="margin-top:0.45rem;font-size:0.78rem;font-weight:700;color:var(--text-muted);">Escaneá el QR para instalar y registrarte en la App</div>' +
          '</div>'
        : isPuntosClub && (resp.puntosAcreditados || rec.estado === 'CANJEADO')
          ? '<div style="margin-top:0.65rem;padding:0.65rem 0.85rem;border-radius:10px;background:rgba(22,163,74,0.14);color:#15803d;font-size:0.9rem;font-weight:800;">Se acreditaron automáticamente ' + fmtInt(ptsCount) + ' puntos en tu cuenta de Club Fidel.</div>'
          : '<div style="margin-top:0.6rem;font-size:0.88rem;color:var(--text-muted);">Presentá este código en Caja para retirar tu premio (válido hasta el <strong>' + esc(expStr) + '</strong>).</div>';

    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          '<img src="' + esc(brandLogo) + '" alt="" style="width:30px;height:30px;object-fit:contain;border-radius:7px;">' +
          '<h3 style="margin:0;font-size:1.05rem;">🎉 ¡GANASTE UN PREMIO!</h3>' +
        '</div>' +
        '<button type="button" class="btn-icon-close" id="ms-jg-win-x" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<div class="dialog-body" style="padding:1.15rem 1.25rem;text-align:center;">' +
        winnerNameHtml +
        prizeImgHtml +
        '<div style="font-size:1.18rem;font-weight:900;color:#15803d;">' + esc(rec.premioNombre) + '</div>' +
        '<div style="display:inline-block;margin-top:0.65rem;padding:0.5rem 1.35rem;border-radius:10px;border:2px solid #b47b09;background:#ffffff;color:#111827;font-family:monospace;font-size:1.55rem;font-weight:900;letter-spacing:0.08em;">' + esc(rec.codigo) + '</div>' +
        extraBody +
      '</div>' +
      '<div class="dialog-footer" style="padding:0.85rem 1.25rem;border-top:1px solid var(--border-subtle);display:flex;justify-content:center;">' +
        '<button type="button" class="btn-primary" id="ms-jg-win-ok" style="width:100%;max-width:240px;height:42px;justify-content:center;">Aceptar</button>' +
      '</div>';

    var closeFn = function () {
      try { if (dlg.open) dlg.close(); } catch (_e) {}
      if (typeof onCloseFocus === 'function') onCloseFocus();
    };
    dlg.querySelector('#ms-jg-win-x').addEventListener('click', closeFn);
    dlg.querySelector('#ms-jg-win-ok').addEventListener('click', closeFn);
    if (!dlg.open) dlg.showModal();
  }

  function openNoticePopup(message, onCloseFocus) {
    var hostParent = document.fullscreenElement || document.body;
    var dlg = document.getElementById('ms-juegos-notice-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-notice-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '420px';
      dlg.style.width = 'min(92vw, 420px)';
    }
    if (dlg.parentNode !== hostParent) {
      hostParent.appendChild(dlg);
    }

    var boot = window.__ERP_TENANT_BOOT__ || {};
    var brandLogo = boot.logoSymbolUrl || (boot.isBase ? '/sistema/assets/img/minisistema/icon-192.png' : '/sistema/assets/img/casanueva/icon-192.png');

    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          '<img src="' + esc(brandLogo) + '" alt="" style="width:30px;height:30px;object-fit:contain;border-radius:7px;">' +
          '<h3 style="margin:0;font-size:1.05rem;">Juegos y Sorteos</h3>' +
        '</div>' +
        '<button type="button" class="btn-icon-close" id="ms-jg-not-x" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<div class="dialog-body" style="padding:1.5rem 1.25rem;text-align:center;">' +
        '<div style="font-size:1.15rem;font-weight:900;line-height:1.45;color:var(--text-primary);">' + esc(message).replace(/\n/g, '<br>') + '</div>' +
      '</div>' +
      '<div class="dialog-footer" style="padding:0.85rem 1.25rem;border-top:1px solid var(--border-subtle);display:flex;justify-content:center;">' +
        '<button type="button" class="btn-primary" id="ms-jg-not-ok" style="width:100%;max-width:220px;height:42px;justify-content:center;">Aceptar</button>' +
      '</div>';

    var closeFn = function () {
      try { if (dlg.open) dlg.close(); } catch (_e) {}
      if (typeof onCloseFocus === 'function') onCloseFocus();
    };
    dlg.querySelector('#ms-jg-not-x').addEventListener('click', closeFn);
    dlg.querySelector('#ms-jg-not-ok').addEventListener('click', closeFn);
    if (!dlg.open) dlg.showModal();
  }

  function renderJugarView(db) {
    injectSlots3x3Styles();
    var accent = getAccentColor();

    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +

        '<div class="erp-slots-controls">' +
          '<div class="erp-slots-controls-field">' +
            '<input type="tel" id="erp-slots-dni-input" aria-label="Número de documento (DNI)" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="14" class="form-input" placeholder="Ingresá tu DNI" autocomplete="off" style="width:100%;height:54px;padding:0 0.75rem;border-radius:12px;border:2.5px solid var(--slots-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.1rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;box-shadow:0 4px 14px rgba(0,0,0,0.2);">' +
          '</div>' +
          '<button type="button" class="btn-primary" id="btn-erp-slots-spin" style="width:100%;height:54px;min-height:54px;padding:0 0.75rem;border-radius:12px;font-size:1rem;font-weight:900;white-space:nowrap;justify-content:center;box-sizing:border-box;">JUGAR AHORA</button>' +
        '</div>' +

        '<div class="erp-slots-frame">' +
          '<div id="erp-slots-payline" class="erp-slots-payline"></div>' +
          '<div class="erp-slots-grid">' +
            '<div class="erp-slots-col" id="erp-slot-col-0"><div class="erp-slots-strip" id="erp-slot-strip-0"></div></div>' +
            '<div class="erp-slots-col" id="erp-slot-col-1"><div class="erp-slots-strip" id="erp-slot-strip-1"></div></div>' +
            '<div class="erp-slots-col" id="erp-slot-col-2"><div class="erp-slots-strip" id="erp-slot-strip-2"></div></div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  var CYCLE_PRESETS = [100, 250, 500, 1000, 2000, 5000, 10000];

  function getSharedPremiosPool(db) {
    if (db && db.premiosPool && Array.isArray(db.premiosPool.premios)) {
      return db.premiosPool;
    }
    if (db && db.juegos && db.juegos.slots) {
      return db.juegos.slots;
    }
    return {
      jugadasPorCiclo: 1000,
      cicloNumero: 1,
      jugadasEnCiclo: 0,
      totalParticipantes: 0,
      premios: []
    };
  }

  function computeLocalCycleStats(pool) {
    var jugadasPorCiclo = Math.max(10, Number(pool && pool.jugadasPorCiclo) || 1000);
    var jugadasEnCiclo = Math.max(0, Math.min(jugadasPorCiclo, Number(pool && pool.jugadasEnCiclo) || 0));
    var jugadasRestantes = Math.max(0, jugadasPorCiclo - jugadasEnCiclo);
    var premios = (pool && Array.isArray(pool.premios)) ? pool.premios : [];
    var premiosAsignadosCiclo = 0;
    var premiosEntregadosCiclo = 0;
    var premiosRestantesCiclo = 0;
    premios.forEach(function (p) {
      if (!p || p.tipo === 'siga_participando' || !p.activo) return;
      var qty = Math.max(0, Number(p.cantidadPorCiclo) || 0);
      var given = Math.max(0, Number(p.otorgadosCiclo) || 0);
      premiosAsignadosCiclo += qty;
      premiosEntregadosCiclo += Math.min(qty, given);
      premiosRestantesCiclo += Math.max(0, qty - given);
    });
    var sigaAsignadasCiclo = Math.max(0, jugadasPorCiclo - premiosAsignadosCiclo);
    var sigaRestantesCiclo = Math.max(0, jugadasRestantes - premiosRestantesCiclo);
    return {
      cicloNumero: Math.max(1, Number(pool && pool.cicloNumero) || 1),
      jugadasPorCiclo: jugadasPorCiclo,
      jugadasEnCiclo: jugadasEnCiclo,
      jugadasRestantes: jugadasRestantes,
      premiosAsignadosCiclo: premiosAsignadosCiclo,
      premiosEntregadosCiclo: premiosEntregadosCiclo,
      premiosRestantesCiclo: premiosRestantesCiclo,
      sigaAsignadasCiclo: sigaAsignadasCiclo,
      sigaRestantesCiclo: sigaRestantesCiclo
    };
  }

  function renderJugarTrucoView() {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';max-width:860px;">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +
        '<div id="erp-truco-mount" style="width:100%;"></div>' +
      '</div>'
    );
  }

  function renderJugarRuletaView() {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';max-width:940px;">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +
        '<div id="erp-ruleta-mount" style="width:100%;"></div>' +
      '</div>'
    );
  }

  function renderJugarRuletaCasinoView() {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';max-width:1040px;">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +
        '<div id="erp-ruleta-casino-mount" style="width:100%;"></div>' +
      '</div>'
    );
  }

  function renderJugarPoolView() {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';max-width:860px;">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +
        '<div id="erp-pool-mount" style="width:100%;"></div>' +
      '</div>'
    );
  }

  function renderJugarBingoView() {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';max-width:1020px;">' +
        (isWindowsClient()
          ? '<div class="erp-slots-topbar">' +
              '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' +
            '</div>'
          : '') +
        '<div id="erp-bingo-mount" style="width:100%;"></div>' +
      '</div>'
    );
  }

  var RULETA_CASILLEROS_OPTIONS = [8, 12, 16, 20, 24];
  var RULETA_PLENOS_OPTIONS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  function renderPremiosView(db, summary) {
    injectSlots3x3Styles();
    var pool = getSharedPremiosPool(db);
    var stats = computeLocalCycleStats(pool);
    var isPreset = CYCLE_PRESETS.indexOf(stats.jugadasPorCiclo) >= 0;
    var rawPremios = Array.isArray(pool.premios) ? pool.premios : [];
    var orderedPremios = sortPremiosByTipo(rawPremios);
    var activeGame = (db.juegos && db.juegos[db.juegoVigente]) || (db.juegos && db.juegos.slots) || {};
    var activeGameName = (summary && summary.juegoVigenteNombre) || activeGame.nombre || 'Slots';

    var rowsHtml = orderedPremios.length === 0
      ? '<tr><td colspan="8" class="table-loading-cell">No hay premios configurados.</td></tr>'
      : orderedPremios.map(function (p) {
          var isSiga = p.tipo === 'siga_participando';
          var qty = isSiga ? stats.sigaAsignadasCiclo : (Number(p.cantidadPorCiclo) || 0);
          var given = Math.max(0, Number(p.otorgadosCiclo) || 0);
          var rem = isSiga
            ? stats.sigaRestantesCiclo
            : (p.activo ? Math.max(0, qty - given) : null);
          var pctTxt = isSiga || p.activo ? fmtPct(qty, stats.jugadasPorCiclo) : '—';
          var thumb = p.imagenUrl
            ? '<img src="' + esc(p.imagenUrl) + '" alt="" style="width:38px;height:38px;aspect-ratio:1/1;object-fit:contain;background:#ffffff;padding:2px;box-sizing:border-box;border-radius:8px;border:1px solid var(--border-subtle);flex-shrink:0;">'
            : '<span style="display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:8px;background:var(--bg-elevated);border:1px solid var(--border-subtle);font-weight:800;font-size:0.78rem;flex-shrink:0;">' + esc(p.icono || '🎁') + '</span>';
          var rowStyle = isSiga ? ' style="background:var(--bg-elevated);"' : '';
          var isExhausted = !isSiga && p.activo && rem === 0 && qty > 0;
          var estadoHtml = isSiga
            ? '<span class="badge">Automático</span>'
            : isExhausted
              ? '<span class="badge">Agotado</span>'
              : '<span class="badge ' + (p.activo ? 'badge--gold' : '') + '">' + (p.activo ? 'Activo' : 'Pausado') + '</span>';
          var actionsHtml = isSiga
            ? '<button type="button" class="btn-secondary btn-sm" data-jg-edit-premio="' + esc(p.id) + '" style="width:100%;height:34px;justify-content:center;">Editar</button>'
            : '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.4rem;">' +
                '<button type="button" class="btn-secondary btn-sm" data-jg-edit-premio="' + esc(p.id) + '" style="width:100%;height:34px;justify-content:center;">Editar</button>' +
                '<button type="button" class="btn-secondary btn-sm" data-jg-del-premio="' + esc(p.id) + '" style="width:100%;height:34px;justify-content:center;color:#ef4444;">Eliminar</button>' +
              '</div>';
          return (
            '<tr' + rowStyle + '>' +
              '<td><div style="display:flex;align-items:center;gap:0.55rem;">' + thumb + '<strong>' + esc(p.nombre) + '</strong></div></td>' +
              '<td style="white-space:nowrap;">' + esc(tipoLabel(p.tipo)) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;"><strong>' + fmtInt(qty) + '</strong> / ' + fmtInt(stats.jugadasPorCiclo) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:700;white-space:nowrap;">' + esc(pctTxt) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;">' + fmtInt(given) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;">' + (rem === null ? '—' : '<strong>' + fmtInt(rem) + '</strong>') + '</td>' +
              '<td>' + estadoHtml + '</td>' +
              '<td style="width:176px;">' + actionsHtml + '</td>' +
            '</tr>'
          );
        }).join('');

    var presetOptionsHtml = CYCLE_PRESETS.map(function (val) {
      return '<option value="' + val + '"' + (isPreset && stats.jugadasPorCiclo === val ? ' selected' : '') + '>' + fmtInt(val) + ' jugadas</option>';
    }).join('') + '<option value="custom"' + (!isPreset ? ' selected' : '') + '>Personalizado</option>';

    var hasCycleReports = Array.isArray(db.ciclosInformes) && db.ciclosInformes.length > 0;
    return (
      '<div class="section-header-card">' +
        '<div><h2>Premios</h2></div>' +
        '<div style="display:flex;gap:0.65rem;flex-wrap:wrap;align-items:center;">' +
          (hasCycleReports && isCurrentUserAdmin()
            ? '<button type="button" id="btn-jg-last-cycle-report" class="btn-secondary" style="width:auto;">Informes de Ciclos (' + db.ciclosInformes.length + ')</button>'
            : '') +
          '<button type="button" id="btn-jg-reset-pool" class="btn-secondary" style="width:auto;">Reiniciar Ciclo</button>' +
          '<button type="button" id="btn-jg-new-premio" class="btn-primary" style="width:auto;">+ Nuevo Premio</button>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-strip">' +
        '<div class="kpi-box kpi-box--gold">' +
          '<span class="kpi-label">Ciclo #' + stats.cicloNumero + '</span>' +
          '<strong class="kpi-value">' + fmtInt(stats.jugadasEnCiclo) + ' / ' + fmtInt(stats.jugadasPorCiclo) + '</strong>' +
          '<span class="kpi-sub">Histórico: ' + fmtInt(pool.totalParticipantes || 0) + ' jugadas</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Premios Restantes</span>' +
          '<strong class="kpi-value">' + fmtInt(stats.premiosRestantesCiclo) + ' / ' + fmtInt(stats.premiosAsignadosCiclo) + '</strong>' +
          '<span class="kpi-sub">Otorgados: ' + fmtInt(stats.premiosEntregadosCiclo) + '</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Siga Participando</span>' +
          '<strong class="kpi-value">' + fmtInt(stats.sigaRestantesCiclo) + ' / ' + fmtInt(stats.sigaAsignadasCiclo) + '</strong>' +
          '<span class="kpi-sub">Resto automático del ciclo</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Juego Vigente</span>' +
          '<strong class="kpi-value">' + esc(activeGameName) + '</strong>' +
          '<span class="kpi-sub">Códigos: ' + fmtInt(summary?.pendientes || 0) + ' pend. / ' + fmtInt(summary?.canjeados || 0) + ' canj.</span>' +
        '</div>' +
      '</div>' +

      '<form id="jg-premios-cfg-form" class="catalog-toolbar" style="grid-template-columns:repeat(auto-fit, minmax(175px, 1fr));">' +
        '<div class="toolbar-filter">' +
          '<label class="toolbar-label" for="jg-cfg-activo">Estado General</label>' +
          '<select id="jg-cfg-activo" class="form-select">' +
            '<option value="1"' + (db.activo ? ' selected' : '') + '>Activo</option>' +
            '<option value="0"' + (!db.activo ? ' selected' : '') + '>Pausado</option>' +
          '</select>' +
        '</div>' +
        '<div class="toolbar-filter">' +
          '<label class="toolbar-label" for="jg-cfg-ciclo-preset">Jugadas por Ciclo</label>' +
          '<select id="jg-cfg-ciclo-preset" class="form-select">' + presetOptionsHtml + '</select>' +
        '</div>' +
        '<div class="toolbar-filter" id="jg-cfg-ciclo-custom-wrap"' + (isPreset ? ' hidden' : '') + '>' +
          '<label class="toolbar-label" for="jg-cfg-ciclo-custom">Cantidad Personalizada</label>' +
          '<input type="number" id="jg-cfg-ciclo-custom" class="form-input" min="10" max="1000000" value="' + esc(stats.jugadasPorCiclo) + '" style="text-align:right;">' +
        '</div>' +
        '<div class="toolbar-filter">' +
          '<label class="toolbar-label" for="jg-cfg-validez">Plazo registro / canje (días)</label>' +
          '<input type="number" id="jg-cfg-validez" class="form-input" min="1" max="365" value="' + esc(db.validezDiasCodigo || 7) + '" style="text-align:right;">' +
        '</div>' +
        '<div class="toolbar-cta">' +
          '<button type="submit" class="btn-primary btn-new-art" style="width:100%;justify-content:center;">Guardar</button>' +
        '</div>' +
      '</form>' +

      '<div class="table-wrapper">' +
        '<table class="catalog-table">' +
          '<thead><tr>' +
            '<th>Premio</th>' +
            '<th>Tipo</th>' +
            '<th style="text-align:right;">En Ciclo</th>' +
            '<th style="text-align:right;">%</th>' +
            '<th style="text-align:right;">Otorgados</th>' +
            '<th style="text-align:right;">Restantes</th>' +
            '<th>Estado</th>' +
            '<th style="text-align:center;">Acciones</th>' +
          '</tr></thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderGameConfigView(db, summary, gameKey) {
    injectSlots3x3Styles();
    var activeKey = gameKey || 'slots';
    var game = (db.juegos && db.juegos[activeKey]) || db.juegos.slots;
    var pool = getSharedPremiosPool(db);
    var gameTitle =
      (game && game.nombre) ||
      (activeKey === 'truco'
        ? 'Truco'
        : activeKey === 'ruleta'
          ? 'Rueda de la Fortuna'
          : activeKey === 'ruleta_casino'
            ? 'Ruleta'
            : activeKey === 'pool'
              ? 'Pool'
              : activeKey === 'bingo'
                ? 'Bingo'
                : 'Slots');
    var isCurrent = db.juegoVigente === activeKey;
    var isRuleta = activeKey === 'ruleta';
    var isRuletaCasino = activeKey === 'ruleta_casino';
    var isBingo = activeKey === 'bingo';
    var bingoSt = (db && db.bingoState) || null;
    var bingoDurVal = Math.max(1, Math.min(365, Number(bingoSt && bingoSt.duracionDias) || 30));
    var fmtIsoAr = function (iso) {
      var p = String(iso || '').split('-');
      return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : '—';
    };
    var bingoPanelHtml = '';
    if (isBingo && bingoSt) {
      var todayAr = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
      var isFinished = Boolean(bingoSt.cortadoManualmente || !bingoSt.activo || (bingoSt.fechaFinIso && todayAr > bingoSt.fechaFinIso));
      var cartonesArr = Object.values(bingoSt.cartonesPorDni || {}).filter(function (c) { return c && c.dni && c.dni !== '22523947'; });
      var linesTotal = cartonesArr.reduce(function (acc, c) { return acc + (Array.isArray(c.completedRows) ? c.completedRows.length : 0); }, 0);
      var fullTotal = cartonesArr.reduce(function (acc, c) { return acc + (c.fullCardCompleted ? 1 : 0); }, 0);
      var histArr = Array.isArray(bingoSt.historialEdiciones) ? bingoSt.historialEdiciones : [];
      var histTableHtml = histArr.length > 0
        ? '<div class="table-wrapper" style="margin-top:0.85rem;">' +
            '<table class="catalog-table">' +
              '<thead><tr>' +
                '<th>Edición</th><th>Duración</th><th>Motivo</th><th class="num-col">Jugadores</th><th class="num-col">Líneas</th><th class="num-col">Cartón Lleno</th>' +
              '</tr></thead><tbody>' +
              histArr.slice(0, 10).map(function (h) {
                return '<tr>' +
                  '<td><strong>#' + esc(h.edicionNumero) + '</strong></td>' +
                  '<td>' + esc(h.duracionDias) + ' días</td>' +
                  '<td>' + (h.motivoCierre === 'corte_manual' ? 'Corte manual' : 'Plazo cumplido') + '</td>' +
                  '<td class="num-col">' + fmtInt(h.totalJugadores || 0) + '</td>' +
                  '<td class="num-col">' + fmtInt(h.totalLineas || 0) + '</td>' +
                  '<td class="num-col">' + fmtInt(h.totalCartonesLlenos || 0) + '</td>' +
                '</tr>';
              }).join('') +
            '</tbody></table></div>'
        : '';

      bingoPanelHtml =
        '<div class="catalog-toolbar" style="margin-top:0.9rem;grid-template-columns:1fr auto;align-items:center;">' +
          '<div style="display:flex;flex-direction:column;gap:0.25rem;">' +
            '<div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">' +
              '<strong>Bingo Edición #' + esc(bingoSt.edicionNumero || 1) + '</strong>' +
              '<span class="badge ' + (isFinished ? '' : 'badge--gold') + '">' + (isFinished ? 'Finalizada' : 'En curso') + '</span>' +
            '</div>' +
            '<div style="font-size:0.82rem;color:var(--text-secondary);">' +
              'Período: ' + fmtIsoAr(bingoSt.fechaInicioIso) + ' al ' + fmtIsoAr(bingoSt.fechaFinIso) +
              ' · Jugadores: ' + fmtInt(cartonesArr.length) +
              ' · Líneas (×2): ' + fmtInt(linesTotal) +
              ' · Cartón Lleno (×3): ' + fmtInt(fullTotal) +
            '</div>' +
          '</div>' +
          '<div style="display:flex;gap:0.55rem;flex-wrap:wrap;align-items:center;">' +
            '<button type="button" id="btn-jg-bingo-cut" class="btn-secondary" style="width:auto;height:38px;color:#ef4444;"' + (isFinished ? ' disabled' : '') + '>Cortar Bingo Ahora</button>' +
            '<button type="button" id="btn-jg-bingo-new" class="btn-primary" style="width:auto;height:38px;">Iniciar Nueva Edición</button>' +
          '</div>' +
        '</div>' +
        histTableHtml;
    }
    var casillerosVal = Math.max(6, Math.min(24, Number(game && game.casillerosRueda) || 12));
    var plenosVal = Math.max(3, Math.min(12, Number(game && game.plenosPorJugada) || 3));
    var stats = computeLocalCycleStats(pool);
    var nextCode = esc(game.prefijoCodigo) + '-' + String((game.seqCodigo || 0) + 1).padStart(4, '0');

    return (
      '<div class="section-header-card">' +
        '<div><h2>' + esc(gameTitle) + '</h2></div>' +
        '<div style="display:flex;gap:0.65rem;flex-wrap:wrap;align-items:center;">' +
          '<button type="button" id="btn-jg-go-premios" class="btn-secondary" style="width:auto;">Gestionar Premios</button>' +
          '<button type="button" id="btn-jg-play-from-slots" class="btn-primary" style="width:auto;">▶ Jugar Ahora</button>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-strip">' +
        '<div class="kpi-box kpi-box--gold">' +
          '<span class="kpi-label">Estado del Juego</span>' +
          '<strong class="kpi-value">' + (isCurrent ? 'Vigente' : 'Disponible') + '</strong>' +
          '<span class="kpi-sub">Próximo código: ' + nextCode + '</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Ciclo #' + stats.cicloNumero + '</span>' +
          '<strong class="kpi-value">' + fmtInt(stats.jugadasEnCiclo) + ' / ' + fmtInt(stats.jugadasPorCiclo) + '</strong>' +
          '<span class="kpi-sub">Histórico: ' + fmtInt(pool.totalParticipantes || 0) + ' jugadas</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Premios Restantes</span>' +
          '<strong class="kpi-value">' + fmtInt(stats.premiosRestantesCiclo) + ' / ' + fmtInt(stats.premiosAsignadosCiclo) + '</strong>' +
          '<span class="kpi-sub">Otorgados: ' + fmtInt(stats.premiosEntregadosCiclo) + '</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Códigos (Pend. / Canj.)</span>' +
          '<strong class="kpi-value">' + fmtInt(summary?.pendientes || 0) + ' / ' + fmtInt(summary?.canjeados || 0) + '</strong>' +
          '<span class="kpi-sub">Total emitidos: ' + fmtInt(summary?.totalCodigosEmitidos || 0) + '</span>' +
        '</div>' +
      '</div>' +

      '<form id="jg-slots-cfg-form" class="catalog-toolbar" style="grid-template-columns:repeat(auto-fit, minmax(190px, 1fr));">' +
        '<div class="toolbar-filter">' +
          '<label class="toolbar-label" for="jg-cfg-activo">Estado General</label>' +
          '<select id="jg-cfg-activo" class="form-select">' +
            '<option value="1"' + (db.activo ? ' selected' : '') + '>Activo</option>' +
            '<option value="0"' + (!db.activo ? ' selected' : '') + '>Pausado</option>' +
          '</select>' +
        '</div>' +
        (isRuleta
          ? '<div class="toolbar-filter">' +
              '<label class="toolbar-label" for="jg-cfg-ruleta-casilleros">Casilleros de la Rueda</label>' +
              '<select id="jg-cfg-ruleta-casilleros" class="form-select">' +
                RULETA_CASILLEROS_OPTIONS.map(function (n) {
                  return '<option value="' + n + '"' + (casillerosVal === n ? ' selected' : '') + '>' + n + ' casilleros</option>';
                }).join('') +
              '</select>' +
            '</div>'
          : '') +
        (isRuletaCasino
          ? '<div class="toolbar-filter">' +
              '<label class="toolbar-label" for="jg-cfg-ruleta-plenos">Plenos por Jugada</label>' +
              '<select id="jg-cfg-ruleta-plenos" class="form-select">' +
                RULETA_PLENOS_OPTIONS.map(function (n) {
                  return '<option value="' + n + '"' + (plenosVal === n ? ' selected' : '') + '>' + n + ' plenos</option>';
                }).join('') +
              '</select>' +
            '</div>'
          : '') +
        (isBingo
          ? '<div class="toolbar-filter">' +
              '<label class="toolbar-label" for="jg-cfg-bingo-dias">Duración del Bingo (días)</label>' +
              '<input type="number" id="jg-cfg-bingo-dias" class="form-input" min="1" max="365" value="' + esc(bingoDurVal) + '" style="text-align:right;">' +
            '</div>'
          : '') +
        '<div class="toolbar-filter">' +
          '<label class="toolbar-label" for="jg-cfg-validez">Plazo registro / canje (días)</label>' +
          '<input type="number" id="jg-cfg-validez" class="form-input" min="1" max="365" value="' + esc(db.validezDiasCodigo || 7) + '" style="text-align:right;">' +
        '</div>' +
        '<div class="toolbar-cta">' +
          '<button type="submit" class="btn-primary btn-new-art" style="width:100%;justify-content:center;">' + (isCurrent ? '✓ Vigente · Guardar' : 'Activar como Vigente') + '</button>' +
        '</div>' +
      '</form>' +
      bingoPanelHtml
    );
  }

  function renderCodigosView(db) {
    var list = Array.isArray(db.codigos) ? db.codigos : [];
    var realList = list.filter(function (c) { return !c.esDemo; });
    var kPend = 0, kCanj = 0, kOtros = 0;
    realList.forEach(function (c) {
      if (c.estado === 'PENDIENTE') kPend++;
      else if (c.estado === 'CANJEADO') kCanj++;
      else kOtros++;
    });

    var q = String(JSTATE.codeSearch || '').trim().toUpperCase();
    var filtered = list.filter(function (c) {
      if (JSTATE.codeFilter !== 'ALL' && c.estado !== JSTATE.codeFilter) return false;
      if (q) {
        var hay = (c.codigo + ' ' + c.premioNombre + ' ' + c.clienteNombre + ' ' + c.clienteDni + ' ' + (c.comprobanteNumero || '')).toUpperCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    var rowsHtml = filtered.length === 0
      ? '<tr><td colspan="9" class="table-loading-cell">Sin códigos emitidos para el filtro actual.</td></tr>'
      : filtered.map(function (c) {
          var badgeStyle =
            c.estado === 'PENDIENTE'
              ? 'background:rgba(212,160,23,0.16);color:var(--gold-dark,#b45309);'
              : c.estado === 'CANJEADO'
                ? 'background:rgba(22,163,74,0.16);color:#15803d;'
                : 'background:rgba(148,163,184,0.18);color:var(--text-muted);';
          var webBadge = c.clienteRegistradoWeb
            ? '<span class="badge" style="background:rgba(22,163,74,0.14);color:#15803d;">Registrado</span>'
            : '<span class="badge" style="background:rgba(245,158,11,0.16);color:#b45309;">Pend. Registro</span>';
          return (
            '<tr>' +
              '<td><strong style="font-family:monospace;">' + esc(c.codigo) + '</strong></td>' +
              '<td>' + esc(c.juegoNombre) + '</td>' +
              '<td>' + esc(c.premioNombre) + '</td>' +
              '<td><strong>' + esc(c.clienteDni || '—') + '</strong><br><span style="font-size:0.76rem;color:var(--text-muted);">' + esc(c.clienteNombre) + '</span></td>' +
              '<td>' + webBadge + '</td>' +
              '<td>' + esc(fmtDateShort(c.createdAt)) + '<br><span style="font-size:0.75rem;color:var(--text-muted);">Vence: ' + esc(fmtDateOnly(c.expiresAt)) + '</span></td>' +
              '<td><span class="badge" style="' + badgeStyle + '">' + esc(c.estado) + '</span></td>' +
              '<td>' + esc(c.comprobanteNumero || '—') + '</td>' +
              '<td style="width:105px;">' +
                (c.estado === 'PENDIENTE'
                  ? '<button type="button" class="btn-secondary btn-sm" data-jg-cancel-code="' + esc(c.codigo) + '" style="width:100%;height:34px;justify-content:center;color:#ef4444;">Anular</button>'
                  : '<span style="color:var(--text-muted);font-size:0.8rem;">—</span>') +
              '</td>' +
            '</tr>'
          );
        }).join('');

    return (
      '<div class="section-header-card">' +
        '<div><h2>Códigos y Canjes</h2></div>' +
        '<div style="display:flex;gap:0.65rem;flex-wrap:wrap;align-items:center;">' +
          '<button type="button" id="btn-jg-refresh-codes" class="btn-secondary" style="width:auto;">Actualizar</button>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-strip">' +
        '<div class="kpi-box kpi-box--gold">' +
          '<span class="kpi-label">Total Emitidos</span>' +
          '<strong class="kpi-value">' + fmtInt(realList.length) + '</strong>' +
          '<span class="kpi-sub">Premios registrados</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Pendientes</span>' +
          '<strong class="kpi-value">' + fmtInt(kPend) + '</strong>' +
          '<span class="kpi-sub">Disponibles para canje</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Canjeados</span>' +
          '<strong class="kpi-value">' + fmtInt(kCanj) + '</strong>' +
          '<span class="kpi-sub">Aplicados en caja</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Vencidos / Anulados</span>' +
          '<strong class="kpi-value">' + fmtInt(kOtros) + '</strong>' +
          '<span class="kpi-sub">Fuera de vigencia</span>' +
        '</div>' +
      '</div>' +

      '<div class="catalog-toolbar" style="grid-template-columns:2fr 1fr;">' +
        '<div class="toolbar-search">' +
          '<label for="jg-code-search" class="toolbar-label">Buscar por Código, DNI, Cliente o Premio</label>' +
          '<input type="search" id="jg-code-search" class="form-input" placeholder="Ej: SL-0001, TR-0001, DNI o cliente..." value="' + esc(JSTATE.codeSearch) + '">' +
        '</div>' +
        '<div class="toolbar-filter">' +
          '<label for="jg-code-filter" class="toolbar-label">Estado del Código</label>' +
          '<select id="jg-code-filter" class="form-select">' +
            '<option value="ALL"' + (JSTATE.codeFilter === 'ALL' ? ' selected' : '') + '>Todos los estados</option>' +
            '<option value="PENDIENTE"' + (JSTATE.codeFilter === 'PENDIENTE' ? ' selected' : '') + '>Pendientes</option>' +
            '<option value="CANJEADO"' + (JSTATE.codeFilter === 'CANJEADO' ? ' selected' : '') + '>Canjeados</option>' +
            '<option value="VENCIDO"' + (JSTATE.codeFilter === 'VENCIDO' ? ' selected' : '') + '>Vencidos</option>' +
            '<option value="ANULADO"' + (JSTATE.codeFilter === 'ANULADO' ? ' selected' : '') + '>Anulados</option>' +
          '</select>' +
        '</div>' +
      '</div>' +

      '<div class="table-wrapper">' +
        '<table class="catalog-table">' +
          '<thead><tr>' +
            '<th>Código</th>' +
            '<th>Juego</th>' +
            '<th>Premio</th>' +
            '<th>DNI / Cliente</th>' +
            '<th>Registro</th>' +
            '<th>Emitido / Vence</th>' +
            '<th>Estado</th>' +
            '<th>Comprobante</th>' +
            '<th style="text-align:center;">Acción</th>' +
          '</tr></thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderUpcomingGameView(gameKey, db) {
    var game = db && db.juegos && db.juegos[gameKey];
    var title = game ? game.nombre : (gameKey === 'ruleta' ? 'Rueda de la Fortuna' : 'Bingo');
    var pfx = game ? game.prefijoCodigo : (gameKey === 'ruleta' ? 'RF' : 'BG');
    return (
      '<div class="section-header-card">' +
        '<div><h2>' + esc(title) + '</h2></div>' +
        '<div style="font-size:0.85rem;color:var(--text-muted);">Prefijo reservado: <strong>' + esc(pfx) + '-0001</strong></div>' +
      '</div>' +
      '<div class="table-wrapper" style="padding:2rem;text-align:center;color:var(--text-muted);">Próximamente disponible.</div>'
    );
  }

  async function openPremioModal(premioObj) {
    injectSlots3x3Styles();
    await ensureCatalogLoadedForPicker();
    var poolRef = getSharedPremiosPool(JSTATE.db);
    var cycleTotal = Math.max(10, Number(poolRef.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(poolRef.premios) ? poolRef.premios : [];

    var p = premioObj || {
      id: '',
      nombre: '',
      tipo: 'descuento_pct',
      valor: 10,
      articuloId: null,
      articuloCodigo: '',
      articuloNombre: '',
      articuloPrecio: 0,
      imagenUrl: '',
      icono: '10%',
      colorHex: '#d4a017',
      cantidadPorCiclo: Math.max(1, Math.min(10, Math.floor(cycleTotal / 20))),
      activo: true
    };
    var isEditingSiga = p.tipo === 'siga_participando';

    var otherAssigned = existingPremios.reduce(function (acc, ep) {
      if (!ep || ep.id === p.id || !ep.activo || ep.tipo === 'siga_participando') return acc;
      return acc + (Number(ep.cantidadPorCiclo) || 0);
    }, 0);
    var maxAllowedCycle = Math.max(0, cycleTotal - otherAssigned);
    var initialQty = isEditingSiga
      ? 0
      : Math.max(1, Math.min(maxAllowedCycle || cycleTotal, Number(p.cantidadPorCiclo != null ? p.cantidadPorCiclo : p.cantidadMaxima) || 1));

    var dlg = document.getElementById('ms-juegos-premio-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-premio-dialog';
      dlg.className = 'erp-dialog';
      document.body.appendChild(dlg);
    }
    dlg.style.maxWidth = '600px';
    dlg.style.width = 'min(95vw, 600px)';

    var catalog = getCatalogArticlesForPicker();
    // IDs de artículos ya vinculados a OTROS premios de Slots (para listar solo los aún no relacionados)
    var usedArtIds = {};
    existingPremios.forEach(function (ep) {
      if (ep && ep.articuloId && ep.id !== p.id) {
        usedArtIds[Number(ep.articuloId)] = true;
      }
    });
    var unlinkedCanjeArts = catalog.cfid.filter(function (a) { return !usedArtIds[Number(a.id)]; });

    var currentImageUrl = String(p.imagenUrl || '').trim();

    var initialValorDisplay =
      p.tipo === 'puntos_club'
        ? (Number(p.valor) > 0 ? fmtInt(Math.round(Number(p.valor))) : '')
        : String(p.valor != null ? p.valor : '');

    dlg.innerHTML =
      '<div class="dialog-header">' +
        '<h3 style="margin:0;">' + (p.id ? 'Editar Premio' : 'Nuevo Premio') + '</h3>' +
        '<button type="button" class="btn-close-dialog" id="jg-pm-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-pm-form" style="padding:1.1rem 1.15rem;display:flex;flex-direction:column;gap:0.85rem;">' +
        '<div class="jg-pm-row" style="grid-template-columns:1fr 1fr;">' +
          '<div>' +
            '<label class="form-label" for="jg-pm-tipo">Tipo de Premio</label>' +
            '<select id="jg-pm-tipo" class="form-select" style="height:40px;"' + (isEditingSiga ? ' disabled' : '') + '>' +
              (isEditingSiga
                ? '<option value="siga_participando" selected>Siga Participando (Automático)</option>'
                : '<option value="descuento_pct"' + (p.tipo === 'descuento_pct' ? ' selected' : '') + '>% de Descuento</option>' +
                  '<option value="premio_catalogo"' + (p.tipo === 'premio_catalogo' ? ' selected' : '') + '>Premio del Catálogo de Canjes</option>' +
                  '<option value="producto_venta"' + (p.tipo === 'producto_venta' ? ' selected' : '') + '>Producto de Venta</option>' +
                  '<option value="puntos_club"' + (p.tipo === 'puntos_club' ? ' selected' : '') + '>Puntos Club Fidel</option>') +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-pm-activo">Estado</label>' +
            '<select id="jg-pm-activo" class="form-select" style="height:40px;"' + (isEditingSiga ? ' disabled' : '') + '>' +
              '<option value="1"' + (p.activo !== false ? ' selected' : '') + '>' + (isEditingSiga ? 'Automático' : 'Activo') + '</option>' +
              (isEditingSiga ? '' : '<option value="0"' + (p.activo === false ? ' selected' : '') + '>Pausado</option>') +
            '</select>' +
          '</div>' +
        '</div>' +

        '<div id="jg-pm-cat-wrap"' + (p.tipo === 'premio_catalogo' ? '' : ' hidden') + '>' +
          '<label class="form-label" for="jg-pm-cat-select">Catálogo de Premios con stock sin vincular (' + unlinkedCanjeArts.length + ')</label>' +
          '<input type="search" id="jg-pm-cat-search" class="form-input" placeholder="Filtrar producto del catálogo de premios..." style="height:40px;margin-bottom:0.4rem;">' +
          '<select id="jg-pm-cat-select" class="form-select" style="height:40px;"></select>' +
        '</div>' +

        '<div id="jg-pm-sale-wrap"' + (p.tipo === 'producto_venta' ? '' : ' hidden') + '>' +
          '<label class="form-label" id="jg-pm-sale-lbl" for="jg-pm-sale-select">Producto de Venta con stock</label>' +
          '<input type="search" id="jg-pm-sale-search" class="form-input" placeholder="Buscar producto por código, EAN o nombre..." style="height:40px;margin-bottom:0.4rem;">' +
          '<select id="jg-pm-sale-select" class="form-select" style="height:40px;"></select>' +
        '</div>' +

        '<div id="jg-pm-name-row">' +
          '<label class="form-label" for="jg-pm-nombre">Nombre del Premio</label>' +
          '<input type="text" id="jg-pm-nombre" class="form-input" value="' + esc(p.nombre) + '" placeholder="Ej: 10% de Descuento" style="height:40px;" required>' +
        '</div>' +

        '<div id="jg-pm-img-box" style="display:flex;align-items:center;gap:0.85rem;padding:0.7rem;border:1px solid var(--border-subtle);border-radius:10px;background:var(--bg-elevated);">' +
          '<div id="jg-pm-img-preview" style="width:68px;height:68px;border-radius:10px;border:1px solid var(--border-subtle);background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;"></div>' +
          '<div style="flex:1;display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">' +
            '<label class="btn-secondary btn-sm" style="height:36px;padding:0 0.85rem;display:inline-flex;align-items:center;cursor:pointer;">' +
              'Subir Imagen 1:1' +
              '<input type="file" id="jg-pm-img-file" accept="image/png,image/jpeg,image/webp" hidden>' +
            '</label>' +
            '<button type="button" class="btn-secondary btn-sm" id="jg-pm-img-clear" style="height:36px;padding:0 0.75rem;">Quitar</button>' +
          '</div>' +
        '</div>' +

        '<div id="jg-pm-val-wrap" class="jg-pm-row" style="grid-template-columns:repeat(auto-fit, minmax(145px, 1fr));"' + (isEditingSiga ? ' hidden' : '') + '>' +
          '<div id="jg-pm-valor-col">' +
            '<label class="form-label" id="jg-pm-valor-lbl" for="jg-pm-valor">Porcentaje (%)</label>' +
            '<input type="text" id="jg-pm-valor" inputmode="decimal" autocomplete="off" class="form-input" value="' + esc(initialValorDisplay) + '" style="height:40px;text-align:right;">' +
          '</div>' +
          '<div id="jg-pm-qty-col">' +
            '<label class="form-label" id="jg-pm-qty-lbl" for="jg-pm-qty" title="Cantidad en ciclo (máx. ' + esc(fmtInt(maxAllowedCycle)) + ')">Cantidad en ciclo (máx. ' + fmtInt(maxAllowedCycle) + ')</label>' +
            '<input type="number" id="jg-pm-qty" class="form-input" min="1" max="' + esc(Math.max(1, maxAllowedCycle)) + '" value="' + esc(initialQty) + '" style="height:40px;text-align:right;">' +
          '</div>' +
          '<div id="jg-pm-pct-col">' +
            '<label class="form-label" id="jg-pm-pct-lbl" for="jg-pm-pct" title="% del ciclo (' + esc(fmtInt(cycleTotal)) + ')">% del ciclo (' + fmtInt(cycleTotal) + ')</label>' +
            '<input type="text" id="jg-pm-pct" inputmode="decimal" class="form-input" value="' + esc(fmtPct(initialQty, cycleTotal)) + '" style="height:40px;font-weight:700;text-align:right;">' +
          '</div>' +
        '</div>' +

        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.25rem;">' +
          '<button type="button" class="btn-secondary" id="jg-pm-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" id="jg-pm-submit" style="width:100%;height:40px;justify-content:center;">Guardar</button>' +
        '</div>' +
      '</form>';

    var tipoSel = dlg.querySelector('#jg-pm-tipo');
    var catWrap = dlg.querySelector('#jg-pm-cat-wrap');
    var catSearch = dlg.querySelector('#jg-pm-cat-search');
    var catSelect = dlg.querySelector('#jg-pm-cat-select');
    var saleWrap = dlg.querySelector('#jg-pm-sale-wrap');
    var saleLbl = dlg.querySelector('#jg-pm-sale-lbl');
    var saleSearch = dlg.querySelector('#jg-pm-sale-search');
    var saleSelect = dlg.querySelector('#jg-pm-sale-select');
    var nameRow = dlg.querySelector('#jg-pm-name-row');
    var imgBox = dlg.querySelector('#jg-pm-img-box');
    var nombreInp = dlg.querySelector('#jg-pm-nombre');
    var imgPreview = dlg.querySelector('#jg-pm-img-preview');
    var imgFileInp = dlg.querySelector('#jg-pm-img-file');
    var imgClearBtn = dlg.querySelector('#jg-pm-img-clear');
    var valWrap = dlg.querySelector('#jg-pm-val-wrap');
    var valCol = dlg.querySelector('#jg-pm-valor-col');
    var valLbl = dlg.querySelector('#jg-pm-valor-lbl');
    var valInp = dlg.querySelector('#jg-pm-valor');
    var qtyLbl = dlg.querySelector('#jg-pm-qty-lbl');
    var qtyInp = dlg.querySelector('#jg-pm-qty');
    var pctLbl = dlg.querySelector('#jg-pm-pct-lbl');
    var pctInp = dlg.querySelector('#jg-pm-pct');
    var submitBtn = dlg.querySelector('#jg-pm-submit');

    var addAllSelected = false;
    var maxPerProdAll = unlinkedCanjeArts.length > 0 ? Math.floor(maxAllowedCycle / unlinkedCanjeArts.length) : 0;
    var lastSalePool = [];
    var saleSearchTimer = null;
    var saleFetchSeq = 0;

    var memSalesInit = getMemSaleArticles() || [];
    var selectedArt = p.articuloId
      ? catalog.all.find(function (a) { return Number(a.id) === Number(p.articuloId); }) ||
        memSalesInit.find(function (a) { return Number(a.id) === Number(p.articuloId); }) || {
          id: p.articuloId, c: p.articuloCodigo, n: p.articuloNombre, p1f: p.articuloPrecio, im: p.imagenUrl
        }
      : null;

    function parseValorByTipo(tipo) {
      var raw = String((valInp && valInp.value) || '').trim();
      if (tipo === 'puntos_club') {
        var digits = raw.replace(/\D/g, '');
        return digits ? Math.min(10000000, parseInt(digits, 10) || 0) : 0;
      }
      if (tipo === 'descuento_pct') {
        var num = parseFloat(raw.replace(',', '.'));
        return isFinite(num) ? Math.max(0, Math.min(100, Math.round(num * 100) / 100)) : 0;
      }
      return 0;
    }

    function resolveAutoIcono() {
      var t = tipoSel ? tipoSel.value : p.tipo;
      var v = parseValorByTipo(t);
      if (t === 'descuento_pct') return (v || 0) + '%';
      if (t === 'puntos_club') return fmtInt(v || 0) + ' pts';
      if (t === 'producto_venta') return '🛒';
      if (t === 'premio_catalogo') return '🎁';
      return '🍀';
    }

    function renderImgPreview() {
      if (currentImageUrl) {
        imgPreview.innerHTML = '<img src="' + esc(currentImageUrl) + '" alt="" style="width:100%;height:100%;object-fit:contain;object-position:center;padding:3px;box-sizing:border-box;background:#ffffff;display:block;">';
        imgClearBtn.hidden = false;
      } else {
        var icoTxt = resolveAutoIcono();
        var icoFontSize = icoTxt.length > 5 ? '0.82rem' : '1.3rem';
        imgPreview.innerHTML = '<span style="font-size:' + icoFontSize + ';font-weight:900;color:#111827;text-align:center;line-height:1.1;padding:0 4px;">' + esc(icoTxt) + '</span>';
        imgClearBtn.hidden = true;
      }
    }

    async function renderSaleOptions(queryStr) {
      if (!saleSelect) return;
      var seq = ++saleFetchSeq;
      var res = await searchSaleArticlesForPicker(queryStr, usedArtIds, selectedArt);
      if (seq !== saleFetchSeq) return;
      var items = Array.isArray(res.items) ? res.items : [];
      var totalMatched = Number(res.total || items.length);
      lastSalePool = items;
      if (saleLbl) {
        saleLbl.textContent = 'Producto de Venta con stock (' + fmtInt(totalMatched) + ')';
      }
      if (items.length === 0) {
        saleSelect.innerHTML = '<option value="">Sin coincidencias de productos con stock</option>';
        return;
      }
      var placeholder =
        items.length < totalMatched
          ? 'Seleccionar producto (mostrando ' + items.length + ' de ' + fmtInt(totalMatched) + ')...'
          : 'Seleccionar producto de venta (' + items.length + ')...';
      saleSelect.innerHTML =
        '<option value="">' + esc(placeholder) + '</option>' +
        items.map(function (a) {
          var sel = selectedArt && Number(selectedArt.id) === Number(a.id) ? ' selected' : '';
          var priceTxt = Number(a.p1f) > 0 ? ' ($ ' + fmtArs(a.p1f) + ')' : '';
          var sfTxt = Number(a.sf) > 0 ? ' · Stock: ' + Number(a.sf).toLocaleString('es-AR', { maximumFractionDigits: 2 }) : '';
          return '<option value="' + esc(a.id) + '"' + sel + '>#' + esc(a.c) + ' · ' + esc(a.n) + priceTxt + sfTxt + '</option>';
        }).join('');
    }

    function renderCatOptions(queryStr) {
      var q = String(queryStr || '').trim().toLowerCase();
      var basePool = unlinkedCanjeArts.slice();
      if (selectedArt && selectedArt.id && !basePool.some(function (a) { return Number(a.id) === Number(selectedArt.id); })) {
        basePool.unshift(selectedArt);
      }
      var pool = q
        ? basePool.filter(function (a) {
            return (String(a.c || '') + ' ' + String(a.n || '')).toLowerCase().indexOf(q) >= 0;
          })
        : basePool;
      if (pool.length === 0) {
        catSelect.innerHTML =
          '<option value="">' +
          (q
            ? 'Sin coincidencias en Catálogo de Premios'
            : 'No hay productos del Catálogo de Premios con stock sin vincular') +
          '</option>';
        return;
      }
      var addAllOpt = !p.id && !q && unlinkedCanjeArts.length > 0
        ? '<option value="__ALL__"' + (addAllSelected ? ' selected' : '') + '>Agregar todos los productos con stock (' + unlinkedCanjeArts.length + ')</option>'
        : '';
      var html =
        '<option value="">Seleccionar producto del Catálogo de Premios (' + pool.length + ')...</option>' +
        addAllOpt +
        pool.map(function (a) {
          var sel = !addAllSelected && selectedArt && Number(selectedArt.id) === Number(a.id) ? ' selected' : '';
          var priceTxt = Number(a.p1f) > 0 ? ' ($ ' + fmtArs(a.p1f) + ')' : '';
          return '<option value="' + esc(a.id) + '"' + sel + '>#' + esc(a.c) + ' · ' + esc(a.n) + priceTxt + '</option>';
        }).join('');
      catSelect.innerHTML = html;
    }

    function updatePctPreview() {
      if (!pctInp || !qtyInp) return;
      var qv = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      if (addAllSelected && tipoSel.value === 'premio_catalogo') {
        var tot = qv * unlinkedCanjeArts.length;
        pctInp.value = fmtInt(tot) + ' (' + fmtPct(tot, cycleTotal) + ')';
      } else {
        pctInp.value = fmtPct(qv, cycleTotal);
      }
    }

    var prevTipo = tipoSel ? tipoSel.value : p.tipo;

    function syncFieldsByTipo() {
      var t = tipoSel.value;
      var tipoChanged = t !== prevTipo;
      prevTipo = t;
      if (t !== 'premio_catalogo') addAllSelected = false;
      var isBulk = t === 'premio_catalogo' && addAllSelected;
      catWrap.hidden = t !== 'premio_catalogo';
      if (saleWrap) saleWrap.hidden = t !== 'producto_venta';
      if (nameRow) nameRow.hidden = isBulk;
      if (imgBox) imgBox.hidden = isBulk;
      if (nombreInp) nombreInp.required = !isBulk;
      valWrap.hidden = t === 'siga_participando';
      valCol.hidden = (t === 'premio_catalogo' || t === 'producto_venta' || t === 'siga_participando');
      if (t === 'puntos_club') {
        valLbl.textContent = 'Puntos Club Fidel';
        valLbl.title = 'Puntos Club Fidel';
        if (valInp) {
          valInp.inputMode = 'numeric';
          valInp.placeholder = 'Ej: 1.000';
          if (tipoChanged) {
            var curPts = parseValorByTipo('puntos_club');
            if (!curPts || curPts <= 100) {
              valInp.value = '1.000';
            } else {
              valInp.value = fmtInt(curPts);
            }
          }
        }
        if (nombreInp) {
          nombreInp.placeholder = 'Ej: 1.000 Puntos Club Fidel';
          var ptsNow = parseValorByTipo('puntos_club');
          if (!nombreInp.value.trim() || /^\d+%\s*de\s*Descuento$/i.test(nombreInp.value.trim())) {
            nombreInp.value = ptsNow > 0 ? (fmtInt(ptsNow) + ' Puntos Club Fidel') : '';
          }
        }
      } else if (t === 'descuento_pct') {
        valLbl.textContent = 'Porcentaje (%)';
        valLbl.title = 'Porcentaje (%)';
        if (valInp) {
          valInp.inputMode = 'decimal';
          valInp.placeholder = 'Ej: 10';
          if (tipoChanged) {
            var curPct = parseValorByTipo('descuento_pct');
            if (!curPct || curPct > 100) valInp.value = '10';
          }
        }
        if (nombreInp) {
          nombreInp.placeholder = 'Ej: 10% de Descuento';
        }
      } else if (t === 'producto_venta') {
        if (nombreInp) {
          nombreInp.placeholder = 'Se completa al elegir el producto';
        }
        if (tipoChanged && (!selectedArt || Number(selectedArt.cfid) === 1)) {
          renderSaleOptions(saleSearch ? saleSearch.value : '');
        }
      }
      if (t === 'siga_participando' && !nombreInp.value.trim()) {
        nombreInp.value = 'Siga Participando';
      }
      if (qtyLbl && qtyInp) {
        if (isBulk) {
          var bulkLblTxt = 'Cantidad c/u (máx. ' + fmtInt(maxPerProdAll) + ')';
          qtyLbl.textContent = bulkLblTxt;
          qtyLbl.title = bulkLblTxt;
          qtyInp.max = String(Math.max(1, maxPerProdAll));
          if (parseInt(qtyInp.value || '1', 10) > Math.max(1, maxPerProdAll)) {
            qtyInp.value = '1';
          }
        } else {
          var singleLblTxt = 'Cantidad en ciclo (máx. ' + fmtInt(maxAllowedCycle) + ')';
          qtyLbl.textContent = singleLblTxt;
          qtyLbl.title = singleLblTxt;
          qtyInp.max = String(Math.max(1, maxAllowedCycle));
        }
      }
      if (pctLbl) {
        var pctLblTxt = isBulk ? 'Total a asignar' : ('% del ciclo (' + fmtInt(cycleTotal) + ')');
        pctLbl.textContent = pctLblTxt;
        pctLbl.title = pctLblTxt;
      }
      if (pctInp) {
        pctInp.readOnly = Boolean(isBulk);
        pctInp.style.opacity = isBulk ? '0.9' : '1';
      }
      if (submitBtn) {
        submitBtn.textContent = isBulk ? ('Agregar Todos (' + unlinkedCanjeArts.length + ')') : 'Guardar';
      }
      updatePctPreview();
      renderImgPreview();
    }

    renderCatOptions('');
    if (p.tipo === 'producto_venta') {
      renderSaleOptions('');
    }
    syncFieldsByTipo();

    tipoSel.addEventListener('change', function () {
      if (tipoSel.value === 'producto_venta') {
        renderSaleOptions(saleSearch ? saleSearch.value : '');
      }
      syncFieldsByTipo();
    });
    if (valInp) {
      valInp.addEventListener('input', function () {
        if (tipoSel.value === 'puntos_club') {
          var digits = String(valInp.value || '').replace(/\D/g, '');
          var pts = digits ? Math.min(10000000, parseInt(digits, 10) || 0) : 0;
          valInp.value = pts > 0 ? fmtInt(pts) : '';
          var curNom = String(nombreInp.value || '').trim();
          if (!curNom || /^[\d.]+\s+Puntos Club Fidel$/i.test(curNom)) {
            nombreInp.value = pts > 0 ? (fmtInt(pts) + ' Puntos Club Fidel') : '';
          }
        }
        renderImgPreview();
      });
    }
    if (qtyInp) qtyInp.addEventListener('input', updatePctPreview);
    if (pctInp) {
      pctInp.addEventListener('focus', function () {
        if (pctInp.readOnly) return;
        pctInp.value = String(pctInp.value || '').replace(/%/g, '').trim();
        try { pctInp.select(); } catch (_e) {}
      });
      pctInp.addEventListener('input', function () {
        if (pctInp.readOnly || !qtyInp) return;
        var raw = String(pctInp.value || '').replace(/%/g, '').replace(/\s+/g, '').replace(',', '.');
        var pctVal = parseFloat(raw);
        if (!isFinite(pctVal) || pctVal < 0) return;
        if (pctVal > 100) pctVal = 100;
        var calcQty = Math.round((pctVal / 100) * cycleTotal);
        if (pctVal > 0 && calcQty < 1) calcQty = 1;
        if (maxAllowedCycle > 0 && calcQty > maxAllowedCycle) calcQty = maxAllowedCycle;
        qtyInp.value = String(calcQty);
      });
      pctInp.addEventListener('blur', function () {
        if (pctInp.readOnly) return;
        updatePctPreview();
      });
    }
    catSearch.addEventListener('input', function () {
      if (catSearch.value.trim()) {
        addAllSelected = false;
        syncFieldsByTipo();
      }
      renderCatOptions(catSearch.value);
    });
    catSelect.addEventListener('change', function () {
      if (catSelect.value === '__ALL__') {
        addAllSelected = true;
        selectedArt = null;
        if (qtyInp) qtyInp.value = '1';
        syncFieldsByTipo();
        return;
      }
      addAllSelected = false;
      var aid = Number(catSelect.value) || 0;
      selectedArt =
        unlinkedCanjeArts.find(function (a) { return Number(a.id) === aid; }) ||
        catalog.cfid.find(function (a) { return Number(a.id) === aid; }) ||
        null;
      if (selectedArt) {
        nombreInp.value = selectedArt.n || '';
        currentImageUrl = resolveArticleImageUrl(selectedArt);
      }
      syncFieldsByTipo();
    });

    if (saleSearch) {
      saleSearch.addEventListener('input', function () {
        clearTimeout(saleSearchTimer);
        var hasMem = Array.isArray(getMemSaleArticles());
        saleSearchTimer = setTimeout(function () {
          renderSaleOptions(saleSearch.value);
        }, hasMem ? 60 : 220);
      });
    }

    if (saleSelect) {
      saleSelect.addEventListener('change', function () {
        var aid = Number(saleSelect.value) || 0;
        var memAll = getMemSaleArticles() || [];
        selectedArt =
          lastSalePool.find(function (a) { return Number(a.id) === aid; }) ||
          memAll.find(function (a) { return Number(a.id) === aid; }) ||
          null;
        if (selectedArt) {
          nombreInp.value = selectedArt.n || '';
          currentImageUrl = resolveArticleImageUrl(selectedArt);
        }
        syncFieldsByTipo();
      });
    }

    imgFileInp.addEventListener('change', async function () {
      var file = imgFileInp.files && imgFileInp.files[0];
      if (!file) return;
      submitBtn.disabled = true;
      try {
        var squareDataUrl = await cropImageFileToSquareDataUrl(file, 400);
        var up = await apiJuegos('POST', { action: 'upload_premio_image', dataUrl: squareDataUrl });
        if (!up.ok || !up.imageUrl) {
          showToast(up.message || 'No se pudo subir la imagen 1:1.', true);
        } else {
          currentImageUrl = up.imageUrl;
          renderImgPreview();
          showToast('Imagen 1:1 cargada.');
        }
      } catch (err) {
        showToast(err && err.message ? err.message : 'Error procesando imagen.', true);
      } finally {
        submitBtn.disabled = false;
        imgFileInp.value = '';
      }
    });

    imgClearBtn.addEventListener('click', function () {
      currentImageUrl = '';
      renderImgPreview();
    });

    dlg.querySelector('#jg-pm-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-pm-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-pm-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var t = tipoSel.value;
      if (t === 'premio_catalogo' && addAllSelected) {
        if (unlinkedCanjeArts.length === 0) {
          showToast('No hay productos del Catálogo de Premios con stock positivo sin vincular.', true);
          return;
        }
        var perProd = Math.max(1, parseInt((qtyInp && qtyInp.value) || '1', 10) || 1);
        if (perProd * unlinkedCanjeArts.length > maxAllowedCycle) {
          showToast(
            'Supera el disponible en el ciclo (' + fmtInt(maxAllowedCycle) + ' de ' + fmtInt(cycleTotal) + ').',
            true
          );
          if (qtyInp) qtyInp.focus();
          return;
        }
        submitBtn.disabled = true;
        var resAll = await apiJuegos('POST', {
          action: 'add_all_canje_premios',
          cantidadPorProducto: perProd
        });
        submitBtn.disabled = false;
        if (!resAll.ok) {
          showToast(resAll.message || 'No se pudieron agregar los productos.', true);
          return;
        }
        JSTATE.db = resAll.db;
        JSTATE.summary = resAll.summary;
        dlg.close();
        showToast('Se agregaron ' + (resAll.addedCount || unlinkedCanjeArts.length) + ' productos del Catálogo de Premios.');
        renderWorkspace();
        return;
      }
      if (t === 'premio_catalogo' && !selectedArt) {
        showToast('Seleccioná un producto del Catálogo de Premios.', true);
        catSelect.focus();
        return;
      }
      if (t === 'producto_venta' && !selectedArt) {
        showToast('Seleccioná un Producto de Venta.', true);
        if (saleSelect) saleSelect.focus();
        return;
      }
      var parsedValor = parseValorByTipo(t);
      if (t === 'descuento_pct' && parsedValor <= 0) {
        showToast('Ingresá un porcentaje de descuento mayor a 0.', true);
        if (valInp) valInp.focus();
        return;
      }
      if (t === 'puntos_club' && parsedValor <= 0) {
        showToast('Ingresá una cantidad de puntos del Club Fidel mayor a 0.', true);
        if (valInp) valInp.focus();
        return;
      }
      var isArtTipo = t === 'premio_catalogo' || t === 'producto_venta';
      var activoVal = isEditingSiga ? true : dlg.querySelector('#jg-pm-activo').value === '1';
      var qtyVal = t === 'siga_participando' ? 0 : Math.max(0, parseInt((qtyInp && qtyInp.value) || '0', 10) || 0);
      if (t !== 'siga_participando' && qtyVal <= 0) {
        showToast('Indicá cuántas veces sale este premio en el ciclo.', true);
        if (qtyInp) qtyInp.focus();
        return;
      }
      if (t !== 'siga_participando' && activoVal && qtyVal > maxAllowedCycle) {
        showToast('Supera el ciclo de ' + fmtInt(cycleTotal) + ' jugadas (disponible: ' + fmtInt(maxAllowedCycle) + ').', true);
        if (qtyInp) qtyInp.focus();
        return;
      }
      var payload = {
        id: p.id || '',
        nombre: nombreInp.value.trim(),
        tipo: t,
        valor: (t === 'descuento_pct' || t === 'puntos_club') ? parsedValor : 0,
        articuloId: isArtTipo && selectedArt ? Number(selectedArt.id) : null,
        articuloCodigo: isArtTipo && selectedArt ? String(selectedArt.c || '') : '',
        articuloNombre: isArtTipo && selectedArt ? String(selectedArt.n || '') : '',
        articuloPrecio: isArtTipo && selectedArt ? Number(selectedArt.p1f) || 0 : 0,
        imagenUrl: currentImageUrl || (isArtTipo && selectedArt ? resolveArticleImageUrl(selectedArt) : ''),
        icono: resolveAutoIcono(),
        cantidadPorCiclo: qtyVal,
        activo: activoVal
      };
      var res = await apiJuegos('POST', { action: 'save_premio', premio: payload });
      if (!res.ok) {
        showToast(res.message || 'No se pudo guardar el premio.', true);
        return;
      }
      JSTATE.db = res.db;
      JSTATE.summary = res.summary;
      dlg.close();
      showToast('Premio guardado.');
      renderWorkspace();
    });

    if (!dlg.open) dlg.showModal();
  }

  function renderWorkspace() {
    injectSlots3x3Styles();
    var body = document.getElementById('juegos-workspace-body');
    if (!body) return;
    if (JSTATE.trucoInstance && typeof JSTATE.trucoInstance.destroy === 'function') {
      JSTATE.trucoInstance.destroy();
      JSTATE.trucoInstance = null;
    }
    if (JSTATE.ruletaInstance && typeof JSTATE.ruletaInstance.destroy === 'function') {
      JSTATE.ruletaInstance.destroy();
      JSTATE.ruletaInstance = null;
    }
    if (JSTATE.ruletaCasinoInstance && typeof JSTATE.ruletaCasinoInstance.destroy === 'function') {
      JSTATE.ruletaCasinoInstance.destroy();
      JSTATE.ruletaCasinoInstance = null;
    }
    if (JSTATE.poolInstance && typeof JSTATE.poolInstance.destroy === 'function') {
      JSTATE.poolInstance.destroy();
      JSTATE.poolInstance = null;
    }
    if (JSTATE.bingoInstance && typeof JSTATE.bingoInstance.destroy === 'function') {
      JSTATE.bingoInstance.destroy();
      JSTATE.bingoInstance = null;
    }
    if (JSTATE.loading && !JSTATE.db) {
      body.innerHTML = '<div style="padding:2rem;text-align:center;color:var(--text-muted);">Cargando Juegos y Sorteos...</div>';
      return;
    }
    if (!JSTATE.db) {
      body.innerHTML = '<div style="padding:2rem;text-align:center;color:var(--text-muted);">No se pudieron cargar los datos.</div>';
      return;
    }

    if (JSTATE.sub === 'jugar') {
      var activePlayKey = JSTATE.playGameOverride || JSTATE.db.juegoVigente || 'slots';
      if (activePlayKey === 'truco') {
        body.innerHTML = renderJugarTrucoView();
        var trStage = body.querySelector('#erp-juegos-stage');
        var trFsBtn = body.querySelector('#btn-erp-juegos-fs');
        if (trFsBtn && trStage) {
          var syncTrFsLabel = function () {
            trFsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          };
          trFsBtn.addEventListener('click', async function () {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (typeof trStage.requestFullscreen === 'function') await trStage.requestFullscreen();
            } catch (_e) {}
            syncTrFsLabel();
          });
          if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
            window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
            document.addEventListener('fullscreenchange', function () {
              var b = document.getElementById('btn-erp-juegos-fs');
              if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
            });
          }
        }
        var trMount = body.querySelector('#erp-truco-mount');
        var trPool = getSharedPremiosPool(JSTATE.db);
        var trPremios = (trPool.premios || []).filter(function (p) {
          return (
            p.activo &&
            p.tipo !== 'siga_participando' &&
            (Number(p.otorgadosCiclo) || 0) < (Number(p.cantidadPorCiclo) || 0)
          );
        });
        if (trMount && window.MS_TRUCO && typeof window.MS_TRUCO.mount === 'function') {
          JSTATE.trucoInstance = window.MS_TRUCO.mount(trMount, {
            mode: 'kiosco',
            apiUrl: getApiUrl(),
            premios: trPremios,
            onWin: function (resp, doneCb) { openWinnerPopup(resp, doneCb); },
            onNotice: function (msg, doneCb) { openNoticePopup(msg, doneCb); },
            onToast: function (msg, isErr) { showToast(msg, isErr); }
          });
        }
        return;
      }

      if (activePlayKey === 'ruleta') {
        body.innerHTML = renderJugarRuletaView();
        var rfStage = body.querySelector('#erp-juegos-stage');
        var rfFsBtn = body.querySelector('#btn-erp-juegos-fs');
        if (rfFsBtn && rfStage) {
          var syncRfFsLabel = function () {
            rfFsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          };
          rfFsBtn.addEventListener('click', async function () {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (typeof rfStage.requestFullscreen === 'function') await rfStage.requestFullscreen();
            } catch (_e) {}
            syncRfFsLabel();
          });
          if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
            window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
            document.addEventListener('fullscreenchange', function () {
              var b = document.getElementById('btn-erp-juegos-fs');
              if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
            });
          }
        }
        var rfMount = body.querySelector('#erp-ruleta-mount');
        var rfGame = (JSTATE.db.juegos && JSTATE.db.juegos.ruleta) || { casillerosRueda: 12 };
        var rfPool = getSharedPremiosPool(JSTATE.db);
        var rfPremios = (rfPool.premios || []).filter(function (p) { return p.activo; });
        var boot = window.__ERP_TENANT_BOOT__ || {};
        var brandLogo = boot.logoSymbolUrl || (boot.isBase ? '/sistema/assets/img/minisistema/icon-192.png' : '/sistema/assets/img/casanueva/icon-192.png');
        if (rfMount && window.MS_RULETA && typeof window.MS_RULETA.mount === 'function') {
          JSTATE.ruletaInstance = window.MS_RULETA.mount(rfMount, {
            mode: 'kiosco',
            apiUrl: getApiUrl(),
            accentColor: isBaseTenant() ? '#56D7A1' : '#d4a017',
            brandLogo: brandLogo,
            casillerosRueda: Number(rfGame.casillerosRueda) || 12,
            premios: rfPremios,
            onWin: function (resp, doneCb) { openWinnerPopup(resp, doneCb); },
            onNotice: function (msg, doneCb) { openNoticePopup(msg, doneCb); },
            onToast: function (msg, isErr) { showToast(msg, isErr); }
          });
        }
        return;
      }

      if (activePlayKey === 'ruleta_casino') {
        body.innerHTML = renderJugarRuletaCasinoView();
        var rcStage = body.querySelector('#erp-juegos-stage');
        var rcFsBtn = body.querySelector('#btn-erp-juegos-fs');
        if (rcFsBtn && rcStage) {
          var syncRcFsLabel = function () {
            rcFsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          };
          rcFsBtn.addEventListener('click', async function () {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (typeof rcStage.requestFullscreen === 'function') await rcStage.requestFullscreen();
            } catch (_e) {}
            syncRcFsLabel();
          });
          if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
            window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
            document.addEventListener('fullscreenchange', function () {
              var b = document.getElementById('btn-erp-juegos-fs');
              if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
            });
          }
        }
        var rcMount = body.querySelector('#erp-ruleta-casino-mount');
        var rcGame = (JSTATE.db.juegos && JSTATE.db.juegos.ruleta_casino) || { plenosPorJugada: 3 };
        if (rcMount && window.MS_RULETA_CASINO && typeof window.MS_RULETA_CASINO.mount === 'function') {
          JSTATE.ruletaCasinoInstance = window.MS_RULETA_CASINO.mount(rcMount, {
            mode: 'kiosco',
            apiUrl: getApiUrl(),
            accentColor: isBaseTenant() ? '#56D7A1' : '#d4a017',
            plenosPorJugada: Math.max(3, Math.min(12, Number(rcGame.plenosPorJugada) || 3)),
            onWin: function (resp, doneCb) { openWinnerPopup(resp, doneCb); },
            onNotice: function (msg, doneCb) { openNoticePopup(msg, doneCb); },
            onToast: function (msg, isErr) { showToast(msg, isErr); }
          });
        }
        return;
      }

      if (activePlayKey === 'pool') {
        body.innerHTML = renderJugarPoolView();
        var plStage = body.querySelector('#erp-juegos-stage');
        var plFsBtn = body.querySelector('#btn-erp-juegos-fs');
        if (plFsBtn && plStage) {
          var syncPlFsLabel = function () {
            plFsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          };
          plFsBtn.addEventListener('click', async function () {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (typeof plStage.requestFullscreen === 'function') await plStage.requestFullscreen();
            } catch (_e) {}
            syncPlFsLabel();
          });
          if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
            window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
            document.addEventListener('fullscreenchange', function () {
              var b = document.getElementById('btn-erp-juegos-fs');
              if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
            });
          }
        }
        var plMount = body.querySelector('#erp-pool-mount');
        if (plMount && window.MS_POOL && typeof window.MS_POOL.mount === 'function') {
          JSTATE.poolInstance = window.MS_POOL.mount(plMount, {
            mode: 'kiosco',
            apiUrl: getApiUrl(),
            accentColor: isBaseTenant() ? '#56D7A1' : '#d4a017',
            onWin: function (resp, doneCb) { openWinnerPopup(resp, doneCb); },
            onNotice: function (msg, doneCb) { openNoticePopup(msg, doneCb); },
            onToast: function (msg, isErr) { showToast(msg, isErr); }
          });
        }
        return;
      }

      if (activePlayKey === 'bingo') {
        body.innerHTML = renderJugarBingoView();
        var bgStage = body.querySelector('#erp-juegos-stage');
        var bgFsBtn = body.querySelector('#btn-erp-juegos-fs');
        if (bgFsBtn && bgStage) {
          var syncBgFsLabel = function () {
            bgFsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          };
          bgFsBtn.addEventListener('click', async function () {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (typeof bgStage.requestFullscreen === 'function') await bgStage.requestFullscreen();
            } catch (_e) {}
            syncBgFsLabel();
          });
          if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
            window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
            document.addEventListener('fullscreenchange', function () {
              var b = document.getElementById('btn-erp-juegos-fs');
              if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
            });
          }
        }
        var bgMount = body.querySelector('#erp-bingo-mount');
        if (bgMount && window.MS_BINGO && typeof window.MS_BINGO.mount === 'function') {
          JSTATE.bingoInstance = window.MS_BINGO.mount(bgMount, {
            mode: 'kiosco',
            apiUrl: getApiUrl(),
            onWin: function (resp, doneCb) { openWinnerPopup(resp, doneCb); },
            onNotice: function (msg, doneCb) { openNoticePopup(msg, doneCb); },
            onToast: function (msg, isErr) { showToast(msg, isErr); }
          });
        }
        return;
      }

      body.innerHTML = renderJugarView(JSTATE.db);
      var sharedSlotsPool = getSharedPremiosPool(JSTATE.db);
      var pool = (sharedSlotsPool && Array.isArray(sharedSlotsPool.premios))
        ? sharedSlotsPool.premios.filter(function (p) { return p.activo; })
        : [];
      if (pool.length === 0) pool = [{ id: '_a', icono: '10%', nombre: '10% OFF' }, { id: '_b', icono: '20%', nombre: '20% OFF' }, { id: '_c', icono: '🍀', nombre: 'Siga Participando' }];
      for (var c = 0; c < 3; c++) {
        setStatic3x3Column(
          c,
          pool[(c + 0) % pool.length],
          pool[(c + 1) % pool.length],
          pool[(c + 2) % pool.length]
        );
      }

      var stage = body.querySelector('#erp-juegos-stage');
      var fsBtn = body.querySelector('#btn-erp-juegos-fs');
      if (fsBtn && stage) {
        var syncFsLabel = function () {
          fsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
        };
        fsBtn.addEventListener('click', async function () {
          try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else if (typeof stage.requestFullscreen === 'function') await stage.requestFullscreen();
          } catch (_e) {}
          syncFsLabel();
        });
        if (!window.__MS_ERP_JUEGOS_FS_BOUND__) {
          window.__MS_ERP_JUEGOS_FS_BOUND__ = true;
          document.addEventListener('fullscreenchange', function () {
            var b = document.getElementById('btn-erp-juegos-fs');
            if (b) b.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
          });
        }
      }

      var dniInp = body.querySelector('#erp-slots-dni-input');
      var spinBtn = body.querySelector('#btn-erp-slots-spin');

      var triggerSpin = async function () {
        if (JSTATE.spinning) return;
        var cleanDni = String(dniInp ? dniInp.value : '').replace(/\D/g, '');
        if (cleanDni.length < 6) {
          showToast('Ingresá un número de documento (DNI) válido para jugar.', true);
          if (dniInp) dniInp.focus();
          return;
        }
        JSTATE.spinning = true;
        spinBtn.disabled = true;
        spinBtn.textContent = 'GIRANDO...';
        var payline = document.getElementById('erp-slots-payline');
        if (payline) payline.classList.remove('is-win');

        var resp = await apiJuegos('POST', {
          action: 'play',
          juegoKey: activePlayKey,
          origen: 'kiosco_windows',
          clienteDni: cleanDni
        });

        if (!resp || !resp.ok) {
          JSTATE.spinning = false;
          spinBtn.disabled = false;
          spinBtn.textContent = 'JUGAR AHORA';
          if (dniInp) {
            dniInp.value = '';
          }
          if (resp && resp.limitReached) {
            openNoticePopup('Próxima posibilidad mañana', function () {
              if (dniInp) dniInp.focus();
            });
          } else {
            if (dniInp) dniInp.focus();
            showToast((resp && resp.message) || 'No se pudo completar la jugada.', true);
          }
          return;
        }

        var finalReels = Array.isArray(resp.reels) ? resp.reels : [pool[0], pool[1 % pool.length], pool[2 % pool.length]];
        await animate3x3VerticalColumns(pool, finalReels, Boolean(resp.won));

        JSTATE.spinning = false;
        spinBtn.disabled = false;
        spinBtn.textContent = 'JUGAR AHORA';
        if (dniInp) {
          dniInp.value = '';
          dniInp.focus();
        }

        if (resp.won && resp.codigoRecord) {
          openWinnerPopup(resp, function () {
            if (dniInp) dniInp.focus();
          });
        }
      };

      if (spinBtn) spinBtn.addEventListener('click', triggerSpin);
      if (dniInp) {
        dniInp.value = '';
        setTimeout(function () { dniInp.focus(); }, 60);
        dniInp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); triggerSpin(); }
        });
      }
      return;
    }

    if (JSTATE.sub === 'premios') {
      body.innerHTML = renderPremiosView(JSTATE.db, JSTATE.summary);
      var cicloPresetSel = body.querySelector('#jg-cfg-ciclo-preset');
      var cicloCustomWrap = body.querySelector('#jg-cfg-ciclo-custom-wrap');
      var cicloCustomInp = body.querySelector('#jg-cfg-ciclo-custom');
      if (cicloPresetSel && cicloCustomWrap) {
        cicloPresetSel.addEventListener('change', function () {
          var isCustom = cicloPresetSel.value === 'custom';
          cicloCustomWrap.hidden = !isCustom;
          if (isCustom && cicloCustomInp) {
            cicloCustomInp.focus();
            cicloCustomInp.select();
          }
        });
      }
      var premiosCfgForm = body.querySelector('#jg-premios-cfg-form');
      if (premiosCfgForm) {
        premiosCfgForm.addEventListener('submit', async function (e) {
          e.preventDefault();
          var jugadasPorCiclo =
            cicloPresetSel && cicloPresetSel.value !== 'custom'
              ? parseInt(cicloPresetSel.value, 10) || 1000
              : parseInt((cicloCustomInp && cicloCustomInp.value) || '1000', 10) || 1000;
          if (jugadasPorCiclo < 10) {
            showToast('El ciclo debe tener al menos 10 jugadas.', true);
            return;
          }
          var res = await apiJuegos('POST', {
            action: 'save_config',
            scope: 'premios',
            keepJuegoVigente: true,
            activo: body.querySelector('#jg-cfg-activo').value === '1',
            jugadasPorCiclo: jugadasPorCiclo,
            validezDiasCodigo: parseInt(body.querySelector('#jg-cfg-validez').value || '7', 10) || 7
          });
          if (!res.ok) { showToast(res.message || 'No se pudo guardar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast('Distribución y parámetros de premios guardados.');
          renderWorkspace();
        });
      }
      var lastRepBtn = body.querySelector('#btn-jg-last-cycle-report');
      if (lastRepBtn) {
        lastRepBtn.addEventListener('click', function () {
          var reps = Array.isArray(JSTATE.db && JSTATE.db.ciclosInformes) ? JSTATE.db.ciclosInformes : [];
          if (reps.length > 0) {
            openCycleReportPopup(reps.slice(0, 10), { historicalView: true });
          }
        });
      }
      var newBtn = body.querySelector('#btn-jg-new-premio');
      if (newBtn) newBtn.addEventListener('click', function () { openPremioModal(null); });
      var rstBtn = body.querySelector('#btn-jg-reset-pool');
      if (rstBtn) {
        rstBtn.addEventListener('click', function () {
          openConfirmDialog(
            'Reiniciar ciclo de premios',
            'Se pondrán en 0 los participantes, jugadas diarias y entregas de premios de todos los juegos. Los códigos ya emitidos siguen vigentes.',
            'Reiniciar',
            async function () {
              var res = await apiJuegos('POST', { action: 'reset_counters' });
              if (!res.ok) { showToast(res.message || 'Error al reiniciar.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Ciclo de premios reiniciado.');
              renderWorkspace();
            }
          );
        });
      }
      body.querySelectorAll('[data-jg-edit-premio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-jg-edit-premio');
          var poolRef = getSharedPremiosPool(JSTATE.db);
          var premio = (poolRef.premios || []).find(function (x) { return x.id === pid; });
          if (premio) openPremioModal(premio);
        });
      });
      body.querySelectorAll('[data-jg-del-premio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-jg-del-premio');
          var poolRef = getSharedPremiosPool(JSTATE.db);
          var premio = (poolRef.premios || []).find(function (x) { return x.id === pid; });
          openConfirmDialog(
            'Eliminar premio',
            '¿Eliminar "' + (premio ? premio.nombre : pid) + '" de los premios compartidos?',
            'Eliminar',
            async function () {
              var res = await apiJuegos('POST', { action: 'delete_premio', premioId: pid });
              if (!res.ok) { showToast(res.message || 'Error al eliminar.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Premio eliminado.');
              renderWorkspace();
            }
          );
        });
      });
      return;
    }

    if (JSTATE.sub === 'slots' || JSTATE.sub === 'truco' || JSTATE.sub === 'ruleta' || JSTATE.sub === 'ruleta_casino' || JSTATE.sub === 'pool' || JSTATE.sub === 'bingo') {
      var activeCfgKey = JSTATE.sub;
      var activeCfgTitle =
        activeCfgKey === 'truco'
          ? 'Truco'
          : activeCfgKey === 'ruleta'
            ? 'Rueda de la Fortuna'
            : activeCfgKey === 'ruleta_casino'
              ? 'Ruleta'
              : activeCfgKey === 'pool'
                ? 'Pool'
                : activeCfgKey === 'bingo'
                  ? 'Bingo'
                  : 'Slots';
      body.innerHTML = renderGameConfigView(JSTATE.db, JSTATE.summary, activeCfgKey);
      var cfgForm = body.querySelector('#jg-slots-cfg-form');
      if (cfgForm) {
        cfgForm.addEventListener('submit', async function (e) {
          e.preventDefault();
          var cfgPayload = {
            action: 'save_config',
            juegoVigente: activeCfgKey,
            activo: body.querySelector('#jg-cfg-activo').value === '1',
            validezDiasCodigo: parseInt(body.querySelector('#jg-cfg-validez').value || '7', 10) || 7
          };
          var casSel = body.querySelector('#jg-cfg-ruleta-casilleros');
          if (activeCfgKey === 'ruleta' && casSel) {
            cfgPayload.casillerosRueda = parseInt(casSel.value || '12', 10) || 12;
          }
          var plenosSel = body.querySelector('#jg-cfg-ruleta-plenos');
          if (activeCfgKey === 'ruleta_casino' && plenosSel) {
            cfgPayload.plenosPorJugada = Math.max(3, Math.min(12, parseInt(plenosSel.value || '3', 10) || 3));
          }
          var bingoDiasInp = body.querySelector('#jg-cfg-bingo-dias');
          if (activeCfgKey === 'bingo' && bingoDiasInp) {
            cfgPayload.bingoDuracionDias = Math.max(1, Math.min(365, parseInt(bingoDiasInp.value || '30', 10) || 30));
          }
          var res = await apiJuegos('POST', cfgPayload);
          if (!res.ok) { showToast(res.message || 'No se pudo guardar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast(activeCfgTitle + ' activado como juego vigente.');
          renderWorkspace();
        });
      }
      var bingoCutBtn = body.querySelector('#btn-jg-bingo-cut');
      if (bingoCutBtn) {
        bingoCutBtn.addEventListener('click', function () {
          openConfirmDialog(
            'Cortar Bingo ahora',
            'Se finalizará la edición actual del Bingo inmediatamente. Los clientes no podrán sacar más bolillas hasta iniciar una nueva edición.',
            'Cortar Bingo',
            async function () {
              var res = await apiJuegos('POST', { action: 'bingo_cut' });
              if (!res.ok) { showToast(res.message || 'No se pudo cortar el Bingo.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Edición de Bingo finalizada.');
              renderWorkspace();
            }
          );
        });
      }
      var bingoNewBtn = body.querySelector('#btn-jg-bingo-new');
      if (bingoNewBtn) {
        bingoNewBtn.addEventListener('click', function () {
          var durInp = body.querySelector('#jg-cfg-bingo-dias');
          var nextDur = Math.max(1, Math.min(365, parseInt((durInp && durInp.value) || '30', 10) || 30));
          openConfirmDialog(
            'Iniciar Nueva Edición de Bingo',
            'Comenzará una nueva edición de ' + nextDur + ' días con cartones nuevos para todos los DNI.',
            'Iniciar Nueva Edición',
            async function () {
              var res = await apiJuegos('POST', { action: 'bingo_new_edition', duracionDias: nextDur });
              if (!res.ok) { showToast(res.message || 'No se pudo iniciar la nueva edición.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Nueva edición de Bingo iniciada por ' + nextDur + ' días.');
              renderWorkspace();
            }
          );
        });
      }
      var casSelLive = body.querySelector('#jg-cfg-ruleta-casilleros');
      var pendingCasSavePromise = null;
      var persistRuletaCasilleros = function (val, silent) {
        var nextCas = Math.max(6, Math.min(24, parseInt(val || '12', 10) || 12));
        if (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta) {
          JSTATE.db.juegos.ruleta.casillerosRueda = nextCas;
        }
        var p = apiJuegos('POST', {
          action: 'save_config',
          gameKey: 'ruleta',
          keepJuegoVigente: true,
          casillerosRueda: nextCas
        }).then(function (res) {
          if (res && res.ok && res.db) {
            JSTATE.db = res.db;
            JSTATE.summary = res.summary || JSTATE.summary;
            if (!silent) showToast('Rueda configurada con ' + nextCas + ' casilleros.');
          } else if (!silent) {
            showToast((res && res.message) || 'No se pudo guardar la cantidad de casilleros.', true);
          }
          return res;
        }).catch(function () {
          if (!silent) showToast('No se pudo guardar la cantidad de casilleros.', true);
          return null;
        });
        pendingCasSavePromise = p;
        return p;
      };
      if (activeCfgKey === 'ruleta' && casSelLive) {
        casSelLive.addEventListener('change', function () {
          persistRuletaCasilleros(casSelLive.value, false);
        });
      }
      var plenosSelLive = body.querySelector('#jg-cfg-ruleta-plenos');
      var pendingPlenosSavePromise = null;
      var persistRuletaPlenos = function (val, silent) {
        var nextPlenos = Math.max(3, Math.min(12, parseInt(val || '3', 10) || 3));
        if (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta_casino) {
          JSTATE.db.juegos.ruleta_casino.plenosPorJugada = nextPlenos;
        }
        var p = apiJuegos('POST', {
          action: 'save_config',
          gameKey: 'ruleta_casino',
          keepJuegoVigente: true,
          plenosPorJugada: nextPlenos
        }).then(function (res) {
          if (res && res.ok && res.db) {
            JSTATE.db = res.db;
            JSTATE.summary = res.summary || JSTATE.summary;
            if (!silent) showToast('Ruleta configurada con ' + nextPlenos + ' plenos por jugada.');
          } else if (!silent) {
            showToast((res && res.message) || 'No se pudo guardar la cantidad de plenos.', true);
          }
          return res;
        }).catch(function () {
          if (!silent) showToast('No se pudo guardar la cantidad de plenos.', true);
          return null;
        });
        pendingPlenosSavePromise = p;
        return p;
      };
      if (activeCfgKey === 'ruleta_casino' && plenosSelLive) {
        plenosSelLive.addEventListener('change', function () {
          persistRuletaPlenos(plenosSelLive.value, false);
        });
      }
      var goPremiosBtn = body.querySelector('#btn-jg-go-premios');
      if (goPremiosBtn) {
        goPremiosBtn.addEventListener('click', function () {
          openJuegosSubmodule('premios');
        });
      }
      var playBtn = body.querySelector('#btn-jg-play-from-slots');
      if (playBtn) {
        playBtn.addEventListener('click', async function () {
          if (activeCfgKey === 'ruleta' && casSelLive) {
            var desiredCas = Math.max(6, Math.min(24, parseInt(casSelLive.value || '12', 10) || 12));
            var storedCas = Number(JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta && JSTATE.db.juegos.ruleta.casillerosRueda) || 12;
            if (pendingCasSavePromise) {
              try { await pendingCasSavePromise; } catch (_e) {}
            }
            storedCas = Number(JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta && JSTATE.db.juegos.ruleta.casillerosRueda) || 12;
            if (storedCas !== desiredCas) {
              await persistRuletaCasilleros(desiredCas, true);
            }
          }
          if (activeCfgKey === 'ruleta_casino' && plenosSelLive) {
            var desiredPlenos = Math.max(3, Math.min(12, parseInt(plenosSelLive.value || '3', 10) || 3));
            var storedPlenos = Number(JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta_casino && JSTATE.db.juegos.ruleta_casino.plenosPorJugada) || 3;
            if (pendingPlenosSavePromise) {
              try { await pendingPlenosSavePromise; } catch (_e) {}
            }
            storedPlenos = Number(JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.ruleta_casino && JSTATE.db.juegos.ruleta_casino.plenosPorJugada) || 3;
            if (storedPlenos !== desiredPlenos) {
              await persistRuletaPlenos(desiredPlenos, true);
            }
          }
          openJuegosSubmodule('jugar', { playGame: activeCfgKey });
        });
      }
      return;
    }

    if (JSTATE.sub === 'codigos') {
      body.innerHTML = renderCodigosView(JSTATE.db);
      var sInp = body.querySelector('#jg-code-search');
      if (sInp) {
        sInp.addEventListener('input', function () {
          JSTATE.codeSearch = sInp.value;
          renderWorkspace();
          var again = document.getElementById('jg-code-search');
          if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
        });
      }
      var fSel = body.querySelector('#jg-code-filter');
      if (fSel) {
        fSel.addEventListener('change', function () {
          JSTATE.codeFilter = fSel.value;
          renderWorkspace();
        });
      }
      var refBtn = body.querySelector('#btn-jg-refresh-codes');
      if (refBtn) refBtn.addEventListener('click', refreshAdminState);
      body.querySelectorAll('[data-jg-cancel-code]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var code = btn.getAttribute('data-jg-cancel-code');
          openConfirmDialog(
            'Anular código ' + code,
            'El código ' + code + ' dejará de ser válido para canje en el Facturador.',
            'Anular',
            async function () {
              var res = await apiJuegos('POST', { action: 'cancel_code', codigo: code });
              if (!res.ok) { showToast(res.message || 'No se pudo anular.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Código ' + code + ' anulado.');
              renderWorkspace();
            }
          );
        });
      });
      return;
    }

    if (JSTATE.sub === 'convenio_negro11') {
      loadAndRenderConvenioNegro11(body);
      return;
    }

    body.innerHTML = renderUpcomingGameView(JSTATE.sub, JSTATE.db);
  }

  function injectConvenioNegro11Styles() {
    if (document.getElementById('ms-n11-bolillero-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-n11-bolillero-styles';
    st.textContent =
      '@keyframes n11OrbFloat{0%,100%{transform:translateY(0) rotate(0deg);}50%{transform:translateY(-10px) rotate(8deg);}}' +
      '@keyframes n11DrumPulse{0%,100%{box-shadow:0 0 28px rgba(212,164,30,0.28),inset 0 0 36px rgba(238,160,18,0.18);}50%{box-shadow:0 0 54px rgba(245,194,66,0.56),inset 0 0 50px rgba(238,160,18,0.34);}}' +
      '.n11-stage-box{background:linear-gradient(160deg,#0b0b10 0%,#141109 55%,#0a0a0e 100%);border:2px solid #d4a41e;border-radius:20px;padding:1.5rem;color:#ffffff;box-shadow:0 18px 42px rgba(0,0,0,0.35);}' +
      '.n11-stage-box:fullscreen{width:100vw;height:100dvh;border-radius:0;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:2rem;overflow-y:auto;}' +
      '.n11-toolbar-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.75rem;width:100%;max-width:860px;margin:0 auto;}' +
      '@media (max-width:720px){.n11-toolbar-grid{grid-template-columns:1fr;}}' +
      '.n11-uniform-btn{height:44px;width:100%;border-radius:11px;font-weight:800;font-size:0.88rem;display:inline-flex;align-items:center;justify-content:center;gap:0.45rem;cursor:pointer;box-sizing:border-box;transition:transform 0.12s,opacity 0.15s;}' +
      '.n11-uniform-btn:disabled{opacity:0.55;cursor:not-allowed;}' +
      '.n11-drum-ring{width:clamp(220px,28vw,290px);height:clamp(220px,28vw,290px);border-radius:50%;margin:0.65rem auto;background:radial-gradient(circle at 35% 28%,#292110 0%,#0f0e13 72%);border:4px solid #f5c242;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;box-shadow:0 14px 36px rgba(0,0,0,0.6),inset 0 0 34px rgba(212,164,30,0.22);}' +
      '.n11-drum-ring.is-spinning{animation:n11DrumPulse 0.65s infinite ease-in-out;}' +
      '.n11-mini-ball{position:absolute;width:38px;height:38px;border-radius:50%;background:#eca019;border:3px solid #09090c;color:#09090c;font-weight:950;font-size:0.85rem;display:flex;align-items:center;justify-content:center;animation:n11OrbFloat 2.4s infinite ease-in-out;box-shadow:0 4px 10px rgba(0,0,0,0.45);}';
    document.head.appendChild(st);
  }

  async function loadAndRenderConvenioNegro11(body, forceFetch) {
    injectConvenioNegro11Styles();
    if (!JSTATE.negro11Data || forceFetch) {
      JSTATE.negro11Loading = true;
      body.innerHTML = '<div style="padding:2rem;text-align:center;color:var(--text-muted);">Cargando padrón oficial Convenio Negro el 11...</div>';
      var res = await apiClientesConvenio({ action: 'get_convenio_negro11_admin' });
      JSTATE.negro11Loading = false;
      if (!res || !res.ok) {
        body.innerHTML = '<div style="padding:2rem;text-align:center;color:#dc2626;font-weight:700;">' + esc((res && res.message) || 'No se pudo cargar el Convenio Negro el 11.') + '</div>';
        return;
      }
      JSTATE.negro11Data = res;
    }
    renderConvenioNegro11Workspace(body);
  }

  function renderConvenioNegro11Workspace(body) {
    var d = JSTATE.negro11Data || {};
    var conv = d.convenio || {};
    var parts = Array.isArray(conv.participantes) ? conv.participantes : [];
    var sorteo = conv.sorteo || {};
    var win = (sorteo.realizado && sorteo.ganador) ? sorteo.ganador : null;
    var inscAbierta = d.inscripcionAbierta !== false;
    var puedeSortear = Boolean(d.puedeSortear);
    var totalPts = Number(d.totalPuntosOtorgados || parts.length * 2000);

    var q = normalizeSearchText(JSTATE.negro11Search || '');
    var filtered = parts.slice().sort(function (a, b) {
      return Number(b.cuponNumero || 0) - Number(a.cuponNumero || 0);
    }).filter(function (p) {
      if (!q) return true;
      var hay = normalizeSearchText([p.cuponCodigo, p.clienteNombre, p.clienteDni, p.clienteEmail, p.clienteCelular].join(' '));
      return hay.indexOf(q) !== -1;
    });

    var drawBtnLabel = sorteo.realizado
      ? '✓ Sorteo Oficial Realizado'
      : inscAbierta
        ? '🔒 Sorteo EN VIVO: Sáb 16/01 · 13:00 hs'
        : parts.length === 0
          ? 'Sin cupones en urna'
          : '🎱 Girar Bolillero En Vivo ($ 50.000)';

    var drumDisplayCode = win
      ? win.cuponCodigo
      : parts.length > 0
        ? 'N11-••••'
        : 'N11-0000';

    var drumSubText = win
      ? (win.clienteNombre + ' · DNI ' + (win.clienteDniMasked || ''))
      : (fmtInt(parts.length) + ' cupón(es) habilitado(s) en urna');

    var winnerBannerHtml = '';
    if (win) {
      var isDelivered = String(win.estadoEntrega || '').toUpperCase() === 'ENTREGADO';
      winnerBannerHtml =
        '<div style="width:100%;max-width:860px;margin:1rem auto 0;background:linear-gradient(135deg,#1d1709 0%,#121118 100%);border:2px solid #f5c242;border-radius:18px;padding:1.15rem 1.25rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;">' +
          '<div style="display:flex;align-items:center;gap:1rem;flex-wrap:wrap;">' +
            '<div id="n11-admin-winner-qr" data-voucher="' + esc(win.voucherCodigo) + '" data-cupon="' + esc(win.cuponCodigo) + '" style="width:112px;height:112px;background:#ffffff;border-radius:12px;padding:6px;display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>' +
            '<div>' +
              '<span style="display:inline-block;padding:0.2rem 0.65rem;border-radius:999px;background:' + (isDelivered ? '#15803d' : '#f5c242') + ';color:' + (isDelivered ? '#ffffff' : '#09090c') + ';font-size:0.73rem;font-weight:900;">' +
                (isDelivered ? ('✓ PREMIO ENTREGADO (' + esc(win.entregadoAt || '') + ')') : '🏆 GANADOR OFICIAL · PENDIENTE DE ENTREGA') +
              '</span>' +
              '<div style="font-size:1.28rem;font-weight:950;color:#ffffff;margin-top:0.35rem;">' + esc(win.cuponCodigo) + ' — ' + esc(win.clienteNombre) + '</div>' +
              '<div style="font-size:0.84rem;color:#cbd5e1;margin-top:0.15rem;">DNI: <strong>' + esc(win.clienteDni || '—') + '</strong> · Celular: <strong>' + esc(win.clienteCelular || '—') + '</strong> · Voucher: <strong style="color:#fbd872;font-family:monospace;">' + esc(win.voucherCodigo) + '</strong></div>' +
              '<div style="font-size:0.76rem;color:#94a3b8;margin-top:0.15rem;">Sorteado el ' + esc(sorteo.realizadoFechaFmt || '—') + ' sobre ' + fmtInt(sorteo.totalCuponesEnUrna || parts.length) + ' cupones · Operador: ' + esc(sorteo.realizadoPor || 'admin') + '</div>' +
            '</div>' +
          '</div>' +
          (!isDelivered
            ? '<button type="button" id="btn-n11-mark-delivered" class="n11-uniform-btn" style="width:auto;min-width:220px;padding:0 1.15rem;border:none;background:#16a34a;color:#ffffff;">✓ Marcar Premio Entregado</button>'
            : '') +
        '</div>';
    }

    body.innerHTML =
      '<div class="kpi-strip" style="margin-bottom:1rem;">' +
        '<div class="kpi-box kpi-box--gold">' +
          '<span class="kpi-label">Cupones en Urna (NEGRO11)</span>' +
          '<strong class="kpi-value">' + fmtInt(parts.length) + '</strong>' +
          '<span class="kpi-sub">Nuevos usuarios registrados</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Puntos Acreditados</span>' +
          '<strong class="kpi-value">' + fmtInt(totalPts) + ' pts</strong>' +
          '<span class="kpi-sub">+2.000 pts automáticos c/u</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Cierre de Inscripción</span>' +
          '<strong class="kpi-value" style="font-size:1.12rem;">Vier 15/01/2027 · 00:00 hs</strong>' +
          '<span class="kpi-sub">' + (inscAbierta ? '🟢 Inscripción abierta' : '🔒 Padrón cerrado') + '</span>' +
        '</div>' +
        '<div class="kpi-box">' +
          '<span class="kpi-label">Sorteo EN VIVO ($ 50.000)</span>' +
          '<strong class="kpi-value" style="font-size:1.12rem;">' + (win ? esc(win.cuponCodigo) : 'Sáb 16/01 · 13:00 hs') + '</strong>' +
          '<span class="kpi-sub">' + (win ? esc(win.clienteNombre) : '🔴 En Vivo · Instagram y App') + '</span>' +
        '</div>' +
      '</div>' +

      '<div class="n11-stage-box" id="n11-bolillero-stage">' +
        '<div style="display:flex;align-items:center;justify-content:center;gap:0.9rem;flex-wrap:wrap;margin-bottom:0.75rem;">' +
          '<img src="/sistema/assets/img/casanueva/logo-full.webp" alt="Casa Nueva" style="width:58px;height:58px;border-radius:50%;object-fit:contain;" />' +
          '<span style="width:44px;height:44px;border-radius:13px;background:linear-gradient(135deg,#ffe07d,#d4a41e);color:#09090c;font-weight:950;display:inline-flex;align-items:center;justify-content:center;font-size:1.75rem;line-height:1;box-shadow:0 6px 18px rgba(212,164,30,0.4);">+</span>' +
          '<img src="/sistema/assets/img/casanueva/negro11-logo.png" alt="Negro el 11" style="width:58px;height:58px;border-radius:50%;object-fit:contain;" />' +
          '<div style="text-align:left;">' +
            '<div style="font-size:1.15rem;font-weight:950;color:#ffffff;line-height:1.15;">BOLILLERO OFICIAL · CASA NUEVA + NEGRO EL 11</div>' +
            '<div style="font-size:0.84rem;font-weight:700;color:#fbd872;">Sorteo $ 50.000 · 🔴 EN VIVO Sábado 16/01/2027 · 13:00 hs</div>' +
          '</div>' +
        '</div>' +

        '<div class="n11-drum-ring" id="n11-drum-ring">' +
          '<span class="n11-mini-ball" style="top:12px;left:18px;animation-delay:0s;">11</span>' +
          '<span class="n11-mini-ball" style="bottom:16px;right:16px;animation-delay:0.8s;">CN</span>' +
          '<div style="font-size:0.74rem;font-weight:800;letter-spacing:1.6px;color:#fbd872;text-transform:uppercase;">' + (win ? 'Cupón Ganador' : 'Urna Oficial') + '</div>' +
          '<div id="n11-drum-code" style="font-size:clamp(2rem,4vw,2.75rem);font-weight:950;font-family:\'JetBrains Mono\',monospace;color:#ffffff;letter-spacing:1px;margin:0.25rem 0;">' + esc(drumDisplayCode) + '</div>' +
          '<div id="n11-drum-sub" style="font-size:0.8rem;font-weight:700;color:#cbd5e1;text-align:center;padding:0 1rem;max-width:250px;">' + esc(drumSubText) + '</div>' +
        '</div>' +

        '<div class="n11-toolbar-grid" style="margin-top:0.85rem;">' +
          '<button type="button" id="btn-n11-refresh" class="n11-uniform-btn" style="border:1.5px solid rgba(245,194,66,0.45);background:rgba(255,255,255,0.06);color:#ffffff;">🔄 Actualizar Padrón</button>' +
          '<button type="button" id="btn-n11-fullscreen" class="n11-uniform-btn" style="border:1.5px solid rgba(245,194,66,0.45);background:rgba(255,255,255,0.06);color:#fbd872;">⛶ Pantalla Completa</button>' +
          '<button type="button" id="btn-n11-draw" class="n11-uniform-btn" style="border:none;background:linear-gradient(135deg,#f7d060 0%,#d4a41e 100%);color:#09090c;" ' + (puedeSortear && !JSTATE.negro11Drawing ? '' : 'disabled') + '>' + esc(drawBtnLabel) + '</button>' +
        '</div>' +

        winnerBannerHtml +
      '</div>' +

      '<div class="card" style="margin-top:1.1rem;border-radius:16px;padding:1.1rem;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;margin-bottom:0.85rem;">' +
          '<h3 style="margin:0;font-size:1rem;">Padrón de Cupones Habilitados (' + fmtInt(filtered.length) + ')</h3>' +
          '<input type="search" id="n11-search-input" class="form-control" value="' + esc(JSTATE.negro11Search || '') + '" placeholder="Buscar por cupón, nombre, DNI o correo..." style="max-width:340px;height:40px;border-radius:10px;" />' +
        '</div>' +
        '<div class="table-responsive">' +
          '<table class="data-table">' +
            '<thead><tr><th>Cupón</th><th>Nuevo Usuario</th><th>DNI</th><th>Contacto</th><th>Puntos</th><th>Fecha Alta</th></tr></thead>' +
            '<tbody>' +
              (filtered.length === 0
                ? '<tr><td colspan="6" style="text-align:center;padding:1.5rem;color:var(--text-muted);">Aún no hay cupones registrados con el código NEGRO11.</td></tr>'
                : filtered.map(function (p) {
                    var isWinRow = win && String(win.cuponCodigo) === String(p.cuponCodigo);
                    return '<tr' + (isWinRow ? ' style="background:rgba(245,194,66,0.14);font-weight:700;"' : '') + '>' +
                      '<td><strong style="font-family:monospace;">' + esc(p.cuponCodigo) + (isWinRow ? ' 🏆' : '') + '</strong></td>' +
                      '<td>' + esc(p.clienteNombre) + ' <span style="color:var(--text-muted);font-size:0.78rem;">(#' + esc(p.clienteCodigo) + ')</span></td>' +
                      '<td style="font-family:monospace;">' + esc(p.clienteDni || '—') + '</td>' +
                      '<td>' + esc(p.clienteCelular || p.clienteEmail || '—') + '</td>' +
                      '<td style="color:#16a34a;font-weight:800;">+' + fmtInt(p.puntosOtorgados || 2000) + ' pts</td>' +
                      '<td>' + esc(p.fechaInscripcion || '—') + '</td>' +
                    '</tr>';
                  }).join('')) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>';

    var qrBox = body.querySelector('#n11-admin-winner-qr');
    if (qrBox && window.ZXing && window.ZXing.BrowserQRCodeSvgWriter) {
      try {
        var writer = new window.ZXing.BrowserQRCodeSvgWriter();
        var vCode = qrBox.getAttribute('data-voucher') || '';
        var cCode = qrBox.getAttribute('data-cupon') || '';
        var svg = writer.write('CONVENIO-NEGRO11|CUPON:' + cCode + '|VOUCHER:' + vCode + '|MONTO:50000', 100, 100);
        qrBox.appendChild(svg);
      } catch (_e) {}
    }

    var btnRef = body.querySelector('#btn-n11-refresh');
    if (btnRef) {
      btnRef.addEventListener('click', function () {
        loadAndRenderConvenioNegro11(body, true);
      });
    }

    var stageEl = body.querySelector('#n11-bolillero-stage');
    var btnFs = body.querySelector('#btn-n11-fullscreen');
    if (btnFs && stageEl) {
      var syncFsTxt = function () {
        btnFs.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
      };
      syncFsTxt();
      btnFs.addEventListener('click', async function () {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else if (typeof stageEl.requestFullscreen === 'function') await stageEl.requestFullscreen();
        } catch (_e) {}
        syncFsTxt();
      });
    }

    var sInp = body.querySelector('#n11-search-input');
    if (sInp) {
      sInp.addEventListener('input', function () {
        JSTATE.negro11Search = sInp.value;
        renderConvenioNegro11Workspace(body);
        var again = document.getElementById('n11-search-input');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      });
    }

    var btnDeliv = body.querySelector('#btn-n11-mark-delivered');
    if (btnDeliv && win) {
      btnDeliv.addEventListener('click', function () {
        openConfirmDialog(
          'Confirmar Entrega de Premio ($ 50.000)',
          '¿Confirmás que se entregó el premio de $ 50.000 en jugadas al ganador ' + win.clienteNombre + ' (Cupón ' + win.cuponCodigo + ' · Voucher ' + win.voucherCodigo + ')?',
          'Confirmar Entrega',
          async function () {
            var res = await apiClientesConvenio({ action: 'mark_convenio_negro11_delivered' });
            if (!res || !res.ok) {
              showToast((res && res.message) || 'No se pudo registrar la entrega.', true);
              return;
            }
            showToast('Premio marcado como entregado.');
            loadAndRenderConvenioNegro11(body, true);
          }
        );
      });
    }

    var btnDraw = body.querySelector('#btn-n11-draw');
    if (btnDraw && puedeSortear) {
      btnDraw.addEventListener('click', function () {
        openConfirmDialog(
          'Iniciar Sorteo Oficial ($ 50.000)',
          'Se sorteará de forma definitiva e inalterable al ganador de $ 50.000 para Agencia "Negro el 11" entre los ' + fmtInt(parts.length) + ' cupones registrados.',
          'Girar Bolillero',
          async function () {
            if (JSTATE.negro11Drawing) return;
            JSTATE.negro11Drawing = true;
            btnDraw.disabled = true;
            var drumRing = document.getElementById('n11-drum-ring');
            var drumCodeEl = document.getElementById('n11-drum-code');
            var drumSubEl = document.getElementById('n11-drum-sub');
            if (drumRing) drumRing.classList.add('is-spinning');
            if (drumSubEl) drumSubEl.textContent = 'Girando bolillero oficial...';

            var codesList = parts.map(function (p) { return p.cuponCodigo; });
            var tickIdx = 0;
            var spinTimer = setInterval(function () {
              if (drumCodeEl && codesList.length > 0) {
                drumCodeEl.textContent = codesList[tickIdx % codesList.length];
                tickIdx++;
              }
            }, 65);

            var res = await apiClientesConvenio({ action: 'execute_convenio_negro11_sorteo' });
            if (!res || !res.ok || !res.ganador) {
              clearInterval(spinTimer);
              JSTATE.negro11Drawing = false;
              if (drumRing) drumRing.classList.remove('is-spinning');
              showToast((res && res.message) || 'No se pudo ejecutar el sorteo.', true);
              loadAndRenderConvenioNegro11(body, true);
              return;
            }

            setTimeout(function () {
              clearInterval(spinTimer);
              JSTATE.negro11Drawing = false;
              if (drumRing) drumRing.classList.remove('is-spinning');
              if (drumCodeEl) drumCodeEl.textContent = res.ganador.cuponCodigo;
              if (drumSubEl) drumSubEl.textContent = '🏆 ' + res.ganador.clienteNombre;
              showToast('¡Cupón ganador: ' + res.ganador.cuponCodigo + ' (' + res.ganador.clienteNombre + ')!');
              loadAndRenderConvenioNegro11(body, true);
            }, 4600);
          }
        );
      });
    }
  }

  function bindJuegosMenuCards() {
    var menuSec = document.getElementById('sec-menu-juegos');
    if (!menuSec || menuSec.__msJuegosBound) return;
    menuSec.__msJuegosBound = true;
    menuSec.querySelectorAll('[data-juegos-sub]').forEach(function (card) {
      var handler = function () {
        openJuegosSubmodule(card.getAttribute('data-juegos-sub'));
      };
      card.addEventListener('click', handler);
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handler();
        }
      });
    });
  }

  window.openJuegosSubmodule = openJuegosSubmodule;
  window.refreshJuegosAdminState = refreshAdminState;
  window.checkJuegosCycleReportsForAdmin = checkJuegosCycleReportsForAdmin;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindJuegosMenuCards);
  } else {
    bindJuegosMenuCards();
  }
})();
