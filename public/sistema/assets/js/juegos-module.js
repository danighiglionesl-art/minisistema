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
    var el = document.getElementById('ms-juegos-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ms-juegos-toast';
      el.style.cssText =
        'position:fixed;bottom:1.25rem;right:1.25rem;z-index:99999;padding:0.75rem 1.15rem;border-radius:10px;font-weight:700;font-size:0.86rem;box-shadow:0 10px 28px rgba(0,0,0,0.22);max-width:440px;transition:opacity 0.2s;';
      document.body.appendChild(el);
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
      '.erp-slots-cabinet{background:var(--bg-card);border:2px solid var(--slots-accent,#d4a017);border-radius:20px;padding:1.35rem;display:flex;flex-direction:column;align-items:center;gap:1.1rem;max-width:780px;margin:0 auto;box-shadow:0 16px 40px rgba(0,0,0,0.16);}' +
      '.erp-slots-cabinet:fullscreen{max-width:none;width:100vw;height:100dvh;border-radius:0;border:none;justify-content:center;padding:clamp(1rem,2.5vw,2rem);overflow-y:auto;background:var(--bg-page,#111827);}' +
      '.erp-slots-cabinet:fullscreen .erp-slots-frame{--slot-cell:clamp(96px,15.5vh,148px);}' +
      '.erp-slots-frame{--slot-cell:clamp(84px,13vw,122px);position:relative;width:min(100%,calc(var(--slot-cell) * 3 + 36px));padding:10px;border-radius:18px;background:linear-gradient(180deg,#18181b 0%,#27272a 50%,#18181b 100%);border:3px solid var(--slots-accent,#d4a017);box-shadow:inset 0 0 24px rgba(0,0,0,0.65),0 10px 28px rgba(0,0,0,0.28);}' +
      '.erp-slots-payline{position:absolute;left:-6px;right:-6px;top:calc(10px + var(--slot-cell));height:var(--slot-cell);border-top:2.5px solid var(--slots-accent,#d4a017);border-bottom:2.5px solid var(--slots-accent,#d4a017);background:rgba(212,160,23,0.08);pointer-events:none;z-index:4;border-radius:8px;transition:border-color 0.25s,box-shadow 0.25s,background 0.25s;}' +
      '.erp-slots-payline.is-win{border-color:#22c55e;background:rgba(34,197,94,0.14);box-shadow:0 0 24px rgba(34,197,94,0.45);}' +
      '.erp-slots-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;position:relative;z-index:2;}' +
      '.erp-slots-col{height:calc(var(--slot-cell) * 3);overflow:hidden;border-radius:12px;background:#ffffff;box-shadow:inset 0 12px 18px rgba(0,0,0,0.18),inset 0 -12px 18px rgba(0,0,0,0.18);position:relative;}' +
      '.erp-slots-strip{display:flex;flex-direction:column;will-change:transform;}' +
      '.erp-slots-cell{height:var(--slot-cell);width:100%;flex:0 0 var(--slot-cell);box-sizing:border-box;padding:6px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border-bottom:1px solid #f1f5f9;text-align:center;background:#ffffff;}' +
      '.erp-slots-cell img{width:calc(var(--slot-cell) - 28px);height:calc(var(--slot-cell) - 28px);object-fit:cover;border-radius:10px;border:1px solid #e5e7eb;background:#ffffff;}' +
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
    var target = size || 300;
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
          var side = Math.min(img.width, img.height);
          var sx = Math.floor((img.width - side) / 2);
          var sy = Math.floor((img.height - side) / 2);
          ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
          var out = canvas.toDataURL('image/webp', 0.86);
          if (!out || out.indexOf('data:image/webp') !== 0) {
            out = canvas.toDataURL('image/jpeg', 0.86);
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
        if (a && Number(a.id) > 0 && Number(a.bl) !== 1 && Number(a.cfid) === 1) {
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
        if (Number(a.bl) === 1 || Number(a.cfid) !== 1) {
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

  function openJuegosSubmodule(subKey) {
    JSTATE.sub = subKey || 'jugar';
    if (JSTATE.sub === 'vigente') JSTATE.sub = 'slots';
    var menuSec = document.getElementById('sec-menu-juegos');
    var wsSec = document.getElementById('sec-juegos-workspace');
    document.querySelectorAll('.erp-section').forEach(function (s) { s.hidden = true; });
    if (menuSec) menuSec.hidden = true;
    if (wsSec) wsSec.hidden = false;

    var titles = {
      jugar: 'Jugar Ahora',
      codigos: 'Códigos y Canjes',
      slots: 'Slots',
      ruleta: 'Rueda de la Fortuna',
      bingo: 'Bingo'
    };
    var bc = document.getElementById('juegos-workspace-breadcrumb');
    if (bc) {
      bc.innerHTML = 'Juegos y Sorteos · <strong>' + esc(titles[JSTATE.sub] || 'Jugar Ahora') + '</strong>';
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
          '<img src="' + esc(item.imagenUrl) + '" alt="' + esc(item.nombre || '') + '">' +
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
    var counts = [14, 20, 26];
    var durations = [1350, 1850, 2350];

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

  function renderJugarView(db) {
    injectSlots3x3Styles();
    var accent = getAccentColor();
    var game = (db.juegos && db.juegos[db.juegoVigente]) || db.juegos.slots;
    var premios = (game && Array.isArray(game.premios)) ? game.premios.filter(function (p) { return p.activo; }) : [];
    var winChips = premios
      .filter(function (p) {
        if (p.tipo === 'siga_participando') return false;
        var qty = Number(p.cantidadPorCiclo != null ? p.cantidadPorCiclo : p.cantidadMaxima) || 0;
        var given = Number(p.otorgadosCiclo || 0);
        return qty > 0 && given < qty;
      })
      .map(function (p) {
        var img = p.imagenUrl
          ? '<img src="' + esc(p.imagenUrl) + '" alt="" style="width:20px;height:20px;object-fit:cover;border-radius:4px;">'
          : '';
        return '<span class="badge" style="display:inline-flex;align-items:center;gap:0.35rem;font-size:0.76rem;padding:0.28rem 0.65rem;border:1px solid var(--border-subtle);">' + img + esc(p.nombre) + '</span>';
      })
      .join('');

    return (
      '<div id="erp-juegos-stage" class="erp-slots-cabinet" style="--slots-accent:' + accent + ';">' +
        '<div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">' +
          '<div style="display:flex;align-items:center;gap:0.6rem;">' +
            '<strong style="font-size:1.2rem;color:var(--text-primary);">' + esc(db.tituloPublico || 'Juegos y Premios') + '</strong>' +
            '<span class="badge badge--gold">' + esc(game.nombre || 'Slots') + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:0.5rem;">' +
            (isWindowsClient() ? '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' : '') +
            '<a href="' + esc(getCarritoJuegosUrl(true)) + '" target="_blank" rel="noopener" class="btn-secondary" style="height:38px;padding:0 0.85rem;display:inline-flex;align-items:center;text-decoration:none;">Abrir Link Salón</a>' +
          '</div>' +
        '</div>' +

        '<div style="display:flex;gap:0.75rem;width:min(100%,540px);align-items:flex-end;flex-wrap:wrap;justify-content:center;">' +
          '<div style="flex:1 1 240px;display:flex;flex-direction:column;gap:0.35rem;min-width:0;">' +
            '<label for="erp-slots-dni-input" style="font-size:0.8rem;font-weight:900;letter-spacing:0.05em;text-transform:uppercase;color:var(--slots-accent,#d4a017);padding-left:0.2rem;">N° DE DOCUMENTO (DNI)</label>' +
            '<input type="text" id="erp-slots-dni-input" inputmode="numeric" maxlength="14" class="form-input" placeholder="Ingresá tu DNI" autocomplete="off" style="width:100%;height:54px;padding:0 1rem;border-radius:12px;border:2.5px solid var(--slots-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.2rem;font-weight:900;letter-spacing:0.06em;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,0.2);">' +
          '</div>' +
          '<button type="button" class="btn-primary" id="btn-erp-slots-spin" style="width:auto;height:54px;min-height:54px;padding:0 1.6rem;border-radius:12px;font-size:1rem;font-weight:900;white-space:nowrap;justify-content:center;">JUGAR AHORA</button>' +
        '</div>' +

        '<div class="erp-slots-frame">' +
          '<div id="erp-slots-payline" class="erp-slots-payline"></div>' +
          '<div class="erp-slots-grid">' +
            '<div class="erp-slots-col" id="erp-slot-col-0"><div class="erp-slots-strip" id="erp-slot-strip-0"></div></div>' +
            '<div class="erp-slots-col" id="erp-slot-col-1"><div class="erp-slots-strip" id="erp-slot-strip-1"></div></div>' +
            '<div class="erp-slots-col" id="erp-slot-col-2"><div class="erp-slots-strip" id="erp-slot-strip-2"></div></div>' +
          '</div>' +
        '</div>' +

        '<div id="erp-slots-result" hidden style="width:100%;max-width:560px;padding:1rem 1.15rem;border-radius:12px;text-align:center;border:1.5px solid var(--border-subtle);"></div>' +
        '<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:0.45rem;">' + winChips + '</div>' +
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

  function renderSlotsView(db, summary) {
    var game = db.juegos.slots;
    var isCurrent = db.juegoVigente === 'slots';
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
            ? '<img src="' + esc(p.imagenUrl) + '" alt="" style="width:38px;height:38px;object-fit:cover;border-radius:8px;border:1px solid var(--border-subtle);flex-shrink:0;">'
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

        '<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(175px, 1fr));gap:0.75rem;">' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Ciclo #' + stats.cicloNumero + ' (reinicia al completar)</span><strong style="font-size:1.3rem;font-variant-numeric:tabular-nums;">' + fmtInt(stats.jugadasEnCiclo) + ' / ' + fmtInt(stats.jugadasPorCiclo) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Premios Restantes</span><strong style="font-size:1.3rem;font-variant-numeric:tabular-nums;">' + fmtInt(stats.premiosRestantesCiclo) + ' / ' + fmtInt(stats.premiosAsignadosCiclo) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Siga Participando Restantes</span><strong style="font-size:1.3rem;font-variant-numeric:tabular-nums;">' + fmtInt(stats.sigaRestantesCiclo) + ' / ' + fmtInt(stats.sigaAsignadasCiclo) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Códigos (Pend. / Canj.)</span><strong style="font-size:1.3rem;font-variant-numeric:tabular-nums;">' + fmtInt(summary?.pendientes || 0) + ' / ' + fmtInt(summary?.canjeados || 0) + '</strong></div>' +
        '</div>' +

        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.6rem;width:min(100%, 380px);">' +
            '<button type="button" class="btn-primary" id="btn-jg-new-premio" style="width:100%;height:40px;justify-content:center;">+ Nuevo Premio</button>' +
            '<button type="button" class="btn-secondary" id="btn-jg-reset-slots" style="width:100%;height:40px;justify-content:center;">Reiniciar Ciclo</button>' +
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
          '<input type="search" id="jg-code-search" class="form-input" placeholder="Buscar código (SL-0001), DNI, cliente o premio..." value="' + esc(JSTATE.codeSearch) + '" style="flex:1 1 260px;height:40px;">' +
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

  async function openPremioModal(premioObj) {
    await ensureCatalogLoadedForPicker();
    var slotsGame = (JSTATE.db && JSTATE.db.juegos && JSTATE.db.juegos.slots) || {};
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
        '<h3 style="margin:0;">' + (p.id ? 'Editar Premio de Slots' : 'Nuevo Premio de Slots') + '</h3>' +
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
          '<label class="form-label" for="jg-pm-cat-select">Catálogo de Canjes disponibles sin vincular (' + unlinkedCanjeArts.length + ')</label>' +
          '<input type="search" id="jg-pm-cat-search" class="form-input" placeholder="Filtrar producto del catálogo de canjes..." style="height:40px;margin-bottom:0.4rem;">' +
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
        imgPreview.innerHTML = '<img src="' + esc(currentImageUrl) + '" alt="" style="width:100%;height:100%;object-fit:cover;">';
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
        var squareDataUrl = await cropImageFileToSquareDataUrl(file, 300);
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
      var res = await apiJuegos('POST', { action: 'save_premio', juegoKey: 'slots', premio: payload });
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
    var body = document.getElementById('juegos-workspace-body');
    if (!body) return;
    if (JSTATE.loading && !JSTATE.db) {
      body.innerHTML = '<div style="padding:2rem;text-align:center;color:var(--text-muted);">Cargando Juegos y Sorteos...</div>';
      return;
    }
    if (!JSTATE.db) {
      body.innerHTML = '<div style="padding:2rem;text-align:center;color:var(--text-muted);">No se pudieron cargar los datos.</div>';
      return;
    }

    if (JSTATE.sub === 'jugar') {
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
        fsBtn.addEventListener('click', async function () {
          try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else if (typeof stage.requestFullscreen === 'function') await stage.requestFullscreen();
          } catch (_e) {}
          fsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
        });
      }

      var dniInp = body.querySelector('#erp-slots-dni-input');
      var spinBtn = body.querySelector('#btn-erp-slots-spin');
      var resBox = body.querySelector('#erp-slots-result');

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
        if (resBox) resBox.hidden = true;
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
            dniInp.focus();
          }
          if (resBox) {
            resBox.hidden = false;
            resBox.style.borderColor = '#ef4444';
            resBox.style.background = 'rgba(239,68,68,0.1)';
            resBox.innerHTML = '<strong>' + esc((resp && resp.message) || 'No se pudo completar la jugada.') + '</strong>';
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

        if (resBox) {
          resBox.hidden = false;
          if (resp.won && resp.codigoRecord) {
            resBox.style.borderColor = '#16a34a';
            resBox.style.background = 'rgba(22,163,74,0.12)';
            var extraNote = resp.esDemo
              ? '<div style="margin-top:0.5rem;font-size:0.84rem;font-weight:800;color:#b45309;">MODO PRUEBA (DNI 22.523.947) · NO CANJEABLE</div>'
              : resp.requiereRegistroWeb
                ? '<div style="margin-top:0.55rem;font-size:0.86rem;font-weight:700;color:#b45309;">Tenés ' + (resp.validezDiasCodigo || 7) + ' días (hasta ' + esc(fmtDateOnly(resp.codigoRecord.expiresAt)) + ') para registrarte en la Web con tu DNI ' + esc(resp.codigoRecord.clienteDni) + ' y hacer efectivo tu premio en Caja.</div>'
                : '<div style="margin-top:0.45rem;font-size:0.84rem;color:var(--text-muted);">Presentá este código en Caja (válido hasta ' + esc(fmtDateOnly(resp.codigoRecord.expiresAt)) + ').</div>';
            resBox.innerHTML =
              '<div style="font-size:1.1rem;font-weight:900;color:#15803d;">¡GANASTE: ' + esc(resp.codigoRecord.premioNombre) + '!</div>' +
              '<div style="display:inline-block;margin-top:0.5rem;padding:0.45rem 1.25rem;border-radius:10px;border:2px dashed #b47b09;background:#ffffff;color:#111827;font-family:monospace;font-size:1.5rem;font-weight:900;letter-spacing:0.08em;">' + esc(resp.codigoRecord.codigo) + '</div>' +
              extraNote;
          } else {
            resBox.style.borderColor = 'var(--border-subtle)';
            resBox.style.background = 'var(--bg-elevated)';
            resBox.innerHTML = '<strong style="font-size:1.05rem;">Siga Participando</strong>';
          }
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

    if (JSTATE.sub === 'slots') {
      body.innerHTML = renderSlotsView(JSTATE.db, JSTATE.summary);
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
            juegoVigente: 'slots',
            activo: body.querySelector('#jg-cfg-activo').value === '1',
            jugadasPorCiclo: jugadasPorCiclo,
            validezDiasCodigo: parseInt(body.querySelector('#jg-cfg-validez').value || '7', 10) || 7
          });
          if (!res.ok) { showToast(res.message || 'No se pudo guardar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast('Parámetros de Slots guardados.');
          renderWorkspace();
        });
      }
      var newBtn = body.querySelector('#btn-jg-new-premio');
      if (newBtn) newBtn.addEventListener('click', function () { openPremioModal(null); });
      var playBtn = body.querySelector('#btn-jg-play-from-slots');
      if (playBtn) playBtn.addEventListener('click', function () { openJuegosSubmodule('jugar'); });
      var rstBtn = body.querySelector('#btn-jg-reset-slots');
      if (rstBtn) {
        rstBtn.addEventListener('click', function () {
          openConfirmDialog(
            'Reiniciar contadores de Slots',
            'Se pondrán en 0 los participantes, jugadas diarias y entregas de premios de Slots. Los códigos ya emitidos siguen vigentes.',
            'Reiniciar',
            async function () {
              var res = await apiJuegos('POST', { action: 'reset_counters', juegoKey: 'slots' });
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
          var premio = (JSTATE.db.juegos.slots.premios || []).find(function (x) { return x.id === pid; });
          if (premio) openPremioModal(premio);
        });
      });
      body.querySelectorAll('[data-jg-del-premio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-jg-del-premio');
          var premio = (JSTATE.db.juegos.slots.premios || []).find(function (x) { return x.id === pid; });
          openConfirmDialog(
            'Eliminar premio',
            '¿Eliminar "' + (premio ? premio.nombre : pid) + '" de Slots?',
            'Eliminar',
            async function () {
              var res = await apiJuegos('POST', { action: 'delete_premio', juegoKey: 'slots', premioId: pid });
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
