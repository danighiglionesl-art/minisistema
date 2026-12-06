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
    db: null,
    summary: null,
    loading: false,
    codeSearch: '',
    codeFilter: 'ALL',
    spinning: false,
    canjeArticulos: null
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

  function getAccentColor() {
    return isBaseTenant() ? '#56D7A1' : 'var(--gold-dark, #d4a017)';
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

  async function openAddAllCanjeModal() {
    await ensureCatalogLoadedForPicker(true);
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.slots) || {};
    var cycleTotal = Math.max(10, Number(slotsGame.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(slotsGame.premios) ? slotsGame.premios : [];
    var usedArtIds = {};
    var assignedWinning = 0;
    existingPremios.forEach(function (ep) {
      if (!ep) return;
      if (ep.articuloId) usedArtIds[Number(ep.articuloId)] = true;
      if (ep.activo && ep.tipo !== 'siga_participando') {
        assignedWinning += Number(ep.cantidadPorCiclo) || 0;
      }
    });
    var catalog = getCatalogArticlesForPicker();
    var unlinked = catalog.cfid.filter(function (a) { return !usedArtIds[Number(a.id)]; });
    if (unlinked.length === 0) {
      showToast('No hay productos del Catálogo de Premios con stock positivo sin vincular.', true);
      return;
    }
    var availableInCycle = Math.max(0, cycleTotal - assignedWinning);
    var maxPerProd = Math.floor(availableInCycle / unlinked.length);
    if (maxPerProd < 1) {
      showToast(
        'Hay ' + unlinked.length + ' productos con stock, pero solo quedan ' + fmtInt(availableInCycle) + ' jugadas libres en el ciclo de ' + fmtInt(cycleTotal) + '.',
        true
      );
      return;
    }

    var dlg = document.getElementById('ms-juegos-addall-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-addall-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '480px';
      dlg.style.width = 'min(94vw, 480px)';
      document.body.appendChild(dlg);
    }
    var accent = getAccentColor();
    var brandLogo = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.logoSymbolUrl) || '';
    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          (brandLogo ? '<img src="' + esc(brandLogo) + '" alt="" style="width:28px;height:28px;object-fit:contain;border-radius:6px;">' : '') +
          '<h3 style="margin:0;font-size:1rem;">Agregar Todos · Catálogo de Premios</h3>' +
        '</div>' +
        '<button type="button" class="btn-close-dialog" id="jg-aa-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-aa-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;--slots-accent:' + accent + ';">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Productos con Stock</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(unlinked.length) + '</strong></div>' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Disponible en Ciclo</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(availableInCycle) + '</strong></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-aa-qty">Cantidad c/u (máx. ' + fmtInt(maxPerProd) + ')</label>' +
            '<input type="number" id="jg-aa-qty" class="form-input" min="1" max="' + esc(maxPerProd) + '" value="1" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-aa-total">Total a asignar</label>' +
            '<input type="text" id="jg-aa-total" class="form-input" value="' + esc(fmtInt(unlinked.length) + ' (' + fmtPct(unlinked.length, cycleTotal) + ')') + '" readonly style="height:40px;font-weight:700;opacity:0.9;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.2rem;">' +
          '<button type="button" class="btn-secondary" id="jg-aa-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" id="jg-aa-submit" style="width:100%;height:40px;justify-content:center;">Agregar Todos (' + unlinked.length + ')</button>' +
        '</div>' +
      '</form>';

    var qtyInp = dlg.querySelector('#jg-aa-qty');
    var totInp = dlg.querySelector('#jg-aa-total');
    var submitBtn = dlg.querySelector('#jg-aa-submit');
    qtyInp.addEventListener('input', function () {
      var perProd = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      var total = perProd * unlinked.length;
      totInp.value = fmtInt(total) + ' (' + fmtPct(total, cycleTotal) + ')';
    });
    dlg.querySelector('#jg-aa-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var perProd = Math.max(1, parseInt(qtyInp.value || '1', 10) || 1);
      if (perProd * unlinked.length > availableInCycle) {
        showToast('Supera el disponible en el ciclo (' + fmtInt(availableInCycle) + ').', true);
        qtyInp.focus();
        return;
      }
      submitBtn.disabled = true;
      var res = await apiJuegos('POST', {
        action: 'add_all_canje_premios',
        juegoKey: 'slots',
        cantidadPorProducto: perProd
      });
      submitBtn.disabled = false;
      if (!res.ok) {
        showToast(res.message || 'No se pudieron agregar los productos.', true);
        return;
      }
      JSTATE.db = res.db;
      JSTATE.summary = res.summary;
      dlg.close();
      showToast('Se agregaron ' + (res.addedCount || unlinked.length) + ' productos del Catálogo de Premios.');
      renderWorkspace();
    });

    if (!dlg.open) dlg.showModal();
  }

  function injectSlots3x3Styles() {
    if (document.getElementById('ms-slots-3x3-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-slots-3x3-styles';
    style.textContent =
      '.erp-slots-cabinet{--slot-cell:clamp(84px,13vw,122px);position:relative;background:var(--bg-card);border:2px solid var(--slots-accent,#d4a017);border-radius:20px;padding:1.35rem;display:flex;flex-direction:column;align-items:center;gap:1.1rem;max-width:780px;margin:0 auto;box-shadow:0 16px 40px rgba(0,0,0,0.16);}' +
      '.erp-slots-cabinet:fullscreen{--slot-cell:clamp(96px,15.5vh,148px);max-width:none;width:100vw;height:100dvh;border-radius:0;border:none;justify-content:center;padding:clamp(1rem,2.5vw,2rem);overflow-y:auto;background:var(--bg-page,#111827);}' +
      '@media (min-width:900px){' +
        '.erp-slots-cabinet{--slot-cell:clamp(130px,17vh,176px);max-width:940px;padding:1.5rem 1.75rem;}' +
        '.erp-slots-cabinet:fullscreen{--slot-cell:clamp(150px,21vh,214px);}' +
      '}' +
      '.jg-stats-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0.75rem;}' +
      '@media (max-width:900px){.jg-stats-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}' +
      '@media (max-width:520px){.jg-stats-grid{grid-template-columns:1fr;}}' +
      '.jg-stat-rect{display:flex;flex-direction:column;justify-content:space-between;gap:0.45rem;min-height:82px;padding:0.9rem 1.1rem;border-radius:10px;background:var(--bg-card);border:1px solid var(--border-subtle);border-left:4px solid var(--slots-accent,#d4a017);box-sizing:border-box;}' +
      '.jg-stat-rect-lbl{font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);line-height:1.25;}' +
      '.jg-stat-rect-val{font-size:1.45rem;font-weight:800;line-height:1.1;color:var(--text-primary);font-variant-numeric:tabular-nums;}' +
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
      '.erp-slots-cell-lbl{font-size:0.68rem;font-weight:800;line-height:1.1;color:#374151;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}';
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
  }

  function openJuegosSubmodule(subKey, opts) {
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
      slots: 'Slots',
      truco: 'Truco',
      ruleta: 'Rueda de la Fortuna',
      bingo: 'Bingo'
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

  function tipoLabel(tipo) {
    if (tipo === 'descuento_pct') return '% Descuento';
    if (tipo === 'orden_compra') return 'Orden de Compra';
    if (tipo === 'premio_catalogo') return 'Catálogo de Premios';
    return 'Siga Participando';
  }

  function beneficioLabel(p) {
    if (p.tipo === 'descuento_pct') return (Number(p.valor) || 0) + '% OFF';
    if (p.tipo === 'orden_compra') return '$ ' + fmtArs(p.valor);
    if (p.tipo === 'premio_catalogo') return (p.articuloCodigo ? '#' + p.articuloCodigo + ' ' : '') + (p.articuloNombre || p.nombre);
    return 'Sin premio';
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
    var qrInfo = getAppInstallQrInfo();
    var expStr = fmtDateOnly(rec.expiresAt);
    var extraBody = resp.esDemo
      ? '<div style="margin-top:0.65rem;padding:0.55rem 0.75rem;border-radius:10px;background:rgba(245,158,11,0.14);color:#b45309;font-size:0.84rem;font-weight:800;">MODO PRUEBA (DNI 22.523.947) · NO CANJEABLE</div>'
      : needsReg
        ? '<div style="margin-top:0.85rem;padding:0.85rem;border-radius:12px;background:rgba(212,160,23,0.1);border:1.5px solid ' + accent + ';">' +
            '<div style="font-size:0.9rem;font-weight:800;color:var(--text-primary);margin-bottom:0.65rem;">Para obtener tu premio debés registrarte en la App con tu DNI <strong>' + esc(rec.clienteDni) + '</strong> (tenés ' + (resp.validezDiasCodigo || 7) + ' días, hasta el ' + esc(expStr) + ').</div>' +
            '<div style="display:inline-flex;padding:8px;border-radius:12px;background:#ffffff;border:1px solid #e5e7eb;box-shadow:0 4px 12px rgba(0,0,0,0.12);">' +
              '<img src="' + esc(qrInfo.qrSrc) + '" alt="QR App" width="168" height="168" style="display:block;width:168px;height:168px;object-fit:contain;" onerror="this.onerror=null;this.src=\'' + esc(qrInfo.fallbackQr) + '\';">' +
            '</div>' +
            '<div style="margin-top:0.45rem;font-size:0.78rem;font-weight:700;color:var(--text-muted);">Escaneá el QR para instalar y registrarte en la App</div>' +
          '</div>'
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
        '<div style="font-size:1.18rem;font-weight:900;color:#15803d;">' + esc(rec.premioNombre) + '</div>' +
        '<div style="display:inline-block;margin-top:0.65rem;padding:0.5rem 1.35rem;border-radius:10px;border:2px dashed #b47b09;background:#ffffff;color:#111827;font-family:monospace;font-size:1.55rem;font-weight:900;letter-spacing:0.08em;">' + esc(rec.codigo) + '</div>' +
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

  async function openAddAllCanjeModal() {
    await ensureCatalogLoadedForPicker(true);
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.slots) || {};
    var cycleTotal = Math.max(10, Number(slotsGame.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(slotsGame.premios) ? slotsGame.premios : [];
    var usedArtIds = {};
    var assignedWinning = 0;
    existingPremios.forEach(function (ep) {
      if (!ep) return;
      if (ep.articuloId) usedArtIds[Number(ep.articuloId)] = true;
      if (ep.activo && ep.tipo !== 'siga_participando') {
        assignedWinning += Number(ep.cantidadPorCiclo) || 0;
      }
    });
    var catalog = getCatalogArticlesForPicker();
    var unlinked = catalog.cfid.filter(function (a) { return !usedArtIds[Number(a.id)]; });
    if (unlinked.length === 0) {
      showToast('No hay productos del Catálogo de Premios con stock positivo sin vincular.', true);
      return;
    }
    var availableInCycle = Math.max(0, cycleTotal - assignedWinning);
    var maxPerProd = Math.floor(availableInCycle / unlinked.length);
    if (maxPerProd < 1) {
      showToast(
        'Hay ' + unlinked.length + ' productos con stock, pero solo quedan ' + fmtInt(availableInCycle) + ' jugadas libres en el ciclo de ' + fmtInt(cycleTotal) + '.',
        true
      );
      return;
    }

    var dlg = document.getElementById('ms-juegos-addall-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-addall-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '480px';
      dlg.style.width = 'min(94vw, 480px)';
      document.body.appendChild(dlg);
    }
    var accent = getAccentColor();
    var brandLogo = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.logoSymbolUrl) || '';
    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          (brandLogo ? '<img src="' + esc(brandLogo) + '" alt="" style="width:28px;height:28px;object-fit:contain;border-radius:6px;">' : '') +
          '<h3 style="margin:0;font-size:1rem;">Agregar Todos · Catálogo de Premios</h3>' +
        '</div>' +
        '<button type="button" class="btn-close-dialog" id="jg-aa-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-aa-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;--slots-accent:' + accent + ';">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Productos con Stock</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(unlinked.length) + '</strong></div>' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Disponible en Ciclo</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(availableInCycle) + '</strong></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-aa-qty">Cantidad c/u (máx. ' + fmtInt(maxPerProd) + ')</label>' +
            '<input type="number" id="jg-aa-qty" class="form-input" min="1" max="' + esc(maxPerProd) + '" value="1" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-aa-total">Total a asignar</label>' +
            '<input type="text" id="jg-aa-total" class="form-input" value="' + esc(fmtInt(unlinked.length) + ' (' + fmtPct(unlinked.length, cycleTotal) + ')') + '" readonly style="height:40px;font-weight:700;opacity:0.9;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.2rem;">' +
          '<button type="button" class="btn-secondary" id="jg-aa-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" id="jg-aa-submit" style="width:100%;height:40px;justify-content:center;">Agregar Todos (' + unlinked.length + ')</button>' +
        '</div>' +
      '</form>';

    var qtyInp = dlg.querySelector('#jg-aa-qty');
    var totInp = dlg.querySelector('#jg-aa-total');
    var submitBtn = dlg.querySelector('#jg-aa-submit');
    qtyInp.addEventListener('input', function () {
      var perProd = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      var total = perProd * unlinked.length;
      totInp.value = fmtInt(total) + ' (' + fmtPct(total, cycleTotal) + ')';
    });
    dlg.querySelector('#jg-aa-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var perProd = Math.max(1, parseInt(qtyInp.value || '1', 10) || 1);
      if (perProd * unlinked.length > availableInCycle) {
        showToast('Supera el disponible en el ciclo (' + fmtInt(availableInCycle) + ').', true);
        qtyInp.focus();
        return;
      }
      submitBtn.disabled = true;
      var res = await apiJuegos('POST', {
        action: 'add_all_canje_premios',
        juegoKey: 'slots',
        cantidadPorProducto: perProd
      });
      submitBtn.disabled = false;
      if (!res.ok) {
        showToast(res.message || 'No se pudieron agregar los productos.', true);
        return;
      }
      JSTATE.db = res.db;
      JSTATE.summary = res.summary;
      dlg.close();
      showToast('Se agregaron ' + (res.addedCount || unlinked.length) + ' productos del Catálogo de Premios.');
      renderWorkspace();
    });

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
        '<div style="font-size:1.2rem;font-weight:900;color:var(--text-primary);">' + esc(message) + '</div>' +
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

  async function openAddAllCanjeModal() {
    await ensureCatalogLoadedForPicker(true);
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.slots) || {};
    var cycleTotal = Math.max(10, Number(slotsGame.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(slotsGame.premios) ? slotsGame.premios : [];
    var usedArtIds = {};
    var assignedWinning = 0;
    existingPremios.forEach(function (ep) {
      if (!ep) return;
      if (ep.articuloId) usedArtIds[Number(ep.articuloId)] = true;
      if (ep.activo && ep.tipo !== 'siga_participando') {
        assignedWinning += Number(ep.cantidadPorCiclo) || 0;
      }
    });
    var catalog = getCatalogArticlesForPicker();
    var unlinked = catalog.cfid.filter(function (a) { return !usedArtIds[Number(a.id)]; });
    if (unlinked.length === 0) {
      showToast('No hay productos del Catálogo de Premios con stock positivo sin vincular.', true);
      return;
    }
    var availableInCycle = Math.max(0, cycleTotal - assignedWinning);
    var maxPerProd = Math.floor(availableInCycle / unlinked.length);
    if (maxPerProd < 1) {
      showToast(
        'Hay ' + unlinked.length + ' productos con stock, pero solo quedan ' + fmtInt(availableInCycle) + ' jugadas libres en el ciclo de ' + fmtInt(cycleTotal) + '.',
        true
      );
      return;
    }

    var dlg = document.getElementById('ms-juegos-addall-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-addall-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '480px';
      dlg.style.width = 'min(94vw, 480px)';
      document.body.appendChild(dlg);
    }
    var accent = getAccentColor();
    var brandLogo = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.logoSymbolUrl) || '';
    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          (brandLogo ? '<img src="' + esc(brandLogo) + '" alt="" style="width:28px;height:28px;object-fit:contain;border-radius:6px;">' : '') +
          '<h3 style="margin:0;font-size:1rem;">Agregar Todos · Catálogo de Premios</h3>' +
        '</div>' +
        '<button type="button" class="btn-close-dialog" id="jg-aa-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-aa-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;--slots-accent:' + accent + ';">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Productos con Stock</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(unlinked.length) + '</strong></div>' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Disponible en Ciclo</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(availableInCycle) + '</strong></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-aa-qty">Cantidad c/u (máx. ' + fmtInt(maxPerProd) + ')</label>' +
            '<input type="number" id="jg-aa-qty" class="form-input" min="1" max="' + esc(maxPerProd) + '" value="1" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-aa-total">Total a asignar</label>' +
            '<input type="text" id="jg-aa-total" class="form-input" value="' + esc(fmtInt(unlinked.length) + ' (' + fmtPct(unlinked.length, cycleTotal) + ')') + '" readonly style="height:40px;font-weight:700;opacity:0.9;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.2rem;">' +
          '<button type="button" class="btn-secondary" id="jg-aa-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" id="jg-aa-submit" style="width:100%;height:40px;justify-content:center;">Agregar Todos (' + unlinked.length + ')</button>' +
        '</div>' +
      '</form>';

    var qtyInp = dlg.querySelector('#jg-aa-qty');
    var totInp = dlg.querySelector('#jg-aa-total');
    var submitBtn = dlg.querySelector('#jg-aa-submit');
    qtyInp.addEventListener('input', function () {
      var perProd = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      var total = perProd * unlinked.length;
      totInp.value = fmtInt(total) + ' (' + fmtPct(total, cycleTotal) + ')';
    });
    dlg.querySelector('#jg-aa-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var perProd = Math.max(1, parseInt(qtyInp.value || '1', 10) || 1);
      if (perProd * unlinked.length > availableInCycle) {
        showToast('Supera el disponible en el ciclo (' + fmtInt(availableInCycle) + ').', true);
        qtyInp.focus();
        return;
      }
      submitBtn.disabled = true;
      var res = await apiJuegos('POST', {
        action: 'add_all_canje_premios',
        juegoKey: 'slots',
        cantidadPorProducto: perProd
      });
      submitBtn.disabled = false;
      if (!res.ok) {
        showToast(res.message || 'No se pudieron agregar los productos.', true);
        return;
      }
      JSTATE.db = res.db;
      JSTATE.summary = res.summary;
      dlg.close();
      showToast('Se agregaron ' + (res.addedCount || unlinked.length) + ' productos del Catálogo de Premios.');
      renderWorkspace();
    });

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
            '<input type="text" id="erp-slots-dni-input" aria-label="Número de documento (DNI)" inputmode="numeric" maxlength="14" class="form-input" placeholder="Ingresá tu DNI" autocomplete="off" style="width:100%;height:54px;padding:0 0.75rem;border-radius:12px;border:2.5px solid var(--slots-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.1rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;box-shadow:0 4px 14px rgba(0,0,0,0.2);">' +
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

  function computeLocalCycleStats(game) {
    var jugadasPorCiclo = Math.max(10, Number(game && game.jugadasPorCiclo) || 1000);
    var jugadasEnCiclo = Math.max(0, Math.min(jugadasPorCiclo, Number(game && game.jugadasEnCiclo) || 0));
    var jugadasRestantes = Math.max(0, jugadasPorCiclo - jugadasEnCiclo);
    var premios = (game && Array.isArray(game.premios)) ? game.premios : [];
    var premiosAsignadosCiclo = 0;
    var premiosRestantesCiclo = 0;
    premios.forEach(function (p) {
      if (!p || p.tipo === 'siga_participando' || !p.activo) return;
      var qty = Math.max(0, Number(p.cantidadPorCiclo) || 0);
      var given = Math.max(0, Number(p.otorgadosCiclo) || 0);
      premiosAsignadosCiclo += qty;
      premiosRestantesCiclo += Math.max(0, qty - given);
    });
    var sigaAsignadasCiclo = Math.max(0, jugadasPorCiclo - premiosAsignadosCiclo);
    var sigaRestantesCiclo = Math.max(0, jugadasRestantes - premiosRestantesCiclo);
    return {
      cicloNumero: Math.max(1, Number(game && game.cicloNumero) || 1),
      jugadasPorCiclo: jugadasPorCiclo,
      jugadasEnCiclo: jugadasEnCiclo,
      jugadasRestantes: jugadasRestantes,
      premiosAsignadosCiclo: premiosAsignadosCiclo,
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

  function renderSlotsView(db, summary, gameKey) {
    injectSlots3x3Styles();
    var activeKey = gameKey || 'slots';
    var accent = getAccentColor();
    var game = (db.juegos && db.juegos[activeKey]) || db.juegos.slots;
    var isCurrent = db.juegoVigente === activeKey;
    var isTruco = activeKey === 'truco';
    var stats = computeLocalCycleStats(game);
    var isPreset = CYCLE_PRESETS.indexOf(stats.jugadasPorCiclo) >= 0;
    var rawPremios = Array.isArray(game.premios) ? game.premios : [];
    var winningPremios = rawPremios.filter(function (p) { return p.tipo !== 'siga_participando'; });
    var sigaPremios = rawPremios.filter(function (p) { return p.tipo === 'siga_participando'; });
    var orderedPremios = winningPremios.concat(sigaPremios);

    var rowsHtml = orderedPremios.length === 0
      ? '<tr><td colspan="8" class="table-loading-cell">No hay premios configurados.</td></tr>'
      : orderedPremios.map(function (p) {
          var isSiga = p.tipo === 'siga_participando';
          var qty = isSiga ? stats.sigaAsignadasCiclo : (Number(p.cantidadPorCiclo) || 0);
          var rem = isSiga
            ? stats.sigaRestantesCiclo
            : (p.activo ? Math.max(0, qty - (Number(p.otorgadosCiclo) || 0)) : null);
          var pctTxt = isSiga || p.activo ? fmtPct(qty, stats.jugadasPorCiclo) : '—';
          var thumb = p.imagenUrl
            ? '<img src="' + esc(p.imagenUrl) + '" alt="" style="width:38px;height:38px;aspect-ratio:1/1;object-fit:contain;background:#ffffff;padding:2px;box-sizing:border-box;border-radius:8px;border:1px solid var(--border-subtle);flex-shrink:0;">'
            : '<span style="display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:8px;background:var(--bg-elevated);border:1px solid var(--border-subtle);font-weight:800;font-size:0.78rem;flex-shrink:0;">' + esc(p.icono || '🎁') + '</span>';
          var rowStyle = isSiga ? ' style="background:var(--bg-elevated);"' : '';
          var estadoHtml = isSiga
            ? '<span class="badge">Automático</span>'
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
              '<td>' + esc(tipoLabel(p.tipo)) + '</td>' +
              '<td>' + esc(beneficioLabel(p)) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;"><strong>' + fmtInt(qty) + '</strong> / ' + fmtInt(stats.jugadasPorCiclo) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:700;">' + esc(pctTxt) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;">' + (rem === null ? '—' : '<strong>' + fmtInt(rem) + '</strong>') + '</td>' +
              '<td>' + estadoHtml + '</td>' +
              '<td style="width:176px;">' + actionsHtml + '</td>' +
            '</tr>'
          );
        }).join('');

    var presetOptionsHtml = CYCLE_PRESETS.map(function (val) {
      return '<option value="' + val + '"' + (isPreset && stats.jugadasPorCiclo === val ? ' selected' : '') + '>' + fmtInt(val) + ' jugadas</option>';
    }).join('') + '<option value="custom"' + (!isPreset ? ' selected' : '') + '>Personalizado</option>';

    return (
      '<div style="display:flex;flex-direction:column;gap:1rem;">' +
        '<div style="background:var(--bg-card);border:1px solid var(--border-subtle);border-radius:12px;padding:1rem;">' +
          '<form id="jg-slots-cfg-form" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(170px, 1fr));gap:0.75rem;align-items:end;">' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-activo">Estado General</label>' +
              '<select id="jg-cfg-activo" class="form-select" style="height:40px;">' +
                '<option value="1"' + (db.activo ? ' selected' : '') + '>Activo</option>' +
                '<option value="0"' + (!db.activo ? ' selected' : '') + '>Pausado</option>' +
              '</select>' +
            '</div>' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-ciclo-preset">Jugadas por Ciclo</label>' +
              '<select id="jg-cfg-ciclo-preset" class="form-select" style="height:40px;">' + presetOptionsHtml + '</select>' +
            '</div>' +
            '<div id="jg-cfg-ciclo-custom-wrap"' + (isPreset ? ' hidden' : '') + '>' +
              '<label class="form-label" for="jg-cfg-ciclo-custom">Cantidad Personalizada</label>' +
              '<input type="number" id="jg-cfg-ciclo-custom" class="form-input" min="10" max="1000000" value="' + esc(stats.jugadasPorCiclo) + '" style="height:40px;">' +
            '</div>' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-validez">Plazo registro / canje (días)</label>' +
              '<input type="number" id="jg-cfg-validez" class="form-input" min="1" max="365" value="' + esc(db.validezDiasCodigo || 7) + '" style="height:40px;">' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem;">' +
              '<button type="submit" class="btn-primary" style="width:100%;height:40px;justify-content:center;">' + (isCurrent ? '✓ Vigente · Guardar' : 'Activar como Vigente') + '</button>' +
              '<button type="button" class="btn-secondary" id="btn-jg-play-from-slots" style="width:100%;height:40px;justify-content:center;">▶ Jugar Ahora</button>' +
            '</div>' +
          '</form>' +
        '</div>' +

        '<div class="jg-stats-grid" style="--slots-accent:' + accent + ';">' +
          '<div class="jg-stat-rect"><span class="jg-stat-rect-lbl">Ciclo #' + stats.cicloNumero + '</span><strong class="jg-stat-rect-val">' + fmtInt(stats.jugadasEnCiclo) + ' / ' + fmtInt(stats.jugadasPorCiclo) + '</strong></div>' +
          '<div class="jg-stat-rect"><span class="jg-stat-rect-lbl">Premios Restantes</span><strong class="jg-stat-rect-val">' + fmtInt(stats.premiosRestantesCiclo) + ' / ' + fmtInt(stats.premiosAsignadosCiclo) + '</strong></div>' +
          '<div class="jg-stat-rect"><span class="jg-stat-rect-lbl">Siga Participando</span><strong class="jg-stat-rect-val">' + fmtInt(stats.sigaRestantesCiclo) + ' / ' + fmtInt(stats.sigaAsignadasCiclo) + '</strong></div>' +
          '<div class="jg-stat-rect"><span class="jg-stat-rect-lbl">Códigos (Pend. / Canj.)</span><strong class="jg-stat-rect-val">' + fmtInt(summary?.pendientes || 0) + ' / ' + fmtInt(summary?.canjeados || 0) + '</strong></div>' +
        '</div>' +

        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">' +
          (isTruco
            ? '<div style="width:100%;font-size:0.95rem;font-weight:900;color:var(--text-primary);">Premios Aleatorios · Truco</div>'
            : '') +
          '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.6rem;width:min(100%, 620px);">' +
            '<button type="button" class="btn-primary" id="btn-jg-new-premio" style="width:100%;height:40px;justify-content:center;white-space:nowrap;">+ Nuevo Premio</button>' +
            '<button type="button" class="btn-secondary" id="btn-jg-add-all-canje" style="width:100%;height:40px;justify-content:center;white-space:nowrap;">+ Agregar Todos</button>' +
            '<button type="button" class="btn-secondary" id="btn-jg-reset-slots" style="width:100%;height:40px;justify-content:center;white-space:nowrap;">Reiniciar Ciclo</button>' +
          '</div>' +
          '<span style="font-size:0.82rem;color:var(--text-muted);">Próximo código: <strong>' + esc(game.prefijoCodigo) + '-' + String((game.seqCodigo || 0) + 1).padStart(4, '0') + '</strong> · Histórico: <strong>' + fmtInt(game.totalParticipantes || 0) + '</strong></span>' +
        '</div>' +

        '<div class="table-wrapper">' +
          '<table class="catalog-table">' +
            '<thead><tr>' +
              '<th>Premio</th>' +
              '<th>Tipo</th>' +
              '<th>Beneficio</th>' +
              '<th style="text-align:right;">En Ciclo</th>' +
              '<th style="text-align:right;">%</th>' +
              '<th style="text-align:right;">Restantes</th>' +
              '<th>Estado</th>' +
              '<th style="text-align:center;">Acciones</th>' +
            '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCodigosView(db) {
    var list = Array.isArray(db.codigos) ? db.codigos : [];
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
            : '<span class="badge" style="background:rgba(245,158,11,0.16);color:#b45309;">Pend. Web</span>';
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
      '<div style="display:flex;flex-direction:column;gap:0.9rem;">' +
        '<div style="display:flex;gap:0.65rem;flex-wrap:wrap;align-items:center;">' +
          '<input type="search" id="jg-code-search" class="form-input" placeholder="Buscar código (SL-0001, TR-0001), DNI, cliente o premio..." value="' + esc(JSTATE.codeSearch) + '" style="flex:1 1 260px;height:40px;">' +
          '<select id="jg-code-filter" class="form-select" style="width:190px;height:40px;">' +
            '<option value="ALL"' + (JSTATE.codeFilter === 'ALL' ? ' selected' : '') + '>Todos los estados</option>' +
            '<option value="PENDIENTE"' + (JSTATE.codeFilter === 'PENDIENTE' ? ' selected' : '') + '>Pendientes</option>' +
            '<option value="CANJEADO"' + (JSTATE.codeFilter === 'CANJEADO' ? ' selected' : '') + '>Canjeados</option>' +
            '<option value="VENCIDO"' + (JSTATE.codeFilter === 'VENCIDO' ? ' selected' : '') + '>Vencidos</option>' +
            '<option value="ANULADO"' + (JSTATE.codeFilter === 'ANULADO' ? ' selected' : '') + '>Anulados</option>' +
          '</select>' +
          '<button type="button" class="btn-secondary" id="btn-jg-refresh-codes" style="height:40px;padding:0 1rem;">Actualizar</button>' +
        '</div>' +
        '<div class="table-wrapper">' +
          '<table class="catalog-table">' +
            '<thead><tr>' +
              '<th>Código</th>' +
              '<th>Juego</th>' +
              '<th>Premio</th>' +
              '<th>DNI / Cliente</th>' +
              '<th>Web</th>' +
              '<th>Emitido / Vence</th>' +
              '<th>Estado</th>' +
              '<th>Comprobante</th>' +
              '<th style="text-align:center;">Acción</th>' +
            '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function renderUpcomingGameView(gameKey, db) {
    var game = db && db.juegos && db.juegos[gameKey];
    var title = game ? game.nombre : (gameKey === 'ruleta' ? 'Rueda de la Fortuna' : 'Bingo');
    var pfx = game ? game.prefijoCodigo : (gameKey === 'ruleta' ? 'RF' : 'BG');
    return (
      '<div style="background:var(--bg-card);border:1px solid var(--border-subtle);border-radius:14px;padding:2rem;text-align:center;max-width:540px;margin:1rem auto;">' +
        '<h3 style="margin:0 0 0.5rem;">' + esc(title) + '</h3>' +
        '<div style="color:var(--text-muted);font-size:0.9rem;">Próximamente disponible · Prefijo reservado: <strong>' + esc(pfx) + '-0001</strong></div>' +
      '</div>'
    );
  }

  async function openPremioModal(premioObj, gameKey) {
    await ensureCatalogLoadedForPicker();
    var activeKey = gameKey || 'slots';
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos[activeKey]) || {};
    var gameTitle = slotsGame.nombre || (activeKey === 'truco' ? 'Truco' : 'Slots');
    var cycleTotal = Math.max(10, Number(slotsGame.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(slotsGame.premios) ? slotsGame.premios : [];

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
      dlg.style.maxWidth = '580px';
      dlg.style.width = 'min(95vw, 580px)';
      document.body.appendChild(dlg);
    }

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

    dlg.innerHTML =
      '<div class="dialog-header">' +
        '<h3 style="margin:0;">' + (p.id ? 'Editar Premio de ' : 'Nuevo Premio de ') + esc(gameTitle) + '</h3>' +
        '<button type="button" class="btn-close-dialog" id="jg-pm-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-pm-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-pm-tipo">Tipo de Premio</label>' +
            '<select id="jg-pm-tipo" class="form-select" style="height:40px;"' + (isEditingSiga ? ' disabled' : '') + '>' +
              (isEditingSiga
                ? '<option value="siga_participando" selected>Siga Participando (Automático)</option>'
                : '<option value="descuento_pct"' + (p.tipo === 'descuento_pct' ? ' selected' : '') + '>% de Descuento</option>' +
                  '<option value="orden_compra"' + (p.tipo === 'orden_compra' ? ' selected' : '') + '>Orden de Compra ($)</option>' +
                  '<option value="premio_catalogo"' + (p.tipo === 'premio_catalogo' ? ' selected' : '') + '>Premio del Catálogo de Canjes</option>') +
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

        '<div style="display:grid;grid-template-columns:2fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-pm-nombre">Nombre del Premio</label>' +
            '<input type="text" id="jg-pm-nombre" class="form-input" value="' + esc(p.nombre) + '" placeholder="Ej: 10% de Descuento" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-pm-icono">Texto / Símbolo</label>' +
            '<input type="text" id="jg-pm-icono" class="form-input" maxlength="16" value="' + esc(p.icono) + '" placeholder="10%" style="height:40px;">' +
          '</div>' +
        '</div>' +

        '<div style="display:flex;align-items:center;gap:0.85rem;padding:0.7rem;border:1px solid var(--border-subtle);border-radius:10px;background:var(--bg-elevated);">' +
          '<div id="jg-pm-img-preview" style="width:68px;height:68px;border-radius:10px;border:1px solid var(--border-subtle);background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;"></div>' +
          '<div style="flex:1;display:flex;flex-direction:column;gap:0.4rem;">' +
            '<label class="form-label" style="margin:0;">Imagen 1:1 para los rodillos</label>' +
            '<div style="display:flex;gap:0.45rem;flex-wrap:wrap;">' +
              '<label class="btn-secondary btn-sm" style="height:34px;padding:0 0.75rem;display:inline-flex;align-items:center;cursor:pointer;">' +
                'Subir Imagen 1:1' +
                '<input type="file" id="jg-pm-img-file" accept="image/png,image/jpeg,image/webp" hidden>' +
              '</label>' +
              '<button type="button" class="btn-secondary btn-sm" id="jg-pm-img-clear" style="height:34px;padding:0 0.7rem;">Quitar</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div id="jg-pm-val-wrap" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(145px, 1fr));gap:0.75rem;"' + (isEditingSiga ? ' hidden' : '') + '>' +
          '<div id="jg-pm-valor-col">' +
            '<label class="form-label" id="jg-pm-valor-lbl" for="jg-pm-valor">' + (p.tipo === 'orden_compra' ? 'Importe ($)' : 'Porcentaje (%)') + '</label>' +
            '<input type="number" id="jg-pm-valor" class="form-input" min="0" step="0.01" value="' + esc(p.valor) + '" style="height:40px;">' +
          '</div>' +
          '<div id="jg-pm-qty-col">' +
            '<label class="form-label" for="jg-pm-qty">Cantidad en ciclo (máx. ' + fmtInt(maxAllowedCycle) + ')</label>' +
            '<input type="number" id="jg-pm-qty" class="form-input" min="1" max="' + esc(Math.max(1, maxAllowedCycle)) + '" value="' + esc(initialQty) + '" style="height:40px;">' +
          '</div>' +
          '<div id="jg-pm-pct-col">' +
            '<label class="form-label" for="jg-pm-pct">% del ciclo (' + fmtInt(cycleTotal) + ')</label>' +
            '<input type="text" id="jg-pm-pct" class="form-input" value="' + esc(fmtPct(initialQty, cycleTotal)) + '" readonly style="height:40px;font-weight:700;opacity:0.9;">' +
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
    var nombreInp = dlg.querySelector('#jg-pm-nombre');
    var iconoInp = dlg.querySelector('#jg-pm-icono');
    var imgPreview = dlg.querySelector('#jg-pm-img-preview');
    var imgFileInp = dlg.querySelector('#jg-pm-img-file');
    var imgClearBtn = dlg.querySelector('#jg-pm-img-clear');
    var valWrap = dlg.querySelector('#jg-pm-val-wrap');
    var valCol = dlg.querySelector('#jg-pm-valor-col');
    var valLbl = dlg.querySelector('#jg-pm-valor-lbl');
    var valInp = dlg.querySelector('#jg-pm-valor');
    var qtyInp = dlg.querySelector('#jg-pm-qty');
    var pctInp = dlg.querySelector('#jg-pm-pct');
    var submitBtn = dlg.querySelector('#jg-pm-submit');

    var selectedArt = p.articuloId
      ? catalog.all.find(function (a) { return Number(a.id) === Number(p.articuloId); }) || {
          id: p.articuloId, c: p.articuloCodigo, n: p.articuloNombre, p1f: p.articuloPrecio, im: p.imagenUrl
        }
      : null;

    function renderImgPreview() {
      if (currentImageUrl) {
        imgPreview.innerHTML = '<img src="' + esc(currentImageUrl) + '" alt="" style="width:100%;height:100%;object-fit:contain;object-position:center;padding:3px;box-sizing:border-box;background:#ffffff;display:block;">';
        imgClearBtn.hidden = false;
      } else {
        imgPreview.innerHTML = '<span style="font-size:1.3rem;font-weight:900;color:#111827;">' + esc(iconoInp.value.trim() || '🎁') + '</span>';
        imgClearBtn.hidden = true;
      }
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
            ? 'Sin coincidencias en Catálogo de Canjes'
            : 'No hay productos del Catálogo de Canjes sin vincular') +
          '</option>';
        return;
      }
      var html =
        '<option value="">Seleccionar producto del Catálogo de Canjes (' + pool.length + ')...</option>' +
        pool.map(function (a) {
          var sel = selectedArt && Number(selectedArt.id) === Number(a.id) ? ' selected' : '';
          var priceTxt = Number(a.p1f) > 0 ? ' ($ ' + fmtArs(a.p1f) + ')' : '';
          return '<option value="' + esc(a.id) + '"' + sel + '>#' + esc(a.c) + ' · ' + esc(a.n) + priceTxt + '</option>';
        }).join('');
      catSelect.innerHTML = html;
    }

    function updatePctPreview() {
      if (!pctInp || !qtyInp) return;
      var qv = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      pctInp.value = fmtPct(qv, cycleTotal);
    }

    function syncFieldsByTipo() {
      var t = tipoSel.value;
      catWrap.hidden = t !== 'premio_catalogo';
      valWrap.hidden = t === 'siga_participando';
      valCol.hidden = (t === 'premio_catalogo' || t === 'siga_participando');
      if (t === 'descuento_pct') valLbl.textContent = 'Porcentaje (%)';
      else if (t === 'orden_compra') valLbl.textContent = 'Importe ($)';
      if (t === 'siga_participando' && !nombreInp.value.trim()) {
        nombreInp.value = 'Siga Participando';
        iconoInp.value = '🍀';
      }
      updatePctPreview();
      renderImgPreview();
    }

    renderCatOptions('');
    syncFieldsByTipo();

    tipoSel.addEventListener('change', syncFieldsByTipo);
    iconoInp.addEventListener('input', renderImgPreview);
    if (qtyInp) qtyInp.addEventListener('input', updatePctPreview);
    catSearch.addEventListener('input', function () { renderCatOptions(catSearch.value); });
    catSelect.addEventListener('change', function () {
      var aid = Number(catSelect.value) || 0;
      selectedArt =
        unlinkedCanjeArts.find(function (a) { return Number(a.id) === aid; }) ||
        catalog.cfid.find(function (a) { return Number(a.id) === aid; }) ||
        null;
      if (selectedArt) {
        nombreInp.value = selectedArt.n || '';
        iconoInp.value = '🎁';
        currentImageUrl = resolveArticleImageUrl(selectedArt);
      }
      renderImgPreview();
    });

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
      if (t === 'premio_catalogo' && !selectedArt) {
        showToast('Seleccioná un producto del Catálogo de Canjes.', true);
        catSelect.focus();
        return;
      }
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
        valor: t === 'descuento_pct' || t === 'orden_compra' ? Number(valInp.value) || 0 : 0,
        articuloId: t === 'premio_catalogo' && selectedArt ? Number(selectedArt.id) : null,
        articuloCodigo: t === 'premio_catalogo' && selectedArt ? String(selectedArt.c || '') : '',
        articuloNombre: t === 'premio_catalogo' && selectedArt ? String(selectedArt.n || '') : '',
        articuloPrecio: t === 'premio_catalogo' && selectedArt ? Number(selectedArt.p1f) || 0 : 0,
        imagenUrl: currentImageUrl || (t === 'premio_catalogo' && selectedArt ? resolveArticleImageUrl(selectedArt) : ''),
        icono: iconoInp.value.trim() || (t === 'descuento_pct' ? (valInp.value + '%') : t === 'orden_compra' ? ('$ ' + valInp.value) : t === 'premio_catalogo' ? '🎁' : '🍀'),
        cantidadPorCiclo: qtyVal,
        activo: activoVal
      };
      var res = await apiJuegos('POST', { action: 'save_premio', juegoKey: activeKey, premio: payload });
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

  async function openAddAllCanjeModal(gameKey) {
    await ensureCatalogLoadedForPicker(true);
    var activeKey = gameKey || 'slots';
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos[activeKey]) || {};
    var cycleTotal = Math.max(10, Number(slotsGame.jugadasPorCiclo) || 1000);
    var existingPremios = Array.isArray(slotsGame.premios) ? slotsGame.premios : [];
    var usedArtIds = {};
    var assignedWinning = 0;
    existingPremios.forEach(function (ep) {
      if (!ep) return;
      if (ep.articuloId) usedArtIds[Number(ep.articuloId)] = true;
      if (ep.activo && ep.tipo !== 'siga_participando') {
        assignedWinning += Number(ep.cantidadPorCiclo) || 0;
      }
    });
    var catalog = getCatalogArticlesForPicker();
    var unlinked = catalog.cfid.filter(function (a) { return !usedArtIds[Number(a.id)]; });
    if (unlinked.length === 0) {
      showToast('No hay productos del Catálogo de Premios con stock positivo sin vincular.', true);
      return;
    }
    var availableInCycle = Math.max(0, cycleTotal - assignedWinning);
    var maxPerProd = Math.floor(availableInCycle / unlinked.length);
    if (maxPerProd < 1) {
      showToast(
        'Hay ' + unlinked.length + ' productos con stock, pero solo quedan ' + fmtInt(availableInCycle) + ' jugadas libres en el ciclo de ' + fmtInt(cycleTotal) + '.',
        true
      );
      return;
    }

    var dlg = document.getElementById('ms-juegos-addall-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-addall-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '480px';
      dlg.style.width = 'min(94vw, 480px)';
      document.body.appendChild(dlg);
    }
    var accent = getAccentColor();
    var brandLogo = (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.logoSymbolUrl) || '';
    dlg.innerHTML =
      '<div class="dialog-header" style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;">' +
        '<div style="display:flex;align-items:center;gap:0.6rem;">' +
          (brandLogo ? '<img src="' + esc(brandLogo) + '" alt="" style="width:28px;height:28px;object-fit:contain;border-radius:6px;">' : '') +
          '<h3 style="margin:0;font-size:1rem;">Agregar Todos · Catálogo de Premios</h3>' +
        '</div>' +
        '<button type="button" class="btn-close-dialog" id="jg-aa-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-aa-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;--slots-accent:' + accent + ';">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Productos con Stock</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(unlinked.length) + '</strong></div>' +
          '<div class="jg-stat-rect" style="min-height:68px;padding:0.7rem 0.85rem;"><span class="jg-stat-rect-lbl">Disponible en Ciclo</span><strong class="jg-stat-rect-val" style="font-size:1.25rem;">' + fmtInt(availableInCycle) + '</strong></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-aa-qty">Cantidad c/u (máx. ' + fmtInt(maxPerProd) + ')</label>' +
            '<input type="number" id="jg-aa-qty" class="form-input" min="1" max="' + esc(maxPerProd) + '" value="1" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-aa-total">Total a asignar</label>' +
            '<input type="text" id="jg-aa-total" class="form-input" value="' + esc(fmtInt(unlinked.length) + ' (' + fmtPct(unlinked.length, cycleTotal) + ')') + '" readonly style="height:40px;font-weight:700;opacity:0.9;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.2rem;">' +
          '<button type="button" class="btn-secondary" id="jg-aa-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" id="jg-aa-submit" style="width:100%;height:40px;justify-content:center;">Agregar Todos (' + unlinked.length + ')</button>' +
        '</div>' +
      '</form>';

    var qtyInp = dlg.querySelector('#jg-aa-qty');
    var totInp = dlg.querySelector('#jg-aa-total');
    var submitBtn = dlg.querySelector('#jg-aa-submit');
    qtyInp.addEventListener('input', function () {
      var perProd = Math.max(0, parseInt(qtyInp.value || '0', 10) || 0);
      var total = perProd * unlinked.length;
      totInp.value = fmtInt(total) + ' (' + fmtPct(total, cycleTotal) + ')';
    });
    dlg.querySelector('#jg-aa-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-aa-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var perProd = Math.max(1, parseInt(qtyInp.value || '1', 10) || 1);
      if (perProd * unlinked.length > availableInCycle) {
        showToast('Supera el disponible en el ciclo (' + fmtInt(availableInCycle) + ').', true);
        qtyInp.focus();
        return;
      }
      submitBtn.disabled = true;
      var res = await apiJuegos('POST', {
        action: 'add_all_canje_premios',
        juegoKey: activeKey,
        cantidadPorProducto: perProd
      });
      submitBtn.disabled = false;
      if (!res.ok) {
        showToast(res.message || 'No se pudieron agregar los productos.', true);
        return;
      }
      JSTATE.db = res.db;
      JSTATE.summary = res.summary;
      dlg.close();
      showToast('Se agregaron ' + (res.addedCount || unlinked.length) + ' productos del Catálogo de Premios.');
      renderWorkspace();
    });

    if (!dlg.open) dlg.showModal();
  }

  function renderWorkspace() {
    var body = document.getElementById('juegos-workspace-body');
    if (!body) return;
    if (JSTATE.trucoInstance && typeof JSTATE.trucoInstance.destroy === 'function') {
      JSTATE.trucoInstance.destroy();
      JSTATE.trucoInstance = null;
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
        var trGame = (JSTATE.db.juegos && JSTATE.db.juegos.truco) || { premios: [] };
        var trPremios = (trGame.premios || []).filter(function (p) { return p.activo && p.tipo !== 'siga_participando'; });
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

      body.innerHTML = renderJugarView(JSTATE.db);
      var game = (JSTATE.db.juegos && JSTATE.db.juegos[JSTATE.db.juegoVigente]) || JSTATE.db.juegos.slots;
      var pool = (game && Array.isArray(game.premios)) ? game.premios.filter(function (p) { return p.activo; }) : [];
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

    if (JSTATE.sub === 'slots' || JSTATE.sub === 'truco') {
      var activeCfgKey = JSTATE.sub;
      var activeCfgTitle = activeCfgKey === 'truco' ? 'Truco' : 'Slots';
      body.innerHTML = renderSlotsView(JSTATE.db, JSTATE.summary, activeCfgKey);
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
      var cfgForm = body.querySelector('#jg-slots-cfg-form');
      if (cfgForm) {
        cfgForm.addEventListener('submit', async function (e) {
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
            juegoVigente: activeCfgKey,
            activo: body.querySelector('#jg-cfg-activo').value === '1',
            jugadasPorCiclo: jugadasPorCiclo,
            validezDiasCodigo: parseInt(body.querySelector('#jg-cfg-validez').value || '7', 10) || 7
          });
          if (!res.ok) { showToast(res.message || 'No se pudo guardar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast('Parámetros de ' + activeCfgTitle + ' guardados.');
          renderWorkspace();
        });
      }
      var newBtn = body.querySelector('#btn-jg-new-premio');
      if (newBtn) newBtn.addEventListener('click', function () { openPremioModal(null, activeCfgKey); });
      var addAllBtn = body.querySelector('#btn-jg-add-all-canje');
      if (addAllBtn) addAllBtn.addEventListener('click', function () { openAddAllCanjeModal(activeCfgKey); });
      var playBtn = body.querySelector('#btn-jg-play-from-slots');
      if (playBtn) playBtn.addEventListener('click', function () { openJuegosSubmodule('jugar', { playGame: activeCfgKey }); });
      var rstBtn = body.querySelector('#btn-jg-reset-slots');
      if (rstBtn) {
        rstBtn.addEventListener('click', function () {
          openConfirmDialog(
            'Reiniciar contadores de ' + activeCfgTitle,
            'Se pondrán en 0 los participantes, jugadas diarias y entregas de premios de ' + activeCfgTitle + '. Los códigos ya emitidos siguen vigentes.',
            'Reiniciar',
            async function () {
              var res = await apiJuegos('POST', { action: 'reset_counters', juegoKey: activeCfgKey });
              if (!res.ok) { showToast(res.message || 'Error al reiniciar.', true); return; }
              JSTATE.db = res.db;
              JSTATE.summary = res.summary;
              showToast('Contadores reiniciados.');
              renderWorkspace();
            }
          );
        });
      }
      body.querySelectorAll('[data-jg-edit-premio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-jg-edit-premio');
          var gameRef = JSTATE.db.juegos[activeCfgKey] || {};
          var premio = (gameRef.premios || []).find(function (x) { return x.id === pid; });
          if (premio) openPremioModal(premio, activeCfgKey);
        });
      });
      body.querySelectorAll('[data-jg-del-premio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-jg-del-premio');
          var gameRef = JSTATE.db.juegos[activeCfgKey] || {};
          var premio = (gameRef.premios || []).find(function (x) { return x.id === pid; });
          openConfirmDialog(
            'Eliminar premio',
            '¿Eliminar "' + (premio ? premio.nombre : pid) + '" de ' + activeCfgTitle + '?',
            'Eliminar',
            async function () {
              var res = await apiJuegos('POST', { action: 'delete_premio', juegoKey: activeCfgKey, premioId: pid });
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

    body.innerHTML = renderUpcomingGameView(JSTATE.sub, JSTATE.db);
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindJuegosMenuCards);
  } else {
    bindJuegosMenuCards();
  }
})();
