/* ==========================================================================
   MÓDULO: JUEGOS Y SORTEOS — MINISISTEMA ERP
   Gestión de Juego Vigente, Slots (premios, cupos, frecuencias, Catálogo de
   Premios) y Códigos de Premio (SL-0001) vinculados al Facturador POS.
   ========================================================================== */
(function () {
  'use strict';

  var JSTATE = {
    sub: 'vigente',
    db: null,
    summary: null,
    loading: false,
    codeSearch: '',
    codeFilter: 'ALL',
    editingPremioId: null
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
    if (payload) {
      opts.body = JSON.stringify(payload);
    }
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
    var isBase = Boolean(window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.isBase);
    el.style.background = isErr ? '#dc2626' : (isBase ? '#112D3A' : 'var(--bg-card, #18181b)');
    el.style.color = isErr ? '#ffffff' : (isBase ? '#ffffff' : 'var(--text-primary, #ffffff)');
    el.style.borderLeft = isErr ? '4px solid #fecaca' : '4px solid ' + (isBase ? '#56D7A1' : 'var(--gold, #d4a017)');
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
    dlg.querySelector('#ms-jg-cfm-cancel').addEventListener('click', function () {
      dlg.close();
    });
    dlg.querySelector('#ms-jg-cfm-ok').addEventListener('click', function () {
      dlg.close();
      if (typeof onConfirm === 'function') onConfirm();
    });
    if (!dlg.open) dlg.showModal();
  }

  function resolveArticleImageUrl(art) {
    if (!art) return '';
    if (art.im) {
      var raw = String(art.im).trim();
      if (/^https?:\/\//i.test(raw) || raw.indexOf('/') === 0) return raw;
      if (art.ims === 'web') return raw;
      return 'https://apisinergial.cn.com.ar/Imagenes/' + encodeURIComponent(raw);
    }
    return '';
  }

  function getCatalogArticlesForPicker() {
    var list = (window.STATE && Array.isArray(window.STATE.articulos)) ? window.STATE.articulos : [];
    var active = list.filter(function (a) { return a && Number(a.bl) !== 1; });
    var cfid = active.filter(function (a) { return Number(a.cfid) === 1; });
    return { all: active, cfid: cfid };
  }

  async function ensureCatalogLoadedForPicker() {
    if (window.STATE && Array.isArray(window.STATE.articulos) && window.STATE.articulos.length > 0) {
      return;
    }
    if (typeof window.loadCatalogDatabase === 'function') {
      try { await window.loadCatalogDatabase(); } catch (_e) {}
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
    JSTATE.sub = subKey || 'vigente';
    var menuSec = document.getElementById('sec-menu-juegos');
    var wsSec = document.getElementById('sec-juegos-workspace');
    document.querySelectorAll('.erp-section').forEach(function (s) { s.hidden = true; });
    if (menuSec) menuSec.hidden = true;
    if (wsSec) wsSec.hidden = false;

    var titles = {
      vigente: 'Juego Vigente y Reglas',
      slots: 'Slots',
      codigos: 'Códigos y Canjes',
      jugar: 'Jugar / Pantalla Completa'
    };
    var bc = document.getElementById('juegos-workspace-breadcrumb');
    if (bc) {
      bc.innerHTML = 'Juegos y Sorteos · <strong>' + esc(titles[JSTATE.sub] || 'Slots') + '</strong>';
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

  function renderVigenteView(db) {
    var isBase = Boolean(window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.isBase);
    var activeBorderColor = isBase ? '#56D7A1' : 'var(--gold-dark, #b47b09)';
    var juegosList = [db.juegos.slots, db.juegos.ruleta, db.juegos.bingo].filter(Boolean);
    var cardsHtml = juegosList.map(function (j) {
      var isCurrent = db.juegoVigente === j.key;
      var borderStyle = isCurrent
        ? 'border:2px solid ' + activeBorderColor + ';box-shadow:0 4px 16px rgba(0,0,0,0.08);'
        : 'border:1px solid var(--border-subtle);opacity:' + (j.implementado ? '1' : '0.68') + ';';
      return (
        '<div style="background:var(--bg-card);border-radius:12px;padding:1rem;display:flex;flex-direction:column;justify-content:space-between;gap:0.75rem;' + borderStyle + '">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;">' +
            '<strong style="font-size:1rem;color:var(--text-primary);">' + esc(j.nombre) + '</strong>' +
            '<span class="badge ' + (isCurrent ? 'badge--gold' : '') + '" style="font-size:0.74rem;">' +
              (isCurrent ? 'VIGENTE' : (j.implementado ? 'DISPONIBLE' : 'PRÓXIMAMENTE')) +
            '</span>' +
          '</div>' +
          '<div style="font-size:0.82rem;color:var(--text-muted);display:flex;justify-content:space-between;">' +
            '<span>Prefijo: <strong>' + esc(j.prefijoCodigo) + '-0001</strong></span>' +
            '<span>Participantes: <strong>' + (j.totalParticipantes || 0) + '</strong></span>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:' + (j.implementado ? '1fr 1fr' : '1fr') + ';gap:0.5rem;">' +
            (j.implementado
              ? '<button type="button" class="btn-primary" data-jg-open-play="' + esc(j.key) + '" style="width:100%;height:38px;justify-content:center;">▶ Jugar</button>' +
                '<button type="button" class="btn-secondary" data-jg-open-cfg="' + esc(j.key) + '" style="width:100%;height:38px;justify-content:center;">Configurar</button>'
              : '<button type="button" class="btn-secondary" disabled style="width:100%;height:38px;justify-content:center;opacity:0.6;">Próximamente</button>') +
          '</div>' +
        '</div>'
      );
    }).join('');

    return (
      '<div style="display:flex;flex-direction:column;gap:1.1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:0.9rem;">' +
          cardsHtml +
        '</div>' +
        '<div style="background:var(--bg-card);border:1px solid var(--border-subtle);border-radius:12px;padding:1.15rem;">' +
          '<form id="jg-config-form" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:0.85rem;align-items:end;">' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-activo">Estado General</label>' +
              '<select id="jg-cfg-activo" class="form-select" style="height:40px;">' +
                '<option value="1"' + (db.activo ? ' selected' : '') + '>Activo</option>' +
                '<option value="0"' + (!db.activo ? ' selected' : '') + '>Pausado</option>' +
              '</select>' +
            '</div>' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-maxdia">Jugadas por cliente / día (0 = ilimitado)</label>' +
              '<input type="number" id="jg-cfg-maxdia" class="form-input" min="0" max="999" value="' + esc(db.maxJugadasPorDia) + '" style="height:40px;">' +
            '</div>' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-validez">Validez del código (días)</label>' +
              '<input type="number" id="jg-cfg-validez" class="form-input" min="1" max="365" value="' + esc(db.validezDiasCodigo) + '" style="height:40px;">' +
            '</div>' +
            '<div>' +
              '<label class="form-label" for="jg-cfg-kiosco">Pantalla Completa Windows sin login</label>' +
              '<select id="jg-cfg-kiosco" class="form-select" style="height:40px;">' +
                '<option value="1"' + (db.permitirModoKioscoSinLogin ? ' selected' : '') + '>Habilitado</option>' +
                '<option value="0"' + (!db.permitirModoKioscoSinLogin ? ' selected' : '') + '>Requiere login</option>' +
              '</select>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.6rem;grid-column:1 / -1;max-width:480px;">' +
              '<button type="submit" class="btn-primary" style="width:100%;height:40px;justify-content:center;">Guardar Reglas</button>' +
              '<a href="' + esc(getCarritoJuegosUrl(true)) + '" target="_blank" rel="noopener" class="btn-secondary" style="width:100%;height:40px;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;">Abrir Modo Salón</a>' +
            '</div>' +
          '</form>' +
        '</div>' +
      '</div>'
    );
  }

  function renderSlotsView(db, summary) {
    var game = db.juegos.slots;
    var premios = Array.isArray(game.premios) ? game.premios : [];
    var rowsHtml = premios.length === 0
      ? '<tr><td colspan="7" class="table-loading-cell">No hay premios configurados.</td></tr>'
      : premios.map(function (p) {
          var cupoTxt = p.tipo === 'siga_participando'
            ? (p.otorgados + ' veces')
            : (p.otorgados + ' / ' + (p.cantidadMaxima > 0 ? p.cantidadMaxima : '∞'));
          var freqTxt = p.tipo === 'siga_participando'
            ? 'Resto de jugadas'
            : ('Cada ' + p.cadaCuantos);
          var thumb = p.imagenUrl
            ? '<img src="' + esc(p.imagenUrl) + '" alt="" style="width:34px;height:34px;object-fit:cover;border-radius:6px;border:1px solid var(--border-subtle);flex-shrink:0;">'
            : '<span style="display:inline-flex;align-items:center;justify-content:center;min-width:34px;height:34px;padding:0 0.35rem;border-radius:6px;background:var(--bg-elevated);border:1px solid var(--border-subtle);font-weight:800;font-size:0.78rem;flex-shrink:0;">' + esc(p.icono || '🎁') + '</span>';
          return (
            '<tr>' +
              '<td><div style="display:flex;align-items:center;gap:0.55rem;">' + thumb + '<strong>' + esc(p.nombre) + '</strong></div></td>' +
              '<td>' + esc(tipoLabel(p.tipo)) + '</td>' +
              '<td>' + esc(beneficioLabel(p)) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;">' + esc(freqTxt) + '</td>' +
              '<td style="text-align:right;font-variant-numeric:tabular-nums;">' + esc(cupoTxt) + '</td>' +
              '<td><span class="badge ' + (p.activo ? 'badge--gold' : '') + '">' + (p.activo ? 'Activo' : 'Pausado') + '</span></td>' +
              '<td style="width:176px;">' +
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.4rem;">' +
                  '<button type="button" class="btn-secondary btn-sm" data-jg-edit-premio="' + esc(p.id) + '" style="width:100%;height:34px;justify-content:center;">Editar</button>' +
                  '<button type="button" class="btn-secondary btn-sm" data-jg-del-premio="' + esc(p.id) + '" style="width:100%;height:34px;justify-content:center;color:#ef4444;">Eliminar</button>' +
                '</div>' +
              '</td>' +
            '</tr>'
          );
        }).join('');

    return (
      '<div style="display:flex;flex-direction:column;gap:1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(170px, 1fr));gap:0.75rem;">' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Participantes Slots</span><strong style="font-size:1.35rem;font-variant-numeric:tabular-nums;">' + (game.totalParticipantes || 0) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Códigos Emitidos</span><strong style="font-size:1.35rem;font-variant-numeric:tabular-nums;">' + (summary?.totalCodigosEmitidos || 0) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Pendientes de Canje</span><strong style="font-size:1.35rem;font-variant-numeric:tabular-nums;">' + (summary?.pendientes || 0) + '</strong></div>' +
          '<div class="kpi-card" style="padding:0.85rem 1rem;"><span style="font-size:0.78rem;color:var(--text-muted);">Canjeados en Caja</span><strong style="font-size:1.35rem;font-variant-numeric:tabular-nums;">' + (summary?.canjeados || 0) + '</strong></div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">' +
          '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.6rem;width:min(100%, 540px);">' +
            '<button type="button" class="btn-primary" id="btn-jg-new-premio" style="width:100%;height:40px;justify-content:center;">+ Nuevo Premio</button>' +
            '<button type="button" class="btn-secondary" id="btn-jg-play-from-slots" style="width:100%;height:40px;justify-content:center;">▶ Jugar Slots</button>' +
            '<button type="button" class="btn-secondary" id="btn-jg-reset-slots" style="width:100%;height:40px;justify-content:center;">Reiniciar Contadores</button>' +
          '</div>' +
          '<span style="font-size:0.82rem;color:var(--text-muted);">Próximo código: <strong>' + esc(game.prefijoCodigo) + '-' + String((game.seqCodigo || 0) + 1).padStart(4, '0') + '</strong></span>' +
        '</div>' +
        '<div class="table-wrapper">' +
          '<table class="catalog-table">' +
            '<thead><tr>' +
              '<th>Premio</th>' +
              '<th>Tipo</th>' +
              '<th>Beneficio</th>' +
              '<th style="text-align:right;">Frecuencia</th>' +
              '<th style="text-align:right;">Cupo</th>' +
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
      ? '<tr><td colspan="8" class="table-loading-cell">Sin códigos emitidos para el filtro actual.</td></tr>'
      : filtered.map(function (c) {
          var badgeStyle =
            c.estado === 'PENDIENTE'
              ? 'background:rgba(212,160,23,0.16);color:var(--gold-dark,#b45309);'
              : c.estado === 'CANJEADO'
                ? 'background:rgba(22,163,74,0.16);color:#15803d;'
                : 'background:rgba(148,163,184,0.18);color:var(--text-muted);';
          return (
            '<tr>' +
              '<td><strong style="font-family:monospace;">' + esc(c.codigo) + '</strong></td>' +
              '<td>' + esc(c.juegoNombre) + '</td>' +
              '<td>' + esc(c.premioNombre) + '</td>' +
              '<td>' + esc(c.clienteNombre) + (c.clienteDni ? ' · ' + esc(c.clienteDni) : '') + '</td>' +
              '<td>' + esc(fmtDateShort(c.createdAt)) + '</td>' +
              '<td><span class="badge" style="' + badgeStyle + '">' + esc(c.estado) + '</span></td>' +
              '<td>' + esc(c.comprobanteNumero || '—') + '</td>' +
              '<td style="width:110px;">' +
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
          '<input type="search" id="jg-code-search" class="form-input" placeholder="Buscar código (ej. SL-0001), cliente o premio..." value="' + esc(JSTATE.codeSearch) + '" style="flex:1 1 260px;height:40px;">' +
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
              '<th>Cliente</th>' +
              '<th>Emitido</th>' +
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

  async function openPremioModal(premioObj) {
    await ensureCatalogLoadedForPicker();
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
      cantidadMaxima: 20,
      cadaCuantos: 10,
      activo: true
    };
    var dlg = document.getElementById('ms-juegos-premio-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ms-juegos-premio-dialog';
      dlg.className = 'erp-dialog';
      dlg.style.maxWidth = '560px';
      dlg.style.width = 'min(95vw, 560px)';
      document.body.appendChild(dlg);
    }

    var catalog = getCatalogArticlesForPicker();
    var defaultArts = catalog.cfid.length > 0 ? catalog.cfid : catalog.all.slice(0, 60);

    dlg.innerHTML =
      '<div class="dialog-header">' +
        '<h3 style="margin:0;">' + (p.id ? 'Editar Premio de Slots' : 'Nuevo Premio de Slots') + '</h3>' +
        '<button type="button" class="btn-close-dialog" id="jg-pm-close" aria-label="Cerrar">✕</button>' +
      '</div>' +
      '<form id="jg-pm-form" style="padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:0.85rem;">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-pm-tipo">Tipo de Premio</label>' +
            '<select id="jg-pm-tipo" class="form-select" style="height:40px;">' +
              '<option value="descuento_pct"' + (p.tipo === 'descuento_pct' ? ' selected' : '') + '>% de Descuento</option>' +
              '<option value="orden_compra"' + (p.tipo === 'orden_compra' ? ' selected' : '') + '>Orden de Compra ($)</option>' +
              '<option value="premio_catalogo"' + (p.tipo === 'premio_catalogo' ? ' selected' : '') + '>Premio del Catálogo de Premios</option>' +
              '<option value="siga_participando"' + (p.tipo === 'siga_participando' ? ' selected' : '') + '>Siga Participando</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-pm-activo">Estado</label>' +
            '<select id="jg-pm-activo" class="form-select" style="height:40px;">' +
              '<option value="1"' + (p.activo !== false ? ' selected' : '') + '>Activo</option>' +
              '<option value="0"' + (p.activo === false ? ' selected' : '') + '>Pausado</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
        '<div id="jg-pm-cat-wrap"' + (p.tipo === 'premio_catalogo' ? '' : ' hidden') + '>' +
          '<label class="form-label" for="jg-pm-cat-search">Artículo del Catálogo de Premios</label>' +
          '<input type="search" id="jg-pm-cat-search" class="form-input" placeholder="Buscar por código o nombre..." style="height:40px;margin-bottom:0.4rem;">' +
          '<select id="jg-pm-cat-select" class="form-select" style="height:40px;"></select>' +
          '<div id="jg-pm-cat-preview" style="display:flex;align-items:center;gap:0.65rem;margin-top:0.5rem;"></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:2fr 1fr;gap:0.75rem;">' +
          '<div>' +
            '<label class="form-label" for="jg-pm-nombre">Nombre del Premio</label>' +
            '<input type="text" id="jg-pm-nombre" class="form-input" value="' + esc(p.nombre) + '" placeholder="Ej: 10% de Descuento" style="height:40px;" required>' +
          '</div>' +
          '<div>' +
            '<label class="form-label" for="jg-pm-icono">Símbolo Rodillo</label>' +
            '<input type="text" id="jg-pm-icono" class="form-input" maxlength="16" value="' + esc(p.icono) + '" placeholder="10%" style="height:40px;">' +
          '</div>' +
        '</div>' +
        '<div id="jg-pm-val-wrap" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.75rem;">' +
          '<div id="jg-pm-valor-col">' +
            '<label class="form-label" id="jg-pm-valor-lbl" for="jg-pm-valor">' + (p.tipo === 'orden_compra' ? 'Importe ($)' : 'Porcentaje (%)') + '</label>' +
            '<input type="number" id="jg-pm-valor" class="form-input" min="0" step="0.01" value="' + esc(p.valor) + '" style="height:40px;">' +
          '</div>' +
          '<div id="jg-pm-max-col">' +
            '<label class="form-label" for="jg-pm-max">Cantidad Máx. (0 = ∞)</label>' +
            '<input type="number" id="jg-pm-max" class="form-input" min="0" value="' + esc(p.cantidadMaxima) + '" style="height:40px;">' +
          '</div>' +
          '<div id="jg-pm-freq-col">' +
            '<label class="form-label" for="jg-pm-freq">Cada cuántos sale</label>' +
            '<input type="number" id="jg-pm-freq" class="form-input" min="1" value="' + esc(p.cadaCuantos || 5) + '" style="height:40px;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.35rem;">' +
          '<button type="button" class="btn-secondary" id="jg-pm-cancel" style="width:100%;height:40px;justify-content:center;">Cancelar</button>' +
          '<button type="submit" class="btn-primary" style="width:100%;height:40px;justify-content:center;">Guardar</button>' +
        '</div>' +
      '</form>';

    var tipoSel = dlg.querySelector('#jg-pm-tipo');
    var catWrap = dlg.querySelector('#jg-pm-cat-wrap');
    var catSearch = dlg.querySelector('#jg-pm-cat-search');
    var catSelect = dlg.querySelector('#jg-pm-cat-select');
    var catPreview = dlg.querySelector('#jg-pm-cat-preview');
    var nombreInp = dlg.querySelector('#jg-pm-nombre');
    var iconoInp = dlg.querySelector('#jg-pm-icono');
    var valCol = dlg.querySelector('#jg-pm-valor-col');
    var valLbl = dlg.querySelector('#jg-pm-valor-lbl');
    var valInp = dlg.querySelector('#jg-pm-valor');
    var maxCol = dlg.querySelector('#jg-pm-max-col');
    var freqCol = dlg.querySelector('#jg-pm-freq-col');
    var maxInp = dlg.querySelector('#jg-pm-max');
    var freqInp = dlg.querySelector('#jg-pm-freq');

    var selectedArt = p.articuloId
      ? catalog.all.find(function (a) { return Number(a.id) === Number(p.articuloId); }) || {
          id: p.articuloId, c: p.articuloCodigo, n: p.articuloNombre, p1f: p.articuloPrecio, im: p.imagenUrl
        }
      : null;

    function renderCatOptions(queryStr) {
      var q = String(queryStr || '').trim().toLowerCase();
      var pool = q
        ? catalog.all.filter(function (a) {
            return (String(a.c || '') + ' ' + String(a.n || '')).toLowerCase().indexOf(q) >= 0;
          }).slice(0, 60)
        : defaultArts.slice(0, 80);
      var html = '<option value="">Seleccionar artículo...</option>' + pool.map(function (a) {
        var sel = selectedArt && Number(selectedArt.id) === Number(a.id) ? ' selected' : '';
        var tag = Number(a.cfid) === 1 ? ' ★' : '';
        return '<option value="' + esc(a.id) + '"' + sel + '>#' + esc(a.c) + ' · ' + esc(a.n) + tag + '</option>';
      }).join('');
      catSelect.innerHTML = html;
      renderCatPreview();
    }

    function renderCatPreview() {
      if (!selectedArt) {
        catPreview.innerHTML = '';
        return;
      }
      var imgUrl = p.imagenUrl && Number(p.articuloId) === Number(selectedArt.id)
        ? p.imagenUrl
        : resolveArticleImageUrl(selectedArt);
      catPreview.innerHTML =
        (imgUrl ? '<img src="' + esc(imgUrl) + '" alt="" style="width:44px;height:44px;object-fit:cover;border-radius:8px;border:1px solid var(--border-subtle);">' : '') +
        '<div style="font-size:0.82rem;"><strong>#' + esc(selectedArt.c) + ' ' + esc(selectedArt.n) + '</strong><br><span style="color:var(--text-muted);">$ ' + fmtArs(selectedArt.p1f || 0) + '</span></div>';
    }

    function syncFieldsByTipo() {
      var t = tipoSel.value;
      catWrap.hidden = t !== 'premio_catalogo';
      valCol.hidden = (t === 'premio_catalogo' || t === 'siga_participando');
      maxCol.hidden = t === 'siga_participando';
      freqCol.hidden = t === 'siga_participando';
      if (t === 'descuento_pct') valLbl.textContent = 'Porcentaje (%)';
      else if (t === 'orden_compra') valLbl.textContent = 'Importe ($)';
      if (t === 'siga_participando' && !nombreInp.value.trim()) {
        nombreInp.value = 'Siga Participando';
        iconoInp.value = '🍀';
      }
    }

    renderCatOptions('');
    syncFieldsByTipo();

    tipoSel.addEventListener('change', syncFieldsByTipo);
    catSearch.addEventListener('input', function () { renderCatOptions(catSearch.value); });
    catSelect.addEventListener('change', function () {
      var aid = Number(catSelect.value) || 0;
      selectedArt = catalog.all.find(function (a) { return Number(a.id) === aid; }) || null;
      if (selectedArt) {
        nombreInp.value = selectedArt.n || '';
        iconoInp.value = '🎁';
      }
      renderCatPreview();
    });

    dlg.querySelector('#jg-pm-close').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-pm-cancel').addEventListener('click', function () { dlg.close(); });
    dlg.querySelector('#jg-pm-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var t = tipoSel.value;
      var payload = {
        id: p.id || '',
        nombre: nombreInp.value.trim(),
        tipo: t,
        valor: t === 'descuento_pct' || t === 'orden_compra' ? Number(valInp.value) || 0 : 0,
        articuloId: t === 'premio_catalogo' && selectedArt ? Number(selectedArt.id) : null,
        articuloCodigo: t === 'premio_catalogo' && selectedArt ? String(selectedArt.c || '') : '',
        articuloNombre: t === 'premio_catalogo' && selectedArt ? String(selectedArt.n || '') : '',
        articuloPrecio: t === 'premio_catalogo' && selectedArt ? Number(selectedArt.p1f) || 0 : 0,
        imagenUrl: t === 'premio_catalogo' && selectedArt ? resolveArticleImageUrl(selectedArt) : '',
        icono: iconoInp.value.trim() || (t === 'descuento_pct' ? (valInp.value + '%') : t === 'orden_compra' ? ('$ ' + valInp.value) : t === 'premio_catalogo' ? '🎁' : '🍀'),
        cantidadMaxima: t === 'siga_participando' ? 0 : Math.max(0, parseInt(maxInp.value || '0', 10) || 0),
        cadaCuantos: t === 'siga_participando' ? 0 : Math.max(1, parseInt(freqInp.value || '1', 10) || 1),
        activo: dlg.querySelector('#jg-pm-activo').value === '1'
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

  function isWindowsClient() {
    try {
      return /Windows|Win32|Win64|WOW64/i.test(String(navigator.userAgent || '') + ' ' + String(navigator.platform || ''));
    } catch (_e) {
      return false;
    }
  }

  function renderErpSlotCellHtml(item) {
    if (!item) return '<span style="font-size:2.4rem;font-weight:900;">🎰</span>';
    if (item.imagenUrl) {
      return '<img src="' + esc(item.imagenUrl) + '" alt="" style="width:72%;max-height:72%;object-fit:contain;border-radius:8px;">' +
        '<span style="font-size:0.74rem;font-weight:800;color:#1f2937;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(item.nombre) + '</span>';
    }
    return '<span style="font-size:clamp(1.6rem,3vw,2.4rem);font-weight:900;color:#111827;line-height:1.05;">' + esc(item.icono || '🎁') + '</span>' +
      '<span style="font-size:0.74rem;font-weight:800;color:#374151;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(item.nombre) + '</span>';
  }

  function renderJugarView(db) {
    var isBase = Boolean(window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.isBase);
    var accent = isBase ? '#56D7A1' : 'var(--gold-dark, #d4a017)';
    var game = (db.juegos && db.juegos[db.juegoVigente]) || db.juegos.slots;
    var premios = (game && Array.isArray(game.premios)) ? game.premios.filter(function (p) { return p.activo; }) : [];
    var winChips = premios.filter(function (p) { return p.tipo !== 'siga_participando' && (p.cantidadMaxima === 0 || p.otorgados < p.cantidadMaxima); }).map(function (p) {
      return '<span class="badge" style="font-size:0.76rem;padding:0.28rem 0.65rem;border:1px solid var(--border-subtle);">' + esc(p.nombre) + '</span>';
    }).join('');
    var r0 = premios[0] || null;
    var r1 = premios[1 % Math.max(1, premios.length)] || r0;
    var r2 = premios[2 % Math.max(1, premios.length)] || r0;

    return (
      '<div id="erp-juegos-stage" style="background:var(--bg-card);border:2px solid ' + accent + ';border-radius:18px;padding:1.5rem;display:flex;flex-direction:column;align-items:center;gap:1.25rem;max-width:780px;margin:0 auto;">' +
        '<div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">' +
          '<div style="display:flex;align-items:center;gap:0.6rem;">' +
            '<strong style="font-size:1.25rem;color:var(--text-primary);">' + esc(db.tituloPublico || 'Juegos y Sorteos') + '</strong>' +
            '<span class="badge badge--gold">' + esc(game.nombre || 'Slots') + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:0.5rem;">' +
            (isWindowsClient() ? '<button type="button" class="btn-secondary" id="btn-erp-juegos-fs" style="height:38px;padding:0 0.85rem;">⛶ Pantalla Completa</button>' : '') +
            '<a href="' + esc(getCarritoJuegosUrl(true)) + '" target="_blank" rel="noopener" class="btn-secondary" style="height:38px;padding:0 0.85rem;display:inline-flex;align-items:center;text-decoration:none;">Abrir Link Público</a>' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(3, minmax(0, 1fr));gap:0.85rem;width:100%;max-width:580px;">' +
          '<div id="erp-slot-reel-0" style="height:150px;border-radius:14px;border:2px solid ' + accent + ';background:#ffffff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.35rem;padding:0.5rem;text-align:center;">' + renderErpSlotCellHtml(r0) + '</div>' +
          '<div id="erp-slot-reel-1" style="height:150px;border-radius:14px;border:2px solid ' + accent + ';background:#ffffff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.35rem;padding:0.5rem;text-align:center;">' + renderErpSlotCellHtml(r1) + '</div>' +
          '<div id="erp-slot-reel-2" style="height:150px;border-radius:14px;border:2px solid ' + accent + ';background:#ffffff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.35rem;padding:0.5rem;text-align:center;">' + renderErpSlotCellHtml(r2) + '</div>' +
        '</div>' +
        '<button type="button" class="btn-primary" id="btn-erp-slots-spin" style="width:min(100%, 340px);height:52px;font-size:1.05rem;font-weight:900;justify-content:center;border-radius:12px;">JUGAR AHORA</button>' +
        '<div id="erp-slots-result" hidden style="width:100%;max-width:580px;padding:1rem;border-radius:12px;text-align:center;border:1.5px solid var(--border-subtle);"></div>' +
        '<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:0.45rem;">' + winChips + '</div>' +
      '</div>'
    );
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

    if (JSTATE.sub === 'vigente') {
      body.innerHTML = renderVigenteView(JSTATE.db);
      body.querySelectorAll('[data-jg-open-play]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          openJuegosSubmodule('jugar');
        });
      });
      body.querySelectorAll('[data-jg-open-cfg]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          openJuegosSubmodule('slots');
        });
      });
      body.querySelectorAll('[data-jg-select-vigente]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var key = btn.getAttribute('data-jg-select-vigente');
          var res = await apiJuegos('POST', {
            action: 'save_config',
            juegoVigente: key,
            activo: JSTATE.db.activo,
            maxJugadasPorDia: JSTATE.db.maxJugadasPorDia,
            validezDiasCodigo: JSTATE.db.validezDiasCodigo,
            permitirModoKioscoSinLogin: JSTATE.db.permitirModoKioscoSinLogin
          });
          if (!res.ok) { showToast(res.message || 'Error al actualizar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast('Juego vigente actualizado.');
          renderWorkspace();
        });
      });
      var cfgForm = body.querySelector('#jg-config-form');
      if (cfgForm) {
        cfgForm.addEventListener('submit', async function (e) {
          e.preventDefault();
          var res = await apiJuegos('POST', {
            action: 'save_config',
            juegoVigente: JSTATE.db.juegoVigente,
            activo: body.querySelector('#jg-cfg-activo').value === '1',
            maxJugadasPorDia: parseInt(body.querySelector('#jg-cfg-maxdia').value || '1', 10) || 0,
            validezDiasCodigo: parseInt(body.querySelector('#jg-cfg-validez').value || '7', 10) || 7,
            permitirModoKioscoSinLogin: body.querySelector('#jg-cfg-kiosco').value === '1'
          });
          if (!res.ok) { showToast(res.message || 'No se pudo guardar.', true); return; }
          JSTATE.db = res.db;
          JSTATE.summary = res.summary;
          showToast('Reglas guardadas.');
          renderWorkspace();
        });
      }
      return;
    }

    if (JSTATE.sub === 'slots') {
      body.innerHTML = renderSlotsView(JSTATE.db, JSTATE.summary);
      var newBtn = body.querySelector('#btn-jg-new-premio');
      if (newBtn) newBtn.addEventListener('click', function () { openPremioModal(null); });
      var playBtn = body.querySelector('#btn-jg-play-from-slots');
      if (playBtn) playBtn.addEventListener('click', function () { openJuegosSubmodule('jugar'); });
      var rstBtn = body.querySelector('#btn-jg-reset-slots');
      if (rstBtn) {
        rstBtn.addEventListener('click', function () {
          openConfirmDialog(
            'Reiniciar contadores de Slots',
            'Se pondrán en 0 los participantes y entregas de premios de Slots. Los códigos ya emitidos siguen vigentes.',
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

    if (JSTATE.sub === 'jugar') {
      body.innerHTML = renderJugarView(JSTATE.db);
      var stage = body.querySelector('#erp-juegos-stage');
      var fsBtn = body.querySelector('#btn-erp-juegos-fs');
      if (fsBtn && stage) {
        fsBtn.addEventListener('click', async function () {
          try {
            if (document.fullscreenElement) {
              await document.exitFullscreen();
            } else if (typeof stage.requestFullscreen === 'function') {
              await stage.requestFullscreen();
            }
          } catch (_e) {}
          fsBtn.textContent = document.fullscreenElement ? '✕ Salir Pantalla Completa' : '⛶ Pantalla Completa';
        });
      }
      var spinBtn = body.querySelector('#btn-erp-slots-spin');
      var resBox = body.querySelector('#erp-slots-result');
      var spinning = false;
      if (spinBtn) {
        spinBtn.addEventListener('click', async function () {
          if (spinning) return;
          spinning = true;
          spinBtn.disabled = true;
          spinBtn.textContent = 'GIRANDO...';
          if (resBox) resBox.hidden = true;

          var game = (JSTATE.db.juegos && JSTATE.db.juegos[JSTATE.db.juegoVigente]) || JSTATE.db.juegos.slots;
          var pool = (game.premios || []).filter(function (p) { return p.activo; });
          if (pool.length === 0) pool = [{ icono: '10%', nombre: '10% OFF' }, { icono: '🍀', nombre: 'Suerte' }];
          var reels = [0, 1, 2].map(function (i) { return body.querySelector('#erp-slot-reel-' + i); });
          var timers = reels.map(function (el, idx) {
            return setInterval(function () {
              if (!el) return;
              var rnd = pool[Math.floor(Math.random() * pool.length)];
              el.innerHTML = renderErpSlotCellHtml(rnd);
            }, 85 + idx * 15);
          });

          var resp = await apiJuegos('POST', {
            action: 'play',
            origen: 'kiosco_windows',
            clienteNombre: 'SALÓN / KIOSCO'
          });

          if (!resp || !resp.ok) {
            timers.forEach(clearInterval);
            spinning = false;
            spinBtn.disabled = false;
            spinBtn.textContent = 'JUGAR AHORA';
            showToast((resp && resp.message) || 'No se pudo jugar.', true);
            return;
          }

          var finalReels = Array.isArray(resp.reels) ? resp.reels : [pool[0], pool[0], pool[0]];
          var delays = [650, 1100, 1550];
          await Promise.all(delays.map(function (ms, idx) {
            return new Promise(function (resolve) {
              setTimeout(function () {
                clearInterval(timers[idx]);
                if (reels[idx]) {
                  reels[idx].innerHTML = renderErpSlotCellHtml(finalReels[idx]);
                  reels[idx].style.borderColor = resp.won ? '#16a34a' : '';
                }
                resolve();
              }, ms);
            });
          }));

          spinning = false;
          spinBtn.disabled = false;
          spinBtn.textContent = 'JUGAR AHORA';

          if (resBox) {
            resBox.hidden = false;
            if (resp.won && resp.codigoRecord) {
              resBox.style.borderColor = '#16a34a';
              resBox.style.background = 'rgba(22,163,74,0.12)';
              resBox.innerHTML =
                '<div style="font-size:1.1rem;font-weight:900;color:#15803d;">¡GANASTE: ' + esc(resp.codigoRecord.premioNombre) + '!</div>' +
                '<div style="display:inline-block;margin-top:0.55rem;padding:0.45rem 1.25rem;border-radius:10px;border:2px dashed #b47b09;background:#ffffff;color:#111827;font-family:monospace;font-size:1.5rem;font-weight:900;letter-spacing:0.08em;">' + esc(resp.codigoRecord.codigo) + '</div>' +
                '<div style="margin-top:0.45rem;font-size:0.84rem;color:var(--text-muted);">Presentá este código en Caja para aplicarlo en tu compra.</div>';
            } else {
              resBox.style.borderColor = 'var(--border-subtle)';
              resBox.style.background = 'var(--bg-elevated)';
              resBox.innerHTML = '<strong style="font-size:1.05rem;">Siga Participando</strong>';
            }
          }
        });
      }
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindJuegosMenuCards);
  } else {
    bindJuegosMenuCards();
  }
})();
