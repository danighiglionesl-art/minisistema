/* ==========================================================================
   MÓDULO "ALERTAhater" — MINISISTEMA · MEGA SISTEMAS
   Gestión integral de www.alertahater.com.ar desde el Administrador General.
   Respeta estrictamente:
   - Paleta MiniSistema (#112D3A / #56D7A1)
   - Tarjetas uniformes (.modules-grid / .module-card) sin badges ni descripciones
   - Cero alert/confirm/prompt nativos del navegador
   ========================================================================== */
(function () {
  'use strict';

  var SUBMODULES = [
    { key: 'panel', label: 'Panel y Estadísticas', icon: '<line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line>' },
    { key: 'moderacion', label: 'Reportes y Moderación', icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line>' },
    { key: 'perfiles', label: 'Perfiles Reportados', icon: '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>' },
    { key: 'evidencias', label: 'Evidencias Privadas', icon: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>' },
    { key: 'rectificaciones', label: 'Rectificaciones', icon: '<polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path>' },
    { key: 'usuarios', label: 'Usuarios y Moderadores', icon: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>' },
    { key: 'redes', label: 'Redes Sociales', icon: '<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>' },
    { key: 'categorias', label: 'Categorías de Conductas', icon: '<line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line>' },
    { key: 'planes', label: 'Planes y Precios', icon: '<line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path>' },
    { key: 'cupones', label: 'Promociones y Cupones', icon: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line>' },
    { key: 'suscripciones', label: 'Suscripciones', icon: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>' },
    { key: 'pagos', label: 'Pagos y Facturación', icon: '<rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect><line x1="1" y1="10" x2="23" y2="10"></line>' },
    { key: 'notificaciones', label: 'Notificaciones', icon: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path>' },
    { key: 'contenidos', label: 'Contenidos y Legales', icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline>' },
    { key: 'parametros', label: 'Parámetros Generales', icon: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>' },
    { key: 'auditoria', label: 'Auditoría', icon: '<polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>' }
  ];

  var REPORT_STATUSES = [
    'borrador', 'recibido', 'en_revision', 'info_adicional_requerida',
    'evidencia_revisada', 'aprobado_publicacion', 'rechazado',
    'impugnado', 'en_rectificacion', 'archivado', 'retirado'
  ];

  var STATE = {
    view: 'menu',
    data: null,
    loading: false,
    filterStatus: '',
    searchText: ''
  };

  var fmtArs = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 2
  });

  function fmtCents(c) {
    return fmtArs.format((Number(c) || 0) / 100);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtDate(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('es-AR');
    } catch (_e) {
      return String(iso);
    }
  }

  function isAllowed() {
    if (typeof window.__MS_HAS_MODULE_ACCESS__ === 'function') {
      return Boolean(window.__MS_HAS_MODULE_ACCESS__('mega_sistemas', 'mega_sistemas:alertahater'));
    }
    var user = typeof window.__MS_GET_ACTIVE_USER__ === 'function' ? window.__MS_GET_ACTIVE_USER__() : null;
    return Boolean(user && String(user.username || '').toLowerCase() === 'danielg');
  }

  function getApiUrl(qs) {
    var boot = window.__ERP_TENANT_BOOT__;
    var base =
      boot && !boot.isBase && boot.optionType === 2 && boot.slug
        ? '/' + encodeURIComponent(boot.slug) + '/api/alertahater'
        : '/sistema/api/alertahater';
    return qs ? base + '?' + qs : base;
  }

  async function apiCall(method, payload, qs) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (payload) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(payload);
    }
    var res = await fetch(getApiUrl(qs), opts);
    var json = await res.json().catch(function () { return { ok: false, message: 'Respuesta inválida.' }; });
    if (!res.ok || !json.ok) {
      throw new Error(json.message || 'Error en la operación.');
    }
    return json;
  }

  function ensureStyles() {
    if (document.getElementById('ms-ah-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-ah-styles';
    st.textContent =
      '.ah-kpi-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin-bottom:18px;}' +
      '.ah-kpi{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px 16px;border-top:3px solid #112D3A;}' +
      '.ah-kpi-lbl{font-size:12px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:.03em;}' +
      '.ah-kpi-val{font-size:22px;font-weight:800;color:#112D3A;margin-top:6px;}' +
      '.ah-card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:16px;margin-bottom:16px;}' +
      '.ah-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;}' +
      '.ah-input,.ah-select,.ah-btn{height:38px;border-radius:8px;font-size:13px;box-sizing:border-box;}' +
      '.ah-input,.ah-select{padding:0 12px;border:1px solid #cbd5e1;background:#f4f8fa;color:#112D3A;}' +
      '.ah-input:focus,.ah-select:focus{background:#ffffff;border-color:#56D7A1;outline:none;}' +
      '.ah-btn{padding:0 14px;border:1px solid #112D3A;background:#112D3A;color:#fff;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:110px;}' +
      '.ah-btn:hover{opacity:.92;}' +
      '.ah-btn-mint{background:#56D7A1;border-color:#56D7A1;color:#112D3A;}' +
      '.ah-btn-ghost{background:#1b4457;border-color:#112D3A;color:#fff;}' +
      '.ah-table-wrap{overflow-x:auto;}' +
      '.ah-table{width:100%;border-collapse:collapse;font-size:13px;}' +
      '.ah-table th{background:#112D3A;color:#fff;text-align:left;padding:10px 12px;font-weight:700;white-space:nowrap;}' +
      '.ah-table td{padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#1e293b;vertical-align:top;}' +
      '.ah-modal-backdrop{position:fixed;inset:0;background:rgba(17,45,58,.62);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px;}' +
      '.ah-modal{background:#fff;border-radius:14px;width:100%;max-width:640px;max-height:88vh;overflow-y:auto;border:2px solid #56D7A1;box-shadow:0 20px 50px rgba(0,0,0,.25);}' +
      '.ah-modal-head{background:#112D3A;color:#fff;padding:14px 18px;display:flex;align-items:center;justify-content:space-between;}' +
      '.ah-modal-body{padding:18px;display:flex;flex-direction:column;gap:12px;}' +
      '.ah-modal-foot{padding:12px 18px;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:10px;}' +
      '.ah-field label{display:block;font-size:12px;font-weight:700;color:#112D3A;margin-bottom:4px;}' +
      '.ah-field input,.ah-field select,.ah-field textarea{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:13px;color:#112D3A;}' +
      '.ah-toast{position:fixed;bottom:20px;right:20px;background:#112D3A;color:#fff;border-left:4px solid #56D7A1;padding:12px 16px;border-radius:10px;font-size:13px;font-weight:600;z-index:10000;box-shadow:0 10px 30px rgba(0,0,0,.2);}';
    document.head.appendChild(st);
  }

  function showToast(msg, isError) {
    var existing = document.getElementById('ms-ah-toast');
    if (existing) existing.remove();
    var el = document.createElement('div');
    el.id = 'ms-ah-toast';
    el.className = 'ah-toast';
    if (isError) el.style.borderLeftColor = '#ef4444';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.remove(); }, 3600);
  }

  function openBrandedModal(title, bodyHtml, onSubmit) {
    var old = document.getElementById('ms-ah-modal');
    if (old) old.remove();
    var wrap = document.createElement('div');
    wrap.id = 'ms-ah-modal';
    wrap.className = 'ah-modal-backdrop';
    wrap.innerHTML =
      '<div class="ah-modal" role="dialog" aria-modal="true">' +
        '<div class="ah-modal-head">' +
          '<strong style="font-size:15px;">MiniSistema · ALERTAhater — ' + esc(title) + '</strong>' +
          '<button type="button" class="ah-btn ah-btn-ghost" data-close style="min-width:36px;height:32px;padding:0 10px;">✕</button>' +
        '</div>' +
        '<form id="ms-ah-modal-form">' +
          '<div class="ah-modal-body">' + bodyHtml + '</div>' +
          '<div class="ah-modal-foot">' +
            '<button type="button" class="ah-btn ah-btn-ghost" data-close>Cancelar</button>' +
            '<button type="submit" class="ah-btn ah-btn-mint">Guardar</button>' +
          '</div>' +
        '</form>' +
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelectorAll('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () { wrap.remove(); });
    });
    var form = wrap.querySelector('#ms-ah-modal-form');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      try {
        await onSubmit(new FormData(form), wrap);
        wrap.remove();
      } catch (err) {
        showToast(err.message || 'Error al guardar.', true);
      }
    });
  }

  function hideAllErpSections() {
    document.querySelectorAll('.erp-main > .erp-section, section.erp-section').forEach(function (s) {
      s.hidden = true;
    });
  }

  function ensureSections() {
    var erpMain = document.querySelector('.erp-main');
    if (!erpMain) return {};
    var secMenu = document.getElementById('sec-menu-alertahater');
    if (!secMenu) {
      secMenu = document.createElement('section');
      secMenu.id = 'sec-menu-alertahater';
      secMenu.className = 'erp-section';
      secMenu.hidden = true;
      secMenu.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.75rem;">' +
          '<div style="display:flex;align-items:center;gap:.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ms-ah-back-mega">← Volver a Mega Sistemas</button>' +
            '<span class="module-breadcrumb">Mega Sistemas · <strong>ALERTAhater</strong></span>' +
          '</div>' +
        '</div>' +
        '<div class="modules-grid" id="ms-ah-submodules-grid"></div>';
      erpMain.appendChild(secMenu);
      secMenu.querySelector('#ms-ah-back-mega').addEventListener('click', function () {
        if (typeof window.__MS_MEGASISTEMAS_OPEN__ === 'function') {
          window.__MS_MEGASISTEMAS_OPEN__();
        }
      });
    }

    var secDetail = document.getElementById('sec-alertahater-detail');
    if (!secDetail) {
      secDetail = document.createElement('section');
      secDetail.id = 'sec-alertahater-detail';
      secDetail.className = 'erp-section';
      secDetail.hidden = true;
      secDetail.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.75rem;">' +
          '<div style="display:flex;align-items:center;gap:.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ms-ah-back-menu">← Volver a ALERTAhater</button>' +
            '<span class="module-breadcrumb" id="ms-ah-detail-bc">ALERTAhater</span>' +
          '</div>' +
          '<button type="button" class="ah-btn ah-btn-mint" id="ms-ah-refresh-btn">Actualizar</button>' +
        '</div>' +
        '<div id="ms-ah-detail-body"></div>';
      erpMain.appendChild(secDetail);
      secDetail.querySelector('#ms-ah-back-menu').addEventListener('click', function () {
        openAlertaHater('menu');
      });
      secDetail.querySelector('#ms-ah-refresh-btn').addEventListener('click', function () {
        loadDataAndRender(STATE.view);
      });
    }

    return { secMenu: secMenu, secDetail: secDetail };
  }

  function renderMenuGrid() {
    var grid = document.getElementById('ms-ah-submodules-grid');
    if (!grid) return;
    grid.innerHTML = SUBMODULES.map(function (m) {
      return (
        '<article class="module-card" role="button" tabindex="0" data-ah-sub="' + esc(m.key) + '">' +
          '<div class="module-icon" aria-hidden="true">' +
            '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
              m.icon +
            '</svg>' +
          '</div>' +
          '<h3>' + esc(m.label) + '</h3>' +
        '</article>'
      );
    }).join('');
    grid.querySelectorAll('.module-card[data-ah-sub]').forEach(function (card) {
      var key = card.getAttribute('data-ah-sub');
      card.addEventListener('click', function () { openAlertaHater(key); });
      card.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openAlertaHater(key); }
      });
    });
  }

  async function loadDataAndRender(viewKey) {
    STATE.loading = true;
    var body = document.getElementById('ms-ah-detail-body');
    if (body) body.innerHTML = '<div class="ah-card">Cargando información de ALERTAhater...</div>';
    try {
      STATE.data = await apiCall('GET', null, 'mode=dashboard');
      STATE.loading = false;
      renderDetailView(viewKey);
    } catch (err) {
      STATE.loading = false;
      if (body) body.innerHTML = '<div class="ah-card" style="color:#b91c1c;">' + esc(err.message) + '</div>';
    }
  }

  function renderDetailView(viewKey) {
    var body = document.getElementById('ms-ah-detail-body');
    if (!body || !STATE.data) return;
    var d = STATE.data;
    var s = d.stats || {};

    if (viewKey === 'panel') {
      body.innerHTML =
        '<div class="ah-kpi-grid">' +
          kpi('Usuarios registrados', s.usersTotal) +
          kpi('Suscriptores activos', s.activeSubscribers) +
          kpi('Consultas gratuitas', s.freeQueriesCount) +
          kpi('Consultas pagas', s.paidQueriesCount) +
          kpi('Ingresos por consultas', fmtCents(s.singleQueryRevenueCents)) +
          kpi('Ingresos suscripciones', fmtCents(s.subscriptionRevenueCents)) +
          kpi('MRR estimado', fmtCents(s.mrrCents)) +
          kpi('Reportes pendientes', s.reportsPending) +
          kpi('Reportes aprobados', s.reportsApproved) +
          kpi('Reportes rechazados', s.reportsRejected) +
          kpi('Tiempo prom. moderación', (s.avgModerationHours || 0) + ' hs') +
          kpi('Rectificaciones abiertas', s.rectificationsOpen) +
          kpi('Conversión a pago', (s.conversionPct || 0) + '%') +
          kpi('Cancelaciones', s.cancelledSubscriptions) +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;">' +
          '<div class="ah-card"><h4 style="margin:0 0 10px;color:#112D3A;">Redes con mayor actividad</h4>' +
            renderPairsTable(s.topPlatforms || [], 'Plataforma', 'Reportes') +
          '</div>' +
          '<div class="ah-card"><h4 style="margin:0 0 10px;color:#112D3A;">Categorías más reportadas</h4>' +
            renderPairsTable(s.topCategories || [], 'Categoría', 'Reportes') +
          '</div>' +
        '</div>';
      return;
    }

    if (viewKey === 'moderacion') {
      var list = (d.reports || []).filter(function (r) {
        return !STATE.filterStatus || r.status === STATE.filterStatus;
      });
      body.innerHTML =
        '<div class="ah-card">' +
          '<div class="ah-toolbar">' +
            '<select class="ah-select" id="ah-rep-filter">' +
              '<option value="">Todos los estados (' + (d.reports || []).length + ')</option>' +
              REPORT_STATUSES.map(function (st) {
                return '<option value="' + st + '"' + (STATE.filterStatus === st ? ' selected' : '') + '>' + st + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
            '<th>Código</th><th>Perfil / Red</th><th>Categoría</th><th>Estado</th><th>Evidencias</th><th>Acciones</th>' +
          '</tr></thead><tbody>' +
          (list.length ? list.map(function (r) {
            var p = r.profile || {};
            var plat = p.platform || {};
            var cat = r.category || {};
            var evs = r.evidences || [];
            return '<tr>' +
              '<td><strong>' + esc(r.report_code) + '</strong><br><small>' + esc(r.incident_date) + '</small></td>' +
              '<td>' + esc(p.normalized_handle || r.reported_handle_input) + '<br><small>' + esc(plat.name || '') + '</small></td>' +
              '<td>' + esc(cat.name || '') + '</td>' +
              '<td><strong>' + esc(r.status) + '</strong></td>' +
              '<td>' + evs.length + ' archivo(s)</td>' +
              '<td style="display:flex;gap:6px;flex-wrap:wrap;">' +
                '<button type="button" class="ah-btn" data-mod-rep="' + esc(r.id) + '">Moderar</button>' +
                '<button type="button" class="ah-btn ah-btn-ghost" data-ai-rep="' + esc(r.id) + '">Asistencia IA</button>' +
              '</td></tr>';
          }).join('') : '<tr><td colspan="6">Sin reportes para el filtro seleccionado.</td></tr>') +
          '</tbody></table></div></div>';

      body.querySelector('#ah-rep-filter').addEventListener('change', function (e) {
        STATE.filterStatus = e.target.value;
        renderDetailView('moderacion');
      });
      body.querySelectorAll('[data-mod-rep]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rep = (d.reports || []).find(function (x) { return x.id === btn.getAttribute('data-mod-rep'); });
          if (rep) openModerateModal(rep);
        });
      });
      body.querySelectorAll('[data-ai-rep]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          btn.disabled = true;
          btn.textContent = 'Analizando...';
          try {
            var res = await apiCall('POST', { action: 'run_ai_assist', reportId: btn.getAttribute('data-ai-rep') });
            showToast('Análisis orientativo IA generado.');
            await loadDataAndRender('moderacion');
            if (res.analysis) {
              var rep = (STATE.data.reports || []).find(function (x) { return x.id === btn.getAttribute('data-ai-rep'); });
              if (rep) openModerateModal(rep);
            }
          } catch (err) {
            showToast(err.message, true);
            btn.disabled = false;
            btn.textContent = 'Asistencia IA';
          }
        });
      });
      return;
    }

    if (viewKey === 'perfiles') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Usuario normalizado</th><th>Plataforma</th><th>Incidentes publicables</th><th>Rectificaciones activas</th><th>Suspensión preventiva</th><th>Actualización</th>' +
        '</tr></thead><tbody>' +
        (d.profiles || []).map(function (p) {
          return '<tr><td><strong>' + esc(p.normalized_handle) + '</strong></td>' +
            '<td>' + esc((p.platform && p.platform.name) || '') + '</td>' +
            '<td>' + esc(p.published_incidents_count) + '</td>' +
            '<td>' + esc(p.active_rectifications_count) + '</td>' +
            '<td>' + (p.has_preventive_suspension ? 'Sí' : 'No') + '</td>' +
            '<td>' + esc(fmtDate(p.last_updated_at)) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      return;
    }

    if (viewKey === 'evidencias') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Tipo</th><th>Archivo / Enlace</th><th>SHA-256</th><th>Fecha</th><th>Acceso autorizado</th>' +
        '</tr></thead><tbody>' +
        (d.evidences || []).map(function (ev) {
          return '<tr><td>' + esc(ev.evidence_type) + '</td>' +
            '<td>' + esc(ev.original_filename || ev.external_url || '-') + '</td>' +
            '<td><code>' + esc((ev.sha256_hash || '').slice(0, 16)) + '…</code></td>' +
            '<td>' + esc(fmtDate(ev.created_at)) + '</td>' +
            '<td><button type="button" class="ah-btn" data-open-ev="' + esc(ev.id) + '">Ver original</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-open-ev]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          try {
            var res = await apiCall('GET', null, 'mode=evidence_url&evidenceId=' + encodeURIComponent(btn.getAttribute('data-open-ev')));
            window.open(res.signedUrl, '_blank', 'noopener,noreferrer');
          } catch (err) { showToast(err.message, true); }
        });
      });
      return;
    }

    if (viewKey === 'rectificaciones') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Código</th><th>Perfil</th><th>Tipo</th><th>Solicitante</th><th>Estado</th><th>Vence (Ley 25.326)</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.rectifications || []).map(function (r) {
          var prof = r.profile || {};
          return '<tr><td><strong>' + esc(r.request_code) + '</strong></td>' +
            '<td>' + esc(prof.normalized_handle || '') + ' (' + esc((prof.platform && prof.platform.name) || '') + ')</td>' +
            '<td>' + esc(r.request_type) + '</td>' +
            '<td>' + esc(r.requester_name) + '<br><small>' + esc(r.requester_email) + '</small></td>' +
            '<td>' + esc(r.status) + '</td>' +
            '<td>' + esc(fmtDate(r.due_at)) + '</td>' +
            '<td><button type="button" class="ah-btn" data-rect-id="' + esc(r.id) + '">Gestionar</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-rect-id]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rec = (d.rectifications || []).find(function (x) { return x.id === btn.getAttribute('data-rect-id'); });
          if (rec) openRectificationModal(rec);
        });
      });
      return;
    }

    if (viewKey === 'usuarios') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Nombre</th><th>Correo</th><th>Rol</th><th>Estado</th><th>2FA</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.users || []).map(function (u) {
          return '<tr><td>' + esc(u.full_name) + '</td><td>' + esc(u.email) + '</td>' +
            '<td><strong>' + esc(u.role) + '</strong></td><td>' + esc(u.status) + '</td>' +
            '<td>' + (u.totp_enabled ? 'Activo' : 'Pendiente') + '</td>' +
            '<td><button type="button" class="ah-btn" data-edit-user="' + esc(u.id) + '">Editar</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-edit-user]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var u = (d.users || []).find(function (x) { return x.id === btn.getAttribute('data-edit-user'); });
          if (!u) return;
          openBrandedModal('Editar usuario',
            '<div class="ah-field"><label>Rol</label><select name="role">' +
              ['user', 'subscriber', 'business', 'moderator', 'admin'].map(function (r) {
                return '<option value="' + r + '"' + (u.role === r ? ' selected' : '') + '>' + r + '</option>';
              }).join('') +
            '</select></div>' +
            '<div class="ah-field"><label>Estado</label><select name="status">' +
              ['active', 'suspended', 'disabled'].map(function (st) {
                return '<option value="' + st + '"' + (u.status === st ? ' selected' : '') + '>' + st + '</option>';
              }).join('') +
            '</select></div>',
            async function (fd) {
              await apiCall('POST', { action: 'update_user', userId: u.id, role: fd.get('role'), status: fd.get('status') });
              showToast('Usuario actualizado.');
              loadDataAndRender('usuarios');
            }
          );
        });
      });
      return;
    }

    if (viewKey === 'redes') {
      body.innerHTML =
        '<div class="ah-card">' +
          '<div class="ah-toolbar"><button type="button" class="ah-btn ah-btn-mint" id="ah-new-plat">+ Nueva red social</button></div>' +
          '<div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
            '<th>Orden</th><th>Nombre</th><th>Slug</th><th>Prefijo</th><th>Mensajería privada</th><th>Estado</th><th>Acción</th>' +
          '</tr></thead><tbody>' +
          (d.platforms || []).map(function (p) {
            return '<tr><td>' + esc(p.sort_order) + '</td><td><strong>' + esc(p.name) + '</strong></td><td>' + esc(p.slug) + '</td>' +
              '<td>' + esc(p.handle_prefix) + '</td><td>' + (p.is_private_messaging ? 'Sí' : 'No') + '</td>' +
              '<td>' + (p.is_active ? 'Activa' : 'Inactiva') + '</td>' +
              '<td><button type="button" class="ah-btn" data-edit-plat="' + esc(p.id) + '">Editar</button></td></tr>';
          }).join('') +
          '</tbody></table></div></div>';
      body.querySelector('#ah-new-plat').addEventListener('click', function () { openPlatformModal(null); });
      body.querySelectorAll('[data-edit-plat]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var p = (d.platforms || []).find(function (x) { return x.id === btn.getAttribute('data-edit-plat'); });
          openPlatformModal(p);
        });
      });
      return;
    }

    if (viewKey === 'categorias') {
      body.innerHTML =
        '<div class="ah-card">' +
          '<div class="ah-toolbar"><button type="button" class="ah-btn ah-btn-mint" id="ah-new-cat">+ Nueva categoría</button></div>' +
          '<div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
            '<th>Orden</th><th>Categoría</th><th>Prioridad interna</th><th>Estado</th><th>Acción</th>' +
          '</tr></thead><tbody>' +
          (d.categories || []).map(function (c) {
            return '<tr><td>' + esc(c.sort_order) + '</td><td><strong>' + esc(c.name) + '</strong></td><td>' + esc(c.severity_weight) + '/5</td>' +
              '<td>' + (c.is_active ? 'Activa' : 'Inactiva') + '</td>' +
              '<td><button type="button" class="ah-btn" data-edit-cat="' + esc(c.id) + '">Editar</button></td></tr>';
          }).join('') +
          '</tbody></table></div></div>';
      body.querySelector('#ah-new-cat').addEventListener('click', function () { openCategoryModal(null); });
      body.querySelectorAll('[data-edit-cat]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var c = (d.categories || []).find(function (x) { return x.id === btn.getAttribute('data-edit-cat'); });
          openCategoryModal(c);
        });
      });
      return;
    }

    if (viewKey === 'planes') {
      body.innerHTML =
        '<div class="ah-card">' +
          '<div class="ah-toolbar"><button type="button" class="ah-btn ah-btn-mint" id="ah-new-plan">+ Nuevo plan comercial</button></div>' +
          '<div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
            '<th>Mod.</th><th>Plan</th><th>Precio</th><th>Cupo</th><th>Vigencia</th><th>PDF</th><th>Estado</th><th>Acción</th>' +
          '</tr></thead><tbody>' +
          (d.plans || []).map(function (pl) {
            return '<tr><td><strong>' + esc(pl.modality) + '</strong></td><td>' + esc(pl.name) + '</td>' +
              '<td>' + esc(fmtCents(pl.price_cents)) + ' ' + esc(pl.currency) + '</td>' +
              '<td>' + (pl.queries_included === null ? 'Ilimitado' : esc(pl.queries_included)) + '</td>' +
              '<td>' + esc(pl.access_validity_days) + ' días</td>' +
              '<td>' + (pl.allow_pdf_download ? 'Sí' : 'No') + '</td>' +
              '<td>' + (pl.is_active ? 'Activo' : 'Inactivo') + '</td>' +
              '<td><button type="button" class="ah-btn" data-edit-plan="' + esc(pl.id) + '">Editar</button></td></tr>';
          }).join('') +
          '</tbody></table></div></div>';
      body.querySelector('#ah-new-plan').addEventListener('click', function () { openPlanModal(null); });
      body.querySelectorAll('[data-edit-plan]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pl = (d.plans || []).find(function (x) { return x.id === btn.getAttribute('data-edit-plan'); });
          openPlanModal(pl);
        });
      });
      return;
    }

    if (viewKey === 'cupones') {
      body.innerHTML =
        '<div class="ah-card">' +
          '<div class="ah-toolbar"><button type="button" class="ah-btn ah-btn-mint" id="ah-new-coupon">+ Nuevo cupón</button></div>' +
          '<div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
            '<th>Código</th><th>Descuento</th><th>Usos</th><th>Estado</th>' +
          '</tr></thead><tbody>' +
          (d.coupons || []).map(function (c) {
            return '<tr><td><strong>' + esc(c.code) + '</strong></td>' +
              '<td>' + (c.discount_type === 'percent' ? c.discount_value + '%' : fmtCents(c.discount_value)) + '</td>' +
              '<td>' + esc(c.uses_count) + ' / ' + esc(c.max_uses || '∞') + '</td>' +
              '<td>' + (c.is_active ? 'Activo' : 'Inactivo') + '</td></tr>';
          }).join('') +
          '</tbody></table></div></div>';
      body.querySelector('#ah-new-coupon').addEventListener('click', function () {
        openBrandedModal('Nuevo cupón promocional',
          '<div class="ah-field"><label>Código</label><input name="code" required placeholder="LANZAMIENTO20"></div>' +
          '<div class="ah-field"><label>Tipo</label><select name="discount_type"><option value="percent">Porcentaje (%)</option><option value="fixed_cents">Monto fijo (centavos)</option></select></div>' +
          '<div class="ah-field"><label>Valor</label><input name="discount_value" type="number" required value="15"></div>' +
          '<div class="ah-field"><label>Usos máximos (opcional)</label><input name="max_uses" type="number"></div>',
          async function (fd) {
            await apiCall('POST', {
              action: 'save_coupon',
              code: fd.get('code'),
              discount_type: fd.get('discount_type'),
              discount_value: Number(fd.get('discount_value')),
              max_uses: fd.get('max_uses') ? Number(fd.get('max_uses')) : null,
              is_active: true
            });
            showToast('Cupón creado.');
            loadDataAndRender('cupones');
          }
        );
      });
      return;
    }

    if (viewKey === 'suscripciones') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Usuario</th><th>Plan</th><th>Estado</th><th>Consumo</th><th>Vencimiento</th>' +
        '</tr></thead><tbody>' +
        (d.subscriptions || []).map(function (sub) {
          return '<tr><td>' + esc((sub.user && sub.user.email) || sub.user_id) + '</td>' +
            '<td>' + esc((sub.plan && sub.plan.name) || '') + '</td>' +
            '<td><strong>' + esc(sub.status) + '</strong></td>' +
            '<td>' + esc(sub.queries_used) + ' / ' + (sub.queries_quota === null ? 'Ilimitado' : esc(sub.queries_quota)) + '</td>' +
            '<td>' + esc(fmtDate(sub.current_period_end)) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      return;
    }

    if (viewKey === 'pagos') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Código</th><th>Usuario</th><th>Concepto</th><th>Importe</th><th>Estado</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.payments || []).map(function (p) {
          return '<tr><td><strong>' + esc(p.payment_code) + '</strong></td>' +
            '<td>' + esc((p.user && p.user.email) || p.user_id) + '</td>' +
            '<td>' + esc((p.plan && p.plan.name) || p.payment_kind) + '</td>' +
            '<td>' + esc(fmtCents(p.total_cents)) + '</td>' +
            '<td>' + esc(p.status) + '</td>' +
            '<td>' + (p.status === 'approved' ? '<button type="button" class="ah-btn ah-btn-ghost" data-refund="' + esc(p.id) + '">Reembolsar</button>' : '-') + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-refund]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          openBrandedModal('Confirmar reembolso',
            '<p style="margin:0;color:#112D3A;">¿Confirmás registrar el reembolso completo de esta operación?</p>',
            async function () {
              await apiCall('POST', { action: 'refund_payment', paymentId: btn.getAttribute('data-refund') });
              showToast('Reembolso registrado.');
              loadDataAndRender('pagos');
            }
          );
        });
      });
      return;
    }

    if (viewKey === 'notificaciones') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Código</th><th>Nombre</th><th>Canal</th><th>Asunto</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.templates || []).map(function (t) {
          return '<tr><td><code>' + esc(t.code) + '</code></td><td>' + esc(t.name) + '</td><td>' + esc(t.channel) + '</td><td>' + esc(t.subject_template) + '</td>' +
            '<td><button type="button" class="ah-btn" data-edit-tpl="' + esc(t.code) + '">Editar</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-edit-tpl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var t = (d.templates || []).find(function (x) { return x.code === btn.getAttribute('data-edit-tpl'); });
          if (!t) return;
          openBrandedModal('Editar plantilla',
            '<div class="ah-field"><label>Asunto</label><input name="subject_template" value="' + esc(t.subject_template) + '"></div>' +
            '<div class="ah-field"><label>Mensaje</label><textarea name="body_template" rows="5">' + esc(t.body_template) + '</textarea></div>',
            async function (fd) {
              await apiCall('POST', {
                action: 'save_template',
                code: t.code,
                name: t.name,
                channel: t.channel,
                subject_template: fd.get('subject_template'),
                body_template: fd.get('body_template'),
                is_active: true
              });
              showToast('Plantilla guardada.');
              loadDataAndRender('notificaciones');
            }
          );
        });
      });
      return;
    }

    if (viewKey === 'contenidos') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Slug</th><th>Título</th><th>Categoría</th><th>Actualización</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.cmsPages || []).map(function (pg) {
          return '<tr><td><code>' + esc(pg.slug) + '</code></td><td><strong>' + esc(pg.title) + '</strong></td><td>' + esc(pg.category) + '</td><td>' + esc(fmtDate(pg.updated_at)) + '</td>' +
            '<td><button type="button" class="ah-btn" data-edit-cms="' + esc(pg.slug) + '">Editar</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-edit-cms]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pg = (d.cmsPages || []).find(function (x) { return x.slug === btn.getAttribute('data-edit-cms'); });
          if (!pg) return;
          openBrandedModal('Editar contenido',
            '<div class="ah-field"><label>Título</label><input name="title" value="' + esc(pg.title) + '"></div>' +
            '<div class="ah-field"><label>Contenido (Markdown)</label><textarea name="body_markdown" rows="10">' + esc(pg.body_markdown) + '</textarea></div>',
            async function (fd) {
              await apiCall('POST', {
                action: 'save_cms_page',
                slug: pg.slug,
                title: fd.get('title'),
                category: pg.category,
                body_markdown: fd.get('body_markdown'),
                is_published: true
              });
              showToast('Contenido legal actualizado.');
              loadDataAndRender('contenidos');
            }
          );
        });
      });
      return;
    }

    if (viewKey === 'parametros') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Parámetro</th><th>Descripción</th><th>Valor JSON</th><th>Acción</th>' +
        '</tr></thead><tbody>' +
        (d.settings || []).map(function (st) {
          return '<tr><td><code>' + esc(st.key) + '</code></td><td>' + esc(st.description) + '</td>' +
            '<td><code>' + esc(JSON.stringify(st.value_json)) + '</code></td>' +
            '<td><button type="button" class="ah-btn" data-edit-set="' + esc(st.key) + '">Editar</button></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
      body.querySelectorAll('[data-edit-set]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var st = (d.settings || []).find(function (x) { return x.key === btn.getAttribute('data-edit-set'); });
          if (!st) return;
          openBrandedModal('Editar parámetro: ' + st.key,
            '<div class="ah-field"><label>JSON de configuración</label><textarea name="value_json" rows="6">' + esc(JSON.stringify(st.value_json, null, 2)) + '</textarea></div>',
            async function (fd) {
              await apiCall('POST', {
                action: 'save_setting',
                key: st.key,
                description: st.description,
                value_json: JSON.parse(String(fd.get('value_json') || '{}'))
              });
              showToast('Parámetro actualizado.');
              loadDataAndRender('parametros');
            }
          );
        });
      });
      return;
    }

    if (viewKey === 'auditoria') {
      body.innerHTML =
        '<div class="ah-card"><div class="ah-table-wrap"><table class="ah-table"><thead><tr>' +
          '<th>Fecha</th><th>Actor</th><th>Origen</th><th>Acción</th><th>Entidad</th>' +
        '</tr></thead><tbody>' +
        (d.auditLogs || []).map(function (a) {
          return '<tr><td>' + esc(fmtDate(a.created_at)) + '</td><td>' + esc(a.actor_id) + '</td><td>' + esc(a.actor_source) + '</td><td><strong>' + esc(a.action) + '</strong></td><td>' + esc(a.entity_type) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
    }
  }

  function openModerateModal(rep) {
    var aiLatest = Array.isArray(rep.ai) && rep.ai.length ? rep.ai[0] : null;
    var aiHtml = aiLatest
      ? '<div style="background:#f0fdf4;border:1px solid #56D7A1;border-radius:8px;padding:10px;font-size:12px;">' +
          '<strong>Asistencia IA (orientativa, no vinculante):</strong><br>' +
          'Categoría sugerida: <code>' + esc(aiLatest.suggested_category_slug || '-') + '</code> · Menor en riesgo: ' + (aiLatest.minor_risk_detected ? 'SÍ' : 'No') + '<br>' +
          'Resumen sugerido: ' + esc(aiLatest.objective_summary || '-') +
        '</div>'
      : '';
    openBrandedModal('Moderar ' + rep.report_code,
      '<div style="font-size:13px;background:#f8fafc;padding:10px;border-radius:8px;border:1px solid #e2e8f0;">' +
        '<strong>Descripción del denunciante:</strong><br>' + esc(rep.reporter_description) +
      '</div>' + aiHtml +
      '<div class="ah-field"><label>Nuevo estado</label><select name="status">' +
        REPORT_STATUSES.map(function (st) {
          return '<option value="' + st + '"' + (rep.status === st ? ' selected' : '') + '>' + st + '</option>';
        }).join('') +
      '</select></div>' +
      '<div class="ah-field"><label>Resumen objetivo publicable (obligatorio si se aprueba)</label><textarea name="publishedSummary" rows="3">' + esc(rep.published_summary || (aiLatest && aiLatest.objective_summary) || '') + '</textarea></div>' +
      '<div class="ah-field"><label>Pedido de información adicional (opcional)</label><textarea name="additionalInfoRequest" rows="2">' + esc(rep.additional_info_request || '') + '</textarea></div>' +
      '<div class="ah-field"><label>Fundamento de la decisión (obligatorio)</label><textarea name="rationale" rows="3" required placeholder="Registrar motivo técnico y evidencia evaluada"></textarea></div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="preventiveSuspension"' + (rep.preventive_suspension ? ' checked' : '') + '> Aplicar suspensión preventiva</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="involvesMinor"' + (rep.involves_minor_flag ? ' checked' : '') + '> Involucra menor de edad (rechaza automáticamente)</label>',
      async function (fd) {
        await apiCall('POST', {
          action: 'moderate_report',
          reportId: rep.id,
          status: fd.get('status'),
          publishedSummary: fd.get('publishedSummary'),
          additionalInfoRequest: fd.get('additionalInfoRequest'),
          rationale: fd.get('rationale'),
          preventiveSuspension: fd.get('preventiveSuspension') === 'on',
          involvesMinor: fd.get('involvesMinor') === 'on'
        });
        showToast('Moderación aplicada.');
        loadDataAndRender('moderacion');
      }
    );
  }

  function openRectificationModal(rec) {
    openBrandedModal('Rectificación ' + rec.request_code,
      '<div style="font-size:13px;background:#f8fafc;padding:10px;border-radius:8px;border:1px solid #e2e8f0;">' +
        '<strong>Código de verificación de titularidad:</strong> <code>' + esc(rec.ownership_code || '-') + '</code><br>' +
        '<strong>Presentación del titular:</strong><br>' + esc(rec.statement_text) +
      '</div>' +
      '<div class="ah-field"><label>Estado</label><select name="status">' +
        ['recibida', 'verificando_titularidad', 'en_revision', 'resuelta_procedente', 'resuelta_parcial', 'rechazada'].map(function (st) {
          return '<option value="' + st + '"' + (rec.status === st ? ' selected' : '') + '>' + st + '</option>';
        }).join('') +
      '</select></div>' +
      '<div class="ah-field"><label>Texto de réplica pública aprobada (opcional)</label><textarea name="publicReplyText" rows="3">' + esc(rec.public_reply_text || '') + '</textarea></div>' +
      '<div class="ah-field"><label>Fundamento de resolución</label><textarea name="rationale" rows="3">' + esc(rec.resolution_rationale || '') + '</textarea></div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="verifyOwnership"' + (rec.ownership_verified_at ? ' checked' : '') + '> Titularidad acreditada</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="preventiveSuspension"' + (rec.preventive_suspension_applied ? ' checked' : '') + '> Suspensión preventiva activa</label>',
      async function (fd) {
        await apiCall('POST', {
          action: 'resolve_rectification',
          rectId: rec.id,
          status: fd.get('status'),
          publicReplyText: fd.get('publicReplyText'),
          rationale: fd.get('rationale'),
          verifyOwnership: fd.get('verifyOwnership') === 'on',
          preventiveSuspension: fd.get('preventiveSuspension') === 'on'
        });
        showToast('Rectificación guardada.');
        loadDataAndRender('rectificaciones');
      }
    );
  }

  function openPlatformModal(p) {
    openBrandedModal(p ? 'Editar red social' : 'Nueva red social',
      '<div class="ah-field"><label>Nombre</label><input name="name" required value="' + esc(p ? p.name : '') + '"></div>' +
      '<div class="ah-field"><label>Slug</label><input name="slug" required value="' + esc(p ? p.slug : '') + '"></div>' +
      '<div class="ah-field"><label>Prefijo (ej. @)</label><input name="handle_prefix" value="' + esc(p ? p.handle_prefix : '@') + '"></div>' +
      '<div class="ah-field"><label>Plantilla URL</label><input name="profile_url_template" value="' + esc(p ? (p.profile_url_template || '') : '') + '"></div>' +
      '<div class="ah-field"><label>Orden</label><input name="sort_order" type="number" value="' + esc(p ? p.sort_order : 100) + '"></div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="is_private_messaging"' + (p && p.is_private_messaging ? ' checked' : '') + '> Servicio de mensajería privada</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="is_active"' + (!p || p.is_active ? ' checked' : '') + '> Activa</label>',
      async function (fd) {
        await apiCall('POST', {
          action: 'save_platform',
          id: p ? p.id : null,
          name: fd.get('name'),
          slug: fd.get('slug'),
          handle_prefix: fd.get('handle_prefix'),
          profile_url_template: fd.get('profile_url_template'),
          sort_order: Number(fd.get('sort_order') || 100),
          is_private_messaging: fd.get('is_private_messaging') === 'on',
          is_active: fd.get('is_active') === 'on'
        });
        showToast('Red social guardada.');
        loadDataAndRender('redes');
      }
    );
  }

  function openCategoryModal(c) {
    openBrandedModal(c ? 'Editar categoría' : 'Nueva categoría',
      '<div class="ah-field"><label>Nombre</label><input name="name" required value="' + esc(c ? c.name : '') + '"></div>' +
      '<div class="ah-field"><label>Slug</label><input name="slug" required value="' + esc(c ? c.slug : '') + '"></div>' +
      '<div class="ah-field"><label>Descripción</label><textarea name="description" rows="2">' + esc(c ? c.description : '') + '</textarea></div>' +
      '<div class="ah-field"><label>Prioridad interna (1 a 5)</label><input name="severity_weight" type="number" min="1" max="5" value="' + esc(c ? c.severity_weight : 3) + '"></div>' +
      '<div class="ah-field"><label>Orden</label><input name="sort_order" type="number" value="' + esc(c ? c.sort_order : 100) + '"></div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="is_active"' + (!c || c.is_active ? ' checked' : '') + '> Activa</label>',
      async function (fd) {
        await apiCall('POST', {
          action: 'save_category',
          id: c ? c.id : null,
          name: fd.get('name'),
          slug: fd.get('slug'),
          description: fd.get('description'),
          severity_weight: Number(fd.get('severity_weight') || 3),
          sort_order: Number(fd.get('sort_order') || 100),
          is_active: fd.get('is_active') === 'on'
        });
        showToast('Categoría guardada.');
        loadDataAndRender('categorias');
      }
    );
  }

  function openPlanModal(pl) {
    openBrandedModal(pl ? 'Editar plan comercial' : 'Nuevo plan comercial',
      '<div class="ah-field"><label>Código único</label><input name="code" required value="' + esc(pl ? pl.code : '') + '"></div>' +
      '<div class="ah-field"><label>Modalidad</label><select name="modality">' +
        ['A', 'B', 'C', 'D', 'E', 'F'].map(function (m) {
          return '<option value="' + m + '"' + (pl && pl.modality === m ? ' selected' : '') + '>Modalidad ' + m + '</option>';
        }).join('') +
      '</select></div>' +
      '<div class="ah-field"><label>Nombre comercial</label><input name="name" required value="' + esc(pl ? pl.name : '') + '"></div>' +
      '<div class="ah-field"><label>Descripción</label><textarea name="description" rows="2">' + esc(pl ? pl.description : '') + '</textarea></div>' +
      '<div class="ah-field"><label>Precio (ARS)</label><input name="priceArs" type="number" step="0.01" value="' + esc(pl ? (pl.price_cents / 100) : 0) + '"></div>' +
      '<div class="ah-field"><label>Consultas incluidas (vacío = ilimitado)</label><input name="queries_included" type="number" value="' + esc(pl && pl.queries_included !== null ? pl.queries_included : '') + '"></div>' +
      '<div class="ah-field"><label>Vigencia de acceso (días)</label><input name="access_validity_days" type="number" value="' + esc(pl ? pl.access_validity_days : 30) + '"></div>' +
      '<div class="ah-field"><label>Impuestos (%)</label><input name="taxPct" type="number" step="0.01" value="' + esc(pl ? (pl.tax_rate_bps / 100) : 0) + '"></div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="allow_pdf_download"' + (pl && pl.allow_pdf_download ? ' checked' : '') + '> Permite descarga PDF</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="auto_renew"' + (pl && pl.auto_renew ? ' checked' : '') + '> Renovación automática</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="is_active"' + (!pl || pl.is_active ? ' checked' : '') + '> Activo</label>',
      async function (fd) {
        await apiCall('POST', {
          action: 'save_plan',
          id: pl ? pl.id : null,
          code: fd.get('code'),
          modality: fd.get('modality'),
          name: fd.get('name'),
          description: fd.get('description'),
          priceArs: Number(fd.get('priceArs') || 0),
          taxPct: Number(fd.get('taxPct') || 0),
          queries_included: fd.get('queries_included'),
          access_validity_days: Number(fd.get('access_validity_days') || 30),
          allow_pdf_download: fd.get('allow_pdf_download') === 'on',
          auto_renew: fd.get('auto_renew') === 'on',
          is_active: fd.get('is_active') === 'on',
          is_public: true
        });
        showToast('Plan actualizado.');
        loadDataAndRender('planes');
      }
    );
  }

  function kpi(label, value) {
    return '<div class="ah-kpi"><div class="ah-kpi-lbl">' + esc(label) + '</div><div class="ah-kpi-val">' + esc(value == null ? 0 : value) + '</div></div>';
  }

  function renderPairsTable(pairs, col1, col2) {
    if (!pairs.length) return '<div style="font-size:13px;color:#64748b;">Sin datos registrados aún.</div>';
    return '<table class="ah-table"><thead><tr><th>' + esc(col1) + '</th><th>' + esc(col2) + '</th></tr></thead><tbody>' +
      pairs.map(function (p) { return '<tr><td>' + esc(p[0]) + '</td><td><strong>' + esc(p[1]) + '</strong></td></tr>'; }).join('') +
      '</tbody></table>';
  }

  function closeToHome() {
    if (typeof window.__MS_MEGASISTEMAS_OPEN__ === 'function') {
      window.__MS_MEGASISTEMAS_OPEN__();
      return;
    }
    hideAllErpSections();
    var home = document.getElementById('sec-inicio');
    if (home) home.hidden = false;
    var backBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backBtn) backBtn.hidden = true;
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) topbarModInd.hidden = true;
  }

  function bindGlobalNavIntegration() {
    if (window.__MS_AH_NAV_BOUND__) return;
    window.__MS_AH_NAV_BOUND__ = true;

    document.addEventListener(
      'click',
      function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== 'function') return;

        var navEl = target.closest(
          '#topbar-home-btn, #btn-topbar-back-facturacion, [data-open-section], #ms-superadmin-home-card, #ms-megasistemas-home-card, #ms-doncontador-home-card, #ms-reikionline-home-card, #ms-bibliotecaroncedo-home-card, #ms-feriarte-home-card, #ms-appcadi-home-card, #ms-campodirecto-home-card, #ms-cv-home-card, #ms-personal-home-card, #ms-turnos-home-card, #ms-inmo-home-card, #ms-micontador-home-card, #ms-gestion-consultorios-home-card, #ms-gestion-web-home-card'
        );
        if (!navEl) return;

        var menuSec = document.getElementById('sec-menu-alertahater');
        var detailSec = document.getElementById('sec-alertahater-detail');
        var isAhActive = Boolean((menuSec && !menuSec.hidden) || (detailSec && !detailSec.hidden));

        if (navEl.id === 'btn-topbar-back-facturacion' && isAhActive) {
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') {
            ev.stopImmediatePropagation();
          }
          if (detailSec && !detailSec.hidden) {
            openAlertaHater('menu');
          } else {
            closeToHome();
          }
          return;
        }

        if (menuSec) menuSec.hidden = true;
        if (detailSec) detailSec.hidden = true;
      },
      true
    );
  }

  function openAlertaHater(viewKey) {
    if (!isAllowed()) return;
    bindGlobalNavIntegration();
    ensureStyles();
    var secs = ensureSections();
    if (!secs.secMenu) return;
    hideAllErpSections();
    STATE.view = viewKey || 'menu';

    var sub = SUBMODULES.find(function (m) { return m.key === STATE.view; });
    var backTopBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backTopBtn) {
      backTopBtn.hidden = false;
      backTopBtn.textContent = '← Atrás';
    }
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) {
      topbarModInd.hidden = false;
      topbarModInd.textContent =
        STATE.view === 'menu'
          ? 'ALERTAhater'
          : 'ALERTAhater · ' + (sub ? sub.label : STATE.view);
    }

    if (STATE.view === 'menu') {
      renderMenuGrid();
      secs.secMenu.hidden = false;
    } else {
      var bc = document.getElementById('ms-ah-detail-bc');
      if (bc) bc.innerHTML = 'ALERTAhater · <strong>' + esc(sub ? sub.label : STATE.view) + '</strong>';
      secs.secDetail.hidden = false;
      loadDataAndRender(STATE.view);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  window.__MS_ALERTAHATER_OPEN__ = openAlertaHater;
  document.addEventListener('DOMContentLoaded', bindGlobalNavIntegration);
  bindGlobalNavIntegration();
})();
