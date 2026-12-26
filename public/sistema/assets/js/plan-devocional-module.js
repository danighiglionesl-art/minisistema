/* ==========================================================================
   MÓDULO PLAN DEVOCIONAL — MINISISTEMAS A MEDIDA
   Gestión de lectores devocionales, seguimiento de progreso continuo (Año 1, 2+),
   alertas configurables por días sin lectura y acompañamiento por WhatsApp.
   ========================================================================== */
(function () {
  'use strict';

  var STATE = {
    container: null,
    loading: false,
    saving: false,
    feedback: '',
    isError: false,
    settings: {
      alertDaysThreshold: 3,
      whatsappTemplate:
        'Hola {nombre}, ¿cómo estás? Vimos que hace {dias_sin_leer} días que no registrás tu lectura en el Plan Devocional (vas por el Día {dia_actual}). ¡Queremos acompañarte para que puedas retomarlo hoy!'
    },
    summary: {
      totalReaders: 0,
      activeReaders: 0,
      alertReaders: 0,
      avgProgressPct: 0,
      totalCompletedDays: 0,
      multiYearReaders: 0
    },
    readers: [],
    search: '',
    filter: 'all', // 'all' | 'alert' | 'active' | 'multiyear'
    configOpen: false,
    detailDni: null,
    confirmDeleteDni: null
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDni(dni) {
    var digits = String(dni || '').replace(/\D/g, '');
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function formatIsoEs(iso) {
    var s = String(iso || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '—';
    var p = s.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function normalizeWaMe(raw) {
    var digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.indexOf('0') === 0) digits = digits.slice(1);
    if (digits.length === 10) return '549' + digits;
    if (digits.indexOf('54') === 0 && digits.indexOf('549') !== 0 && digits.length === 12) {
      return '549' + digits.slice(2);
    }
    return digits;
  }

  function buildWhatsappUrl(reader) {
    var phone = normalizeWaMe(reader.whatsapp);
    if (!phone) return '';
    var tpl = String(STATE.settings.whatsappTemplate || '');
    var msg = tpl
      .replace(/\{nombre\}/gi, reader.nombre || '')
      .replace(/\{apellido\}/gi, reader.apellido || '')
      .replace(/\{dias_sin_leer\}/gi, String(reader.daysInactive || 0))
      .replace(/\{dia_actual\}/gi, String(reader.currentPlanDay || 1))
      .replace(/\{dias_cumplidos\}/gi, String(reader.completedDaysCount || 0));
    return 'https://wa.me/' + encodeURIComponent(phone) + '?text=' + encodeURIComponent(msg);
  }

  function getApiUrl() {
    var boot = window.__ERP_TENANT_BOOT__;
    if (boot && !boot.isBase && boot.optionType === 2 && boot.slug) {
      return '/' + encodeURIComponent(boot.slug) + '/api/plan_devocional';
    }
    return '/sistema/api/plan_devocional';
  }

  async function apiCall(method, payload) {
    var opts = {
      method: method || 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' }
    };
    if (payload) opts.body = JSON.stringify(payload);
    var res = await fetch(getApiUrl(), opts);
    return res.json();
  }

  function ensureStyles() {
    if (document.getElementById('ms-pd-admin-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-pd-admin-styles';
    style.textContent = [
      '.ms-pd-wrap { display: flex; flex-direction: column; gap: 14px; }',
      '.ms-pd-wrap *, .ms-pd-modal-backdrop * { box-sizing: border-box; }',
      '.ms-pd-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: 1fr; align-items: stretch; gap: 12px; }',
      '@media (max-width: 900px) { .ms-pd-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
      '.ms-pd-kpi { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px; min-height: 88px; height: 100%; display: flex; flex-direction: column; justify-content: space-between; gap: 6px; box-shadow: 0 4px 12px rgba(17,45,58,0.04); }',
      '.ms-pd-kpi.alert-on { background: #fef2f2; border-color: #fca5a5; }',
      '.ms-pd-kpi-label { font-size: 12px; font-weight: 700; color: #5b707d; text-transform: uppercase; letter-spacing: 0.3px; }',
      '.ms-pd-kpi.alert-on .ms-pd-kpi-label { color: #991b1b; }',
      '.ms-pd-kpi-val { font-size: 26px; font-weight: 800; color: #112D3A; line-height: 1.1; }',
      '.ms-pd-kpi.alert-on .ms-pd-kpi-val { color: #b91c1c; }',
      '.ms-pd-panel { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px; box-shadow: 0 4px 12px rgba(17,45,58,0.04); }',
      '.ms-pd-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }',
      '.ms-pd-toolbar-actions { display: grid; grid-template-columns: repeat(2, 124px); gap: 8px; align-items: center; }',
      '.ms-pd-toolbar-actions .ms-pd-btn { width: 100%; min-width: 0; }',
      '.ms-pd-input, .ms-pd-select { height: 40px; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 0 12px; font-size: 13.5px; color: #112D3A; background: #f8fafc; font-family: inherit; }',
      '.ms-pd-input:focus, .ms-pd-select:focus { outline: none; border-color: #56D7A1; background: #ffffff; }',
      '.ms-pd-btn { height: 40px; padding: 0 14px; border-radius: 10px; font-size: 13px; font-weight: 700; cursor: pointer; border: 1px solid transparent; display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; white-space: nowrap; }',
      '.ms-pd-btn-primary { background: #112D3A; color: #56D7A1; }',
      '.ms-pd-btn-primary:hover { background: #183d4f; }',
      '.ms-pd-btn-mint { background: #56D7A1; color: #112D3A; }',
      '.ms-pd-btn-mint:hover { background: #42c68f; }',
      '.ms-pd-btn-outline { background: #f8fafc; color: #112D3A; border-color: #cbd5e1; }',
      '.ms-pd-btn-outline:hover { background: #eef2f6; }',
      '.ms-pd-btn-danger { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }',
      '.ms-pd-btn-danger:hover { background: #fee2e2; }',
      '.ms-pd-btn-sm { height: 34px; padding: 0 11px; font-size: 12px; border-radius: 9px; }',
      '.ms-pd-table-wrap { overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 12px; }',
      '.ms-pd-table { width: 100%; border-collapse: collapse; font-size: 13px; min-width: 780px; }',
      '.ms-pd-table th { text-align: left; padding: 11px 12px; background: #112D3A; color: #ffffff; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.3px; }',
      '.ms-pd-table td { padding: 11px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: middle; color: #112D3A; }',
      '.ms-pd-table tr:last-child td { border-bottom: none; }',
      '.ms-pd-table tr.is-alert td { background: #fff7f7; }',
      '.ms-pd-badge { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 8px; font-size: 11.5px; font-weight: 700; }',
      '.ms-pd-badge-alert { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }',
      '.ms-pd-badge-ok { background: rgba(86,215,161,0.18); color: #0d7a52; border: 1px solid rgba(86,215,161,0.55); }',
      '.ms-pd-badge-cycle { background: #eef3f6; color: #112D3A; border: 1px solid #cbd5e1; }',
      '.ms-pd-bar-bg { width: 110px; height: 7px; background: #e2e8f0; border-radius: 99px; overflow: hidden; margin-top: 4px; }',
      '.ms-pd-bar-fill { height: 100%; background: linear-gradient(90deg, #112D3A, #56D7A1); border-radius: 99px; }',
      '.ms-pd-actions-row { display: grid; grid-template-columns: repeat(3, 92px); align-items: center; gap: 6px; }',
      '.ms-pd-actions-row .ms-pd-btn { width: 100%; min-width: 0; padding: 0 8px; }',
      '.ms-pd-alert-banner { border-radius: 12px; padding: 10px 14px; font-size: 13px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; gap: 10px; }',
      '.ms-pd-alert-banner.ok { background: rgba(86,215,161,0.16); border: 1px solid rgba(86,215,161,0.5); color: #112D3A; }',
      '.ms-pd-alert-banner.err { background: #fef2f2; border: 1px solid #fca5a5; color: #b91c1c; }',
      '.ms-pd-modal-backdrop { position: fixed; inset: 0; background: rgba(17,45,58,0.68); backdrop-filter: blur(4px); z-index: 9999; display: flex; align-items: center; justify-content: center; padding: 16px; }',
      '.ms-pd-modal { width: 100%; max-width: 560px; max-height: 88vh; overflow-y: auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; box-shadow: 0 20px 44px rgba(11,31,42,0.28); padding: 20px; }',
      '.ms-pd-modal-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid #e2e8f0; }',
      '.ms-pd-modal-title { margin: 0; font-size: 17px; font-weight: 800; color: #112D3A; }',
      '.ms-pd-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }',
      '@media (max-width: 520px) { .ms-pd-form-grid { grid-template-columns: 1fr; } }',
      '.ms-pd-field label { display: block; font-size: 12px; font-weight: 700; color: #5b707d; margin-bottom: 5px; }',
      '.ms-pd-field input, .ms-pd-field textarea { width: 100%; }',
      '.ms-pd-textarea { min-height: 76px; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 9px 12px; font-size: 13px; color: #112D3A; background: #f8fafc; font-family: inherit; resize: vertical; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  function getFilteredReaders() {
    var q = String(STATE.search || '').trim().toLowerCase();
    return STATE.readers.filter(function (r) {
      if (STATE.filter === 'alert' && !r.isAlert) return false;
      if (STATE.filter === 'active' && r.isAlert) return false;
      if (STATE.filter === 'multiyear' && (r.currentCycle || 1) < 2) return false;
      if (!q) return true;
      var hay = [r.dni, r.nombre, r.apellido, r.whatsapp].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }

  async function loadData(silent) {
    if (!silent) {
      STATE.loading = true;
      render();
    }
    try {
      var data = await apiCall('GET');
      if (!data || !data.ok) {
        STATE.feedback = (data && data.message) || 'No se pudieron cargar los datos de Plan Devocional.';
        STATE.isError = true;
      } else {
        STATE.settings = data.settings || STATE.settings;
        STATE.summary = data.summary || STATE.summary;
        STATE.readers = Array.isArray(data.readers) ? data.readers : [];
      }
    } catch (_err) {
      STATE.feedback = 'Error de conexión al consultar Plan Devocional.';
      STATE.isError = true;
    } finally {
      STATE.loading = false;
      render();
    }
  }

  async function saveSettings(daysVal, templateVal) {
    STATE.saving = true;
    STATE.feedback = '';
    STATE.isError = false;
    render();
    try {
      var data = await apiCall('POST', {
        action: 'save_settings',
        alertDaysThreshold: Number(daysVal) || 3,
        whatsappTemplate: String(templateVal || '').trim()
      });
      if (!data || !data.ok) {
        STATE.feedback = (data && data.message) || 'No se pudo guardar la configuración.';
        STATE.isError = true;
      } else {
        STATE.feedback = 'Regla de alertas actualizada.';
        STATE.isError = false;
        await loadData(true);
      }
    } catch (_err) {
      STATE.feedback = 'Error de conexión al guardar configuración.';
      STATE.isError = true;
    } finally {
      STATE.saving = false;
      render();
    }
  }

  async function updateReader(payload) {
    STATE.saving = true;
    STATE.feedback = '';
    STATE.isError = false;
    render();
    try {
      var data = await apiCall('POST', {
        action: 'update_reader',
        dni: payload.dni,
        nombre: String(payload.nombre || '').trim().toLocaleUpperCase('es-AR'),
        apellido: String(payload.apellido || '').trim().toLocaleUpperCase('es-AR'),
        whatsapp: payload.whatsapp,
        startDate: payload.startDate
      });
      if (!data || !data.ok) {
        STATE.feedback = (data && data.message) || 'No se pudieron guardar los datos del lector.';
        STATE.isError = true;
      } else {
        STATE.detailDni = null;
        STATE.feedback = 'Datos del lector actualizados.';
        STATE.isError = false;
        await loadData(true);
      }
    } catch (_err) {
      STATE.feedback = 'Error de conexión al actualizar lector.';
      STATE.isError = true;
    } finally {
      STATE.saving = false;
      render();
    }
  }

  async function deleteReader(dni) {
    STATE.saving = true;
    STATE.feedback = '';
    STATE.isError = false;
    render();
    try {
      var data = await apiCall('POST', {
        action: 'delete_reader',
        dni: dni
      });
      if (!data || !data.ok) {
        STATE.feedback = (data && data.message) || 'No se pudo eliminar el registro.';
        STATE.isError = true;
      } else {
        STATE.confirmDeleteDni = null;
        STATE.detailDni = null;
        STATE.feedback = 'Lector eliminado.';
        STATE.isError = false;
        await loadData(true);
      }
    } catch (_err) {
      STATE.feedback = 'Error de conexión al eliminar lector.';
      STATE.isError = true;
    } finally {
      STATE.saving = false;
      render();
    }
  }

  function renderModalHtml() {
    if (STATE.confirmDeleteDni) {
      var delReader = STATE.readers.find(function (r) { return r.dni === STATE.confirmDeleteDni; });
      if (!delReader) return '';
      return (
        '<div class="ms-pd-modal-backdrop" id="ms-pd-modal-bg">' +
          '<div class="ms-pd-modal" style="max-width:430px;">' +
            '<div class="ms-pd-modal-head">' +
              '<h3 class="ms-pd-modal-title">Eliminar lector</h3>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-modal-close">Cerrar</button>' +
            '</div>' +
            '<p style="margin:0 0 16px;font-size:13.5px;color:#334155;">' +
              '¿Confirmás eliminar a <strong>' + esc(delReader.apellido + ', ' + delReader.nombre) + '</strong> (DNI ' + esc(formatDni(delReader.dni)) + ') y todo su historial de lecturas?' +
            '</p>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-cancel-del">Cancelar</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-danger" id="ms-pd-confirm-del" ' + (STATE.saving ? 'disabled' : '') + '>Eliminar</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (!STATE.detailDni) return '';
    var reader = STATE.readers.find(function (r) { return r.dni === STATE.detailDni; });
    if (!reader) return '';
    var waUrl = buildWhatsappUrl(reader);

    var cyclesHtml = (reader.cycles || []).map(function (c) {
      return (
        '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;margin-bottom:6px;font-size:12.5px;">' +
          '<strong>Año ' + esc(c.cycle) + ' (' + esc(formatIsoEs(c.startDate)) + ' al ' + esc(formatIsoEs(c.endDate)) + ')</strong>' +
          '<span class="ms-pd-badge ms-pd-badge-ok">' + esc(c.completedDaysCount) + ' / 365 (' + esc(c.progressPct) + '%)</span>' +
        '</div>'
      );
    }).join('');

    return (
      '<div class="ms-pd-modal-backdrop" id="ms-pd-modal-bg">' +
        '<div class="ms-pd-modal">' +
          '<div class="ms-pd-modal-head">' +
            '<h3 class="ms-pd-modal-title">' + esc(reader.apellido + ', ' + reader.nombre) + ' · DNI ' + esc(formatDni(reader.dni)) + '</h3>' +
            '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-modal-close">Cerrar</button>' +
          '</div>' +
          '<form id="ms-pd-edit-reader-form">' +
            '<div class="ms-pd-form-grid">' +
              '<div class="ms-pd-field"><label>Nombre</label><input class="ms-pd-input" name="nombre" style="text-transform:uppercase;" value="' + esc(String(reader.nombre || '').toLocaleUpperCase('es-AR')) + '" required></div>' +
              '<div class="ms-pd-field"><label>Apellido</label><input class="ms-pd-input" name="apellido" style="text-transform:uppercase;" value="' + esc(String(reader.apellido || '').toLocaleUpperCase('es-AR')) + '" required></div>' +
              '<div class="ms-pd-field"><label>WhatsApp</label><input class="ms-pd-input" name="whatsapp" value="' + esc(reader.whatsapp) + '" required></div>' +
              '<div class="ms-pd-field"><label>Fecha de inicio (Año ' + esc(reader.currentCycle) + ')</label><input class="ms-pd-input" type="date" name="startDate" value="' + esc(reader.startDate) + '" required></div>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:' + (waUrl ? 'repeat(2, minmax(0, 1fr))' : '1fr') + ';gap:10px;margin-bottom:14px;">' +
              '<button type="submit" class="ms-pd-btn ms-pd-btn-primary" style="width:100%;" ' + (STATE.saving ? 'disabled' : '') + '>Guardar cambios</button>' +
              (waUrl
                ? '<a href="' + esc(waUrl) + '" target="_blank" rel="noopener noreferrer" class="ms-pd-btn ms-pd-btn-mint" style="width:100%;">Contactar por WhatsApp</a>'
                : '') +
            '</div>' +
          '</form>' +
          '<div style="border-top:1px solid #e2e8f0;padding-top:12px;">' +
            '<div style="font-size:12.5px;font-weight:700;color:#112D3A;margin-bottom:8px;">Historial de ciclos · Reflexiones: ' + esc(reader.totalReflections) + '</div>' +
            cyclesHtml +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function render() {
    if (!STATE.container) return;
    ensureStyles();

    var s = STATE.summary;
    var filtered = getFilteredReaders();

    var rowsHtml = '';
    if (STATE.loading) {
      rowsHtml = '<tr><td colspan="6" style="text-align:center;padding:24px;color:#5b707d;">Cargando lectores del Plan Devocional...</td></tr>';
    } else if (filtered.length === 0) {
      rowsHtml = '<tr><td colspan="6" style="text-align:center;padding:24px;color:#5b707d;">No hay lectores para el filtro seleccionado.</td></tr>';
    } else {
      rowsHtml = filtered.map(function (r) {
        var waUrl = buildWhatsappUrl(r);
        var statusBadge = r.isAlert
          ? '<span class="ms-pd-badge ms-pd-badge-alert">Sin leer hace ' + esc(r.daysInactive) + ' día' + (r.daysInactive === 1 ? '' : 's') + '</span>'
          : '<span class="ms-pd-badge ms-pd-badge-ok">Al día' + (r.lastReadingDate ? ' · ' + esc(formatIsoEs(r.lastReadingDate)) : '') + '</span>';

        return (
          '<tr class="' + (r.isAlert ? 'is-alert' : '') + '">' +
            '<td>' +
              '<div style="font-weight:700;color:#112D3A;">' + esc((String(r.apellido || '') + ', ' + String(r.nombre || '')).toLocaleUpperCase('es-AR')) + '</div>' +
              '<div style="font-size:11.5px;color:#5b707d;">DNI ' + esc(formatDni(r.dni)) + '</div>' +
            '</td>' +
            '<td>' + (r.whatsapp ? esc(r.whatsapp) : '<span style="color:#94a3b8;">Sin WhatsApp</span>') + '</td>' +
            '<td>' +
              '<span class="ms-pd-badge ms-pd-badge-cycle">Año ' + esc(r.currentCycle) + ' · Día ' + esc(r.currentPlanDay) + '</span>' +
              '<div style="font-size:11px;color:#5b707d;margin-top:3px;">' + esc(formatIsoEs(r.startDate)) + ' al ' + esc(formatIsoEs(r.endDate)) + '</div>' +
            '</td>' +
            '<td>' +
              '<div style="font-weight:700;">' + esc(r.completedDaysCount) + ' / 365 (' + esc(r.progressPct) + '%)</div>' +
              '<div class="ms-pd-bar-bg"><div class="ms-pd-bar-fill" style="width:' + Math.min(100, Number(r.progressPct) || 0) + '%;"></div></div>' +
            '</td>' +
            '<td>' + statusBadge + '</td>' +
            '<td>' +
              '<div class="ms-pd-actions-row">' +
                (waUrl
                  ? '<a href="' + esc(waUrl) + '" target="_blank" rel="noopener noreferrer" class="ms-pd-btn ms-pd-btn-mint ms-pd-btn-sm">WhatsApp</a>'
                  : '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" disabled>Sin WA</button>') +
                '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" data-pd-view="' + esc(r.dni) + '">Ver</button>' +
                '<button type="button" class="ms-pd-btn ms-pd-btn-danger ms-pd-btn-sm" data-pd-del="' + esc(r.dni) + '">Eliminar</button>' +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      }).join('');
    }

    STATE.container.innerHTML =
      '<div class="ms-pd-wrap">' +
        (STATE.feedback
          ? '<div class="ms-pd-alert-banner ' + (STATE.isError ? 'err' : 'ok') + '">' +
              '<span>' + esc(STATE.feedback) + '</span>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-clear-fb">Cerrar</button>' +
            '</div>'
          : '') +
        '<div class="ms-pd-kpis">' +
          '<div class="ms-pd-kpi"><span class="ms-pd-kpi-label">Lectores registrados</span><span class="ms-pd-kpi-val">' + esc(s.totalReaders) + '</span></div>' +
          '<div class="ms-pd-kpi"><span class="ms-pd-kpi-label">Al día</span><span class="ms-pd-kpi-val">' + esc(s.activeReaders) + '</span></div>' +
          '<div class="ms-pd-kpi ' + (s.alertReaders > 0 ? 'alert-on' : '') + '"><span class="ms-pd-kpi-label">En alerta (&ge; ' + esc(STATE.settings.alertDaysThreshold) + ' días)</span><span class="ms-pd-kpi-val">' + esc(s.alertReaders) + '</span></div>' +
          '<div class="ms-pd-kpi"><span class="ms-pd-kpi-label">Avance promedio</span><span class="ms-pd-kpi-val">' + esc(s.avgProgressPct) + '%</span></div>' +
        '</div>' +

        '<div class="ms-pd-panel">' +
          '<div class="ms-pd-toolbar" style="justify-content:space-between;">' +
            '<div class="ms-pd-toolbar" style="flex:1;">' +
              '<input id="ms-pd-search" type="search" class="ms-pd-input" style="flex:1;min-width:210px;" placeholder="Buscar por DNI, nombre, apellido o WhatsApp..." value="' + esc(STATE.search) + '">' +
              '<select id="ms-pd-filter" class="ms-pd-select">' +
                '<option value="all"' + (STATE.filter === 'all' ? ' selected' : '') + '>Todos (' + esc(s.totalReaders) + ')</option>' +
                '<option value="alert"' + (STATE.filter === 'alert' ? ' selected' : '') + '>En Alerta (' + esc(s.alertReaders) + ')</option>' +
                '<option value="active"' + (STATE.filter === 'active' ? ' selected' : '') + '>Al día (' + esc(s.activeReaders) + ')</option>' +
                '<option value="multiyear"' + (STATE.filter === 'multiyear' ? ' selected' : '') + '>Año 2 o más (' + esc(s.multiYearReaders) + ')</option>' +
              '</select>' +
            '</div>' +
            '<div class="ms-pd-toolbar-actions">' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-toggle-cfg">Alertas (' + esc(STATE.settings.alertDaysThreshold) + ' d)</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-primary" id="ms-pd-refresh">Actualizar</button>' +
            '</div>' +
          '</div>' +

          (STATE.configOpen
            ? '<form id="ms-pd-cfg-form" style="margin-top:14px;padding-top:14px;border-top:1px solid #e2e8f0;">' +
                '<div class="ms-pd-form-grid">' +
                  '<div class="ms-pd-field">' +
                    '<label for="ms-pd-alert-days">Alertar cuando no lee hace (días)</label>' +
                    '<input id="ms-pd-alert-days" name="alertDaysThreshold" type="number" min="1" max="60" class="ms-pd-input" value="' + esc(STATE.settings.alertDaysThreshold) + '" required>' +
                  '</div>' +
                  '<div class="ms-pd-field" style="display:flex;align-items:flex-end;">' +
                    '<button type="submit" class="ms-pd-btn ms-pd-btn-mint" style="width:100%;" ' + (STATE.saving ? 'disabled' : '') + '>Guardar configuración de alertas</button>' +
                  '</div>' +
                '</div>' +
                '<div class="ms-pd-field">' +
                  '<label for="ms-pd-wa-tpl">Mensaje de acompañamiento WhatsApp (variables: {nombre}, {dias_sin_leer}, {dia_actual})</label>' +
                  '<textarea id="ms-pd-wa-tpl" name="whatsappTemplate" class="ms-pd-textarea">' + esc(STATE.settings.whatsappTemplate) + '</textarea>' +
                '</div>' +
              '</form>'
            : '') +
        '</div>' +

        '<div class="ms-pd-panel" style="padding:0;overflow:hidden;">' +
          '<div class="ms-pd-table-wrap" style="border:none;">' +
            '<table class="ms-pd-table">' +
              '<thead>' +
                '<tr>' +
                  '<th>Lector</th>' +
                  '<th>WhatsApp</th>' +
                  '<th>Ciclo continuo</th>' +
                  '<th>Progreso</th>' +
                  '<th>Estado / Alerta</th>' +
                  '<th>Acciones</th>' +
                '</tr>' +
              '</thead>' +
              '<tbody>' + rowsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>' +
      '</div>' +
      renderModalHtml();

    bindEvents();
  }

  function bindEvents() {
    if (!STATE.container) return;

    var clearFb = STATE.container.querySelector('#ms-pd-clear-fb');
    if (clearFb) {
      clearFb.addEventListener('click', function () {
        STATE.feedback = '';
        render();
      });
    }

    var searchEl = STATE.container.querySelector('#ms-pd-search');
    if (searchEl) {
      searchEl.addEventListener('input', function (ev) {
        STATE.search = ev.target.value;
        render();
        var nextInput = STATE.container.querySelector('#ms-pd-search');
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(STATE.search.length, STATE.search.length);
        }
      });
    }

    var filterEl = STATE.container.querySelector('#ms-pd-filter');
    if (filterEl) {
      filterEl.addEventListener('change', function (ev) {
        STATE.filter = ev.target.value;
        render();
      });
    }

    var cfgBtn = STATE.container.querySelector('#ms-pd-toggle-cfg');
    if (cfgBtn) {
      cfgBtn.addEventListener('click', function () {
        STATE.configOpen = !STATE.configOpen;
        render();
      });
    }

    var refreshBtn = STATE.container.querySelector('#ms-pd-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        STATE.feedback = '';
        loadData(false);
      });
    }

    var cfgForm = STATE.container.querySelector('#ms-pd-cfg-form');
    if (cfgForm) {
      cfgForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var fd = new FormData(cfgForm);
        saveSettings(fd.get('alertDaysThreshold'), fd.get('whatsappTemplate'));
      });
    }

    STATE.container.querySelectorAll('[data-pd-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.detailDni = btn.getAttribute('data-pd-view');
        STATE.confirmDeleteDni = null;
        render();
      });
    });

    STATE.container.querySelectorAll('[data-pd-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.confirmDeleteDni = btn.getAttribute('data-pd-del');
        STATE.detailDni = null;
        render();
      });
    });

    var modalBg = STATE.container.querySelector('#ms-pd-modal-bg');
    if (modalBg) {
      modalBg.addEventListener('click', function (ev) {
        if (ev.target === modalBg) {
          STATE.detailDni = null;
          STATE.confirmDeleteDni = null;
          render();
        }
      });
    }

    var closeModal = STATE.container.querySelector('#ms-pd-modal-close');
    if (closeModal) {
      closeModal.addEventListener('click', function () {
        STATE.detailDni = null;
        STATE.confirmDeleteDni = null;
        render();
      });
    }

    var cancelDel = STATE.container.querySelector('#ms-pd-cancel-del');
    if (cancelDel) {
      cancelDel.addEventListener('click', function () {
        STATE.confirmDeleteDni = null;
        render();
      });
    }

    var confirmDel = STATE.container.querySelector('#ms-pd-confirm-del');
    if (confirmDel) {
      confirmDel.addEventListener('click', function () {
        if (STATE.confirmDeleteDni) {
          deleteReader(STATE.confirmDeleteDni);
        }
      });
    }

    var editForm = STATE.container.querySelector('#ms-pd-edit-reader-form');
    if (editForm) {
      ['nombre', 'apellido'].forEach(function (fieldName) {
        var inp = editForm.querySelector('input[name="' + fieldName + '"]');
        if (inp) {
          inp.addEventListener('input', function () {
            var pos = inp.selectionStart;
            inp.value = String(inp.value || '').toLocaleUpperCase('es-AR');
            if (typeof pos === 'number') {
              try { inp.setSelectionRange(pos, pos); } catch (_e) {}
            }
          });
        }
      });
      editForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var fd = new FormData(editForm);
        updateReader({
          dni: STATE.detailDni,
          nombre: String(fd.get('nombre') || '').trim().toLocaleUpperCase('es-AR'),
          apellido: String(fd.get('apellido') || '').trim().toLocaleUpperCase('es-AR'),
          whatsapp: fd.get('whatsapp'),
          startDate: fd.get('startDate')
        });
      });
    }
  }

  window.__MS_PLAN_DEVOCIONAL_RENDER__ = async function (containerEl) {
    STATE.container = containerEl;
    STATE.feedback = '';
    STATE.isError = false;
    await loadData(false);
  };
})();
