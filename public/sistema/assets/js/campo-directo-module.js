/* ==========================================================================
   MÓDULO "CAMPO DIRECTO" — MINISISTEMA ERP
   Gestión integral de la App y Ecosistema Campo Directo:
   1. Cotizaciones (Recibidas y Enviadas)
   2. Catálogo de Insumos (902) y Semillas (213 variedades) con Búsqueda Web IA de Fotos
   3. Fábricas de Insumos (35) y Criaderos de Semillas (9) con Credenciales Gestionables
   4. Productores y Establecimientos Agropecuarios
   5. Condiciones y Medios de Pago
   6. Configuración y Conectividad App
   ========================================================================== */
(function () {
  'use strict';

  var PAGE_SIZE = 25;

  var STATE = {
    activeSubmodule: 'cotizaciones',
    // Filtros Cotizaciones
    quoteSearch: '',
    filterStatus: '',
    filterType: '',
    // Filtros Catálogo
    catalogRubro: 'Insumos', // 'Insumos' | 'Semillas' | 'Todos'
    catalogSearch: '',
    catalogEmpresa: '',
    catalogCategoria: '',
    catalogPhotoFilter: '', // '' | 'with' | 'without'
    catalogPage: 1,
    // Filtros Fábricas / Criaderos
    empresaRubro: 'Todos', // 'Todos' | 'Insumos' | 'Semillas'
    empresaSearch: '',
    revealedPassIds: {},
    // Datos
    data: {
      cotizaciones: [],
      productos: [],
      empresas: [],
      productores: [],
      condicionesPago: [],
      config: {
        appUrl: 'https://campodirecto.ar',
        telefonoSoporte: '+54 9 358 4123456',
        emailSoporte: 'info@campodirecto.ar',
        diasValidezCotizacion: 15,
        autoValidarCuitAfip: true,
        notificarWhatsapp: true,
        notificarEmail: true,
        monedaPredeterminada: 'USD'
      }
    },
    loaded: false
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtMoney(num) {
    var n = Number(num) || 0;
    return n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtInt(num) {
    var n = Number(num) || 0;
    return n.toLocaleString('es-AR');
  }

  function hideAllErpSections() {
    var secs = document.querySelectorAll('.erp-section');
    for (var i = 0; i < secs.length; i++) {
      secs[i].hidden = true;
    }
  }

  function closeToHome() {
    hideAllErpSections();
    if (typeof window.__MS_MEGASISTEMAS_OPEN__ === 'function') {
      window.__MS_MEGASISTEMAS_OPEN__();
      return;
    }
    var inicio = document.getElementById('sec-inicio');
    if (inicio) inicio.hidden = false;
  }

  function isModuleAllowed() {
    if (typeof window.__MS_HAS_MODULE_ACCESS__ === 'function') {
      return Boolean(
        window.__MS_HAS_MODULE_ACCESS__('mega_sistemas', 'mega_sistemas:campodirecto') ||
        window.__MS_HAS_MODULE_ACCESS__('campo_directo')
      );
    }
    var user = typeof window.__MS_GET_ACTIVE_USER__ === 'function' ? window.__MS_GET_ACTIVE_USER__() : null;
    if (!user || !user.username) return false;
    var uName = String(user.username || '').trim().toLowerCase();
    if (uName === 'danielg') return true;
    var allowed = Array.isArray(user.modules) ? user.modules : [];
    return allowed.some(function (k) {
      var s = String(k || '').toLowerCase();
      return s === 'mega_sistemas:campodirecto' || s === 'campo_directo' || s === 'campodirecto' || s.indexOf('campo_directo:') === 0;
    });
  }

  /* --------------------------------------------------------------------------
     ESTILOS PROPIOS DEL MÓDULO (Paleta MiniSistema #112D3A / #56D7A1 + Uniformidad)
     -------------------------------------------------------------------------- */
  function ensureModuleStyles() {
    if (document.getElementById('ms-cd-module-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-cd-module-styles';
    st.textContent =
      '.cd-seg-bar{display:inline-flex;gap:6px;background:#f1f5f9;padding:4px;border-radius:10px;border:1px solid #e2e8f0;}' +
      '.cd-seg-btn{height:32px;padding:0 14px;font-size:12px;font-weight:700;border-radius:7px;border:none;background:transparent;color:#475569;cursor:pointer;white-space:nowrap;transition:all .15s ease;}' +
      '.cd-seg-btn.is-active{background:#112D3A;color:#56D7A1;}' +
      '.cd-toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:14px;}' +
      '.cd-filters-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;}' +
      '.cd-input,.cd-select{height:38px;padding:0 12px;font-size:12.5px;border:1px solid #cbd5e1;border-radius:8px;background:#ffffff;color:#0f172a;box-sizing:border-box;}' +
      '.cd-input:focus,.cd-select:focus{outline:none;border-color:#112D3A;box-shadow:0 0 0 2px rgba(86,215,161,0.28);}' +
      '.cd-btn-primary{height:38px;padding:0 16px;font-size:12.5px;font-weight:700;border-radius:8px;border:1px solid #112D3A;background:#112D3A;color:#ffffff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;}' +
      '.cd-btn-primary:hover{background:#183d4e;}' +
      '.cd-btn-accent{height:38px;padding:0 16px;font-size:12.5px;font-weight:800;border-radius:8px;border:1px solid #3ec48c;background:#56D7A1;color:#112D3A;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;}' +
      '.cd-btn-accent:hover{background:#46c791;}' +
      '.cd-btn-secondary{height:38px;padding:0 14px;font-size:12.5px;font-weight:700;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#112D3A;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;}' +
      '.cd-btn-secondary:hover{background:#f8fafc;border-color:#112D3A;}' +
      '.cd-btn-danger{height:38px;padding:0 14px;font-size:12.5px;font-weight:700;border-radius:8px;border:1px solid #dc2626;background:#dc2626;color:#ffffff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;}' +
      '.cd-act-group{display:inline-flex;gap:6px;align-items:center;justify-content:flex-end;}' +
      '.cd-act-btn{height:30px;min-width:74px;padding:0 10px;font-size:11.5px;font-weight:700;border-radius:6px;border:1px solid transparent;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;}' +
      '.cd-act-btn--edit{background:#112D3A;color:#ffffff;}' +
      '.cd-act-btn--edit:hover{background:#1a4254;}' +
      '.cd-act-btn--del{background:#fef2f2;color:#b91c1c;border-color:#fecaca;}' +
      '.cd-act-btn--del:hover{background:#fee2e2;}' +
      '.cd-act-btn--icon{height:28px;min-width:28px;padding:0 7px;font-size:11px;font-weight:700;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#112D3A;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;}' +
      '.cd-act-btn--icon:hover{border-color:#112D3A;background:#e2e8f0;}' +
      '.cd-table-wrap{overflow-x:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;}' +
      '.cd-table{width:100%;border-collapse:collapse;text-align:left;}' +
      '.cd-table thead tr{background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:11px;text-transform:uppercase;color:#64748b;}' +
      '.cd-table th{padding:10px 12px;font-weight:700;white-space:nowrap;}' +
      '.cd-table td{padding:9px 12px;font-size:12.5px;border-bottom:1px solid #f1f5f9;vertical-align:middle;}' +
      '.cd-thumb{width:42px;height:42px;border-radius:8px;border:1px solid #e2e8f0;background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;}' +
      '.cd-thumb img{width:100%;height:100%;object-fit:contain;display:block;}' +
      '.cd-thumb--empty{background:#f8fafc;color:#94a3b8;font-size:10px;font-weight:700;}' +
      '.cd-pagination{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#475569;flex-wrap:wrap;gap:10px;}' +
      '.cd-modal-backdrop{position:fixed;inset:0;background:rgba(17,45,58,0.62);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;backdrop-filter:blur(2px);}' +
      '.cd-modal-card{background:#ffffff;border-radius:14px;width:100%;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 48px rgba(17,45,58,0.28);border:1px solid #cbd5e1;}' +
      '.cd-modal-header{background:#112D3A;color:#ffffff;padding:16px 22px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;}' +
      '.cd-modal-header h2{margin:0;font-size:16px;font-weight:800;color:#ffffff;}' +
      '.cd-modal-close{width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#ffffff;font-size:18px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;}' +
      '.cd-modal-close:hover{background:rgba(255,255,255,0.18);}' +
      '.cd-modal-body{padding:20px 22px;overflow-y:auto;flex:1;}' +
      '.cd-modal-footer{padding:14px 22px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:10px;flex-shrink:0;}' +
      '.cd-modal-footer button{min-width:130px;}' +
      '.cd-product-layout{display:grid;grid-template-columns:1fr 310px;gap:22px;align-items:start;}' +
      '@media (max-width: 860px){.cd-product-layout{grid-template-columns:1fr;}}' +
      '.cd-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;}' +
      '@media (max-width: 600px){.cd-form-grid{grid-template-columns:1fr;}}' +
      '.cd-field{display:flex;flex-direction:column;gap:5px;}' +
      '.cd-field.span-2{grid-column:1 / -1;}' +
      '.cd-field label{font-size:11.5px;font-weight:700;color:#334155;text-transform:uppercase;letter-spacing:0.02em;}' +
      '.cd-field input,.cd-field select,.cd-field textarea{width:100%;box-sizing:border-box;}' +
      '.cd-field textarea{padding:9px 12px;font-size:12.5px;border:1px solid #cbd5e1;border-radius:8px;resize:vertical;font-family:inherit;}' +
      '.cd-photo-aside{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;}' +
      '.cd-photo-aside-title{font-size:12px;font-weight:800;color:#112D3A;text-transform:uppercase;margin:0 0 12px;letter-spacing:0.03em;}' +
      '.cd-cred-box{margin-top:16px;padding:16px;background:#f0fdf4;border:1.5px solid #86efac;border-radius:10px;}' +
      '.cd-cred-title{font-size:12px;font-weight:800;color:#112D3A;text-transform:uppercase;margin:0 0 12px;display:flex;align-items:center;gap:6px;}' +
      '.cd-inline-group{display:flex;gap:6px;align-items:center;}' +
      '.cd-inline-group input{flex:1;}' +
      '.cd-inline-group button{height:38px;padding:0 11px;font-size:12px;font-weight:700;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#112D3A;cursor:pointer;white-space:nowrap;}' +
      '.cd-inline-group button:hover{border-color:#112D3A;background:#f1f5f9;}' +
      '.cd-toast{position:fixed;bottom:22px;right:22px;z-index:100001;background:#112D3A;color:#ffffff;border:1px solid #56D7A1;padding:12px 18px;border-radius:10px;font-size:13px;font-weight:700;box-shadow:0 12px 28px rgba(17,45,58,0.28);display:flex;align-items:center;gap:10px;max-width:420px;}' +
      '.cd-toast.is-error{background:#991b1b;border-color:#fecaca;}' +
      '.cd-cred-cell{display:flex;flex-direction:column;gap:4px;}' +
      '.cd-cred-row{display:inline-flex;align-items:center;gap:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:#112D3A;}' +
      '.cd-pill{display:inline-flex;align-items:center;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700;white-space:nowrap;}' +
      '.cd-pill--insumo{background:#e0f2fe;color:#0369a1;}' +
      '.cd-pill--semilla{background:#dcfce7;color:#166534;}' +
      '.cd-smart-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px;}' +
      '.cd-smart-thumb{background:#ffffff;border:2px solid #e2e8f0;border-radius:8px;padding:4px;aspect-ratio:1/1;cursor:pointer;display:flex;align-items:center;justify-content:center;overflow:hidden;transition:border-color .15s ease;}' +
      '.cd-smart-thumb:hover,.cd-smart-thumb.is-selected{border-color:#56D7A1;box-shadow:0 0 0 2px rgba(86,215,161,0.35);}' +
      '.cd-smart-thumb img{width:100%;height:100%;object-fit:contain;display:block;}' +
      '.cd-alert-inline{padding:10px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;font-weight:700;margin-bottom:12px;}';
    document.head.appendChild(st);
  }

  /* --------------------------------------------------------------------------
     NOTIFICACIONES Y CONFIRMACIÓN PROPIAS (SIN alert / confirm / prompt NATIVOS)
     -------------------------------------------------------------------------- */
  function showToast(msg, isError) {
    var prev = document.getElementById('ms-cd-toast');
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    var el = document.createElement('div');
    el.id = 'ms-cd-toast';
    el.className = 'cd-toast' + (isError ? ' is-error' : '');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 3400);
  }

  function showConfirmModal(title, message, confirmLabel, onConfirm) {
    var modal = document.createElement('div');
    modal.className = 'cd-modal-backdrop';
    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:440px;">' +
        '<div class="cd-modal-header">' +
          '<h2>' + esc(title) + '</h2>' +
          '<button type="button" class="cd-modal-close" data-close="1">×</button>' +
        '</div>' +
        '<div class="cd-modal-body" style="font-size:13.5px;color:#334155;line-height:1.5;">' + esc(message) + '</div>' +
        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-secondary" data-close="1">Cancelar</button>' +
          '<button type="button" class="cd-btn-danger" data-confirm="1">' + esc(confirmLabel || 'Confirmar') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    function close() {
      if (modal.parentNode) modal.parentNode.removeChild(modal);
    }
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || ev.target.getAttribute('data-close') === '1') close();
      if (ev.target.getAttribute('data-confirm') === '1') {
        close();
        if (onConfirm) onConfirm();
      }
    });
  }

  function copyText(text, label) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast(label || 'Copiado al portapapeles');
      }).catch(function () {
        showToast('No se pudo copiar automáticamente', true);
      });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast(label || 'Copiado al portapapeles'); } catch (e) {}
      document.body.removeChild(ta);
    }
  }

  function normalizeImageFileToWhiteBg(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var size = 500;
          var canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          var pad = 20;
          var maxDim = size - pad * 2;
          var scale = Math.min(maxDim / img.width, maxDim / img.height);
          var w = img.width * scale;
          var h = img.height * scale;
          var x = (size - w) / 2;
          var y = (size - h) / 2;
          ctx.drawImage(img, x, y, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.9));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  /* --------------------------------------------------------------------------
     API CALLS
     -------------------------------------------------------------------------- */
  function fetchCampoDirectoData(callback) {
    fetch('/api/campo-directo?_t=' + Date.now(), {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' }
    })
      .then(function (res) { return res.json(); })
      .then(function (res) {
        if (res && res.success && res.data) {
          STATE.data = res.data;
          STATE.loaded = true;
        }
        if (callback) callback();
      })
      .catch(function (err) {
        console.warn('[campo-directo-module] Error cargando datos:', err);
        if (callback) callback();
      });
  }

  function postApiAction(action, payload, callback) {
    var body = Object.assign({ action: action }, payload);
    fetch('/api/campo-directo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (callback) callback(data);
      })
      .catch(function (err) {
        console.error('[campo-directo-module] API error:', err);
        if (callback) callback({ success: false, error: err.message });
      });
  }

  /* --------------------------------------------------------------------------
     SECCIÓN 1: CAMPO DIRECTO VIVE DENTRO DE MEGA SISTEMAS
     -------------------------------------------------------------------------- */
  function injectHomeCard() {
    var existing = document.getElementById('ms-campo-directo-home-card');
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  /* --------------------------------------------------------------------------
     SECCIÓN 2: MENÚ DE SUBMÓDULOS (Tarjetas canónicas uniformes)
     -------------------------------------------------------------------------- */
  function ensureMenuMounted() {
    var erpMain = document.querySelector('.erp-main');
    if (!erpMain) return;

    var menuSec = document.getElementById('sec-menu-campo-directo');
    if (!menuSec) {
      menuSec = document.createElement('section');
      menuSec.id = 'sec-menu-campo-directo';
      menuSec.className = 'erp-section';
      menuSec.hidden = true;
      menuSec.innerHTML =
        '<div class="module-back-bar">' +
          '<button type="button" class="btn-back-home" id="ms-cd-back-home-btn">← Volver a Mega Sistemas</button>' +
          '<span class="module-breadcrumb">Mega Sistemas · <strong>Campo Directo</strong></span>' +
        '</div>' +
        '<div class="modules-grid" aria-label="Submódulos de Campo Directo">' +
          '<article class="module-card" role="button" tabindex="0" data-cd-sub="cotizaciones">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
                '<polyline points="14 2 14 8 20 8"></polyline>' +
                '<line x1="16" y1="13" x2="8" y2="13"></line>' +
                '<line x1="16" y1="17" x2="8" y2="17"></line>' +
              '</svg>' +
            '</div>' +
            '<h3>Cotizaciones</h3>' +
          '</article>' +

          '<article class="module-card" role="button" tabindex="0" data-cd-sub="catalogo">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M10 2v7.31"></path>' +
                '<path d="M14 9.3V2"></path>' +
                '<path d="M8.5 2h7"></path>' +
                '<path d="M14 9.3a6.5 6.5 0 1 1-4 0"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Insumos y Semillas</h3>' +
          '</article>' +

          '<article class="module-card" role="button" tabindex="0" data-cd-sub="fabricas">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M2 20h20"></path>' +
                '<path d="M6 20V10l10-5v15"></path>' +
                '<path d="M10 14h2"></path>' +
                '<path d="M10 17h2"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Fábricas y Criaderos</h3>' +
          '</article>' +

          '<article class="module-card" role="button" tabindex="0" data-cd-sub="productores">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>' +
                '<circle cx="9" cy="7" r="4"></circle>' +
                '<path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>' +
                '<path d="M16 3.13a4 4 0 0 1 0 7.75"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Productores y Campos</h3>' +
          '</article>' +

          '<article class="module-card" role="button" tabindex="0" data-cd-sub="pagos">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect>' +
                '<line x1="1" y1="10" x2="23" y2="10"></line>' +
              '</svg>' +
            '</div>' +
            '<h3>Medios de Pago</h3>' +
          '</article>' +

          '<article class="module-card" role="button" tabindex="0" data-cd-sub="config">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<circle cx="12" cy="12" r="3"></circle>' +
                '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Configuración</h3>' +
          '</article>' +
        '</div>';

      erpMain.appendChild(menuSec);

      document.getElementById('ms-cd-back-home-btn').addEventListener('click', closeToHome);

      var subCards = menuSec.querySelectorAll('[data-cd-sub]');
      for (var i = 0; i < subCards.length; i++) {
        (function (el) {
          var subKey = el.getAttribute('data-cd-sub');
          el.addEventListener('click', function () {
            openWorkspace(subKey);
          });
          el.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openWorkspace(subKey);
            }
          });
        })(subCards[i]);
      }
    }
  }

  function openModuleMenu() {
    if (!isModuleAllowed()) return;
    ensureModuleStyles();
    hideAllErpSections();
    ensureMenuMounted();
    var menuSec = document.getElementById('sec-menu-campo-directo');
    if (menuSec) menuSec.hidden = false;
    var backBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backBtn) backBtn.hidden = false;
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) {
      topbarModInd.textContent = 'Campo Directo';
      topbarModInd.hidden = false;
    }
    fetchCampoDirectoData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  window.__MS_CAMPODIRECTO_OPEN__ = openModuleMenu;

  /* --------------------------------------------------------------------------
     SECCIÓN 3: ESPACIO DE TRABAJO (WORKSPACE)
     -------------------------------------------------------------------------- */
  function ensureWorkspaceMounted() {
    var erpMain = document.querySelector('.erp-main');
    if (!erpMain) return;

    var workSec = document.getElementById('sec-campo-directo-workspace');
    if (!workSec) {
      workSec = document.createElement('section');
      workSec.id = 'sec-campo-directo-workspace';
      workSec.className = 'erp-section';
      workSec.hidden = true;
      erpMain.appendChild(workSec);
    }
  }

  function getSubmoduleTitle(subKey) {
    var map = {
      cotizaciones: 'Cotizaciones',
      catalogo: 'Catálogo de Insumos y Semillas',
      fabricas: 'Fábricas y Criaderos',
      productores: 'Productores y Establecimientos',
      pagos: 'Medios de Pago',
      config: 'Configuración'
    };
    return map[subKey] || 'Campo Directo';
  }

  function openWorkspace(subKey) {
    ensureModuleStyles();
    STATE.activeSubmodule = subKey || 'cotizaciones';
    hideAllErpSections();
    ensureWorkspaceMounted();
    var workSec = document.getElementById('sec-campo-directo-workspace');
    if (workSec) workSec.hidden = false;
    var backBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backBtn) backBtn.hidden = false;
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) {
      topbarModInd.textContent = 'Campo Directo · ' + getSubmoduleTitle(STATE.activeSubmodule);
      topbarModInd.hidden = false;
    }

    renderWorkspace();
    fetchCampoDirectoData(function () {
      var activeWs = document.getElementById('sec-campo-directo-workspace');
      if (activeWs && !activeWs.hidden && STATE.activeSubmodule === (subKey || 'cotizaciones')) {
        renderWorkspace();
      }
    });
  }

  function renderWorkspace() {
    var workSec = document.getElementById('sec-campo-directo-workspace');
    if (!workSec) return;

    var subKey = STATE.activeSubmodule;
    var subTitle = getSubmoduleTitle(subKey);

    workSec.innerHTML =
      '<div class="module-back-bar">' +
        '<button type="button" class="btn-back-home" id="ms-cd-ws-back-btn">← Volver a Campo Directo</button>' +
        '<span class="module-breadcrumb">Campo Directo · <strong>' + esc(subTitle) + '</strong></span>' +
      '</div>' +

      '<div id="ms-cd-content-area">' +
        renderSubContent(subKey) +
      '</div>';

    document.getElementById('ms-cd-ws-back-btn').addEventListener('click', openModuleMenu);

    bindSubContentEvents(subKey);
  }

  function renderSubContent(subKey) {
    if (subKey === 'cotizaciones') return renderCotizacionesView();
    if (subKey === 'catalogo') return renderCatalogoView();
    if (subKey === 'fabricas') return renderFabricasView();
    if (subKey === 'productores') return renderProductoresView();
    if (subKey === 'pagos') return renderPagosView();
    if (subKey === 'config') return renderConfigView();
    return '';
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 1: COTIZACIONES
     -------------------------------------------------------------------------- */
  function renderCotizacionesView() {
    var list = STATE.data.cotizaciones || [];
    var totalUsd = list.reduce(function (acc, c) { return acc + (Number(c.totalUsd) || 0); }, 0);
    var pendientes = list.filter(function (c) { return c.estado === 'PENDIENTE' || c.estado === 'EN_COTIZACION'; }).length;
    var aprobadas = list.filter(function (c) { return c.estado === 'APROBADA'; }).length;

    return (
      '<div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px;">' +
          '<div style="background:#fff;border:1px solid #e2e8f0;padding:14px;border-radius:10px;">' +
            '<div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;">Total Cotizaciones</div>' +
            '<div style="font-size:22px;font-weight:900;color:#112D3A;margin-top:4px;">' + list.length + '</div>' +
          '</div>' +
          '<div style="background:#fff;border:1px solid #e2e8f0;padding:14px;border-radius:10px;">' +
            '<div style="font-size:11px;font-weight:700;color:#d97706;text-transform:uppercase;">Pendientes / En Curso</div>' +
            '<div style="font-size:22px;font-weight:900;color:#d97706;margin-top:4px;">' + pendientes + '</div>' +
          '</div>' +
          '<div style="background:#fff;border:1px solid #e2e8f0;padding:14px;border-radius:10px;">' +
            '<div style="font-size:11px;font-weight:700;color:#059669;text-transform:uppercase;">Aprobadas</div>' +
            '<div style="font-size:22px;font-weight:900;color:#059669;margin-top:4px;">' + aprobadas + '</div>' +
          '</div>' +
          '<div style="background:#fff;border:1px solid #e2e8f0;padding:14px;border-radius:10px;">' +
            '<div style="font-size:11px;font-weight:700;color:#0284c7;text-transform:uppercase;">Volumen Cotizado</div>' +
            '<div style="font-size:20px;font-weight:900;color:#0284c7;margin-top:4px;">USD ' + fmtMoney(totalUsd) + '</div>' +
          '</div>' +
        '</div>' +

        '<div class="cd-filters-row">' +
          '<input type="text" id="ms-cd-quote-search" class="cd-input" placeholder="Buscar por CUIT, Razón Social o N°..." value="' + esc(STATE.quoteSearch) + '" style="min-width:260px;flex:1;max-width:360px;" />' +
          '<select id="ms-cd-quote-filter-type" class="cd-select">' +
            '<option value="">Todos los tipos</option>' +
            '<option value="RECIBIDA"' + (STATE.filterType === 'RECIBIDA' ? ' selected' : '') + '>Recibidas</option>' +
            '<option value="ENVIADA"' + (STATE.filterType === 'ENVIADA' ? ' selected' : '') + '>Enviadas</option>' +
          '</select>' +
          '<select id="ms-cd-quote-filter-status" class="cd-select">' +
            '<option value="">Todos los estados</option>' +
            '<option value="PENDIENTE"' + (STATE.filterStatus === 'PENDIENTE' ? ' selected' : '') + '>Pendiente</option>' +
            '<option value="EN_COTIZACION"' + (STATE.filterStatus === 'EN_COTIZACION' ? ' selected' : '') + '>En Cotización</option>' +
            '<option value="APROBADA"' + (STATE.filterStatus === 'APROBADA' ? ' selected' : '') + '>Aprobada</option>' +
            '<option value="RECHAZADA"' + (STATE.filterStatus === 'RECHAZADA' ? ' selected' : '') + '>Rechazada</option>' +
            '<option value="FACTURADA"' + (STATE.filterStatus === 'FACTURADA' ? ' selected' : '') + '>Facturada</option>' +
          '</select>' +
          '<button type="button" id="ms-cd-btn-refresh-quotes" class="cd-btn-secondary">↻ Actualizar</button>' +
        '</div>' +

        '<div class="cd-table-wrap">' +
          '<table class="cd-table">' +
            '<thead>' +
              '<tr>' +
                '<th>Número</th>' +
                '<th>Fecha</th>' +
                '<th>Tipo</th>' +
                '<th>Productor / CUIT</th>' +
                '<th>Establecimiento</th>' +
                '<th>Total USD</th>' +
                '<th>Forma de Pago</th>' +
                '<th>Estado</th>' +
                '<th style="text-align:right;">Acciones</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody id="ms-cd-quotes-tbody">' + renderCotizacionesRows() + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCotizacionesRows() {
    var list = STATE.data.cotizaciones || [];
    var q = (STATE.quoteSearch || '').trim().toLowerCase();
    var filtered = list.filter(function (c) {
      if (STATE.filterType && c.tipo !== STATE.filterType) return false;
      if (STATE.filterStatus && c.estado !== STATE.filterStatus) return false;
      if (q) {
        return (
          (c.numero && c.numero.toLowerCase().indexOf(q) >= 0) ||
          (c.cuit && c.cuit.indexOf(q) >= 0) ||
          (c.razonSocial && c.razonSocial.toLowerCase().indexOf(q) >= 0) ||
          (c.productorNombre && c.productorNombre.toLowerCase().indexOf(q) >= 0)
        );
      }
      return true;
    });

    if (!filtered.length) {
      return '<tr><td colspan="9" style="text-align:center;padding:28px;color:#94a3b8;">No hay cotizaciones registradas.</td></tr>';
    }

    return filtered.map(function (c) {
      var badgeStyle = 'background:#fef3c7;color:#92400e;';
      if (c.estado === 'APROBADA') badgeStyle = 'background:#d1fae5;color:#065f46;';
      if (c.estado === 'RECHAZADA') badgeStyle = 'background:#fee2e2;color:#991b1b;';
      if (c.estado === 'FACTURADA') badgeStyle = 'background:#e0e7ff;color:#3730a3;';

      return (
        '<tr>' +
          '<td style="font-weight:700;">' + esc(c.numero) + '</td>' +
          '<td>' + esc(c.fecha) + '</td>' +
          '<td><span class="cd-pill" style="background:' + (c.tipo === 'RECIBIDA' ? '#ecfdf5;color:#047857;' : '#eff6ff;color:#1d4ed8;') + '">' + esc(c.tipo) + '</span></td>' +
          '<td><div style="font-weight:700;">' + esc(c.razonSocial || c.productorNombre) + '</div><div style="font-size:11px;color:#64748b;">CUIT: ' + esc(c.cuit) + '</div></td>' +
          '<td>' + esc(c.establecimientoNombre || '-') + '</td>' +
          '<td style="font-weight:800;color:#059669;">USD ' + fmtMoney(c.totalUsd) + '</td>' +
          '<td style="max-width:180px;font-size:11.5px;">' + esc(c.formaPago || '-') + '</td>' +
          '<td><span class="cd-pill" style="' + badgeStyle + '">' + esc(c.estado) + '</span></td>' +
          '<td style="text-align:right;">' +
            '<div class="cd-act-group">' +
              '<button type="button" class="cd-act-btn cd-act-btn--edit btn-action-view-quote" data-id="' + esc(c.id) + '">Ver</button>' +
              '<button type="button" class="cd-act-btn cd-act-btn--edit btn-action-status-quote" data-id="' + esc(c.id) + '" style="background:#059669;">Estado</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 2: CATÁLOGO DE INSUMOS (902) Y SEMILLAS (213)
     -------------------------------------------------------------------------- */
  function getFilteredProducts() {
    var all = STATE.data.productos || [];
    var q = (STATE.catalogSearch || '').trim().toLowerCase();

    return all.filter(function (p) {
      var rubro = p.rubro === 'Semillas' ? 'Semillas' : 'Insumos';
      if (STATE.catalogRubro !== 'Todos' && rubro !== STATE.catalogRubro) return false;
      if (STATE.catalogEmpresa && String(p.empresaNombre || '') !== STATE.catalogEmpresa) return false;
      if (STATE.catalogCategoria && String(p.categoria || '') !== STATE.catalogCategoria) return false;
      if (STATE.catalogPhotoFilter === 'with' && !p.imagenUrl) return false;
      if (STATE.catalogPhotoFilter === 'without' && p.imagenUrl) return false;
      if (q) {
        var hay = (
          (p.nombre || '') + ' ' +
          (p.empresaNombre || '') + ' ' +
          (p.categoria || '') + ' ' +
          (p.principioActivo || '') + ' ' +
          (p.cultivosDestino || '') + ' ' +
          (p.tecnologia || '')
        ).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function renderCatalogoView() {
    var all = STATE.data.productos || [];
    var insCount = 0;
    var semCount = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].rubro === 'Semillas') semCount++;
      else insCount++;
    }

    var scoped = all.filter(function (p) {
      var r = p.rubro === 'Semillas' ? 'Semillas' : 'Insumos';
      return STATE.catalogRubro === 'Todos' || r === STATE.catalogRubro;
    });

    var empresasSet = {};
    var catsSet = {};
    for (var j = 0; j < scoped.length; j++) {
      if (scoped[j].empresaNombre) empresasSet[scoped[j].empresaNombre] = true;
      if (scoped[j].categoria) catsSet[scoped[j].categoria] = true;
    }
    var empresasList = Object.keys(empresasSet).sort();
    var catsList = Object.keys(catsSet).sort();

    var isSem = STATE.catalogRubro === 'Semillas';

    return (
      '<div>' +
        '<div class="cd-toolbar">' +
          '<div class="cd-seg-bar" role="tablist">' +
            '<button type="button" class="cd-seg-btn' + (STATE.catalogRubro === 'Insumos' ? ' is-active' : '') + '" data-cd-cat-rubro="Insumos">Insumos (' + fmtInt(insCount) + ')</button>' +
            '<button type="button" class="cd-seg-btn' + (STATE.catalogRubro === 'Semillas' ? ' is-active' : '') + '" data-cd-cat-rubro="Semillas">Semillas / Variedades (' + fmtInt(semCount) + ')</button>' +
            '<button type="button" class="cd-seg-btn' + (STATE.catalogRubro === 'Todos' ? ' is-active' : '') + '" data-cd-cat-rubro="Todos">Todos (' + fmtInt(all.length) + ')</button>' +
          '</div>' +
          '<button type="button" id="ms-cd-btn-new-prod" class="cd-btn-accent">+ Nuevo ' + (isSem ? 'Variedad' : 'Producto') + '</button>' +
        '</div>' +

        '<div class="cd-filters-row">' +
          '<input type="text" id="ms-cd-prod-search" class="cd-input" placeholder="' + (isSem ? 'Buscar variedad, criadero, cultivo o tecnología...' : 'Buscar producto, empresa, principio activo o cultivo...') + '" value="' + esc(STATE.catalogSearch) + '" style="flex:1;min-width:240px;" />' +
          '<select id="ms-cd-prod-filter-emp" class="cd-select" style="max-width:220px;">' +
            '<option value="">' + (isSem ? 'Todos los criaderos (' + empresasList.length + ')' : 'Todas las empresas (' + empresasList.length + ')') + '</option>' +
            empresasList.map(function (emp) {
              return '<option value="' + esc(emp) + '"' + (STATE.catalogEmpresa === emp ? ' selected' : '') + '>' + esc(emp) + '</option>';
            }).join('') +
          '</select>' +
          '<select id="ms-cd-prod-filter-cat" class="cd-select" style="max-width:220px;">' +
            '<option value="">' + (isSem ? 'Todos los cultivos (' + catsList.length + ')' : 'Todas las categorías (' + catsList.length + ')') + '</option>' +
            catsList.map(function (c) {
              return '<option value="' + esc(c) + '"' + (STATE.catalogCategoria === c ? ' selected' : '') + '>' + esc(c) + '</option>';
            }).join('') +
          '</select>' +
          '<select id="ms-cd-prod-filter-photo" class="cd-select">' +
            '<option value="">Foto: Todas</option>' +
            '<option value="with"' + (STATE.catalogPhotoFilter === 'with' ? ' selected' : '') + '>Con fotografía</option>' +
            '<option value="without"' + (STATE.catalogPhotoFilter === 'without' ? ' selected' : '') + '>Sin fotografía</option>' +
          '</select>' +
        '</div>' +

        '<div class="cd-table-wrap" id="ms-cd-prod-table-container">' +
          renderCatalogoTableInner() +
        '</div>' +
      '</div>'
    );
  }

  function renderCatalogoTableInner() {
    var filtered = getFilteredProducts();
    var total = filtered.length;
    var totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (STATE.catalogPage > totalPages) STATE.catalogPage = totalPages;
    if (STATE.catalogPage < 1) STATE.catalogPage = 1;

    var startIdx = (STATE.catalogPage - 1) * PAGE_SIZE;
    var pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);
    var isSem = STATE.catalogRubro === 'Semillas';

    var rowsHtml = pageItems.map(function (p) {
      var thumbHtml = p.imagenUrl
        ? '<div class="cd-thumb"><img src="' + esc(p.imagenUrl) + '" alt="' + esc(p.nombre) + '" loading="lazy" onerror="this.parentNode.classList.add(\'cd-thumb--empty\');this.parentNode.innerHTML=\'S/F\';"></div>'
        : '<div class="cd-thumb cd-thumb--empty">S/F</div>';

      var rubroPill = p.rubro === 'Semillas'
        ? '<span class="cd-pill cd-pill--semilla">Semilla</span>'
        : '<span class="cd-pill cd-pill--insumo">Insumo</span>';

      return (
        '<tr>' +
          '<td style="width:54px;">' + thumbHtml + '</td>' +
          '<td>' +
            '<div style="font-weight:800;color:#112D3A;">' + esc(p.nombre) + '</div>' +
            (STATE.catalogRubro === 'Todos' ? '<div style="margin-top:3px;">' + rubroPill + '</div>' : '') +
          '</td>' +
          '<td style="font-weight:700;color:#1e293b;">' + esc(p.empresaNombre || '-') + '</td>' +
          '<td><span class="cd-pill" style="background:#f1f5f9;color:#334155;">' + esc(p.categoria || '-') + '</span></td>' +
          '<td style="color:#475569;max-width:220px;">' + esc(p.rubro === 'Semillas' ? (p.tecnologia || p.principioActivo || '-') : (p.principioActivo || '-')) + '</td>' +
          '<td style="color:#475569;max-width:190px;font-size:11.5px;">' + esc(p.rubro === 'Semillas' ? (p.caracteristicas || '-') : (p.cultivosDestino || '-')) + '</td>' +
          '<td style="font-weight:800;color:#059669;white-space:nowrap;">' + (Number(p.precioDolar) > 0 ? 'USD ' + fmtMoney(p.precioDolar) : '-') + '</td>' +
          '<td style="text-align:right;white-space:nowrap;">' +
            '<div class="cd-act-group">' +
              '<button type="button" class="cd-act-btn cd-act-btn--edit btn-action-edit-prod" data-id="' + esc(p.id) + '">Editar</button>' +
              '<button type="button" class="cd-act-btn cd-act-btn--del btn-action-del-prod" data-id="' + esc(p.id) + '">Eliminar</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<table class="cd-table">' +
        '<thead>' +
          '<tr>' +
            '<th>Foto</th>' +
            '<th>' + (isSem ? 'Variedad' : 'Producto Comercial') + '</th>' +
            '<th>' + (isSem ? 'Criadero' : 'Empresa / Fábrica') + '</th>' +
            '<th>' + (isSem ? 'Cultivo / Especie' : 'Categoría') + '</th>' +
            '<th>' + (isSem ? 'Tecnología' : 'Principio Activo') + '</th>' +
            '<th>' + (isSem ? 'Características' : 'Cultivos') + '</th>' +
            '<th>Precio USD</th>' +
            '<th style="text-align:right;">Acciones</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' +
          (rowsHtml || '<tr><td colspan="8" style="text-align:center;padding:30px;color:#94a3b8;">No se encontraron registros con los filtros actuales.</td></tr>') +
        '</tbody>' +
      '</table>' +
      '<div class="cd-pagination">' +
        '<div>Mostrando <strong>' + (total ? (startIdx + 1) : 0) + '–' + Math.min(startIdx + PAGE_SIZE, total) + '</strong> de <strong>' + fmtInt(total) + '</strong> registros · Página <strong>' + STATE.catalogPage + '</strong> de <strong>' + totalPages + '</strong></div>' +
        '<div style="display:flex;gap:8px;">' +
          '<button type="button" class="cd-btn-secondary" id="ms-cd-page-prev" style="height:32px;min-width:96px;"' + (STATE.catalogPage <= 1 ? ' disabled' : '') + '>← Anterior</button>' +
          '<button type="button" class="cd-btn-secondary" id="ms-cd-page-next" style="height:32px;min-width:96px;"' + (STATE.catalogPage >= totalPages ? ' disabled' : '') + '>Siguiente →</button>' +
        '</div>' +
      '</div>'
    );
  }

  function refreshCatalogoTableOnly() {
    var container = document.getElementById('ms-cd-prod-table-container');
    if (!container) return;
    container.innerHTML = renderCatalogoTableInner();
    bindCatalogoTableActions();
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 3: FÁBRICAS DE INSUMOS (35) Y CRIADEROS DE SEMILLAS (9)
     -------------------------------------------------------------------------- */
  function renderFabricasView() {
    var emps = STATE.data.empresas || [];
    var insCount = 0;
    var semCount = 0;
    for (var i = 0; i < emps.length; i++) {
      if (emps[i].rubroPrincipal === 'Semillas') semCount++;
      else insCount++;
    }

    return (
      '<div>' +
        '<div class="cd-toolbar">' +
          '<div class="cd-seg-bar" role="tablist">' +
            '<button type="button" class="cd-seg-btn' + (STATE.empresaRubro === 'Todos' ? ' is-active' : '') + '" data-cd-emp-rubro="Todos">Todas (' + emps.length + ')</button>' +
            '<button type="button" class="cd-seg-btn' + (STATE.empresaRubro === 'Insumos' ? ' is-active' : '') + '" data-cd-emp-rubro="Insumos">Fábricas Insumos (' + insCount + ')</button>' +
            '<button type="button" class="cd-seg-btn' + (STATE.empresaRubro === 'Semillas' ? ' is-active' : '') + '" data-cd-emp-rubro="Semillas">Criaderos Semillas (' + semCount + ')</button>' +
          '</div>' +
          '<button type="button" id="ms-cd-btn-new-emp" class="cd-btn-accent">+ Nueva Empresa</button>' +
        '</div>' +

        '<div class="cd-filters-row">' +
          '<input type="text" id="ms-cd-emp-search" class="cd-input" placeholder="Buscar por empresa, razón social, CUIT, usuario o localidad..." value="' + esc(STATE.empresaSearch) + '" style="flex:1;min-width:260px;max-width:460px;" />' +
        '</div>' +

        '<div class="cd-table-wrap" id="ms-cd-emp-table-container">' +
          renderFabricasTableInner() +
        '</div>' +
      '</div>'
    );
  }

  function renderFabricasTableInner() {
    var emps = STATE.data.empresas || [];
    var q = (STATE.empresaSearch || '').trim().toLowerCase();

    var filtered = emps.filter(function (e) {
      var rub = e.rubroPrincipal === 'Semillas' ? 'Semillas' : 'Insumos';
      if (STATE.empresaRubro !== 'Todos' && rub !== STATE.empresaRubro) return false;
      if (q) {
        var hay = (
          (e.nombre || '') + ' ' +
          (e.razonSocial || '') + ' ' +
          (e.cuit || '') + ' ' +
          (e.usuario || '') + ' ' +
          (e.localidad || '') + ' ' +
          (e.provincia || '')
        ).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    var rows = filtered.map(function (e) {
      var isSem = e.rubroPrincipal === 'Semillas';
      var isRevealed = Boolean(STATE.revealedPassIds[e.id]);
      var passDisplay = e.claveActiva ? (isRevealed ? e.claveActiva : '••••••••••') : 'Sin asignar';

      return (
        '<tr>' +
          '<td>' +
            '<div style="font-weight:800;color:#112D3A;">' + esc(e.nombre) + '</div>' +
            (e.razonSocial && e.razonSocial !== e.nombre ? '<div style="font-size:11px;color:#64748b;">' + esc(e.razonSocial) + '</div>' : '') +
          '</td>' +
          '<td><span class="cd-pill ' + (isSem ? 'cd-pill--semilla' : 'cd-pill--insumo') + '">' + (isSem ? 'Criadero' : 'Insumos') + '</span></td>' +
          '<td style="color:#475569;white-space:nowrap;">' + esc(e.cuit || '-') + '</td>' +
          '<td>' +
            '<div style="font-weight:600;color:#1e293b;">' + esc(e.contacto || '-') + '</div>' +
            '<div style="font-size:11px;color:#0284c7;">' + esc(e.email || '-') + '</div>' +
          '</td>' +
          '<td>' +
            '<div class="cd-cred-cell">' +
              '<div class="cd-cred-row"><strong>Usr:</strong> ' + esc(e.usuario || '—') + '</div>' +
              '<div class="cd-cred-row">' +
                '<strong>Key:</strong> <span>' + esc(passDisplay) + '</span>' +
                (e.claveActiva
                  ? '<button type="button" class="cd-act-btn--icon btn-toggle-emp-pass" data-id="' + esc(e.id) + '" title="' + (isRevealed ? 'Ocultar' : 'Ver contraseña') + '">' + (isRevealed ? '🙈' : '👁') + '</button>' +
                    '<button type="button" class="cd-act-btn--icon btn-copy-emp-creds" data-id="' + esc(e.id) + '" title="Copiar usuario y contraseña">📋</button>'
                  : '') +
              '</div>' +
            '</div>' +
          '</td>' +
          '<td style="font-weight:800;color:#112D3A;white-space:nowrap;">' + fmtInt(e.productosCount || 0) + '</td>' +
          '<td>' + (e.activo ? '<span style="color:#059669;font-weight:700;">● Activa</span>' : '<span style="color:#94a3b8;">○ Inactiva</span>') + '</td>' +
          '<td style="text-align:right;white-space:nowrap;">' +
            '<div class="cd-act-group">' +
              '<button type="button" class="cd-act-btn cd-act-btn--edit btn-action-edit-emp" data-id="' + esc(e.id) + '">Editar</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<table class="cd-table">' +
        '<thead>' +
          '<tr>' +
            '<th>Empresa / Razón Social</th>' +
            '<th>Rubro</th>' +
            '<th>CUIT</th>' +
            '<th>Contacto / Email</th>' +
            '<th>Usuario y Contraseña</th>' +
            '<th>Productos</th>' +
            '<th>Estado</th>' +
            '<th style="text-align:right;">Acciones</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' +
          (rows || '<tr><td colspan="8" style="text-align:center;padding:28px;color:#94a3b8;">No se encontraron empresas.</td></tr>') +
        '</tbody>' +
      '</table>'
    );
  }

  function refreshFabricasTableOnly() {
    var container = document.getElementById('ms-cd-emp-table-container');
    if (!container) return;
    container.innerHTML = renderFabricasTableInner();
    bindFabricasTableActions();
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 4: PRODUCTORES Y ESTABLECIMIENTOS
     -------------------------------------------------------------------------- */
  function renderProductoresView() {
    var prods = STATE.data.productores || [];
    var rows = prods.map(function (p) {
      var ests = (p.establecimientos || []).map(function (e) {
        return esc(e.nombre) + (e.hectareas ? ' (' + e.hectareas + ' ha)' : '');
      }).join(', ') || '-';
      var waClean = String(p.whatsapp || '').replace(/\D/g, '');
      var authTag = p.authProvider === 'google'
        ? '<span class="cd-pill" style="background:#eff6ff;color:#1d4ed8;margin-left:4px;">Google</span>'
        : (p.usuario ? '<span class="cd-pill" style="background:#f1f5f9;color:#334155;margin-left:4px;">@' + esc(p.usuario) + '</span>' : '');
      return (
        '<tr>' +
          '<td>' +
            '<div style="font-weight:800;color:#112D3A;">' + esc(p.razonSocial) + authTag + '</div>' +
            '<div style="font-size:11px;color:#64748b;">' + esc(((p.apellidos || '') + ' ' + (p.nombres || '')).trim() || p.email || '') + '</div>' +
          '</td>' +
          '<td><div style="font-weight:700;">' + esc(p.cuit || '-') + '</div>' + (p.validadoAfip ? '<div style="font-size:10px;color:#059669;font-weight:800;">✓ AFIP</div>' : '') + '</td>' +
          '<td>' +
            (waClean ? '<a href="https://wa.me/' + waClean + '" target="_blank" style="color:#059669;font-weight:700;text-decoration:none;">' + esc(p.whatsapp) + ' ↗</a>' : '-') +
            (p.email ? '<div style="font-size:11px;color:#0284c7;">' + esc(p.email) + '</div>' : '') +
          '</td>' +
          '<td>' + esc(p.localidad || '') + (p.provincia ? ', ' + esc(p.provincia) : '') + '</td>' +
          '<td style="font-size:11.5px;color:#475569;max-width:240px;">' + ests + '</td>' +
          '<td style="text-align:right;">' +
            '<div class="cd-act-group">' +
              '<button type="button" class="cd-act-btn cd-act-btn--edit btn-action-edit-productor" data-id="' + esc(p.id) + '">Editar</button>' +
              '<button type="button" class="cd-act-btn cd-act-btn--del btn-action-del-productor" data-id="' + esc(p.id) + '">Eliminar</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div>' +
        '<div class="cd-toolbar">' +
          '<div style="font-size:13px;color:#64748b;">Productores registrados: <strong>' + prods.length + '</strong></div>' +
          '<div style="display:inline-flex;gap:8px;align-items:center;">' +
            '<button type="button" id="ms-cd-btn-refresh-productores" class="cd-btn-secondary">↻ Actualizar</button>' +
            '<button type="button" id="ms-cd-btn-new-productor" class="cd-btn-accent">+ Registrar Productor</button>' +
          '</div>' +
        '</div>' +
        '<div class="cd-table-wrap">' +
          '<table class="cd-table">' +
            '<thead>' +
              '<tr>' +
                '<th>Razón Social / Acceso</th>' +
                '<th>CUIT</th>' +
                '<th>WhatsApp / Email</th>' +
                '<th>Ubicación</th>' +
                '<th>Establecimientos</th>' +
                '<th style="text-align:right;">Acciones</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' + (rows || '<tr><td colspan="6" style="text-align:center;padding:28px;color:#94a3b8;">No hay productores registrados.</td></tr>') + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 5: CONDICIONES Y MEDIOS DE PAGO
     -------------------------------------------------------------------------- */
  function renderPagosView() {
    var pagos = STATE.data.condicionesPago || [];
    var rows = pagos.map(function (p) {
      return (
        '<tr>' +
          '<td><span class="cd-pill" style="background:#f1f5f9;color:#334155;">' + esc(p.tipo) + '</span></td>' +
          '<td style="font-weight:700;color:#112D3A;">' + esc(p.titulo) + '</td>' +
          '<td style="color:#475569;">' + esc(p.descripcion) + '</td>' +
          '<td style="font-weight:700;">' + (p.recargoDescPct > 0 ? '+' + p.recargoDescPct + '%' : p.recargoDescPct < 0 ? p.recargoDescPct + '%' : '0%') + '</td>' +
          '<td>' + (p.activo ? '<span style="color:#059669;font-weight:700;">● Habilitado</span>' : '<span style="color:#94a3b8;">○ Pausado</span>') + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="cd-table-wrap">' +
        '<table class="cd-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Tipo</th>' +
              '<th>Título</th>' +
              '<th>Detalle Comercial</th>' +
              '<th>Ajuste %</th>' +
              '<th>Estado</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  /* --------------------------------------------------------------------------
     SUB-VISTA 6: CONFIGURACIÓN
     -------------------------------------------------------------------------- */
  function renderConfigView() {
    var c = STATE.data.config || {};
    return (
      '<div style="max-width:680px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:22px;">' +
        '<div class="cd-form-grid" style="margin-bottom:16px;">' +
          '<div class="cd-field">' +
            '<label>URL de la App Web</label>' +
            '<input type="text" id="ms-cd-cfg-url" class="cd-input" value="' + esc(c.appUrl || 'https://campodirecto.ar') + '" />' +
          '</div>' +
          '<div class="cd-field">' +
            '<label>Días de Validez Cotizaciones</label>' +
            '<input type="number" id="ms-cd-cfg-dias" class="cd-input" value="' + (c.diasValidezCotizacion || 15) + '" />' +
          '</div>' +
          '<div class="cd-field">' +
            '<label>Teléfono / WhatsApp Soporte</label>' +
            '<input type="text" id="ms-cd-cfg-tel" class="cd-input" value="' + esc(c.telefonoSoporte || '') + '" />' +
          '</div>' +
          '<div class="cd-field">' +
            '<label>Email Soporte</label>' +
            '<input type="email" id="ms-cd-cfg-email" class="cd-input" value="' + esc(c.emailSoporte || '') + '" />' +
          '</div>' +
        '</div>' +
        '<div style="margin-bottom:18px;">' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;cursor:pointer;color:#112D3A;">' +
            '<input type="checkbox" id="ms-cd-cfg-afip" ' + (c.autoValidarCuitAfip ? 'checked' : '') + ' />' +
            'Validar automáticamente CUIT ante AFIP (ARCA)' +
          '</label>' +
        '</div>' +
        '<button type="button" id="ms-cd-btn-save-cfg" class="cd-btn-primary">Guardar Configuración</button>' +
      '</div>'
    );
  }

  /* --------------------------------------------------------------------------
     FICHA DE PRODUCTO (INSUMO O SEMILLA) CON BÚSQUEDA INTELIGENTE DE FOTOS WEB
     -------------------------------------------------------------------------- */
  function openProductModal(productId) {
    var existing = productId
      ? (STATE.data.productos || []).find(function (p) { return p.id === productId; })
      : null;

    var defaultRubro = existing
      ? (existing.rubro === 'Semillas' ? 'Semillas' : 'Insumos')
      : (STATE.catalogRubro === 'Semillas' ? 'Semillas' : 'Insumos');

    var currentImgUrl = existing ? (existing.imagenUrl || '') : '';
    var currentImgSource = existing ? (existing.imagenSource || (currentImgUrl ? 'oficial' : '')) : '';

    var empresasAll = STATE.data.empresas || [];

    function buildEmpresasOptions(rubro, selectedId, selectedName) {
      var list = empresasAll.filter(function (e) {
        return (e.rubroPrincipal === 'Semillas' ? 'Semillas' : 'Insumos') === rubro;
      });
      if (!list.length) list = empresasAll;
      return list.map(function (e) {
        var sel = (selectedId && e.id === selectedId) || (!selectedId && selectedName && e.nombre === selectedName);
        return '<option value="' + esc(e.id) + '" data-name="' + esc(e.nombre) + '"' + (sel ? ' selected' : '') + '>' + esc(e.nombre) + '</option>';
      }).join('');
    }

    var modal = document.createElement('div');
    modal.id = 'ms-cd-product-modal';
    modal.className = 'cd-modal-backdrop';

    var isSemInit = defaultRubro === 'Semillas';

    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:960px;">' +
        '<div class="cd-modal-header">' +
          '<h2>' + (existing ? 'Ficha de Producto · ' + esc(existing.nombre) : 'Nuevo Producto / Variedad') + '</h2>' +
          '<button type="button" class="cd-modal-close" id="cd-pm-close">×</button>' +
        '</div>' +

        '<div class="cd-modal-body">' +
          '<div id="cd-pm-alert" class="cd-alert-inline" hidden></div>' +
          '<div class="cd-product-layout">' +
            // COLUMNA IZQUIERDA: DATOS TÉCNICOS Y COMERCIALES
            '<div class="cd-form-grid">' +
              '<div class="cd-field">' +
                '<label>Rubro *</label>' +
                '<select id="cd-pm-rubro" class="cd-select">' +
                  '<option value="Insumos"' + (defaultRubro === 'Insumos' ? ' selected' : '') + '>Insumos Agropecuarios</option>' +
                  '<option value="Semillas"' + (defaultRubro === 'Semillas' ? ' selected' : '') + '>Semillas / Variedades</option>' +
                '</select>' +
              '</div>' +
              '<div class="cd-field">' +
                '<label id="cd-pm-lbl-emp">' + (isSemInit ? 'Criadero / Semillero *' : 'Empresa / Fábrica *') + '</label>' +
                '<select id="cd-pm-empresa" class="cd-select">' +
                  buildEmpresasOptions(defaultRubro, existing ? existing.empresaId : '', existing ? existing.empresaNombre : '') +
                '</select>' +
              '</div>' +

              '<div class="cd-field span-2">' +
                '<label id="cd-pm-lbl-nombre">' + (isSemInit ? 'Nombre de Variedad / Híbrido *' : 'Nombre Comercial del Producto *') + '</label>' +
                '<input type="text" id="cd-pm-nombre" class="cd-input" value="' + esc(existing ? existing.nombre : '') + '" placeholder="Ej: ARSONEX o DM 46E23" />' +
              '</div>' +

              '<div class="cd-field">' +
                '<label id="cd-pm-lbl-cat">' + (isSemInit ? 'Cultivo / Especie' : 'Categoría') + '</label>' +
                '<input type="text" id="cd-pm-categoria" class="cd-input" value="' + esc(existing ? existing.categoria : '') + '" placeholder="' + (isSemInit ? 'Ej: SOJA, MAÍZ, TRIGO' : 'Ej: HERBICIDA, FUNGICIDA') + '" />' +
              '</div>' +
              '<div class="cd-field">' +
                '<label id="cd-pm-lbl-pa">' + (isSemInit ? 'Tecnología' : 'Principio Activo') + '</label>' +
                '<input type="text" id="cd-pm-pa" class="cd-input" value="' + esc(existing ? (isSemInit ? (existing.tecnologia || existing.principioActivo || '') : (existing.principioActivo || '')) : '') + '" placeholder="' + (isSemInit ? 'Ej: ENLIST, HB4, STS' : 'Ej: GLIFOSATO, ATRAZINA') + '" />' +
              '</div>' +

              '<div class="cd-field span-2">' +
                '<label id="cd-pm-lbl-cultivos">' + (isSemInit ? 'Características Agronómicas' : 'Principales Cultivos') + '</label>' +
                '<input type="text" id="cd-pm-cultivos" class="cd-input" value="' + esc(existing ? (isSemInit ? (existing.caracteristicas || '') : (existing.cultivosDestino || '')) : '') + '" placeholder="' + (isSemInit ? 'Ej: Grupo IV medio, alto potencial' : 'Ej: SOJA, MAÍZ, TRIGO') + '" />' +
              '</div>' +

              '<div class="cd-field">' +
                '<label>Presentación</label>' +
                '<input type="text" id="cd-pm-presentacion" class="cd-input" value="' + esc(existing ? existing.presentacion : (isSemInit ? 'Bolsa Fiscalizada' : 'Bidón / Envase Estándar')) + '" />' +
              '</div>' +
              '<div class="cd-field">' +
                '<label>Precio Referencia (USD)</label>' +
                '<input type="number" step="0.01" min="0" id="cd-pm-precio" class="cd-input" value="' + (existing ? Number(existing.precioDolar || 0) : 0) + '" />' +
              '</div>' +

              '<div class="cd-field">' +
                '<label>Dosis Recomendada</label>' +
                '<input type="text" id="cd-pm-dosis" class="cd-input" value="' + esc(existing ? (existing.dosisRecomendada || '') : '') + '" placeholder="Ej: 1.5 L/ha" />' +
              '</div>' +
              '<div class="cd-field">' +
                '<label>Estado en Catálogo</label>' +
                '<select id="cd-pm-activo" class="cd-select">' +
                  '<option value="1"' + (!existing || existing.activo ? ' selected' : '') + '>Activo</option>' +
                  '<option value="0"' + (existing && !existing.activo ? ' selected' : '') + '>Inactivo</option>' +
                '</select>' +
              '</div>' +
            '</div>' +

            // COLUMNA DERECHA: FOTOGRAFÍA DEL PRODUCTO (ESTILO MÓDULO ARTÍCULOS MINISISTEMA)
            '<aside class="cd-photo-aside">' +
              '<h3 class="cd-photo-aside-title">Fotografía del Producto</h3>' +

              '<div class="product-photo-stage" style="border-color:#112D3A;margin-bottom:8px;">' +
                '<img id="cd-pm-preview-img" class="product-photo-img" alt="Vista previa del producto" />' +
              '</div>' +
              '<span id="cd-pm-img-badge" class="img-source-badge" style="color:#112D3A;"></span>' +

              '<div class="image-actions-stack">' +
                '<button type="button" id="cd-pm-btn-smart-search" class="cd-btn-accent" style="width:100%;">' +
                  '🔍 Búsqueda Inteligente en la Web' +
                '</button>' +
                '<label for="cd-pm-file-upload" class="cd-btn-secondary file-upload-label" style="width:100%;box-sizing:border-box;">' +
                  '📁 Subir Foto' +
                  '<input type="file" id="cd-pm-file-upload" accept="image/*" class="visually-hidden" />' +
                '</label>' +
                '<button type="button" id="cd-pm-btn-clear-img" class="cd-btn-secondary" style="width:100%;color:#b91c1c;border-color:#fecaca;"' + (currentImgUrl ? '' : ' hidden') + '>' +
                  'Quitar Fotografía' +
                '</button>' +
              '</div>' +

              '<div class="cd-field" style="margin-top:10px;">' +
                '<label>URL de Imagen</label>' +
                '<input type="url" id="cd-pm-img-url" class="cd-input" value="' + esc(currentImgUrl) + '" placeholder="https://..." style="height:34px;font-size:11.5px;" />' +
              '</div>' +

              // Panel desplegable de candidatos de búsqueda inteligente en la web
              '<div id="cd-pm-smart-panel" class="smart-candidates-panel" hidden>' +
                '<div class="cd-inline-group" style="margin-bottom:8px;">' +
                  '<input type="text" id="cd-pm-smart-query" class="cd-input" style="height:32px;font-size:11.5px;" placeholder="Término de búsqueda..." />' +
                  '<button type="button" id="cd-pm-smart-go" style="height:32px;padding:0 10px;font-size:11.5px;">Buscar</button>' +
                '</div>' +
                '<div id="cd-pm-smart-grid" class="cd-smart-grid"></div>' +
              '</div>' +
            '</aside>' +
          '</div>' +
        '</div>' +

        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-secondary" id="cd-pm-cancel">Cancelar</button>' +
          '<button type="button" class="cd-btn-primary" id="cd-pm-save">Guardar Producto</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    var fallbackImg = '/sistema/assets/img/icon-192.png';
    var previewImg = document.getElementById('cd-pm-preview-img');
    var badgeEl = document.getElementById('cd-pm-img-badge');
    var clearBtn = document.getElementById('cd-pm-btn-clear-img');
    var imgUrlInput = document.getElementById('cd-pm-img-url');
    var rubroSel = document.getElementById('cd-pm-rubro');
    var empSel = document.getElementById('cd-pm-empresa');

    function updatePhotoPreview() {
      if (!currentImgUrl) {
        previewImg.src = fallbackImg;
        previewImg.style.opacity = '0.28';
        badgeEl.textContent = 'Sin fotografía asignada';
        clearBtn.hidden = true;
      } else {
        previewImg.src = currentImgUrl;
        previewImg.style.opacity = '1';
        previewImg.onerror = function () {
          previewImg.onerror = null;
          previewImg.src = fallbackImg;
          previewImg.style.opacity = '0.28';
        };
        if (currentImgSource === 'oficial') badgeEl.textContent = '✓ Fotografía Oficial';
        else if (currentImgSource === 'upload') badgeEl.textContent = '✓ Fotografía Subida';
        else badgeEl.textContent = '✨ Fotografía Web Inteligente';
        clearBtn.hidden = false;
      }
      imgUrlInput.value = currentImgUrl;
    }

    updatePhotoPreview();

    function close() {
      if (modal.parentNode) modal.parentNode.removeChild(modal);
    }

    document.getElementById('cd-pm-close').addEventListener('click', close);
    document.getElementById('cd-pm-cancel').addEventListener('click', close);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal) close();
    });

    // Cambio de rubro actualiza etiquetas y lista de empresas/criaderos
    rubroSel.addEventListener('change', function () {
      var r = this.value;
      var isSem = r === 'Semillas';
      document.getElementById('cd-pm-lbl-emp').textContent = isSem ? 'Criadero / Semillero *' : 'Empresa / Fábrica *';
      document.getElementById('cd-pm-lbl-nombre').textContent = isSem ? 'Nombre de Variedad / Híbrido *' : 'Nombre Comercial del Producto *';
      document.getElementById('cd-pm-lbl-cat').textContent = isSem ? 'Cultivo / Especie' : 'Categoría';
      document.getElementById('cd-pm-lbl-pa').textContent = isSem ? 'Tecnología' : 'Principio Activo';
      document.getElementById('cd-pm-lbl-cultivos').textContent = isSem ? 'Características Agronómicas' : 'Principales Cultivos';
      empSel.innerHTML = buildEmpresasOptions(r, '', '');
    });

    imgUrlInput.addEventListener('change', function () {
      currentImgUrl = this.value.trim();
      currentImgSource = currentImgUrl ? 'web' : '';
      updatePhotoPreview();
    });

    clearBtn.addEventListener('click', function () {
      currentImgUrl = '';
      currentImgSource = '';
      updatePhotoPreview();
    });

    // BÚSQUEDA INTELIGENTE DE FOTOGRAFÍAS EN LA WEB (Estilo Artículos de MiniSistema)
    function runSmartWebImageSearch(customQuery) {
      var panel = document.getElementById('cd-pm-smart-panel');
      var grid = document.getElementById('cd-pm-smart-grid');
      var qInput = document.getElementById('cd-pm-smart-query');

      var nombre = document.getElementById('cd-pm-nombre').value.trim();
      var empOpt = empSel.options[empSel.selectedIndex];
      var empresa = empOpt ? (empOpt.getAttribute('data-name') || empOpt.textContent || '').trim() : '';
      var categoria = document.getElementById('cd-pm-categoria').value.trim();
      var rubro = rubroSel.value;

      var qTerm = customQuery !== undefined ? customQuery.trim() : ([empresa, nombre].filter(Boolean).join(' ').trim());
      if (!qTerm) {
        showToast('Ingresá el nombre del producto antes de buscar fotografías.', true);
        return;
      }

      qInput.value = qTerm;
      panel.hidden = false;
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:12px;font-size:12px;color:#64748b;">Buscando fotografías en la web...</div>';

      var url = '/api/campo-directo?action=smart_images' +
        '&q=' + encodeURIComponent(qTerm) +
        '&nombre=' + encodeURIComponent(nombre) +
        '&empresa=' + encodeURIComponent(empresa) +
        '&rubro=' + encodeURIComponent(rubro) +
        '&categoria=' + encodeURIComponent(categoria);

      fetch(url, { cache: 'no-store' })
        .then(function (res) { return res.json(); })
        .then(function (json) {
          var candidates = (json && Array.isArray(json.candidates)) ? json.candidates : [];
          if (!candidates.length) {
            grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:10px;font-size:12px;color:#94a3b8;">Sin resultados. Probá ajustando el término.</div>';
            return;
          }
          grid.innerHTML = '';
          candidates.forEach(function (cand) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'cd-smart-thumb' + (currentImgUrl === cand.url ? ' is-selected' : '');
            btn.title = cand.label || 'Elegir fotografía';
            var im = document.createElement('img');
            im.src = cand.url;
            im.alt = cand.label || nombre;
            btn.appendChild(im);
            btn.addEventListener('click', function () {
              currentImgUrl = cand.url;
              currentImgSource = 'web';
              updatePhotoPreview();
              var siblings = grid.querySelectorAll('.cd-smart-thumb');
              for (var s = 0; s < siblings.length; s++) siblings[s].classList.remove('is-selected');
              btn.classList.add('is-selected');
              showToast('Fotografía web seleccionada. Guardá para confirmar.');
            });
            grid.appendChild(btn);
          });
        })
        .catch(function () {
          grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:10px;font-size:12px;color:#b91c1c;">Error consultando búsqueda web.</div>';
        });
    }

    document.getElementById('cd-pm-btn-smart-search').addEventListener('click', function () {
      runSmartWebImageSearch();
    });
    document.getElementById('cd-pm-smart-go').addEventListener('click', function () {
      runSmartWebImageSearch(document.getElementById('cd-pm-smart-query').value);
    });
    document.getElementById('cd-pm-smart-query').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        runSmartWebImageSearch(this.value);
      }
    });

    // SUBIDA LOCAL DE FOTO CON FONDO BLANCO (Estilo Artículos de MiniSistema)
    document.getElementById('cd-pm-file-upload').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      normalizeImageFileToWhiteBg(file)
        .then(function (whiteDataUrl) {
          currentImgUrl = whiteDataUrl;
          currentImgSource = 'upload';
          updatePhotoPreview();
          return fetch('/api/campo-directo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'upload_product_image', dataUrl: whiteDataUrl })
          }).then(function (r) { return r.json(); });
        })
        .then(function (json) {
          if (json && json.success && json.imageUrl) {
            currentImgUrl = json.imageUrl;
            currentImgSource = 'upload';
            updatePhotoPreview();
            showToast('Fotografía subida correctamente.');
          }
        })
        .catch(function () {
          showToast('No se pudo procesar la imagen seleccionada.', true);
        })
        .finally(function () {
          e.target.value = '';
        });
    });

    // GUARDAR PRODUCTO
    document.getElementById('cd-pm-save').addEventListener('click', function () {
      var saveBtn = this;
      var alertBox = document.getElementById('cd-pm-alert');
      alertBox.hidden = true;

      var nombre = document.getElementById('cd-pm-nombre').value.trim();
      if (!nombre) {
        alertBox.textContent = 'El nombre comercial o variedad es obligatorio.';
        alertBox.hidden = false;
        return;
      }

      var r = rubroSel.value;
      var isSem = r === 'Semillas';
      var empOpt = empSel.options[empSel.selectedIndex];
      var empId = empSel.value;
      var empName = empOpt ? (empOpt.getAttribute('data-name') || empOpt.textContent || '').trim() : '';
      var catVal = document.getElementById('cd-pm-categoria').value.trim();
      var paVal = document.getElementById('cd-pm-pa').value.trim();
      var cultVal = document.getElementById('cd-pm-cultivos').value.trim();

      var payload = {
        id: existing ? existing.id : '',
        rubro: r,
        nombre: nombre,
        categoria: catVal || (isSem ? 'SOJA' : 'INSUMOS'),
        principioActivo: paVal || '-',
        formulacion: existing ? existing.formulacion : (isSem ? cultVal : catVal),
        empresaId: empId,
        empresaNombre: empName,
        presentacion: document.getElementById('cd-pm-presentacion').value.trim(),
        precioDolar: parseFloat(document.getElementById('cd-pm-precio').value) || 0,
        activo: document.getElementById('cd-pm-activo').value === '1',
        dosisRecomendada: document.getElementById('cd-pm-dosis').value.trim(),
        cultivosDestino: isSem ? catVal : cultVal,
        cultivoSemilla: isSem ? catVal : '',
        tecnologia: isSem ? paVal : '',
        caracteristicas: isSem ? cultVal : '',
        imagenUrl: currentImgUrl,
        imagenSource: currentImgSource
      };

      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando...';

      postApiAction('save_producto', { producto: payload }, function (res) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Guardar Producto';
        if (res && res.success) {
          var saved = res.producto || payload;
          var list = STATE.data.productos || [];
          var idx = list.findIndex(function (x) { return x.id === saved.id; });
          if (idx >= 0) list[idx] = saved;
          else list.unshift(saved);
          close();
          showToast('Producto guardado correctamente.');
          refreshCatalogoTableOnly();
          // Actualizar conteos en pestañas
          fetchCampoDirectoData(renderWorkspace);
        } else {
          alertBox.textContent = (res && res.error) || 'Error al guardar producto.';
          alertBox.hidden = false;
        }
      });
    });
  }

  /* --------------------------------------------------------------------------
     FICHA DE FÁBRICA / CRIADERO CON USUARIO Y CONTRASEÑA GESTIONABLES
     -------------------------------------------------------------------------- */
  function openEmpresaModal(empresaId) {
    var existing = empresaId
      ? (STATE.data.empresas || []).find(function (e) { return e.id === empresaId; })
      : null;

    var defaultRubro = existing
      ? (existing.rubroPrincipal === 'Semillas' ? 'Semillas' : 'Insumos')
      : (STATE.empresaRubro === 'Semillas' ? 'Semillas' : 'Insumos');

    var modal = document.createElement('div');
    modal.id = 'ms-cd-empresa-modal';
    modal.className = 'cd-modal-backdrop';

    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:720px;">' +
        '<div class="cd-modal-header">' +
          '<h2>' + (existing ? 'Ficha de ' + (existing.rubroPrincipal === 'Semillas' ? 'Criadero' : 'Fábrica') + ' · ' + esc(existing.nombre) : 'Nueva Fábrica / Criadero') + '</h2>' +
          '<button type="button" class="cd-modal-close" id="cd-em-close">×</button>' +
        '</div>' +

        '<div class="cd-modal-body">' +
          '<div id="cd-em-alert" class="cd-alert-inline" hidden></div>' +

          '<div class="cd-form-grid">' +
            '<div class="cd-field">' +
              '<label>Rubro Principal *</label>' +
              '<select id="cd-em-rubro" class="cd-select">' +
                '<option value="Insumos"' + (defaultRubro === 'Insumos' ? ' selected' : '') + '>Fábrica de Insumos</option>' +
                '<option value="Semillas"' + (defaultRubro === 'Semillas' ? ' selected' : '') + '>Criadero de Semillas</option>' +
              '</select>' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Estado</label>' +
              '<select id="cd-em-activo" class="cd-select">' +
                '<option value="1"' + (!existing || existing.activo ? ' selected' : '') + '>Activa</option>' +
                '<option value="0"' + (existing && !existing.activo ? ' selected' : '') + '>Inactiva</option>' +
              '</select>' +
            '</div>' +

            '<div class="cd-field">' +
              '<label>Marca / Nombre Comercial *</label>' +
              '<input type="text" id="cd-em-nombre" class="cd-input" value="' + esc(existing ? existing.nombre : '') + '" placeholder="Ej: ADAMA o DON MARIO" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Razón Social</label>' +
              '<input type="text" id="cd-em-razon" class="cd-input" value="' + esc(existing ? (existing.razonSocial || '') : '') + '" placeholder="Ej: ADAMA ARGENTINA S.A." />' +
            '</div>' +

            '<div class="cd-field">' +
              '<label>CUIT</label>' +
              '<input type="text" id="cd-em-cuit" class="cd-input" value="' + esc(existing ? (existing.cuit || '') : '') + '" placeholder="30-00000000-0" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Contacto Comercial</label>' +
              '<input type="text" id="cd-em-contacto" class="cd-input" value="' + esc(existing ? (existing.contacto || '') : '') + '" />' +
            '</div>' +

            '<div class="cd-field">' +
              '<label>Teléfono / WhatsApp</label>' +
              '<input type="text" id="cd-em-tel" class="cd-input" value="' + esc(existing ? (existing.telefono || '') : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Email Comercial</label>' +
              '<input type="email" id="cd-em-email" class="cd-input" value="' + esc(existing ? (existing.email || '') : '') + '" />' +
            '</div>' +

            '<div class="cd-field span-2">' +
              '<label>Dirección</label>' +
              '<input type="text" id="cd-em-dir" class="cd-input" value="' + esc(existing ? (existing.direccion || '') : '') + '" />' +
            '</div>' +

            '<div class="cd-field">' +
              '<label>Localidad</label>' +
              '<input type="text" id="cd-em-loc" class="cd-input" value="' + esc(existing ? (existing.localidad || '') : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Provincia</label>' +
              '<input type="text" id="cd-em-prov" class="cd-input" value="' + esc(existing ? (existing.provincia || '') : '') + '" />' +
            '</div>' +
          '</div>' +

          // SECCIÓN CREDENCIALES GESTIONABLES (USUARIO Y CONTRASEÑA DEL PORTAL FÁBRICA)
          '<div class="cd-cred-box">' +
            '<div class="cd-cred-title">🔐 Credenciales de Acceso al Portal Fábrica</div>' +
            '<div class="cd-form-grid">' +
              '<div class="cd-field">' +
                '<label>Usuario de Acceso</label>' +
                '<div class="cd-inline-group">' +
                  '<input type="text" id="cd-em-usuario" class="cd-input" value="' + esc(existing ? (existing.usuario || '') : '') + '" placeholder="fab.empresa" autocomplete="off" />' +
                  '<button type="button" id="cd-em-gen-user" title="Sugerir usuario desde nombre">⚡ Sugerir</button>' +
                '</div>' +
              '</div>' +
              '<div class="cd-field">' +
                '<label>Contraseña Activa</label>' +
                '<div class="cd-inline-group">' +
                  '<input type="password" id="cd-em-clave" class="cd-input" value="' + esc(existing ? (existing.claveActiva || '') : '') + '" placeholder="empresa.2026" autocomplete="new-password" />' +
                  '<button type="button" id="cd-em-toggle-pass" title="Mostrar / Ocultar contraseña">👁</button>' +
                  '<button type="button" id="cd-em-gen-pass" title="Generar nueva contraseña">⚡ Generar</button>' +
                  '<button type="button" id="cd-em-copy-creds" title="Copiar usuario y contraseña">📋</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-secondary" id="cd-em-cancel">Cancelar</button>' +
          '<button type="button" class="cd-btn-primary" id="cd-em-save">Guardar Empresa</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    function close() {
      if (modal.parentNode) modal.parentNode.removeChild(modal);
    }

    document.getElementById('cd-em-close').addEventListener('click', close);
    document.getElementById('cd-em-cancel').addEventListener('click', close);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal) close();
    });

    var inpUser = document.getElementById('cd-em-usuario');
    var inpClave = document.getElementById('cd-em-clave');
    var btnToggle = document.getElementById('cd-em-toggle-pass');

    btnToggle.addEventListener('click', function () {
      var isPass = inpClave.type === 'password';
      inpClave.type = isPass ? 'text' : 'password';
      btnToggle.textContent = isPass ? '🙈' : '👁';
    });

    document.getElementById('cd-em-gen-user').addEventListener('click', function () {
      var baseName = document.getElementById('cd-em-nombre').value.trim().toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
      inpUser.value = baseName ? 'fab.' + baseName : 'fab.nueva';
    });

    document.getElementById('cd-em-gen-pass').addEventListener('click', function () {
      var baseName = document.getElementById('cd-em-nombre').value.trim().toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
      var rnd = Math.floor(1000 + Math.random() * 9000);
      inpClave.value = (baseName ? baseName.slice(0, 10) : 'campo') + '.' + rnd;
      inpClave.type = 'text';
      btnToggle.textContent = '🙈';
    });

    document.getElementById('cd-em-copy-creds').addEventListener('click', function () {
      var u = inpUser.value.trim();
      var p = inpClave.value.trim();
      if (!u && !p) {
        showToast('No hay credenciales cargadas para copiar.', true);
        return;
      }
      copyText('Usuario: ' + u + '\nContraseña: ' + p, 'Credenciales copiadas al portapapeles');
    });

    document.getElementById('cd-em-save').addEventListener('click', function () {
      var saveBtn = this;
      var alertBox = document.getElementById('cd-em-alert');
      alertBox.hidden = true;

      var nombre = document.getElementById('cd-em-nombre').value.trim();
      if (!nombre) {
        alertBox.textContent = 'El nombre comercial de la empresa es obligatorio.';
        alertBox.hidden = false;
        return;
      }

      var payload = {
        id: existing ? existing.id : '',
        nombre: nombre,
        razonSocial: document.getElementById('cd-em-razon').value.trim() || nombre,
        rubroPrincipal: document.getElementById('cd-em-rubro').value,
        cuit: document.getElementById('cd-em-cuit').value.trim(),
        contacto: document.getElementById('cd-em-contacto').value.trim(),
        telefono: document.getElementById('cd-em-tel').value.trim(),
        email: document.getElementById('cd-em-email').value.trim(),
        direccion: document.getElementById('cd-em-dir').value.trim(),
        localidad: document.getElementById('cd-em-loc').value.trim(),
        provincia: document.getElementById('cd-em-prov').value.trim(),
        usuario: inpUser.value.trim().toLowerCase(),
        claveActiva: inpClave.value.trim(),
        activo: document.getElementById('cd-em-activo').value === '1'
      };

      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando...';

      postApiAction('save_empresa', { empresa: payload }, function (res) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Guardar Empresa';
        if (res && res.success) {
          if (Array.isArray(res.empresas)) STATE.data.empresas = res.empresas;
          close();
          showToast('Datos y credenciales de ' + payload.nombre + ' guardados.');
          renderWorkspace();
        } else {
          alertBox.textContent = (res && res.error) || 'Error al guardar empresa.';
          alertBox.hidden = false;
        }
      });
    });
  }

  /* --------------------------------------------------------------------------
     FICHA DE PRODUCTOR / CLIENTE
     -------------------------------------------------------------------------- */
  function openProductorModal(productorId) {
    var existing = productorId
      ? (STATE.data.productores || []).find(function (p) { return p.id === productorId; })
      : null;

    var modal = document.createElement('div');
    modal.className = 'cd-modal-backdrop';
    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:640px;">' +
        '<div class="cd-modal-header">' +
          '<h2>' + (existing ? 'Editar Productor · ' + esc(existing.razonSocial) : 'Registrar Productor') + '</h2>' +
          '<button type="button" class="cd-modal-close" id="cd-pr-close">×</button>' +
        '</div>' +
        '<div class="cd-modal-body">' +
          '<div id="cd-pr-alert" class="cd-alert-inline" hidden></div>' +
          '<div class="cd-form-grid">' +
            '<div class="cd-field">' +
              '<label>CUIT *</label>' +
              '<input type="text" id="cd-pr-cuit" class="cd-input" value="' + esc(existing ? existing.cuit : '') + '" placeholder="20-00000000-0" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Razón Social *</label>' +
              '<input type="text" id="cd-pr-razon" class="cd-input" value="' + esc(existing ? existing.razonSocial : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Apellidos</label>' +
              '<input type="text" id="cd-pr-ape" class="cd-input" value="' + esc(existing ? existing.apellidos : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Nombres</label>' +
              '<input type="text" id="cd-pr-nom" class="cd-input" value="' + esc(existing ? existing.nombres : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>WhatsApp</label>' +
              '<input type="text" id="cd-pr-wa" class="cd-input" value="' + esc(existing ? existing.whatsapp : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Email</label>' +
              '<input type="email" id="cd-pr-email" class="cd-input" value="' + esc(existing ? existing.email : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Localidad</label>' +
              '<input type="text" id="cd-pr-loc" class="cd-input" value="' + esc(existing ? existing.localidad : '') + '" />' +
            '</div>' +
            '<div class="cd-field">' +
              '<label>Provincia</label>' +
              '<input type="text" id="cd-pr-prov" class="cd-input" value="' + esc(existing ? existing.provincia : '') + '" />' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-secondary" id="cd-pr-cancel">Cancelar</button>' +
          '<button type="button" class="cd-btn-primary" id="cd-pr-save">Guardar Productor</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    function close() { if (modal.parentNode) modal.parentNode.removeChild(modal); }
    document.getElementById('cd-pr-close').addEventListener('click', close);
    document.getElementById('cd-pr-cancel').addEventListener('click', close);
    modal.addEventListener('click', function (ev) { if (ev.target === modal) close(); });

    document.getElementById('cd-pr-save').addEventListener('click', function () {
      var alertBox = document.getElementById('cd-pr-alert');
      alertBox.hidden = true;
      var cuit = document.getElementById('cd-pr-cuit').value.trim();
      var razon = document.getElementById('cd-pr-razon').value.trim();
      if (!cuit || !razon) {
        alertBox.textContent = 'CUIT y Razón Social son obligatorios.';
        alertBox.hidden = false;
        return;
      }
      var payload = {
        id: existing ? existing.id : '',
        cuit: cuit,
        razonSocial: razon.toUpperCase(),
        apellidos: document.getElementById('cd-pr-ape').value.trim().toUpperCase(),
        nombres: document.getElementById('cd-pr-nom').value.trim().toUpperCase(),
        dni: existing ? existing.dni : '',
        email: document.getElementById('cd-pr-email').value.trim(),
        whatsapp: document.getElementById('cd-pr-wa').value.trim(),
        provincia: document.getElementById('cd-pr-prov').value.trim(),
        localidad: document.getElementById('cd-pr-loc').value.trim(),
        codigoPostal: existing ? existing.codigoPostal : '',
        validadoAfip: existing ? Boolean(existing.validadoAfip) : false,
        establecimientos: existing ? (existing.establecimientos || []) : []
      };
      postApiAction('save_productor', { productor: payload }, function (res) {
        if (res && res.success) {
          STATE.data.productores = res.productores || STATE.data.productores;
          close();
          showToast('Productor guardado correctamente.');
          renderWorkspace();
        } else {
          alertBox.textContent = (res && res.error) || 'Error al guardar productor.';
          alertBox.hidden = false;
        }
      });
    });
  }

  /* --------------------------------------------------------------------------
     MODALES DE COTIZACIÓN (SIN alert / prompt NATIVOS)
     -------------------------------------------------------------------------- */
  function openQuoteDetailModal(id) {
    var quote = (STATE.data.cotizaciones || []).find(function (c) { return c.id === id; });
    if (!quote) return;

    var modal = document.createElement('div');
    modal.className = 'cd-modal-backdrop';

    var itemsHtml = (quote.items || []).map(function (it) {
      return (
        '<tr>' +
          '<td style="font-weight:700;">' + esc(it.nombre) + '</td>' +
          '<td style="color:#64748b;">' + esc(it.categoria) + '</td>' +
          '<td style="color:#64748b;">' + esc(it.dosis || '-') + '</td>' +
          '<td style="text-align:right;">' + it.cantidad + ' ' + esc(it.unidad) + '</td>' +
          '<td style="text-align:right;">USD ' + fmtMoney(it.precioUnitarioUsd) + '</td>' +
          '<td style="text-align:right;font-weight:800;color:#059669;">USD ' + fmtMoney(it.subtotalUsd) + '</td>' +
        '</tr>'
      );
    }).join('');

    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:780px;">' +
        '<div class="cd-modal-header">' +
          '<h2>Cotización ' + esc(quote.numero) + '</h2>' +
          '<button type="button" class="cd-modal-close" data-close="1">×</button>' +
        '</div>' +
        '<div class="cd-modal-body">' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px;font-size:12.5px;background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0;">' +
            '<div>' +
              '<div><strong>Razón Social:</strong> ' + esc(quote.razonSocial) + '</div>' +
              '<div><strong>CUIT:</strong> ' + esc(quote.cuit) + '</div>' +
              '<div><strong>Productor:</strong> ' + esc(quote.productorNombre) + '</div>' +
            '</div>' +
            '<div>' +
              '<div><strong>WhatsApp:</strong> ' + esc(quote.productorWhatsapp) + '</div>' +
              '<div><strong>Establecimiento:</strong> ' + esc(quote.establecimientoNombre || '-') + '</div>' +
              '<div><strong>Forma de Pago:</strong> ' + esc(quote.formaPago || '-') + ' (' + (quote.plazoDias || 0) + ' días)</div>' +
            '</div>' +
          '</div>' +
          '<div class="cd-table-wrap" style="margin-bottom:16px;">' +
            '<table class="cd-table">' +
              '<thead><tr><th>Producto</th><th>Rubro</th><th>Dosis</th><th style="text-align:right;">Cantidad</th><th style="text-align:right;">Unit.</th><th style="text-align:right;">Subtotal</th></tr></thead>' +
              '<tbody>' + itemsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
          '<div style="text-align:right;font-size:16px;font-weight:900;color:#059669;">Total Cotizado: USD ' + fmtMoney(quote.totalUsd) + '</div>' +
        '</div>' +
        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-primary" data-close="1">Cerrar</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || ev.target.getAttribute('data-close') === '1') {
        if (modal.parentNode) modal.parentNode.removeChild(modal);
      }
    });
  }

  function openQuoteStatusModal(id) {
    var quote = (STATE.data.cotizaciones || []).find(function (c) { return c.id === id; });
    if (!quote) return;

    var modal = document.createElement('div');
    modal.className = 'cd-modal-backdrop';
    var estados = ['PENDIENTE', 'EN_COTIZACION', 'APROBADA', 'RECHAZADA', 'FACTURADA'];

    modal.innerHTML =
      '<div class="cd-modal-card" style="max-width:440px;">' +
        '<div class="cd-modal-header">' +
          '<h2>Estado · ' + esc(quote.numero) + '</h2>' +
          '<button type="button" class="cd-modal-close" data-close="1">×</button>' +
        '</div>' +
        '<div class="cd-modal-body">' +
          '<div class="cd-field">' +
            '<label>Seleccionar Estado</label>' +
            '<select id="cd-qs-select" class="cd-select">' +
              estados.map(function (st) {
                return '<option value="' + st + '"' + (quote.estado === st ? ' selected' : '') + '>' + st + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
        '</div>' +
        '<div class="cd-modal-footer">' +
          '<button type="button" class="cd-btn-secondary" data-close="1">Cancelar</button>' +
          '<button type="button" class="cd-btn-primary" id="cd-qs-save">Guardar Estado</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    function close() { if (modal.parentNode) modal.parentNode.removeChild(modal); }

    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || ev.target.getAttribute('data-close') === '1') close();
    });

    document.getElementById('cd-qs-save').addEventListener('click', function () {
      var newStatus = document.getElementById('cd-qs-select').value;
      postApiAction('update_cotizacion_status', { id: id, estado: newStatus }, function (res) {
        if (res && res.success) {
          close();
          showToast('Estado actualizado a ' + newStatus);
          fetchCampoDirectoData(renderWorkspace);
        } else {
          showToast('Error al actualizar estado.', true);
        }
      });
    });
  }

  /* --------------------------------------------------------------------------
     EVENT BINDING POR SUBMÓDULO
     -------------------------------------------------------------------------- */
  function bindCatalogoTableActions() {
    var prevBtn = document.getElementById('ms-cd-page-prev');
    if (prevBtn) {
      prevBtn.addEventListener('click', function () {
        if (STATE.catalogPage > 1) {
          STATE.catalogPage--;
          refreshCatalogoTableOnly();
        }
      });
    }
    var nextBtn = document.getElementById('ms-cd-page-next');
    if (nextBtn) {
      nextBtn.addEventListener('click', function () {
        STATE.catalogPage++;
        refreshCatalogoTableOnly();
      });
    }

    var editBtns = document.querySelectorAll('.btn-action-edit-prod');
    for (var i = 0; i < editBtns.length; i++) {
      editBtns[i].addEventListener('click', function () {
        openProductModal(this.getAttribute('data-id'));
      });
    }

    var delBtns = document.querySelectorAll('.btn-action-del-prod');
    for (var j = 0; j < delBtns.length; j++) {
      delBtns[j].addEventListener('click', function () {
        var pid = this.getAttribute('data-id');
        var prod = (STATE.data.productos || []).find(function (x) { return x.id === pid; });
        showConfirmModal(
          'Eliminar Producto',
          '¿Deseás eliminar "' + (prod ? prod.nombre : pid) + '" del catálogo?',
          'Eliminar',
          function () {
            postApiAction('delete_producto', { id: pid }, function (res) {
              if (res && res.success) {
                STATE.data.productos = (STATE.data.productos || []).filter(function (x) { return x.id !== pid; });
                showToast('Producto eliminado.');
                renderWorkspace();
              } else {
                showToast('No se pudo eliminar el producto.', true);
              }
            });
          }
        );
      });
    }
  }

  function bindFabricasTableActions() {
    var editBtns = document.querySelectorAll('.btn-action-edit-emp');
    for (var i = 0; i < editBtns.length; i++) {
      editBtns[i].addEventListener('click', function () {
        openEmpresaModal(this.getAttribute('data-id'));
      });
    }

    var toggleBtns = document.querySelectorAll('.btn-toggle-emp-pass');
    for (var j = 0; j < toggleBtns.length; j++) {
      toggleBtns[j].addEventListener('click', function () {
        var id = this.getAttribute('data-id');
        STATE.revealedPassIds[id] = !STATE.revealedPassIds[id];
        refreshFabricasTableOnly();
      });
    }

    var copyBtns = document.querySelectorAll('.btn-copy-emp-creds');
    for (var k = 0; k < copyBtns.length; k++) {
      copyBtns[k].addEventListener('click', function () {
        var id = this.getAttribute('data-id');
        var emp = (STATE.data.empresas || []).find(function (e) { return e.id === id; });
        if (!emp) return;
        copyText('Empresa: ' + emp.nombre + '\nUsuario: ' + (emp.usuario || '') + '\nContraseña: ' + (emp.claveActiva || ''), 'Credenciales de ' + emp.nombre + ' copiadas');
      });
    }
  }

  function bindSubContentEvents(subKey) {
    if (subKey === 'cotizaciones') {
      var qSearch = document.getElementById('ms-cd-quote-search');
      if (qSearch) {
        qSearch.addEventListener('input', function () {
          STATE.quoteSearch = this.value;
          var tbody = document.getElementById('ms-cd-quotes-tbody');
          if (tbody) tbody.innerHTML = renderCotizacionesRows();
          bindQuoteRowButtons();
        });
      }
      var typeFilter = document.getElementById('ms-cd-quote-filter-type');
      if (typeFilter) {
        typeFilter.addEventListener('change', function () {
          STATE.filterType = this.value;
          renderWorkspace();
        });
      }
      var statusFilter = document.getElementById('ms-cd-quote-filter-status');
      if (statusFilter) {
        statusFilter.addEventListener('change', function () {
          STATE.filterStatus = this.value;
          renderWorkspace();
        });
      }
      var btnRefQuotes = document.getElementById('ms-cd-btn-refresh-quotes');
      if (btnRefQuotes) {
        btnRefQuotes.addEventListener('click', function () {
          btnRefQuotes.disabled = true;
          btnRefQuotes.textContent = 'Actualizando...';
          fetchCampoDirectoData(function () {
            renderWorkspace();
            showToast('Cotizaciones actualizadas.');
          });
        });
      }
      bindQuoteRowButtons();
    }

    if (subKey === 'catalogo') {
      var rubBtns = document.querySelectorAll('[data-cd-cat-rubro]');
      for (var r = 0; r < rubBtns.length; r++) {
        rubBtns[r].addEventListener('click', function () {
          STATE.catalogRubro = this.getAttribute('data-cd-cat-rubro');
          STATE.catalogEmpresa = '';
          STATE.catalogCategoria = '';
          STATE.catalogPage = 1;
          renderWorkspace();
        });
      }

      var pSearch = document.getElementById('ms-cd-prod-search');
      if (pSearch) {
        pSearch.addEventListener('input', function () {
          STATE.catalogSearch = this.value;
          STATE.catalogPage = 1;
          refreshCatalogoTableOnly();
        });
      }

      var empFilter = document.getElementById('ms-cd-prod-filter-emp');
      if (empFilter) {
        empFilter.addEventListener('change', function () {
          STATE.catalogEmpresa = this.value;
          STATE.catalogPage = 1;
          refreshCatalogoTableOnly();
        });
      }

      var catFilter = document.getElementById('ms-cd-prod-filter-cat');
      if (catFilter) {
        catFilter.addEventListener('change', function () {
          STATE.catalogCategoria = this.value;
          STATE.catalogPage = 1;
          refreshCatalogoTableOnly();
        });
      }

      var photoFilter = document.getElementById('ms-cd-prod-filter-photo');
      if (photoFilter) {
        photoFilter.addEventListener('change', function () {
          STATE.catalogPhotoFilter = this.value;
          STATE.catalogPage = 1;
          refreshCatalogoTableOnly();
        });
      }

      var btnNewProd = document.getElementById('ms-cd-btn-new-prod');
      if (btnNewProd) {
        btnNewProd.addEventListener('click', function () {
          openProductModal(null);
        });
      }

      bindCatalogoTableActions();
    }

    if (subKey === 'fabricas') {
      var empRubBtns = document.querySelectorAll('[data-cd-emp-rubro]');
      for (var er = 0; er < empRubBtns.length; er++) {
        empRubBtns[er].addEventListener('click', function () {
          STATE.empresaRubro = this.getAttribute('data-cd-emp-rubro');
          renderWorkspace();
        });
      }

      var empSearch = document.getElementById('ms-cd-emp-search');
      if (empSearch) {
        empSearch.addEventListener('input', function () {
          STATE.empresaSearch = this.value;
          refreshFabricasTableOnly();
        });
      }

      var btnNewEmp = document.getElementById('ms-cd-btn-new-emp');
      if (btnNewEmp) {
        btnNewEmp.addEventListener('click', function () {
          openEmpresaModal(null);
        });
      }

      bindFabricasTableActions();
    }

    if (subKey === 'productores') {
      var btnRefPr = document.getElementById('ms-cd-btn-refresh-productores');
      if (btnRefPr) {
        btnRefPr.addEventListener('click', function () {
          btnRefPr.disabled = true;
          btnRefPr.textContent = 'Actualizando...';
          fetchCampoDirectoData(function () {
            renderWorkspace();
            showToast('Padrón de productores actualizado.');
          });
        });
      }
      var btnNewPr = document.getElementById('ms-cd-btn-new-productor');
      if (btnNewPr) {
        btnNewPr.addEventListener('click', function () { openProductorModal(null); });
      }
      var editPrs = document.querySelectorAll('.btn-action-edit-productor');
      for (var ep = 0; ep < editPrs.length; ep++) {
        editPrs[ep].addEventListener('click', function () {
          openProductorModal(this.getAttribute('data-id'));
        });
      }
      var delPrs = document.querySelectorAll('.btn-action-del-productor');
      for (var dp = 0; dp < delPrs.length; dp++) {
        delPrs[dp].addEventListener('click', function () {
          var pid = this.getAttribute('data-id');
          showConfirmModal('Eliminar Productor', '¿Deseás eliminar este productor del padrón?', 'Eliminar', function () {
            postApiAction('delete_productor', { id: pid }, function (res) {
              if (res && res.success) {
                STATE.data.productores = res.productores || [];
                showToast('Productor eliminado.');
                renderWorkspace();
              } else {
                showToast('Error al eliminar productor.', true);
              }
            });
          });
        });
      }
    }

    if (subKey === 'config') {
      var btnSaveCfg = document.getElementById('ms-cd-btn-save-cfg');
      if (btnSaveCfg) {
        btnSaveCfg.addEventListener('click', function () {
          var cfg = {
            appUrl: document.getElementById('ms-cd-cfg-url').value.trim(),
            diasValidezCotizacion: parseInt(document.getElementById('ms-cd-cfg-dias').value, 10) || 15,
            telefonoSoporte: document.getElementById('ms-cd-cfg-tel').value.trim(),
            emailSoporte: document.getElementById('ms-cd-cfg-email').value.trim(),
            autoValidarCuitAfip: document.getElementById('ms-cd-cfg-afip').checked
          };
          postApiAction('save_config', { config: cfg }, function (res) {
            if (res && res.success) {
              showToast('Configuración de Campo Directo guardada.');
              fetchCampoDirectoData(renderWorkspace);
            } else {
              showToast('Error al guardar configuración.', true);
            }
          });
        });
      }
    }
  }

  function bindQuoteRowButtons() {
    var viewBtns = document.querySelectorAll('.btn-action-view-quote');
    for (var i = 0; i < viewBtns.length; i++) {
      viewBtns[i].addEventListener('click', function () {
        openQuoteDetailModal(this.getAttribute('data-id'));
      });
    }
    var statusBtns = document.querySelectorAll('.btn-action-status-quote');
    for (var j = 0; j < statusBtns.length; j++) {
      statusBtns[j].addEventListener('click', function () {
        openQuoteStatusModal(this.getAttribute('data-id'));
      });
    }
  }

  /* --------------------------------------------------------------------------
     INICIALIZACIÓN
     -------------------------------------------------------------------------- */
  function bindGlobalNav() {
    if (window.__MS_CD_NAV_BOUND__) return;
    window.__MS_CD_NAV_BOUND__ = true;
    var lastAutoRefreshAt = 0;
    window.addEventListener('focus', function () {
      var now = Date.now();
      if (now - lastAutoRefreshAt < 4000) return;
      var wsSec = document.getElementById('sec-campo-directo-workspace');
      if (!wsSec || wsSec.hidden) return;
      if (STATE.activeSubmodule === 'productores' || STATE.activeSubmodule === 'cotizaciones') {
        lastAutoRefreshAt = now;
        fetchCampoDirectoData(function () {
          var activeWs = document.getElementById('sec-campo-directo-workspace');
          if (activeWs && !activeWs.hidden) renderWorkspace();
        });
      }
    });
    document.addEventListener(
      'click',
      function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== 'function') return;
        var backBtn = target.closest('#btn-topbar-back-facturacion');
        if (!backBtn) return;
        var wsSec = document.getElementById('sec-campo-directo-workspace');
        var menuSec = document.getElementById('sec-menu-campo-directo');
        if (wsSec && !wsSec.hidden) {
          ev.preventDefault();
          ev.stopPropagation();
          openModuleMenu();
        } else if (menuSec && !menuSec.hidden) {
          ev.preventDefault();
          ev.stopPropagation();
          closeToHome();
        }
      },
      true
    );
  }

  function init() {
    ensureModuleStyles();
    bindGlobalNav();
    injectHomeCard();
    ensureMenuMounted();
    ensureWorkspaceMounted();
    fetchCampoDirectoData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
