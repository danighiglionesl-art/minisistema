/* ==========================================================================
   MÓDULO PLAN DEVOCIONAL — MINISISTEMAS A MEDIDA
   Dos submódulos internos con tarjetas uniformes (.modules-grid / .module-card):
   1. Usuarios Registrados (seguimiento de lectores, alertas y WhatsApp)
   2. PDF / JPG Diarios (generador visual para grupo/canal de WhatsApp e impresión)
   ========================================================================== */
(function () {
  'use strict';

  var MONTHS_ES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  var WEEKDAYS_ES = [
    'Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'
  ];
  var RITMO_STEPS = [
    {
      title: 'Silencio y Entrega (1 min)',
      desc: 'Comienza con un minuto de quietud. Rinde a Dios tus preocupaciones y pídele al Espíritu Santo luz para entender Su Palabra.'
    },
    {
      title: 'Lectura',
      desc: 'Lee la porción de la Escritura asignada para el día.'
    },
    {
      title: 'Retener y Aplicar (2 min)',
      desc: 'Anota una frase que te impactó, una verdad que aprendiste o un acto de obediencia que aplicarás.'
    },
    {
      title: 'Orar la Palabra',
      desc: 'Convierte el pasaje leído en oración (acción de gracias, confesión, alabanza o petición).'
    },
    {
      title: 'Intercesión',
      desc: 'Ora intencionalmente por las cinco personas que elegiste y por el avance del Evangelio.'
    },
    {
      title: 'Comunión',
      desc: 'Envía una línea o mensaje de voz con una verdad o aplicación de lo leído hoy a tu grupo de hogar.'
    }
  ];

  var SUBMODULES = [
    {
      key: 'usuarios',
      label: 'Usuarios Registrados',
      icon:
        '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>' +
        '<circle cx="9" cy="7" r="4"></circle>' +
        '<path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>' +
        '<path d="M16 3.13a4 4 0 0 1 0 7.75"></path>'
    },
    {
      key: 'materiales',
      label: 'PDF / JPG Diarios',
      icon:
        '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
        '<polyline points="14 2 14 8 20 8"></polyline>' +
        '<rect x="8" y="12" width="8" height="5" rx="1"></rect>'
    }
  ];

  var STATE = {
    container: null,
    subView: 'menu', // 'menu' | 'usuarios' | 'materiales'
    loading: false,
    saving: false,
    feedback: '',
    isError: false,
    todayIso: '2027-01-01',
    planLaunchDate: '2027-01-01',
    readingsPlan: [],
    parsedDaysPlan: [],
    dailyVerses: [],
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
    filter: 'all',
    configOpen: false,
    detailDni: null,
    confirmDeleteDni: null,
    // Estado del generador PDF / JPG Diarios
    genDayNum: 1, // 1..365
    genCustomNote: '',
    genCustomVerseText: '',
    genCustomVerseRef: '',
    genIncludeRitmo: true,
    genIncludeHechos: true,
    genBusy: false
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

  function dayNumToDateObj2027(dayNum) {
    var safe = Math.max(1, Math.min(365, Math.round(Number(dayNum) || 1)));
    return new Date(2027, 0, safe);
  }

  function dateObjToIso(d) {
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  function isoToDayNum2027(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return 1;
    var month = Number(m[2]) - 1;
    var day = Number(m[3]);
    if (month === 1 && day === 29) day = 28;
    var jan1 = Date.UTC(2027, 0, 1);
    var target = Date.UTC(2027, month, day);
    var diff = Math.round((target - jan1) / 86400000) + 1;
    return Math.max(1, Math.min(365, diff));
  }

  function getDefaultGenDayNum() {
    var t = String(STATE.todayIso || '2027-01-01');
    var launch = String(STATE.planLaunchDate || '2027-01-01');
    if (t < launch) return 1;
    return isoToDayNum2027(t);
  }

  function getActiveDayPayload() {
    var dayNum = Math.max(1, Math.min(365, Math.round(Number(STATE.genDayNum) || 1)));
    var idx = dayNum - 1;
    var dObj = dayNumToDateObj2027(dayNum);
    var dateIso = dateObjToIso(dObj);
    var dateLong =
      WEEKDAYS_ES[dObj.getDay()] +
      ' ' +
      dObj.getDate() +
      ' de ' +
      MONTHS_ES[dObj.getMonth()] +
      ' de ' +
      dObj.getFullYear();
    var reading = STATE.readingsPlan[idx] || 'Génesis 1, 2 y 3';
    var chapters = Array.isArray(STATE.parsedDaysPlan[idx]) && STATE.parsedDaysPlan[idx].length > 0
      ? STATE.parsedDaysPlan[idx]
      : [reading];
    var defaultVerse = STATE.dailyVerses[idx % Math.max(1, STATE.dailyVerses.length)] || {
      text: '“Y perseveraban en la doctrina de los apóstoles, en la comunión unos con otros, en el partimiento del pan y en las oraciones.”',
      ref: 'Hechos 2:42'
    };
    return {
      dayNum: dayNum,
      idx: idx,
      dObj: dObj,
      dateIso: dateIso,
      dateEs: formatIsoEs(dateIso),
      dateLong: dateLong,
      reading: reading,
      chapters: chapters,
      verseText: String(STATE.genCustomVerseText || '').trim() || defaultVerse.text,
      verseRef: String(STATE.genCustomVerseRef || '').trim() || defaultVerse.ref,
      note: String(STATE.genCustomNote || '').trim()
    };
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
      '.ms-pd-subbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }',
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
      '.ms-pd-btn-gold { background: #313026; color: #E2C675; border-color: #B99749; }',
      '.ms-pd-btn-gold:hover { background: #3f3d30; }',
      '.ms-pd-btn-outline { background: #1b4457; color: #ffffff; border-color: #112D3A; }',
      '.ms-pd-btn-outline:hover { background: #112D3A; border-color: #56D7A1; }',
      '.ms-pd-btn-danger { background: #fee2e2; color: #991b1b; border-color: #ef4444; }',
      '.ms-pd-btn-danger:hover { background: #fecaca; }',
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
      '.ms-pd-field input, .ms-pd-field select, .ms-pd-field textarea { width: 100%; }',
      '.ms-pd-textarea { min-height: 74px; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 9px 12px; font-size: 13px; color: #112D3A; background: #f8fafc; font-family: inherit; resize: vertical; }',
      // Generador PDF / JPG Diarios
      '.ms-pd-gen-layout { display: grid; grid-template-columns: minmax(320px, 1fr) minmax(320px, 430px); gap: 16px; align-items: start; }',
      '@media (max-width: 980px) { .ms-pd-gen-layout { grid-template-columns: 1fr; } }',
      '.ms-pd-nav-3col { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }',
      '.ms-pd-nav-3col .ms-pd-btn { width: 100%; min-width: 0; }',
      '.ms-pd-actions-2x2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }',
      '.ms-pd-actions-2x2 .ms-pd-btn { width: 100%; min-width: 0; }',
      '.ms-pd-preview-shell { background: #313026; border-radius: 16px; overflow: hidden; border: 2px solid #B99749; box-shadow: 0 14px 32px rgba(49,48,38,0.28); color: #25241D; }',
      '.ms-pd-prev-head { padding: 18px 18px 16px; background: radial-gradient(circle at 50% 35%, #464436 0%, #313026 70%); text-align: center; color: #FFFFFF; border-bottom: 3px solid #B99749; }',
      '.ms-pd-prev-logo { width: 68px; height: 68px; border-radius: 50%; object-fit: cover; border: 2px solid #C7A652; margin: 0 auto 8px; display: block; }',
      '.ms-pd-prev-body { background: #F7F4EC; padding: 16px 18px; display: grid; gap: 11px; }'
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
        STATE.todayIso = data.todayIso || STATE.todayIso;
        STATE.planLaunchDate = data.planLaunchDate || '2027-01-01';
        if (Array.isArray(data.readingsPlan)) STATE.readingsPlan = data.readingsPlan;
        if (Array.isArray(data.parsedDaysPlan)) STATE.parsedDaysPlan = data.parsedDaysPlan;
        if (Array.isArray(data.dailyVerses)) STATE.dailyVerses = data.dailyVerses;
        STATE.settings = data.settings || STATE.settings;
        STATE.summary = data.summary || STATE.summary;
        STATE.readers = Array.isArray(data.readers) ? data.readers : [];
        if (!silent) {
          STATE.genDayNum = getDefaultGenDayNum();
        }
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

  // ---------- GENERADOR DE PLACA JPG ALTA RESOLUCIÓN (1080x1350 PARA WHATSAPP) ----------
  function wrapCanvasLines(ctx, text, maxWidth) {
    var words = String(text || '').split(/\s+/).filter(Boolean);
    var lines = [];
    var cur = '';
    for (var i = 0; i < words.length; i++) {
      var test = cur ? cur + ' ' + words[i] : words[i];
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = words[i];
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function loadImageSafe(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = url;
    });
  }

  async function downloadDailyJpg() {
    var d = getActiveDayPayload();
    STATE.genBusy = true;
    render();
    try {
      var W = 1080;
      var H = 1350;
      var canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas no disponible');

      // Fondo general crema cálido del PDF
      ctx.fillStyle = '#F7F4EC';
      ctx.fillRect(0, 0, W, H);

      // Cabecera oscura (#313026) con círculos concéntricos sutiles
      var headerH = 310;
      ctx.fillStyle = '#313026';
      ctx.fillRect(0, 0, W, headerH);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, headerH);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.035)';
      ctx.beginPath();
      ctx.arc(W / 2, 130, 260, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(W / 2, 130, 175, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Filete dorado inferior de cabecera
      ctx.fillStyle = '#B99749';
      ctx.fillRect(0, headerH - 6, W, 6);

      // Logo circular centrado
      var logoImg = await loadImageSafe('/plandevocional/logo.jpg');
      if (logoImg) {
        var lr = 64;
        var lx = W / 2;
        var ly = 92;
        ctx.save();
        ctx.beginPath();
        ctx.arc(lx, ly, lr, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(logoImg, lx - lr, ly - lr, lr * 2, lr * 2);
        ctx.restore();
        ctx.strokeStyle = '#C7A652';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(lx, ly, lr + 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.textAlign = 'center';
      ctx.fillStyle = '#E2C675';
      ctx.font = '700 22px Georgia, serif';
      ctx.fillText('CENTRO CRISTIANO NUEVA VIDA', W / 2, 198);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 42px Georgia, serif';
      ctx.fillText('PLAN DEVOCIONAL 2027', W / 2, 246);

      ctx.fillStyle = '#E6E1D3';
      ctx.font = '600 22px system-ui, -apple-system, sans-serif';
      ctx.fillText('DÍA ' + d.dayNum + ' DE 365  ·  ' + d.dateLong.toUpperCase(), W / 2, 286);

      var y = headerH + 34;
      var padX = 56;
      var cardW = W - padX * 2;

      // Tarjeta de Lectura del Día
      var readingCardH = d.chapters.length > 3 ? 210 : 185;
      ctx.fillStyle = '#FFFFFF';
      drawRoundedRect(ctx, padX, y, cardW, readingCardH, 22);
      ctx.fill();
      ctx.strokeStyle = '#B99749';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#8C6F2E';
      ctx.font = '700 21px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LECTURA DEL DÍA', W / 2, y + 44);

      ctx.fillStyle = '#25241D';
      ctx.font = '700 46px Georgia, serif';
      var readLines = wrapCanvasLines(ctx, d.reading, cardW - 60);
      var ry = y + 102;
      readLines.slice(0, 2).forEach(function (ln) {
        ctx.fillText(ln, W / 2, ry);
        ry += 50;
      });

      ctx.fillStyle = '#5A574B';
      ctx.font = '600 21px system-ui, -apple-system, sans-serif';
      ctx.fillText('Capítulos: ' + d.chapters.join('  •  '), W / 2, y + readingCardH - 26);

      y += readingCardH + 24;

      // Bloque de Versículo / Propósito (estilo cita PDF con barra dorada)
      var verseTextFull = d.verseText + ' — ' + d.verseRef;
      ctx.font = 'italic 24px Georgia, serif';
      var verseLines = wrapCanvasLines(ctx, verseTextFull, cardW - 68);
      var verseBoxH = Math.max(92, verseLines.length * 34 + 34);
      ctx.fillStyle = '#EFEADF';
      drawRoundedRect(ctx, padX, y, cardW, verseBoxH, 14);
      ctx.fill();
      ctx.fillStyle = '#B99749';
      drawRoundedRect(ctx, padX, y, 10, verseBoxH, 5);
      ctx.fill();

      ctx.fillStyle = '#25241D';
      ctx.textAlign = 'left';
      ctx.font = 'italic 24px Georgia, serif';
      var vy = y + 40;
      verseLines.slice(0, 4).forEach(function (ln) {
        ctx.fillText(ln, padX + 34, vy);
        vy += 34;
      });

      y += verseBoxH + 24;

      // Nota opcional del día
      if (d.note) {
        ctx.font = '600 22px system-ui, -apple-system, sans-serif';
        var noteLines = wrapCanvasLines(ctx, d.note, cardW - 56);
        var noteBoxH = Math.max(76, noteLines.length * 30 + 36);
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRect(ctx, padX, y, cardW, noteBoxH, 16);
        ctx.fill();
        ctx.strokeStyle = '#DDD6C3';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#313026';
        var ny = y + 40;
        noteLines.slice(0, 3).forEach(function (ln) {
          ctx.fillText(ln, padX + 28, ny);
          ny += 30;
        });
        y += noteBoxH + 22;
      }

      // Bloque: El Ritmo Devocional Diario (6 pasos del PDF adjunto)
      if (STATE.genIncludeRitmo) {
        var availH = Math.max(260, H - y - 104);
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRect(ctx, padX, y, cardW, availH, 20);
        ctx.fill();
        ctx.strokeStyle = '#DDD6C3';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.save();
        drawRoundedRect(ctx, padX, y, cardW, availH, 20);
        ctx.clip();

        ctx.textAlign = 'center';
        ctx.fillStyle = '#313026';
        ctx.font = '700 23px Georgia, serif';
        ctx.fillText('EL RITMO DEVOCIONAL DIARIO', W / 2, y + 38);

        ctx.strokeStyle = '#B99749';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(padX + 180, y + 51);
        ctx.lineTo(W - padX - 180, y + 51);
        ctx.stroke();

        var usableH = Math.max(200, availH - 72);
        var rowGap = Math.floor(usableH / RITMO_STEPS.length);
        var stepY = y + 84;
        ctx.textAlign = 'left';
        RITMO_STEPS.forEach(function (st, sIdx) {
          var radius = rowGap >= 56 ? 16 : 13;
          ctx.fillStyle = '#313026';
          ctx.beginPath();
          ctx.arc(padX + 42, stepY - 5, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#E2C675';
          ctx.font = '700 ' + (rowGap >= 56 ? 17 : 15) + 'px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(String(sIdx + 1), padX + 42, stepY + 1);

          ctx.textAlign = 'left';
          ctx.fillStyle = '#25241D';
          ctx.font = '700 ' + (rowGap >= 56 ? 20 : 18) + 'px system-ui, sans-serif';
          ctx.fillText(st.title, padX + 74, stepY - 7);

          ctx.fillStyle = '#5A574B';
          ctx.font = '400 ' + (rowGap >= 56 ? 17 : 15) + 'px system-ui, sans-serif';
          var descLines = wrapCanvasLines(ctx, st.desc, cardW - 104);
          var firstLine = descLines[0] || '';
          if (descLines.length > 1 && rowGap < 68) {
            firstLine = firstLine.replace(/[.,;:\s]+$/, '') + '…';
          }
          ctx.fillText(firstLine, padX + 74, stepY + 14);
          if (descLines[1] && rowGap >= 68) {
            ctx.fillText(descLines[1], padX + 74, stepY + 35);
          }
          stepY += rowGap;
        });
        ctx.restore();
      }

      // Pie institucional
      ctx.fillStyle = '#313026';
      ctx.fillRect(0, H - 84, W, 84);
      ctx.fillStyle = '#B99749';
      ctx.fillRect(0, H - 84, W, 4);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#E2C675';
      ctx.font = '700 22px system-ui, sans-serif';
      ctx.fillText('www.plandevocional.com.ar', W / 2, H - 46);
      if (STATE.genIncludeHechos) {
        ctx.fillStyle = '#D7D2C3';
        ctx.font = 'italic 17px Georgia, serif';
        ctx.fillText('Hechos 2:42 · Enseñanza, comunión, partimiento del pan y oración', W / 2, H - 18);
      }

      var dataUrl = canvas.toDataURL('image/jpeg', 0.94);
      var link = document.createElement('a');
      link.href = dataUrl;
      link.download =
        'PlanDevocional_Dia_' +
        String(d.dayNum).padStart(3, '0') +
        '_' +
        d.dateEs.replace(/\//g, '-') +
        '.jpg';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      STATE.feedback = 'JPG del Día ' + d.dayNum + ' (' + d.dateEs + ') descargado listo para WhatsApp.';
      STATE.isError = false;
    } catch (_e) {
      STATE.feedback = 'No se pudo generar la imagen JPG.';
      STATE.isError = true;
    } finally {
      STATE.genBusy = false;
      render();
    }
  }

  // ---------- GENERADOR DE PDF DIARIO (ESTILO EDITORIAL DEL PDF ADJUNTO) ----------
  function downloadDailyPdf() {
    var d = getActiveDayPayload();
    var logoAbsUrl = window.location.origin + '/plandevocional/logo.jpg';
    var w = window.open('', '_blank', 'width=880,height=980');
    if (!w) {
      STATE.feedback = 'Habilitá las ventanas emergentes para descargar el PDF.';
      STATE.isError = true;
      render();
      return;
    }
    var chapChecks = d.chapters
      .map(function (c) {
        return (
          '<div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border:1px solid #d8d0bc;border-radius:10px;background:#ffffff;">' +
            '<span style="width:18px;height:18px;border:2px solid #B99749;border-radius:5px;display:inline-block;flex-shrink:0;"></span>' +
            '<strong style="font-size:13.5px;color:#25241D;">' + esc(c) + '</strong>' +
          '</div>'
        );
      })
      .join('');

    var ritmoHtml = STATE.genIncludeRitmo
      ? '<h3 style="margin:18px 0 8px;font-size:13.5pt;color:#25241D;text-align:center;letter-spacing:.4px;">EL RITMO DEVOCIONAL DIARIO</h3>' +
        '<div style="display:grid;gap:7px;">' +
          RITMO_STEPS.map(function (st, idx) {
            return (
              '<div style="font-size:10.5pt;line-height:1.45;color:#25241D;">' +
                '<strong>' + (idx + 1) + '. ' + esc(st.title) + ':</strong> ' + esc(st.desc) +
              '</div>'
            );
          }).join('') +
        '</div>'
      : '';

    w.document.write(
      '<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8">' +
      '<title>Plan Devocional 2027 · Día ' + d.dayNum + ' (' + esc(d.dateEs) + ')</title>' +
      '<style>' +
        '@page{size:A4;margin:14mm;}' +
        'body{margin:0;font-family:Georgia,serif;color:#25241D;background:#ffffff;}' +
        '.hero{background:#313026;color:#fff;border-radius:14px;padding:18px 22px;display:flex;align-items:center;gap:18px;border-bottom:4px solid #B99749;}' +
        '.hero img{width:70px;height:70px;border-radius:50%;border:2px solid #C7A652;object-fit:cover;}' +
        '.read-box{margin:16px 0;padding:18px;border:2px solid #B99749;border-radius:14px;background:#F7F4EC;text-align:center;}' +
        '.quote-box{margin:14px 0;padding:12px 16px;background:#F7F4EC;border-left:4px solid #B99749;border-radius:6px;font-style:italic;font-size:10.8pt;line-height:1.5;}' +
        '.notes-lines{border:1px solid #d8d0bc;border-radius:12px;padding:12px 16px;margin-top:12px;}' +
        '.line{border-bottom:1px dashed #cbd5e1;height:26px;}' +
        '.no-print{display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;background:#313026;}' +
        '.no-print button{height:36px;padding:0 16px;border-radius:8px;border:none;background:#C7A652;color:#25241D;font-weight:700;cursor:pointer;}' +
        '@media print{.no-print{display:none!important;}}' +
      '</style></head><body>' +
      '<div class="no-print"><button onclick="window.print()">🖨️ Guardar como PDF / Imprimir</button></div>' +
      '<div style="padding:10px 4px;">' +
        '<div class="hero">' +
          '<img src="' + esc(logoAbsUrl) + '" alt="Plan Devocional 2027">' +
          '<div>' +
            '<div style="font-size:9.5pt;letter-spacing:1.4px;color:#E2C675;font-family:system-ui,sans-serif;font-weight:700;">CENTRO CRISTIANO NUEVA VIDA</div>' +
            '<h1 style="margin:3px 0;font-size:20pt;">PLAN DEVOCIONAL 2027 · DÍA ' + d.dayNum + ' DE 365</h1>' +
            '<div style="font-size:10.5pt;color:#E6E1D3;font-family:system-ui,sans-serif;">' + esc(d.dateLong) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="read-box">' +
          '<div style="font-size:9.5pt;font-weight:700;letter-spacing:1px;color:#8C6F2E;font-family:system-ui,sans-serif;">LECTURA ASIGNADA DEL DÍA</div>' +
          '<div style="font-size:22pt;font-weight:700;margin:6px 0 12px;color:#25241D;">' + esc(d.reading) + '</div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;text-align:left;font-family:system-ui,sans-serif;">' + chapChecks + '</div>' +
        '</div>' +
        '<div class="quote-box">' + esc(d.verseText) + ' — <strong>' + esc(d.verseRef) + '</strong></div>' +
        (d.note ? '<div style="margin:12px 0;padding:10px 14px;border:1px solid #d8d0bc;border-radius:10px;font-size:10.5pt;font-family:system-ui,sans-serif;">' + esc(d.note) + '</div>' : '') +
        ritmoHtml +
        '<div class="notes-lines">' +
          '<div style="font-size:10pt;font-weight:700;color:#8C6F2E;font-family:system-ui,sans-serif;margin-bottom:4px;">RETENER Y APLICAR (MI REFLEXIÓN DE HOY)</div>' +
          '<div class="line"></div><div class="line"></div><div class="line"></div>' +
        '</div>' +
        (STATE.genIncludeHechos
          ? '<div class="quote-box" style="margin-top:14px;"><strong>Nuestro propósito · Hechos 2:42:</strong> “Y perseveraban en la doctrina de los apóstoles, en la comunión unos con otros, en el partimiento del pan y en las oraciones.”</div>'
          : '') +
        '<div style="text-align:center;margin-top:14px;font-size:9.5pt;color:#5A574B;font-family:system-ui,sans-serif;">www.plandevocional.com.ar · Centro Cristiano Nueva Vida</div>' +
      '</div>' +
      '<script>window.onload=function(){setTimeout(function(){window.print();},220);};<\/script>' +
      '</body></html>'
    );
    w.document.close();
  }

  // ---------- PDF GUÍA DE BIENVENIDA + CALENDARIO COMPLETO DEL MES ----------
  function downloadGuideAndMonthPdf() {
    var d = getActiveDayPayload();
    var logoAbsUrl = window.location.origin + '/plandevocional/logo.jpg';
    var monthIdx = d.dObj.getMonth();
    var monthName = MONTHS_ES[monthIdx];
    var daysInMonth = new Date(2027, monthIdx + 1, 0).getDate();
    var monthRows = [];
    for (var day = 1; day <= daysInMonth; day++) {
      var dt = new Date(2027, monthIdx, day);
      var dNum = isoToDayNum2027(dateObjToIso(dt));
      var rTxt = STATE.readingsPlan[dNum - 1] || '';
      monthRows.push(
        '<tr>' +
          '<td style="width:48px;text-align:center;font-weight:700;">Día ' + dNum + '</td>' +
          '<td style="width:120px;">' + esc(WEEKDAYS_ES[dt.getDay()].slice(0, 3) + ' ' + String(day).padStart(2, '0') + '/' + String(monthIdx + 1).padStart(2, '0') + '/2027') + '</td>' +
          '<td><strong>' + esc(rTxt) + '</strong></td>' +
          '<td style="width:52px;text-align:center;"><span style="display:inline-block;width:15px;height:15px;border:1.8px solid #B99749;border-radius:4px;"></span></td>' +
        '</tr>'
      );
    }

    var w = window.open('', '_blank', 'width=900,height=980');
    if (!w) {
      STATE.feedback = 'Habilitá las ventanas emergentes para generar el PDF.';
      STATE.isError = true;
      render();
      return;
    }

    w.document.write(
      '<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8">' +
      '<title>Plan Devocional 2027 · Guía y Lecturas de ' + esc(monthName) + '</title>' +
      '<style>' +
        '@page{size:A4;margin:14mm;}' +
        'body{margin:0;font-family:Georgia,serif;color:#25241D;background:#fff;}' +
        '.page-break{page-break-before:always;}' +
        '.cover{min-height:255mm;background:#313026;color:#fff;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:30px;}' +
        '.cover img{width:230px;height:230px;border-radius:50%;border:4px solid #C7A652;object-fit:cover;margin-bottom:28px;}' +
        '.quote{background:#F7F4EC;border-top:2px solid #B99749;border-bottom:2px solid #B99749;padding:14px 20px;margin:16px 0;text-align:center;}' +
        '.side-quote{background:#F7F4EC;border-left:4px solid #B99749;padding:12px 18px;margin-top:18px;font-style:italic;}' +
        'h2{text-align:center;font-size:16pt;margin:14px 0 10px;}' +
        'h3{text-align:center;font-size:12pt;letter-spacing:.5px;margin:18px 0 8px;}' +
        'p,li{font-size:10.8pt;line-height:1.58;}' +
        'table{width:100%;border-collapse:collapse;font-family:system-ui,sans-serif;font-size:9.5pt;}' +
        'th{background:#313026;color:#E2C675;padding:7px 9px;text-align:left;}' +
        'td{padding:6px 9px;border-bottom:1px solid #e2ddd0;}' +
        '.no-print{display:flex;justify-content:flex-end;padding:10px 14px;background:#313026;}' +
        '.no-print button{height:36px;padding:0 16px;border-radius:8px;border:none;background:#C7A652;color:#25241D;font-weight:700;cursor:pointer;}' +
        '@media print{.no-print{display:none!important;}}' +
      '</style></head><body>' +
      '<div class="no-print"><button onclick="window.print()">🖨️ Guardar PDF / Imprimir</button></div>' +
      '<div class="cover">' +
        '<img src="' + esc(logoAbsUrl) + '" alt="Plan Devocional 2027">' +
        '<div style="letter-spacing:3px;font-size:12pt;font-family:system-ui,sans-serif;color:#E6E1D3;">GUÍA DE BIENVENIDA Y RITMO DIARIO</div>' +
        '<div style="margin-top:16px;font-size:11pt;color:#C7A652;font-family:system-ui,sans-serif;">' + esc(monthName.toUpperCase()) + ' 2027 · www.plandevocional.com.ar</div>' +
      '</div>' +

      '<div class="page-break">' +
        '<h2>¡BIENVENIDO AL PLAN DE LECTURA DEVOCIONAL 2027!</h2>' +
        '<p>¡Estamos muy emocionados de que te unas a esta aventura de 365 días a través de la Palabra de Dios, siguiendo el modelo de la iglesia primitiva! Este grupo está diseñado para que, al igual que los primeros creyentes, nos dediquemos a la enseñanza, la comunión, el partimiento del pan y la oración:</p>' +
        '<div class="quote"><strong>Nuestro propósito, Hechos 2:42</strong><br><em>“Y perseveraban en la doctrina de los apóstoles, en la comunión unos con otros, en el partimiento del pan y en las oraciones.”</em></div>' +
        '<h3>NUESTRO PLAN SE ENFOCA EN CUATRO PILARES ESENCIALES:</h3>' +
        '<ul>' +
          '<li><strong>Lectura:</strong> Leer la porción diaria de la Escritura para completar la Biblia en un año.</li>' +
          '<li><strong>Oración:</strong> Orar por lo que hemos leído, permitiendo que la Palabra moldee nuestra vida de oración.</li>' +
          '<li><strong>Comunión:</strong> Compartir mutuamente lo que el Espíritu nos ha enseñado, animándonos y rindiendo cuentas.</li>' +
          '<li><strong>Partir el pan:</strong> Orando por cinco personas que necesiten conocer a Cristo (te animamos a tener fijados los cinco nombres en un lugar visible para que los recuerdes cada día).</li>' +
        '</ul>' +
        '<h3>¿CÓMO ACCEDER A LAS LECTURAS?</h3>' +
        '<p>El material con las lecturas diarias es enviado en formato digital e imprimible, y también podés seguir tu progreso online en <strong>www.plandevocional.com.ar</strong>.</p>' +
        '<p><strong>Opción Digital:</strong> Consulta el PDF o la app en tu teléfono cada día.<br><strong>Opción Impresa:</strong> Descarga el archivo e imprímelo para tener un registro físico de tu avance.</p>' +
        '<h3>TU MOMENTO PARA EMPEZAR</h3>' +
        '<p>Puedes comenzar el plan el día que desees. ¡No tienes que esperar, comienza hoy mismo! Te animamos a compartir algo de tu lectura u oración en tu grupo de hogar. ¡Juntos crecemos más fuertes!</p>' +
      '</div>' +

      '<div class="page-break">' +
        '<h3>NUESTRA META COMO GRUPO</h3>' +
        '<p>Este grupo de WhatsApp es nuestra comunidad para:</p>' +
        '<ul>' +
          '<li><strong>Motivarnos:</strong> Compartir versículos que nos impacten.</li>' +
          '<li><strong>Celebrar:</strong> Anunciar nuestro avance y terminar cada libro.</li>' +
          '<li><strong>Animarnos:</strong> Levantarnos los unos a los otros cuando la constancia sea un desafío.</li>' +
        '</ul>' +
        '<h3>EL RITMO DEVOCIONAL DIARIO</h3>' +
        '<p>Para asegurar que nuestra lectura no sea solo un ejercicio intelectual, sino un verdadero encuentro con Dios y una práctica de comunión, te recomendamos seguir este simple ritmo cada día:</p>' +
        '<ul>' +
          RITMO_STEPS.map(function (st) {
            return '<li><strong>' + esc(st.title) + ':</strong> ' + esc(st.desc) + '</li>';
          }).join('') +
        '</ul>' +
        '<div class="side-quote">Este ritmo nos ayudará a ir más allá de la lectura y a hacer que la Palabra se convierta en oración y en vida compartida.</div>' +
      '</div>' +

      '<div class="page-break">' +
        '<h2>PLAN DE LECTURAS · ' + esc(monthName.toUpperCase()) + ' 2027</h2>' +
        '<table><thead><tr><th>Día</th><th>Fecha</th><th>Lectura Asignada</th><th style="text-align:center;">Leído</th></tr></thead><tbody>' +
          monthRows.join('') +
        '</tbody></table>' +
      '</div>' +
      '<script>window.onload=function(){setTimeout(function(){window.print();},260);};<\/script>' +
      '</body></html>'
    );
    w.document.close();
  }

  async function copyOrOpenDailyWhatsapp(openWa) {
    var d = getActiveDayPayload();
    var lines = [
      '📖 *PLAN DEVOCIONAL 2027 · DÍA ' + d.dayNum + '*',
      '📅 ' + d.dateLong,
      '',
      '✨ *Lectura de hoy:* ' + d.reading,
      '',
      '_' + d.verseText + '_ — *' + d.verseRef + '*'
    ];
    if (d.note) {
      lines.push('', d.note);
    }
    if (STATE.genIncludeRitmo) {
      lines.push(
        '',
        '🕊️ *Ritmo diario:* Silencio (1 min) · Lectura · Retener y aplicar (2 min) · Orar la Palabra · Interceder por tus 5 personas · Compartir en el grupo.'
      );
    }
    lines.push('', '📲 Registrá tu avance en: https://www.plandevocional.com.ar');
    var msg = lines.join('\n');

    if (openWa) {
      window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank', 'noopener,noreferrer');
      return;
    }

    var copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(msg);
        copied = true;
      }
    } catch (_e) {}
    if (!copied) {
      try {
        var ta = document.createElement('textarea');
        ta.value = msg;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = Boolean(document.execCommand('copy'));
        document.body.removeChild(ta);
      } catch (_e2) {}
    }
    STATE.feedback = copied
      ? 'Texto del Día ' + d.dayNum + ' copiado al portapapeles listo para pegar en WhatsApp.'
      : 'No se pudo copiar automáticamente.';
    STATE.isError = !copied;
    render();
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
              '<div class="ms-pd-field"><label>Fecha de registro</label><input class="ms-pd-input" type="date" min="2027-01-01" name="startDate" value="' + esc(reader.joinedDate || reader.startDate) + '" required></div>' +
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

  function renderSubmenuView() {
    STATE.container.innerHTML =
      '<div class="modules-grid" aria-label="Módulos de Plan Devocional">' +
        SUBMODULES.map(function (s) {
          return (
            '<article class="module-card" role="button" tabindex="0" data-pd-sub="' + esc(s.key) + '">' +
              '<div class="module-icon" aria-hidden="true">' +
                '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  s.icon +
                '</svg>' +
              '</div>' +
              '<h3>' + esc(s.label) + '</h3>' +
            '</article>'
          );
        }).join('') +
      '</div>';

    STATE.container.querySelectorAll('[data-pd-sub]').forEach(function (card) {
      var key = card.getAttribute('data-pd-sub');
      function openSub() {
        STATE.subView = key;
        STATE.feedback = '';
        render();
      }
      card.addEventListener('click', openSub);
      card.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openSub();
        }
      });
    });
  }

  function renderUsuariosView() {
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
        '<div class="ms-pd-subbar">' +
          '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-back-sub">← Volver a Plan Devocional</button>' +
          '<strong style="font-size:14px;color:#112D3A;">Usuarios Registrados</strong>' +
        '</div>' +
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

    bindUsuariosEvents();
  }

  function renderMaterialesView() {
    var d = getActiveDayPayload();
    var monthName = MONTHS_ES[d.dObj.getMonth()];

    STATE.container.innerHTML =
      '<div class="ms-pd-wrap">' +
        '<div class="ms-pd-subbar">' +
          '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-back-sub">← Volver a Plan Devocional</button>' +
          '<strong style="font-size:14px;color:#112D3A;">PDF / JPG Diarios · WhatsApp y Canal</strong>' +
        '</div>' +
        (STATE.feedback
          ? '<div class="ms-pd-alert-banner ' + (STATE.isError ? 'err' : 'ok') + '">' +
              '<span>' + esc(STATE.feedback) + '</span>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline ms-pd-btn-sm" id="ms-pd-clear-fb">Cerrar</button>' +
            '</div>'
          : '') +

        '<div class="ms-pd-gen-layout">' +
          // Columna izquierda: controles
          '<div class="ms-pd-panel" style="display:grid;gap:14px;">' +
            '<div class="ms-pd-nav-3col">' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-gen-prev"' + (d.dayNum <= 1 ? ' disabled' : '') + '>← Día Anterior</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-gen-today">Día 1 / Hoy</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-gen-next"' + (d.dayNum >= 365 ? ' disabled' : '') + '>Día Siguiente →</button>' +
            '</div>' +

            '<div class="ms-pd-form-grid" style="margin-bottom:0;">' +
              '<div class="ms-pd-field">' +
                '<label for="ms-pd-gen-date">Fecha del Plan (2027)</label>' +
                '<input id="ms-pd-gen-date" type="date" min="2027-01-01" max="2027-12-31" class="ms-pd-input" value="' + esc(d.dateIso) + '">' +
              '</div>' +
              '<div class="ms-pd-field">' +
                '<label for="ms-pd-gen-day">Día del Plan (1 a 365)</label>' +
                '<input id="ms-pd-gen-day" type="number" min="1" max="365" class="ms-pd-input" value="' + esc(d.dayNum) + '">' +
              '</div>' +
            '</div>' +

            '<div class="ms-pd-form-grid" style="margin-bottom:0;">' +
              '<div class="ms-pd-field">' +
                '<label for="ms-pd-gen-vref">Cita bíblica (opcional)</label>' +
                '<input id="ms-pd-gen-vref" type="text" class="ms-pd-input" placeholder="' + esc(d.verseRef) + '" value="' + esc(STATE.genCustomVerseRef) + '">' +
              '</div>' +
              '<div class="ms-pd-field">' +
                '<label for="ms-pd-gen-vtxt">Versículo destacado (opcional)</label>' +
                '<input id="ms-pd-gen-vtxt" type="text" class="ms-pd-input" placeholder="Automático del día" value="' + esc(STATE.genCustomVerseText) + '">' +
              '</div>' +
            '</div>' +

            '<div class="ms-pd-field">' +
              '<label for="ms-pd-gen-note">Mensaje / Palabra de aliento para el grupo (opcional)</label>' +
              '<textarea id="ms-pd-gen-note" class="ms-pd-textarea" placeholder="Ej: ¡Buen día iglesia! Compartí en el grupo qué versículo te habló hoy...">' + esc(STATE.genCustomNote) + '</textarea>' +
            '</div>' +

            '<div style="display:flex;flex-wrap:wrap;gap:14px;font-size:13px;color:#112D3A;">' +
              '<label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;"><input type="checkbox" id="ms-pd-gen-ritmo"' + (STATE.genIncludeRitmo ? ' checked' : '') + '> Incluir Ritmo Devocional Diario (6 pasos)</label>' +
              '<label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;"><input type="checkbox" id="ms-pd-gen-hechos"' + (STATE.genIncludeHechos ? ' checked' : '') + '> Incluir Hechos 2:42</label>' +
            '</div>' +

            '<div class="ms-pd-actions-2x2">' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-gold" id="ms-pd-dl-jpg"' + (STATE.genBusy ? ' disabled' : '') + '>🖼️ Descargar JPG (WhatsApp)</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-primary" id="ms-pd-dl-pdf">📄 Descargar PDF Diario</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-mint" id="ms-pd-wa-send">📲 Enviar por WhatsApp</button>' +
              '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-wa-copy">📋 Copiar Texto WhatsApp</button>' +
            '</div>' +
            '<button type="button" class="ms-pd-btn ms-pd-btn-outline" id="ms-pd-dl-guide" style="width:100%;">📚 PDF Guía de Bienvenida + Plan de ' + esc(monthName) + ' 2027</button>' +
          '</div>' +

          // Columna derecha: vista previa en vivo de la placa JPG
          '<div class="ms-pd-preview-shell">' +
            '<div class="ms-pd-prev-head">' +
              '<img class="ms-pd-prev-logo" src="/plandevocional/logo.jpg" alt="Plan Devocional 2027">' +
              '<div style="font-size:10px;letter-spacing:1.2px;color:#E2C675;font-weight:700;">CENTRO CRISTIANO NUEVA VIDA</div>' +
              '<div style="font-family:Georgia,serif;font-size:19px;font-weight:700;margin:2px 0;">PLAN DEVOCIONAL 2027</div>' +
              '<div style="font-size:11px;color:#E6E1D3;font-weight:600;">DÍA ' + esc(d.dayNum) + ' DE 365 · ' + esc(d.dateLong.toUpperCase()) + '</div>' +
            '</div>' +
            '<div class="ms-pd-prev-body">' +
              '<div style="background:#ffffff;border:2px solid #B99749;border-radius:12px;padding:12px;text-align:center;">' +
                '<div style="font-size:10px;font-weight:800;letter-spacing:1px;color:#8C6F2E;">LECTURA DEL DÍA</div>' +
                '<div style="font-family:Georgia,serif;font-size:20px;font-weight:700;color:#25241D;margin:4px 0;">' + esc(d.reading) + '</div>' +
                '<div style="font-size:11px;color:#5A574B;">' + esc(d.chapters.join(' · ')) + '</div>' +
              '</div>' +
              '<div style="background:#EFEADF;border-left:4px solid #B99749;border-radius:8px;padding:9px 11px;font-family:Georgia,serif;font-style:italic;font-size:12px;line-height:1.45;">' +
                esc(d.verseText) + ' — <strong>' + esc(d.verseRef) + '</strong>' +
              '</div>' +
              (d.note
                ? '<div style="background:#ffffff;border:1px solid #DDD6C3;border-radius:10px;padding:8px 11px;font-size:12px;color:#313026;">' + esc(d.note) + '</div>'
                : '') +
              (STATE.genIncludeRitmo
                ? '<div style="background:#ffffff;border:1px solid #DDD6C3;border-radius:12px;padding:10px 12px;display:grid;gap:5px;">' +
                    '<div style="text-align:center;font-family:Georgia,serif;font-weight:700;font-size:12px;color:#313026;border-bottom:1px solid #B99749;padding-bottom:4px;">EL RITMO DEVOCIONAL DIARIO</div>' +
                    RITMO_STEPS.map(function (st, idx) {
                      return '<div style="font-size:11px;line-height:1.35;color:#25241D;"><strong>' + (idx + 1) + '. ' + esc(st.title) + ':</strong> <span style="color:#5A574B;">' + esc(st.desc) + '</span></div>';
                    }).join('') +
                  '</div>'
                : '') +
            '</div>' +
            '<div style="background:#313026;border-top:2px solid #B99749;padding:10px;text-align:center;">' +
              '<div style="font-size:11.5px;font-weight:700;color:#E2C675;">www.plandevocional.com.ar</div>' +
              (STATE.genIncludeHechos
                ? '<div style="font-size:10px;font-style:italic;color:#D7D2C3;margin-top:2px;">Hechos 2:42 · Enseñanza, comunión, partimiento del pan y oración</div>'
                : '') +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    bindMaterialesEvents();
  }

  function render() {
    if (!STATE.container) return;
    ensureStyles();
    if (STATE.subView === 'usuarios') {
      renderUsuariosView();
    } else if (STATE.subView === 'materiales') {
      renderMaterialesView();
    } else {
      renderSubmenuView();
    }
  }

  function bindBackSubEvent() {
    var backBtn = STATE.container.querySelector('#ms-pd-back-sub');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        STATE.subView = 'menu';
        STATE.feedback = '';
        render();
      });
    }
    var clearFb = STATE.container.querySelector('#ms-pd-clear-fb');
    if (clearFb) {
      clearFb.addEventListener('click', function () {
        STATE.feedback = '';
        render();
      });
    }
  }

  function bindMaterialesEvents() {
    bindBackSubEvent();
    var prevBtn = STATE.container.querySelector('#ms-pd-gen-prev');
    var nextBtn = STATE.container.querySelector('#ms-pd-gen-next');
    var todayBtn = STATE.container.querySelector('#ms-pd-gen-today');
    var dateInp = STATE.container.querySelector('#ms-pd-gen-date');
    var dayInp = STATE.container.querySelector('#ms-pd-gen-day');
    var vRefInp = STATE.container.querySelector('#ms-pd-gen-vref');
    var vTxtInp = STATE.container.querySelector('#ms-pd-gen-vtxt');
    var noteInp = STATE.container.querySelector('#ms-pd-gen-note');
    var ritmoChk = STATE.container.querySelector('#ms-pd-gen-ritmo');
    var hechosChk = STATE.container.querySelector('#ms-pd-gen-hechos');

    if (prevBtn) prevBtn.addEventListener('click', function () { STATE.genDayNum = Math.max(1, STATE.genDayNum - 1); render(); });
    if (nextBtn) nextBtn.addEventListener('click', function () { STATE.genDayNum = Math.min(365, STATE.genDayNum + 1); render(); });
    if (todayBtn) todayBtn.addEventListener('click', function () { STATE.genDayNum = getDefaultGenDayNum(); render(); });
    if (dateInp) dateInp.addEventListener('change', function (ev) { STATE.genDayNum = isoToDayNum2027(ev.target.value); render(); });
    if (dayInp) dayInp.addEventListener('change', function (ev) { STATE.genDayNum = Math.max(1, Math.min(365, Math.round(Number(ev.target.value) || 1))); render(); });
    if (vRefInp) vRefInp.addEventListener('input', function (ev) { STATE.genCustomVerseRef = ev.target.value; render(); var el = STATE.container.querySelector('#ms-pd-gen-vref'); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (_e) {} } });
    if (vTxtInp) vTxtInp.addEventListener('input', function (ev) { STATE.genCustomVerseText = ev.target.value; render(); var el = STATE.container.querySelector('#ms-pd-gen-vtxt'); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (_e) {} } });
    if (noteInp) noteInp.addEventListener('input', function (ev) { STATE.genCustomNote = ev.target.value; render(); var el = STATE.container.querySelector('#ms-pd-gen-note'); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (_e) {} } });
    if (ritmoChk) ritmoChk.addEventListener('change', function (ev) { STATE.genIncludeRitmo = Boolean(ev.target.checked); render(); });
    if (hechosChk) hechosChk.addEventListener('change', function (ev) { STATE.genIncludeHechos = Boolean(ev.target.checked); render(); });

    var dlJpg = STATE.container.querySelector('#ms-pd-dl-jpg');
    if (dlJpg) dlJpg.addEventListener('click', downloadDailyJpg);
    var dlPdf = STATE.container.querySelector('#ms-pd-dl-pdf');
    if (dlPdf) dlPdf.addEventListener('click', downloadDailyPdf);
    var dlGuide = STATE.container.querySelector('#ms-pd-dl-guide');
    if (dlGuide) dlGuide.addEventListener('click', downloadGuideAndMonthPdf);
    var waSend = STATE.container.querySelector('#ms-pd-wa-send');
    if (waSend) waSend.addEventListener('click', function () { copyOrOpenDailyWhatsapp(true); });
    var waCopy = STATE.container.querySelector('#ms-pd-wa-copy');
    if (waCopy) waCopy.addEventListener('click', function () { copyOrOpenDailyWhatsapp(false); });
  }

  function bindUsuariosEvents() {
    bindBackSubEvent();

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
    STATE.subView = 'menu';
    STATE.feedback = '';
    STATE.isError = false;
    await loadData(false);
  };
})();
