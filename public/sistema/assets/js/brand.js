/* ==========================================================================
   MINISISTEMA — MOTOR MULTI-COMERCIO (OPCIÓN 1 & OPCIÓN 2)
   Inyecta identidad corporativa, aísla sesiones por tenant y enruta fetch API
   ========================================================================== */
(function () {
  'use strict';

  var boot = (typeof window !== 'undefined' && window.__ERP_TENANT_BOOT__) || {};
  var slug = String(boot.slug || 'minisistema').toLowerCase();
  var fantasyName = boot.fantasyName || boot.businessName || 'MiniSistema';
  var businessName = boot.businessName || fantasyName;
  var storagePrefix = 'ms_' + slug + '_';
  var sessKey = storagePrefix + 'erp_active_admin_v1';

  var isPaseoSlug = slug === 'paseoalberdi' || slug === 'paseo-alberdi';
  var isCasaNuevaSlug = slug === 'casanueva' || slug === 'casa-nueva';
  var isCarritoPath = typeof window !== 'undefined' && /\/carrito(?:\/|$)/i.test(window.location.pathname || '');
  var isCasaNuevaErp = isCasaNuevaSlug && !isCarritoPath;
  var parsedCuitNum = Number(String(boot.cuitFmt || '').replace(/\D/g, '')) || 0;

  var BRAND = {
    id: slug,
    slug: slug,
    isBase: Boolean(boot.isBase),
    optionType: Number(boot.optionType || 1),
    isPaseoAlberdi: isPaseoSlug,
    isCasaNueva: isCasaNuevaSlug,
    isMiniSistema: !isPaseoSlug && !isCasaNuevaSlug,
    storagePrefix: storagePrefix,
    primaryAdmin: 'danielg',
    primaryAdminDisplay: 'danielg',
    commerceAdmin: isPaseoSlug ? 'danicenteno' : 'danielg',
    defaultBranch: isCasaNuevaSlug ? 'Casa Central' : fantasyName,
    name: fantasyName,
    upperName: fantasyName.toUpperCase(),
    fullName: businessName,
    upperFullName: businessName.toUpperCase(),
    shortSuper: fantasyName.toUpperCase(),
    erpTitle: boot.isBase ? 'MiniSistema ERP' : fantasyName + ' · ERP',
    clubName: boot.clubName || 'Club MiniSistema',
    clubUpper: String(boot.clubName || 'CLUB MINISISTEMA').toUpperCase(),
    clubQrPrefix: isPaseoSlug ? 'CPA' : isCasaNuevaSlug ? 'CCN' : 'MS',
    domain: typeof window !== 'undefined' ? window.location.host : 'www.minisistema.com.ar',
    origin: typeof window !== 'undefined' ? window.location.origin : 'https://www.minisistema.com.ar',
    erpUrl: boot.erpUrl || '/sistema',
    carritoUrl: boot.carritoUrl || '/carrito',
    verificadorUrl: boot.verificadorUrl || '/verificador',
    emailInfo: boot.emailInfo || 'contacto@minisistema.com.ar',
    emailFidelizacion: boot.emailInfo || 'contacto@minisistema.com.ar',
    address: boot.address || 'Río Cuarto, Córdoba, Argentina',
    whatsappDigits: boot.whatsappDigits || '5493585095475',
    whatsappUrl: 'https://wa.me/' + String(boot.whatsappDigits || '5493585095475').replace(/\D/g, ''),
    whatsappDisplay: boot.whatsappDisplay || '+54 9 358 509-5475',
    whatsappLocalExample: String(boot.whatsappDigits || '5493585095475').replace(/^549/, ''),
    defaultLocalidad: boot.localidad || 'RÍO CUARTO',
    defaultCp: boot.cp || '5800',
    themeColor: boot.primaryHex || '#112D3A',
    accentHex: boot.accentHex || '#56D7A1',
    carbonHex: boot.primaryHex || '#112D3A',
    enabledModules: Array.isArray(boot.enabledModules) ? boot.enabledModules : [],
    cajasCount: Number(boot.cajasCount || 0) > 0 ? Math.max(1, Math.min(20, Math.round(Number(boot.cajasCount)))) : 3,
    fiscal: {
      titular: businessName.toUpperCase(),
      fantasia: fantasyName.toUpperCase(),
      cuitNum: parsedCuitNum,
      cuitFmt: boot.cuitFmt || 'A CONFIGURAR',
      iibb: boot.iibb || '—',
      condIva: boot.condIva || 'IVA RESPONSABLE INSCRIPTO',
      inicioAct: boot.inicioAct || '—',
      domicilio: boot.address || 'Río Cuarto, Córdoba, Argentina'
    },
    assets: {
      logo1x1: boot.logo1x1Url || '/sistema/assets/img/minisistema/logo-1x1.webp?v=3',
      logoHorizontal: boot.logoHorizontalUrl || '/sistema/assets/img/minisistema/logo-horizontal.webp?v=3',
      logoSymbol: boot.logoSymbolUrl || '/sistema/assets/img/minisistema/logo-symbol.webp?v=3',
      icon512: isCasaNuevaErp ? '/sistema/assets/img/casanueva/erp-icon-512.png?v=27' : (boot.logoSymbolUrl || '/sistema/assets/img/minisistema/icon-512.png'),
      icon192: isCasaNuevaErp ? '/sistema/assets/img/casanueva/erp-icon-192.png?v=27' : (boot.logoSymbolUrl || '/sistema/assets/img/minisistema/icon-192.png'),
      appleTouch: isCasaNuevaErp ? '/sistema/assets/img/casanueva/erp-apple-touch-icon.png?v=27' : (boot.logoSymbolUrl || '/sistema/assets/img/minisistema/apple-touch-icon.png'),
      favicon64: isCasaNuevaErp ? '/sistema/assets/img/casanueva/erp-favicon-64.png?v=27' : (boot.logoSymbolUrl || '/sistema/assets/img/minisistema/favicon-64.png'),
      manifest: (isCarritoPath ? '/carrito/manifest.webmanifest?tenant=' + encodeURIComponent(slug) + '&v=26' : '/sistema/manifest.webmanifest?tenant=' + encodeURIComponent(slug) + '&v=27')
    }
  };

  window.ERP_BRAND = BRAND;
  window.STORE_BRAND = BRAND;

  // Migrar sesión previa de la App de Clientes de Casa Nueva ('cn_*' -> 'ms_casanueva_*') para no cerrar sesión a socios ya logueados
  if (isCasaNuevaSlug) {
    try {
      [
        'carrito_client_session_v2',
        'carrito_items_v2',
        'carrito_theme_v1'
      ].forEach(function (suffix) {
        var newKey = storagePrefix + suffix;
        var legacyKey = 'cn_' + suffix;
        if (!localStorage.getItem(newKey) && localStorage.getItem(legacyKey)) {
          localStorage.setItem(newKey, localStorage.getItem(legacyKey));
        }
      });
    } catch (_e) {}
  }

  // Sanear cualquier sesión en caché donde un usuario distinto a @danielg haya quedado marcado como Administrador General
  [sessionStorage, localStorage].forEach(function (store) {
    try {
      var rawSess = store.getItem(sessKey);
      if (!rawSess) return;
      var parsedSess = JSON.parse(rawSess);
      if (!parsedSess || !parsedSess.username) return;
      var uLower = String(parsedSess.username).trim().toLowerCase();
      var changed = false;
      if (uLower !== 'danielg' && parsedSess.role === 'Administrador General') {
        parsedSess.role = 'Administrador';
        parsedSess.isGeneralAdmin = false;
        changed = true;
      }
      if (!BRAND.isBase && Array.isArray(BRAND.enabledModules) && BRAND.enabledModules.length > 0 && Array.isArray(parsedSess.modules)) {
        var allowedSet = {};
        BRAND.enabledModules.concat(['perfil', 'tema', 'atajos', 'ayuda', 'ayuda:atajos', 'ayuda:manual_usuario', 'ayuda:reporte_mejoras', 'manual_usuario']).forEach(function (mk) {
          allowedSet[mk] = true;
        });
        var filteredMods = parsedSess.modules.filter(function (mk) { return Boolean(allowedSet[mk]); });
        if (filteredMods.length !== parsedSess.modules.length) {
          parsedSess.modules = filteredMods;
          changed = true;
        }
      }
      if (changed) {
        store.setItem(sessKey, JSON.stringify(parsedSess));
      }
    } catch (_e) {}
  });

  // Interceptor inteligente de fetch para enrutar llamadas ERP al tenant aislado en Supabase
  if (typeof window !== 'undefined' && typeof window.fetch === 'function' && !window.__MS_FETCH_PATCHED__) {
    window.__MS_FETCH_PATCHED__ = true;
    var origFetch = window.fetch.bind(window);

    window.fetch = function (input, init) {
      var urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      var isErpApi = false;

      // Redirigir cualquier respaldo residual de cn.com.ar hacia nuestra API local en Supabase (salvo puentes explícitos CRM _direct_cn=1)
      if (urlStr.indexOf('_direct_cn=1') !== -1) {
        return origFetch(input, init);
      }
      if (urlStr.indexOf('cn.com.ar') !== -1 && urlStr.indexOf('/sistema/api/') !== -1) {
        var afterApi = urlStr.split('/sistema/api/')[1] || '';
        urlStr = '/sistema/api/' + afterApi;
        input = urlStr;
        isErpApi = true;
      } else if (
        urlStr.indexOf('api/') === 0 ||
        urlStr.indexOf('./api/') === 0 ||
        urlStr.indexOf('../sistema/api/') === 0 ||
        urlStr.indexOf('/sistema/api/') !== -1
      ) {
        isErpApi = true;
        // Normalizar a /sistema/api/... para funcionar idéntico en /sistema, /carrito, /verificador y /<nuevosistema>
        var matchApi = urlStr.match(/(?:^|\.\.\/sistema\/|\.\/|\/sistema\/)?api\/([^?#]+)(\?.*)?$/);
        if (matchApi && urlStr.indexOf('/api/admin/') === -1 && urlStr.indexOf('/api/public/') === -1 && urlStr.indexOf('/api/mercadopago/') === -1) {
          urlStr = '/sistema/api/' + matchApi[1] + (matchApi[2] || '');
          input = urlStr;
        }
      }

      if (isErpApi) {
        var nextInit = Object.assign({}, init || {});
        var headers = new Headers(nextInit.headers || (typeof input !== 'string' && input && input.headers) || {});
        if (!headers.has('X-ERP-Tenant')) {
          headers.set('X-ERP-Tenant', slug);
        }
        try {
          var rawSess = sessionStorage.getItem(sessKey) || localStorage.getItem(sessKey);
          if (rawSess) {
            var parsed = JSON.parse(rawSess);
            if (parsed && parsed.username && !headers.has('X-ERP-User')) {
              headers.set('X-ERP-User', String(parsed.username));
            }
          }
        } catch (_e) {}
        nextInit.headers = headers;
        if (!nextInit.credentials) {
          nextInit.credentials = 'same-origin';
        }
        return origFetch(input, nextInit);
      }

      return origFetch(input, init);
    };
  }

  // Auto-actualizador anti-caché del ERP: sincroniza Service Worker y detecta nuevos deploys automáticamente
  (function installErpAutoUpdater() {
    if (typeof window === 'undefined' || window.__MS_ERP_AUTO_UPDATER_INSTALLED__) return;
    var loadedVersion = String(boot.appVersion || '').trim();
    if (!loadedVersion) return;

    var bootedAt = Date.now();
    var lastCheckAt = 0;
    var checking = false;
    var pendingServerVersion = '';
    var dismissedVersion = '';
    var reloading = false;
    var AUTO_RELOAD_KEY = storagePrefix + 'erp_auto_reloaded_ver_v1';

    function isErpDocument() {
      return Boolean(
        document.getElementById('pwa-update-toast') ||
        document.getElementById('dashboard-view')
      );
    }

    function clearBrowserCachesAndReload() {
      if (reloading) return;
      reloading = true;
      var tasks = [];
      try {
        if (window.caches && typeof window.caches.keys === 'function') {
          tasks.push(
            window.caches
              .keys()
              .then(function (keys) {
                return Promise.all(
                  keys.map(function (k) {
                    return window.caches.delete(k).catch(function () {});
                  })
                );
              })
              .catch(function () {})
          );
        }
      } catch (_e) {}

      try {
        if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
          tasks.push(
            navigator.serviceWorker
              .getRegistrations()
              .then(function (regs) {
                regs.forEach(function (reg) {
                  try {
                    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                    if (reg.active) reg.active.postMessage({ type: 'CLEAR_ALL_CACHES' });
                    reg.update().catch(function () {});
                  } catch (_e2) {}
                });
              })
              .catch(function () {})
          );
        }
      } catch (_e3) {}

      Promise.all(tasks)
        .catch(function () {})
        .finally(function () {
          try {
            window.location.reload();
          } catch (_e4) {
            window.location.href = window.location.href;
          }
        });
    }

    window.__MS_FORCE_ERP_UPDATE__ = clearBrowserCachesAndReload;

    function canSilentAutoReload(nextVer) {
      try {
        if (sessionStorage.getItem(AUTO_RELOAD_KEY) === nextVer) return false;
      } catch (_e) {}
      var loginView = document.getElementById('login-view');
      var dashView = document.getElementById('dashboard-view');
      if (loginView && !loginView.hidden && (!dashView || dashView.hidden)) {
        return true;
      }
      if (Date.now() - bootedAt <= 12000) {
        var inicioSec = document.getElementById('sec-inicio');
        var openDialog = document.querySelector('dialog[open]');
        if (inicioSec && !inicioSec.hidden && !openDialog) {
          return true;
        }
      }
      return false;
    }

    function showUpdateToast(nextVer) {
      if (!nextVer || nextVer === dismissedVersion) return;
      pendingServerVersion = nextVer;
      if (canSilentAutoReload(nextVer)) {
        try {
          sessionStorage.setItem(AUTO_RELOAD_KEY, nextVer);
        } catch (_e) {}
        clearBrowserCachesAndReload();
        return;
      }
      var toast = document.getElementById('pwa-update-toast');
      if (!toast) return;
      var subEl = toast.querySelector('.pwa-update-toast__sub');
      if (subEl) {
        subEl.textContent = 'Actualizá ' + BRAND.erpTitle + ' al instante';
      }
      toast.hidden = false;
    }

    function checkServerVersion(force) {
      if (!isErpDocument() || checking || reloading) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      var now = Date.now();
      if (!force && now - lastCheckAt < 25000) return;
      lastCheckAt = now;
      checking = true;

      var nativeFetch = typeof origFetch === 'function' ? origFetch : window.fetch.bind(window);
      nativeFetch('/sistema/api/version?_t=' + now, { cache: 'no-store' })
        .then(function (res) {
          if (!res || !res.ok) return null;
          return res.json().catch(function () { return null; });
        })
        .then(function (data) {
          if (!data || !data.ok || !data.appVersion) return;
          var srvVer = String(data.appVersion).trim();
          if (srvVer && srvVer !== loadedVersion) {
            showUpdateToast(srvVer);
          }
        })
        .catch(function () {})
        .finally(function () {
          checking = false;
        });
    }

    function syncServiceWorkers() {
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker
        .getRegistrations()
        .then(function (regs) {
          if (regs && regs.length > 0) {
            regs.forEach(function (reg) {
              try {
                reg.update().catch(function () {});
              } catch (_e) {}
            });
          } else {
            navigator.serviceWorker
              .register('/sistema/sw.js', { scope: '/', updateViaCache: 'none' })
              .catch(function () {});
          }
        })
        .catch(function () {});
    }

    function bootUpdater() {
      if (!isErpDocument()) return;
      window.__MS_ERP_AUTO_UPDATER_INSTALLED__ = true;

      var applyBtn = document.getElementById('btn-pwa-apply-update');
      var dismissBtn = document.getElementById('btn-pwa-dismiss-update');

      if (applyBtn && applyBtn.dataset.msUpdaterBound !== '1') {
        applyBtn.dataset.msUpdaterBound = '1';
        applyBtn.addEventListener(
          'click',
          function (ev) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
            applyBtn.disabled = true;
            var sp = applyBtn.querySelector('span');
            if (sp) sp.textContent = 'Actualizando...';
            clearBrowserCachesAndReload();
          },
          true
        );
      }

      if (dismissBtn && dismissBtn.dataset.msUpdaterBound !== '1') {
        dismissBtn.dataset.msUpdaterBound = '1';
        dismissBtn.addEventListener(
          'click',
          function (ev) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
            dismissedVersion = pendingServerVersion || loadedVersion;
            var toast = document.getElementById('pwa-update-toast');
            if (toast) toast.hidden = true;
          },
          true
        );
      }

      syncServiceWorkers();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', function (ev) {
          var msg = ev && ev.data;
          if (msg && msg.type === 'ERP_SW_ACTIVATED' && msg.version && msg.version !== loadedVersion) {
            showUpdateToast(String(msg.version));
          }
        });
      }

      setTimeout(function () {
        checkServerVersion(true);
      }, 6000);

      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) {
          syncServiceWorkers();
          checkServerVersion(false);
        }
      });

      window.addEventListener('focus', function () {
        checkServerVersion(false);
      });

      window.addEventListener('online', function () {
        syncServiceWorkers();
        checkServerVersion(true);
      });

      setInterval(function () {
        if (!document.hidden) {
          checkServerVersion(false);
        }
      }, 120000);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootUpdater);
    } else {
      bootUpdater();
    }
  })();
})();
