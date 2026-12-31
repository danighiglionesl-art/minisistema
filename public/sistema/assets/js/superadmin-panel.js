/* ==========================================================================
   MÓDULO EXCLUSIVO DEL ADMINISTRADOR GENERAL (@danielg) — MINISISTEMA ERP
   Integrado con el diseño canónico de Módulos y Submódulos (.erp-section / .modules-grid / .module-card):
   1. Comercios Habilitados (incluye control de Períodos de Prueba, Extensión, Confirmación de Plan y Baja)
   2. Habilitar Nuevo Sistema (UNIFICADO: Árbol de Módulos + Submódulos con suma automática,
      Lista Oficial de Valores Mensuales, Descuentos, Presupuesto PDF, Alta/Edición/Seguimiento
      de Presupuestos, Período de Prueba configurable en horas y Alta Definitiva con Mercado Pago)
   3. Credenciales API (AFIP/ARCA · Mercado Pago · GitHub · Vercel)
   4. Usuarios (Directorio Global Multi-Proyecto)
   5. CRM · Reporte de Mejoras
   ========================================================================== */
(function () {
  'use strict';

  var STATE_SA = {
    activeView: 'menu', // 'menu' | 'tenants' | 'quotes' | 'new' | 'modules_pricing' | 'secrets' | 'users'
    newSubTab: 'config',
    quotesSubMode: 'list', // 'list' | 'editor'
    enableQuoteId: '',
    enableClientId: '__AUTO__',
    quoteClientId: '__NEW__',
    clientesCache: [],
    clientesLoaded: false,
    data: null,
    loading: false,
    // Configurador unificado (Opción + Usuarios + Árbol de Submódulos + Descuentos + Cliente + Demo)
    newOptionType: 1,
    newMaxUsers: null,
    newCajasCount: null,
    newActividadNegocio: 'comercial',
    selectedSubmodules: {}, // { [subKey]: boolean }
    expandedModules: {}, // { [modKey]: boolean }
    mpExpandedModules: {}, // { [modKey]: boolean } para vista Módulos y Precios
    mpDraftPrices: {}, // { [subKey]: number } borrador editable en Módulos y Precios
    mpDraftModDiscounts: {}, // { [modKey]: number } dto defecto por módulo en Módulos y Precios
    mpDraftOpt1: null,
    mpDraftOpt2: null,
    mpDraftUserUnitPrice: null,
    mpDraftDefaultMaxUsers: null,
    mpDraftDefaultCajas: null,
    submodulePrices: {}, // { [subKey]: number }
    quoteDiscountsByMod: {}, // { [modKey]: number, '__opt1': number, '__opt2': number }
    quoteGlobalType: 'none',
    quoteGlobalPct: 0,
    quoteGlobalFixed: 0,
    quoteTempMonths: 3,
    // Datos borrador de cliente / presupuesto / demo
    editingQuoteId: '',
    editingQuoteNumero: '',
    editingQuoteEstado: 'BORRADOR',
    draftForm: {
      slug: '',
      fantasyName: '',
      businessName: '',
      cuit: '',
      contactName: '',
      payerEmail: '',
      whatsappDigits: '',
      localidad: 'RÍO CUARTO',
      customDomain: '',
      primaryHex: '#112D3A',
      accentHex: '#56D7A1',
      logo1x1Url: '',
      logoHorizontalUrl: '',
      validDays: 15,
      notas: '',
      trialHours: 72,
      demoUsername: '',
      demoPassword: 'Demo2026',
      adminUsername: '',
      adminPassword: '',
      adminName: '',
      linkedTenantSlug: ''
    },
    newLogo1x1Data: '',
    newLogoHorizData: '',
    lastCreatedDemoBanner: null,
    // Filtros Seguimiento de Presupuestos
    quotesSearch: '',
    quotesStatusFilter: 'ALL',
    // Gestión comercios / usuarios / módulos / AFIP
    managingUsersSlug: null,
    managingUsersList: [],
    managingUserEditing: null,
    managingModulesSlug: null,
    managingModulesSelected: {},
    afipSelectedSlug: 'minisistema',
    afipTenantInfo: null,
    usersSearch: '',
    usersProjectFilter: 'ALL',
    usersTypeFilter: 'ALL',
    usersStatusFilter: 'ALL',
    usersPage: 1,
    usersPageSize: 10,
    usersShowAllPasswords: true,
    usersRevealedMap: {},
    usersFormOpen: false,
    usersEditingItem: null
  };

  var fmtArs = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0
  });

  function formatSaIntArs(num) {
    var n = Math.max(0, Math.round(Number(num) || 0));
    return n.toLocaleString('es-AR');
  }

  function parseSaIntArs(raw) {
    var digits = String(raw == null ? '' : raw).replace(/\D/g, '');
    return digits ? Math.max(0, Math.round(Number(digits))) : 0;
  }

  function bindSaLiveMoneyInput(inp, onValue) {
    if (!inp) return;
    var handle = function () {
      var digits = String(inp.value || '').replace(/\D/g, '');
      var val = digits ? Math.max(0, Math.round(Number(digits))) : 0;
      inp.value = digits ? formatSaIntArs(val) : '';
      if (typeof onValue === 'function') onValue(val);
    };
    inp.addEventListener('input', handle);
    inp.addEventListener('change', handle);
  }

  function getOfficialSubmodulePrice(data, modKey, subObj) {
    var cfg = (data && data.pricingConfig) || {};
    var modPrices = cfg.module_prices || {};
    var mEntry = modPrices[modKey] || {};
    var srvSubMap = mEntry.submodulePrices || {};
    if (srvSubMap[subObj.key] !== undefined) {
      return Math.max(0, Math.round(Number(srvSubMap[subObj.key]) || 0));
    }
    return Math.max(0, Math.round(Number(subObj.defaultMonthlyArs || 0)));
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getUserPermCatalogForTenant(targetTenant) {
    var allCatalog = (STATE_SA.data && STATE_SA.data.userPermissionModules) || [];
    if (!targetTenant || targetTenant.is_base) {
      return allCatalog;
    }
    var enList = Array.isArray(targetTenant.enabled_modules) ? targetTenant.enabled_modules : [];
    if (enList.length === 0) {
      return allCatalog.filter(function (m) { return !m.adminOnlyBase; });
    }
    var enSet = {};
    enList.forEach(function (k) { enSet[String(k || '').trim().toLowerCase()] = true; });
    var alwaysAllow = { perfil: true, tema: true, ayuda: true };
    return allCatalog
      .map(function (m) {
        if (m.adminOnlyBase && !enSet[m.key] && !(m.submodules || []).some(function (s) { return enSet[s.key]; })) {
          return null;
        }
        var subs = Array.isArray(m.submodules) ? m.submodules : [];
        if (alwaysAllow[m.key]) return m;
        if (subs.length === 0) {
          return enSet[m.key] ? m : null;
        }
        var hasAnyChild = subs.some(function (s) { return Boolean(enSet[s.key.toLowerCase()]); });
        var filteredSubs = hasAnyChild
          ? subs.filter(function (s) { return Boolean(enSet[s.key.toLowerCase()]); })
          : enSet[m.key.toLowerCase()]
            ? subs
            : [];
        if (filteredSubs.length === 0) return null;
        return { key: m.key, name: m.name, adminOnlyBase: Boolean(m.adminOnlyBase), submodules: filteredSubs };
      })
      .filter(Boolean);
  }

  function buildInitialUserPermMap(targetTenant, existingModules, isNewUser, isLockedPrimaryAdmin) {
    var catalog = getUserPermCatalogForTenant(targetTenant);
    var map = { perfil: true };
    if (isLockedPrimaryAdmin) {
      catalog.forEach(function (m) {
        map[m.key] = true;
        (m.submodules || []).forEach(function (s) { map[s.key] = true; });
      });
      return map;
    }
    if (Array.isArray(existingModules) && existingModules.length > 0) {
      var rawSet = {};
      existingModules.forEach(function (k) {
        var c = String(k || '').trim().toLowerCase();
        if (c) rawSet[c] = true;
      });
      catalog.forEach(function (m) {
        var subs = Array.isArray(m.submodules) ? m.submodules : [];
        if (m.key === 'perfil') {
          map.perfil = true;
          return;
        }
        if (subs.length === 0) {
          if (rawSet[m.key.toLowerCase()]) map[m.key] = true;
        } else {
          var anyChild = subs.some(function (s) { return Boolean(rawSet[s.key.toLowerCase()]); });
          subs.forEach(function (s) {
            if (s.key === 'perfil' || rawSet[s.key.toLowerCase()] || (!anyChild && m.key !== 'ayuda' && rawSet[m.key.toLowerCase()])) {
              map[s.key] = true;
            }
          });
          if (anyChild || m.key === 'ayuda' || (m.key !== 'ayuda' && rawSet[m.key.toLowerCase()])) {
            map[m.key] = true;
          }
        }
      });
      return map;
    }
    // Usuario nuevo o usuario histórico sin restricción granular guardada:
    // activar todos los módulos operativos contratados y dejar los internos (adminOnlyBase) destildados por defecto.
    catalog.forEach(function (m) {
      if (m.adminOnlyBase) return;
      map[m.key] = true;
      (m.submodules || []).forEach(function (s) { map[s.key] = true; });
    });
    return map;
  }

  function renderUserPermTreeHtml(containerId, targetTenant, selectedMap, opts) {
    var options = opts || {};
    var isLocked = Boolean(options.isLockedPrimaryAdmin);
    var catalog = getUserPermCatalogForTenant(targetTenant);
    var isBase = Boolean(!targetTenant || targetTenant.is_base);
    var activeBranchesCount = 0;
    var activeLeavesCount = 0;

    var branchesHtml = catalog
      .map(function (m) {
        var subs = Array.isArray(m.submodules) ? m.submodules : [];
        var isPerfil = m.key === 'perfil';
        var checkedSubs = subs.filter(function (s) {
          return isLocked || Boolean(selectedMap[s.key]);
        });
        var allOn = isLocked || isPerfil || (subs.length > 0 ? checkedSubs.length === subs.length : Boolean(selectedMap[m.key]));
        var someOn = isLocked || isPerfil || (subs.length > 0 ? checkedSubs.length > 0 : Boolean(selectedMap[m.key]));
        if (someOn) {
          activeBranchesCount += 1;
          activeLeavesCount += subs.length > 0 ? checkedSubs.length : 1;
        }
        var isSpecial = Boolean(m.adminOnlyBase);
        var parentDisabled = isLocked || isPerfil;

        var childrenOrLeafHtml = '';
        if (subs.length > 0) {
          childrenOrLeafHtml =
            '<div class="admin-orgchart-children">' +
              subs
                .map(function (s) {
                  var isReqPerfil = s.key === 'perfil';
                  var on = isLocked || isReqPerfil || Boolean(selectedMap[s.key]);
                  return (
                    '<label class="admin-orgchart-child-label' + (on ? ' is-checked' : '') + '">' +
                      '<input type="checkbox" data-upt-child="' + esc(s.key) + '" data-upt-of="' + esc(m.key) + '" ' + (on ? 'checked' : '') + (isLocked || isReqPerfil ? ' disabled' : '') + '>' +
                      '<span>' + esc(s.name) + '</span>' +
                    '</label>'
                  );
                })
                .join('') +
            '</div>';
        } else {
          childrenOrLeafHtml =
            '<div class="admin-orgchart-leaf-note">' +
              (isPerfil ? 'Acceso directo obligatorio' : 'Módulo de acceso directo') +
            '</div>';
        }

        return (
          '<div class="admin-orgchart-branch' + (someOn ? ' is-checked' : '') + '" data-upt-branch="' + esc(m.key) + '"' +
            (isSpecial ? ' style="border-color:rgba(15,118,110,0.45);"' : '') + '>' +
            '<label class="admin-orgchart-parent-label"' +
              (isSpecial ? ' style="background:rgba(15,118,110,0.1);border-color:rgba(15,118,110,0.35);"' : '') + '>' +
              '<input type="checkbox" data-upt-parent="' + esc(m.key) + '" ' + (allOn ? 'checked' : '') + (parentDisabled ? ' disabled' : '') + '>' +
              '<span style="flex:1;">' + esc(m.name) + '</span>' +
              (isSpecial
                ? '<span style="font-size:0.64rem;font-weight:800;padding:0.1rem 0.38rem;border-radius:999px;background:#0f766e;color:#fff;">Interno</span>'
                : '') +
              (subs.length > 0
                ? '<small data-upt-cnt="' + esc(m.key) + '" style="font-weight:800;color:#0f766e;font-size:0.72rem;white-space:nowrap;">' + checkedSubs.length + '/' + subs.length + '</small>'
                : '') +
            '</label>' +
            childrenOrLeafHtml +
          '</div>'
        );
      })
      .join('');

    var rootTitle = isBase
      ? 'MiniSistema ERP · Organigrama de Módulos y Submódulos'
      : esc(targetTenant.fantasy_name) + ' · Organigrama de Módulos y Submódulos';

    return (
      '<div id="' + esc(containerId) + '" class="admin-orgchart-container" data-upt-locked="' + (isLocked ? '1' : '0') + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.6rem;margin-bottom:0.9rem;">' +
          '<div>' +
            '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:0.5rem;">' +
              '<strong style="font-size:0.92rem;color:var(--text-primary,#112D3A);">🌳 Organigrama de Fichas / Módulos Asignados</strong>' +
              '<span data-upt-total-badge style="font-size:0.73rem;font-weight:800;padding:0.16rem 0.55rem;border-radius:999px;background:rgba(16,185,129,0.14);color:#065f46;border:1px solid rgba(16,185,129,0.35);">' +
                activeBranchesCount + ' módulos · ' + activeLeavesCount + ' fichas' +
              '</span>' +
            '</div>' +
            '<div style="font-size:0.76rem;color:var(--text-secondary,#475569);margin-top:0.2rem;">' +
              (isLocked
                ? 'Administrador General (@danielg): acceso total fijo a todos los módulos y submódulos del ecosistema.'
                : isBase
                  ? 'Tildá o destildá módulos padre o submódulos específicos. Incluye <strong>CRM</strong>, <strong>Mega Sistemas</strong> (ReikiOnLine, FeriARTE, Don Contador, Biblioteca Roncedo, AppCadi y Campo Directo) y <strong>MiniSistemas a Medida</strong> para delegar acceso puntual.'
                  : 'Tildá o destildá los módulos y submódulos contratados para <strong>' + esc(targetTenant.fantasy_name) + '</strong>.') +
            '</div>' +
          '</div>' +
          (!isLocked
            ? '<div style="display:flex;gap:0.35rem;flex-wrap:wrap;">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-upt-all style="padding:0.28rem 0.6rem;font-size:0.74rem;">✓ Todos</button>' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-upt-none style="padding:0.28rem 0.6rem;font-size:0.74rem;">✕ Ninguno</button>' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-upt-preset-caja style="padding:0.28rem 0.6rem;font-size:0.74rem;">🧾 Perfil Caja</button>' +
                (isBase
                  ? '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-upt-only-crm style="padding:0.28rem 0.6rem;font-size:0.74rem;border-color:#0f766e;color:#0f766e;">📋 Solo CRM</button>' +
                    '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-upt-only-mega style="padding:0.28rem 0.6rem;font-size:0.74rem;border-color:#0f766e;color:#0f766e;">🚀 Solo Mega Sistemas</button>'
                  : '') +
              '</div>'
            : '') +
        '</div>' +
        '<div class="admin-orgchart-root-wrap">' +
          '<div class="admin-orgchart-root-node">' +
            '<span>🏢</span>' +
            '<span>' + rootTitle + '</span>' +
          '</div>' +
          '<div class="admin-orgchart-root-stem"></div>' +
        '</div>' +
        '<div class="admin-orgchart-branches">' +
          branchesHtml +
        '</div>' +
      '</div>'
    );
  }

  function bindUserPermTree(containerEl) {
    if (!containerEl) return;

    function updateTotalSummary() {
      var badge = containerEl.querySelector('[data-upt-total-badge]');
      if (!badge) return;
      var modCount = 0;
      var leafCount = 0;
      containerEl.querySelectorAll('[data-upt-parent]').forEach(function (pChk) {
        var modKey = pChk.getAttribute('data-upt-parent');
        var children = Array.from(containerEl.querySelectorAll('[data-upt-of="' + modKey + '"]'));
        if (children.length > 0) {
          var onCount = children.filter(function (c) { return c.checked; }).length;
          if (onCount > 0) {
            modCount += 1;
            leafCount += onCount;
          }
        } else if (pChk.checked) {
          modCount += 1;
          leafCount += 1;
        }
      });
      badge.textContent = modCount + ' módulos · ' + leafCount + ' fichas';
    }

    function syncParent(modKey) {
      var pChk = containerEl.querySelector('[data-upt-parent="' + modKey + '"]');
      var branch = containerEl.querySelector('[data-upt-branch="' + modKey + '"]');
      var children = Array.from(containerEl.querySelectorAll('[data-upt-of="' + modKey + '"]'));
      if (!pChk) return;
      if (children.length === 0) {
        if (branch) branch.classList.toggle('is-checked', Boolean(pChk.checked));
        updateTotalSummary();
        return;
      }
      var onCount = 0;
      children.forEach(function (c) {
        if (c.checked) onCount += 1;
        var lbl = c.closest('.admin-orgchart-child-label');
        if (lbl) lbl.classList.toggle('is-checked', Boolean(c.checked));
      });
      pChk.checked = onCount > 0;
      pChk.indeterminate = onCount > 0 && onCount < children.length;
      if (branch) branch.classList.toggle('is-checked', onCount > 0);
      var cnt = containerEl.querySelector('[data-upt-cnt="' + modKey + '"]');
      if (cnt) cnt.textContent = onCount + '/' + children.length;
      updateTotalSummary();
    }

    containerEl.querySelectorAll('[data-upt-parent]').forEach(function (pChk) {
      var modKey = pChk.getAttribute('data-upt-parent');
      syncParent(modKey);
      pChk.addEventListener('change', function () {
        pChk.indeterminate = false;
        var children = containerEl.querySelectorAll('[data-upt-of="' + modKey + '"]');
        children.forEach(function (c) {
          if (!c.disabled) c.checked = pChk.checked;
        });
        syncParent(modKey);
      });
    });

    containerEl.querySelectorAll('[data-upt-child]').forEach(function (cChk) {
      cChk.addEventListener('change', function () {
        syncParent(cChk.getAttribute('data-upt-of'));
      });
    });

    var btnAll = containerEl.querySelector('[data-upt-all]');
    if (btnAll) {
      btnAll.addEventListener('click', function () {
        containerEl.querySelectorAll('[data-upt-parent], [data-upt-child]').forEach(function (chk) {
          if (!chk.disabled) {
            chk.checked = true;
            chk.indeterminate = false;
          }
        });
        containerEl.querySelectorAll('[data-upt-parent]').forEach(function (p) {
          syncParent(p.getAttribute('data-upt-parent'));
        });
      });
    }

    var btnNone = containerEl.querySelector('[data-upt-none]');
    if (btnNone) {
      btnNone.addEventListener('click', function () {
        containerEl.querySelectorAll('[data-upt-parent], [data-upt-child]').forEach(function (chk) {
          if (!chk.disabled) {
            chk.checked = false;
            chk.indeterminate = false;
          }
        });
        containerEl.querySelectorAll('[data-upt-parent]').forEach(function (p) {
          syncParent(p.getAttribute('data-upt-parent'));
        });
      });
    }

    var btnCaja = containerEl.querySelector('[data-upt-preset-caja]');
    if (btnCaja) {
      btnCaja.addEventListener('click', function () {
        var cajaParents = { facturacion: true, clientes: true, fidelizacion: true, verificador: true, tema: true, perfil: true };
        containerEl.querySelectorAll('[data-upt-parent]').forEach(function (pChk) {
          var modKey = pChk.getAttribute('data-upt-parent');
          var isOn = Boolean(cajaParents[modKey]);
          if (!pChk.disabled) {
            pChk.checked = isOn;
            pChk.indeterminate = false;
          }
          containerEl.querySelectorAll('[data-upt-of="' + modKey + '"]').forEach(function (c) {
            if (!c.disabled) {
              var ck = c.getAttribute('data-upt-child');
              c.checked = isOn || ck === 'perfil' || ck === 'tema';
            }
          });
          syncParent(modKey);
        });
      });
    }

    var btnOnlyCrm = containerEl.querySelector('[data-upt-only-crm]');
    if (btnOnlyCrm) {
      btnOnlyCrm.addEventListener('click', function () {
        containerEl.querySelectorAll('[data-upt-parent], [data-upt-child]').forEach(function (chk) {
          if (!chk.disabled) {
            chk.checked = false;
            chk.indeterminate = false;
          }
        });
        var crmParent = containerEl.querySelector('[data-upt-parent="crm"]');
        if (crmParent && !crmParent.disabled) {
          crmParent.checked = true;
          containerEl.querySelectorAll('[data-upt-of="crm"]').forEach(function (c) {
            if (!c.disabled) c.checked = true;
          });
        } else {
          containerEl.querySelectorAll('[data-upt-child^="crm:"]').forEach(function (c) {
            if (!c.disabled) c.checked = true;
          });
        }
        containerEl.querySelectorAll('[data-upt-parent]').forEach(function (p) {
          syncParent(p.getAttribute('data-upt-parent'));
        });
        var crmBranch =
          containerEl.querySelector('[data-upt-branch="crm"]') ||
          containerEl.querySelector('[data-upt-branch="ayuda"]');
        if (crmBranch && typeof crmBranch.scrollIntoView === 'function') {
          crmBranch.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }

    var btnMega = containerEl.querySelector('[data-upt-only-mega]');
    if (btnMega) {
      btnMega.addEventListener('click', function () {
        containerEl.querySelectorAll('[data-upt-parent], [data-upt-child]').forEach(function (chk) {
          if (!chk.disabled) {
            chk.checked = false;
            chk.indeterminate = false;
          }
        });
        var megaParent = containerEl.querySelector('[data-upt-parent="mega_sistemas"]');
        if (megaParent && !megaParent.disabled) {
          megaParent.checked = true;
          containerEl.querySelectorAll('[data-upt-of="mega_sistemas"]').forEach(function (c) {
            if (!c.disabled) c.checked = true;
          });
        }
        containerEl.querySelectorAll('[data-upt-parent]').forEach(function (p) {
          syncParent(p.getAttribute('data-upt-parent'));
        });
        var megaBranch = containerEl.querySelector('[data-upt-branch="mega_sistemas"]');
        if (megaBranch && typeof megaBranch.scrollIntoView === 'function') {
          megaBranch.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  }

  function collectUserPermTreeKeys(containerEl) {
    if (!containerEl) return [];
    var set = { perfil: true };
    containerEl.querySelectorAll('[data-upt-parent]').forEach(function (pChk) {
      var modKey = pChk.getAttribute('data-upt-parent');
      var children = Array.from(containerEl.querySelectorAll('[data-upt-of="' + modKey + '"]'));
      if (children.length === 0) {
        if (pChk.checked) set[modKey] = true;
      } else {
        var anyOn = false;
        children.forEach(function (c) {
          if (c.checked) {
            set[c.getAttribute('data-upt-child')] = true;
            anyOn = true;
          }
        });
        if (anyOn) set[modKey] = true;
      }
    });
    if (Object.keys(set).some(function (k) { return k.indexOf('crm:') === 0; })) {
      set['crm'] = true;
    }
    return Object.keys(set);
  }

  function sanitizeSlugLocal(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\.com\.ar.*$|\.ar.*$/g, '')
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, 36);
  }

  function formatDateTimeAr(isoStr) {
    if (!isoStr) return '—';
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return String(isoStr);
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

  function formatDateAr(isoStr) {
    if (!isoStr) return '—';
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return String(isoStr);
    return d.toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Cordoba',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  }

  function generateRandomPass() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    var out = '';
    for (var i = 0; i < 6; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
    return out + '26';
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
        localStorage.getItem(pfx + 'erp_active_admin_v1') ||
        sessionStorage.getItem('erp_active_admin_v1') ||
        localStorage.getItem('erp_active_admin_v1');
      if (raw) return JSON.parse(raw);
    } catch (_e) {}
    if (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.initialUser) {
      return window.__ERP_TENANT_BOOT__.initialUser;
    }
    return null;
  }

  function isDanielGeneralAdmin() {
    var isBaseTenant = Boolean(
      (window.__ERP_TENANT_BOOT__ && window.__ERP_TENANT_BOOT__.isBase) ||
        (window.ERP_BRAND && window.ERP_BRAND.isBase)
    );
    if (!isBaseTenant) return false;
    var u = getActiveUser();
    if (!u || !u.username) return false;
    return String(u.username).trim().toLowerCase() === 'danielg';
  }

  async function apiSuperAdmin(method, bodyOrQuery) {
    var url = '/sistema/api/superadmin.php';
    var opts = { method: method, headers: { 'Content-Type': 'application/json' } };
    if (method === 'GET' && bodyOrQuery) {
      url += '?' + new URLSearchParams(bodyOrQuery).toString();
      delete opts.headers['Content-Type'];
    } else if (method === 'POST') {
      opts.body = JSON.stringify(bodyOrQuery || {});
    }
    var res = await fetch(url, opts);
    return res.json();
  }

  function getViewTitle(viewKey) {
    if (viewKey === 'tenants') return 'Sistemas Habilitados';
    if (viewKey === 'new' || viewKey === 'pricing') return 'Habilitar Nuevo Sistema';
    if (viewKey === 'quotes') return 'Alta y Seguimiento de Presupuestos';
    if (viewKey === 'modules_pricing') return 'Módulos y Precios';
    if (viewKey === 'secrets') return 'Credenciales API';
    if (viewKey === 'users') return 'Usuarios';
    return 'Administrador General';
  }

  function getModuleSubmodules(mod) {
    if (Array.isArray(mod.submodules) && mod.submodules.length > 0) {
      return mod.submodules;
    }
    return [{ key: mod.key, name: mod.name, defaultMonthlyArs: Number(mod.defaultMonthlyArs || 0) }];
  }

  function syncSubmodulePricesFromServer(data, forceOverwrite) {
    if (!data || !Array.isArray(data.commercialModules)) return;
    var cfg = data.pricingConfig || {};
    var modPrices = cfg.module_prices || {};
    data.commercialModules.forEach(function (m) {
      var subs = getModuleSubmodules(m);
      var mEntry = modPrices[m.key] || {};
      var srvSubMap = mEntry.submodulePrices || {};
      subs.forEach(function (s) {
        if (forceOverwrite || STATE_SA.submodulePrices[s.key] === undefined) {
          var v =
            srvSubMap[s.key] !== undefined
              ? Number(srvSubMap[s.key])
              : Number(s.defaultMonthlyArs || 0);
          STATE_SA.submodulePrices[s.key] = Math.max(0, Math.round(v));
        }
      });
      if (
        (forceOverwrite || STATE_SA.quoteDiscountsByMod[m.key] === undefined) &&
        Number(mEntry.defaultDiscountPct || 0) > 0
      ) {
        STATE_SA.quoteDiscountsByMod[m.key] = Number(mEntry.defaultDiscountPct || 0);
      }
    });
  }

  function initModulesPricingDraftFromServer(data) {
    if (!data || !Array.isArray(data.commercialModules)) return;
    var cfg = data.pricingConfig || {};
    var modPrices = cfg.module_prices || {};
    STATE_SA.mpDraftOpt1 = Math.max(0, Math.round(Number(cfg.option_1_base ?? 35000)));
    STATE_SA.mpDraftOpt2 = Math.max(0, Math.round(Number(cfg.option_2_base ?? 15000)));
    STATE_SA.mpDraftUserUnitPrice = Math.max(0, Math.round(Number(cfg.user_unit_price ?? 5000)));
    STATE_SA.mpDraftDefaultMaxUsers = Math.max(1, Math.min(500, Math.round(Number(cfg.default_max_users ?? 3))));
    STATE_SA.mpDraftDefaultCajas = Math.max(1, Math.min(20, Math.round(Number(cfg.default_cajas_count ?? 1))));
    STATE_SA.mpDraftPrices = {};
    STATE_SA.mpDraftModDiscounts = {};
    data.commercialModules.forEach(function (m) {
      var mEntry = modPrices[m.key] || {};
      STATE_SA.mpDraftModDiscounts[m.key] = Math.min(100, Math.max(0, Number(mEntry.defaultDiscountPct || 0)));
      getModuleSubmodules(m).forEach(function (s) {
        STATE_SA.mpDraftPrices[s.key] = getOfficialSubmodulePrice(data, m.key, s);
      });
    });
  }

  function applyActivityPresetSubmodules(actividad) {
    var data = STATE_SA.data;
    if (!data || !Array.isArray(data.commercialModules)) return;
    var targetModKeys;
    if (actividad === 'servicios') {
      targetModKeys = ['servicios', 'facturacion', 'clientes', 'manual_usuario'];
    } else if (actividad === 'mixta') {
      targetModKeys = [
        'servicios',
        'facturacion',
        'articulos',
        'clientes',
        'proveedores',
        'fondos',
        'manual_usuario'
      ];
    } else {
      targetModKeys = [
        'facturacion',
        'articulos',
        'clientes',
        'proveedores',
        'fondos',
        'manual_usuario'
      ];
    }
    var nextSubs = {};
    data.commercialModules.forEach(function (m) {
      if (targetModKeys.indexOf(m.key) !== -1) {
        getModuleSubmodules(m).forEach(function (s) {
          nextSubs[s.key] = true;
        });
      }
    });
    STATE_SA.selectedSubmodules = nextSubs;
  }

  function resetNewConfiguratorBlank() {
    STATE_SA.editingQuoteId = '';
    STATE_SA.editingQuoteNumero = '';
    STATE_SA.editingQuoteEstado = 'BORRADOR';
    STATE_SA.quoteClientId = '__NEW__';
    STATE_SA.newOptionType = 1;
    STATE_SA.newMaxUsers = null;
    STATE_SA.newCajasCount = null;
    STATE_SA.newActividadNegocio = 'comercial';
    STATE_SA.quoteDiscountsByMod = {};
    STATE_SA.quoteGlobalType = 'none';
    STATE_SA.quoteGlobalPct = 0;
    STATE_SA.quoteGlobalFixed = 0;
    STATE_SA.quoteTempMonths = 3;
    STATE_SA.newLogo1x1Data = '';
    STATE_SA.newLogoHorizData = '';
    STATE_SA.draftForm = {
      slug: '',
      fantasyName: '',
      businessName: '',
      cuit: '',
      contactName: '',
      payerEmail: '',
      whatsappDigits: '',
      localidad: 'RÍO CUARTO',
      customDomain: '',
      primaryHex: '#112D3A',
      accentHex: '#56D7A1',
      logo1x1Url: '',
      logoHorizontalUrl: '',
      validDays: 15,
      notas: '',
      trialHours: 72,
      demoUsername: '',
      demoPassword: 'Demo2026',
      adminUsername: '',
      adminPassword: '',
      adminName: '',
      linkedTenantSlug: ''
    };
    if (STATE_SA.data) {
      STATE_SA.submodulePrices = {};
      syncSubmodulePricesFromServer(STATE_SA.data);
      applyActivityPresetSubmodules('comercial');
    }
  }

  function loadQuoteIntoConfigurator(q) {
    if (!q) return;
    STATE_SA.editingQuoteId = q.id || '';
    STATE_SA.editingQuoteNumero = q.numero || '';
    STATE_SA.editingQuoteEstado = q.estado || 'ENVIADO';
    var matchedQuoteCli =
      (q.linkedClientId && (STATE_SA.clientesCache || []).find(function (c) { return c && String(c.id) === String(q.linkedClientId); })) ||
      findMatchingSaClientForQuote(q);
    STATE_SA.quoteClientId = matchedQuoteCli ? String(matchedQuoteCli.id) : '__NEW__';
    STATE_SA.newOptionType = Number(q.optionType) === 2 ? 2 : 1;
    STATE_SA.newActividadNegocio = q.actividadNegocio || 'comercial';
    STATE_SA.quoteGlobalType = q.globalDiscountType || 'none';
    STATE_SA.quoteGlobalPct = Number(q.globalDiscountPct || 0);
    STATE_SA.quoteGlobalFixed = Number(q.globalDiscountFixed || 0);
    STATE_SA.quoteTempMonths = Number(q.temporaryMonths || 3) || 3;

    var nextDisc = Object.assign({}, q.moduleDiscountsPct || {});
    nextDisc['__opt' + STATE_SA.newOptionType] = Number(q.optionDiscountPct || 0);
    STATE_SA.quoteDiscountsByMod = nextDisc;

    if (STATE_SA.data) {
      STATE_SA.submodulePrices = {};
      syncSubmodulePricesFromServer(STATE_SA.data);
    }
    if (q.submodulePricesSnapshot && typeof q.submodulePricesSnapshot === 'object') {
      Object.keys(q.submodulePricesSnapshot).forEach(function (sk) {
        STATE_SA.submodulePrices[sk] = Math.max(0, Math.round(Number(q.submodulePricesSnapshot[sk] || 0)));
      });
      if (
        STATE_SA.submodulePrices['facturacion:caja'] === undefined &&
        q.submodulePricesSnapshot['facturacion:caja1'] !== undefined
      ) {
        STATE_SA.submodulePrices['facturacion:caja'] = Math.max(
          0,
          Math.round(Number(q.submodulePricesSnapshot['facturacion:caja1'] || 10000))
        );
      }
    }
    if (q.cajaUnitPriceArs !== undefined && q.cajaUnitPriceArs !== null) {
      STATE_SA.submodulePrices['facturacion:caja'] = Math.max(0, Math.round(Number(q.cajaUnitPriceArs || 0)));
    }
    if (q.maxUsers !== undefined && q.maxUsers !== null && Number(q.maxUsers) > 0) {
      STATE_SA.newMaxUsers = Math.max(1, Math.min(500, Math.round(Number(q.maxUsers))));
    }
    if (q.usersDiscountPct !== undefined && q.usersDiscountPct !== null) {
      STATE_SA.quoteDiscountsByMod.__users = Math.min(100, Math.max(0, Number(q.usersDiscountPct || 0)));
    }
    if (q.userUnitPriceArs !== undefined && q.userUnitPriceArs !== null && STATE_SA.data && STATE_SA.data.pricingConfig) {
      STATE_SA.data.pricingConfig.user_unit_price = Math.max(0, Math.round(Number(q.userUnitPriceArs || 0)));
    }

    var nextSel = {};
    var subArr = Array.isArray(q.selectedSubmoduleKeys) ? q.selectedSubmoduleKeys : [];
    var legacyCajaCnt = 0;
    if (subArr.length > 0) {
      subArr.forEach(function (sk) {
        if (/^facturacion:caja\d+$/.test(sk)) {
          legacyCajaCnt += 1;
          nextSel['facturacion:caja'] = true;
        } else {
          nextSel[sk] = true;
        }
      });
    } else if (Array.isArray(q.selectedModuleKeys) && STATE_SA.data) {
      (STATE_SA.data.commercialModules || []).forEach(function (m) {
        if (q.selectedModuleKeys.indexOf(m.key) !== -1) {
          getModuleSubmodules(m).forEach(function (s) {
            nextSel[s.key] = true;
          });
        }
      });
    }
    if (q.cajasCount !== undefined && q.cajasCount !== null && Number(q.cajasCount) > 0) {
      STATE_SA.newCajasCount = Math.max(1, Math.min(20, Math.round(Number(q.cajasCount))));
    } else if (legacyCajaCnt > 0) {
      STATE_SA.newCajasCount = Math.max(1, Math.min(20, legacyCajaCnt));
    }
    STATE_SA.selectedSubmodules = nextSel;

    STATE_SA.draftForm = {
      slug: q.slug || '',
      fantasyName: q.fantasyName || '',
      businessName: q.businessName || '',
      cuit: q.cuit || '',
      contactName: q.contactName || '',
      payerEmail: q.payerEmail || '',
      whatsappDigits: q.whatsappDigits || '',
      localidad: q.localidad || 'RÍO CUARTO',
      customDomain: q.customDomain || '',
      primaryHex: q.primaryHex || '#112D3A',
      accentHex: q.accentHex || '#56D7A1',
      logo1x1Url: q.logo1x1Url || '',
      logoHorizontalUrl: q.logoHorizontalUrl || '',
      validDays: Number(q.validDays || 15),
      notas: q.notas || '',
      trialHours: Number(q.trialHours || 72),
      demoUsername: q.demoUsername || '',
      demoPassword: q.demoPassword || 'Demo2026',
      adminUsername: q.adminUsername || '',
      adminPassword: q.adminPassword || '',
      adminName: q.adminName || '',
      linkedTenantSlug: q.linkedTenantSlug || ''
    };
    STATE_SA.newSubTab = 'config';
  }

  function computeTreeQuote() {
    var data = STATE_SA.data;
    if (!data) {
      return {
        optionRaw: 0,
        optionDiscPct: 0,
        optionBase: 0,
        maxUsers: 3,
        userUnitPrice: 5000,
        usersRaw: 15000,
        usersDiscPct: 0,
        usersNet: 15000,
        modTotal: 0,
        subtotal: 0,
        promoMonthly: 0,
        regularMonthly: 0,
        months: 0,
        selectedModCount: 0,
        selectedSubCount: 0,
        selectedModuleKeys: [],
        selectedSubmoduleKeys: [],
        moduleBreakdown: []
      };
    }
    var cfg = data.pricingConfig || {};
    var optType = STATE_SA.newOptionType === 2 ? 2 : 1;
    var rawOptBase = Math.max(
      0,
      Math.round(Number(optType === 1 ? cfg.option_1_base ?? 35000 : cfg.option_2_base ?? 15000))
    );
    var optDiscPct = Math.min(
      100,
      Math.max(0, Number(STATE_SA.quoteDiscountsByMod['__opt' + optType] || 0))
    );
    var optionBase = Math.round(rawOptBase * (1 - optDiscPct / 100));

    var maxUsers = Math.max(
      1,
      Math.min(
        500,
        Math.round(
          Number(
            STATE_SA.newMaxUsers != null
              ? STATE_SA.newMaxUsers
              : (cfg.default_max_users ?? 3)
          )
        )
      )
    );
    var userUnitPrice = Math.max(0, Math.round(Number(cfg.user_unit_price ?? 5000)));
    var usersDiscPct = Math.min(100, Math.max(0, Number(STATE_SA.quoteDiscountsByMod.__users || 0)));
    var usersRaw = maxUsers * userUnitPrice;
    var usersNet = Math.max(0, Math.round(usersRaw * (1 - usersDiscPct / 100)));

    var cajasCount = Math.max(
      1,
      Math.min(
        20,
        Math.round(
          Number(
            STATE_SA.newCajasCount != null
              ? STATE_SA.newCajasCount
              : (cfg.default_cajas_count ?? 1)
          )
        )
      )
    );
    var cajaUnitPrice = Math.max(
      0,
      Math.round(
        STATE_SA.submodulePrices['facturacion:caja'] !== undefined
          ? Number(STATE_SA.submodulePrices['facturacion:caja'])
          : Number(
              (cfg.module_prices &&
                cfg.module_prices.facturacion &&
                cfg.module_prices.facturacion.submodulePrices &&
                (cfg.module_prices.facturacion.submodulePrices['facturacion:caja'] ??
                  cfg.module_prices.facturacion.submodulePrices['facturacion:caja1'])) ??
                10000
            )
      )
    );

    var modTotal = 0;
    var selectedModKeys = [];
    var selectedSubKeys = [];
    var breakdown = [];

    (data.commercialModules || []).forEach(function (m) {
      var subs = getModuleSubmodules(m);
      var catalogSum = 0;
      var activeSum = 0;
      var chosenSubs = [];

      subs.forEach(function (s) {
        var sp = Math.max(
          0,
          Math.round(
            STATE_SA.submodulePrices[s.key] !== undefined
              ? Number(STATE_SA.submodulePrices[s.key])
              : Number(s.defaultMonthlyArs || 0)
          )
        );
        var mult = s.key === 'facturacion:caja' || s.isQuantityBased ? cajasCount : 1;
        var lineTotal = sp * mult;
        catalogSum += lineTotal;
        if (STATE_SA.selectedSubmodules[s.key]) {
          activeSum += lineTotal;
          selectedSubKeys.push(s.key);
          chosenSubs.push({ key: s.key, name: s.name, price: lineTotal, unitPrice: sp, qty: mult });
        }
      });

      var modDiscPct = Math.min(
        100,
        Math.max(0, Number(STATE_SA.quoteDiscountsByMod[m.key] || 0))
      );
      var hasSelection = chosenSubs.length > 0;
      var modNet = hasSelection ? Math.max(0, Math.round(activeSum * (1 - modDiscPct / 100))) : 0;

      if (hasSelection) {
        selectedModKeys.push(m.key);
        modTotal += modNet;
      }

      breakdown.push({
        key: m.key,
        name: m.name,
        totalSubsCount: subs.length,
        selectedSubsCount: chosenSubs.length,
        catalogSum: catalogSum,
        selectedBaseSum: activeSum,
        discountPct: modDiscPct,
        netSelected: modNet,
        chosenSubs: chosenSubs
      });
    });

    var subtotal = Math.max(0, Math.round(optionBase + usersNet + modTotal));
    var gType = STATE_SA.quoteGlobalType || 'none';
    var gPct = gType === 'none' ? 0 : Math.min(100, Math.max(0, Number(STATE_SA.quoteGlobalPct || 0)));
    var gFix = gType === 'none' ? 0 : Math.max(0, Math.round(Number(STATE_SA.quoteGlobalFixed || 0)));
    var discounted = Math.max(0, Math.round(subtotal * (1 - gPct / 100) - gFix));
    var months = gType === 'temporary' ? Math.max(1, Number(STATE_SA.quoteTempMonths || 3)) : 0;

    return {
      optionRaw: rawOptBase,
      optionDiscPct: optDiscPct,
      optionBase: optionBase,
      maxUsers: maxUsers,
      userUnitPrice: userUnitPrice,
      usersRaw: usersRaw,
      usersDiscPct: usersDiscPct,
      usersNet: usersNet,
      cajasCount: cajasCount,
      cajaUnitPrice: cajaUnitPrice,
      modTotal: modTotal,
      subtotal: subtotal,
      promoMonthly: gType === 'none' ? subtotal : discounted,
      regularMonthly: gType === 'permanent' ? discounted : subtotal,
      months: months,
      selectedModCount: selectedModKeys.length,
      selectedSubCount: selectedSubKeys.length,
      selectedModuleKeys: selectedModKeys,
      selectedSubmoduleKeys: selectedSubKeys,
      moduleBreakdown: breakdown
    };
  }

  function ensureSectionsMounted() {
    var erpMain = document.querySelector('.erp-main');
    if (!erpMain) return null;

    var menuSec = document.getElementById('sec-menu-superadmin');
    var detailSec = document.getElementById('sec-superadmin-detail');

    // Reconstruir limpio si había una versión previa del menú
    if (
      menuSec &&
      (menuSec.querySelector('[data-sa-open-view="pricing"]') ||
        menuSec.querySelector('[data-sa-open-view="crm"]') ||
        !menuSec.querySelector('[data-sa-open-view="quotes"]') ||
        !menuSec.querySelector('[data-sa-open-view="modules_pricing"]') ||
        !menuSec.dataset.saCircuitV4)
    ) {
      menuSec.remove();
      menuSec = null;
    }

    if (!menuSec) {
      menuSec = document.createElement('section');
      menuSec.id = 'sec-menu-superadmin';
      menuSec.dataset.saCircuitV4 = '1';
      menuSec.className = 'erp-section';
      menuSec.hidden = true;
      menuSec.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">' +
          '<div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ms-sa-back-home-btn">← Volver a Pantalla Principal</button>' +
            '<span class="module-breadcrumb">ERP en Línea · <strong>Administrador General (@danielg)</strong></span>' +
          '</div>' +
          '<div style="display:inline-flex;align-items:center;gap:0.65rem;background:#112D3A;border-radius:12px;padding:0.35rem 0.85rem;">' +
            '<img src="/sistema/assets/img/minisistema/logo-horizontal.png" alt="MiniSistema" style="height:26px;width:auto;object-fit:contain;background:transparent;border:none;display:block;">' +
            '<span style="background:#56D7A1;color:#112D3A;font-size:0.68rem;font-weight:900;padding:0.15rem 0.5rem;border-radius:999px;">EXCLUSIVO @danielg</span>' +
          '</div>' +
        '</div>' +
        '<div class="modules-grid" aria-label="Submódulos de Administrador General">' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="quotes">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
                '<polyline points="14 2 14 8 20 8"></polyline>' +
                '<line x1="16" y1="13" x2="8" y2="13"></line>' +
                '<line x1="16" y1="17" x2="8" y2="17"></line>' +
                '<polyline points="10 9 9 9 8 9"></polyline>' +
              '</svg>' +
            '</div>' +
            '<h3>Alta y Seguimiento de Presupuestos</h3>' +
          '</article>' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="new">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<circle cx="12" cy="12" r="10"></circle>' +
                '<line x1="12" y1="8" x2="12" y2="16"></line>' +
                '<line x1="8" y1="12" x2="16" y2="12"></line>' +
              '</svg>' +
            '</div>' +
            '<h3>Habilitar Nuevo Sistema</h3>' +
          '</article>' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="tenants">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<rect x="4" y="2" width="16" height="20" rx="2" ry="2"></rect>' +
                '<path d="M9 22v-4h6v4"></path>' +
                '<path d="M8 6h.01"></path><path d="M16 6h.01"></path><path d="M12 6h.01"></path>' +
                '<path d="M12 10h.01"></path><path d="M12 14h.01"></path><path d="M16 10h.01"></path>' +
                '<path d="M16 14h.01"></path><path d="M8 10h.01"></path><path d="M8 14h.01"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Sistemas Habilitados</h3>' +
          '</article>' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="modules_pricing">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>' +
                '<line x1="7" y1="7" x2="7.01" y2="7"></line>' +
              '</svg>' +
            '</div>' +
            '<h3>Módulos y Precios</h3>' +
          '</article>' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="users">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>' +
                '<circle cx="9" cy="7" r="4"></circle>' +
                '<path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>' +
                '<path d="M16 3.13a4 4 0 0 1 0 7.75"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Usuarios</h3>' +
          '</article>' +
          '<article class="module-card" role="button" tabindex="0" data-sa-open-view="secrets">' +
            '<div class="module-icon" aria-hidden="true">' +
              '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>' +
                '<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>' +
              '</svg>' +
            '</div>' +
            '<h3>Credenciales API</h3>' +
          '</article>' +
        '</div>';

      erpMain.appendChild(menuSec);

      menuSec.querySelector('#ms-sa-back-home-btn').addEventListener('click', function () {
        closeSuperAdminSectionsToHome();
      });

      menuSec.querySelectorAll('[data-sa-open-view]').forEach(function (card) {
        card.addEventListener('click', function () {
          var v = card.getAttribute('data-sa-open-view');
          openSuperAdminView(v);
        });
        card.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            var v = card.getAttribute('data-sa-open-view');
            openSuperAdminView(v);
          }
        });
      });
    }

    if (!detailSec) {
      detailSec = document.createElement('section');
      detailSec.id = 'sec-superadmin-detail';
      detailSec.className = 'erp-section';
      detailSec.hidden = true;
      detailSec.innerHTML =
        '<div class="module-back-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">' +
          '<div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">' +
            '<button type="button" class="btn-back-home" id="ms-sa-back-menu-btn">← Volver a Administrador General</button>' +
            '<span class="module-breadcrumb">ERP en Línea · Administrador General · <strong id="ms-sa-detail-breadcrumb">Sistemas Habilitados</strong></span>' +
          '</div>' +
          '<div style="display:inline-flex;align-items:center;gap:0.65rem;background:#112D3A;border-radius:12px;padding:0.35rem 0.85rem;">' +
            '<img src="/sistema/assets/img/minisistema/logo-horizontal.png" alt="MiniSistema" style="height:26px;width:auto;object-fit:contain;background:transparent;border:none;display:block;">' +
            '<span style="background:#56D7A1;color:#112D3A;font-size:0.68rem;font-weight:900;padding:0.15rem 0.5rem;border-radius:999px;">@danielg</span>' +
          '</div>' +
        '</div>' +
        '<div id="ms-sa-feedback" style="display:none;margin:0 0 1rem;padding:0.75rem 1rem;border-radius:10px;font-weight:700;font-size:0.86rem;"></div>' +
        '<div id="ms-sa-body">Cargando datos...</div>';

      erpMain.appendChild(detailSec);

      detailSec.querySelector('#ms-sa-back-menu-btn').addEventListener('click', function () {
        openSuperAdminView('menu');
      });
    }

    return { menuSec: menuSec, detailSec: detailSec };
  }

  function closeSuperAdminSectionsToHome() {
    var menuSec = document.getElementById('sec-menu-superadmin');
    var detailSec = document.getElementById('sec-superadmin-detail');
    if (menuSec) menuSec.hidden = true;
    if (detailSec) detailSec.hidden = true;
    var inicioSec = document.getElementById('sec-inicio');
    if (inicioSec) inicioSec.hidden = false;
    var backBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backBtn) backBtn.hidden = true;
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) topbarModInd.hidden = true;
  }

  async function openSuperAdminView(viewKey) {
    if (viewKey === 'pricing') viewKey = 'new';
    if (viewKey === 'minisistemas_medida') {
      var menuSecMm = document.getElementById('sec-menu-superadmin');
      var detailSecMm = document.getElementById('sec-superadmin-detail');
      if (menuSecMm) menuSecMm.hidden = true;
      if (detailSecMm) detailSecMm.hidden = true;
      if (typeof window.__MS_MINISISTEMAS_MEDIDA_OPEN__ === 'function') {
        window.__MS_MINISISTEMAS_MEDIDA_OPEN__('menu');
      } else {
        var mmCard = document.getElementById('ms-minisistemas-medida-home-card');
        if (mmCard) mmCard.click();
      }
      return;
    }
    if (viewKey === 'crm') {
      var menuSec0 = document.getElementById('sec-menu-superadmin');
      var detailSec0 = document.getElementById('sec-superadmin-detail');
      if (menuSec0) menuSec0.hidden = true;
      if (detailSec0) detailSec0.hidden = true;
      var crmCard = document.getElementById('card-inicio-crm');
      if (crmCard) {
        crmCard.click();
      } else {
        document.querySelectorAll('.erp-main > .erp-section').forEach(function (sec) {
          sec.hidden = true;
        });
        var crmSec = document.getElementById('sec-crm');
        if (crmSec) crmSec.hidden = false;
      }
      if (typeof window.initOrRefreshCrmSection === 'function') {
        window.initOrRefreshCrmSection();
      }
      return;
    }
    var secs = ensureSectionsMounted();
    if (!secs) return;
    STATE_SA.activeView = viewKey || 'menu';
    if (viewKey === 'quotes' && !STATE_SA._keepQuotesEditor) {
      STATE_SA.quotesSubMode = 'list';
    }
    STATE_SA._keepQuotesEditor = false;
    if (viewKey !== 'tenants') {
      STATE_SA.managingUsersSlug = null;
    }

    document.querySelectorAll('.erp-main > .erp-section').forEach(function (sec) {
      sec.hidden = true;
    });

    var backTopBtn = document.getElementById('btn-topbar-back-facturacion');
    if (backTopBtn) {
      backTopBtn.hidden = false;
      backTopBtn.textContent = '← Atrás';
    }
    var topbarModInd = document.getElementById('topbar-caja-indicator');
    if (topbarModInd) {
      topbarModInd.hidden = false;
      topbarModInd.textContent =
        STATE_SA.activeView === 'menu'
          ? 'Administrador General'
          : 'Administrador General · ' + getViewTitle(STATE_SA.activeView);
    }

    if (STATE_SA.activeView === 'menu') {
      secs.menuSec.hidden = false;
      secs.detailSec.hidden = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (!STATE_SA.data) {
        reloadSuperAdminData(false);
      }
      return;
    }

    secs.menuSec.hidden = true;
    secs.detailSec.hidden = false;
    var bc = document.getElementById('ms-sa-detail-breadcrumb');
    if (bc) bc.textContent = getViewTitle(STATE_SA.activeView);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    await reloadSuperAdminData(true);
  }

  function showFeedback(msg, isError) {
    var box = document.getElementById('ms-sa-feedback');
    if (!box) return;
    box.style.display = 'block';
    box.style.background = isError ? '#fee2e2' : '#dcfce7';
    box.style.color = isError ? '#991b1b' : '#065f46';
    box.style.border = isError ? '1px solid #f87171' : '1px solid #34d399';
    box.textContent = msg;
    setTimeout(function () {
      if (box.textContent === msg) box.style.display = 'none';
    }, 8000);
  }

  async function reloadSuperAdminData(shouldRender) {
    var bodyEl = document.getElementById('ms-sa-body');
    if (shouldRender && bodyEl && !STATE_SA.data) {
      bodyEl.innerHTML = '<p style="font-weight:700;">Conectando con Supabase (minisistema-erp)...</p>';
    }
    var json = await apiSuperAdmin('GET');
    if (!json || !json.ok) {
      if (shouldRender && bodyEl) {
        bodyEl.innerHTML =
          '<p style="color:#991b1b;font-weight:700;">' +
          esc((json && json.message) || 'No se pudo cargar el módulo.') +
          '</p>';
      }
      return;
    }
    STATE_SA.data = json;
    syncSubmodulePricesFromServer(json, STATE_SA.activeView === 'modules_pricing');
    if (STATE_SA.activeView === 'modules_pricing') {
      initModulesPricingDraftFromServer(json);
    }
    if (Object.keys(STATE_SA.selectedSubmodules).length === 0) {
      applyActivityPresetSubmodules(STATE_SA.newActividadNegocio || 'comercial');
    }
    if (shouldRender) {
      renderBody();
    }
  }

  // =========================================================================
  // GENERADOR DE PRESUPUESTO EN PDF (IMPRESIÓN / GUARDADO A4 PROFESIONAL)
  // =========================================================================
  function openQuotePdfWindow(quoteRecord) {
    if (!quoteRecord) return;
    var data = STATE_SA.data || {};
    var allMods = data.commercialModules || [];
    var subMapCfg = quoteRecord.submodulePricesSnapshot || {};
    var modDiscMap = quoteRecord.moduleDiscountsPct || {};
    var selSubSet = {};
    (quoteRecord.selectedSubmoduleKeys || []).forEach(function (k) {
      selSubSet[k] = true;
    });

    var optLabel =
      Number(quoteRecord.optionType) === 1
        ? 'Opción 1 · Dominio y Marca Propia' +
          (quoteRecord.customDomain ? ' (' + quoteRecord.customDomain + ')' : '')
        : 'Opción 2 · Subruta Oficial MiniSistema (minisistema.com.ar/' +
          (quoteRecord.slug || 'comercio') +
          ')';

    var fechaEmision = formatDateAr(quoteRecord.updatedAt || quoteRecord.createdAt || new Date().toISOString());
    var validDays = Number(quoteRecord.validDays || 15);
    var vencDate = new Date(
      (quoteRecord.createdAt ? Date.parse(quoteRecord.createdAt) : Date.now()) +
        validDays * 86400000
    );
    var fechaValidez = formatDateAr(vencDate.toISOString());

    var itemsRowsHtml = '';
    var optRaw = Number(quoteRecord.optionBasePrice || 0);
    var optDisc = Number(quoteRecord.optionDiscountPct || 0);
    var optNet = Number(quoteRecord.optionNet != null ? quoteRecord.optionNet : Math.round(optRaw * (1 - optDisc / 100)));

    itemsRowsHtml +=
      '<tr class="mod-row">' +
        '<td><strong>Infraestructura Base — ' + esc(optLabel) + '</strong><div class="sub-note">Base de datos aislada en la nube, copias de seguridad, SSL y actualizaciones continuas.</div></td>' +
        '<td class="num">' + fmtArs.format(optRaw) + '</td>' +
        '<td class="num">' + (optDisc > 0 ? optDisc + '%' : '—') + '</td>' +
        '<td class="num"><strong>' + fmtArs.format(optNet) + '</strong></td>' +
      '</tr>';

    var qMaxUsers = Math.max(0, Math.round(Number(quoteRecord.maxUsers || 0)));
    var qUserUnit = Math.max(0, Math.round(Number(quoteRecord.userUnitPriceArs || 0)));
    var qUsersDisc = Math.min(100, Math.max(0, Number(quoteRecord.usersDiscountPct || 0)));
    var qUsersRaw = qMaxUsers * qUserUnit;
    var qUsersNet = Number(quoteRecord.usersNet != null ? quoteRecord.usersNet : Math.round(qUsersRaw * (1 - qUsersDisc / 100)));
    if (qMaxUsers > 0) {
      itemsRowsHtml +=
        '<tr class="mod-row">' +
          '<td><strong>Cupo de Usuarios del Sistema — Hasta ' + esc(qMaxUsers) + (qMaxUsers === 1 ? ' usuario' : ' usuarios') + '</strong><div class="sub-note">Límite máximo de cuentas habilitables por el Administrador (' + fmtArs.format(qUserUnit) + ' por usuario/mes · sesión única por usuario).</div></td>' +
          '<td class="num">' + fmtArs.format(qUsersRaw) + '</td>' +
          '<td class="num">' + (qUsersDisc > 0 ? qUsersDisc + '%' : '—') + '</td>' +
          '<td class="num"><strong>' + (qUsersNet > 0 ? fmtArs.format(qUsersNet) : 'Sin cargo') + '</strong></td>' +
        '</tr>';
    }

    var qLegacyCajaCnt = (quoteRecord.selectedSubmoduleKeys || []).filter(function (k) {
      return /^facturacion:caja\d+$/.test(k);
    }).length;
    if (qLegacyCajaCnt > 0) selSubSet['facturacion:caja'] = true;
    var qCajasCount = Math.max(
      1,
      Math.min(
        20,
        Math.round(Number(quoteRecord.cajasCount || qLegacyCajaCnt || 1))
      )
    );

    allMods.forEach(function (m) {
      var subs = getModuleSubmodules(m);
      var chosen = subs.filter(function (s) {
        return Boolean(selSubSet[s.key]);
      });
      if (!chosen.length) return;
      var modSum = 0;
      var subsBadges = chosen
        .map(function (s) {
          var isCajaQty = s.key === 'facturacion:caja' || s.isQuantityBased;
          var sp =
            isCajaQty && quoteRecord.cajaUnitPriceArs != null
              ? Number(quoteRecord.cajaUnitPriceArs)
              : subMapCfg[s.key] !== undefined
                ? Number(subMapCfg[s.key])
                : isCajaQty && subMapCfg['facturacion:caja1'] !== undefined
                  ? Number(subMapCfg['facturacion:caja1'])
                  : STATE_SA.submodulePrices[s.key] !== undefined
                    ? Number(STATE_SA.submodulePrices[s.key])
                    : Number(s.defaultMonthlyArs || 0);
          var lineTotal = isCajaQty ? sp * qCajasCount : sp;
          modSum += lineTotal;
          if (isCajaQty) {
            return (
              '<span class="sub-chip">✓ ' +
              esc(s.name) +
              ' × ' +
              esc(qCajasCount) +
              (qCajasCount === 1 ? ' caja' : ' cajas') +
              '</span>'
            );
          }
          return '<span class="sub-chip">✓ ' + esc(s.name) + '</span>';
        })
        .join(' ');
      var mDisc = Number(modDiscMap[m.key] || 0);
      var mNet = Math.max(0, Math.round(modSum * (1 - mDisc / 100)));

      itemsRowsHtml +=
        '<tr class="mod-row">' +
          '<td>' +
            '<strong>Módulo: ' + esc(m.name) + '</strong> ' +
            '<span style="font-size:11px;color:#475569;">(' + chosen.length + '/' + subs.length + ' submódulos)</span>' +
            '<div class="subs-wrap">' + subsBadges + '</div>' +
          '</td>' +
          '<td class="num">' + (modSum > 0 ? fmtArs.format(modSum) : 'Sin cargo') + '</td>' +
          '<td class="num">' + (mDisc > 0 ? mDisc + '%' : '—') + '</td>' +
          '<td class="num"><strong>' + (mNet > 0 ? fmtArs.format(mNet) : 'Sin cargo') + '</strong></td>' +
        '</tr>';
    });

    var subtotal = Number(quoteRecord.subtotalMensual || 0);
    var totalFinal = Number(quoteRecord.totalPromoMensual || subtotal);
    var totalReg = Number(quoteRecord.totalRegularMensual || subtotal);
    var gType = quoteRecord.globalDiscountType || 'none';
    var gPct = Number(quoteRecord.globalDiscountPct || 0);
    var gFix = Number(quoteRecord.globalDiscountFixed || 0);
    var ahorroGlobal = Math.max(0, subtotal - totalFinal);
    var trialHs = Number(quoteRecord.trialHours || 72);

    var waShareText =
      '¡Hola' +
      (quoteRecord.contactName ? ' ' + quoteRecord.contactName : '') +
      '! Te compartimos el Presupuesto *' +
      (quoteRecord.numero || 'MiniSistema') +
      '* para *' +
      (quoteRecord.fantasyName || 'tu sistema') +
      '*:\n' +
      '• Modalidad: ' +
      optLabel +
      '\n' +
      '• Módulos incluidos: ' +
      (quoteRecord.selectedModuleKeys || []).length +
      ' (' +
      (quoteRecord.selectedSubmoduleKeys || []).length +
      ' submódulos)\n' +
      '• Valor mensual: *' +
      fmtArs.format(totalFinal) +
      '/mes*' +
      (gType === 'temporary' && quoteRecord.temporaryMonths
        ? ' (promo por ' + quoteRecord.temporaryMonths + ' meses, luego ' + fmtArs.format(totalReg) + '/mes)'
        : '') +
      '\n' +
      '• Incluye Período de Prueba sin cargo por *' +
      trialHs +
      ' horas* con base de datos limpia para que lo pruebes antes de contratar.';
    var waDigitsClean = String(quoteRecord.whatsappDigits || '').replace(/\D/g, '');
    var waHref =
      'https://wa.me/' +
      (waDigitsClean ? waDigitsClean : '') +
      '?text=' +
      encodeURIComponent(waShareText);

    var win = window.open('', '_blank');
    if (!win) {
      showFeedback('Habilitá las ventanas emergentes del navegador para abrir el Presupuesto en PDF.', true);
      return;
    }

    var htmlDoc =
      '<!DOCTYPE html><html lang="es-AR"><head><meta charset="UTF-8">' +
      '<title>Presupuesto ' + esc(quoteRecord.numero || '') + ' — ' + esc(quoteRecord.fantasyName || 'MiniSistema') + '</title>' +
      '<link rel="preconnect" href="https://fonts.googleapis.com">' +
      '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
      '<link href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&display=swap" rel="stylesheet">' +
      '<style>' +
        '@page{size:A4 portrait;margin:0;}' +
        '*,*::before,*::after{box-sizing:border-box;-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;color-adjust:exact !important;}' +
        'html,body{margin:0;padding:0;font-family:"Lato","Trebuchet MS",Tahoma,sans-serif;font-synthesis:none;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;background:#e2e8f0;color:#0f172a;-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;}' +
        '.print-frame{width:100%;border-collapse:collapse;border:none;}' +
        '.print-frame-cell{padding:0;border:none;vertical-align:top;}' +
        '.print-spacer{display:none;}' +
        '.toolbar{position:sticky;top:0;z-index:20;background:#112D3A;color:#fff;padding:12px 24px;display:flex;align-items:center;justify-content:space-between;gap:12px;box-shadow:0 4px 14px rgba(0,0,0,.22);}' +
        '.toolbar-btns{display:flex;gap:10px;flex-wrap:wrap;}' +
        '.tbtn{border:none;border-radius:8px;padding:9px 16px;font-weight:800;font-size:13px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px;}' +
        '.tbtn--mint{background:#56D7A1;color:#112D3A;}' +
        '.tbtn--wa{background:#22c55e;color:#fff;}' +
        '.tbtn--ghost{background:rgba(255,255,255,.14);color:#fff;}' +
        '.sheet{max-width:210mm;margin:22px auto;background:#fff;padding:14mm 13mm;border-radius:12px;box-shadow:0 12px 36px rgba(15,23,42,.15);}' +
        '.hdr{display:flex;justify-content:space-between;align-items:center;gap:16px;background:#112D3A !important;color:#fff !important;padding:18px 22px;border-radius:12px;border-bottom:4px solid #56D7A1;}' +
        '.hdr img{height:40px;width:auto;object-fit:contain;display:block;}' +
        '.hdr-sub{font-size:11px;color:#cbd5e1 !important;margin-top:5px;}' +
        '.hdr-right{text-align:right;flex-shrink:0;}' +
        '.pres-num{font-size:20px;font-weight:900;color:#56D7A1 !important;letter-spacing:.03em;}' +
        '.pres-meta{font-size:11.5px;color:#cbd5e1 !important;margin-top:4px;}' +
        '.client-box{margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px 18px;padding:12px 16px;background:#f8fafc !important;border:1px solid #cbd5e1;border-radius:10px;font-size:12px;}' +
        '.client-box div strong{color:#112D3A;}' +
        '.items-table{width:100%;border-collapse:collapse;margin-top:12px;font-size:12px;}' +
        '.items-table thead{display:table-header-group;}' +
        '.items-table tr{break-inside:avoid;page-break-inside:avoid;}' +
        '.items-table th{background:#112D3A !important;color:#fff !important;padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.03em;}' +
        '.items-table th:first-child{border-top-left-radius:8px;}' +
        '.items-table th:last-child{border-top-right-radius:8px;}' +
        '.items-table th.num,.items-table td.num{text-align:right;white-space:nowrap;vertical-align:top;}' +
        '.items-table td{padding:8px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top;}' +
        '.sub-note{font-size:10.5px;color:#64748b;margin-top:2px;}' +
        '.subs-wrap{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;}' +
        '.sub-chip{display:inline-block;background:#f1f5f9 !important;border:1px solid #cbd5e1;border-radius:5px;padding:2px 6px;font-size:10px;color:#1e293b;}' +
        '.sub-chip em{font-style:normal;color:#0f766e;font-weight:700;}' +
        '.closing-block{break-inside:avoid;page-break-inside:avoid;margin-top:12px;}' +
        '.totals-wrap{display:grid;grid-template-columns:1.12fr 1fr;gap:14px;align-items:stretch;}' +
        '.trial-card{padding:12px 14px;border-radius:10px;background:#ecfdf5 !important;border:1.5px solid #56D7A1;font-size:11.5px;color:#064e3b;line-height:1.4;}' +
        '.totals-card{padding:12px 16px;border-radius:10px;background:#112D3A !important;color:#fff !important;display:flex;flex-direction:column;justify-content:center;}' +
        '.tot-row{display:flex;justify-content:space-between;gap:10px;font-size:12px;padding:3px 0;color:#cbd5e1 !important;white-space:nowrap;}' +
        '.tot-final{display:flex;justify-content:space-between;align-items:baseline;gap:10px;border-top:1.5px solid rgba(86,215,161,.45);margin-top:7px;padding-top:7px;font-size:15.5px;font-weight:900;color:#56D7A1 !important;white-space:nowrap;}' +
        '.notes-box{margin-top:10px;padding:10px 14px;border-radius:8px;background:#f8fafc !important;border:1px dashed #94a3b8;font-size:11.5px;color:#334155;white-space:pre-wrap;}' +
        '.sign-row{margin-top:14px;display:grid;grid-template-columns:1fr 1fr;gap:36px;font-size:11px;color:#475569;text-align:center;break-inside:avoid;page-break-inside:avoid;}' +
        '.sign-line{border-top:1px solid #94a3b8;padding-top:5px;margin-top:26px;}' +
        '@media print{' +
          'html,body{background:#fff !important;margin:0 !important;padding:0 !important;}' +
          '.toolbar{display:none !important;}' +
          'thead.print-spacer{display:table-header-group !important;}' +
          'tfoot.print-spacer{display:table-footer-group !important;}' +
          '.print-spacer td{height:9mm !important;padding:0 !important;border:none !important;}' +
          '.print-frame-cell{padding:0 10mm !important;border:none !important;}' +
          '.sheet{margin:0 !important;padding:0 !important;box-shadow:none !important;border-radius:0 !important;max-width:100% !important;}' +
          '.hdr{padding:14px 18px !important;}' +
          '.client-box{margin-top:9px !important;padding:9px 13px !important;font-size:11.5px !important;}' +
          '.items-table{margin-top:9px !important;font-size:11.5px !important;}' +
          '.items-table td{padding:6.5px 8px !important;}' +
          '.closing-block{margin-top:10px !important;}' +
          '.sign-row{margin-top:12px !important;}' +
          '.sign-line{margin-top:22px !important;}' +
        '}' +
      '</style></head><body>' +
      '<div class="toolbar">' +
        '<div><strong>Presupuesto ' + esc(quoteRecord.numero || '') + '</strong> · ' + esc(quoteRecord.fantasyName || '') + '</div>' +
        '<div class="toolbar-btns">' +
          '<button class="tbtn tbtn--mint" onclick="(document.fonts&&document.fonts.ready?Promise.race([document.fonts.ready,new Promise(function(r){setTimeout(r,600)})]):Promise.resolve()).then(function(){window.print();})">🖨️ Imprimir / Guardar como PDF</button>' +
          '<a class="tbtn tbtn--wa" href="' + esc(waHref) + '" target="_blank" rel="noopener">📲 Enviar Resumen por WhatsApp</a>' +
          '<button class="tbtn tbtn--ghost" onclick="window.close()">✕ Cerrar</button>' +
        '</div>' +
      '</div>' +
      '<table class="print-frame"><thead class="print-spacer"><tr><td></td></tr></thead><tbody><tr><td class="print-frame-cell">' +
      '<div class="sheet">' +
        '<div class="hdr">' +
          '<div>' +
            '<img src="' + window.location.origin + '/sistema/assets/img/minisistema/logo-horizontal.png" alt="MiniSistema">' +
            '<div class="hdr-sub">Sistemas de Gestión ERP, Portales Web y Aplicaciones en la Nube · www.minisistema.com.ar</div>' +
          '</div>' +
          '<div class="hdr-right">' +
            '<div class="pres-num">' + esc(quoteRecord.numero || 'PRESUPUESTO') + '</div>' +
            '<div class="pres-meta">Fecha: ' + esc(fechaEmision) + ' · Validez: ' + validDays + ' días (hasta ' + esc(fechaValidez) + ')</div>' +
          '</div>' +
        '</div>' +
        '<div class="client-box">' +
          '<div><strong>Comercio / Fantasía:</strong> ' + esc(quoteRecord.fantasyName || '—') + '</div>' +
          '<div><strong>Modalidad:</strong> ' + esc(optLabel) + '</div>' +
          '<div><strong>Razón Social / Titular:</strong> ' + esc(quoteRecord.businessName || quoteRecord.fantasyName || '—') + '</div>' +
          '<div><strong>CUIT / Documento:</strong> ' + esc(quoteRecord.cuit || '—') + '</div>' +
          '<div><strong>Contacto:</strong> ' + esc(quoteRecord.contactName || '—') + (quoteRecord.localidad ? ' (' + esc(quoteRecord.localidad) + ')' : '') + '</div>' +
          '<div><strong>Email / WhatsApp:</strong> ' + esc(quoteRecord.payerEmail ? String(quoteRecord.payerEmail).trim().toLowerCase() : '—') + (quoteRecord.whatsappDigits ? ' · ' + esc(quoteRecord.whatsappDigits) : '') + '</div>' +
        '</div>' +
        '<table class="items-table">' +
          '<thead><tr><th>Módulo y Submódulos Incluidos</th><th class="num">Valor Lista</th><th class="num">Dto.</th><th class="num">Neto Mensual</th></tr></thead>' +
          '<tbody>' + itemsRowsHtml + '</tbody>' +
        '</table>' +
        '<div class="closing-block">' +
          '<div class="totals-wrap">' +
            '<div class="trial-card">' +
              '<strong>🧪 Período de Prueba Operativo Incluido (' + trialHs + ' horas):</strong><br>' +
              'Una vez aceptado este presupuesto, habilitamos un entorno real con <strong>base de datos propia y limpia</strong> durante <strong>' + trialHs + ' horas</strong> con usuario y contraseña demo para validar todos los módulos y submódulos seleccionados.<br>' +
              'Al finalizar la prueba, podés confirmar la habilitación del Plan conservando los datos cargados (de no contratarse, el entorno demo se da de baja automáticamente a los 10 días).' +
            '</div>' +
            '<div class="totals-card">' +
              '<div class="tot-row"><span>Subtotal Mensual:</span><span>' + fmtArs.format(subtotal) + '</span></div>' +
              (ahorroGlobal > 0
                ? '<div class="tot-row" style="color:#56D7A1 !important;"><span>Bonificación (' +
                  (gPct > 0 ? gPct + '%' : '') +
                  (gFix > 0 ? (gPct > 0 ? ' + ' : '') + fmtArs.format(gFix) : '') +
                  '):</span><span>- ' +
                  fmtArs.format(ahorroGlobal) +
                  '</span></div>'
                : '') +
              '<div class="tot-final"><span>ABONO MENSUAL:</span><span>' + fmtArs.format(totalFinal) + ' / mes</span></div>' +
              (gType === 'temporary' && quoteRecord.temporaryMonths > 0
                ? '<div style="font-size:10.5px;color:#a7f3d0 !important;margin-top:6px;text-align:right;">Valor promocional durante ' +
                  quoteRecord.temporaryMonths +
                  ' meses · Luego: ' +
                  fmtArs.format(totalReg) +
                  '/mes</div>'
                : '') +
            '</div>' +
          '</div>' +
          (quoteRecord.notas
            ? '<div class="notes-box"><strong>Observaciones y Condiciones Particulares:</strong>\n' + esc(quoteRecord.notas) + '</div>'
            : '') +
          '<div class="sign-row">' +
            '<div><div class="sign-line"><strong>MiniSistema</strong> · Dirección Comercial (@danielg)</div></div>' +
            '<div><div class="sign-line"><strong>Conformidad del Cliente</strong> · ' + esc(quoteRecord.fantasyName || '') + '</div></div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '</td></tr></tbody><tfoot class="print-spacer"><tr><td></td></tr></tfoot></table>' +
      '</body></html>';

    win.document.open();
    win.document.write(htmlDoc);
    win.document.close();
  }

  // =========================================================================
  // VISTA 1: COMERCIOS HABILITADOS (CON GESTIÓN DE PERÍODOS DE PRUEBA)
  // =========================================================================
  function renderTenantsTab() {
    var d = STATE_SA.data;
    var tenants = (d && d.tenants) || [];

    if (STATE_SA.managingUsersSlug) {
      var targetT = tenants.find(function (x) {
        return x.slug === STATE_SA.managingUsersSlug;
      });
      var rowsHtml = STATE_SA.managingUsersList
        .map(function (u) {
          var isDaniel = String(u.username).toLowerCase() === 'danielg';
          return (
            '<tr style="border-bottom:1px solid #e2ecf0;">' +
            '<td style="padding:0.55rem;">' +
            (isDaniel
              ? '<strong>' + esc(u.name) + '</strong>'
              : '<button type="button" data-edit-tuser="' + esc(u.username) + '" title="Abrir ficha y organigrama de módulos" style="border:none;background:transparent;padding:0;margin:0;text-align:left;cursor:pointer;font:inherit;font-weight:800;color:inherit;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:3px;">' + esc(u.name) + '</button>') +
            '<br><small>@' +
            esc(u.username) +
            '</small></td>' +
            '<td style="padding:0.55rem;"><span class="ms-sa-pill">' +
            esc(u.role) +
            '</span></td>' +
            '<td style="padding:0.55rem;"><code>' +
            esc(isDaniel ? '••••••••' : u.pass || '') +
            '</code></td>' +
            '<td style="padding:0.55rem;">' +
            (u.active !== false ? '🟢 Habilitado' : '⛔ Suspendido') +
            '</td>' +
            '<td style="padding:0.55rem;white-space:nowrap;">' +
            (isDaniel
              ? '<small>Fijo (Admin. General)</small>'
              : '<button type="button" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.3rem 0.65rem;font-size:0.76rem;margin-right:0.3rem;" data-edit-tuser="' +
                esc(u.username) +
                '">📋 Ficha</button>' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.3rem 0.65rem;font-size:0.76rem;" data-del-tuser="' +
                esc(u.username) +
                '">Dar de baja</button>') +
            '</td>' +
            '</tr>'
          );
        })
        .join('');

      return (
        '<div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.6rem;margin-bottom:1rem;">' +
        '<h3 style="margin:0;">👥 Administradores y Usuarios — ' +
        esc(targetT ? targetT.fantasy_name : STATE_SA.managingUsersSlug) +
        '</h3>' +
        '<div style="display:flex;gap:0.5rem;flex-wrap:wrap;">' +
        '<button type="button" class="ms-sa-btn" id="ms-sa-tuser-open-new">➕ Nuevo Usuario</button>' +
        '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-sa-back-tenants">← Volver a Comercios</button>' +
        '</div>' +
        '</div>' +
        '<div class="ms-sa-card" style="overflow-x:auto;">' +
        '<h4 style="margin-top:0;">Usuarios del Sistema (Esquema <code>' +
        esc(targetT ? targetT.db_schema : '') +
        '</code>) · Hacé clic en <strong>📋 Ficha</strong> para editar datos y el Organigrama de módulos</h4>' +
        '<table class="ms-sa-table" data-excel-table-key="sa-tenant-users" style="width:100%;border-collapse:collapse;font-size:0.86rem;">' +
        '<thead><tr style="text-align:left;border-bottom:2px solid #112D3A;"><th style="padding:0.45rem;">Usuario</th><th style="padding:0.45rem;">Jerarquía</th><th style="padding:0.45rem;">Clave</th><th style="padding:0.45rem;">Estado</th><th style="padding:0.45rem;">Acción</th></tr></thead>' +
        '<tbody>' +
        rowsHtml +
        '</tbody>' +
        '</table>' +
        '</div>' +
        '</div>'
      );
    }

    if (STATE_SA.managingModulesSlug) {
      var targetModTenant = tenants.find(function (t) {
        return t.slug === STATE_SA.managingModulesSlug;
      });
      var tenantTitleName = targetModTenant ? targetModTenant.fantasy_name : STATE_SA.managingModulesSlug;
      var allCommercialMods = (STATE_SA.data && STATE_SA.data.commercialModules) || [];
      var modTreeHtml = allCommercialMods
        .map(function (m) {
          var subs = getModuleSubmodules(m);
          var selSubs = subs.filter(function (s) {
            return Boolean(STATE_SA.managingModulesSelected[s.key]);
          });
          var anyOn = subs.length > 0 ? selSubs.length > 0 : Boolean(STATE_SA.managingModulesSelected[m.key]);
          var allOn = subs.length > 0 ? selSubs.length === subs.length : anyOn;
          var partialOn = subs.length > 0 && anyOn && !allOn;
          var childrenHtml =
            subs.length > 0
              ? '<div class="admin-orgchart-children">' +
                  subs
                    .map(function (s) {
                      var on = Boolean(STATE_SA.managingModulesSelected[s.key]);
                      return (
                        '<label class="admin-orgchart-child-label' + (on ? ' is-checked' : '') + '">' +
                          '<input type="checkbox" data-tm-sub-chk="' + esc(s.key) + '" data-tm-parent="' + esc(m.key) + '" ' + (on ? 'checked' : '') + '>' +
                          '<span>' + esc(s.name) + '</span>' +
                        '</label>'
                      );
                    })
                    .join('') +
                '</div>'
              : '<div class="admin-orgchart-leaf-note">Módulo de acceso directo</div>';

          return (
            '<div class="admin-orgchart-branch' + (anyOn ? ' is-checked' : '') + '">' +
              '<label class="admin-orgchart-parent-label">' +
                '<input type="checkbox" data-tm-mod-chk="' + esc(m.key) + '" data-tm-indeterminate="' + (partialOn ? '1' : '0') + '" ' + (anyOn ? 'checked' : '') + '>' +
                '<span>' + esc(m.name) + '</span>' +
              '</label>' +
              childrenHtml +
            '</div>'
          );
        })
        .join('');

      return (
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.6rem;margin-bottom:1rem;">' +
            '<h3 style="margin:0;">🧩 Gestionar Módulos Habilitados — ' +
              esc(tenantTitleName) +
            '</h3>' +
            '<div style="display:flex;gap:0.5rem;flex-wrap:wrap;">' +
              '<button type="button" class="ms-sa-btn" id="ms-sa-save-tmods-btn">💾 Guardar Módulos</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-sa-back-tenants-mods">← Volver a Comercios</button>' +
            '</div>' +
          '</div>' +
          '<div class="admin-orgchart-container">' +
            '<div class="admin-orgchart-root-wrap">' +
              '<div class="admin-orgchart-root-node"><span>🏢</span><span>' + esc(tenantTitleName) + ' · Organigrama de Módulos y Submódulos</span></div>' +
              '<div class="admin-orgchart-root-stem"></div>' +
            '</div>' +
            '<div class="admin-orgchart-branches">' + modTreeHtml + '</div>' +
          '</div>' +
        '</div>'
      );
    }

    var cards = tenants
      .map(function (t) {
        var sub = t.subscription || {};
        var dep = t.deployment || {};
        var trial = dep.trial || null;
        var isTrial = Boolean(trial && trial.isTrial);
        var remHours =
          isTrial && trial.endsAt
            ? Math.max(0, Math.ceil((Date.parse(trial.endsAt) - Date.now()) / 3600000))
            : 0;

        var hasRealMpLink = Boolean(
          sub.mpInitPoint &&
          /^https:\/\//i.test(String(sub.mpInitPoint)) &&
          String(sub.mpInitPoint).indexOf('/api/mercadopago/sandbox') === -1
        );

        var mpBadge = t.is_base
          ? '<span class="ms-sa-pill">Sistema Base Propio</span>'
          : t.status === 'cancelled' || (trial && trial.status === 'cancelled_baja')
            ? '<span class="ms-sa-pill" style="background:#fee2e2;color:#991b1b;">🗑️ Dado de Baja</span>'
            : isTrial
              ? remHours > 0
                ? '<span class="ms-sa-pill" style="background:#fef3c7;color:#92400e;">🧪 Demo Activa (' + remHours + ' hs rest.)</span>'
                : '<span class="ms-sa-pill" style="background:#ffedd5;color:#9a3412;">⌛ Prueba Vencida (+10d gracia)</span>'
              : sub.mpStatus === 'authorized'
                ? '<span class="ms-sa-pill" style="background:#dcfce7;color:#065f46;">✅ Débito MP Activo</span>'
                : '<span class="ms-sa-pill" style="background:#e0f2fe;color:#075985;">⏳ Pendiente Adhesión MP</span>';

        var optBadge = t.is_base
          ? 'Base Oficial MiniSistema'
          : t.option_type === 1
            ? 'Opción 1 · Dominio + Marca Propia'
            : 'Opción 2 · minisistema.com.ar/' + t.slug;

        var urls = resolveTenantPublicUrls(t);
        var tVis = getTenantModuleVisibility(t);
        var waTenantDigits = String((t.branding && t.branding.whatsappDigits) || '').replace(/\D/g, '');
        var waMsg = hasRealMpLink
          ? 'https://wa.me/' +
            waTenantDigits +
            '?text=' +
            encodeURIComponent(
              '¡Hola! Ya habilitamos el sistema ERP de ' +
                t.fantasy_name +
                '\n🖥️ Sistema: ' +
                urls.erpUrl +
                (tVis.hasCarrito ? '\n🛒 Carrito Web: ' + urls.carritoUrl : '') +
                '\nTe compartimos el enlace de adhesión al abono mensual por débito automático de Mercado Pago (' +
                fmtArs.format(sub.activeMonthlyAmount || 0) +
                '/mes): ' +
                sub.mpInitPoint
            )
          : '';

        var trialBannerHtml = '';
        if (trial && (trial.isTrial || trial.status === 'cancelled_baja')) {
          var waDemoUrl =
            'https://wa.me/' +
            String((t.branding && t.branding.whatsappDigits) || '').replace(/\D/g, '') +
            '?text=' +
            encodeURIComponent(
              '¡Hola! Ya habilitamos tu Período de Prueba de *' +
                t.fantasy_name +
                '* (' +
                (trial.trialHours || 72) +
                ' hs):\n🖥️ Acceso Sistema: ' +
                urls.erpUrl +
                (tVis.hasCarrito ? '\n🛒 Carrito Web: ' + urls.carritoUrl : '') +
                (tVis.hasVerificador ? '\n🏷️ Verificador de Precios: ' + urls.verificadorUrl : '') +
                '\n👤 Usuario: ' +
                (trial.demoUsername || 'demo') +
                '\n🔑 Contraseña: ' +
                (trial.demoPassword || '') +
                '\n⏱️ Vigente hasta: ' +
                formatDateTimeAr(trial.endsAt)
            );
          trialBannerHtml =
            '<div style="margin-top:0.65rem;padding:0.65rem 0.75rem;border-radius:10px;background:' +
            (trial.status === 'cancelled_baja'
              ? '#fef2f2;border:1px solid #fca5a5;color:#7f1d1d;'
              : '#fffbeb;border:1px solid #fcd34d;color:#78350f;') +
            'font-size:0.78rem;display:grid;gap:0.25rem;">' +
              '<div><strong>🧪 Período de Prueba' +
                (trial.quoteNumber ? ' (' + esc(trial.quoteNumber) + ')' : '') +
                ':</strong> ' +
                esc(trial.trialHours || 72) +
                ' hs totales · Usuario Demo: <code>@' +
                esc(trial.demoUsername || 'demo') +
                '</code> / <code>' +
                esc(trial.demoPassword || '—') +
                '</code></div>' +
              '<div><strong>Vence prueba:</strong> ' +
                esc(formatDateTimeAr(trial.endsAt)) +
                ' · <strong>Baja auto (+10d):</strong> ' +
                esc(formatDateAr(trial.autoCancelAt)) +
              '</div>' +
              '<div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-top:0.3rem;">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.28rem 0.6rem;font-size:0.74rem;" data-extend-trial="' + esc(t.slug) + '">⏱️ Extender (+Horas)</button>' +
                '<button type="button" class="ms-sa-btn" style="padding:0.28rem 0.6rem;font-size:0.74rem;" data-confirm-trial-plan="' + esc(t.slug) + '">✅ Confirmar Plan</button>' +
                '<a class="ms-sa-btn ms-sa-btn--outline" style="padding:0.28rem 0.6rem;font-size:0.74rem;" href="' + esc(waDemoUrl) + '" target="_blank">📲 Enviar Demo WA</a>' +
                (trial.status !== 'cancelled_baja'
                  ? '<button type="button" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.28rem 0.6rem;font-size:0.74rem;border-color:#ef4444;color:#991b1b;" data-cancel-trial="' + esc(t.slug) + '">🗑️ Dar de Baja</button>'
                  : '') +
              '</div>' +
            '</div>';
        }

        return (
          '<div class="ms-sa-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:0.85rem;">' +
          '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem;">' +
          '<div>' +
          '<div style="font-size:1.05rem;font-weight:800;">' +
          esc(t.fantasy_name) +
          '</div>' +
          '<div style="font-size:0.78rem;opacity:0.75;">' +
          esc(optBadge) +
          '</div>' +
          '</div>' +
          mpBadge +
          '</div>' +
          trialBannerHtml +
          '<div style="margin-top:0.7rem;padding:0.65rem;background:rgba(86,215,161,0.08);border:1px solid rgba(86,215,161,0.25);border-radius:10px;font-size:0.8rem;display:grid;gap:0.28rem;">' +
          '<div><strong>BD Supabase independiente:</strong> <code>' +
          esc(t.db_schema) +
          '</code></div>' +
          '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;"><strong>Actividad Operativa:</strong> ' +
          '<select class="ms-sa-select" data-tenant-actividad="' + esc(t.slug) + '" style="width:auto;padding:0.2rem 0.5rem;font-size:0.76rem;min-height:28px;">' +
          '<option value="comercial"' + (((dep.actividadNegocio || 'comercial') === 'comercial') ? ' selected' : '') + '>Comercial (Retail / Cajas)</option>' +
          '<option value="servicios"' + ((dep.actividadNegocio === 'servicios') ? ' selected' : '') + '>Servicios (Facturación Directa sin Caja)</option>' +
          '<option value="mixta"' + ((dep.actividadNegocio === 'mixta') ? ' selected' : '') + '>Mixta (Comercial + Servicios)</option>' +
          '</select></div>' +
          (t.is_base
            ? ''
            : '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;"><strong>👥 Cupo Máx. Usuarios:</strong> ' +
              '<input type="number" min="0" max="500" class="ms-sa-input" data-tenant-maxusers-inp="' + esc(t.slug) + '" value="' + esc(Number(sub.maxUsers || 0)) + '" style="width:74px;padding:0.18rem 0.45rem;font-size:0.78rem;font-weight:800;text-align:center;" title="0 = sin límite; >0 = límite máximo que puede crear el Administrador">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-save-tenant-maxusers="' + esc(t.slug) + '" style="padding:0.2rem 0.55rem;font-size:0.73rem;">Guardar cupo</button>' +
              '<small style="opacity:0.72;">' + (Number(sub.maxUsers || 0) > 0 ? '(máx. ' + Number(sub.maxUsers) + ' usuarios)' : '(sin límite)') + '</small>' +
              '</div>' +
              (function () {
                var enMods = Array.isArray(t.enabled_modules) ? t.enabled_modules : [];
                var maxCajaEn = enMods.reduce(function (mx, mk) {
                  var mt = /^facturacion:caja(\d+)$/i.exec(String(mk || ''));
                  return mt ? Math.max(mx, Number(mt[1])) : mx;
                }, 0);
                var curCajas = maxCajaEn > 0 ? maxCajaEn : Math.max(0, Math.round(Number(sub.cajasCount || 0)));
                return (
                  '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;"><strong>🖥️ Cajas Habilitadas (POS):</strong> ' +
                  '<input type="number" min="0" max="20" class="ms-sa-input" data-tenant-cajas-inp="' + esc(t.slug) + '" value="' + esc(curCajas) + '" style="width:74px;padding:0.18rem 0.45rem;font-size:0.78rem;font-weight:800;text-align:center;" title="Cantidad de Cajas POS habilitadas en Facturación Electrónica (0 = sin cajas)">' +
                  '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-save-tenant-cajas="' + esc(t.slug) + '" style="padding:0.2rem 0.55rem;font-size:0.73rem;">Guardar cajas</button>' +
                  '<small style="opacity:0.72;">' + (curCajas > 0 ? '(' + curCajas + (curCajas === 1 ? ' caja' : ' cajas') + ')' : '(sin cajas POS)') + '</small>' +
                  '</div>'
                );
              })()) +
          '<div style="display:grid;gap:0.22rem;margin-top:0.15rem;padding-top:0.35rem;border-top:1px dashed rgba(17,45,58,0.14);">' +
            renderCopyableUrlRow('🖥️ URL Sistema:', urls.erpUrl) +
            (tVis.hasCarrito ? renderCopyableUrlRow('🛒 URL Carrito:', urls.carritoUrl) : '') +
            (tVis.hasVerificador ? renderCopyableUrlRow('🏷️ URL Verificador:', urls.verificadorUrl) : '') +
            (hasRealMpLink ? renderCopyableUrlRow('💳 Link Débito MP:', sub.mpInitPoint) : '') +
          '</div>' +
          (t.is_base
            ? ''
            : '<div><strong>Abono Mensual:</strong> ' +
              fmtArs.format(sub.activeMonthlyAmount || 0) +
              '/mes' +
              (sub.globalDiscountType === 'temporary' && sub.temporaryMonths > 0
                ? ' <small>(Promo ' +
                  sub.temporaryMonths +
                  'm · luego ' +
                  fmtArs.format(sub.monthlyRegularAmount || 0) +
                  ')</small>'
                : '') +
              '</div>') +
          '</div>' +
          '</div>' +
          '<div class="ms-sa-tenant-actions">' +
          '<a class="ms-sa-btn" href="' +
          esc(urls.erpUrl) +
          '" target="_blank">🖥️ Abrir ERP</a>' +
          (tVis.hasCarrito
            ? '<a class="ms-sa-btn ms-sa-btn--outline" style="border-color:#0f766e;color:#0f766e;" href="' +
              esc(urls.carritoUrl) +
              '" target="_blank">🛒 Abrir Carrito</a>'
            : '') +
          (tVis.hasVerificador
            ? '<a class="ms-sa-btn ms-sa-btn--outline" href="' +
              esc(urls.verificadorUrl) +
              '" target="_blank">🏷️ Verificador</a>'
            : '') +
          '<button type="button" class="ms-sa-btn ms-sa-btn--dark" data-manage-users="' +
          esc(t.slug) +
          '">👥 Admin / Usuarios</button>' +
          (t.is_base
            ? ''
            : '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-manage-modules="' +
              esc(t.slug) +
              '">🧩 Módulos</button>') +
          '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-open-afip-tenant="' +
          esc(t.slug) +
          '">🏛️ Credenciales AFIP</button>' +
          (t.is_base
            ? ''
            : '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-gen-mp="' +
              esc(t.slug) +
              '">💳 Link Débito MP</button>' +
              (hasRealMpLink
                ? '<a class="ms-sa-btn ms-sa-btn--outline" href="' +
                  esc(sub.mpInitPoint) +
                  '" target="_blank">Ver Adhesión</a>'
                : '') +
              (waMsg
                ? '<a class="ms-sa-btn ms-sa-btn--outline" href="' +
                  esc(waMsg) +
                  '" target="_blank">📲 Enviar WA</a>'
                : '') +
              (t.option_type === 1
                ? '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-reprov-opt1="' +
                  esc(t.slug) +
                  '">🔗 Vercel+GitHub</button>'
                : '') +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-toggle-status="' +
              esc(t.slug) +
              '" data-curr-status="' +
              esc(t.status) +
              '">' +
              (t.status === 'active' ? '⏸ Suspender' : '▶ Reactivar') +
              '</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-btn--danger" data-delete-tenant="' +
              esc(t.slug) +
              '" data-tenant-name="' +
              esc(t.fantasy_name || t.slug) +
              '">🗑️ Eliminar</button>') +
          '</div>' +
          '</div>'
        );
      })
      .join('');

      return (
      '<div>' +
      renderProvisionedAccessBannerHtml() +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;flex-wrap:wrap;gap:0.6rem;">' +
      '<h3 style="margin:0;">Sistemas Habilitados (' +
      tenants.length +
      ')</h3>' +
      '<button type="button" class="ms-sa-btn" id="ms-sa-go-new">+ Habilitar Nuevo Sistema</button>' +
      '</div>' +
      '<div class="ms-sa-grid">' +
      cards +
      '</div>' +
      '</div>'
    );
  }

  function getTenantModuleVisibility(t) {
    if (!t) return { hasCarrito: false, hasVerificador: false };
    if (t.is_base) return { hasCarrito: true, hasVerificador: true };
    var mods = Array.isArray(t.enabled_modules) ? t.enabled_modules : [];
    var hasMod = function (key) {
      var exact = String(key || '').toLowerCase();
      var pref = exact + ':';
      return mods.some(function (k) {
        var c = String(k || '').trim().toLowerCase();
        return c === exact || c.indexOf(pref) === 0;
      });
    };
    return {
      hasCarrito: hasMod('carrito'),
      hasVerificador: hasMod('verificador')
    };
  }

  function resolveTenantPublicUrls(t) {
    var dep = (t && t.deployment) || {};
    var origin = (window.location && window.location.origin) || 'https://www.minisistema.com.ar';
    var slug = String((t && t.slug) || '').trim().toLowerCase();
    var erpUrl = String(dep.publicErpUrl || '').trim();
    if (!erpUrl) {
      erpUrl = t && t.is_base ? origin + '/sistema' : slug ? origin + '/' + slug : origin + '/sistema';
    }
    var carritoUrl = String(dep.publicCarritoUrl || '').trim();
    if (!carritoUrl) {
      carritoUrl = /\/sistema\/?$/i.test(erpUrl)
        ? erpUrl.replace(/\/sistema\/?$/i, '/carrito')
        : erpUrl.replace(/\/+$/, '') + '/carrito';
    }
    var verificadorUrl = String(dep.publicVerificadorUrl || '').trim();
    if (!verificadorUrl) {
      verificadorUrl = /\/sistema\/?$/i.test(erpUrl)
        ? erpUrl.replace(/\/sistema\/?$/i, '/verificador')
        : erpUrl.replace(/\/+$/, '') + '/verificador';
    }
    return {
      erpUrl: erpUrl,
      carritoUrl: carritoUrl,
      verificadorUrl: verificadorUrl
    };
  }

  function renderCopyableUrlRow(label, url) {
    return (
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;">' +
        '<div style="min-width:0;word-break:break-all;"><strong>' + label + '</strong> ' +
          '<a href="' + esc(url) + '" target="_blank" style="color:#0f766e;font-weight:800;text-decoration:underline;">' +
            esc(url) +
          '</a>' +
        '</div>' +
        '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-copy-url="' + esc(url) + '" ' +
          'style="padding:0.14rem 0.45rem;font-size:0.7rem;flex-shrink:0;" title="Copiar enlace">📋 Copiar</button>' +
      '</div>'
    );
  }

  function renderProvisionedAccessBannerHtml() {
    if (!STATE_SA.lastCreatedDemoBanner) return '';
    var dbn = STATE_SA.lastCreatedDemoBanner;
    var erpUrl = dbn.url || '';
    var carritoUrl = dbn.carritoUrl || (erpUrl ? erpUrl.replace(/\/+$/, '') + '/carrito' : '');
    var verifUrl = dbn.verificadorUrl || (erpUrl ? erpUrl.replace(/\/+$/, '') + '/verificador' : '');
    var matchedTenant =
      dbn.slug && STATE_SA.data && Array.isArray(STATE_SA.data.tenants)
        ? STATE_SA.data.tenants.find(function (x) { return x && x.slug === dbn.slug; })
        : null;
    var fallbackVis = getTenantModuleVisibility(matchedTenant);
    var hasCarrito = dbn.hasCarrito !== undefined ? Boolean(dbn.hasCarrito) : fallbackVis.hasCarrito;
    var hasVerificador = dbn.hasVerificador !== undefined ? Boolean(dbn.hasVerificador) : fallbackVis.hasVerificador;
    var isTrialBnr = dbn.isTrialMode !== false;
    var waLines = isTrialBnr
      ? [
          '¡Hola! Te habilitamos el Período de Prueba sin cargo de *' + dbn.fantasyName + '* por *' + dbn.trialHours + ' horas*:',
          '🖥️ Acceso al Sistema: ' + erpUrl,
          hasCarrito ? '🛒 Carrito Web: ' + carritoUrl : '',
          hasVerificador ? '🏷️ Verificador de Precios: ' + verifUrl : '',
          '👤 Usuario: ' + dbn.demoUsername,
          '🔑 Contraseña: ' + dbn.demoPassword,
          '⏱️ Vigencia de la prueba: hasta el ' + formatDateTimeAr(dbn.endsAt)
        ].filter(Boolean)
      : [
          '¡Hola! Ya quedó habilitado el sistema de *' + dbn.fantasyName + '*:',
          '🖥️ Acceso al Sistema: ' + erpUrl,
          hasCarrito ? '🛒 Carrito Web: ' + carritoUrl : '',
          hasVerificador ? '🏷️ Verificador de Precios: ' + verifUrl : ''
        ]
          .filter(Boolean)
          .concat(
            dbn.demoUsername
              ? ['👤 Usuario Admin: ' + dbn.demoUsername, '🔑 Contraseña: ' + (dbn.demoPassword || '')]
              : []
          );
    var waCreatedHref =
      'https://wa.me/' +
      String(dbn.whatsappDigits || '').replace(/\D/g, '') +
      '?text=' +
      encodeURIComponent(waLines.join('\n'));
    return (
      '<div class="ms-sa-card" style="margin-bottom:1rem;border:2px solid #56D7A1;background:#ecfdf5;">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.75rem;flex-wrap:wrap;">' +
          '<div style="flex:1;min-width:260px;display:grid;gap:0.35rem;">' +
            '<div style="font-weight:900;color:#065f46;font-size:0.98rem;">' +
              (isTrialBnr
                ? '🎉 ¡Período de Prueba Habilitado con Base de Datos Limpia! (' + esc(dbn.fantasyName) + ')'
                : '🚀 ¡Sistema Definitivo Habilitado con Base de Datos Limpia! (' + esc(dbn.fantasyName) + ')') +
            '</div>' +
            '<div style="font-size:0.82rem;color:#064e3b;display:grid;gap:0.25rem;padding:0.55rem 0.7rem;background:rgba(255,255,255,0.75);border-radius:8px;border:1px solid rgba(16,185,129,0.35);">' +
              renderCopyableUrlRow('🖥️ Sistema (ERP):', erpUrl) +
              (hasCarrito ? renderCopyableUrlRow('🛒 Carrito Web:', carritoUrl) : '') +
              (hasVerificador ? renderCopyableUrlRow('🏷️ Verificador:', verifUrl) : '') +
            '</div>' +
            (dbn.demoUsername || isTrialBnr
              ? '<div style="font-size:0.82rem;color:#064e3b;">' +
                  (dbn.demoUsername
                    ? (isTrialBnr ? 'Usuario Demo: ' : 'Usuario Admin: ') +
                      '<code>' + esc(dbn.demoUsername) + '</code> · Clave: <code>' + esc(dbn.demoPassword || '—') + '</code>'
                    : '') +
                  (isTrialBnr
                    ? ' · Duración: <strong>' + esc(dbn.trialHours) + ' horas</strong> (vence ' + esc(formatDateTimeAr(dbn.endsAt)) + ' · baja auto +10d: ' + esc(formatDateAr(dbn.autoCancelAt)) + ')'
                    : '') +
                '</div>'
              : '') +
          '</div>' +
          '<div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">' +
            '<a class="ms-sa-btn" style="padding:0.38rem 0.75rem;font-size:0.78rem;" href="' + esc(erpUrl) + '" target="_blank">🖥️ Abrir Sistema</a>' +
            (hasCarrito
              ? '<a class="ms-sa-btn ms-sa-btn--outline" style="padding:0.38rem 0.75rem;font-size:0.78rem;border-color:#0f766e;color:#0f766e;" href="' + esc(carritoUrl) + '" target="_blank">🛒 Abrir Carrito</a>'
              : '') +
            '<a class="ms-sa-btn ms-sa-btn--dark" style="padding:0.38rem 0.75rem;font-size:0.78rem;" href="' + esc(waCreatedHref) + '" target="_blank">📲 Enviar Accesos por WA</a>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-close-demo-banner" style="padding:0.38rem 0.65rem;font-size:0.78rem;">✕</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  // =========================================================================
  // VISTA 2 (UNIFICADA): HABILITAR NUEVO SISTEMA
  // (Árbol Módulos/Submódulos + Lista Oficial Valores + Presupuesto PDF + Seguimiento + Demo en Horas)
  // =========================================================================
  function getQuoteBadgeHtml(estado) {
    var st = String(estado || 'BORRADOR').toUpperCase();
    var map = {
      BORRADOR: { bg: '#e2e8f0', fg: '#334155', lbl: '📝 Borrador' },
      ENVIADO: { bg: '#e0f2fe', fg: '#075985', lbl: '📤 Enviado (PDF)' },
      ACEPTADO: { bg: '#dcfce7', fg: '#166534', lbl: '👍 Aceptado' },
      EN_PRUEBA: { bg: '#fef3c7', fg: '#92400e', lbl: '🧪 En Prueba Demo' },
      CONFIRMADO: { bg: '#bbf7d0', fg: '#065f46', lbl: '✅ Plan Confirmado' },
      RECHAZADO: { bg: '#fee2e2', fg: '#991b1b', lbl: '✕ Rechazado' },
      BAJA_DEMO: { bg: '#f1f5f9', fg: '#64748b', lbl: '🗑️ Baja Demo' }
    };
    var m = map[st] || map.BORRADOR;
    return (
      '<span class="ms-sa-quote-badge" style="display:inline-block;padding:0.2rem 0.58rem;border-radius:999px;font-size:0.73rem;font-weight:800;background:' +
      m.bg +
      ';color:' +
      m.fg +
      ';">' +
      m.lbl +
      '</span>'
    );
  }

  function renderQuotesTrackingSubTab() {
    var d = STATE_SA.data || {};
    var quotes = Array.isArray(d.quotes) ? d.quotes : [];
    var tenants = Array.isArray(d.tenants) ? d.tenants : [];
    var qSearch = String(STATE_SA.quotesSearch || '').trim().toLowerCase();
    var qFilter = STATE_SA.quotesStatusFilter || 'ALL';

    var countEnv = 0;
    var countDemo = 0;
    var countConf = 0;
    quotes.forEach(function (q) {
      if (q.estado === 'ENVIADO' || q.estado === 'ACEPTADO' || q.estado === 'BORRADOR') countEnv++;
      if (q.estado === 'EN_PRUEBA') countDemo++;
      if (q.estado === 'CONFIRMADO') countConf++;
    });

    var filtered = quotes.filter(function (q) {
      if (qFilter !== 'ALL' && q.estado !== qFilter) return false;
      if (qSearch) {
        var hay =
          (q.numero || '') +
          ' ' +
          (q.fantasyName || '') +
          ' ' +
          (q.businessName || '') +
          ' ' +
          (q.contactName || '') +
          ' ' +
          (q.slug || '') +
          ' ' +
          (q.payerEmail || '');
        if (hay.toLowerCase().indexOf(qSearch) === -1) return false;
      }
      return true;
    });

    var hasAnyTrialActions = filtered.some(function (q) {
      var lt = q.linkedTenantSlug
        ? tenants.find(function (t) {
            return t.slug === q.linkedTenantSlug;
          })
        : null;
      return Boolean(lt && lt.deployment && lt.deployment.trial && lt.deployment.trial.isTrial);
    });
    var hasAnyPrimaryActions =
      hasAnyTrialActions ||
      filtered.some(function (q) {
        var lt = q.linkedTenantSlug
          ? tenants.find(function (t) {
              return t.slug === q.linkedTenantSlug;
            })
          : null;
        return !lt;
      });
    var actionsGridClass = hasAnyTrialActions
      ? 'ms-sa-quote-actions'
      : hasAnyPrimaryActions
        ? 'ms-sa-quote-actions ms-sa-quote-actions--4col'
        : 'ms-sa-quote-actions ms-sa-quote-actions--3col';

    var rowsHtml = filtered
      .map(function (q) {
        var linkedT = q.linkedTenantSlug
          ? tenants.find(function (t) {
              return t.slug === q.linkedTenantSlug;
            })
          : null;
        var trial = linkedT && linkedT.deployment ? linkedT.deployment.trial : null;
        var trialNote = '';
        if (linkedT) {
          var qUrls = resolveTenantPublicUrls(linkedT);
          var qVis = getTenantModuleVisibility(linkedT);
          var qLinksInline =
            '<div style="display:flex;flex-wrap:wrap;gap:0.45rem;margin-top:0.2rem;font-size:0.72rem;">' +
              '<a href="' + esc(qUrls.erpUrl) + '" target="_blank" style="color:#0f766e;font-weight:800;text-decoration:underline;">🖥️ Sistema ↗</a>' +
              (qVis.hasCarrito ? '<a href="' + esc(qUrls.carritoUrl) + '" target="_blank" style="color:#0369a1;font-weight:800;text-decoration:underline;">🛒 Carrito ↗</a>' : '') +
              (qVis.hasVerificador ? '<a href="' + esc(qUrls.verificadorUrl) + '" target="_blank" style="color:#475569;font-weight:700;text-decoration:underline;">🏷️ Verificador ↗</a>' : '') +
            '</div>';
          if (trial && trial.isTrial) {
            var remHs = Math.max(0, Math.ceil((Date.parse(trial.endsAt || '') - Date.now()) / 3600000));
            trialNote =
              '<div style="font-size:0.72rem;color:#92400e;margin-top:0.2rem;">' +
              '🧪 <code>/' + esc(linkedT.slug) + '</code> · ' +
              (remHs > 0 ? 'Restan <strong>' + remHs + ' hs</strong>' : '<strong>Vencida</strong>') +
              ' (vence ' + esc(formatDateTimeAr(trial.endsAt)) + ') · Usuario: <code>' + esc(trial.demoUsername || 'demo') + '</code>' +
              '</div>' +
              qLinksInline;
          } else {
            trialNote =
              '<div style="font-size:0.72rem;color:#0f766e;margin-top:0.2rem;">🔗 Sistema activo: <code>/' +
              esc(linkedT.slug) +
              '</code></div>' +
              qLinksInline;
          }
        } else {
          trialNote =
            '<div style="font-size:0.71rem;color:#b45309;margin-top:0.2rem;">⏳ Pendiente de habilitación</div>';
        }

        return (
          '<tr>' +
            '<td>' +
              '<strong style="color:#112D3A;">' + esc(q.numero) + '</strong>' +
              '<div style="font-size:0.72rem;opacity:0.75;">' + esc(formatDateTimeAr(q.updatedAt || q.createdAt)) + '</div>' +
            '</td>' +
            '<td>' +
              '<div style="font-weight:800;">' + esc(q.fantasyName) + '</div>' +
              '<div style="font-size:0.73rem;opacity:0.8;">' +
                esc(q.contactName || q.businessName || '') +
                (q.whatsappDigits ? ' · 📱 ' + esc(q.whatsappDigits) : '') +
              '</div>' +
              trialNote +
            '</td>' +
            '<td style="font-size:0.8rem;">' +
              '<div><strong>' + (Number(q.optionType) === 1 ? 'Opción 1 (Marca Propia)' : 'Opción 2 (Subruta)') + '</strong></div>' +
              '<div style="font-size:0.73rem;opacity:0.8;">' +
                esc((q.selectedModuleKeys || []).length) + ' mód. · ' +
                esc((q.selectedSubmoduleKeys || []).length) + ' submód. · Demo ' + esc(q.trialHours || 72) + ' hs' +
              '</div>' +
            '</td>' +
            '<td style="text-align:right;font-weight:900;color:#112D3A;">' +
              fmtArs.format(q.totalPromoMensual || 0) + '<small style="font-weight:500;">/mes</small>' +
            '</td>' +
            '<td>' +
              '<div class="ms-sa-quote-status">' +
                getQuoteBadgeHtml(q.estado) +
                '<select class="ms-sa-select" data-quote-status-sel="' + esc(q.id) + '">' +
                  ['BORRADOR', 'ENVIADO', 'ACEPTADO', 'EN_PRUEBA', 'CONFIRMADO', 'RECHAZADO', 'BAJA_DEMO']
                    .map(function (st) {
                      return '<option value="' + st + '"' + (q.estado === st ? ' selected' : '') + '>' + st + '</option>';
                    })
                    .join('') +
                '</select>' +
              '</div>' +
            '</td>' +
            '<td class="ms-sa-quotes-actions-col">' +
              '<div class="' + actionsGridClass + '">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-q-act-btn ms-sa-q-act-btn--edit" data-q-edit="' + esc(q.id) + '">✏️ Editar</button>' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--dark ms-sa-q-act-btn ms-sa-q-act-btn--pdf" data-q-pdf="' + esc(q.id) + '">📄 PDF</button>' +
                (!linkedT
                  ? '<button type="button" class="ms-sa-btn ms-sa-q-act-btn ms-sa-q-act-btn--primary" data-q-go-enable="' + esc(q.id) + '">🚀 Habilitar Sistema</button>'
                  : trial && trial.isTrial
                    ? '<button type="button" class="ms-sa-btn ms-sa-q-act-btn ms-sa-q-act-btn--primary" data-confirm-trial-plan="' + esc(linkedT.slug) + '">✅ Confirmar Plan</button>' +
                      '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-q-act-btn ms-sa-q-act-btn--hours" data-extend-trial="' + esc(linkedT.slug) + '">⏱️ +Horas</button>'
                    : '') +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-q-act-btn ms-sa-q-act-btn--danger" data-q-del="' + esc(q.id) + '" title="Eliminar presupuesto" aria-label="Eliminar presupuesto">🗑️</button>' +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<div style="display:grid;gap:1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:0.75rem;">' +
          '<div class="ms-sa-card" style="padding:0.85rem 1rem;border-left:4px solid #112D3A;">' +
            '<div style="font-size:0.72rem;font-weight:800;opacity:0.75;text-transform:uppercase;">Total Presupuestos</div>' +
            '<div style="font-size:1.55rem;font-weight:900;color:#112D3A;">' + quotes.length + '</div>' +
          '</div>' +
          '<div class="ms-sa-card" style="padding:0.85rem 1rem;border-left:4px solid #0284c7;">' +
            '<div style="font-size:0.72rem;font-weight:800;opacity:0.75;text-transform:uppercase;">En Gestión / Enviados</div>' +
            '<div style="font-size:1.55rem;font-weight:900;color:#0369a1;">' + countEnv + '</div>' +
          '</div>' +
          '<div class="ms-sa-card" style="padding:0.85rem 1rem;border-left:4px solid #d97706;">' +
            '<div style="font-size:0.72rem;font-weight:800;opacity:0.75;text-transform:uppercase;">En Prueba Demo</div>' +
            '<div style="font-size:1.55rem;font-weight:900;color:#b45309;">' + countDemo + '</div>' +
          '</div>' +
          '<div class="ms-sa-card" style="padding:0.85rem 1rem;border-left:4px solid #16a34a;">' +
            '<div style="font-size:0.72rem;font-weight:800;opacity:0.75;text-transform:uppercase;">Planes Confirmados</div>' +
            '<div style="font-size:1.55rem;font-weight:900;color:#15803d;">' + countConf + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="ms-sa-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:end;flex-wrap:wrap;gap:0.75rem;margin-bottom:0.85rem;">' +
            '<div style="display:flex;gap:0.65rem;flex-wrap:wrap;flex:1;">' +
              '<div style="min-width:240px;flex:1;"><label class="ms-sa-label">🔎 Buscar Presupuesto / Cliente</label><input class="ms-sa-input" id="ms-q-track-search" value="' + esc(STATE_SA.quotesSearch) + '" placeholder="PRES-0001, nombre comercial, contacto..."></div>' +
              '<div style="min-width:190px;"><label class="ms-sa-label">Estado</label><select class="ms-sa-select" id="ms-q-track-filter">' +
                '<option value="ALL"' + (qFilter === 'ALL' ? ' selected' : '') + '>Todos los estados</option>' +
                '<option value="BORRADOR"' + (qFilter === 'BORRADOR' ? ' selected' : '') + '>📝 Borrador</option>' +
                '<option value="ENVIADO"' + (qFilter === 'ENVIADO' ? ' selected' : '') + '>📤 Enviado</option>' +
                '<option value="ACEPTADO"' + (qFilter === 'ACEPTADO' ? ' selected' : '') + '>👍 Aceptado</option>' +
                '<option value="EN_PRUEBA"' + (qFilter === 'EN_PRUEBA' ? ' selected' : '') + '>🧪 En Prueba Demo</option>' +
                '<option value="CONFIRMADO"' + (qFilter === 'CONFIRMADO' ? ' selected' : '') + '>✅ Confirmado</option>' +
                '<option value="RECHAZADO"' + (qFilter === 'RECHAZADO' ? ' selected' : '') + '>✕ Rechazado</option>' +
                '<option value="BAJA_DEMO"' + (qFilter === 'BAJA_DEMO' ? ' selected' : '') + '>🗑️ Baja Demo</option>' +
              '</select></div>' +
            '</div>' +
            '<button type="button" class="ms-sa-btn" id="ms-q-new-blank-btn">+ Nuevo Presupuesto</button>' +
          '</div>' +
          '<div style="overflow-x:auto;">' +
            '<table class="ms-sa-table ms-sa-quotes-table">' +
              '<thead><tr>' +
                '<th>N° / Fecha</th>' +
                '<th>Cliente / Comercio</th>' +
                '<th>Opción y Alcance</th>' +
                '<th style="text-align:right;">Mensual</th>' +
                '<th>Estado Seguimiento</th>' +
                '<th class="ms-sa-quotes-actions-col">Acciones</th>' +
              '</tr></thead>' +
              '<tbody>' +
                (rowsHtml || '<tr><td colspan="6" style="padding:1.4rem;text-align:center;opacity:0.7;">Todavía no hay presupuestos registrados. Creá uno desde + Nuevo Presupuesto / Sistema.</td></tr>') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderUnifiedNewSystemTab() {
    var d = STATE_SA.data || {};
    var cfg = d.pricingConfig || {};
    var mods = d.commercialModules || [];

    var subTabsHeader =
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.85rem;">' +
        '<button type="button" id="ms-q-back-to-list" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.42rem 0.85rem;font-size:0.82rem;">← Volver al Seguimiento de Presupuestos</button>' +
        (STATE_SA.editingQuoteId
          ? '<div style="display:inline-flex;align-items:center;gap:0.55rem;background:#fef3c7;border:1px solid #f59e0b;color:#78350f;padding:0.38rem 0.8rem;border-radius:10px;font-size:0.8rem;font-weight:800;">' +
              '<span>✏️ Editando ' + esc(STATE_SA.editingQuoteNumero || 'Presupuesto') + ' (' + esc(STATE_SA.editingQuoteEstado) + ')</span>' +
              '<button type="button" id="ms-q-reset-blank" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.2rem 0.55rem;font-size:0.73rem;">+ Nuevo Limpio</button>' +
            '</div>'
          : '') +
      '</div>';

    var demoBannerHtml = renderProvisionedAccessBannerHtml();

    var quote = computeTreeQuote();
    var opt1Price = Math.max(0, Math.round(Number(cfg.option_1_base ?? 35000)));
    var opt2Price = Math.max(0, Math.round(Number(cfg.option_2_base ?? 15000)));
    var opt1Disc = Number(STATE_SA.quoteDiscountsByMod['__opt1'] || 0);
    var opt2Disc = Number(STATE_SA.quoteDiscountsByMod['__opt2'] || 0);
    var opt1Net = Math.round(opt1Price * (1 - opt1Disc / 100));
    var opt2Net = Math.round(opt2Price * (1 - opt2Disc / 100));
    var isOpt1 = STATE_SA.newOptionType === 1;

    var totalAllSubmodulesCount = 0;
    mods.forEach(function (m) {
      totalAllSubmodulesCount += getModuleSubmodules(m).length;
    });

    var lockedPriceBoxStyle =
      'height:36px;padding:0 0.65rem;border-radius:9px;border:1px solid #cbd5e1;background:#f1f5f9;color:#112D3A;font-weight:800;font-size:0.84rem;display:flex;align-items:center;justify-content:flex-end;font-variant-numeric:tabular-nums;white-space:nowrap;';
    var lockedSubPriceBoxStyle =
      'height:30px;padding:0 0.55rem;border-radius:8px;border:1px solid #e2e8f0;background:#f1f5f9;color:#334155;font-weight:700;font-size:0.79rem;display:flex;align-items:center;justify-content:flex-end;font-variant-numeric:tabular-nums;white-space:nowrap;';

    var optionRowsHtml =
      '<tr style="border-bottom:1px solid rgba(86,215,161,0.28);background:rgba(86,215,161,0.08);">' +
        '<td style="padding:0.5rem;"><input type="radio" name="ms_opt_radio" data-q-opt-chk="1" ' + (isOpt1 ? 'checked' : '') + '></td>' +
        '<td style="padding:0.5rem;"><strong>🌐 Opción 1 · Dominio y Marca Propia</strong> <small style="opacity:0.75;">(Web + ERP con dominio e identidad del cliente)</small></td>' +
        '<td style="padding:0.5rem;width:145px;"><div style="' + lockedPriceBoxStyle + '" title="Valor oficial configurado en Módulos y Precios">' + fmtArs.format(opt1Price) + '</div></td>' +
        '<td style="padding:0.5rem;width:105px;"><input type="number" min="0" max="100" class="ms-sa-input" data-q-opt-disc="1" value="' + esc(opt1Disc) + '"></td>' +
        '<td data-net-opt-cell="1" style="padding:0.5rem;font-weight:800;text-align:right;">' + (isOpt1 ? fmtArs.format(opt1Net) : '—') + '</td>' +
      '</tr>' +
      '<tr style="border-bottom:1px solid rgba(86,215,161,0.28);background:rgba(86,215,161,0.08);">' +
        '<td style="padding:0.5rem;"><input type="radio" name="ms_opt_radio" data-q-opt-chk="2" ' + (!isOpt1 ? 'checked' : '') + '></td>' +
        '<td style="padding:0.5rem;"><strong>⚡ Opción 2 · Subruta MiniSistema</strong> <small style="opacity:0.75;">(minisistema.com.ar/comercio con marca MiniSistema)</small></td>' +
        '<td style="padding:0.5rem;width:145px;"><div style="' + lockedPriceBoxStyle + '" title="Valor oficial configurado en Módulos y Precios">' + fmtArs.format(opt2Price) + '</div></td>' +
        '<td style="padding:0.5rem;width:105px;"><input type="number" min="0" max="100" class="ms-sa-input" data-q-opt-disc="2" value="' + esc(opt2Disc) + '"></td>' +
        '<td data-net-opt-cell="2" style="padding:0.5rem;font-weight:800;text-align:right;">' + (!isOpt1 ? fmtArs.format(opt2Net) : '—') + '</td>' +
      '</tr>' +
      '<tr style="border-bottom:2px solid rgba(86,215,161,0.42);background:rgba(17,45,58,0.045);">' +
        '<td style="padding:0.5rem;text-align:center;font-size:1rem;">👥</td>' +
        '<td style="padding:0.5rem;">' +
          '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
            '<strong>Cantidad Máxima de Usuarios del Sistema:</strong>' +
            '<input type="number" min="1" max="500" step="1" class="ms-sa-input" id="ms-cfg-max-users" value="' + esc(quote.maxUsers) + '" style="width:76px;padding:0.25rem 0.45rem;font-weight:900;text-align:center;border:2px solid #56D7A1;background:#ecfdf5;">' +
            '<small style="opacity:0.78;">usuarios (tope para el Administrador · valor fijo por usuario)</small>' +
          '</div>' +
        '</td>' +
        '<td style="padding:0.5rem;width:145px;"><div style="' + lockedPriceBoxStyle + '" title="Valor oficial por usuario configurado en Módulos y Precios">' + fmtArs.format(quote.userUnitPrice) + '</div></td>' +
        '<td style="padding:0.5rem;width:105px;"><input type="number" min="0" max="100" class="ms-sa-input" data-q-users-disc="1" value="' + esc(quote.usersDiscPct) + '"></td>' +
        '<td data-net-users-cell="1" style="padding:0.5rem;font-weight:800;text-align:right;color:#0f766e;">' + fmtArs.format(quote.usersNet) + '</td>' +
      '</tr>';

    var treeRowsHtml = mods
      .map(function (m, mIdx) {
        var subs = getModuleSubmodules(m);
        var bInfo = quote.moduleBreakdown[mIdx];
        var selCnt = bInfo.selectedSubsCount;
        var totCnt = bInfo.totalSubsCount;
        var allChecked = totCnt > 0 && selCnt === totCnt;
        var someChecked = selCnt > 0;
        var isExpanded = Boolean(STATE_SA.expandedModules[m.key]);
        var isFreePriceMod = m.key === 'minisistema_medida';
        var hasFreeSubInMod =
          isFreePriceMod &&
          subs.some(function (s) {
            return getOfficialSubmodulePrice(d, m.key, s) === 0;
          });
        var modDisplayPrice = someChecked ? bInfo.selectedBaseSum : bInfo.catalogSum;
        var modDisc = bInfo.discountPct;

        var parentRow =
          '<tr data-mod-parent-row="' + esc(m.key) + '" style="border-bottom:1px solid rgba(17,45,58,0.12);background:' +
            (someChecked ? 'rgba(86,215,161,0.05)' : 'transparent') +
          ';">' +
            '<td style="padding:0.5rem;white-space:nowrap;">' +
              '<input type="checkbox" data-tree-mod-chk="' + esc(m.key) + '" ' + (allChecked ? 'checked' : '') + '>' +
            '</td>' +
            '<td style="padding:0.5rem;">' +
              '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
                '<button type="button" data-tree-toggle="' + esc(m.key) + '" style="border:1px solid rgba(17,45,58,0.2);background:#fff;color:#112D3A;border-radius:6px;padding:0.15rem 0.45rem;font-size:0.74rem;font-weight:900;cursor:pointer;" title="Desplegar / ocultar submódulos">' +
                  '<span data-tree-arrow="' + esc(m.key) + '">' + (isExpanded ? '▼' : '▶') + '</span> ' +
                  '<span data-tree-count="' + esc(m.key) + '">' + selCnt + '/' + totCnt + '</span>' +
                '</button>' +
                '<strong style="cursor:pointer;" data-tree-toggle="' + esc(m.key) + '">' + esc(m.name) + '</strong>' +
                (hasFreeSubInMod
                  ? '<span data-tree-partial-note="' + esc(m.key) + '" style="font-size:0.71rem;color:#0f766e;font-weight:800;">(Precio libre al tildar)</span>'
                  : (function () {
                      var cajaTag =
                        m.key === 'facturacion' && STATE_SA.selectedSubmodules['facturacion:caja']
                          ? quote.cajasCount + (quote.cajasCount === 1 ? ' caja' : ' cajas') + ' · '
                          : '';
                      return someChecked && selCnt < totCnt
                        ? '<span data-tree-partial-note="' + esc(m.key) + '" style="font-size:0.71rem;color:#0f766e;font-weight:700;">(Parcial: ' + cajaTag + 'suma ' + selCnt + ' submód.)</span>'
                        : '<span data-tree-partial-note="' + esc(m.key) + '" style="font-size:0.71rem;color:#64748b;">(' + cajaTag + 'Σ ' + totCnt + ' submód.)</span>';
                    })()) +
              '</div>' +
            '</td>' +
            '<td style="padding:0.5rem;width:145px;">' +
              (hasFreeSubInMod
                ? '<input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" data-cfg-mod-price="' + esc(m.key) + '" ' +
                    (!someChecked
                      ? 'disabled value="" placeholder="Tildar p/ colocar $" style="opacity:0.65;background:#f1f5f9;text-align:right;"'
                      : 'value="' + esc(modDisplayPrice === 0 ? '' : formatSaIntArs(modDisplayPrice)) + '" placeholder="Precio libre ($)" style="border:2px solid #56D7A1;background:#ecfdf5;font-weight:800;text-align:right;"') +
                    ' title="Precio libre para desarrollos a medida sin valor fijo en Módulos y Precios">'
                : '<div data-locked-mod-price="' + esc(m.key) + '" style="' + lockedPriceBoxStyle + '" title="Valor oficial configurado en Módulos y Precios">' + fmtArs.format(modDisplayPrice) + '</div>') +
            '</td>' +
            '<td style="padding:0.5rem;width:105px;">' +
              '<input type="number" min="0" max="100" class="ms-sa-input" data-q-mod-disc="' + esc(m.key) + '" value="' + esc(modDisc) + '">' +
            '</td>' +
            '<td data-net-mod-cell="' + esc(m.key) + '" style="padding:0.5rem;font-weight:800;text-align:right;">' +
              (someChecked ? (bInfo.netSelected > 0 ? fmtArs.format(bInfo.netSelected) : (isFreePriceMod ? '$ 0 (libre)' : 'Sin cargo')) : '—') +
            '</td>' +
          '</tr>';

        var childrenRows = subs
          .map(function (s, sIdx) {
            var sChecked = Boolean(STATE_SA.selectedSubmodules[s.key]);
            var isCajaQtySub = s.key === 'facturacion:caja' || Boolean(s.isQuantityBased);
            var officialSubPrice = getOfficialSubmodulePrice(d, m.key, s);
            var isFreeSub = isFreePriceMod && officialSubPrice === 0;
            var sPrice = Math.max(
              0,
              Math.round(
                STATE_SA.submodulePrices[s.key] !== undefined
                  ? Number(STATE_SA.submodulePrices[s.key])
                  : officialSubPrice
              )
            );
            var sMult = isCajaQtySub ? quote.cajasCount : 1;
            var sNet = Math.round(sPrice * sMult * (1 - modDisc / 100));
            var branchChar = sIdx === subs.length - 1 ? '└─' : '├─';
            return (
              '<tr data-sub-row-of="' + esc(m.key) + '" style="' +
                (isExpanded ? '' : 'display:none;') +
                'background:' + (isCajaQtySub ? 'rgba(86,215,161,0.06)' : '#f8fafc') + ';border-bottom:1px dashed rgba(148,163,184,0.35);font-size:0.81rem;">' +
                '<td style="padding:0.36rem 0.5rem 0.36rem 1.35rem;">' +
                  '<input type="checkbox" data-tree-sub-chk="' + esc(s.key) + '" data-parent-mod="' + esc(m.key) + '" ' + (sChecked ? 'checked' : '') + '>' +
                '</td>' +
                '<td style="padding:0.36rem 0.5rem 0.36rem 1.6rem;color:#334155;">' +
                  (isCajaQtySub
                    ? '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
                        '<span style="color:#94a3b8;font-family:monospace;">' + branchChar + '</span>' +
                        '<label style="cursor:pointer;font-weight:800;color:#112D3A;" data-sub-lbl="' + esc(s.key) + '">' + esc(s.name) + '</label>' +
                        '<span style="color:#64748b;">· Cantidad de Cajas:</span>' +
                        '<input type="number" min="1" max="20" step="1" class="ms-sa-input" id="ms-cfg-cajas-count" value="' + esc(quote.cajasCount) + '" style="width:68px;padding:0.2rem 0.4rem;font-weight:900;text-align:center;border:2px solid #56D7A1;background:#ecfdf5;" title="Cantidad de Cajas POS habilitadas">' +
                        '<small style="opacity:0.78;">cajas (valor fijo por caja)</small>' +
                      '</div>'
                    : '<span style="color:#94a3b8;font-family:monospace;margin-right:0.35rem;">' + branchChar + '</span>' +
                      '<label style="cursor:pointer;" data-sub-lbl="' + esc(s.key) + '">' + esc(s.name) + '</label>') +
                '</td>' +
                '<td style="padding:0.32rem 0.5rem;width:145px;">' +
                  (isFreeSub
                    ? '<input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" style="padding:0.28rem 0.45rem;font-size:0.79rem;text-align:right;' +
                        (!sChecked ? 'opacity:0.65;background:#f1f5f9;' : 'border:2px solid #56D7A1;background:#ecfdf5;font-weight:800;') +
                      '" data-cfg-sub-price="' + esc(s.key) + '" data-parent-mod="' + esc(m.key) + '" ' +
                        (!sChecked
                          ? 'disabled value="" placeholder="Tildar p/ colocar $"'
                          : 'value="' + esc(sPrice === 0 ? '' : formatSaIntArs(sPrice)) + '" placeholder="Precio libre ($)"') +
                      '>'
                    : '<div data-locked-sub-price="' + esc(s.key) + '" style="' + lockedSubPriceBoxStyle + '" title="Valor oficial configurado en Módulos y Precios">' + fmtArs.format(sPrice) + '</div>') +
                '</td>' +
                '<td style="padding:0.36rem 0.5rem;text-align:center;color:#94a3b8;font-size:0.74rem;">' +
                  (modDisc > 0 ? '-' + modDisc + '%' : '—') +
                '</td>' +
                '<td data-net-sub-cell="' + esc(s.key) + '" style="padding:0.36rem 0.5rem;text-align:right;font-weight:700;color:#0f766e;">' +
                  (sChecked ? (sNet > 0 ? fmtArs.format(sNet) : 'Sin cargo') : '—') +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        return parentRow + childrenRows;
      })
      .join('');

    var df = STATE_SA.draftForm;
    var trialHsNow = Math.max(1, Number(df.trialHours || 72));
    var previewEndsIso = new Date(Date.now() + trialHsNow * 3600000).toISOString();
    var previewAutoBajaIso = new Date(Date.now() + (trialHsNow + 240) * 3600000).toISOString();

    return (
      subTabsHeader +
      demoBannerHtml +
      '<form id="ms-sa-unified-form" style="display:grid;gap:1.1rem;">' +
        /* PASO 1: MODALIDAD + PERFIL + ÁRBOL DE MÓDULOS Y SUBMÓDULOS */
        '<div class="ms-sa-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.8rem;">' +
            '<div>' +
              '<h4 style="margin:0;">1. Modalidad, Árbol de Módulos y Submódulos y Valores Mensuales</h4>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:repeat(2,170px);gap:0.45rem;">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-tree-expand-all" style="width:100%;height:36px;padding:0 0.7rem;font-size:0.76rem;">➕ Expandir Submódulos</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-tree-collapse-all" style="width:100%;height:36px;padding:0 0.7rem;font-size:0.76rem;">➖ Contraer Todos</button>' +
            '</div>' +
          '</div>' +

          /* Preselección por Actividad */
          '<div style="display:flex;flex-wrap:wrap;gap:0.55rem;align-items:center;margin-bottom:0.85rem;padding:0.65rem 0.8rem;border-radius:10px;background:rgba(17,45,58,0.04);border:1px solid rgba(17,45,58,0.12);">' +
            '<strong style="font-size:0.8rem;">Preselección por Actividad:</strong>' +
            '<button type="button" class="ms-sa-btn ' + (STATE_SA.newActividadNegocio === 'comercial' ? '' : 'ms-sa-btn--outline') + '" data-pick-actividad="comercial" style="padding:0.34rem 0.7rem;font-size:0.76rem;">🏪 Comercial</button>' +
            '<button type="button" class="ms-sa-btn ' + (STATE_SA.newActividadNegocio === 'servicios' ? '' : 'ms-sa-btn--outline') + '" data-pick-actividad="servicios" style="padding:0.34rem 0.7rem;font-size:0.76rem;">🔧 Servicios</button>' +
            '<button type="button" class="ms-sa-btn ' + (STATE_SA.newActividadNegocio === 'mixta' ? '' : 'ms-sa-btn--outline') + '" data-pick-actividad="mixta" style="padding:0.34rem 0.7rem;font-size:0.76rem;">🔀 Mixta</button>' +
          '</div>' +

          '<div style="overflow-x:auto;">' +
            '<table class="ms-sa-table" style="width:100%;border-collapse:collapse;font-size:0.84rem;">' +
              '<thead><tr style="text-align:left;border-bottom:2px solid #56D7A1;">' +
                '<th style="padding:0.5rem;white-space:nowrap;width:95px;">' +
                  '<label style="display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;user-select:none;font-weight:800;color:#112D3A;">' +
                    '<input type="checkbox" id="ms-q-select-all-mods" ' +
                      (totalAllSubmodulesCount > 0 && quote.selectedSubCount === totalAllSubmodulesCount ? 'checked' : '') +
                    '>' +
                    '<span>Todos</span>' +
                  '</label>' +
                '</th>' +
                '<th style="padding:0.5rem;">Opción Base / Árbol de Módulos y Submódulos</th>' +
                '<th style="padding:0.5rem;">Valor Mensual ($)</th>' +
                '<th style="padding:0.5rem;">Dto. (%)</th>' +
                '<th style="padding:0.5rem;text-align:right;">Neto Mensual</th>' +
              '</tr></thead>' +
              '<tbody>' +
                optionRowsHtml +
                treeRowsHtml +
              '</tbody>' +
              '<tfoot>' +
                '<tr style="border-top:2px solid #56D7A1;background:rgba(86,215,161,0.13);">' +
                  '<td colspan="4" style="padding:0.72rem 0.6rem;font-weight:800;font-size:0.93rem;color:#112D3A;">' +
                    'Subtotal (<span id="ms-sa-selected-opt-label">Opción ' + esc(STATE_SA.newOptionType) + '</span> + ' +
                    '<span id="ms-sa-selected-mods-count">' + esc(quote.selectedModCount) + '</span> módulos / ' +
                    '<span id="ms-sa-selected-subs-count">' + esc(quote.selectedSubCount) + '</span> submódulos)' +
                  '</td>' +
                  '<td id="ms-sa-selected-mods-subtotal" style="padding:0.72rem 0.5rem;font-weight:900;font-size:1.08rem;text-align:right;color:#112D3A;">' +
                    fmtArs.format(quote.subtotal) +
                  '</td>' +
                '</tr>' +
              '</tfoot>' +
            '</table>' +
          '</div>' +

          /* Descuento Global + Resumen Mensual */
          '<div class="ms-sa-card ms-sa-card--highlight" style="margin-top:1rem;">' +
            '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem;align-items:center;">' +
              '<div>' +
                '<div style="color:#56D7A1;font-weight:800;font-size:0.78rem;letter-spacing:0.03em;">VALOR MENSUAL FINAL COTIZADO</div>' +
                '<div style="font-size:1.95rem;font-weight:900;margin:0.2rem 0;">' +
                  '<span id="ms-q-sim-promo">' + fmtArs.format(quote.promoMonthly) + '</span> ' +
                  '<span style="font-size:0.9rem;font-weight:500;">/ mes</span>' +
                '</div>' +
                '<div id="ms-q-sim-breakdown" style="font-size:0.8rem;color:#d1fae5;">' +
                  'Base Opción ' + STATE_SA.newOptionType + ': ' + fmtArs.format(quote.optionBase) +
                  ' + Usuarios (' + quote.maxUsers + '): ' + fmtArs.format(quote.usersNet) +
                  ' + Módulos/Submódulos: ' + fmtArs.format(quote.modTotal) +
                  ' = Subtotal: ' + fmtArs.format(quote.subtotal) +
                '</div>' +
                '<div id="ms-q-sim-temp-note" style="margin-top:0.25rem;font-size:0.8rem;color:#56D7A1;font-weight:700;' + (quote.months > 0 ? '' : 'display:none;') + '">' +
                  (quote.months > 0 ? '⏱ Promoción por ' + quote.months + ' meses · Luego: ' + fmtArs.format(quote.regularMonthly) + '/mes' : '') +
                '</div>' +
              '</div>' +
              '<div style="display:grid;grid-template-columns:1.2fr 0.7fr 0.8fr 0.7fr;gap:0.45rem;align-items:end;">' +
                '<div><label class="ms-sa-label" style="color:#d1fae5;">Descuento Global</label><select id="ms-q-gtype" class="ms-sa-select">' +
                  '<option value="none"' + (STATE_SA.quoteGlobalType === 'none' ? ' selected' : '') + '>Sin dto. global</option>' +
                  '<option value="temporary"' + (STATE_SA.quoteGlobalType === 'temporary' ? ' selected' : '') + '>Temporal (Meses)</option>' +
                  '<option value="permanent"' + (STATE_SA.quoteGlobalType === 'permanent' ? ' selected' : '') + '>Permanente</option>' +
                '</select></div>' +
                '<div><label class="ms-sa-label" style="color:#d1fae5;">% Dto.</label><input type="number" min="0" max="100" id="ms-q-gpct" class="ms-sa-input" value="' + esc(STATE_SA.quoteGlobalPct) + '" ' + (STATE_SA.quoteGlobalType === 'none' ? 'disabled' : '') + '></div>' +
                '<div><label class="ms-sa-label" style="color:#d1fae5;">$ Fijo Dto.</label><input type="number" min="0" step="500" id="ms-q-gfixed" class="ms-sa-input" value="' + esc(STATE_SA.quoteGlobalFixed) + '" ' + (STATE_SA.quoteGlobalType === 'none' ? 'disabled' : '') + '></div>' +
                '<div><label class="ms-sa-label" style="color:#d1fae5;">Meses</label><input type="number" min="1" max="60" id="ms-q-gmonths" class="ms-sa-input" value="' + esc(STATE_SA.quoteTempMonths) + '" ' + (STATE_SA.quoteGlobalType === 'temporary' ? '' : 'disabled') + '></div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        /* PASO 2 DEL PRESUPUESTO: DATOS DEL PROSPECTO / CLIENTE Y ACCIONES DE PRESUPUESTO */
        (function () {
          var qClientsList = (STATE_SA.clientesCache || [])
            .filter(function (c) { return c && !c.bajaLogica && Number(c.codigo || 0) > 2; })
            .slice()
            .sort(function (a, b) { return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'); });
          var selectedQuoteCli =
            STATE_SA.quoteClientId && STATE_SA.quoteClientId !== '__NEW__'
              ? qClientsList.find(function (c) { return String(c.id) === String(STATE_SA.quoteClientId); })
              : null;
          var qClientOptsHtml =
            '<option value="__NEW__"' + (!selectedQuoteCli ? ' selected' : '') + '>+ Nuevo cliente (dar de alta en ABM de Clientes al guardar)</option>' +
            qClientsList
              .map(function (c) {
                var isSel = selectedQuoteCli && String(c.id) === String(selectedQuoteCli.id);
                return (
                  '<option value="' + esc(c.id) + '"' + (isSel ? ' selected' : '') + '>' +
                    '#' + esc(c.codigo || c.id) + ' · ' + esc(c.nombre) + (c.nroDoc ? ' (' + esc(c.nroDoc) + ')' : '') +
                  '</option>'
                );
              })
              .join('');
          return (
            '<div class="ms-sa-card">' +
              '<h4 style="margin-top:0;">2. Datos del Cliente para el Presupuesto</h4>' +
              '<div style="display:grid;gap:0.65rem;">' +
                '<div style="display:flex;justify-content:space-between;align-items:end;flex-wrap:wrap;gap:0.6rem;padding-bottom:0.55rem;border-bottom:1px solid #e2e8f0;">' +
                  '<div style="flex:1;min-width:260px;">' +
                    '<label class="ms-sa-label" for="ms-q-client-select">Cliente (ABM de Clientes)</label>' +
                    '<select id="ms-q-client-select" class="ms-sa-select" style="height:40px;">' + qClientOptsHtml + '</select>' +
                  '</div>' +
                  '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-q-open-abm-cliente" style="height:40px;">' +
                    (selectedQuoteCli ? '👤 Editar Ficha Cliente' : '+ Alta de Cliente') +
                  '</button>' +
                '</div>' +
                (selectedQuoteCli
                  ? '<div style="padding:0.48rem 0.75rem;border-radius:8px;background:#ecfdf5;border:1px solid #56D7A1;font-size:0.8rem;color:#065f46;font-weight:700;">' +
                      '✓ Cliente vinculado: #' + esc(selectedQuoteCli.codigo || selectedQuoteCli.id) + ' · ' + esc(selectedQuoteCli.nombre) +
                      (selectedQuoteCli.nroDoc ? ' (' + esc(selectedQuoteCli.tipoDoc || 'DOC') + ': ' + esc(selectedQuoteCli.nroDoc) + ')' : '') +
                    '</div>'
                  : '')
          );
        })() +
            '<div style="display:grid;grid-template-columns:1.2fr 0.8fr;gap:0.6rem;">' +
              '<div><label class="ms-sa-label">Nombre Comercial / Fantasía *</label><input class="ms-sa-input" name="fantasyName" id="ms-inp-fantasy" required value="' + esc(df.fantasyName) + '" placeholder="Ej: Supermercado El Sol"></div>' +
              '<div><label class="ms-sa-label">Identificador Ruta (slug) *</label><input class="ms-sa-input" name="slug" id="ms-inp-slug" value="' + esc(df.slug) + '" placeholder="ej: superelsol"></div>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1.2fr 0.8fr;gap:0.6rem;">' +
              '<div><label class="ms-sa-label">Razón Social / Titular</label><input class="ms-sa-input" name="businessName" value="' + esc(df.businessName) + '" placeholder="Ej: El Sol S.A.S."></div>' +
              '<div><label class="ms-sa-label">CUIT (Opcional)</label><input class="ms-sa-input" name="cuit" value="' + esc(df.cuit) + '" placeholder="30-00000000-0"></div>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.6rem;">' +
              '<div><label class="ms-sa-label">Persona de Contacto</label><input class="ms-sa-input" name="contactName" value="' + esc(df.contactName) + '" placeholder="Ej: Martín López"></div>' +
              '<div><label class="ms-sa-label">WhatsApp Cliente</label><input class="ms-sa-input" name="whatsappDigits" value="' + esc(df.whatsappDigits) + '" placeholder="549358..."></div>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1.2fr 0.8fr;gap:0.6rem;">' +
              '<div><label class="ms-sa-label">Email Cliente / Pagador Mercado Pago</label><input type="email" class="ms-sa-input lowercase-input" data-lowercase="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="payerEmail" value="' + esc(String(df.payerEmail || '').toLowerCase()) + '" placeholder="cliente@comercio.com.ar"></div>' +
              '<div><label class="ms-sa-label">Localidad</label><input class="ms-sa-input" name="localidad" value="' + esc(df.localidad || 'RÍO CUARTO') + '"></div>' +
            '</div>' +
            (isOpt1
              ? '<div style="padding:0.65rem;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;display:grid;gap:0.55rem;">' +
                  '<div><label class="ms-sa-label">Dominio Propio (Opción 1 — ej: www.cliente.com.ar)</label><input class="ms-sa-input" name="customDomain" value="' + esc(df.customDomain) + '" placeholder="www.nuevoerp.com.ar"></div>' +
                  '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.6rem;">' +
                    '<div><label class="ms-sa-label">Color Principal</label><input type="color" class="ms-sa-input" name="primaryHex" value="' + esc(df.primaryHex || '#112D3A') + '" style="height:38px;padding:3px;"></div>' +
                    '<div><label class="ms-sa-label">Color Acento</label><input type="color" class="ms-sa-input" name="accentHex" value="' + esc(df.accentHex || '#56D7A1') + '" style="height:38px;padding:3px;"></div>' +
                  '</div>' +
                  '<div><label class="ms-sa-label">Logo 1x1 (URL o archivo)</label><input class="ms-sa-input" name="logo1x1Url" value="' + esc(df.logo1x1Url) + '" placeholder="https://..."><input type="file" accept="image/*" id="ms-sa-file-logo1x1" style="margin-top:0.25rem;font-size:0.74rem;"></div>' +
                  '<div><label class="ms-sa-label">Logo Horizontal (URL o archivo)</label><input class="ms-sa-input" name="logoHorizontalUrl" value="' + esc(df.logoHorizontalUrl) + '" placeholder="https://..."><input type="file" accept="image/*" id="ms-sa-file-logohoriz" style="margin-top:0.25rem;font-size:0.74rem;"></div>' +
                '</div>'
              : '<div id="ms-opt2-url-preview" style="padding:0.65rem 0.75rem;border-radius:9px;background:rgba(86,215,161,0.14);border:1px solid #56D7A1;font-size:0.78rem;display:grid;gap:0.2rem;">' +
                  '<div>🖥️ Sistema: <code data-opt2-url="erp">www.minisistema.com.ar/' + esc(df.slug || 'comercio') + '</code> · 🛒 Carrito: <code data-opt2-url="carrito">www.minisistema.com.ar/' + esc(df.slug || 'comercio') + '/carrito</code></div>' +
                '</div>') +
            '<div style="display:grid;grid-template-columns:0.45fr 0.45fr 1.1fr;gap:0.6rem;">' +
              '<div><label class="ms-sa-label">Validez PDF (días)</label><input type="number" min="1" max="90" class="ms-sa-input" name="validDays" value="' + esc(df.validDays || 15) + '"></div>' +
              '<div><label class="ms-sa-label">Prueba Incluida (hs)</label><input type="number" min="1" max="2160" class="ms-sa-input" name="trialHours" id="ms-inp-trial-hs" value="' + esc(trialHsNow) + '"></div>' +
              '<div><label class="ms-sa-label">Notas / Observaciones del Presupuesto</label><input class="ms-sa-input" name="notas" value="' + esc(df.notas) + '" placeholder="Ej: Incluye capacitación inicial online y soporte WhatsApp."></div>' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:repeat(3, minmax(0, 1fr));gap:0.6rem;margin-top:0.5rem;">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-btn-quote-save" style="width:100%;height:42px;justify-content:center;">💾 Guardar Presupuesto</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--dark" id="ms-btn-quote-pdf" style="width:100%;height:42px;justify-content:center;">📄 Guardar y Generar PDF</button>' +
              '<button type="button" class="ms-sa-btn" id="ms-btn-quote-to-enable" style="width:100%;height:42px;justify-content:center;">🚀 Guardar e Ir a Habilitar →</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</form>'
    );
  }

  // =========================================================================
  // PASO 2: HABILITAR NUEVO SISTEMA (DESDE PRESUPUESTO + VINCULAR ALTA DE CLIENTE)
  // =========================================================================
  async function ensureSaClientesLoaded(forceReload) {
    if (!forceReload && STATE_SA.clientesLoaded && Array.isArray(STATE_SA.clientesCache) && STATE_SA.clientesCache.length > 0) {
      return STATE_SA.clientesCache;
    }
    try {
      if (typeof window.__MS_GET_CLIENTES_LIST__ === 'function') {
        var list = await window.__MS_GET_CLIENTES_LIST__();
        STATE_SA.clientesCache = Array.isArray(list) ? list : [];
        STATE_SA.clientesLoaded = true;
        return STATE_SA.clientesCache;
      }
      var res = await fetch('api/clientes.php?_t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        var j = await res.json();
        STATE_SA.clientesCache = Array.isArray(j && j.clientes) ? j.clientes : [];
        STATE_SA.clientesLoaded = true;
      }
    } catch (_e) {}
    return STATE_SA.clientesCache;
  }

  function findMatchingSaClientForQuote(q) {
    if (!q || !Array.isArray(STATE_SA.clientesCache)) return null;
    var qCuitDigits = String(q.cuit || '').replace(/\D/g, '');
    var qNames = [q.businessName, q.fantasyName]
      .map(function (s) { return String(s || '').trim().toUpperCase(); })
      .filter(Boolean);
    var list = STATE_SA.clientesCache.filter(function (c) {
      return c && !c.bajaLogica && Number(c.codigo || 0) > 2;
    });
    if (qCuitDigits.length >= 7) {
      var byDoc = list.find(function (c) {
        return String(c.nroDoc || '').replace(/\D/g, '') === qCuitDigits;
      });
      if (byDoc) return byDoc;
    }
    if (qNames.length > 0) {
      var byName = list.find(function (c) {
        var cn = String(c.nombre || '').trim().toUpperCase();
        var cr = String(c.razonSocial || '').trim().toUpperCase();
        return qNames.indexOf(cn) >= 0 || qNames.indexOf(cr) >= 0;
      });
      if (byName) return byName;
    }
    return null;
  }

  async function syncProvisionClientInAltaCliente(quoteObj) {
    var selectedVal = String(STATE_SA.enableClientId || '__AUTO__');
    if (selectedVal && selectedVal !== '__AUTO__') {
      var existing = (STATE_SA.clientesCache || []).find(function (c) {
        return c && String(c.id) === selectedVal;
      });
      if (existing) {
        return { ok: true, client: existing, created: false };
      }
    }

    // Dar de alta automáticamente en el módulo "Alta de Cliente" (api/clientes.php)
    var nombre = String(quoteObj.businessName || quoteObj.fantasyName || '').trim().toUpperCase();
    var cuitRaw = String(quoteObj.cuit || '').trim();
    var cuitDigits = cuitRaw.replace(/\D/g, '');
    var tipoDoc = cuitDigits.length === 11 ? 'CUIT' : (cuitDigits.length >= 7 ? 'DNI' : 'DNI');
    var emailLower = String(quoteObj.payerEmail || '').trim().toLowerCase();
    var obsParts = [
      'MINISISTEMA',
      quoteObj.numero ? String(quoteObj.numero).toUpperCase() : '',
      quoteObj.fantasyName && quoteObj.fantasyName.toUpperCase() !== nombre ? 'FANTASÍA: ' + String(quoteObj.fantasyName).toUpperCase() : '',
      quoteObj.slug ? 'RUTA: /' + String(quoteObj.slug).toLowerCase() : ''
    ].filter(Boolean);

    var clientPayload = {
      nombre: nombre,
      razonSocial: nombre,
      tipoDoc: tipoDoc,
      nroDoc: cuitRaw,
      contacto: String(quoteObj.contactName || '').trim().toUpperCase(),
      celular: String(quoteObj.whatsappDigits || '').trim(),
      telefono: String(quoteObj.whatsappDigits || '').trim(),
      email: emailLower,
      localidad: String(quoteObj.localidad || 'RÍO CUARTO').trim().toUpperCase(),
      localidadFiscal: String(quoteObj.localidad || 'RÍO CUARTO').trim().toUpperCase(),
      esCliente: true,
      habilitarCtaCte: true,
      observacion: obsParts.join(' · ')
    };

    try {
      var res = await fetch('api/clientes.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_client', client: clientPayload })
      });
      var json = await res.json().catch(function () { return null; });
      if (res.ok && json && json.ok && json.client) {
        if (typeof window.__MS_UPSERT_LOCAL_CLIENT__ === 'function') {
          window.__MS_UPSERT_LOCAL_CLIENT__(json.client);
        }
        await ensureSaClientesLoaded(true);
        STATE_SA.enableClientId = String(json.client.id);
        return { ok: true, client: json.client, created: true };
      }
      return { ok: false, message: (json && json.message) || 'No se pudo registrar el cliente en Alta de Cliente.' };
    } catch (_e) {
      return { ok: false, message: 'Error de red al vincular con Alta de Cliente.' };
    }
  }

  function applySaClientToQuoteDraft(cli) {
    if (!cli || !cli.id) return;
    STATE_SA.quoteClientId = String(cli.id);
    STATE_SA.enableClientId = String(cli.id);
    var df = STATE_SA.draftForm;
    var displayFantasy = String(cli.nombreFantasia || cli.nombre || cli.razonSocial || '').trim();
    var displayBusiness = String(cli.razonSocial || cli.nombre || displayFantasy).trim();
    df.fantasyName = displayFantasy;
    df.businessName = displayBusiness;
    if (!String(df.slug || '').trim() || !STATE_SA.editingQuoteId) {
      df.slug = sanitizeSlugLocal(displayFantasy || displayBusiness);
    }
    df.cuit = String(cli.nroDoc || '').trim();
    df.contactName = String(cli.contacto || '').trim();
    df.whatsappDigits = String(cli.celular || cli.telefono || '').trim();
    df.payerEmail = String(cli.email || '').trim().toLowerCase();
    df.localidad = String(cli.localidad || cli.localidadFiscal || 'RÍO CUARTO').trim();
  }

  async function ensureQuoteClientLinkedInAbm(df, quoteNumero) {
    await ensureSaClientesLoaded(false);
    var curSel = String(STATE_SA.quoteClientId || '__NEW__');
    if (curSel && curSel !== '__NEW__') {
      var foundSel = (STATE_SA.clientesCache || []).find(function (c) {
        return c && String(c.id) === curSel;
      });
      if (foundSel) {
        STATE_SA.enableClientId = String(foundSel.id);
        return { ok: true, client: foundSel, created: false };
      }
    }

    var autoMatch = findMatchingSaClientForQuote({
      cuit: df.cuit,
      businessName: df.businessName,
      fantasyName: df.fantasyName
    });
    if (autoMatch) {
      STATE_SA.quoteClientId = String(autoMatch.id);
      STATE_SA.enableClientId = String(autoMatch.id);
      return { ok: true, client: autoMatch, created: false };
    }

    // No existe en el ABM de Clientes: darlo de alta automáticamente
    STATE_SA.enableClientId = '__AUTO__';
    var createdRes = await syncProvisionClientInAltaCliente({
      numero: quoteNumero || STATE_SA.editingQuoteNumero || '',
      fantasyName: String(df.fantasyName || '').trim(),
      businessName: String(df.businessName || df.fantasyName || '').trim(),
      cuit: String(df.cuit || '').trim(),
      contactName: String(df.contactName || '').trim(),
      whatsappDigits: String(df.whatsappDigits || '').trim(),
      payerEmail: String(df.payerEmail || '').trim().toLowerCase(),
      localidad: String(df.localidad || 'RÍO CUARTO').trim(),
      slug: sanitizeSlugLocal(df.slug || df.fantasyName || '')
    });
    if (createdRes && createdRes.ok && createdRes.client) {
      STATE_SA.quoteClientId = String(createdRes.client.id);
      STATE_SA.enableClientId = String(createdRes.client.id);
    }
    return createdRes;
  }

  function renderEnableSystemFromQuoteTab() {
    var d = STATE_SA.data || {};
    var quotes = Array.isArray(d.quotes) ? d.quotes : [];
    var tenants = Array.isArray(d.tenants) ? d.tenants : [];
    var demoBannerHtml = renderProvisionedAccessBannerHtml();

    if (quotes.length === 0) {
      return (
        demoBannerHtml +
        '<div class="ms-sa-card" style="text-align:center;padding:2rem 1.25rem;display:grid;gap:0.85rem;justify-items:center;">' +
          '<h4 style="margin:0;color:#112D3A;">Primero creá un Presupuesto</h4>' +
          '<button type="button" class="ms-sa-btn" id="ms-en-create-first-quote" style="height:42px;padding:0 1.25rem;">+ Nuevo Presupuesto</button>' +
        '</div>'
      );
    }

    var selectedQ = quotes.find(function (q) { return q && q.id === STATE_SA.enableQuoteId; }) || null;
    if (!selectedQ) {
      selectedQ = quotes.find(function (q) { return q && !q.linkedTenantSlug && q.estado !== 'RECHAZADO'; }) || quotes[0];
      if (selectedQ) {
        STATE_SA.enableQuoteId = selectedQ.id;
        loadQuoteIntoConfigurator(selectedQ);
        var autoMatch = findMatchingSaClientForQuote(selectedQ);
        STATE_SA.enableClientId = autoMatch ? String(autoMatch.id) : '__AUTO__';
      }
    }

    var linkedT = selectedQ && selectedQ.linkedTenantSlug
      ? tenants.find(function (t) { return t.slug === selectedQ.linkedTenantSlug; })
      : null;
    var trialInfo = linkedT && linkedT.deployment ? linkedT.deployment.trial : null;
    var df = STATE_SA.draftForm;
    var trialHsNow = Math.max(1, Math.round(Number(df.trialHours || (selectedQ && selectedQ.trialHours) || 72)));
    var previewEndsIso = new Date(Date.now() + trialHsNow * 3600000).toISOString();
    var previewAutoBajaIso = new Date(Date.parse(previewEndsIso) + 10 * 86400000).toISOString();
    var isOpt1 = Number(selectedQ.optionType) === 1;
    var emailLower = String(selectedQ.payerEmail || '').trim().toLowerCase();

    var quoteOptionsHtml = quotes
      .map(function (q) {
        var badgeTxt = q.linkedTenantSlug ? ('[' + q.estado + ' · /' + q.linkedTenantSlug + ']') : ('[' + q.estado + ']');
        return (
          '<option value="' + esc(q.id) + '"' + (q.id === selectedQ.id ? ' selected' : '') + '>' +
            esc(q.numero) + ' · ' + esc(q.fantasyName) + ' · ' + fmtArs.format(q.totalPromoMensual || 0) + '/mes ' + esc(badgeTxt) +
          '</option>'
        );
      })
      .join('');

    var clientsList = (STATE_SA.clientesCache || [])
      .filter(function (c) { return c && !c.bajaLogica && Number(c.codigo || 0) > 2; })
      .slice()
      .sort(function (a, b) { return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'); });

    var matchedClientObj = STATE_SA.enableClientId && STATE_SA.enableClientId !== '__AUTO__'
      ? clientsList.find(function (c) { return String(c.id) === String(STATE_SA.enableClientId); })
      : null;

    var clientOptionsHtml =
      '<option value="__AUTO__"' + (!matchedClientObj ? ' selected' : '') + '>+ Dar de alta automáticamente en "Alta de Cliente" con los datos del presupuesto</option>' +
      clientsList
        .map(function (c) {
          var isSel = matchedClientObj && String(c.id) === String(matchedClientObj.id);
          return (
            '<option value="' + esc(c.id) + '"' + (isSel ? ' selected' : '') + '>' +
              '#' + esc(c.codigo || c.id) + ' · ' + esc(c.nombre) + (c.nroDoc ? ' (' + esc(c.nroDoc) + ')' : '') +
            '</option>'
          );
        })
        .join('');

    return (
      demoBannerHtml +
      '<form id="ms-sa-enable-form" style="display:grid;gap:1rem;">' +
        /* 1. PRESUPUESTO SELECCIONADO (RESUMEN SIN REDUNDANCIA) */
        '<div class="ms-sa-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:end;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.85rem;">' +
            '<div style="flex:1;min-width:260px;">' +
              '<label class="ms-sa-label" for="ms-enable-quote-select">1. Presupuesto a Habilitar</label>' +
              '<select id="ms-enable-quote-select" class="ms-sa-select" style="height:40px;font-weight:700;">' + quoteOptionsHtml + '</select>' +
            '</div>' +
            '<div style="display:flex;gap:0.5rem;flex-wrap:wrap;">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-en-edit-quote" style="height:40px;">✏️ Editar Presupuesto</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--dark" id="ms-en-pdf-quote" style="height:40px;">📄 Ver PDF</button>' +
            '</div>' +
          '</div>' +

          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0.55rem 1rem;padding:0.85rem 1rem;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;font-size:0.83rem;">' +
            '<div><span style="opacity:0.7;">Comercio / Fantasía:</span><br><strong>' + esc(selectedQ.fantasyName || '—') + '</strong></div>' +
            '<div><span style="opacity:0.7;">Razón Social / CUIT:</span><br><strong>' + esc(selectedQ.businessName || selectedQ.fantasyName || '—') + '</strong>' + (selectedQ.cuit ? ' · ' + esc(selectedQ.cuit) : '') + '</div>' +
            '<div><span style="opacity:0.7;">Contacto / WhatsApp:</span><br><strong>' + esc(selectedQ.contactName || '—') + '</strong>' + (selectedQ.whatsappDigits ? ' · ' + esc(selectedQ.whatsappDigits) : '') + '</div>' +
            '<div><span style="opacity:0.7;">Email / Localidad:</span><br><strong>' + esc(emailLower || '—') + '</strong>' + (selectedQ.localidad ? ' · ' + esc(selectedQ.localidad) : '') + '</div>' +
            '<div><span style="opacity:0.7;">Modalidad y Alcance:</span><br><strong>' + (isOpt1 ? 'Opción 1 · Marca Propia' : 'Opción 2 · Subruta MiniSistema') + '</strong> · ' + esc((selectedQ.selectedModuleKeys || []).length) + ' mód. / ' + esc((selectedQ.selectedSubmoduleKeys || []).length) + ' submód. · ' + esc(selectedQ.maxUsers || 3) + ' usuarios</div>' +
            '<div><span style="opacity:0.7;">Abono Presupuestado:</span><br><strong style="color:#0f766e;font-size:0.96rem;">' + fmtArs.format(selectedQ.totalPromoMensual || 0) + ' / mes</strong>' +
              (selectedQ.globalDiscountType === 'temporary' && selectedQ.temporaryMonths ? ' <small>(luego ' + fmtArs.format(selectedQ.totalRegularMensual || 0) + '/mes)</small>' : '') +
            '</div>' +
          '</div>' +
        '</div>' +

        /* 2. VINCULACIÓN CON MÓDULO "ALTA DE CLIENTE" */
        '<div class="ms-sa-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:end;flex-wrap:wrap;gap:0.65rem;">' +
            '<div style="flex:1;min-width:260px;">' +
              '<label class="ms-sa-label" for="ms-enable-client-select">2. Vínculo con Módulo "Alta de Cliente" (Padrón MiniSistema)</label>' +
              '<select id="ms-enable-client-select" class="ms-sa-select" style="height:40px;">' + clientOptionsHtml + '</select>' +
            '</div>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-en-open-alta-cliente" style="height:40px;">' +
              (matchedClientObj ? '👤 Editar Ficha en Alta de Cliente' : '👤 Abrir Alta de Cliente') +
            '</button>' +
          '</div>' +
          (matchedClientObj
            ? '<div style="margin-top:0.55rem;padding:0.5rem 0.75rem;border-radius:8px;background:#ecfdf5;border:1px solid #56D7A1;font-size:0.8rem;color:#065f46;font-weight:700;">' +
                '✓ Vinculado a Cliente #' + esc(matchedClientObj.codigo || matchedClientObj.id) + ' · ' + esc(matchedClientObj.nombre) +
                (matchedClientObj.nroDoc ? ' (' + esc(matchedClientObj.tipoDoc || 'DOC') + ': ' + esc(matchedClientObj.nroDoc) + ')' : '') +
              '</div>'
            : '') +
        '</div>' +

        /* 3. RUTA, PERÍODO DE PRUEBA (DEMO) Y ACCESOS DE HABILITACIÓN */
        '<div class="ms-sa-card" style="display:grid;gap:0.85rem;">' +
          '<h4 style="margin:0;">3. Ruta de Acceso, Período de Prueba y Alta del Sistema</h4>' +
          '<div style="display:grid;grid-template-columns:1fr 1.4fr;gap:0.65rem;align-items:end;">' +
            '<div><label class="ms-sa-label">Identificador Ruta (slug) *</label><input class="ms-sa-input" name="slug" id="ms-inp-slug" value="' + esc(df.slug || selectedQ.slug || '') + '" placeholder="ej: superelsol" style="height:40px;"></div>' +
            (isOpt1
              ? '<div><label class="ms-sa-label">Dominio Propio (Opción 1)</label><input class="ms-sa-input" name="customDomain" value="' + esc(df.customDomain || selectedQ.customDomain || '') + '" placeholder="www.cliente.com.ar" style="height:40px;"></div>'
              : '<div id="ms-opt2-url-preview" style="padding:0.55rem 0.75rem;border-radius:9px;background:rgba(86,215,161,0.14);border:1px solid #56D7A1;font-size:0.78rem;">' +
                  '🖥️ <code data-opt2-url="erp">www.minisistema.com.ar/' + esc(df.slug || selectedQ.slug || 'comercio') + '</code> · 🛒 <code data-opt2-url="carrito">/' + esc(df.slug || selectedQ.slug || 'comercio') + '/carrito</code>' +
                '</div>') +
          '</div>' +

          '<div class="ms-sa-grid">' +
            '<div style="padding:0.8rem;border-radius:10px;background:#fffbeb;border:1.5px solid #f59e0b;display:grid;gap:0.6rem;">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.4rem;">' +
                '<strong style="font-size:0.84rem;color:#78350f;">⏱️ Período de Prueba (Demo · BD Limpia)</strong>' +
                '<div style="display:flex;gap:0.3rem;flex-wrap:wrap;">' +
                  [24, 48, 72, 120, 168]
                    .map(function (hs) {
                      var activeHs = trialHsNow === hs;
                      return (
                        '<button type="button" data-pick-trial-hs="' + hs + '" style="cursor:pointer;border:1px solid ' +
                        (activeHs ? '#112D3A' : '#d97706') + ';background:' + (activeHs ? '#112D3A' : '#fff') + ';color:' +
                        (activeHs ? '#56D7A1' : '#92400e') + ';border-radius:7px;padding:0.22rem 0.52rem;font-size:0.74rem;font-weight:800;">' +
                        hs + ' hs</button>'
                      );
                    })
                    .join('') +
                '</div>' +
              '</div>' +
              '<div style="display:grid;grid-template-columns:0.65fr 1.35fr;gap:0.6rem;align-items:center;">' +
                '<div><label class="ms-sa-label" style="color:#78350f;">Horas *</label><input type="number" min="1" max="2160" class="ms-sa-input" name="trialHours" id="ms-inp-trial-hs" value="' + esc(trialHsNow) + '"></div>' +
                '<div id="ms-trial-preview-dates" style="font-size:0.76rem;color:#78350f;line-height:1.4;">' +
                  '• Vence: <strong>' + esc(formatDateTimeAr(previewEndsIso)) + '</strong><br>' +
                  '• Baja auto: <strong>' + esc(formatDateAr(previewAutoBajaIso)) + '</strong>' +
                '</div>' +
              '</div>' +
              '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.6rem;">' +
                '<div><label class="ms-sa-label" style="color:#78350f;">Usuario Demo (@login)</label><input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="demoUsername" id="ms-inp-demo-user" value="' + esc(df.demoUsername || ('demo_' + sanitizeSlugLocal(df.slug || selectedQ.slug || selectedQ.fantasyName).slice(0, 12))) + '"></div>' +
                '<div>' +
                  '<label class="ms-sa-label" style="color:#78350f;">Contraseña Demo</label>' +
                  '<div style="display:flex;gap:0.3rem;">' +
                    '<input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="demoPassword" id="ms-inp-demo-pass" value="' + esc(df.demoPassword || 'Demo2026') + '">' +
                    '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gen-demo-pass" title="Generar clave demo" style="padding:0.35rem 0.6rem;">🎲</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</div>' +

            '<div style="padding:0.8rem;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;display:flex;flex-direction:column;justify-content:space-between;gap:0.65rem;">' +
              '<div style="display:grid;gap:0.55rem;">' +
                '<strong style="font-size:0.84rem;color:#112D3A;">👑 Usuario Administrador Titular (Plan Definitivo)</strong>' +
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.55rem;">' +
                  '<div><label class="ms-sa-label">Usuario Admin</label><input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="adminUsername" value="' + esc(df.adminUsername) + '" placeholder="ej: adminsol"></div>' +
                  '<div><label class="ms-sa-label">Clave Admin</label><input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="adminPassword" value="' + esc(df.adminPassword) + '" placeholder="Mín. 4 caract."></div>' +
                '</div>' +
                '<div><label class="ms-sa-label">Nombre Titular</label><input class="ms-sa-input" name="adminName" value="' + esc(df.adminName || selectedQ.contactName || '') + '" placeholder="Ej: Carlos Gómez"></div>' +
              '</div>' +
              (linkedT
                ? '<div style="padding:0.55rem 0.7rem;border-radius:8px;background:#ecfdf5;border:1px solid #56D7A1;font-size:0.78rem;color:#065f46;font-weight:700;">' +
                    (trialInfo && trialInfo.isTrial
                      ? '🧪 Este presupuesto ya tiene prueba activa en /' + esc(linkedT.slug) + ' — podés confirmar el Plan Definitivo abajo.'
                      : '✓ Sistema ya habilitado en /' + esc(linkedT.slug)) +
                  '</div>'
                : '') +
            '</div>' +
          '</div>' +

          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">' +
            '<button type="button" class="ms-sa-btn" id="ms-btn-start-trial" style="width:100%;height:44px;justify-content:center;background:#f59e0b;color:#112D3A;border-color:#d97706;">' +
              '🧪 Habilitar Período de Prueba (<span id="ms-btn-trial-hs-lbl">' + esc(trialHsNow) + '</span> hs · BD Limpia)' +
            '</button>' +
            '<button type="submit" class="ms-sa-btn" id="ms-btn-confirm-direct-plan" style="width:100%;height:44px;justify-content:center;">' +
              (linkedT && trialInfo && trialInfo.isTrial ? '✅ Confirmar Plan Definitivo' : '🚀 Habilitar Sistema Definitivo') +
            '</button>' +
          '</div>' +
        '</div>' +
      '</form>'
    );
  }

  function bindEnableSystemEvents(bodyEl) {
    var d = STATE_SA.data || {};
    var quotes = Array.isArray(d.quotes) ? d.quotes : [];

    var createFirstBtn = bodyEl.querySelector('#ms-en-create-first-quote');
    if (createFirstBtn) {
      createFirstBtn.addEventListener('click', function () {
        resetNewConfiguratorBlank();
        STATE_SA.quotesSubMode = 'editor';
        STATE_SA._keepQuotesEditor = true;
        openSuperAdminView('quotes');
      });
      return;
    }

    var qSel = bodyEl.querySelector('#ms-enable-quote-select');
    if (qSel) {
      qSel.addEventListener('change', function () {
        var found = quotes.find(function (x) { return x && x.id === qSel.value; });
        if (!found) return;
        STATE_SA.enableQuoteId = found.id;
        loadQuoteIntoConfigurator(found);
        var autoMatch = findMatchingSaClientForQuote(found);
        STATE_SA.enableClientId = autoMatch ? String(autoMatch.id) : '__AUTO__';
        renderBody();
      });
    }

    var cliSel = bodyEl.querySelector('#ms-enable-client-select');
    if (cliSel) {
      cliSel.addEventListener('change', function () {
        STATE_SA.enableClientId = cliSel.value || '__AUTO__';
        renderBody();
      });
    }

    var openAltaBtn = bodyEl.querySelector('#ms-en-open-alta-cliente');
    if (openAltaBtn) {
      openAltaBtn.addEventListener('click', async function () {
        var selectedQ = quotes.find(function (x) { return x && x.id === STATE_SA.enableQuoteId; });
        var curCliId = STATE_SA.enableClientId && STATE_SA.enableClientId !== '__AUTO__'
          ? Number(STATE_SA.enableClientId)
          : null;
        if (typeof window.__MS_OPEN_ALTA_CLIENTE_PREFILL__ === 'function') {
          await window.__MS_OPEN_ALTA_CLIENTE_PREFILL__(curCliId, selectedQ ? {
            nombre: selectedQ.businessName || selectedQ.fantasyName,
            razonSocial: selectedQ.businessName || selectedQ.fantasyName,
            cuit: selectedQ.cuit || '',
            contacto: selectedQ.contactName || '',
            celular: selectedQ.whatsappDigits || '',
            email: String(selectedQ.payerEmail || '').trim().toLowerCase(),
            localidad: selectedQ.localidad || 'RÍO CUARTO',
            observacion: 'MINISISTEMA · ' + (selectedQ.numero || '') + (selectedQ.slug ? ' · /' + selectedQ.slug : '')
          } : null);
        }
      });
    }

    var editQuoteBtn = bodyEl.querySelector('#ms-en-edit-quote');
    if (editQuoteBtn) {
      editQuoteBtn.addEventListener('click', function () {
        var selectedQ = quotes.find(function (x) { return x && x.id === STATE_SA.enableQuoteId; });
        if (selectedQ) loadQuoteIntoConfigurator(selectedQ);
        STATE_SA.quotesSubMode = 'editor';
        STATE_SA._keepQuotesEditor = true;
        openSuperAdminView('quotes');
      });
    }

    var pdfQuoteBtn = bodyEl.querySelector('#ms-en-pdf-quote');
    if (pdfQuoteBtn) {
      pdfQuoteBtn.addEventListener('click', function () {
        var selectedQ = quotes.find(function (x) { return x && x.id === STATE_SA.enableQuoteId; });
        if (selectedQ) openQuotePdfWindow(selectedQ);
      });
    }

    var slugInp = bodyEl.querySelector('#ms-inp-slug');
    var demoUserInp = bodyEl.querySelector('#ms-inp-demo-user');
    if (slugInp) {
      slugInp.addEventListener('input', function () {
        var clean = sanitizeSlugLocal(slugInp.value);
        STATE_SA.draftForm.slug = clean;
        bodyEl.querySelectorAll('[data-opt2-url="erp"]').forEach(function (el) {
          el.textContent = 'www.minisistema.com.ar/' + (clean || 'comercio');
        });
        bodyEl.querySelectorAll('[data-opt2-url="carrito"]').forEach(function (el) {
          el.textContent = '/' + (clean || 'comercio') + '/carrito';
        });
        if (demoUserInp && (!demoUserInp.value || demoUserInp.value.indexOf('demo_') === 0)) {
          demoUserInp.value = clean ? 'demo_' + clean.slice(0, 12) : '';
          STATE_SA.draftForm.demoUsername = demoUserInp.value;
        }
      });
    }

    function updateTrialPreviewUi(hsVal) {
      var hs = Math.max(1, Math.min(2160, Math.round(Number(hsVal) || 72)));
      STATE_SA.draftForm.trialHours = hs;
      var hsInp = bodyEl.querySelector('#ms-inp-trial-hs');
      if (hsInp && Number(hsInp.value) !== hs) hsInp.value = String(hs);
      var lblBtn = bodyEl.querySelector('#ms-btn-trial-hs-lbl');
      if (lblBtn) lblBtn.textContent = String(hs);
      var endsIso = new Date(Date.now() + hs * 3600000).toISOString();
      var autoBajaIso = new Date(Date.parse(endsIso) + 10 * 86400000).toISOString();
      var prevDiv = bodyEl.querySelector('#ms-trial-preview-dates');
      if (prevDiv) {
        prevDiv.innerHTML =
          '• Vence: <strong>' + esc(formatDateTimeAr(endsIso)) + '</strong><br>' +
          '• Baja auto: <strong>' + esc(formatDateAr(autoBajaIso)) + '</strong>';
      }
      bodyEl.querySelectorAll('[data-pick-trial-hs]').forEach(function (b) {
        var bHs = Number(b.getAttribute('data-pick-trial-hs'));
        var act = bHs === hs;
        b.style.borderColor = act ? '#112D3A' : '#d97706';
        b.style.background = act ? '#112D3A' : '#fff';
        b.style.color = act ? '#56D7A1' : '#92400e';
      });
    }

    bodyEl.querySelectorAll('[data-pick-trial-hs]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        updateTrialPreviewUi(btn.getAttribute('data-pick-trial-hs'));
      });
    });
    var trialHsInp = bodyEl.querySelector('#ms-inp-trial-hs');
    if (trialHsInp) {
      trialHsInp.addEventListener('input', function () {
        updateTrialPreviewUi(trialHsInp.value);
      });
    }
    var genPassBtn = bodyEl.querySelector('#ms-gen-demo-pass');
    if (genPassBtn) {
      genPassBtn.addEventListener('click', function () {
        var rnd = 'Demo' + Math.floor(1000 + Math.random() * 9000);
        var pInp = bodyEl.querySelector('#ms-inp-demo-pass');
        if (pInp) pInp.value = rnd;
        STATE_SA.draftForm.demoPassword = rnd;
      });
    }

    var syncEnableInputsToDraft = function () {
      var readIn = function (name) {
        var el = bodyEl.querySelector('[name="' + name + '"]');
        return el ? el.value : null;
      };
      ['slug', 'customDomain', 'trialHours', 'demoUsername', 'demoPassword', 'adminUsername', 'adminPassword', 'adminName'].forEach(function (k) {
        var v = readIn(k);
        if (v !== null) STATE_SA.draftForm[k] = k === 'trialHours' ? Math.max(1, Number(v) || 72) : v;
      });
    };

    var btnStartTrial = bodyEl.querySelector('#ms-btn-start-trial');
    if (btnStartTrial) {
      btnStartTrial.addEventListener('click', async function () {
        syncEnableInputsToDraft();
        await executeProvisionFromConfigurator(bodyEl, true);
      });
    }

    var enableForm = bodyEl.querySelector('#ms-sa-enable-form');
    if (enableForm) {
      enableForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        syncEnableInputsToDraft();
        var selectedQ = quotes.find(function (x) { return x && x.id === STATE_SA.enableQuoteId; });
        if (selectedQ) {
          var cliRes = await syncProvisionClientInAltaCliente(selectedQ);
          if (!cliRes.ok) {
            showFeedback(cliRes.message, true);
          }
        }
        if (STATE_SA.draftForm.linkedTenantSlug) {
          var slugExisting = STATE_SA.draftForm.linkedTenantSlug;
          var resConf = await apiSuperAdmin('POST', {
            action: 'confirm_tenant_plan',
            slug: slugExisting,
            payerEmail: String(STATE_SA.draftForm.payerEmail || '').trim().toLowerCase()
          });
          if (resConf && resConf.ok) {
            resetNewConfiguratorBlank();
            STATE_SA.enableQuoteId = '';
            STATE_SA.activeView = 'tenants';
            showFeedback(resConf.message, false);
            await reloadSuperAdminData(true);
            return;
          }
        }
        await executeProvisionFromConfigurator(bodyEl, false);
      });
    }
  }

  // =========================================================================
  // VISTA 3: CREDENCIALES API (INTACTA)
  // =========================================================================
  function renderSecretsTab() {
    var d = STATE_SA.data || {};
    var st = d.credentialsStatus || {};
    var tenants = d.tenants || [];
    var selectedAfipSlug = STATE_SA.afipSelectedSlug || 'minisistema';
    var afipInfo = STATE_SA.afipTenantInfo || null;
    var targetTenant =
      tenants.find(function (t) {
        return t.slug === selectedAfipSlug;
      }) || tenants[0] || { slug: 'minisistema', fantasy_name: 'MiniSistema', business_name: 'MiniSistema', branding: {} };

    var afipCuitVal =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.cuit : '') ||
      (targetTenant.branding && targetTenant.branding.cuitFmt !== 'A CONFIGURAR' ? targetTenant.branding.cuitFmt : '') ||
      st.afipCuit ||
      '';
    var afipTitularVal =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.titular : '') ||
      targetTenant.business_name ||
      targetTenant.fantasy_name ||
      '';
    var afipPtoVtaVal =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.ptoVta : '') ||
      st.afipPtoVta ||
      '0002';
    var afipEntornoVal =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.entorno : '') ||
      st.afipEntorno ||
      'produccion';
    var hasAfipCert =
      (afipInfo && afipInfo.slug === selectedAfipSlug && afipInfo.hasCertPem) || st.afipConfigured;
    var certMasked =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.certMasked : '') ||
      st.afipCertMasked ||
      '';
    var keyMasked =
      (afipInfo && afipInfo.slug === selectedAfipSlug ? afipInfo.keyMasked : '') ||
      st.afipKeyMasked ||
      '';

    var tenantOptsHtml = tenants
      .map(function (t) {
        return (
          '<option value="' +
          esc(t.slug) +
          '" ' +
          (t.slug === selectedAfipSlug ? 'selected' : '') +
          '>' +
          esc(t.fantasy_name) +
          ' (' +
          esc(t.slug) +
          ')</option>'
        );
      })
      .join('');

    var webhookUrl = window.location.origin + '/api/mercadopago/webhook';

    return (
      '<div style="display:grid;gap:1.1rem;">' +
      '<div class="ms-sa-card" style="border:2px solid #56D7A1;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.85rem;">' +
      '<div>' +
      '<h4 style="margin:0;font-size:1.05rem;">🏛️ Credenciales AFIP / ARCA (Facturación Electrónica WSFEv1 y Padrón)</h4>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">' +
      '<span class="ms-sa-pill">' +
      (hasAfipCert ? '🟢 Certificado X.509 Vinculado' : '⚙️ Pendiente de Certificado') +
      '</span>' +
      '<button type="button" class="ms-sa-btn ms-sa-btn--dark" id="ms-sa-open-arca-module" style="padding:0.4rem 0.8rem;font-size:0.78rem;">📄 Ir a Administración Comprobantes ARCA</button>' +
      '<a href="https://auth.afip.gob.ar/contribuyente_/login.xhtml" target="_blank" rel="noopener noreferrer" class="ms-sa-btn ms-sa-btn--outline" style="padding:0.4rem 0.8rem;font-size:0.78rem;">🔗 Portal Clave Fiscal AFIP / ARCA ↗</a>' +
      '</div>' +
      '</div>' +
      '<form id="ms-sa-afip-form" style="display:grid;gap:0.8rem;">' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0.7rem;">' +
      '<div><label class="ms-sa-label">Comercio / Sistema a Vincular</label><select class="ms-sa-select" id="ms-sa-afip-slug" name="slug">' +
      tenantOptsHtml +
      '</select></div>' +
      '<div><label class="ms-sa-label">CUIT del Emisor (sin o con guiones)</label><input class="ms-sa-input" name="cuit" required value="' +
      esc(afipCuitVal) +
      '" placeholder="Ej: 27-05457050-9"></div>' +
      '<div><label class="ms-sa-label">Razón Social / Titular Fiscal</label><input class="ms-sa-input" name="titular" required value="' +
      esc(afipTitularVal) +
      '" placeholder="Ej: RAZÓN SOCIAL S.A."></div>' +
      '<div><label class="ms-sa-label">Punto de Venta WebService</label><input class="ms-sa-input" name="ptoVta" value="' +
      esc(afipPtoVtaVal) +
      '" placeholder="0002"></div>' +
      '<div><label class="ms-sa-label">Entorno WebService AFIP / ARCA</label><select class="ms-sa-select" name="entorno">' +
      '<option value="produccion" ' +
      (afipEntornoVal === 'produccion' ? 'selected' : '') +
      '>🟢 Producción (CAE Real WSFEv1)</option>' +
      '<option value="homologacion" ' +
      (afipEntornoVal === 'homologacion' ? 'selected' : '') +
      '>🧪 Homologación / Testing</option>' +
      '</select></div>' +
      '</div>' +
      '<div class="ms-sa-grid">' +
      '<div>' +
      '<label class="ms-sa-label">Certificado Digital AFIP / ARCA (<code>.crt</code> / <code>.pem</code>)</label>' +
      '<textarea class="ms-sa-input" name="certPem" id="ms-sa-afip-cert-txt" rows="3" style="font-family:monospace;font-size:0.76rem;" placeholder="' +
      esc(
        certMasked
          ? 'Certificado cargado (' + certMasked + '). Pegá uno nuevo o subí archivo .crt para reemplazar.'
          : '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'
      ) +
      '"></textarea>' +
      '<input type="file" id="ms-sa-afip-cert-file" accept=".crt,.pem,.cer,.txt" style="margin-top:0.35rem;font-size:0.76rem;">' +
      '</div>' +
      '<div>' +
      '<label class="ms-sa-label">Clave Privada RSA (<code>.key</code> / <code>.pem</code>)</label>' +
      '<textarea class="ms-sa-input" name="keyPem" id="ms-sa-afip-key-txt" rows="3" style="font-family:monospace;font-size:0.76rem;" placeholder="' +
      esc(
        keyMasked
          ? 'Clave privada cargada (' + keyMasked + '). Pegá una nueva o subí archivo .key para reemplazar.'
          : '-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----'
      ) +
      '"></textarea>' +
      '<input type="file" id="ms-sa-afip-key-file" accept=".key,.pem,.txt" style="margin-top:0.35rem;font-size:0.76rem;">' +
      '</div>' +
      '</div>' +
      '<div><button type="submit" class="ms-sa-btn">🏛️ Guardar y Vincular Credenciales AFIP / ARCA</button></div>' +
      '</form>' +
      '</div>' +
      '<form id="ms-sa-secrets-form" style="display:grid;gap:1rem;">' +
      '<div class="ms-sa-grid">' +
      '<div class="ms-sa-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">' +
      '<h4 style="margin:0;">💳 Mercado Pago (Débito Automático / Suscripciones)</h4>' +
      '<span class="ms-sa-pill">' +
      (st.mpConfigured ? '🟢 Producción Activa' : '⚠️ Sin vincular') +
      '</span>' +
      '</div>' +
      '<div style="display:grid;gap:0.65rem;">' +
      '<div><label class="ms-sa-label">Access Token de Producción (<code>APP_USR-...</code>)</label><input type="password" class="ms-sa-input" name="mp_access_token" placeholder="' +
      esc(st.mpAccessTokenMasked || 'APP_USR-...') +
      '"></div>' +
      '<div><label class="ms-sa-label">Public Key (<code>APP_USR-...</code>)</label><input class="ms-sa-input" name="mp_public_key" value="' +
      esc(st.mpPublicKey || '') +
      '" placeholder="APP_USR-..."></div>' +
      '<div><label class="ms-sa-label">Webhook URL para pegar en tu Panel de Mercado Pago</label><input class="ms-sa-input" readonly value="' +
      esc(webhookUrl) +
      '" onclick="this.select()"></div>' +
      (st.mpConfigured
        ? '<div><button type="button" id="ms-sa-test-mp-btn" class="ms-sa-btn ms-sa-btn--outline">🔌 Probar Conexión MP</button></div>'
        : '') +
      '</div>' +
      '</div>' +
      '<div class="ms-sa-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">' +
      '<h4 style="margin:0;">🌐 GitHub + Vercel (Automatización Opción 1)</h4>' +
      '<span class="ms-sa-pill">' +
      (st.githubConfigured && st.vercelConfigured ? '🟢 Conectado' : '⚙️ Opcional / Manual') +
      '</span>' +
      '</div>' +
      '<div style="display:grid;gap:0.65rem;">' +
      '<div><label class="ms-sa-label">GitHub Personal Access Token (<code>ghp_...</code>)</label><input type="password" class="ms-sa-input" name="github_token" placeholder="' +
      esc(st.githubTokenMasked || 'Pegar token con permiso repo') +
      '"></div>' +
      '<div><label class="ms-sa-label">Usuario / Organización GitHub</label><input class="ms-sa-input" name="github_owner" value="' +
      esc(st.githubOwner || 'danighiglionesl-art') +
      '"></div>' +
      '<div><label class="ms-sa-label">Vercel API Token</label><input type="password" class="ms-sa-input" name="vercel_token" placeholder="' +
      esc(st.vercelTokenMasked || 'Pegar token desde vercel.com/account/tokens') +
      '"></div>' +
      '<div><label class="ms-sa-label">Vercel Team ID</label><input class="ms-sa-input" name="vercel_team_id" value="' +
      esc(st.vercelTeamId || '') +
      '"></div>' +
      '</div>' +
      '</div>' +
      '<div class="ms-sa-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">' +
      '<h4 style="margin:0;">🤝 Mercado Libre (Sincronización Stock, Precios y Pedidos)</h4>' +
      '<span class="ms-sa-pill">' +
      (st.mlConfigured ? '🟢 App Configurada' : '⏳ Pendiente de Claves') +
      '</span>' +
      '</div>' +
      '<div style="display:grid;gap:0.65rem;">' +
      '<div><label class="ms-sa-label">App ID / Client ID</label><input class="ms-sa-input" name="ml_client_id" value="' +
      esc(st.mlClientId || '') +
      '" placeholder="Ej: 1234567890123456"></div>' +
      '<div><label class="ms-sa-label">Secret Key / Client Secret</label><input type="password" class="ms-sa-input" name="ml_client_secret" placeholder="' +
      esc(st.mlClientSecretMasked || 'Pegar Client Secret del DevCenter de Mercado Libre') +
      '"></div>' +
      '<div><label class="ms-sa-label">Redirect URI (OAuth) para el DevCenter</label><input class="ms-sa-input" readonly value="https://www.minisistema.com.ar/api/mercadolibre/callback" onclick="this.select()"></div>' +
      '<div><label class="ms-sa-label">Webhook URL (Notificaciones) para el DevCenter</label><input class="ms-sa-input" readonly value="https://www.minisistema.com.ar/api/webhooks/mercadolibre" onclick="this.select()"></div>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div><button type="submit" class="ms-sa-btn">🔐 Guardar Credenciales MP · GitHub · Vercel · Mercado Libre</button></div>' +
      '</form>' +
      '</div>'
    );
  }

  function fileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        resolve(String(r.result || ''));
      };
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // =========================================================================
  // VISTA 4: DIRECTORIO GLOBAL DE USUARIOS (INTACTA)
  // =========================================================================
  function getUserTypeBadgeStyle(uType) {
    if (uType === 'Admin. Gral.') return 'background:#112D3A;color:#56D7A1;border:1px solid #56D7A1;';
    if (uType === 'Administrador') return 'background:#fef3c7;color:#92400e;border:1px solid #f59e0b;';
    if (uType === 'Usuario Fábrica') return 'background:#e0f2fe;color:#075985;border:1px solid #38bdf8;';
    if (uType === 'Profesional / Especialista') return 'background:#f3e8ff;color:#6b21a8;border:1px solid #c084fc;';
    if (uType === 'Socio / Cliente') return 'background:#f1f5f9;color:#334155;border:1px solid #94a3b8;';
    return 'background:#dcfce7;color:#166534;border:1px solid #4ade80;';
  }

  function renderStatusBadgeHtml(status, reason) {
    if (status === 'suspended_nonpayment') {
      return (
        '<span style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.15rem 0.46rem;border-radius:999px;font-size:0.7rem;font-weight:800;white-space:nowrap;background:#ffedd5;color:#9a3412;border:1px solid #fb923c;" title="' +
        esc(reason || 'Deshabilitado transitoriamente por falta de pago') +
        '">⏸️ Falta Pago</span>'
      );
    }
    if (status === 'disabled') {
      return (
        '<span style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.15rem 0.46rem;border-radius:999px;font-size:0.7rem;font-weight:800;white-space:nowrap;background:#fee2e2;color:#991b1b;border:1px solid #f87171;" title="' +
        esc(reason || 'Deshabilitado') +
        '">⛔ Deshabilitado</span>'
      );
    }
    return '<span style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.15rem 0.46rem;border-radius:999px;font-size:0.7rem;font-weight:800;white-space:nowrap;background:#dcfce7;color:#166534;border:1px solid #4ade80;">✅ Activo</span>';
  }

  function getFilteredGlobalUsers() {
    var d = STATE_SA.data || {};
    var all = Array.isArray(d.globalUsers) ? d.globalUsers : [];
    var q = String(STATE_SA.usersSearch || '').trim().toLowerCase();
    var pFilter = STATE_SA.usersProjectFilter || 'ALL';
    var tFilter = STATE_SA.usersTypeFilter || 'ALL';
    var sFilter = STATE_SA.usersStatusFilter || 'ALL';

    return all.filter(function (u) {
      if (pFilter !== 'ALL' && u.project !== pFilter) return false;
      if (tFilter !== 'ALL' && u.userType !== tFilter) return false;
      if (sFilter !== 'ALL' && u.status !== sFilter) return false;
      if (q) {
        var hay =
          (u.project || '') +
          ' ' +
          (u.name || '') +
          ' ' +
          (u.username || '') +
          ' ' +
          (u.email || '') +
          ' ' +
          (u.password || '') +
          ' ' +
          (u.userType || '') +
          ' ' +
          (u.notes || '');
        if (hay.toLowerCase().indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function renderUsersTab() {
    var d = STATE_SA.data || {};
    var all = Array.isArray(d.globalUsers) ? d.globalUsers : [];
    var tenants = Array.isArray(d.tenants) ? d.tenants : [];
    var defTypes = Array.isArray(d.definedUserTypes) && d.definedUserTypes.length
      ? d.definedUserTypes
      : [
          { key: 'Admin. Gral.', label: 'Admin. Gral.', description: 'Superadministrador global' },
          { key: 'Administrador', label: 'Administrador', description: 'Administrador titular de sistema' },
          { key: 'Usuario', label: 'Usuario', description: 'Operador / cajero / vendedor' },
          { key: 'Usuario Fábrica', label: 'Usuario Fábrica', description: 'Proveedor mayorista' },
          { key: 'Profesional / Especialista', label: 'Profesional / Especialista', description: 'Médico / terapeuta' },
          { key: 'Socio / Cliente', label: 'Socio / Cliente', description: 'Cliente / socio web' }
        ];

    var projectCounts = {};
    var projectTenantSlug = {};
    var typeCounts = {};
    var activeCount = 0;
    var nonPaymentCount = 0;

    all.forEach(function (u) {
      var p = u.project || 'Sin Proyecto';
      projectCounts[p] = (projectCounts[p] || 0) + 1;
      if (u.tenantSlug) projectTenantSlug[p] = u.tenantSlug;
      var ut = u.userType || 'Usuario';
      typeCounts[ut] = (typeCounts[ut] || 0) + 1;
      if (u.status === 'active') activeCount++;
      if (u.status === 'suspended_nonpayment') nonPaymentCount++;
    });

    var projectNames = Object.keys(projectCounts).sort(function (a, b) {
      if (a.indexOf('MiniSistema') === 0 && b.indexOf('MiniSistema') !== 0) return -1;
      if (b.indexOf('MiniSistema') === 0 && a.indexOf('MiniSistema') !== 0) return 1;
      return a.localeCompare(b, 'es');
    });

    var filtered = getFilteredGlobalUsers();
    var pageSize = STATE_SA.usersPageSize || 10;
    var totalFiltered = filtered.length;
    var totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    var currentPage = Math.max(1, Math.min(totalPages, Number(STATE_SA.usersPage || 1)));
    STATE_SA.usersPage = currentPage;
    var startIdx = (currentPage - 1) * pageSize;
    var endIdx = Math.min(totalFiltered, startIdx + pageSize);
    var pageSlice = filtered.slice(startIdx, endIdx);

    var kpiHtml =
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:0.8rem;margin-bottom:1rem;">' +
        '<div class="ms-sa-card" style="padding:0.9rem 1.1rem;border-left:4px solid #112D3A;">' +
          '<div style="font-size:0.73rem;font-weight:800;text-transform:uppercase;opacity:0.75;">Proyectos / Sistemas</div>' +
          '<div style="font-size:1.65rem;font-weight:900;color:#112D3A;">' + projectNames.length + '</div>' +
          '<div style="font-size:0.74rem;opacity:0.75;">Desde el inicio de Antigravity</div>' +
        '</div>' +
        '<div class="ms-sa-card" style="padding:0.9rem 1.1rem;border-left:4px solid #56D7A1;">' +
          '<div style="font-size:0.73rem;font-weight:800;text-transform:uppercase;opacity:0.75;">Total Usuarios y Claves</div>' +
          '<div style="font-size:1.65rem;font-weight:900;color:#112D3A;">' + all.length + '</div>' +
          '<div style="font-size:0.74rem;opacity:0.75;">' + (totalFiltered > 0 ? 'Mostrando ' + (startIdx + 1) + '–' + endIdx + ' de ' + totalFiltered : 'Sin coincidencias') + '</div>' +
        '</div>' +
        '<div class="ms-sa-card" style="padding:0.9rem 1.1rem;border-left:4px solid #22c55e;">' +
          '<div style="font-size:0.73rem;font-weight:800;text-transform:uppercase;opacity:0.75;">Usuarios Habilitados</div>' +
          '<div style="font-size:1.65rem;font-weight:900;color:#15803d;">' + activeCount + '</div>' +
          '<div style="font-size:0.74rem;opacity:0.75;">Con acceso operativo activo</div>' +
        '</div>' +
        '<div class="ms-sa-card" style="padding:0.9rem 1.1rem;border-left:4px solid #f97316;">' +
          '<div style="font-size:0.73rem;font-weight:800;text-transform:uppercase;opacity:0.75;">Suspendidos (Falta Pago)</div>' +
          '<div style="font-size:1.65rem;font-weight:900;color:#c2410c;">' + nonPaymentCount + '</div>' +
          '<div style="font-size:0.74rem;opacity:0.75;">Deshabilitación transitoria</div>' +
        '</div>' +
      '</div>';

    var typePillsHtml =
      '<div class="ms-sa-card" style="padding:0.85rem 1rem;margin-bottom:1rem;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.55rem;">' +
          '<strong style="font-size:0.82rem;text-transform:uppercase;letter-spacing:0.03em;">🏷️ Tipos de Usuarios Definidos (Clic para filtrar)</strong>' +
          '<div style="display:flex;gap:0.5rem;flex-wrap:wrap;">' +
            '<button type="button" class="ms-sa-btn" id="ms-gu-open-new" style="padding:0.42rem 0.85rem;font-size:0.8rem;">➕ Nuevo Usuario (ABM)</button>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gu-toggle-all-pass" style="padding:0.42rem 0.85rem;font-size:0.8rem;">' +
              (STATE_SA.usersShowAllPasswords ? '🙈 Ocultar Contraseñas' : '👁️ Mostrar Contraseñas') +
            '</button>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--dark" id="ms-gu-export-csv" style="padding:0.42rem 0.85rem;font-size:0.8rem;">📥 Exportar Nómina CSV</button>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:0.45rem;">' +
          '<button type="button" data-gu-type-pill="ALL" style="cursor:pointer;padding:0.32rem 0.7rem;border-radius:999px;font-size:0.76rem;font-weight:800;border:2px solid ' +
            (STATE_SA.usersTypeFilter === 'ALL' ? '#112D3A' : 'transparent') +
            ';background:#e2e8f0;color:#0f172a;">Todos (' + all.length + ')</button>' +
          defTypes
            .map(function (t) {
              var cnt = typeCounts[t.key] || 0;
              var active = STATE_SA.usersTypeFilter === t.key;
              return (
                '<button type="button" data-gu-type-pill="' +
                esc(t.key) +
                '" title="' +
                esc(t.description || '') +
                '" style="cursor:pointer;padding:0.32rem 0.7rem;border-radius:999px;font-size:0.76rem;font-weight:800;' +
                getUserTypeBadgeStyle(t.key) +
                (active ? 'box-shadow:0 0 0 2px #112D3A;' : 'opacity:0.9;') +
                '">' +
                esc(t.label) +
                ' (' +
                cnt +
                ')</button>'
              );
            })
            .join('') +
        '</div>' +
      '</div>';

    var selectedProjSlug =
      STATE_SA.usersProjectFilter !== 'ALL'
        ? projectTenantSlug[STATE_SA.usersProjectFilter] || ''
        : '';
    var canBatchProject =
      STATE_SA.usersProjectFilter !== 'ALL' && selectedProjSlug !== 'minisistema';

    var filterBarHtml =
      '<div class="ms-sa-card" style="padding:0.85rem 1rem;margin-bottom:1rem;">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.65rem;align-items:end;">' +
          '<div>' +
            '<label class="ms-sa-label">🔎 Buscar por Proyecto, Usuario, Nombre o Clave</label>' +
            '<input class="ms-sa-input" id="ms-gu-search" value="' + esc(STATE_SA.usersSearch) + '" placeholder="Ej: danielg, Casa Nueva, Mate-Mática, Nova...">' +
          '</div>' +
          '<div>' +
            '<label class="ms-sa-label">📁 Filtrar por Proyecto / Sistema</label>' +
            '<select class="ms-sa-select" id="ms-gu-proj-filter">' +
              '<option value="ALL">Todos los Proyectos (' + projectNames.length + ')</option>' +
              projectNames
                .map(function (p) {
                  return (
                    '<option value="' +
                    esc(p) +
                    '" ' +
                    (STATE_SA.usersProjectFilter === p ? 'selected' : '') +
                    '>' +
                    esc(p) +
                    ' (' +
                    projectCounts[p] +
                    ')</option>'
                  );
                })
                .join('') +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="ms-sa-label">🚦 Filtrar por Estado</label>' +
            '<select class="ms-sa-select" id="ms-gu-status-filter">' +
              '<option value="ALL" ' + (STATE_SA.usersStatusFilter === 'ALL' ? 'selected' : '') + '>Todos los Estados</option>' +
              '<option value="active" ' + (STATE_SA.usersStatusFilter === 'active' ? 'selected' : '') + '>✅ Activos</option>' +
              '<option value="suspended_nonpayment" ' + (STATE_SA.usersStatusFilter === 'suspended_nonpayment' ? 'selected' : '') + '>⏸️ Suspendidos (Falta de Pago)</option>' +
              '<option value="disabled" ' + (STATE_SA.usersStatusFilter === 'disabled' ? 'selected' : '') + '>⛔ Deshabilitados</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
        (canBatchProject
          ? '<div style="margin-top:0.75rem;padding-top:0.7rem;border-top:1px dashed rgba(17,45,58,0.16);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">' +
              '<span style="font-size:0.8rem;font-weight:700;color:#112D3A;">Acción masiva sobre el proyecto seleccionado: <strong>' + esc(STATE_SA.usersProjectFilter) + '</strong></span>' +
              '<div style="display:flex;gap:0.45rem;flex-wrap:wrap;">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gu-batch-suspend" data-proj="' + esc(STATE_SA.usersProjectFilter) + '" data-slug="' + esc(selectedProjSlug) + '" style="padding:0.35rem 0.75rem;font-size:0.76rem;border-color:#ea580c;color:#9a3412;">⏸️ Suspender todo el proyecto (Falta de Pago)</button>' +
                '<button type="button" class="ms-sa-btn" id="ms-gu-batch-activate" data-proj="' + esc(STATE_SA.usersProjectFilter) + '" data-slug="' + esc(selectedProjSlug) + '" style="padding:0.35rem 0.75rem;font-size:0.76rem;">▶️ Rehabilitar todo el proyecto</button>' +
              '</div>' +
            '</div>'
          : '') +
      '</div>';

    var rowsHtml = pageSlice
      .map(function (u) {
        var hasRowOverride = Object.prototype.hasOwnProperty.call(STATE_SA.usersRevealedMap, u.id);
        var showPass = hasRowOverride
          ? Boolean(STATE_SA.usersRevealedMap[u.id])
          : Boolean(STATE_SA.usersShowAllPasswords);
        var isBaseDaniel = u.tenantSlug === 'minisistema' && String(u.username || '').toLowerCase() === 'danielg';
        var isSuspended = u.status === 'suspended_nonpayment' || u.status === 'disabled';

        return (
          '<tr style="' + (u.status === 'suspended_nonpayment' ? 'background:rgba(251,146,60,0.08);' : '') + '">' +
            '<td>' +
              '<div class="ms-sa-gu-proj-name" title="' + esc(u.project) + '">' + esc(u.project) + '</div>' +
              '<div class="ms-sa-gu-proj-meta">' +
                (u.projectUrl
                  ? '<a href="' + esc(u.projectUrl) + '" target="_blank" rel="noopener noreferrer" style="font-size:0.68rem;color:#0f766e;text-decoration:underline;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px;" title="' + esc(u.projectUrl) + '">' + esc(u.projectUrl.replace(/^https?:\/\//, '')) + ' ↗</a>'
                  : '') +
                (u.source === 'erp_tenant'
                  ? '<span style="font-size:0.62rem;font-weight:800;background:#dcfce7;color:#166534;padding:0.06rem 0.34rem;border-radius:4px;white-space:nowrap;" title="Sincronizado con Supabase">⚡ Supabase</span>'
                  : '') +
              '</div>' +
            '</td>' +
            '<td>' +
              '<button type="button" data-gu-edit="' + esc(u.id) + '" title="Abrir ficha y organigrama de módulos" style="border:none;background:transparent;padding:0;margin:0;text-align:left;cursor:pointer;font:inherit;font-size:0.8rem;font-weight:800;color:inherit;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;white-space:nowrap;">' + esc(u.name || '—') + '</button>' +
              (u.notes ? '<div style="font-size:0.68rem;opacity:0.74;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px;" title="' + esc(u.notes) + '">' + esc(u.notes) + '</div>' : '') +
            '</td>' +
            '<td>' +
              '<code style="font-weight:900;font-size:0.76rem;background:rgba(17,45,58,0.07);padding:0.12rem 0.38rem;border-radius:5px;color:#112D3A;white-space:nowrap;">' + esc(u.username) + '</code>' +
              (u.email && u.email !== u.username ? '<div style="font-size:0.68rem;opacity:0.78;margin-top:0.08rem;white-space:nowrap;">' + esc(u.email) + '</div>' : '') +
            '</td>' +
            '<td>' +
              '<div style="display:inline-flex;align-items:center;gap:0.22rem;flex-wrap:nowrap;">' +
                '<code data-gu-pass-code="' + esc(u.id) + '" data-gu-pass-raw="' + esc(u.password || '—') + '" style="font-weight:800;font-size:0.75rem;padding:0.12rem 0.38rem;border-radius:5px;white-space:nowrap;background:' +
                  (showPass ? '#ecfdf5' : '#f1f5f9') +
                  ';color:#064e3b;border:1px solid rgba(16,185,129,0.35);">' +
                  (showPass ? esc(u.password || '—') : '••••••••') +
                '</code>' +
                '<button type="button" data-gu-reveal="' + esc(u.id) + '" title="' + (showPass ? 'Ocultar contraseña' : 'Mostrar contraseña') + '" style="border:none;background:transparent;cursor:pointer;font-size:0.8rem;padding:0.1rem;line-height:1;">' + (showPass ? '🙈' : '👁️') + '</button>' +
                (u.password
                  ? '<button type="button" data-gu-copy="' + esc(u.password) + '" title="Copiar contraseña" style="border:none;background:transparent;cursor:pointer;font-size:0.78rem;padding:0.1rem;line-height:1;">📋</button>'
                  : '') +
              '</div>' +
            '</td>' +
            '<td>' +
              '<span style="display:inline-block;padding:0.15rem 0.46rem;border-radius:999px;font-size:0.7rem;font-weight:800;white-space:nowrap;' + getUserTypeBadgeStyle(u.userType) + '">' +
                esc(u.userType) +
              '</span>' +
            '</td>' +
            '<td>' + renderStatusBadgeHtml(u.status, u.suspendedReason) + '</td>' +
            '<td>' +
              '<div class="ms-sa-gu-actions">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-gu-act-btn" data-gu-edit="' + esc(u.id) + '" title="Abrir ficha de usuario">📋 Ficha</button>' +
                (!isBaseDaniel
                  ? isSuspended
                    ? '<button type="button" class="ms-sa-btn ms-sa-gu-act-btn" data-gu-status="' + esc(u.id) + '" data-next-status="active" title="Rehabilitar acceso">▶️ Habilitar</button>'
                    : '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-gu-act-btn" data-gu-status="' + esc(u.id) + '" data-next-status="suspended_nonpayment" style="border-color:#ea580c;color:#9a3412;" title="Suspender por falta de pago">⏸️ Falta Pago</button>'
                  : '') +
                (!isBaseDaniel
                  ? '<button type="button" class="ms-sa-btn ms-sa-btn--outline ms-sa-gu-act-btn" data-gu-del="' + esc(u.id) + '" style="border-color:#ef4444;color:#991b1b;" title="Eliminar usuario">🗑️ Eliminar</button>'
                  : '') +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    var pageNumsHtml = '';
    if (totalPages > 1) {
      var winStart = Math.max(1, currentPage - 2);
      var winEnd = Math.min(totalPages, winStart + 4);
      winStart = Math.max(1, winEnd - 4);
      for (var pIdx = winStart; pIdx <= winEnd; pIdx++) {
        var isCur = pIdx === currentPage;
        pageNumsHtml +=
          '<button type="button" data-gu-page="' + pIdx + '" style="cursor:pointer;min-width:30px;height:30px;padding:0 0.45rem;border-radius:7px;font-size:0.76rem;font-weight:800;border:1px solid ' +
          (isCur ? '#112D3A' : 'rgba(17,45,58,0.22)') +
          ';background:' +
          (isCur ? '#112D3A' : '#ffffff') +
          ';color:' +
          (isCur ? '#56D7A1' : '#112D3A') +
          ';">' +
          pIdx +
          '</button>';
      }
    }

    var paginationBarHtml =
      '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;margin-top:0.75rem;padding-top:0.65rem;border-top:1px solid rgba(17,45,58,0.12);font-size:0.78rem;">' +
        '<div style="color:#475569;font-weight:700;">' +
          (totalFiltered > 0
            ? 'Mostrando <strong>' + (startIdx + 1) + '–' + endIdx + '</strong> de <strong>' + totalFiltered + '</strong> usuarios · Página <strong>' + currentPage + '</strong> de <strong>' + totalPages + '</strong> (de 10 en 10)'
            : 'Mostrando 0 usuarios') +
        '</div>' +
        (totalPages > 1
          ? '<div style="display:flex;align-items:center;gap:0.32rem;flex-wrap:wrap;">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-gu-page="1" ' + (currentPage <= 1 ? 'disabled style="opacity:0.45;cursor:not-allowed;padding:0.28rem 0.55rem;font-size:0.75rem;"' : 'style="padding:0.28rem 0.55rem;font-size:0.75rem;"') + '>« Primera</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-gu-page="' + Math.max(1, currentPage - 1) + '" ' + (currentPage <= 1 ? 'disabled style="opacity:0.45;cursor:not-allowed;padding:0.28rem 0.6rem;font-size:0.75rem;"' : 'style="padding:0.28rem 0.6rem;font-size:0.75rem;"') + '>‹ Anterior</button>' +
              pageNumsHtml +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-gu-page="' + Math.min(totalPages, currentPage + 1) + '" ' + (currentPage >= totalPages ? 'disabled style="opacity:0.45;cursor:not-allowed;padding:0.28rem 0.6rem;font-size:0.75rem;"' : 'style="padding:0.28rem 0.6rem;font-size:0.75rem;"') + '>Siguiente ›</button>' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" data-gu-page="' + totalPages + '" ' + (currentPage >= totalPages ? 'disabled style="opacity:0.45;cursor:not-allowed;padding:0.28rem 0.55rem;font-size:0.75rem;"' : 'style="padding:0.28rem 0.55rem;font-size:0.75rem;"') + '>Última »</button>' +
            '</div>'
          : '') +
      '</div>';

    var tableCardHtml =
      '<div class="ms-sa-card" style="overflow-x:auto;padding:0.65rem 0.75rem;">' +
        '<table class="ms-sa-table ms-sa-gu-table" data-excel-table-key="sa-global-users" style="min-width:960px;">' +
          '<thead>' +
            '<tr>' +
              '<th>Proyecto / Sistema</th>' +
              '<th>Nombre / Ref.</th>' +
              '<th>Usuario</th>' +
              '<th>Contraseña</th>' +
              '<th>Tipo</th>' +
              '<th>Estado</th>' +
              '<th>Acciones</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' +
            (rowsHtml || '<tr><td colspan="7" style="text-align:center;padding:1.25rem;opacity:0.7;">No se encontraron usuarios con los filtros actuales.</td></tr>') +
          '</tbody>' +
        '</table>' +
        paginationBarHtml +
      '</div>';

    return kpiHtml + typePillsHtml + filterBarHtml + tableCardHtml;
  }

  function closeGlobalUserFichaModal() {
    var existing = document.getElementById('ms-sa-user-ficha-modal');
    if (existing) existing.remove();
    if (window.__MS_SA_USER_MODAL_ESC__) {
      document.removeEventListener('keydown', window.__MS_SA_USER_MODAL_ESC__);
      window.__MS_SA_USER_MODAL_ESC__ = null;
    }
    STATE_SA.usersFormOpen = false;
    STATE_SA.usersEditingItem = null;
  }

  function openGlobalUserFichaModal(ed) {
    closeGlobalUserFichaModal();
    STATE_SA.usersEditingItem = ed || null;
    STATE_SA.usersFormOpen = true;

    var d = STATE_SA.data || {};
    var all = Array.isArray(d.globalUsers) ? d.globalUsers : [];
    var defTypes = Array.isArray(d.definedUserTypes) ? d.definedUserTypes : [];
    var tenants = Array.isArray(d.tenants) ? d.tenants : [];

    var projectSet = {};
    all.forEach(function (u) {
      if (u && u.project) projectSet[u.project] = true;
    });
    var projectNames = Object.keys(projectSet).sort(function (a, b) {
      return a.localeCompare(b, 'es');
    });

    var edTargetMode = ed
      ? ed.tenantSlug
        ? 'erp:' + ed.tenantSlug
        : 'vault'
      : 'erp:minisistema';

    var tenantSelectOpts =
      tenants
        .map(function (t) {
          var val = 'erp:' + t.slug;
          return (
            '<option value="' +
            esc(val) +
            '" ' +
            (edTargetMode === val ? 'selected' : '') +
            '>⚡ Sistema ERP Activo: ' +
            esc(t.fantasy_name) +
            ' (' +
            esc(t.slug) +
            ')</option>'
          );
        })
        .join('') +
      '<option value="vault" ' +
      (edTargetMode === 'vault' ? 'selected' : '') +
      '>🗂️ Proyecto Externo / Otro Sistema Antigravity</option>';

    var datalistProjects = projectNames
      .map(function (p) {
        return '<option value="' + esc(p) + '"></option>';
      })
      .join('');

    var edInitialTenantSlug = edTargetMode.indexOf('erp:') === 0 ? edTargetMode.slice(4) : '';
    var edInitialTenant = edInitialTenantSlug
      ? tenants.find(function (t) { return t.slug === edInitialTenantSlug; }) || null
      : null;
    var isBaseDaniel = Boolean(
      ed &&
      edInitialTenantSlug === 'minisistema' &&
      String(ed.username || '').trim().toLowerCase() === 'danielg'
    );
    var edPermMap = buildInitialUserPermMap(
      edInitialTenant,
      ed && Array.isArray(ed.modules) ? ed.modules : null,
      !ed,
      isBaseDaniel
    );

    var initials = String((ed && (ed.name || ed.username)) || 'NU')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map(function (p) { return p.charAt(0).toUpperCase(); })
      .join('') || 'U';

    var modalTitle = ed
      ? 'Ficha de Usuario · ' + esc(ed.name || ed.username) + ' (@' + esc(ed.username) + ')'
      : '➕ Alta de Nuevo Usuario en Sistema / Proyecto';

    var modalSub = ed
      ? (ed.source === 'erp_tenant'
          ? '⚡ ' + esc(ed.project) + ' · Sincronizado con Supabase'
          : '🗂️ ' + esc(ed.project) + ' · Proyecto Externo')
      : 'Completá los datos del titular y tildá las fichas/módulos habilitados en el Organigrama.';

    var overlay = document.createElement('div');
    overlay.id = 'ms-sa-user-ficha-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', ed ? 'Ficha de usuario ' + (ed.username || '') : 'Nuevo usuario');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.62);backdrop-filter:blur(3px);' +
      'display:flex;align-items:center;justify-content:center;padding:1rem;box-sizing:border-box;';

    overlay.innerHTML =
      '<div data-ms-modal-panel style="width:100%;max-width:1100px;max-height:92vh;background:var(--bg-card,#ffffff);border-radius:16px;' +
        'box-shadow:0 24px 64px rgba(15,23,42,0.38);border:1.5px solid rgba(17,45,58,0.2);' +
        'display:flex;flex-direction:column;overflow:hidden;">' +
        // Sticky Header
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.85rem;padding:0.95rem 1.3rem;' +
          'background:linear-gradient(135deg,#112D3A 0%,#1a4254 100%);color:#ffffff;flex-shrink:0;">' +
          '<div style="display:flex;align-items:center;gap:0.8rem;min-width:0;">' +
            '<div style="width:42px;height:42px;border-radius:50%;background:rgba(86,215,161,0.2);border:2px solid #56D7A1;' +
              'color:#56D7A1;font-weight:900;font-size:0.95rem;display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
              esc(initials) +
            '</div>' +
            '<div style="min-width:0;">' +
              '<h3 style="margin:0;font-size:1.05rem;font-weight:900;color:#ffffff;line-height:1.25;">' + modalTitle + '</h3>' +
              '<div style="font-size:0.78rem;color:rgba(255,255,255,0.82);margin-top:0.15rem;">' + modalSub + '</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" id="ms-gu-modal-close-x" title="Cerrar (Esc)" ' +
            'style="width:36px;height:36px;border-radius:10px;border:1px solid rgba(255,255,255,0.28);' +
            'background:rgba(255,255,255,0.1);color:#ffffff;font-size:1.1rem;font-weight:800;cursor:pointer;flex-shrink:0;">✕</button>' +
        '</div>' +
        // Form wrapping scrollable body + sticky footer
        '<form id="ms-gu-abm-form" style="display:flex;flex-direction:column;min-height:0;flex:1;">' +
          '<input type="hidden" name="id" value="' + esc(ed ? ed.id : '') + '">' +
          '<div style="flex:1;overflow-y:auto;padding:1.15rem 1.3rem;display:grid;gap:1.05rem;background:var(--bg-body,#f8fafc);">' +
            // Card Datos del Usuario
            '<div class="ms-sa-card" style="padding:0.95rem 1.05rem;">' +
              '<div style="font-size:0.82rem;font-weight:900;text-transform:uppercase;letter-spacing:0.03em;margin-bottom:0.7rem;">👤 Datos de la Ficha y Acceso</div>' +
              '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:0.65rem;">' +
                '<div>' +
                  '<label class="ms-sa-label">Asociar a Sistema / Proyecto *</label>' +
                  '<select class="ms-sa-select" name="targetMode" id="ms-gu-target-mode"' + (isBaseDaniel ? ' disabled' : '') + '>' +
                    tenantSelectOpts +
                  '</select>' +
                  (isBaseDaniel ? '<input type="hidden" name="targetMode" value="erp:minisistema">' : '') +
                '</div>' +
                '<div id="ms-gu-vault-proj-wrap" style="' + (edTargetMode === 'vault' ? '' : 'display:none;') + '">' +
                  '<label class="ms-sa-label">Nombre del Proyecto *</label>' +
                  '<input class="ms-sa-input" name="project" list="ms-gu-projects-dl" value="' + esc(ed ? ed.project : '') + '" placeholder="Ej: Casa Nueva ERP, Mate-Mática, Nova...">' +
                  '<datalist id="ms-gu-projects-dl">' + datalistProjects + '</datalist>' +
                '</div>' +
                '<div id="ms-gu-vault-url-wrap" style="' + (edTargetMode === 'vault' ? '' : 'display:none;') + '">' +
                  '<label class="ms-sa-label">URL / Acceso del Proyecto</label>' +
                  '<input class="ms-sa-input" name="projectUrl" value="' + esc(ed ? ed.projectUrl : '') + '" placeholder="https://...">' +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Nombre y Apellido / Titular *</label>' +
                  '<input class="ms-sa-input" name="name" required value="' + esc(ed ? ed.name : '') + '" placeholder="Ej: Juan Pérez">' +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Usuario / Login (@usuario o Email) *</label>' +
                  '<input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="username" required' + (isBaseDaniel ? ' readonly' : '') + ' value="' + esc(ed ? ed.username : '') + '" placeholder="Ej: juanp">' +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Contraseña *</label>' +
                  '<div style="display:flex;gap:0.35rem;">' +
                    '<input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" type="text" name="password" id="ms-gu-pass-inp" required value="' + esc(ed ? ed.password : '') + '" placeholder="Clave de acceso">' +
                    '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gu-gen-pass" title="Generar clave segura" style="padding:0.4rem 0.65rem;">🎲</button>' +
                  '</div>' +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Tipo de Usuario Definido *</label>' +
                  '<select class="ms-sa-select" name="userType"' + (isBaseDaniel ? ' disabled' : '') + '>' +
                    defTypes
                      .map(function (t) {
                        return (
                          '<option value="' +
                          esc(t.key) +
                          '" ' +
                          (ed && ed.userType === t.key ? 'selected' : !ed && t.key === 'Usuario' ? 'selected' : '') +
                          '>' +
                          esc(t.label) +
                          '</option>'
                        );
                      })
                      .join('') +
                  '</select>' +
                  (isBaseDaniel ? '<input type="hidden" name="userType" value="Admin. Gral.">' : '') +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Estado de Acceso *</label>' +
                  '<select class="ms-sa-select" name="status"' + (isBaseDaniel ? ' disabled' : '') + '>' +
                    '<option value="active" ' + (!ed || ed.status === 'active' ? 'selected' : '') + '>✅ Activo (Habilitado)</option>' +
                    '<option value="suspended_nonpayment" ' + (ed && ed.status === 'suspended_nonpayment' ? 'selected' : '') + '>⏸️ Deshabilitado transitoriamente (Falta de Pago)</option>' +
                    '<option value="disabled" ' + (ed && ed.status === 'disabled' ? 'selected' : '') + '>⛔ Deshabilitado / Baja Lógica</option>' +
                  '</select>' +
                  (isBaseDaniel ? '<input type="hidden" name="status" value="active">' : '') +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">Correo Electrónico (Opcional)</label>' +
                  '<input type="email" class="ms-sa-input lowercase-input" data-lowercase="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="email" value="' + esc(ed && ed.email ? String(ed.email).toLowerCase() : '') + '" placeholder="correo@dominio.com">' +
                '</div>' +
                '<div>' +
                  '<label class="ms-sa-label">WhatsApp (Opcional)</label>' +
                  '<input class="ms-sa-input" name="whatsapp" value="' + esc(ed ? ed.whatsapp : '') + '" placeholder="+54 9 358...">' +
                '</div>' +
                '<div style="grid-column:1 / -1;">' +
                  '<label class="ms-sa-label">Observaciones / Detalle de Rol o Suspensión</label>' +
                  '<input class="ms-sa-input" name="notes" value="' + esc(ed ? ed.notes : '') + '" placeholder="Ej: Abono mensual vencido / Cajero turno mañana / Permisos especiales...">' +
                '</div>' +
              '</div>' +
            '</div>' +
            // Organigrama de Fichas / Módulos Asignados (CasaNuevaERP style)
            '<div id="ms-gu-perm-tree-wrap">' +
              (edTargetMode === 'vault'
                ? '<div style="border:1px dashed rgba(17,45,58,0.25);border-radius:12px;padding:0.9rem 1.05rem;background:#ffffff;color:#475569;font-size:0.82rem;">' +
                    '🗂️ Este usuario pertenece a un <strong>Proyecto Externo</strong> (fuera del núcleo ERP). Si lo asociás a un Sistema ERP Activo arriba, acá vas a poder tildar su <strong>Organigrama de Fichas y Módulos</strong>.' +
                  '</div>'
                : renderUserPermTreeHtml('ms-gu-perm-tree', edInitialTenant, edPermMap, {
                    isLockedPrimaryAdmin: isBaseDaniel
                  })) +
            '</div>' +
          '</div>' +
          // Sticky Footer
          '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;padding:0.85rem 1.3rem;' +
            'border-top:1px solid var(--border-subtle,#e2e8f0);background:var(--bg-card,#ffffff);flex-shrink:0;">' +
            '<div id="ms-gu-modal-msg" style="font-size:0.82rem;font-weight:700;color:#475569;"></div>' +
            '<div style="display:flex;gap:0.55rem;align-items:center;">' +
              '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gu-cancel-form">Cancelar</button>' +
              '<button type="submit" class="ms-sa-btn" id="ms-gu-submit-btn">💾 Guardar Ficha y Permisos</button>' +
            '</div>' +
          '</div>' +
        '</form>' +
      '</div>';

    document.body.appendChild(overlay);

    var closeX = overlay.querySelector('#ms-gu-modal-close-x');
    var cancelBtn = overlay.querySelector('#ms-gu-cancel-form');
    if (closeX) closeX.addEventListener('click', closeGlobalUserFichaModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeGlobalUserFichaModal);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closeGlobalUserFichaModal();
    });

    window.__MS_SA_USER_MODAL_ESC__ = function (ev) {
      if (ev.key === 'Escape') closeGlobalUserFichaModal();
    };
    document.addEventListener('keydown', window.__MS_SA_USER_MODAL_ESC__);

    var permTreeEl = overlay.querySelector('#ms-gu-perm-tree');
    if (permTreeEl) {
      bindUserPermTree(permTreeEl);
    }

    var targetModeSel = overlay.querySelector('#ms-gu-target-mode');
    if (targetModeSel) {
      targetModeSel.addEventListener('change', function () {
        var modeVal = String(targetModeSel.value || 'vault');
        var isVault = modeVal === 'vault';
        var w1 = overlay.querySelector('#ms-gu-vault-proj-wrap');
        var w2 = overlay.querySelector('#ms-gu-vault-url-wrap');
        if (w1) w1.style.display = isVault ? '' : 'none';
        if (w2) w2.style.display = isVault ? '' : 'none';
        var permWrap = overlay.querySelector('#ms-gu-perm-tree-wrap');
        if (permWrap) {
          if (isVault) {
            permWrap.innerHTML =
              '<div style="border:1px dashed rgba(17,45,58,0.25);border-radius:12px;padding:0.9rem 1.05rem;background:#ffffff;color:#475569;font-size:0.82rem;">' +
                '🗂️ Este usuario pertenece a un <strong>Proyecto Externo</strong> (fuera del núcleo ERP). Si lo asociás a un Sistema ERP Activo arriba, acá vas a poder tildar su <strong>Organigrama de Fichas y Módulos</strong>.' +
              '</div>';
          } else {
            var nextSlug = modeVal.indexOf('erp:') === 0 ? modeVal.slice(4) : '';
            var nextTenant = tenants.find(function (t) { return t.slug === nextSlug; }) || null;
            var sameAsEditingTenant = Boolean(ed && ed.tenantSlug === nextSlug);
            var nextMap = buildInitialUserPermMap(
              nextTenant,
              sameAsEditingTenant && Array.isArray(ed.modules) ? ed.modules : null,
              !sameAsEditingTenant,
              false
            );
            permWrap.innerHTML = renderUserPermTreeHtml('ms-gu-perm-tree', nextTenant, nextMap);
            bindUserPermTree(permWrap.querySelector('#ms-gu-perm-tree'));
          }
        }
      });
    }

    var genPassBtn = overlay.querySelector('#ms-gu-gen-pass');
    if (genPassBtn) {
      genPassBtn.addEventListener('click', function () {
        var inp = overlay.querySelector('#ms-gu-pass-inp');
        if (inp) inp.value = generateRandomPass();
      });
    }

    var abmForm = overlay.querySelector('#ms-gu-abm-form');
    if (abmForm) {
      abmForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        var submitBtn = overlay.querySelector('#ms-gu-submit-btn');
        var msgEl = overlay.querySelector('#ms-gu-modal-msg');
        var fd = new FormData(abmForm);
        var mode = String(fd.get('targetMode') || 'vault');
        var tenantSlug = mode.indexOf('erp:') === 0 ? mode.slice(4) : '';
        var currentPermTree = abmForm.querySelector('#ms-gu-perm-tree');
        var payload = {
          action: 'save_global_user',
          id: String(fd.get('id') || ''),
          tenantSlug: tenantSlug,
          project: String(fd.get('project') || ''),
          projectUrl: String(fd.get('projectUrl') || ''),
          name: String(fd.get('name') || ''),
          username: String(fd.get('username') || '').trim(),
          password: String(fd.get('password') || ''),
          userType: String(fd.get('userType') || 'Usuario'),
          status: String(fd.get('status') || 'active'),
          email: String(fd.get('email') || '').trim().toLowerCase(),
          whatsapp: String(fd.get('whatsapp') || ''),
          notes: String(fd.get('notes') || '')
        };
        if (tenantSlug && currentPermTree) {
          payload.modules = collectUserPermTreeKeys(currentPermTree);
        }
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = '⏳ Guardando...';
        }
        if (msgEl) {
          msgEl.style.color = '#475569';
          msgEl.textContent = 'Sincronizando ficha y permisos con Supabase...';
        }
        var res = await apiSuperAdmin('POST', payload);
        if (res && res.ok) {
          closeGlobalUserFichaModal();
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = '💾 Guardar Ficha y Permisos';
          }
          var errTxt = (res && res.message) || 'No se pudo guardar el usuario.';
          if (msgEl) {
            msgEl.style.color = '#b91c1c';
            msgEl.textContent = '❌ ' + errTxt;
          }
          showFeedback(errTxt, true);
        }
      });
    }
  }

  function bindUsersTabEvents(bodyEl) {
    var d = STATE_SA.data || {};
    var all = Array.isArray(d.globalUsers) ? d.globalUsers : [];

    var searchInp = bodyEl.querySelector('#ms-gu-search');
    if (searchInp) {
      searchInp.addEventListener('input', function () {
        var pos = searchInp.selectionStart || 0;
        STATE_SA.usersSearch = searchInp.value;
        STATE_SA.usersPage = 1;
        renderBody();
        var nextInp = document.getElementById('ms-gu-search');
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(pos, pos); } catch (_e) {}
        }
      });
    }

    var projSel = bodyEl.querySelector('#ms-gu-proj-filter');
    if (projSel) {
      projSel.addEventListener('change', function () {
        STATE_SA.usersProjectFilter = projSel.value;
        STATE_SA.usersPage = 1;
        renderBody();
      });
    }

    var stSel = bodyEl.querySelector('#ms-gu-status-filter');
    if (stSel) {
      stSel.addEventListener('change', function () {
        STATE_SA.usersStatusFilter = stSel.value;
        STATE_SA.usersPage = 1;
        renderBody();
      });
    }

    bodyEl.querySelectorAll('[data-gu-type-pill]').forEach(function (pill) {
      pill.addEventListener('click', function () {
        STATE_SA.usersTypeFilter = pill.getAttribute('data-gu-type-pill') || 'ALL';
        STATE_SA.usersPage = 1;
        renderBody();
      });
    });

    bodyEl.querySelectorAll('[data-gu-page]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        var nextP = Math.max(1, Math.round(Number(btn.getAttribute('data-gu-page') || 1)));
        if (nextP !== STATE_SA.usersPage) {
          STATE_SA.usersPage = nextP;
          renderBody();
        }
      });
    });

    var toggleAllPassBtn = bodyEl.querySelector('#ms-gu-toggle-all-pass');
    if (toggleAllPassBtn) {
      toggleAllPassBtn.addEventListener('click', function () {
        STATE_SA.usersShowAllPasswords = !STATE_SA.usersShowAllPasswords;
        STATE_SA.usersRevealedMap = {};
        renderBody();
      });
    }

    bodyEl.querySelectorAll('[data-gu-reveal]').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var id = btn.getAttribute('data-gu-reveal');
        var hasOverride = Object.prototype.hasOwnProperty.call(STATE_SA.usersRevealedMap, id);
        var currentlyShown = hasOverride
          ? Boolean(STATE_SA.usersRevealedMap[id])
          : Boolean(STATE_SA.usersShowAllPasswords);
        var nextShown = !currentlyShown;
        STATE_SA.usersRevealedMap[id] = nextShown;

        var codeEl = btn.parentElement ? btn.parentElement.querySelector('[data-gu-pass-code]') : null;
        if (codeEl) {
          var rawPass = codeEl.getAttribute('data-gu-pass-raw') || '—';
          codeEl.textContent = nextShown ? rawPass : '••••••••••';
          codeEl.style.background = nextShown ? '#ecfdf5' : '#f1f5f9';
        }
        btn.textContent = nextShown ? '🙈' : '👁️';
      });
    });

    bodyEl.querySelectorAll('[data-gu-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pw = btn.getAttribute('data-gu-copy') || '';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(pw).then(function () {
            showFeedback('📋 Contraseña copiada al portapapeles.', false);
          });
        }
      });
    });

    var exportBtn = bodyEl.querySelector('#ms-gu-export-csv');
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        var rows = getFilteredGlobalUsers();
        var header = ['Proyecto', 'URL', 'Nombre', 'Usuario', 'Email', 'Contrasena', 'TipoUsuario', 'Estado', 'Notas'];
        var lines = [header.join(';')];
        rows.forEach(function (u) {
          var vals = [
            u.project || '',
            u.projectUrl || '',
            u.name || '',
            u.username || '',
            u.email || '',
            u.password || '',
            u.userType || '',
            u.status === 'suspended_nonpayment' ? 'Suspendido Falta de Pago' : u.status === 'disabled' ? 'Deshabilitado' : 'Activo',
            u.notes || ''
          ].map(function (v) {
            return '"' + String(v).replace(/"/g, '""') + '"';
          });
          lines.push(vals.join(';'));
        });
        var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'minisistema_usuarios_proyectos.csv';
        a.click();
      });
    }

    var openNewBtn = bodyEl.querySelector('#ms-gu-open-new');
    if (openNewBtn) {
      openNewBtn.addEventListener('click', function () {
        openGlobalUserFichaModal(null);
      });
    }

    bodyEl.querySelectorAll('[data-gu-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-gu-edit');
        var found = all.find(function (x) { return x.id === id; });
        if (!found) return;
        openGlobalUserFichaModal(found);
      });
    });

    bodyEl.querySelectorAll('[data-gu-status]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-gu-status');
        var nextStatus = btn.getAttribute('data-next-status') || 'active';
        var found = all.find(function (x) { return x.id === id; });
        if (!found) return;
        var res = await apiSuperAdmin('POST', {
          action: 'toggle_global_user_status',
          id: found.id,
          tenantSlug: found.tenantSlug || '',
          username: found.username,
          status: nextStatus
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo cambiar el estado.', true);
        }
      });
    });

  function formatTrialHoursEquivalence(hsVal) {
    var h = Math.max(0, Math.round(Number(hsVal) || 0));
    if (!h) return 'Ingresá una cantidad de horas mayor a 0.';
    var days = Math.floor(h / 24);
    var rem = h % 24;
    if (days === 0) return '⏱️ Equivale a ' + h + (h === 1 ? ' hora' : ' horas') + ' de prueba operativa.';
    if (rem === 0) return '⏱️ Equivale a ' + days + (days === 1 ? ' día exacto' : ' días exactos') + ' (' + h + ' hs).';
    return '⏱️ Equivale a ' + days + (days === 1 ? ' día' : ' días') + ' y ' + rem + ' hs (' + h + ' hs totales).';
  }

  function openMiniSistemaDialog(opts) {
    opts = opts || {};
    var existing = document.getElementById('ms-sa-branded-dialog');
    if (existing) existing.remove();

    return new Promise(function (resolve) {
      var settled = false;
      var dlg = document.createElement('dialog');
      dlg.id = 'ms-sa-branded-dialog';
      dlg.setAttribute('aria-label', opts.title || 'MiniSistema');
      var dlgMaxW = opts.maxWidth || '480px';
      dlg.style.cssText =
        'padding:0;border:none;border-radius:18px;max-width:' + dlgMaxW + ';width:calc(100vw - 2rem);' +
        'background:#ffffff;color:#0f172a;box-shadow:0 28px 70px rgba(15,23,42,0.45);overflow:hidden;';

      if (!document.getElementById('ms-sa-branded-dialog-style')) {
        var st = document.createElement('style');
        st.id = 'ms-sa-branded-dialog-style';
        st.textContent =
          '#ms-sa-branded-dialog::backdrop{background:rgba(11,34,45,0.62);backdrop-filter:blur(4px);}' +
          '#ms-sa-branded-dialog[open]{animation:msSaDlgIn .16s cubic-bezier(.16,1,.3,1);}' +
          '@keyframes msSaDlgIn{from{opacity:0;transform:translateY(8px) scale(.98);}to{opacity:1;transform:translateY(0) scale(1);}}' +
          '.ms-sa-dlg-input:focus{outline:none;border-color:#0f766e!important;box-shadow:0 0 0 3px rgba(86,215,161,0.32)!important;}' +
          '.ms-sa-dlg-preset{border:1px solid #cbd5e1;background:#f8fafc;color:#112D3A;font-size:0.75rem;font-weight:800;padding:0.28rem 0.6rem;border-radius:999px;cursor:pointer;transition:all .14s ease;}' +
          '.ms-sa-dlg-preset:hover,.ms-sa-dlg-preset.is-active{background:#112D3A;color:#56D7A1;border-color:#112D3A;}';
        document.head.appendChild(st);
      }

      var isHoursPrompt = opts.mode === 'hours';
      var isEmailPrompt = opts.mode === 'email';
      var isDanger = Boolean(opts.danger);
      var badgeText = opts.badge || (isHoursPrompt ? 'PERÍODO DE PRUEBA' : isEmailPrompt ? 'MERCADO PAGO' : isDanger ? 'ATENCIÓN' : 'CONFIRMACIÓN');
      var badgeBg = isDanger ? '#fca5a5' : '#56D7A1';
      var badgeColor = isDanger ? '#7f1d1d' : '#112D3A';
      var defaultVal = opts.defaultValue !== undefined ? String(opts.defaultValue) : (isHoursPrompt ? '72' : '');
      var presets = [
        { hs: 24, lbl: '24 hs · 1d' },
        { hs: 48, lbl: '48 hs · 2d' },
        { hs: 72, lbl: '72 hs · 3d' },
        { hs: 168, lbl: '168 hs · 7d' },
        { hs: 360, lbl: '360 hs · 15d' }
      ];

      var presetsHtml = '';
      if (isHoursPrompt) {
        presetsHtml =
          '<div style="display:flex;flex-wrap:wrap;gap:0.4rem;margin-top:0.55rem;">' +
          presets
            .map(function (p) {
              var activeCls = Number(defaultVal) === p.hs ? ' is-active' : '';
              return (
                '<button type="button" class="ms-sa-dlg-preset' +
                activeCls +
                '" data-ms-dlg-preset="' +
                p.hs +
                '">' +
                esc(p.lbl) +
                '</button>'
              );
            })
            .join('') +
          '</div>';
      }

      var confirmBg = isDanger
        ? 'linear-gradient(135deg,#dc2626 0%,#b91c1c 100%)'
        : 'linear-gradient(135deg,#112D3A 0%,#0f766e 100%)';

      dlg.innerHTML =
        '<form method="dialog" id="ms-sa-dlg-form" style="margin:0;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.9rem 1.2rem;' +
            'background:linear-gradient(135deg,#0b222d 0%,#112D3A 55%,#164052 100%);border-bottom:2.5px solid ' +
            (isDanger ? '#ef4444' : '#56D7A1') +
            ';">' +
            '<div style="display:flex;align-items:center;gap:0.7rem;min-width:0;">' +
              '<img src="/sistema/assets/img/minisistema/logo-horizontal.png" alt="MiniSistema" ' +
                'style="height:28px;width:auto;object-fit:contain;display:block;flex-shrink:0;" ' +
                'onerror="this.src=\'/sistema/assets/img/minisistema/icon-192.png\';this.style.borderRadius=\'7px\';">' +
              '<span style="background:' +
                badgeBg +
                ';color:' +
                badgeColor +
                ';font-size:0.66rem;font-weight:900;letter-spacing:0.04em;padding:0.18rem 0.55rem;border-radius:999px;white-space:nowrap;">' +
                esc(badgeText) +
              '</span>' +
            '</div>' +
            '<button type="button" id="ms-sa-dlg-close" title="Cerrar (Esc)" ' +
              'style="width:30px;height:30px;border-radius:8px;border:1px solid rgba(255,255,255,0.22);' +
              'background:rgba(255,255,255,0.1);color:#ffffff;font-size:0.95rem;font-weight:800;cursor:pointer;flex-shrink:0;">✕</button>' +
          '</div>' +
          '<div style="padding:1.15rem 1.25rem;display:grid;gap:0.75rem;">' +
            (opts.title
              ? '<div style="font-size:1.02rem;font-weight:900;color:#112D3A;line-height:1.3;">' + esc(opts.title) + '</div>'
              : '') +
            '<div style="font-size:0.88rem;color:#334155;line-height:1.48;">' +
              (opts.messageHtml ? opts.messageHtml : esc(opts.message || '')) +
            '</div>' +
            (isHoursPrompt
              ? '<div>' +
                  '<div style="position:relative;display:flex;align-items:center;">' +
                    '<input type="number" id="ms-sa-dlg-input" class="ms-sa-dlg-input" min="1" max="8760" step="1" required value="' +
                      esc(defaultVal) +
                      '" style="width:100%;padding:0.68rem 3.8rem 0.68rem 0.9rem;border-radius:11px;border:1.8px solid #94a3b8;font-size:1.05rem;font-weight:800;color:#112D3A;background:#ffffff;box-sizing:border-box;">' +
                    '<span style="position:absolute;right:0.85rem;font-size:0.78rem;font-weight:800;color:#64748b;pointer-events:none;">horas</span>' +
                  '</div>' +
                  presetsHtml +
                  '<div id="ms-sa-dlg-eq" style="margin-top:0.5rem;font-size:0.78rem;font-weight:700;color:#0f766e;">' +
                    esc(formatTrialHoursEquivalence(defaultVal)) +
                  '</div>' +
                '</div>'
              : isEmailPrompt
                ? '<div>' +
                    '<label for="ms-sa-dlg-input" style="display:block;font-size:0.76rem;font-weight:800;color:#334155;margin-bottom:0.35rem;">' +
                      esc(opts.inputLabel || 'Email del cliente (pagador Mercado Pago)') +
                    '</label>' +
                    '<input type="email" id="ms-sa-dlg-input" class="ms-sa-dlg-input lowercase-input" data-lowercase="true" autocapitalize="off" autocorrect="off" spellcheck="false" required value="' +
                      esc(String(defaultVal || '').trim().toLowerCase()) +
                      '" placeholder="' +
                      esc(opts.placeholder || 'cliente@correo.com') +
                      '" style="width:100%;padding:0.68rem 0.9rem;border-radius:11px;border:1.8px solid #94a3b8;font-size:0.95rem;font-weight:700;color:#112D3A;background:#ffffff;box-sizing:border-box;text-transform:none;">' +
                  '</div>'
                : '') +
          '</div>' +
          '<div style="display:flex;justify-content:flex-end;align-items:center;gap:0.55rem;padding:0.85rem 1.25rem;background:#f8fafc;border-top:1px solid #e2e8f0;">' +
            (opts.hideCancel
              ? ''
              : '<button type="button" id="ms-sa-dlg-cancel" class="ms-sa-btn ms-sa-btn--outline" ' +
                  'style="padding:0.5rem 1.05rem;font-size:0.83rem;border-radius:999px;">' +
                  esc(opts.cancelLabel || 'Cancelar') +
                '</button>') +
            '<button type="submit" id="ms-sa-dlg-ok" class="ms-sa-btn" ' +
              'style="padding:0.5rem 1.2rem;font-size:0.83rem;font-weight:800;border-radius:999px;border:none;background:' +
              confirmBg +
              ';color:#ffffff;cursor:pointer;box-shadow:0 4px 12px rgba(17,45,58,0.22);">' +
              esc(opts.confirmLabel || 'Aceptar') +
            '</button>' +
          '</div>' +
        '</form>';

      function finish(result) {
        if (settled) return;
        settled = true;
        try {
          if (dlg.open && typeof dlg.close === 'function') dlg.close();
        } catch (_e) {}
        dlg.remove();
        resolve(result);
      }

      document.body.appendChild(dlg);
      if (typeof dlg.showModal === 'function') {
        dlg.showModal();
      } else {
        dlg.setAttribute('open', 'open');
      }

      dlg.querySelectorAll('[data-copy-url]').forEach(function (btnCopy) {
        btnCopy.addEventListener('click', async function () {
          var txt = btnCopy.getAttribute('data-copy-url') || '';
          if (!txt) return;
          var copied = false;
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(txt);
              copied = true;
            }
          } catch (_e) {}
          if (!copied) {
            try {
              var ta = document.createElement('textarea');
              ta.value = txt;
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              document.body.removeChild(ta);
              copied = true;
            } catch (_e2) {}
          }
          var prevTxt = btnCopy.textContent;
          btnCopy.textContent = copied ? '✓ Copiado' : 'Error';
          setTimeout(function () {
            btnCopy.textContent = prevTxt;
          }, 1500);
        });
      });

      var inp = dlg.querySelector('#ms-sa-dlg-input');
      var eqEl = dlg.querySelector('#ms-sa-dlg-eq');
      var presetBtns = dlg.querySelectorAll('[data-ms-dlg-preset]');

      function syncHourUi(val) {
        if (eqEl) eqEl.textContent = formatTrialHoursEquivalence(val);
        var num = Math.round(Number(val) || 0);
        presetBtns.forEach(function (b) {
          b.classList.toggle('is-active', Number(b.getAttribute('data-ms-dlg-preset')) === num);
        });
      }

      if (inp) {
        if (isHoursPrompt) {
          inp.addEventListener('input', function () {
            syncHourUi(inp.value);
          });
          presetBtns.forEach(function (b) {
            b.addEventListener('click', function () {
              inp.value = b.getAttribute('data-ms-dlg-preset') || '72';
              syncHourUi(inp.value);
              inp.focus();
              try { inp.select(); } catch (_e) {}
            });
          });
        } else if (isEmailPrompt) {
          inp.addEventListener('input', function () {
            var pos = inp.selectionStart;
            var low = String(inp.value || '').toLowerCase();
            if (inp.value !== low) {
              inp.value = low;
              try { inp.setSelectionRange(pos, pos); } catch (_e) {}
            }
          });
        }
        setTimeout(function () {
          inp.focus();
          try { inp.select(); } catch (_e) {}
        }, 20);
      } else {
        var okBtn = dlg.querySelector('#ms-sa-dlg-ok');
        if (okBtn) setTimeout(function () { okBtn.focus(); }, 20);
      }

      var closeBtnDlg = dlg.querySelector('#ms-sa-dlg-close');
      if (closeBtnDlg) {
        closeBtnDlg.addEventListener('click', function () {
          finish(isHoursPrompt || isEmailPrompt ? null : false);
        });
      }
      var cancelBtnDlg = dlg.querySelector('#ms-sa-dlg-cancel');
      if (cancelBtnDlg) {
        cancelBtnDlg.addEventListener('click', function () {
          finish(isHoursPrompt || isEmailPrompt ? null : false);
        });
      }
      dlg.addEventListener('cancel', function (ev) {
        ev.preventDefault();
        finish(isHoursPrompt || isEmailPrompt ? null : false);
      });
      dlg.addEventListener('click', function (ev) {
        if (ev.target === dlg) {
          finish(isHoursPrompt || isEmailPrompt ? null : false);
        }
      });
      dlg.querySelector('#ms-sa-dlg-form').addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (isHoursPrompt) {
          var v = inp ? String(inp.value || '').trim() : '';
          var n = Math.round(Number(v));
          if (!n || n < 1) {
            if (inp) inp.focus();
            return;
          }
          finish(String(n));
        } else if (isEmailPrompt) {
          var em = inp ? String(inp.value || '').trim().toLowerCase() : '';
          if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
            if (inp) inp.focus();
            return;
          }
          finish(em);
        } else {
          finish(true);
        }
      });
    });
  }

  function closeGlobalUserDeleteConfirmModal() {
    var existing = document.getElementById('ms-sa-user-delete-modal');
    if (existing) existing.remove();
    if (window.__MS_SA_USER_DEL_MODAL_ESC__) {
      document.removeEventListener('keydown', window.__MS_SA_USER_DEL_MODAL_ESC__);
      window.__MS_SA_USER_DEL_MODAL_ESC__ = null;
    }
  }

  function openGlobalUserDeleteConfirmModal(found) {
    if (!found) return;
    closeGlobalUserDeleteConfirmModal();

    var overlay = document.createElement('div');
    overlay.id = 'ms-sa-user-delete-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Confirmar eliminación de usuario');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:10050;background:rgba(15,23,42,0.65);backdrop-filter:blur(3px);' +
      'display:flex;align-items:center;justify-content:center;padding:1rem;box-sizing:border-box;';

    overlay.innerHTML =
      '<div data-ms-del-panel style="width:100%;max-width:460px;background:var(--bg-card,#ffffff);border-radius:16px;' +
        'box-shadow:0 24px 64px rgba(15,23,42,0.42);border:1.5px solid rgba(239,68,68,0.35);overflow:hidden;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.9rem 1.15rem;' +
          'background:linear-gradient(135deg,#0b222d 0%,#112D3A 55%,#7f1d1d 100%);border-bottom:2.5px solid #ef4444;color:#ffffff;">' +
          '<div style="display:flex;align-items:center;gap:0.7rem;">' +
            '<img src="/sistema/assets/img/minisistema/logo-horizontal.png" alt="MiniSistema" style="height:26px;width:auto;object-fit:contain;display:block;flex-shrink:0;">' +
            '<div>' +
              '<h3 style="margin:0;font-size:0.95rem;font-weight:900;color:#ffffff;">¿Realmente deseás eliminar este usuario?</h3>' +
              '<div style="font-size:0.73rem;color:rgba(255,255,255,0.85);margin-top:0.1rem;">Esta acción quitará el acceso de forma definitiva.</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" id="ms-gu-del-close-x" title="Cerrar (Esc)" ' +
            'style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,0.28);' +
            'background:rgba(255,255,255,0.12);color:#ffffff;font-size:1rem;font-weight:800;cursor:pointer;">✕</button>' +
        '</div>' +
        '<div style="padding:1rem 1.15rem;display:grid;gap:0.75rem;">' +
          '<div style="padding:0.75rem 0.9rem;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;font-size:0.84rem;display:grid;gap:0.28rem;">' +
            '<div><strong>Titular:</strong> ' + esc(found.name || '—') + '</div>' +
            '<div><strong>Usuario / Login:</strong> <code style="font-weight:900;background:rgba(127,29,29,0.1);padding:0.08rem 0.35rem;border-radius:5px;">' + esc(found.username || '—') + '</code></div>' +
            '<div><strong>Proyecto / Sistema:</strong> ' + esc(found.project || '—') + '</div>' +
          '</div>' +
          '<div style="font-size:0.78rem;color:#475569;line-height:1.4;">' +
            'Si solo querés bloquear el ingreso temporalmente sin borrar la ficha, podés usar <strong>⏸️ Falta Pago</strong> en lugar de eliminar.' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:0.55rem;padding:0.8rem 1.15rem;background:rgba(15,23,42,0.03);border-top:1px solid rgba(15,23,42,0.08);">' +
          '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-gu-del-cancel" style="padding:0.45rem 0.95rem;font-size:0.8rem;">Cancelar</button>' +
          '<button type="button" class="ms-sa-btn" id="ms-gu-del-confirm" style="padding:0.45rem 1rem;font-size:0.8rem;background:#dc2626;color:#ffffff;">🗑️ Sí, eliminar usuario</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);

    var closeBtn = overlay.querySelector('#ms-gu-del-close-x');
    var cancelBtn = overlay.querySelector('#ms-gu-del-cancel');
    var confirmBtn = overlay.querySelector('#ms-gu-del-confirm');

    window.__MS_SA_USER_DEL_MODAL_ESC__ = function (ev) {
      if (ev.key === 'Escape') closeGlobalUserDeleteConfirmModal();
    };
    document.addEventListener('keydown', window.__MS_SA_USER_DEL_MODAL_ESC__);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closeGlobalUserDeleteConfirmModal();
    });
    if (closeBtn) closeBtn.addEventListener('click', closeGlobalUserDeleteConfirmModal);
    if (cancelBtn) {
      cancelBtn.addEventListener('click', closeGlobalUserDeleteConfirmModal);
      cancelBtn.focus();
    }

    if (confirmBtn) {
      confirmBtn.addEventListener('click', async function () {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '⏳ Eliminando...';
        if (cancelBtn) cancelBtn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'delete_global_user',
          id: found.id,
          tenantSlug: found.tenantSlug || '',
          username: found.username
        });
        closeGlobalUserDeleteConfirmModal();
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo eliminar el usuario.', true);
        }
      });
    }
  }

    bodyEl.querySelectorAll('[data-gu-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-gu-del');
        var found = all.find(function (x) { return x.id === id; });
        if (!found) return;
        openGlobalUserDeleteConfirmModal(found);
      });
    });

    var batchSusp = bodyEl.querySelector('#ms-gu-batch-suspend');
    if (batchSusp) {
      batchSusp.addEventListener('click', async function () {
        var proj = batchSusp.getAttribute('data-proj') || '';
        var slug = batchSusp.getAttribute('data-slug') || '';
        var okSusp = await openMiniSistemaDialog({
          badge: 'SUSPENSIÓN TEMPORAL',
          title: 'Suspender acceso por falta de pago',
          message: '¿Suspender transitoriamente por falta de pago a todos los usuarios de "' + proj + '"?',
          confirmLabel: '⏸️ Suspender Usuarios',
          danger: true
        });
        if (!okSusp) return;
        var res = await apiSuperAdmin('POST', {
          action: 'toggle_project_nonpayment',
          project: proj,
          tenantSlug: slug,
          suspend: true
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo suspender el proyecto.', true);
        }
      });
    }

    var batchAct = bodyEl.querySelector('#ms-gu-batch-activate');
    if (batchAct) {
      batchAct.addEventListener('click', async function () {
        var proj = batchAct.getAttribute('data-proj') || '';
        var slug = batchAct.getAttribute('data-slug') || '';
        var res = await apiSuperAdmin('POST', {
          action: 'toggle_project_nonpayment',
          project: proj,
          tenantSlug: slug,
          suspend: false
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo rehabilitar el proyecto.', true);
        }
      });
    }
  }

  // =========================================================================
  // RENDERIZADO Y EVENTOS INTERACTIVOS
  // =========================================================================
  function captureDraftFormFromDom(bodyEl) {
    var form = bodyEl ? bodyEl.querySelector('#ms-sa-unified-form') : null;
    if (!form) return;
    var fd = new FormData(form);
    var fields = [
      'slug',
      'fantasyName',
      'businessName',
      'cuit',
      'contactName',
      'payerEmail',
      'whatsappDigits',
      'localidad',
      'customDomain',
      'primaryHex',
      'accentHex',
      'logo1x1Url',
      'logoHorizontalUrl',
      'notas',
      'demoUsername',
      'demoPassword',
      'adminUsername',
      'adminPassword',
      'adminName'
    ];
    fields.forEach(function (f) {
      if (fd.has(f)) {
        STATE_SA.draftForm[f] = String(fd.get(f) || '');
      }
    });
    if (fd.has('validDays')) {
      STATE_SA.draftForm.validDays = Math.max(1, Number(fd.get('validDays') || 15));
    }
    if (fd.has('trialHours')) {
      STATE_SA.draftForm.trialHours = Math.max(1, Number(fd.get('trialHours') || 72));
    }
  }

  function buildQuotePayloadFromState(targetStatus, histAction) {
    var qCalc = computeTreeQuote();
    var df = STATE_SA.draftForm;
    var fantasy = String(df.fantasyName || '').trim() || 'Cliente en Cotización';
    var slugClean = sanitizeSlugLocal(df.slug || fantasy) || 'comercio';
    var modDiscOnly = {};
    (STATE_SA.data.commercialModules || []).forEach(function (m) {
      var v = Number(STATE_SA.quoteDiscountsByMod[m.key] || 0);
      if (v > 0) modDiscOnly[m.key] = v;
    });
    var subSnap = {};
    Object.keys(STATE_SA.submodulePrices).forEach(function (sk) {
      subSnap[sk] = Number(STATE_SA.submodulePrices[sk] || 0);
    });

    var linkedCliSel =
      STATE_SA.quoteClientId && STATE_SA.quoteClientId !== '__NEW__'
        ? (STATE_SA.clientesCache || []).find(function (c) { return c && String(c.id) === String(STATE_SA.quoteClientId); })
        : null;

    return {
      id: STATE_SA.editingQuoteId || '',
      estado: targetStatus || STATE_SA.editingQuoteEstado || 'ENVIADO',
      histAction: histAction || undefined,
      linkedClientId: linkedCliSel ? Number(linkedCliSel.id || 0) : 0,
      linkedClientCodigo: linkedCliSel ? Number(linkedCliSel.codigo || 0) : 0,
      slug: slugClean,
      fantasyName: fantasy,
      businessName: String(df.businessName || fantasy).trim(),
      cuit: String(df.cuit || '').trim(),
      contactName: String(df.contactName || '').trim(),
      payerEmail: String(df.payerEmail || '').trim().toLowerCase(),
      whatsappDigits: String(df.whatsappDigits || '').trim(),
      localidad: String(df.localidad || 'RÍO CUARTO').trim(),
      optionType: STATE_SA.newOptionType,
      customDomain: String(df.customDomain || '').trim(),
      actividadNegocio: STATE_SA.newActividadNegocio || 'comercial',
      primaryHex: df.primaryHex || '#112D3A',
      accentHex: df.accentHex || '#56D7A1',
      logo1x1Url: STATE_SA.newLogo1x1Data || df.logo1x1Url || '',
      logoHorizontalUrl: STATE_SA.newLogoHorizData || df.logoHorizontalUrl || '',
      selectedModuleKeys: qCalc.selectedModuleKeys,
      selectedSubmoduleKeys: qCalc.selectedSubmoduleKeys,
      optionBasePrice: qCalc.optionRaw,
      optionDiscountPct: qCalc.optionDiscPct,
      maxUsers: qCalc.maxUsers,
      userUnitPriceArs: qCalc.userUnitPrice,
      usersDiscountPct: qCalc.usersDiscPct,
      usersNet: qCalc.usersNet,
      cajasCount: STATE_SA.selectedSubmodules['facturacion:caja'] ? qCalc.cajasCount : 0,
      cajaUnitPriceArs: qCalc.cajaUnitPrice,
      moduleDiscountsPct: modDiscOnly,
      submodulePricesSnapshot: subSnap,
      globalDiscountType: STATE_SA.quoteGlobalType || 'none',
      globalDiscountPct: Number(STATE_SA.quoteGlobalPct || 0),
      globalDiscountFixed: Number(STATE_SA.quoteGlobalFixed || 0),
      temporaryMonths: Number(STATE_SA.quoteTempMonths || 3),
      validDays: Number(df.validDays || 15),
      trialHours: Math.max(1, Math.round(Number(df.trialHours || 72))),
      demoUsername:
        String(df.demoUsername || '').trim() ||
        'demo_' + slugClean.slice(0, 12),
      demoPassword: String(df.demoPassword || 'Demo2026').trim() || 'Demo2026',
      adminUsername: String(df.adminUsername || '').trim(),
      adminPassword: String(df.adminPassword || '').trim(),
      adminName: String(df.adminName || '').trim(),
      notas: String(df.notas || '').trim(),
      linkedTenantSlug: df.linkedTenantSlug || null
    };
  }

  function bindSharedTrialActionButtons(bodyEl) {
    bodyEl.querySelectorAll('[data-extend-trial]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-extend-trial');
        var rawHs = await openMiniSistemaDialog({
          mode: 'hours',
          badge: 'EXTENDER PRUEBA',
          title: 'Extender Período de Prueba',
          message: '¿Cuántas horas adicionales querés extender el período de prueba para "' + slug + '"?',
          defaultValue: '72',
          confirmLabel: '⏱️ Extender Horas'
        });
        if (rawHs === null) return;
        var hs = Math.round(Number(rawHs));
        if (!hs || hs < 1) {
          showFeedback('Ingresá una cantidad de horas válida (ej: 24, 48, 72).', true);
          return;
        }
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'extend_tenant_trial',
          slug: slug,
          addHours: hs
        });
        btn.disabled = false;
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo extender la prueba.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-confirm-trial-plan]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-confirm-trial-plan');
        var okPlan = await openMiniSistemaDialog({
          badge: 'ALTA DEFINITIVA',
          title: 'Confirmar Plan Definitivo',
          message:
            '¿Confirmar la habilitación del Plan Definitivo para "' +
            slug +
            '"? Se conservarán todos sus datos y usuarios y se generará el enlace de suscripción en Mercado Pago.',
          confirmLabel: '✅ Confirmar Plan'
        });
        if (!okPlan) {
          return;
        }
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'confirm_tenant_plan',
          slug: slug
        });
        btn.disabled = false;
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo confirmar el plan.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-cancel-trial]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-cancel-trial');
        var okCancel = await openMiniSistemaDialog({
          badge: 'BAJA DE DEMO',
          title: 'Dar de baja sistema en prueba',
          message:
            '¿Dar de baja ahora el sistema demo "' +
            slug +
            '"? Se deshabilitará el acceso de prueba.',
          confirmLabel: '🛑 Dar de Baja Demo',
          danger: true
        });
        if (!okCancel) {
          return;
        }
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'cancel_tenant_trial',
          slug: slug
        });
        btn.disabled = false;
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo dar de baja la demo.', true);
        }
      });
    });
  }

  function bindQuotesTrackingEvents(bodyEl) {
    var d = STATE_SA.data || {};
    var qSearchInp = bodyEl.querySelector('#ms-q-track-search');
    if (qSearchInp) {
      qSearchInp.addEventListener('input', function () {
        var pos = qSearchInp.selectionStart || 0;
        STATE_SA.quotesSearch = qSearchInp.value;
        renderBody();
        var nextInp = document.getElementById('ms-q-track-search');
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(pos, pos); } catch (_e) {}
        }
      });
    }

    var qFilterSel = bodyEl.querySelector('#ms-q-track-filter');
    if (qFilterSel) {
      qFilterSel.addEventListener('change', function () {
        STATE_SA.quotesStatusFilter = qFilterSel.value;
        renderBody();
      });
    }

    var newBlankBtn = bodyEl.querySelector('#ms-q-new-blank-btn');
    if (newBlankBtn) {
      newBlankBtn.addEventListener('click', function () {
        resetNewConfiguratorBlank();
        STATE_SA.quotesSubMode = 'editor';
        renderBody();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    bodyEl.querySelectorAll('[data-quote-status-sel]').forEach(function (sel) {
      sel.addEventListener('change', async function () {
        var id = sel.getAttribute('data-quote-status-sel');
        var res = await apiSuperAdmin('POST', {
          action: 'update_quote_status',
          id: id,
          estado: sel.value
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'Error actualizando estado.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-q-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-q-edit');
        var found = (d.quotes || []).find(function (x) { return x.id === id; });
        if (!found) return;
        loadQuoteIntoConfigurator(found);
        STATE_SA.quotesSubMode = 'editor';
        renderBody();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    bodyEl.querySelectorAll('[data-q-go-enable]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-q-go-enable');
        var found = (d.quotes || []).find(function (x) { return x.id === id; });
        if (!found) return;
        await ensureSaClientesLoaded(false);
        STATE_SA.enableQuoteId = found.id;
        loadQuoteIntoConfigurator(found);
        var autoMatch = findMatchingSaClientForQuote(found);
        STATE_SA.enableClientId = autoMatch ? String(autoMatch.id) : '__AUTO__';
        openSuperAdminView('new');
      });
    });

    bodyEl.querySelectorAll('[data-q-pdf]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-q-pdf');
        var found = (d.quotes || []).find(function (x) { return x.id === id; });
        if (found) openQuotePdfWindow(found);
      });
    });

    bodyEl.querySelectorAll('[data-q-start-demo]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-q-start-demo');
        var found = (d.quotes || []).find(function (x) { return x.id === id; });
        if (!found) return;
        var askHs = await openMiniSistemaDialog({
          mode: 'hours',
          badge: 'PERÍODO DE PRUEBA',
          title: 'Habilitar Período de Prueba',
          message: 'Confirmá la cantidad de horas del período de prueba para "' + found.fantasyName + '":',
          defaultValue: String(found.trialHours || 72),
          confirmLabel: '🧪 Habilitar Prueba'
        });
        if (askHs === null) return;
        var hs = Math.max(1, Math.round(Number(askHs) || 72));
        loadQuoteIntoConfigurator(found);
        STATE_SA.draftForm.trialHours = hs;
        await executeProvisionFromConfigurator(bodyEl, true);
      });
    });

    bodyEl.querySelectorAll('[data-q-del]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-q-del');
        var found = (d.quotes || []).find(function (x) { return x.id === id; });
        if (!found) return;
        var okDelQ = await openMiniSistemaDialog({
          badge: 'ELIMINAR PRESUPUESTO',
          title: '¿Eliminar presupuesto guardado?',
          message: '¿Eliminar el presupuesto ' + found.numero + ' (' + found.fantasyName + ')?',
          confirmLabel: '🗑️ Eliminar Presupuesto',
          danger: true
        });
        if (!okDelQ) return;
        var res = await apiSuperAdmin('POST', { action: 'delete_quote', id: id });
        if (res && res.ok) {
          if (STATE_SA.editingQuoteId === id) resetNewConfiguratorBlank();
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        }
      });
    });

    bindSharedTrialActionButtons(bodyEl);
  }

  function bindUnifiedNewTabEvents(bodyEl) {
    var d = STATE_SA.data || {};
    var mods = d.commercialModules || [];

    var backListBtn = bodyEl.querySelector('#ms-q-back-to-list');
    if (backListBtn) {
      backListBtn.addEventListener('click', function () {
        STATE_SA.quotesSubMode = 'list';
        renderBody();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    var resetBlankBtn = bodyEl.querySelector('#ms-q-reset-blank');
    if (resetBlankBtn) {
      resetBlankBtn.addEventListener('click', function () {
        resetNewConfiguratorBlank();
        renderBody();
      });
    }

    // Sincronizar estado visual indeterminado inicial en checkboxes de módulos padres
    function syncIndeterminateAndDomTotals() {
      var cfgObj = d.pricingConfig || (d.pricingConfig = {});
      var maxUsersInp = bodyEl.querySelector('#ms-cfg-max-users');
      var usersDiscInp = bodyEl.querySelector('[data-q-users-disc]');
      var cajasCountInp = bodyEl.querySelector('#ms-cfg-cajas-count');
      if (maxUsersInp) {
        STATE_SA.newMaxUsers = Math.max(1, Math.min(500, Math.round(Number(maxUsersInp.value || 1))));
      }
      if (usersDiscInp) {
        STATE_SA.quoteDiscountsByMod.__users = Math.min(100, Math.max(0, Number(usersDiscInp.value || 0)));
      }
      if (cajasCountInp) {
        STATE_SA.newCajasCount = Math.max(1, Math.min(20, Math.round(Number(cajasCountInp.value || 1))));
      }

      bodyEl.querySelectorAll('[data-q-opt-disc]').forEach(function (inp) {
        var n = inp.getAttribute('data-q-opt-disc');
        STATE_SA.quoteDiscountsByMod['__opt' + n] = Math.min(100, Math.max(0, Number(inp.value || 0)));
      });

      var gTypeEl = bodyEl.querySelector('#ms-q-gtype');
      if (gTypeEl) STATE_SA.quoteGlobalType = gTypeEl.value;
      var gPctEl = bodyEl.querySelector('#ms-q-gpct');
      var gFixEl = bodyEl.querySelector('#ms-q-gfixed');
      var gMonEl = bodyEl.querySelector('#ms-q-gmonths');
      if (gPctEl) {
        gPctEl.disabled = STATE_SA.quoteGlobalType === 'none';
        STATE_SA.quoteGlobalPct =
          STATE_SA.quoteGlobalType === 'none' ? 0 : Math.min(100, Math.max(0, Number(gPctEl.value || 0)));
      }
      if (gFixEl) {
        gFixEl.disabled = STATE_SA.quoteGlobalType === 'none';
        STATE_SA.quoteGlobalFixed =
          STATE_SA.quoteGlobalType === 'none' ? 0 : Math.max(0, Math.round(Number(gFixEl.value || 0)));
      }
      if (gMonEl) {
        gMonEl.disabled = STATE_SA.quoteGlobalType !== 'temporary';
        STATE_SA.quoteTempMonths = Math.max(1, Number(gMonEl.value || 3));
      }

      var quote = computeTreeQuote();

      var opt1Net = Math.round(Number(cfgObj.option_1_base || 0) * (1 - Number(STATE_SA.quoteDiscountsByMod['__opt1'] || 0) / 100));
      var opt2Net = Math.round(Number(cfgObj.option_2_base || 0) * (1 - Number(STATE_SA.quoteDiscountsByMod['__opt2'] || 0) / 100));
      var netOpt1El = bodyEl.querySelector('[data-net-opt-cell="1"]');
      var netOpt2El = bodyEl.querySelector('[data-net-opt-cell="2"]');
      if (netOpt1El) netOpt1El.textContent = STATE_SA.newOptionType === 1 ? fmtArs.format(opt1Net) : '—';
      if (netOpt2El) netOpt2El.textContent = STATE_SA.newOptionType === 2 ? fmtArs.format(opt2Net) : '—';
      var netUsersEl = bodyEl.querySelector('[data-net-users-cell="1"]');
      if (netUsersEl) netUsersEl.textContent = fmtArs.format(quote.usersNet);

      var totalSubCount = 0;
      quote.moduleBreakdown.forEach(function (b, idx) {
        var mod = mods[idx];
        var subs = getModuleSubmodules(mod);
        totalSubCount += b.totalSubsCount;

        var pChk = bodyEl.querySelector('[data-tree-mod-chk="' + b.key + '"]');
        if (pChk) {
          pChk.checked = b.totalSubsCount > 0 && b.selectedSubsCount === b.totalSubsCount;
          pChk.indeterminate = b.selectedSubsCount > 0 && b.selectedSubsCount < b.totalSubsCount;
        }
        var cntSpan = bodyEl.querySelector('[data-tree-count="' + b.key + '"]');
        if (cntSpan) cntSpan.textContent = b.selectedSubsCount + '/' + b.totalSubsCount;

        var pNote = bodyEl.querySelector('[data-tree-partial-note="' + b.key + '"]');
        var isFreeMod = b.key === 'minisistema_medida';
        if (pNote) {
          var cajaTagLive =
            b.key === 'facturacion' && STATE_SA.selectedSubmodules['facturacion:caja']
              ? quote.cajasCount + (quote.cajasCount === 1 ? ' caja' : ' cajas') + ' · '
              : '';
          if (isFreeMod) {
            pNote.style.color = '#0f766e';
            pNote.style.fontWeight = '800';
            pNote.textContent = b.selectedSubsCount > 0 ? '(Precio libre habilitado)' : '(Precio libre al tildar)';
          } else if (b.selectedSubsCount > 0 && b.selectedSubsCount < b.totalSubsCount) {
            pNote.style.color = '#0f766e';
            pNote.style.fontWeight = '700';
            pNote.textContent = '(Parcial: ' + cajaTagLive + 'suma ' + b.selectedSubsCount + ' submód.)';
          } else {
            pNote.style.color = '#64748b';
            pNote.style.fontWeight = '400';
            pNote.textContent = '(' + cajaTagLive + 'Σ ' + b.totalSubsCount + ' submód.)';
          }
        }

        var lockedModPriceEl = bodyEl.querySelector('[data-locked-mod-price="' + b.key + '"]');
        if (lockedModPriceEl) {
          lockedModPriceEl.textContent = fmtArs.format(b.selectedSubsCount > 0 ? b.selectedBaseSum : b.catalogSum);
        }
        var modPriceInp = bodyEl.querySelector('[data-cfg-mod-price="' + b.key + '"]');
        if (modPriceInp && isFreeMod) {
          var enabledFree = b.selectedSubsCount > 0;
          modPriceInp.disabled = !enabledFree;
          modPriceInp.style.opacity = enabledFree ? '1' : '0.65';
          modPriceInp.style.background = enabledFree ? '#ecfdf5' : '#f1f5f9';
          modPriceInp.style.border = enabledFree ? '2px solid #56D7A1' : '';
          modPriceInp.style.fontWeight = enabledFree ? '800' : '';
          modPriceInp.placeholder = enabledFree ? 'Precio libre ($)' : 'Tildar p/ colocar $';
          if (document.activeElement !== modPriceInp) {
            var valNum = enabledFree ? b.selectedBaseSum : b.catalogSum;
            modPriceInp.value = !enabledFree || valNum === 0 ? '' : formatSaIntArs(valNum);
          }
        }

        var netModCell = bodyEl.querySelector('[data-net-mod-cell="' + b.key + '"]');
        if (netModCell) {
          netModCell.textContent =
            b.selectedSubsCount > 0
              ? b.netSelected > 0
                ? fmtArs.format(b.netSelected)
                : isFreeMod
                  ? '$ 0 (libre)'
                  : 'Sin cargo'
              : '—';
        }

        var parentRow = bodyEl.querySelector('[data-mod-parent-row="' + b.key + '"]');
        if (parentRow) {
          parentRow.style.background = b.selectedSubsCount > 0 ? 'rgba(86,215,161,0.05)' : 'transparent';
        }

        subs.forEach(function (s) {
          var sChecked = Boolean(STATE_SA.selectedSubmodules[s.key]);
          var sPrice = Math.max(0, Math.round(Number(STATE_SA.submodulePrices[s.key] || 0)));
          var sMult = s.key === 'facturacion:caja' || s.isQuantityBased ? quote.cajasCount : 1;
          var sNet = Math.round(sPrice * sMult * (1 - b.discountPct / 100));
          var sInpEl = bodyEl.querySelector('[data-cfg-sub-price="' + s.key + '"]');
          if (sInpEl && isFreeMod) {
            sInpEl.disabled = !sChecked;
            sInpEl.style.opacity = sChecked ? '1' : '0.65';
            sInpEl.style.background = sChecked ? '#ecfdf5' : '#f1f5f9';
            sInpEl.style.border = sChecked ? '2px solid #56D7A1' : '';
            sInpEl.style.fontWeight = sChecked ? '800' : '';
            sInpEl.placeholder = sChecked ? 'Precio libre ($)' : 'Tildar p/ colocar $';
            if (document.activeElement !== sInpEl) {
              sInpEl.value = !sChecked || sPrice === 0 ? '' : formatSaIntArs(sPrice);
            }
          }
          var sNetCell = bodyEl.querySelector('[data-net-sub-cell="' + s.key + '"]');
          if (sNetCell) {
            sNetCell.textContent = sChecked
              ? sNet > 0
                ? fmtArs.format(sNet)
                : isFreeMod
                  ? '$ 0 (libre)'
                  : 'Sin cargo'
              : '—';
          }
        });
      });

      var selAllChk = bodyEl.querySelector('#ms-q-select-all-mods');
      if (selAllChk) {
        selAllChk.checked = totalSubCount > 0 && quote.selectedSubCount === totalSubCount;
        selAllChk.indeterminate = quote.selectedSubCount > 0 && quote.selectedSubCount < totalSubCount;
      }

      var optLbl = bodyEl.querySelector('#ms-sa-selected-opt-label');
      if (optLbl) optLbl.textContent = 'Opción ' + STATE_SA.newOptionType;
      var modCntEl = bodyEl.querySelector('#ms-sa-selected-mods-count');
      if (modCntEl) modCntEl.textContent = String(quote.selectedModCount);
      var subCntEl = bodyEl.querySelector('#ms-sa-selected-subs-count');
      if (subCntEl) subCntEl.textContent = String(quote.selectedSubCount);
      var subTotEl = bodyEl.querySelector('#ms-sa-selected-mods-subtotal');
      if (subTotEl) subTotEl.textContent = fmtArs.format(quote.subtotal);

      var promoEl = bodyEl.querySelector('#ms-q-sim-promo');
      if (promoEl) promoEl.textContent = fmtArs.format(quote.promoMonthly);
      var brkEl = bodyEl.querySelector('#ms-q-sim-breakdown');
      if (brkEl) {
        var ahorro = Math.max(0, quote.subtotal - quote.promoMonthly);
        brkEl.textContent =
          'Base Opción ' +
          STATE_SA.newOptionType +
          ': ' +
          fmtArs.format(quote.optionBase) +
          ' + Usuarios (' +
          quote.maxUsers +
          '): ' +
          fmtArs.format(quote.usersNet) +
          ' + Módulos/Submódulos: ' +
          fmtArs.format(quote.modTotal) +
          ' = Subtotal: ' +
          fmtArs.format(quote.subtotal) +
          (ahorro > 0 ? ' · Bonificación: -' + fmtArs.format(ahorro) : '');
      }
      var tmpNote = bodyEl.querySelector('#ms-q-sim-temp-note');
      if (tmpNote) {
        if (quote.months > 0) {
          tmpNote.style.display = '';
          tmpNote.textContent =
            '⏱ Promoción por ' + quote.months + ' meses · Luego: ' + fmtArs.format(quote.regularMonthly) + '/mes';
        } else {
          tmpNote.style.display = 'none';
        }
      }
    }

    syncIndeterminateAndDomTotals();

    // Expandir / contraer árbol
    bodyEl.querySelectorAll('[data-tree-toggle]').forEach(function (el) {
      el.addEventListener('click', function () {
        var mKey = el.getAttribute('data-tree-toggle');
        var next = !STATE_SA.expandedModules[mKey];
        STATE_SA.expandedModules[mKey] = next;
        var arrow = bodyEl.querySelector('[data-tree-arrow="' + mKey + '"]');
        if (arrow) arrow.textContent = next ? '▼' : '▶';
        bodyEl.querySelectorAll('[data-sub-row-of="' + mKey + '"]').forEach(function (row) {
          row.style.display = next ? '' : 'none';
        });
      });
    });

    var expAllBtn = bodyEl.querySelector('#ms-tree-expand-all');
    if (expAllBtn) {
      expAllBtn.addEventListener('click', function () {
        mods.forEach(function (m) {
          STATE_SA.expandedModules[m.key] = true;
          var arrow = bodyEl.querySelector('[data-tree-arrow="' + m.key + '"]');
          if (arrow) arrow.textContent = '▼';
          bodyEl.querySelectorAll('[data-sub-row-of="' + m.key + '"]').forEach(function (r) {
            r.style.display = '';
          });
        });
      });
    }

    var colAllBtn = bodyEl.querySelector('#ms-tree-collapse-all');
    if (colAllBtn) {
      colAllBtn.addEventListener('click', function () {
        mods.forEach(function (m) {
          STATE_SA.expandedModules[m.key] = false;
          var arrow = bodyEl.querySelector('[data-tree-arrow="' + m.key + '"]');
          if (arrow) arrow.textContent = '▶';
          bodyEl.querySelectorAll('[data-sub-row-of="' + m.key + '"]').forEach(function (r) {
            r.style.display = 'none';
          });
        });
      });
    }

    // Checkbox padre de módulo -> marca o desmarca todos sus submódulos
    bodyEl.querySelectorAll('[data-tree-mod-chk]').forEach(function (chk) {
      chk.addEventListener('change', function () {
        var mKey = chk.getAttribute('data-tree-mod-chk');
        var mod = mods.find(function (x) { return x.key === mKey; });
        if (!mod) return;
        var nextVal = Boolean(chk.checked);
        getModuleSubmodules(mod).forEach(function (s) {
          STATE_SA.selectedSubmodules[s.key] = nextVal;
          var sChk = bodyEl.querySelector('[data-tree-sub-chk="' + s.key + '"]');
          if (sChk) sChk.checked = nextVal;
        });
        syncIndeterminateAndDomTotals();
        if (mKey === 'minisistema_medida' && nextVal) {
          STATE_SA.expandedModules[mKey] = true;
          var mmArrow = bodyEl.querySelector('[data-tree-arrow="' + mKey + '"]');
          if (mmArrow) mmArrow.textContent = '▼';
          bodyEl.querySelectorAll('[data-sub-row-of="' + mKey + '"]').forEach(function (row) {
            row.style.display = '';
          });
          var freeInp = bodyEl.querySelector('[data-cfg-mod-price="' + mKey + '"]');
          if (freeInp) {
            freeInp.disabled = false;
            freeInp.focus();
            try { freeInp.select(); } catch (_e) {}
          }
        }
      });
    });

    // Checkbox hijo de submódulo
    bodyEl.querySelectorAll('[data-tree-sub-chk]').forEach(function (sChk) {
      sChk.addEventListener('change', function () {
        var sKey = sChk.getAttribute('data-tree-sub-chk');
        var parentMod = sChk.getAttribute('data-parent-mod') || '';
        var nextVal = Boolean(sChk.checked);
        STATE_SA.selectedSubmodules[sKey] = nextVal;
        syncIndeterminateAndDomTotals();
        if (parentMod === 'minisistema_medida' && nextVal) {
          var freeSubInp = bodyEl.querySelector('[data-cfg-sub-price="' + sKey + '"]') || bodyEl.querySelector('[data-cfg-mod-price="' + parentMod + '"]');
          if (freeSubInp) {
            freeSubInp.disabled = false;
            freeSubInp.focus();
            try { freeSubInp.select(); } catch (_e) {}
          }
        }
      });
    });

    bodyEl.querySelectorAll('[data-sub-lbl]').forEach(function (lbl) {
      lbl.addEventListener('click', function () {
        var sKey = lbl.getAttribute('data-sub-lbl');
        var sChk = bodyEl.querySelector('[data-tree-sub-chk="' + sKey + '"]');
        if (sChk) {
          sChk.checked = !sChk.checked;
          sChk.dispatchEvent(new Event('change'));
        }
      });
    });

    // Tildar todos
    var selAllModsChk = bodyEl.querySelector('#ms-q-select-all-mods');
    if (selAllModsChk) {
      selAllModsChk.addEventListener('change', function () {
        var nextVal = Boolean(selAllModsChk.checked);
        mods.forEach(function (m) {
          getModuleSubmodules(m).forEach(function (s) {
            STATE_SA.selectedSubmodules[s.key] = nextVal;
            var sChk = bodyEl.querySelector('[data-tree-sub-chk="' + s.key + '"]');
            if (sChk) sChk.checked = nextVal;
          });
        });
        syncIndeterminateAndDomTotals();
      });
    }

    // Edición de precio libre (únicamente desarrollos a medida sin precio oficial fijo)
    bodyEl.querySelectorAll('[data-cfg-sub-price]').forEach(function (inp) {
      bindSaLiveMoneyInput(inp, function (val) {
        var sKey = inp.getAttribute('data-cfg-sub-price');
        STATE_SA.submodulePrices[sKey] = val;
        syncIndeterminateAndDomTotals();
      });
    });

    bodyEl.querySelectorAll('[data-cfg-mod-price]').forEach(function (inp) {
      bindSaLiveMoneyInput(inp, function (targetTotal) {
        var mKey = inp.getAttribute('data-cfg-mod-price');
        var mod = mods.find(function (x) { return x.key === mKey; });
        if (!mod || mKey !== 'minisistema_medida') return;
        var subs = getModuleSubmodules(mod).filter(function (s) {
          return getOfficialSubmodulePrice(d, mKey, s) === 0;
        });
        var activeSubs = subs.filter(function (s) { return Boolean(STATE_SA.selectedSubmodules[s.key]); });
        var listToAdjust = activeSubs.length > 0 ? activeSubs : subs;
        if (listToAdjust.length === 0) return;
        var fixedSum = getModuleSubmodules(mod).reduce(function (acc, s) {
          if (getOfficialSubmodulePrice(d, mKey, s) > 0 && STATE_SA.selectedSubmodules[s.key]) {
            return acc + Math.max(0, Math.round(Number(STATE_SA.submodulePrices[s.key] || 0)));
          }
          return acc;
        }, 0);
        var remTotal = Math.max(0, targetTotal - fixedSum);
        var running = 0;
        listToAdjust.forEach(function (s, idx) {
          var share = idx === listToAdjust.length - 1 ? Math.max(0, remTotal - running) : Math.round(remTotal / listToAdjust.length);
          running += share;
          STATE_SA.submodulePrices[s.key] = share;
          var sInp = bodyEl.querySelector('[data-cfg-sub-price="' + s.key + '"]');
          if (sInp && document.activeElement !== sInp) sInp.value = share > 0 ? formatSaIntArs(share) : '';
        });
        syncIndeterminateAndDomTotals();
      });
    });

    bodyEl.querySelectorAll('[data-q-mod-disc]').forEach(function (inp) {
      var h = function () {
        var mKey = inp.getAttribute('data-q-mod-disc');
        STATE_SA.quoteDiscountsByMod[mKey] = Math.min(100, Math.max(0, Number(inp.value || 0)));
        syncIndeterminateAndDomTotals();
      };
      inp.addEventListener('input', h);
      inp.addEventListener('change', h);
    });

    ['#ms-cfg-opt1', '#ms-cfg-opt2', '#ms-q-gtype', '#ms-q-gpct', '#ms-q-gfixed', '#ms-q-gmonths'].forEach(function (sel) {
      var el = bodyEl.querySelector(sel);
      if (el) {
        el.addEventListener('input', syncIndeterminateAndDomTotals);
        el.addEventListener('change', syncIndeterminateAndDomTotals);
      }
    });

    bodyEl.querySelectorAll('[data-q-opt-disc], [data-q-users-disc], #ms-cfg-max-users, #ms-cfg-user-unit-price, #ms-cfg-cajas-count').forEach(function (el) {
      el.addEventListener('input', syncIndeterminateAndDomTotals);
      el.addEventListener('change', syncIndeterminateAndDomTotals);
    });

    bodyEl.querySelectorAll('[data-q-opt-chk]').forEach(function (rad) {
      rad.addEventListener('change', function () {
        if (!rad.checked) return;
        captureDraftFormFromDom(bodyEl);
        STATE_SA.newOptionType = Number(rad.getAttribute('data-q-opt-chk')) === 2 ? 2 : 1;
        renderBody();
      });
    });

    bodyEl.querySelectorAll('[data-pick-actividad]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        captureDraftFormFromDom(bodyEl);
        var act = btn.getAttribute('data-pick-actividad') || 'comercial';
        STATE_SA.newActividadNegocio = act;
        applyActivityPresetSubmodules(act);
        renderBody();
      });
    });

    // Guardar Lista Oficial de Valores Mensuales (con precios por submódulo)
    var savePricingBtn = bodyEl.querySelector('#ms-save-pricing-btn');
    if (savePricingBtn) {
      savePricingBtn.addEventListener('click', async function () {
        var opt1 = Number((bodyEl.querySelector('#ms-cfg-opt1') || {}).value || 0);
        var opt2 = Number((bodyEl.querySelector('#ms-cfg-opt2') || {}).value || 0);
        var userUnitPrice = Math.max(0, Math.round(Number((bodyEl.querySelector('#ms-cfg-user-unit-price') || {}).value || 0)));
        var defaultMaxUsers = Math.max(1, Math.min(500, Math.round(Number((bodyEl.querySelector('#ms-cfg-max-users') || {}).value || 3))));
        var defaultCajasCount = Math.max(1, Math.min(20, Math.round(Number((bodyEl.querySelector('#ms-cfg-cajas-count') || {}).value || STATE_SA.newCajasCount || 1))));
        var modulePrices = {};
        mods.forEach(function (m) {
          var subMap = {};
          var sum = 0;
          getModuleSubmodules(m).forEach(function (s) {
            var sp = Math.max(0, Math.round(Number(STATE_SA.submodulePrices[s.key] || 0)));
            subMap[s.key] = sp;
            sum += (s.key === 'facturacion:caja' || s.isQuantityBased) ? sp * defaultCajasCount : sp;
          });
          modulePrices[m.key] = {
            price: sum,
            defaultDiscountPct: Number(STATE_SA.quoteDiscountsByMod[m.key] || 0),
            submodulePrices: subMap
          };
        });
        savePricingBtn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'save_pricing_config',
          pricingConfig: {
            option_1_base: opt1,
            option_2_base: opt2,
            user_unit_price: userUnitPrice,
            default_max_users: defaultMaxUsers,
            default_cajas_count: defaultCajasCount,
            module_prices: modulePrices
          }
        });
        savePricingBtn.disabled = false;
        if (res && res.ok) {
          showFeedback(res.message || 'Lista oficial de valores mensuales por módulo y submódulo guardada.', false);
          captureDraftFormFromDom(bodyEl);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'Error guardando precios.', true);
        }
      });
    }

    // Autocompletar slug y usuario demo al escribir el Nombre Comercial
    var fantasyInp = bodyEl.querySelector('#ms-inp-fantasy');
    var slugInp = bodyEl.querySelector('#ms-inp-slug');
    var demoUserInp = bodyEl.querySelector('#ms-inp-demo-user');
    function syncOpt2UrlPreview(slugVal) {
      var previewSlug = sanitizeSlugLocal(slugVal || '') || 'comercio';
      var elErp = bodyEl.querySelector('[data-opt2-url="erp"]');
      var elCar = bodyEl.querySelector('[data-opt2-url="carrito"]');
      var elVer = bodyEl.querySelector('[data-opt2-url="verificador"]');
      if (elErp) elErp.textContent = 'www.minisistema.com.ar/' + previewSlug;
      if (elCar) elCar.textContent = 'www.minisistema.com.ar/' + previewSlug + '/carrito';
      if (elVer) elVer.textContent = 'www.minisistema.com.ar/' + previewSlug + '/verificador';
    }
    if (fantasyInp) {
      fantasyInp.addEventListener('input', function () {
        var autoS = sanitizeSlugLocal(fantasyInp.value);
        if (slugInp && (!STATE_SA.draftForm.slug || slugInp.dataset.autoFilled === '1')) {
          slugInp.value = autoS;
          slugInp.dataset.autoFilled = '1';
          syncOpt2UrlPreview(autoS);
        }
        if (demoUserInp && (!STATE_SA.draftForm.demoUsername || demoUserInp.dataset.autoFilled === '1')) {
          demoUserInp.value = autoS ? 'demo_' + autoS.slice(0, 12) : 'demo';
          demoUserInp.dataset.autoFilled = '1';
        }
      });
    }
    if (slugInp) {
      slugInp.addEventListener('input', function () {
        slugInp.dataset.autoFilled = '0';
        syncOpt2UrlPreview(slugInp.value);
      });
    }
    if (demoUserInp) {
      demoUserInp.addEventListener('input', function () {
        demoUserInp.dataset.autoFilled = '0';
      });
    }

    // Selector de horas de prueba (botones rápidos + input libre)
    var trialHsInp = bodyEl.querySelector('#ms-inp-trial-hs');
    function updateTrialPreviewDom(hsVal) {
      var hs = Math.max(1, Math.min(2160, Math.round(Number(hsVal || 72))));
      STATE_SA.draftForm.trialHours = hs;
      if (trialHsInp && Number(trialHsInp.value) !== hs) trialHsInp.value = String(hs);
      var lblBtn = bodyEl.querySelector('#ms-btn-trial-hs-lbl');
      if (lblBtn) lblBtn.textContent = String(hs);
      var prevBox = bodyEl.querySelector('#ms-trial-preview-dates');
      if (prevBox) {
        var endIso = new Date(Date.now() + hs * 3600000).toISOString();
        var bajaIso = new Date(Date.now() + (hs + 240) * 3600000).toISOString();
        prevBox.innerHTML =
          '• Vencimiento prueba: <strong>' + esc(formatDateTimeAr(endIso)) + '</strong><br>' +
          '• Si no contrata el Plan: <strong>baja automática el ' + esc(formatDateAr(bajaIso)) + '</strong> (10 días después).';
      }
      bodyEl.querySelectorAll('[data-pick-trial-hs]').forEach(function (b) {
        var bHs = Number(b.getAttribute('data-pick-trial-hs'));
        var act = bHs === hs;
        b.style.background = act ? '#112D3A' : '#fff';
        b.style.color = act ? '#56D7A1' : '#92400e';
        b.style.borderColor = act ? '#112D3A' : '#d97706';
      });
    }

    bodyEl.querySelectorAll('[data-pick-trial-hs]').forEach(function (b) {
      b.addEventListener('click', function () {
        updateTrialPreviewDom(Number(b.getAttribute('data-pick-trial-hs') || 72));
      });
    });
    if (trialHsInp) {
      trialHsInp.addEventListener('input', function () {
        updateTrialPreviewDom(Number(trialHsInp.value || 72));
      });
    }

    var genDemoPassBtn = bodyEl.querySelector('#ms-gen-demo-pass');
    if (genDemoPassBtn) {
      genDemoPassBtn.addEventListener('click', function () {
        var pInp = bodyEl.querySelector('#ms-inp-demo-pass');
        if (pInp) {
          pInp.value = generateRandomPass();
          STATE_SA.draftForm.demoPassword = pInp.value;
        }
      });
    }

    var file1x1 = bodyEl.querySelector('#ms-sa-file-logo1x1');
    if (file1x1) {
      file1x1.addEventListener('change', async function () {
        if (file1x1.files && file1x1.files[0]) {
          STATE_SA.newLogo1x1Data = await fileToDataUrl(file1x1.files[0]);
          showFeedback('Logo 1x1 cargado listo para aplicar.', false);
        }
      });
    }
    var fileHoriz = bodyEl.querySelector('#ms-sa-file-logohoriz');
    if (fileHoriz) {
      fileHoriz.addEventListener('change', async function () {
        if (fileHoriz.files && fileHoriz.files[0]) {
          STATE_SA.newLogoHorizData = await fileToDataUrl(fileHoriz.files[0]);
          showFeedback('Logo Horizontal cargado listo para aplicar.', false);
        }
      });
    }

    // 0. Vínculo con ABM de Clientes en el Presupuesto (traer existente o abrir Alta de Cliente)
    var qClientSel = bodyEl.querySelector('#ms-q-client-select');
    if (qClientSel) {
      qClientSel.addEventListener('change', function () {
        captureDraftFormFromDom(bodyEl);
        var val = String(qClientSel.value || '__NEW__');
        if (val === '__NEW__') {
          STATE_SA.quoteClientId = '__NEW__';
          STATE_SA.enableClientId = '__AUTO__';
          renderBody();
          return;
        }
        var found = (STATE_SA.clientesCache || []).find(function (c) {
          return c && String(c.id) === val;
        });
        if (found) {
          applySaClientToQuoteDraft(found);
          renderBody();
        }
      });
    }

    var qOpenAbmBtn = bodyEl.querySelector('#ms-q-open-abm-cliente');
    if (qOpenAbmBtn) {
      qOpenAbmBtn.addEventListener('click', async function () {
        captureDraftFormFromDom(bodyEl);
        var dfNow = STATE_SA.draftForm;
        var curCliId =
          STATE_SA.quoteClientId && STATE_SA.quoteClientId !== '__NEW__'
            ? Number(STATE_SA.quoteClientId)
            : null;
        if (typeof window.__MS_OPEN_ALTA_CLIENTE_PREFILL__ === 'function') {
          await window.__MS_OPEN_ALTA_CLIENTE_PREFILL__(curCliId, {
            nombre: dfNow.businessName || dfNow.fantasyName || '',
            razonSocial: dfNow.businessName || dfNow.fantasyName || '',
            cuit: dfNow.cuit || '',
            contacto: dfNow.contactName || '',
            celular: dfNow.whatsappDigits || '',
            email: String(dfNow.payerEmail || '').trim().toLowerCase(),
            localidad: dfNow.localidad || 'RÍO CUARTO',
            observacion: 'MINISISTEMA' + (dfNow.slug ? ' · /' + dfNow.slug : '')
          });
        }
      });
    }

    // 1A. Guardar y Generar Presupuesto en PDF
    var btnQuotePdf = bodyEl.querySelector('#ms-btn-quote-pdf');
    if (btnQuotePdf) {
      btnQuotePdf.addEventListener('click', async function () {
        captureDraftFormFromDom(bodyEl);
        if (!String(STATE_SA.draftForm.fantasyName || '').trim()) {
          showFeedback('Ingresá al menos el Nombre Comercial del cliente para emitir el Presupuesto en PDF.', true);
          var fEl = bodyEl.querySelector('#ms-inp-fantasy');
          if (fEl) fEl.focus();
          return;
        }
        btnQuotePdf.disabled = true;
        var abmRes = await ensureQuoteClientLinkedInAbm(STATE_SA.draftForm, STATE_SA.editingQuoteNumero);
        if (!abmRes || !abmRes.ok) {
          btnQuotePdf.disabled = false;
          showFeedback((abmRes && abmRes.message) || 'No se pudo vincular el cliente en el ABM de Clientes.', true);
          return;
        }
        var qPayload = buildQuotePayloadFromState(
          STATE_SA.editingQuoteId && STATE_SA.editingQuoteEstado !== 'BORRADOR'
            ? STATE_SA.editingQuoteEstado
            : 'ENVIADO',
          'EMISIÓN DE PRESUPUESTO PDF'
        );
        var res = await apiSuperAdmin('POST', { action: 'save_quote', quote: qPayload });
        btnQuotePdf.disabled = false;
        if (res && res.ok && res.quote) {
          STATE_SA.editingQuoteId = res.quote.id;
          STATE_SA.editingQuoteNumero = res.quote.numero;
          STATE_SA.editingQuoteEstado = res.quote.estado;
          var abmNote = abmRes.created ? ' y cliente dado de alta en ABM de Clientes' : '';
          showFeedback('📄 Presupuesto ' + res.quote.numero + ' guardado' + abmNote + ' y abierto en PDF.', false);
          openQuotePdfWindow(res.quote);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo guardar el presupuesto.', true);
        }
      });
    }

    // 1B. Guardar Presupuesto en Seguimiento (sin abrir PDF)
    var btnQuoteSave = bodyEl.querySelector('#ms-btn-quote-save');
    if (btnQuoteSave) {
      btnQuoteSave.addEventListener('click', async function () {
        captureDraftFormFromDom(bodyEl);
        if (!String(STATE_SA.draftForm.fantasyName || '').trim()) {
          showFeedback('Ingresá el Nombre Comercial del cliente para guardar el presupuesto.', true);
          return;
        }
        btnQuoteSave.disabled = true;
        var abmRes = await ensureQuoteClientLinkedInAbm(STATE_SA.draftForm, STATE_SA.editingQuoteNumero);
        if (!abmRes || !abmRes.ok) {
          btnQuoteSave.disabled = false;
          showFeedback((abmRes && abmRes.message) || 'No se pudo vincular el cliente en el ABM de Clientes.', true);
          return;
        }
        var qPayload = buildQuotePayloadFromState(
          STATE_SA.editingQuoteId ? STATE_SA.editingQuoteEstado : 'BORRADOR'
        );
        var res = await apiSuperAdmin('POST', { action: 'save_quote', quote: qPayload });
        btnQuoteSave.disabled = false;
        if (res && res.ok && res.quote) {
          STATE_SA.editingQuoteId = res.quote.id;
          STATE_SA.editingQuoteNumero = res.quote.numero;
          STATE_SA.editingQuoteEstado = res.quote.estado;
          var abmNoteSave = abmRes.created ? ' · Cliente registrado en ABM de Clientes.' : '';
          showFeedback('💾 ' + res.message + abmNoteSave, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'Error guardando presupuesto.', true);
        }
      });
    }

    // 1C. Guardar Presupuesto y pasar al Paso 2 (Habilitar Nuevo Sistema)
    var btnQuoteToEnable = bodyEl.querySelector('#ms-btn-quote-to-enable');
    if (btnQuoteToEnable) {
      btnQuoteToEnable.addEventListener('click', async function () {
        captureDraftFormFromDom(bodyEl);
        if (!String(STATE_SA.draftForm.fantasyName || '').trim()) {
          showFeedback('Ingresá el Nombre Comercial del cliente para guardar el presupuesto.', true);
          return;
        }
        btnQuoteToEnable.disabled = true;
        var abmRes = await ensureQuoteClientLinkedInAbm(STATE_SA.draftForm, STATE_SA.editingQuoteNumero);
        if (!abmRes || !abmRes.ok) {
          btnQuoteToEnable.disabled = false;
          showFeedback((abmRes && abmRes.message) || 'No se pudo vincular el cliente en el ABM de Clientes.', true);
          return;
        }
        var qPayload = buildQuotePayloadFromState(
          STATE_SA.editingQuoteId ? STATE_SA.editingQuoteEstado : 'ENVIADO'
        );
        var res = await apiSuperAdmin('POST', { action: 'save_quote', quote: qPayload });
        btnQuoteToEnable.disabled = false;
        if (res && res.ok && res.quote) {
          STATE_SA.editingQuoteId = res.quote.id;
          STATE_SA.editingQuoteNumero = res.quote.numero;
          STATE_SA.editingQuoteEstado = res.quote.estado;
          STATE_SA.enableQuoteId = res.quote.id;
          STATE_SA.enableClientId =
            abmRes && abmRes.client ? String(abmRes.client.id) : '__AUTO__';
          showFeedback('Presupuesto ' + res.quote.numero + ' guardado y cliente vinculado en ABM de Clientes.', false);
          openSuperAdminView('new');
        } else {
          showFeedback((res && res.message) || 'Error guardando presupuesto.', true);
        }
      });
    }

    // 2. Habilitar Período de Prueba (Demo con BD Limpia por X horas)
    var btnStartTrial = bodyEl.querySelector('#ms-btn-start-trial');
    if (btnStartTrial) {
      btnStartTrial.addEventListener('click', async function () {
        captureDraftFormFromDom(bodyEl);
        await executeProvisionFromConfigurator(bodyEl, true);
      });
    }

    // 3. Confirmar y Habilitar Plan Definitivo
    var unifiedForm = bodyEl.querySelector('#ms-sa-unified-form');
    if (unifiedForm) {
      unifiedForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        captureDraftFormFromDom(bodyEl);
        // Si el presupuesto ya tenía un tenant demo vinculado, confirmarlo directamente sin duplicar BD
        if (STATE_SA.draftForm.linkedTenantSlug) {
          var slugExisting = STATE_SA.draftForm.linkedTenantSlug;
          var resConf = await apiSuperAdmin('POST', {
            action: 'confirm_tenant_plan',
            slug: slugExisting,
            payerEmail: STATE_SA.draftForm.payerEmail || ''
          });
          if (resConf && resConf.ok) {
            resetNewConfiguratorBlank();
            STATE_SA.activeView = 'tenants';
            showFeedback(resConf.message, false);
            await reloadSuperAdminData(true);
            return;
          }
        }
        await executeProvisionFromConfigurator(bodyEl, false);
      });
    }
  }

  function buildTenantAccessModalHtml(info) {
    var erpUrl = info.erpUrl || '';
    var carritoUrl = info.carritoUrl || '';
    var verifUrl = info.verificadorUrl || '';
    var hasCarrito = Boolean(info.hasCarrito);
    var hasVerificador = Boolean(info.hasVerificador);
    var waLines = info.isTrialMode
      ? [
          '¡Hola! Te habilitamos el Período de Prueba sin cargo de *' + info.fantasyName + '* por *' + (info.trialHours || 72) + ' horas*:',
          '🖥️ Acceso al Sistema: ' + erpUrl,
          hasCarrito ? '🛒 Carrito Web: ' + carritoUrl : '',
          hasVerificador ? '🏷️ Verificador de Precios: ' + verifUrl : '',
          '👤 Usuario: ' + (info.username || 'demo'),
          '🔑 Contraseña: ' + (info.password || ''),
          info.endsAt ? '⏱️ Vigencia de la prueba: hasta el ' + formatDateTimeAr(info.endsAt) : ''
        ].filter(Boolean)
      : [
          '¡Hola! Ya quedó habilitado el sistema de *' + info.fantasyName + '*:',
          '🖥️ Acceso al Sistema: ' + erpUrl,
          hasCarrito ? '🛒 Carrito Web: ' + carritoUrl : '',
          hasVerificador ? '🏷️ Verificador de Precios: ' + verifUrl : ''
        ]
          .filter(Boolean)
          .concat(
            info.username
              ? ['👤 Usuario Admin: ' + info.username, '🔑 Contraseña: ' + (info.password || '')]
              : []
          );
    var waHref =
      'https://wa.me/' +
      String(info.whatsappDigits || '').replace(/\D/g, '') +
      '?text=' +
      encodeURIComponent(waLines.join('\n'));

    return (
      '<div style="display:grid;gap:0.7rem;">' +
        (info.introText
          ? '<div style="font-size:0.86rem;color:#334155;">' + info.introText + '</div>'
          : '') +
        '<div style="display:grid;gap:0.35rem;padding:0.7rem 0.85rem;background:#f0fdf4;border:1.5px solid #56D7A1;border-radius:11px;font-size:0.82rem;color:#064e3b;">' +
          renderCopyableUrlRow('🖥️ Sistema (ERP):', erpUrl) +
          (hasCarrito ? renderCopyableUrlRow('🛒 Carrito Web:', carritoUrl) : '') +
          (hasVerificador ? renderCopyableUrlRow('🏷️ Verificador:', verifUrl) : '') +
        '</div>' +
        (info.username || info.dbSchema || info.endsAt
          ? '<div style="display:grid;gap:0.25rem;padding:0.65rem 0.8rem;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;font-size:0.81rem;color:#1e293b;">' +
              (info.dbSchema ? '<div><strong>🗄️ Base de Datos limpia:</strong> <code>' + esc(info.dbSchema) + '</code></div>' : '') +
              (info.username
                ? '<div><strong>👤 ' + (info.isTrialMode ? 'Usuario Demo' : 'Usuario Admin') + ':</strong> <code>' +
                    esc(info.username) +
                    '</code> · <strong>🔑 Clave:</strong> <code>' +
                    esc(info.password || '—') +
                    '</code></div>'
                : '') +
              (info.endsAt
                ? '<div><strong>⏱️ Vigencia:</strong> ' +
                    esc(info.trialHours || 72) +
                    ' hs (vence <strong>' +
                    esc(formatDateTimeAr(info.endsAt)) +
                    '</strong>' +
                    (info.autoCancelAt ? ' · baja auto +10d: ' + esc(formatDateAr(info.autoCancelAt)) : '') +
                    ')</div>'
                : '') +
            '</div>'
          : '') +
        '<div style="display:flex;flex-wrap:wrap;gap:0.45rem;padding-top:0.15rem;">' +
          '<a class="ms-sa-btn" style="padding:0.42rem 0.8rem;font-size:0.79rem;text-decoration:none;" href="' + esc(erpUrl) + '" target="_blank">🖥️ Abrir Sistema</a>' +
          (hasCarrito
            ? '<a class="ms-sa-btn ms-sa-btn--outline" style="padding:0.42rem 0.8rem;font-size:0.79rem;border-color:#0f766e;color:#0f766e;text-decoration:none;" href="' + esc(carritoUrl) + '" target="_blank">🛒 Abrir Carrito</a>'
            : '') +
          '<a class="ms-sa-btn ms-sa-btn--dark" style="padding:0.42rem 0.8rem;font-size:0.79rem;text-decoration:none;" href="' + esc(waHref) + '" target="_blank">📲 Enviar por WhatsApp</a>' +
        '</div>' +
      '</div>'
    );
  }

  async function executeProvisionFromConfigurator(bodyEl, isTrialMode) {
    var qCalc = computeTreeQuote();
    var df = STATE_SA.draftForm;
    var fantasy = String(df.fantasyName || '').trim();
    if (!fantasy) {
      showFeedback('Ingresá el Nombre Comercial / Fantasía del cliente.', true);
      await openMiniSistemaDialog({
        badge: 'DATO REQUERIDO',
        title: 'Falta el Nombre Comercial',
        message: 'Ingresá el Nombre Comercial / Fantasía del cliente antes de habilitar el sistema.',
        confirmLabel: 'Entendido',
        hideCancel: true,
        danger: true
      });
      return;
    }
    if (qCalc.selectedSubmoduleKeys.length === 0) {
      showFeedback('Seleccioná al menos un módulo o submódulo en el árbol.', true);
      await openMiniSistemaDialog({
        badge: 'MÓDULOS REQUERIDOS',
        title: 'Sin módulos seleccionados',
        message: 'Seleccioná al menos un módulo o submódulo en el árbol antes de habilitar el sistema.',
        confirmLabel: 'Entendido',
        hideCancel: true,
        danger: true
      });
      return;
    }
    var slugClean = sanitizeSlugLocal(df.slug || fantasy);
    if (!slugClean || slugClean.length < 2) {
      showFeedback('Ingresá un identificador corto (slug) válido (ej: superelsol).', true);
      await openMiniSistemaDialog({
        badge: 'IDENTIFICADOR INVÁLIDO',
        title: 'Identificador Ruta (slug) inválido',
        message: 'Ingresá un identificador corto (slug) válido de al menos 2 caracteres (ej: papa-pulga).',
        confirmLabel: 'Entendido',
        hideCancel: true,
        danger: true
      });
      return;
    }
    if (STATE_SA.newOptionType === 1 && !String(df.customDomain || '').trim()) {
      var opt1Err = 'Para la Opción 1 (Dominio y Marca Propia) indicá el dominio del cliente (o elegí Opción 2 Subruta MiniSistema para la prueba).';
      showFeedback(opt1Err, true);
      await openMiniSistemaDialog({
        badge: 'DOMINIO REQUERIDO',
        title: 'Falta el dominio propio (Opción 1)',
        message: opt1Err,
        confirmLabel: 'Entendido',
        hideCancel: true,
        danger: true
      });
      return;
    }

    // Verificar si el comercio / prueba YA fue creado previamente para avisar en ventana emergente
    var existingTenants = (STATE_SA.data && Array.isArray(STATE_SA.data.tenants)) ? STATE_SA.data.tenants : [];
    var alreadyCreatedT = existingTenants.find(function (t) {
      return (
        String(t.slug || '').toLowerCase() === slugClean ||
        (df.linkedTenantSlug && String(t.slug || '').toLowerCase() === String(df.linkedTenantSlug).toLowerCase())
      );
    });
    if (alreadyCreatedT) {
      var exUrls = resolveTenantPublicUrls(alreadyCreatedT);
      var exTrial = alreadyCreatedT.deployment && alreadyCreatedT.deployment.trial ? alreadyCreatedT.deployment.trial : null;
      var exIsTrial = Boolean(exTrial && exTrial.isTrial);
      var exVis = getTenantModuleVisibility(alreadyCreatedT);
      showFeedback('El sistema "' + alreadyCreatedT.fantasy_name + '" (/' + alreadyCreatedT.slug + ') ya se encuentra creado.', false);
      await openMiniSistemaDialog({
        badge: exIsTrial ? 'PRUEBA YA CREADA' : 'SISTEMA YA CREADO',
        title: '⚠️ "' + alreadyCreatedT.fantasy_name + '" (/' + alreadyCreatedT.slug + ') ya fue creado',
        maxWidth: '580px',
        hideCancel: true,
        confirmLabel: 'Entendido',
        messageHtml: buildTenantAccessModalHtml({
          isTrialMode: exIsTrial,
          fantasyName: alreadyCreatedT.fantasy_name,
          erpUrl: exUrls.erpUrl,
          carritoUrl: exUrls.carritoUrl,
          verificadorUrl: exUrls.verificadorUrl,
          hasCarrito: exVis.hasCarrito,
          hasVerificador: exVis.hasVerificador,
          dbSchema: alreadyCreatedT.db_schema,
          username: exTrial ? exTrial.demoUsername : '',
          password: exTrial ? exTrial.demoPassword : '',
          trialHours: exTrial ? exTrial.trialHours : 0,
          endsAt: exTrial ? exTrial.endsAt : '',
          autoCancelAt: exTrial ? exTrial.autoCancelAt : '',
          whatsappDigits: (alreadyCreatedT.branding && alreadyCreatedT.branding.whatsappDigits) || '',
          introText:
            'Este comercio ya tiene su base de datos y accesos habilitados. Podés abrirlos o copiarlos directamente desde acá (o administrarlo desde <strong>Sistemas Habilitados</strong>):'
        })
      });
      return;
    }

    // Primero guardar/actualizar el Presupuesto en Seguimiento sin marcarlo aún como EN_PRUEBA hasta confirmar creación exitosa
    var preQuoteStatus =
      STATE_SA.editingQuoteId && STATE_SA.editingQuoteEstado && STATE_SA.editingQuoteEstado !== 'EN_PRUEBA' && STATE_SA.editingQuoteEstado !== 'CONFIRMADO'
        ? STATE_SA.editingQuoteEstado
        : 'ENVIADO';
    var qPayload = buildQuotePayloadFromState(preQuoteStatus);
    var savedQuoteRes = await apiSuperAdmin('POST', { action: 'save_quote', quote: qPayload });
    var quoteId =
      savedQuoteRes && savedQuoteRes.ok && savedQuoteRes.quote
        ? savedQuoteRes.quote.id
        : STATE_SA.editingQuoteId || '';

    var modOverrides = [];
    (STATE_SA.data.commercialModules || []).forEach(function (m) {
      var chosen = getModuleSubmodules(m)
        .filter(function (s) {
          return Boolean(STATE_SA.selectedSubmodules[s.key]);
        })
        .map(function (s) {
          return s.key;
        });
      if (!chosen.length) return;
      var sumSub = chosen.reduce(function (a, sk) {
        var mult = sk === 'facturacion:caja' ? qCalc.cajasCount : 1;
        return a + Math.max(0, Math.round(Number(STATE_SA.submodulePrices[sk] || 0))) * mult;
      }, 0);
      modOverrides.push({
        moduleKey: m.key,
        selectedSubmodules: chosen,
        customPrice: sumSub,
        discountPct: Number(STATE_SA.quoteDiscountsByMod[m.key] || 0)
      });
    });

    var adminUser = String(df.adminUsername || '').trim();
    var adminPass = String(df.adminPassword || '').trim();
    var demoUser =
      String(df.demoUsername || '').trim() || 'demo_' + slugClean.slice(0, 12);
    var demoPass = String(df.demoPassword || 'Demo2026').trim() || 'Demo2026';
    var trialHours = Math.max(1, Math.round(Number(df.trialHours || 72)));

    var btnTarget = bodyEl
      ? bodyEl.querySelector(isTrialMode ? '#ms-btn-start-trial' : '#ms-btn-confirm-direct-plan')
      : null;
    var prevBtnHtml = btnTarget ? btnTarget.innerHTML : '';
    if (btnTarget) {
      btnTarget.disabled = true;
      btnTarget.textContent = '⏳ Vinculando cliente y aprovisionando base de datos...';
    }

    // Vincular o dar de alta automáticamente en el módulo "Alta de Cliente" (Padrón MiniSistema)
    var linkedCliInfo = null;
    var linkedCliRes = await syncProvisionClientInAltaCliente({
      numero: (savedQuoteRes && savedQuoteRes.quote && savedQuoteRes.quote.numero) || STATE_SA.editingQuoteNumero || '',
      fantasyName: fantasy,
      businessName: String(df.businessName || fantasy).trim(),
      cuit: df.cuit || '',
      contactName: df.contactName || '',
      whatsappDigits: df.whatsappDigits || '',
      payerEmail: String(df.payerEmail || '').trim().toLowerCase(),
      localidad: df.localidad || 'RÍO CUARTO',
      slug: slugClean
    });
    if (linkedCliRes && linkedCliRes.ok && linkedCliRes.client) {
      linkedCliInfo = linkedCliRes.client;
    }

    var provRes = await apiSuperAdmin('POST', {
      action: 'provision_tenant',
      quoteId: quoteId,
      linkedClientId: linkedCliInfo ? Number(linkedCliInfo.id || 0) : 0,
      linkedClientCodigo: linkedCliInfo ? Number(linkedCliInfo.codigo || 0) : 0,
      trialMode: isTrialMode,
      trialHours: trialHours,
      demoUsername: demoUser,
      demoPassword: demoPass,
      optionType: STATE_SA.newOptionType,
      actividadNegocio: STATE_SA.newActividadNegocio || 'comercial',
      slug: slugClean,
      fantasyName: fantasy,
      businessName: String(df.businessName || fantasy).trim(),
      customDomain: String(df.customDomain || '').trim(),
      payerEmail: String(df.payerEmail || '').trim().toLowerCase(),
      commercialModuleKeys: qCalc.selectedModuleKeys,
      selectedSubmoduleKeys: qCalc.selectedSubmoduleKeys,
      moduleOverrides: modOverrides,
      customOptionBasePrice: qCalc.optionRaw,
      optionDiscountPct: qCalc.optionDiscPct,
      maxUsers: qCalc.maxUsers,
      userUnitPriceArs: qCalc.userUnitPrice,
      usersDiscountPct: qCalc.usersDiscPct,
      cajasCount: STATE_SA.selectedSubmodules['facturacion:caja'] ? qCalc.cajasCount : 0,
      cajaUnitPriceArs: qCalc.cajaUnitPrice,
      globalDiscountType: STATE_SA.quoteGlobalType || 'none',
      globalDiscountPct: Number(STATE_SA.quoteGlobalPct || 0),
      globalDiscountFixed: Number(STATE_SA.quoteGlobalFixed || 0),
      temporaryMonths: Number(STATE_SA.quoteTempMonths || 3),
      branding: {
        primaryHex: df.primaryHex || '#112D3A',
        accentHex: df.accentHex || '#56D7A1',
        logo1x1Url: STATE_SA.newLogo1x1Data || df.logo1x1Url || '',
        logoHorizontalUrl: STATE_SA.newLogoHorizData || df.logoHorizontalUrl || '',
        localidad: df.localidad || 'RÍO CUARTO',
        whatsappDigits: df.whatsappDigits || '5493585095475',
        emailInfo: String(df.payerEmail || '').trim().toLowerCase(),
        cuitFmt: df.cuit || 'A CONFIGURAR'
      },
      initialAdmin:
        adminUser && adminPass.length >= 4
          ? {
              username: adminUser,
              password: adminPass,
              name: String(df.adminName || df.contactName || adminUser)
            }
          : null
    });

    if (btnTarget) {
      btnTarget.disabled = false;
      if (prevBtnHtml) btnTarget.innerHTML = prevBtnHtml;
    }

    if (provRes && provRes.ok && provRes.tenant) {
      var createdT = provRes.tenant;
      var trInfo = (createdT.deployment && createdT.deployment.trial) || null;
      var createdUrls = resolveTenantPublicUrls(createdT);
      var createdVis = getTenantModuleVisibility(createdT);
      resetNewConfiguratorBlank();
      if (isTrialMode && trInfo) {
        STATE_SA.lastCreatedDemoBanner = {
          isTrialMode: true,
          fantasyName: createdT.fantasy_name,
          slug: createdT.slug,
          url: createdUrls.erpUrl,
          carritoUrl: createdUrls.carritoUrl,
          verificadorUrl: createdUrls.verificadorUrl,
          hasCarrito: createdVis.hasCarrito,
          hasVerificador: createdVis.hasVerificador,
          demoUsername: trInfo.demoUsername,
          demoPassword: trInfo.demoPassword,
          trialHours: trInfo.trialHours,
          endsAt: trInfo.endsAt,
          autoCancelAt: trInfo.autoCancelAt,
          whatsappDigits: (createdT.branding && createdT.branding.whatsappDigits) || ''
        };
        STATE_SA.enableQuoteId = '';
        STATE_SA.quotesSubMode = 'list';
        STATE_SA.activeView = 'quotes';
        var topbarModIndTr = document.getElementById('topbar-caja-indicator');
        if (topbarModIndTr) {
          topbarModIndTr.textContent = 'Administrador General · ' + getViewTitle('quotes');
        }
        showFeedback(provRes.message, false);
        await reloadSuperAdminData(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        await openMiniSistemaDialog({
          badge: 'PERÍODO DE PRUEBA CREADO',
          title: '🎉 ¡Período de Prueba Habilitado para "' + createdT.fantasy_name + '"!',
          maxWidth: '580px',
          hideCancel: true,
          confirmLabel: 'Entendido',
          messageHtml: buildTenantAccessModalHtml({
            isTrialMode: true,
            fantasyName: createdT.fantasy_name,
            erpUrl: createdUrls.erpUrl,
            carritoUrl: createdUrls.carritoUrl,
            verificadorUrl: createdUrls.verificadorUrl,
            hasCarrito: createdVis.hasCarrito,
            hasVerificador: createdVis.hasVerificador,
            dbSchema: createdT.db_schema,
            username: trInfo.demoUsername,
            password: trInfo.demoPassword,
            trialHours: trInfo.trialHours,
            endsAt: trInfo.endsAt,
            autoCancelAt: trInfo.autoCancelAt,
            whatsappDigits: (createdT.branding && createdT.branding.whatsappDigits) || '',
            introText:
              'La base de datos independiente y todas las rutas ya quedaron activas y listas para usar:'
          })
        });
      } else {
        STATE_SA.lastCreatedDemoBanner = {
          isTrialMode: false,
          fantasyName: createdT.fantasy_name,
          slug: createdT.slug,
          url: createdUrls.erpUrl,
          carritoUrl: createdUrls.carritoUrl,
          verificadorUrl: createdUrls.verificadorUrl,
          hasCarrito: createdVis.hasCarrito,
          hasVerificador: createdVis.hasVerificador,
          demoUsername: adminUser || '',
          demoPassword: adminPass || '',
          whatsappDigits: (createdT.branding && createdT.branding.whatsappDigits) || ''
        };
        STATE_SA.activeView = 'tenants';
        showFeedback(provRes.message, false);
        await reloadSuperAdminData(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        await openMiniSistemaDialog({
          badge: 'PLAN DEFINITIVO CREADO',
          title: '🚀 ¡Sistema "' + createdT.fantasy_name + '" Habilitado!',
          maxWidth: '580px',
          hideCancel: true,
          confirmLabel: 'Entendido',
          messageHtml: buildTenantAccessModalHtml({
            isTrialMode: false,
            fantasyName: createdT.fantasy_name,
            erpUrl: createdUrls.erpUrl,
            carritoUrl: createdUrls.carritoUrl,
            verificadorUrl: createdUrls.verificadorUrl,
            hasCarrito: createdVis.hasCarrito,
            hasVerificador: createdVis.hasVerificador,
            dbSchema: createdT.db_schema,
            username: adminUser || '',
            password: adminPass || '',
            whatsappDigits: (createdT.branding && createdT.branding.whatsappDigits) || '',
            introText:
              'El comercio y su base de datos independiente ya quedaron activos con las siguientes rutas:'
          })
        });
      }
    } else {
      var errMsg = (provRes && provRes.message) || 'No se pudo habilitar el sistema.';
      showFeedback(errMsg, true);
      await openMiniSistemaDialog({
        badge: 'ERROR AL HABILITAR',
        title: 'No se pudo habilitar el sistema',
        message: errMsg,
        confirmLabel: 'Entendido',
        hideCancel: true,
        danger: true
      });
      renderBody();
    }
  }

  function renderModulesPricingTab() {
    var d = STATE_SA.data || {};
    var mods = d.commercialModules || [];
    if (STATE_SA.mpDraftOpt1 === null || Object.keys(STATE_SA.mpDraftPrices || {}).length === 0) {
      initModulesPricingDraftFromServer(d);
    }

    var opt1Price = Math.max(0, Math.round(Number(STATE_SA.mpDraftOpt1 || 0)));
    var opt2Price = Math.max(0, Math.round(Number(STATE_SA.mpDraftOpt2 || 0)));
    var userUnitPrice = Math.max(0, Math.round(Number(STATE_SA.mpDraftUserUnitPrice || 0)));
    var defMaxUsers = Math.max(1, Math.min(500, Math.round(Number(STATE_SA.mpDraftDefaultMaxUsers || 3))));
    var defCajas = Math.max(1, Math.min(20, Math.round(Number(STATE_SA.mpDraftDefaultCajas || 1))));

    var optionRowsHtml =
      '<tr style="border-bottom:1px solid rgba(86,215,161,0.28);background:rgba(86,215,161,0.08);">' +
        '<td style="padding:0.55rem;"><strong>🌐 Opción 1 · Dominio y Marca Propia</strong> <small style="opacity:0.75;">(Web + ERP con dominio e identidad del cliente)</small></td>' +
        '<td style="padding:0.5rem;width:160px;"><input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" id="ms-mp-opt1" style="text-align:right;font-weight:800;" value="' + esc(formatSaIntArs(opt1Price)) + '"></td>' +
        '<td style="padding:0.5rem;width:110px;text-align:center;color:#94a3b8;font-size:0.76rem;">—</td>' +
        '<td id="ms-mp-net-opt1" style="padding:0.5rem;font-weight:800;text-align:right;white-space:nowrap;">' + fmtArs.format(opt1Price) + '</td>' +
      '</tr>' +
      '<tr style="border-bottom:1px solid rgba(86,215,161,0.28);background:rgba(86,215,161,0.08);">' +
        '<td style="padding:0.55rem;"><strong>⚡ Opción 2 · Subruta MiniSistema</strong> <small style="opacity:0.75;">(minisistema.com.ar/comercio con marca MiniSistema)</small></td>' +
        '<td style="padding:0.5rem;width:160px;"><input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" id="ms-mp-opt2" style="text-align:right;font-weight:800;" value="' + esc(formatSaIntArs(opt2Price)) + '"></td>' +
        '<td style="padding:0.5rem;width:110px;text-align:center;color:#94a3b8;font-size:0.76rem;">—</td>' +
        '<td id="ms-mp-net-opt2" style="padding:0.5rem;font-weight:800;text-align:right;white-space:nowrap;">' + fmtArs.format(opt2Price) + '</td>' +
      '</tr>' +
      '<tr style="border-bottom:2px solid rgba(86,215,161,0.42);background:rgba(17,45,58,0.045);">' +
        '<td style="padding:0.55rem;">' +
          '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
            '<strong>👥 Valor Fijo Mensual por Usuario · Usuarios base:</strong>' +
            '<input type="number" min="1" max="500" step="1" class="ms-sa-input" id="ms-mp-default-max-users" value="' + esc(defMaxUsers) + '" style="width:74px;padding:0.25rem 0.45rem;font-weight:900;text-align:center;border:2px solid #56D7A1;background:#ecfdf5;">' +
          '</div>' +
        '</td>' +
        '<td style="padding:0.5rem;width:160px;"><input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" id="ms-mp-user-unit-price" style="text-align:right;font-weight:800;" value="' + esc(formatSaIntArs(userUnitPrice)) + '"></td>' +
        '<td style="padding:0.5rem;width:110px;text-align:center;color:#94a3b8;font-size:0.76rem;">—</td>' +
        '<td id="ms-mp-net-users" style="padding:0.5rem;font-weight:800;text-align:right;color:#0f766e;white-space:nowrap;">' + fmtArs.format(userUnitPrice * defMaxUsers) + '</td>' +
      '</tr>';

    var treeRowsHtml = mods
      .map(function (m) {
        var subs = getModuleSubmodules(m);
        var isExpanded = Boolean(STATE_SA.mpExpandedModules[m.key]);
        var isFreeMod = m.key === 'minisistema_medida';
        var modDisc = Math.min(100, Math.max(0, Number(STATE_SA.mpDraftModDiscounts[m.key] || 0)));
        var modSum = subs.reduce(function (acc, s) {
          var sp = Math.max(0, Math.round(Number(STATE_SA.mpDraftPrices[s.key] || 0)));
          var mult = s.key === 'facturacion:caja' || s.isQuantityBased ? defCajas : 1;
          return acc + sp * mult;
        }, 0);
        var modNet = Math.max(0, Math.round(modSum * (1 - modDisc / 100)));

        var parentRow =
          '<tr data-mp-parent-row="' + esc(m.key) + '" style="border-bottom:1px solid rgba(17,45,58,0.12);">' +
            '<td style="padding:0.5rem;">' +
              '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
                '<button type="button" data-mp-toggle="' + esc(m.key) + '" style="border:1px solid rgba(17,45,58,0.2);background:#fff;color:#112D3A;border-radius:6px;padding:0.15rem 0.45rem;font-size:0.74rem;font-weight:900;cursor:pointer;" title="Desplegar / ocultar submódulos">' +
                  '<span data-mp-arrow="' + esc(m.key) + '">' + (isExpanded ? '▼' : '▶') + '</span> ' +
                  '<span>' + subs.length + '</span>' +
                '</button>' +
                '<strong style="cursor:pointer;" data-mp-toggle="' + esc(m.key) + '">' + esc(m.name) + '</strong>' +
                '<span style="font-size:0.71rem;color:#64748b;">(' + (isFreeMod ? '0 = precio libre en presupuesto' : 'Σ ' + subs.length + ' submód.') + ')</span>' +
              '</div>' +
            '</td>' +
            '<td style="padding:0.5rem;width:160px;">' +
              '<input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" data-mp-mod-price="' + esc(m.key) + '" style="text-align:right;font-weight:800;" value="' + esc(formatSaIntArs(modSum)) + '">' +
            '</td>' +
            '<td style="padding:0.5rem;width:110px;">' +
              '<input type="number" min="0" max="100" class="ms-sa-input" data-mp-mod-disc="' + esc(m.key) + '" value="' + esc(modDisc) + '">' +
            '</td>' +
            '<td data-mp-net-mod="' + esc(m.key) + '" style="padding:0.5rem;font-weight:800;text-align:right;white-space:nowrap;">' +
              (modNet > 0 ? fmtArs.format(modNet) : (isFreeMod ? '$ 0 (libre)' : 'Sin cargo')) +
            '</td>' +
          '</tr>';

        var childRows = subs
          .map(function (s, sIdx) {
            var isCajaQtySub = s.key === 'facturacion:caja' || Boolean(s.isQuantityBased);
            var sp = Math.max(0, Math.round(Number(STATE_SA.mpDraftPrices[s.key] || 0)));
            var sMult = isCajaQtySub ? defCajas : 1;
            var sNet = Math.max(0, Math.round(sp * sMult * (1 - modDisc / 100)));
            var branchChar = sIdx === subs.length - 1 ? '└─' : '├─';
            return (
              '<tr data-mp-sub-row-of="' + esc(m.key) + '" style="' +
                (isExpanded ? '' : 'display:none;') +
                'background:' + (isCajaQtySub ? 'rgba(86,215,161,0.06)' : '#f8fafc') + ';border-bottom:1px dashed rgba(148,163,184,0.35);font-size:0.81rem;">' +
                '<td style="padding:0.36rem 0.5rem 0.36rem 1.8rem;color:#334155;">' +
                  (isCajaQtySub
                    ? '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">' +
                        '<span style="color:#94a3b8;font-family:monospace;">' + branchChar + '</span>' +
                        '<strong style="color:#112D3A;">' + esc(s.name) + '</strong>' +
                        '<span style="color:#64748b;">· Cajas base:</span>' +
                        '<input type="number" min="1" max="20" step="1" class="ms-sa-input" id="ms-mp-default-cajas" value="' + esc(defCajas) + '" style="width:66px;padding:0.2rem 0.4rem;font-weight:900;text-align:center;border:2px solid #56D7A1;background:#ecfdf5;">' +
                        '<small style="opacity:0.78;">cajas (valor unitario por caja)</small>' +
                      '</div>'
                    : '<span style="color:#94a3b8;font-family:monospace;margin-right:0.35rem;">' + branchChar + '</span>' +
                      '<span>' + esc(s.name) + '</span>') +
                '</td>' +
                '<td style="padding:0.32rem 0.5rem;width:160px;">' +
                  '<input type="text" inputmode="numeric" autocomplete="off" class="ms-sa-input" data-mp-sub-price="' + esc(s.key) + '" data-mp-parent-mod="' + esc(m.key) + '" style="padding:0.28rem 0.55rem;font-size:0.79rem;text-align:right;" value="' + esc(formatSaIntArs(sp)) + '">' +
                '</td>' +
                '<td style="padding:0.36rem 0.5rem;text-align:center;color:#94a3b8;font-size:0.74rem;">' +
                  (modDisc > 0 ? '-' + modDisc + '%' : '—') +
                '</td>' +
                '<td data-mp-net-sub="' + esc(s.key) + '" style="padding:0.36rem 0.5rem;text-align:right;font-weight:700;color:#0f766e;white-space:nowrap;">' +
                  (sNet > 0 ? fmtArs.format(sNet) : (isFreeMod ? '$ 0 (libre)' : 'Sin cargo')) +
                '</td>' +
              '</tr>'
            );
          })
          .join('');

        return parentRow + childRows;
      })
      .join('');

    return (
      '<div class="ms-sa-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.9rem;">' +
          '<h4 style="margin:0;">Módulos y Precios · Lista Oficial de Valores Mensuales</h4>' +
          '<div style="display:grid;grid-template-columns:repeat(3,190px);gap:0.45rem;">' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-mp-expand-all" style="width:100%;height:38px;padding:0 0.7rem;font-size:0.76rem;">➕ Expandir Submódulos</button>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-mp-collapse-all" style="width:100%;height:38px;padding:0 0.7rem;font-size:0.76rem;">➖ Contraer Todos</button>' +
            '<button type="button" class="ms-sa-btn ms-sa-btn--dark" id="ms-mp-save-pricing-btn" style="width:100%;height:38px;padding:0 0.75rem;font-size:0.78rem;">💾 Guardar Lista Oficial</button>' +
          '</div>' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
          '<table class="ms-sa-table" style="width:100%;border-collapse:collapse;font-size:0.84rem;">' +
            '<thead><tr style="text-align:left;border-bottom:2px solid #56D7A1;">' +
              '<th style="padding:0.5rem;">Opción Base / Árbol de Módulos y Submódulos</th>' +
              '<th style="padding:0.5rem;width:160px;text-align:right;">Valor Mensual ($)</th>' +
              '<th style="padding:0.5rem;width:110px;">Dto. Def. (%)</th>' +
              '<th style="padding:0.5rem;text-align:right;">Neto Lista</th>' +
            '</tr></thead>' +
            '<tbody>' +
              optionRowsHtml +
              treeRowsHtml +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function bindModulesPricingEvents(bodyEl) {
    var d = STATE_SA.data || {};
    var mods = d.commercialModules || [];

    function refreshMpDom() {
      var defUsers = Math.max(1, Math.min(500, Math.round(Number(STATE_SA.mpDraftDefaultMaxUsers || 3))));
      var defCajas = Math.max(1, Math.min(20, Math.round(Number(STATE_SA.mpDraftDefaultCajas || 1))));
      var netOpt1 = bodyEl.querySelector('#ms-mp-net-opt1');
      if (netOpt1) netOpt1.textContent = fmtArs.format(Number(STATE_SA.mpDraftOpt1 || 0));
      var netOpt2 = bodyEl.querySelector('#ms-mp-net-opt2');
      if (netOpt2) netOpt2.textContent = fmtArs.format(Number(STATE_SA.mpDraftOpt2 || 0));
      var netUsers = bodyEl.querySelector('#ms-mp-net-users');
      if (netUsers) netUsers.textContent = fmtArs.format(Number(STATE_SA.mpDraftUserUnitPrice || 0) * defUsers);

      mods.forEach(function (m) {
        var subs = getModuleSubmodules(m);
        var isFreeMod = m.key === 'minisistema_medida';
        var disc = Math.min(100, Math.max(0, Number(STATE_SA.mpDraftModDiscounts[m.key] || 0)));
        var sum = 0;
        subs.forEach(function (s) {
          var sp = Math.max(0, Math.round(Number(STATE_SA.mpDraftPrices[s.key] || 0)));
          var mult = s.key === 'facturacion:caja' || s.isQuantityBased ? defCajas : 1;
          sum += sp * mult;
          var sNet = Math.max(0, Math.round(sp * mult * (1 - disc / 100)));
          var sNetEl = bodyEl.querySelector('[data-mp-net-sub="' + s.key + '"]');
          if (sNetEl) sNetEl.textContent = sNet > 0 ? fmtArs.format(sNet) : (isFreeMod ? '$ 0 (libre)' : 'Sin cargo');
        });
        var modInp = bodyEl.querySelector('[data-mp-mod-price="' + m.key + '"]');
        if (modInp && document.activeElement !== modInp) {
          modInp.value = formatSaIntArs(sum);
        }
        var modNet = Math.max(0, Math.round(sum * (1 - disc / 100)));
        var modNetEl = bodyEl.querySelector('[data-mp-net-mod="' + m.key + '"]');
        if (modNetEl) {
          modNetEl.textContent = modNet > 0 ? fmtArs.format(modNet) : (isFreeMod ? '$ 0 (libre)' : 'Sin cargo');
        }
      });
    }

    bodyEl.querySelectorAll('[data-mp-toggle]').forEach(function (el) {
      el.addEventListener('click', function () {
        var mKey = el.getAttribute('data-mp-toggle');
        var next = !STATE_SA.mpExpandedModules[mKey];
        STATE_SA.mpExpandedModules[mKey] = next;
        var arrow = bodyEl.querySelector('[data-mp-arrow="' + mKey + '"]');
        if (arrow) arrow.textContent = next ? '▼' : '▶';
        bodyEl.querySelectorAll('[data-mp-sub-row-of="' + mKey + '"]').forEach(function (row) {
          row.style.display = next ? '' : 'none';
        });
      });
    });

    var expBtn = bodyEl.querySelector('#ms-mp-expand-all');
    if (expBtn) {
      expBtn.addEventListener('click', function () {
        mods.forEach(function (m) {
          STATE_SA.mpExpandedModules[m.key] = true;
          var arrow = bodyEl.querySelector('[data-mp-arrow="' + m.key + '"]');
          if (arrow) arrow.textContent = '▼';
          bodyEl.querySelectorAll('[data-mp-sub-row-of="' + m.key + '"]').forEach(function (row) {
            row.style.display = '';
          });
        });
      });
    }

    var colBtn = bodyEl.querySelector('#ms-mp-collapse-all');
    if (colBtn) {
      colBtn.addEventListener('click', function () {
        mods.forEach(function (m) {
          STATE_SA.mpExpandedModules[m.key] = false;
          var arrow = bodyEl.querySelector('[data-mp-arrow="' + m.key + '"]');
          if (arrow) arrow.textContent = '▶';
          bodyEl.querySelectorAll('[data-mp-sub-row-of="' + m.key + '"]').forEach(function (row) {
            row.style.display = 'none';
          });
        });
      });
    }

    bindSaLiveMoneyInput(bodyEl.querySelector('#ms-mp-opt1'), function (val) {
      STATE_SA.mpDraftOpt1 = val;
      refreshMpDom();
    });
    bindSaLiveMoneyInput(bodyEl.querySelector('#ms-mp-opt2'), function (val) {
      STATE_SA.mpDraftOpt2 = val;
      refreshMpDom();
    });
    bindSaLiveMoneyInput(bodyEl.querySelector('#ms-mp-user-unit-price'), function (val) {
      STATE_SA.mpDraftUserUnitPrice = val;
      refreshMpDom();
    });

    var defUsersInp = bodyEl.querySelector('#ms-mp-default-max-users');
    if (defUsersInp) {
      var hDefU = function () {
        STATE_SA.mpDraftDefaultMaxUsers = Math.max(1, Math.min(500, Math.round(Number(defUsersInp.value || 1))));
        refreshMpDom();
      };
      defUsersInp.addEventListener('input', hDefU);
      defUsersInp.addEventListener('change', hDefU);
    }

    var defCajasInp = bodyEl.querySelector('#ms-mp-default-cajas');
    if (defCajasInp) {
      var hDefC = function () {
        STATE_SA.mpDraftDefaultCajas = Math.max(1, Math.min(20, Math.round(Number(defCajasInp.value || 1))));
        refreshMpDom();
      };
      defCajasInp.addEventListener('input', hDefC);
      defCajasInp.addEventListener('change', hDefC);
    }

    bodyEl.querySelectorAll('[data-mp-sub-price]').forEach(function (inp) {
      bindSaLiveMoneyInput(inp, function (val) {
        var sKey = inp.getAttribute('data-mp-sub-price');
        STATE_SA.mpDraftPrices[sKey] = val;
        refreshMpDom();
      });
    });

    bodyEl.querySelectorAll('[data-mp-mod-price]').forEach(function (inp) {
      bindSaLiveMoneyInput(inp, function (targetTotal) {
        var mKey = inp.getAttribute('data-mp-mod-price');
        var mod = mods.find(function (x) { return x.key === mKey; });
        if (!mod) return;
        var subs = getModuleSubmodules(mod);
        var curCajasN = Math.max(1, Math.min(20, Math.round(Number(STATE_SA.mpDraftDefaultCajas || 1))));
        var getMult = function (s) {
          return s.key === 'facturacion:caja' || s.isQuantityBased ? curCajasN : 1;
        };
        var currentSum = subs.reduce(function (acc, s) {
          return acc + Math.max(0, Math.round(Number(STATE_SA.mpDraftPrices[s.key] || 0))) * getMult(s);
        }, 0);
        var running = 0;
        subs.forEach(function (s, idx) {
          var mFactor = getMult(s);
          var share;
          if (idx === subs.length - 1) {
            share = Math.max(0, targetTotal - running);
          } else if (currentSum > 0) {
            share = Math.round((targetTotal * Number(STATE_SA.mpDraftPrices[s.key] || 0) * mFactor) / currentSum);
          } else {
            share = Math.round(targetTotal / subs.length);
          }
          var unitVal = Math.max(0, Math.round(share / mFactor));
          running += unitVal * mFactor;
          STATE_SA.mpDraftPrices[s.key] = unitVal;
          var sInp = bodyEl.querySelector('[data-mp-sub-price="' + s.key + '"]');
          if (sInp && document.activeElement !== sInp) sInp.value = formatSaIntArs(unitVal);
        });
        refreshMpDom();
      });
    });

    bodyEl.querySelectorAll('[data-mp-mod-disc]').forEach(function (inp) {
      var hD = function () {
        var mKey = inp.getAttribute('data-mp-mod-disc');
        STATE_SA.mpDraftModDiscounts[mKey] = Math.min(100, Math.max(0, Number(inp.value || 0)));
        refreshMpDom();
      };
      inp.addEventListener('input', hD);
      inp.addEventListener('change', hD);
    });

    var saveBtn = bodyEl.querySelector('#ms-mp-save-pricing-btn');
    if (saveBtn) {
      saveBtn.addEventListener('click', async function () {
        var opt1 = Math.max(0, Math.round(Number(STATE_SA.mpDraftOpt1 || 0)));
        var opt2 = Math.max(0, Math.round(Number(STATE_SA.mpDraftOpt2 || 0)));
        var userUnitPrice = Math.max(0, Math.round(Number(STATE_SA.mpDraftUserUnitPrice || 0)));
        var defaultMaxUsers = Math.max(1, Math.min(500, Math.round(Number(STATE_SA.mpDraftDefaultMaxUsers || 3))));
        var defaultCajasCount = Math.max(1, Math.min(20, Math.round(Number(STATE_SA.mpDraftDefaultCajas || 1))));
        var modulePrices = {};
        mods.forEach(function (m) {
          var subMap = {};
          var sum = 0;
          getModuleSubmodules(m).forEach(function (s) {
            var sp = Math.max(0, Math.round(Number(STATE_SA.mpDraftPrices[s.key] || 0)));
            subMap[s.key] = sp;
            sum += (s.key === 'facturacion:caja' || s.isQuantityBased) ? sp * defaultCajasCount : sp;
          });
          modulePrices[m.key] = {
            price: sum,
            defaultDiscountPct: Math.min(100, Math.max(0, Number(STATE_SA.mpDraftModDiscounts[m.key] || 0))),
            submodulePrices: subMap
          };
        });
        saveBtn.disabled = true;
        saveBtn.textContent = 'Guardando...';
        var res = await apiSuperAdmin('POST', {
          action: 'save_pricing_config',
          pricingConfig: {
            option_1_base: opt1,
            option_2_base: opt2,
            user_unit_price: userUnitPrice,
            default_max_users: defaultMaxUsers,
            default_cajas_count: defaultCajasCount,
            module_prices: modulePrices
          }
        });
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Guardar Lista Oficial';
        if (res && res.ok) {
          showFeedback(res.message || 'Lista oficial de Módulos y Precios guardada.', false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'Error guardando precios oficiales.', true);
        }
      });
    }
  }

  function renderBody() {
    var bodyEl = document.getElementById('ms-sa-body');
    if (!bodyEl || !STATE_SA.data) return;

    var bc = document.getElementById('ms-sa-detail-breadcrumb');
    if (bc) bc.textContent = getViewTitle(STATE_SA.activeView);

    if (STATE_SA.activeView === 'tenants') bodyEl.innerHTML = renderTenantsTab();
    else if (STATE_SA.activeView === 'modules_pricing') bodyEl.innerHTML = renderModulesPricingTab();
    else if (STATE_SA.activeView === 'new' || STATE_SA.activeView === 'pricing') {
      if (!STATE_SA.clientesLoaded) {
        ensureSaClientesLoaded(false).then(function () {
          if (STATE_SA.activeView === 'new' || STATE_SA.activeView === 'pricing') {
            var qFound = (STATE_SA.data && STATE_SA.data.quotes || []).find(function (x) { return x && x.id === STATE_SA.enableQuoteId; });
            if (qFound && STATE_SA.enableClientId === '__AUTO__') {
              var m = findMatchingSaClientForQuote(qFound);
              if (m) STATE_SA.enableClientId = String(m.id);
            }
            renderBody();
          }
        });
      }
      bodyEl.innerHTML = renderEnableSystemFromQuoteTab();
    } else if (STATE_SA.activeView === 'quotes') {
      if (STATE_SA.quotesSubMode === 'editor' && !STATE_SA.clientesLoaded) {
        ensureSaClientesLoaded(false).then(function () {
          if (STATE_SA.activeView === 'quotes' && STATE_SA.quotesSubMode === 'editor') {
            if (STATE_SA.editingQuoteId && STATE_SA.quoteClientId === '__NEW__') {
              var qCur = (STATE_SA.data && STATE_SA.data.quotes || []).find(function (x) {
                return x && x.id === STATE_SA.editingQuoteId;
              });
              if (qCur) {
                var mCli =
                  (qCur.linkedClientId && (STATE_SA.clientesCache || []).find(function (c) { return c && String(c.id) === String(qCur.linkedClientId); })) ||
                  findMatchingSaClientForQuote(qCur);
                if (mCli) STATE_SA.quoteClientId = String(mCli.id);
              }
            }
            renderBody();
          }
        });
      }
      bodyEl.innerHTML =
        STATE_SA.quotesSubMode === 'editor'
          ? renderUnifiedNewSystemTab()
          : renderProvisionedAccessBannerHtml() + renderQuotesTrackingSubTab();
    } else if (STATE_SA.activeView === 'secrets') bodyEl.innerHTML = renderSecretsTab();
    else if (STATE_SA.activeView === 'users') bodyEl.innerHTML = renderUsersTab();

    bindBodyEvents(bodyEl);
    if (STATE_SA.activeView === 'modules_pricing') {
      bindModulesPricingEvents(bodyEl);
    } else if (STATE_SA.activeView === 'new' || STATE_SA.activeView === 'pricing') {
      bindEnableSystemEvents(bodyEl);
    } else if (STATE_SA.activeView === 'quotes') {
      if (STATE_SA.quotesSubMode === 'editor') {
        bindUnifiedNewTabEvents(bodyEl);
      } else {
        bindQuotesTrackingEvents(bodyEl);
      }
    } else if (STATE_SA.activeView === 'users') {
      bindUsersTabEvents(bodyEl);
    }
  }

  function bindBodyEvents(bodyEl) {
    var goNew = bodyEl.querySelector('#ms-sa-go-new');
    if (goNew) {
      goNew.addEventListener('click', function () {
        openSuperAdminView('new');
      });
    }

    var closeBannerGlobal = bodyEl.querySelector('#ms-close-demo-banner');
    if (closeBannerGlobal) {
      closeBannerGlobal.addEventListener('click', function () {
        STATE_SA.lastCreatedDemoBanner = null;
        renderBody();
      });
    }

    bodyEl.querySelectorAll('[data-copy-url]').forEach(function (btnCopy) {
      btnCopy.addEventListener('click', async function () {
        var txt = btnCopy.getAttribute('data-copy-url') || '';
        if (!txt) return;
        var copied = false;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(txt);
            copied = true;
          }
        } catch (_e) {}
        if (!copied) {
          try {
            var ta = document.createElement('textarea');
            ta.value = txt;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            copied = true;
          } catch (_e2) {}
        }
        var prevTxt = btnCopy.textContent;
        btnCopy.textContent = copied ? '✓ Copiado' : 'Error';
        showFeedback(copied ? '📋 Enlace copiado: ' + txt : 'No se pudo copiar el enlace.', !copied);
        setTimeout(function () {
          btnCopy.textContent = prevTxt;
        }, 1600);
      });
    });

    if (STATE_SA.activeView === 'tenants') {
      bindSharedTrialActionButtons(bodyEl);
    }

    bodyEl.querySelectorAll('[data-manage-users]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-manage-users');
        var res = await apiSuperAdmin('GET', { action: 'tenant_users', slug: slug });
        if (res && res.ok) {
          STATE_SA.managingUsersSlug = slug;
          STATE_SA.managingUsersList = res.users || [];
          STATE_SA.managingUserEditing = null;
          renderBody();
        }
      });
    });

    var backTenants = bodyEl.querySelector('#ms-sa-back-tenants');
    if (backTenants) {
      backTenants.addEventListener('click', function () {
        STATE_SA.managingUsersSlug = null;
        STATE_SA.managingUserEditing = null;
        renderBody();
      });
    }

    function closeTenantUserFichaModal() {
      var existing = document.getElementById('ms-sa-tuser-ficha-modal');
      if (existing) existing.remove();
      if (window.__MS_SA_TUSER_MODAL_ESC__) {
        document.removeEventListener('keydown', window.__MS_SA_TUSER_MODAL_ESC__);
        window.__MS_SA_TUSER_MODAL_ESC__ = null;
      }
      STATE_SA.managingUserEditing = null;
    }

    function openTenantUserFichaModal(edTU) {
      closeTenantUserFichaModal();
      STATE_SA.managingUserEditing = edTU || null;
      var tenants = (STATE_SA.data && STATE_SA.data.tenants) || [];
      var targetT = tenants.find(function (x) {
        return x.slug === STATE_SA.managingUsersSlug;
      }) || null;
      var tuPermMap = buildInitialUserPermMap(targetT, edTU ? edTU.modules : null, !edTU, false);
      var initials = String((edTU && (edTU.name || edTU.username)) || 'NU')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(function (p) { return p.charAt(0).toUpperCase(); })
        .join('') || 'U';

      var overlay = document.createElement('div');
      overlay.id = 'ms-sa-tuser-ficha-modal';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.62);backdrop-filter:blur(3px);' +
        'display:flex;align-items:center;justify-content:center;padding:1rem;box-sizing:border-box;';

      overlay.innerHTML =
        '<div style="width:100%;max-width:1100px;max-height:92vh;background:var(--bg-card,#ffffff);border-radius:16px;' +
          'box-shadow:0 24px 64px rgba(15,23,42,0.38);border:1.5px solid rgba(17,45,58,0.2);' +
          'display:flex;flex-direction:column;overflow:hidden;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.85rem;padding:0.95rem 1.3rem;' +
            'background:linear-gradient(135deg,#112D3A 0%,#1a4254 100%);color:#ffffff;flex-shrink:0;">' +
            '<div style="display:flex;align-items:center;gap:0.8rem;min-width:0;">' +
              '<div style="width:42px;height:42px;border-radius:50%;background:rgba(86,215,161,0.2);border:2px solid #56D7A1;' +
                'color:#56D7A1;font-weight:900;font-size:0.95rem;display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
                esc(initials) +
              '</div>' +
              '<div style="min-width:0;">' +
                '<h3 style="margin:0;font-size:1.05rem;font-weight:900;color:#ffffff;line-height:1.25;">' +
                  (edTU
                    ? 'Ficha de Usuario · ' + esc(edTU.name || edTU.username) + ' (@' + esc(edTU.username) + ')'
                    : '➕ Habilitar Nuevo Administrador o Usuario') +
                '</h3>' +
                '<div style="font-size:0.78rem;color:rgba(255,255,255,0.82);margin-top:0.15rem;">⚡ ' +
                  esc(targetT ? targetT.fantasy_name : STATE_SA.managingUsersSlug) +
                '</div>' +
              '</div>' +
            '</div>' +
            '<button type="button" id="ms-tu-modal-close-x" title="Cerrar (Esc)" ' +
              'style="width:36px;height:36px;border-radius:10px;border:1px solid rgba(255,255,255,0.28);' +
              'background:rgba(255,255,255,0.1);color:#ffffff;font-size:1.1rem;font-weight:800;cursor:pointer;flex-shrink:0;">✕</button>' +
          '</div>' +
          '<form id="ms-sa-save-tuser-form" style="display:flex;flex-direction:column;min-height:0;flex:1;">' +
            '<div style="flex:1;overflow-y:auto;padding:1.15rem 1.3rem;display:grid;gap:1.05rem;background:var(--bg-body,#f8fafc);">' +
              '<div class="ms-sa-card" style="padding:0.95rem 1.05rem;">' +
                '<div style="font-size:0.82rem;font-weight:900;text-transform:uppercase;letter-spacing:0.03em;margin-bottom:0.7rem;">👤 Datos de la Ficha y Acceso</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0.65rem;">' +
                  '<div><label class="ms-sa-label">Usuario (@login) *</label><input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="username" required value="' + esc(edTU ? edTU.username : '') + '" placeholder="ej: admincomercio"></div>' +
                  '<div><label class="ms-sa-label">Nombre y Apellido *</label><input class="ms-sa-input" name="name" required value="' + esc(edTU ? edTU.name : '') + '" placeholder="Ej: Juan Pérez"></div>' +
                  '<div><label class="ms-sa-label">Rol en Jerarquía *</label><select class="ms-sa-select" name="role"><option value="Usuario" ' + (!edTU || edTU.role !== 'Administrador' ? 'selected' : '') + '>👤 Usuario / Operador</option><option value="Administrador" ' + (edTU && edTU.role === 'Administrador' ? 'selected' : '') + '>👑 Administrador (habilita Usuarios)</option></select></div>' +
                  '<div><label class="ms-sa-label">Contraseña *</label><input class="ms-sa-input preserve-case-input" data-preserve-case="true" autocapitalize="off" autocorrect="off" spellcheck="false" name="password" required value="' + esc(edTU ? (edTU.pass || '') : '') + '" placeholder="Mínimo 4 caracteres"></div>' +
                  '<div><label class="ms-sa-label">WhatsApp (opcional)</label><input class="ms-sa-input" name="whatsapp" value="' + esc(edTU ? (edTU.whatsapp || '') : '') + '" placeholder="+54 9 358..."></div>' +
                '</div>' +
              '</div>' +
              renderUserPermTreeHtml('ms-sa-tuser-perm-tree', targetT, tuPermMap) +
            '</div>' +
            '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;padding:0.85rem 1.3rem;' +
              'border-top:1px solid var(--border-subtle,#e2e8f0);background:var(--bg-card,#ffffff);flex-shrink:0;">' +
              '<div id="ms-tu-modal-msg" style="font-size:0.82rem;font-weight:700;color:#475569;"></div>' +
              '<div style="display:flex;gap:0.55rem;align-items:center;">' +
                '<button type="button" class="ms-sa-btn ms-sa-btn--outline" id="ms-tu-modal-cancel">Cancelar</button>' +
                '<button type="submit" class="ms-sa-btn" id="ms-tu-modal-submit">💾 Guardar Ficha y Permisos</button>' +
              '</div>' +
            '</div>' +
          '</form>' +
        '</div>';

      document.body.appendChild(overlay);

      var closeX = overlay.querySelector('#ms-tu-modal-close-x');
      var cancelBtn = overlay.querySelector('#ms-tu-modal-cancel');
      if (closeX) closeX.addEventListener('click', closeTenantUserFichaModal);
      if (cancelBtn) cancelBtn.addEventListener('click', closeTenantUserFichaModal);
      overlay.addEventListener('click', function (ev) {
        if (ev.target === overlay) closeTenantUserFichaModal();
      });
      window.__MS_SA_TUSER_MODAL_ESC__ = function (ev) {
        if (ev.key === 'Escape') closeTenantUserFichaModal();
      };
      document.addEventListener('keydown', window.__MS_SA_TUSER_MODAL_ESC__);

      var tuserPermTree = overlay.querySelector('#ms-sa-tuser-perm-tree');
      if (tuserPermTree) {
        bindUserPermTree(tuserPermTree);
      }

      var saveTUserForm = overlay.querySelector('#ms-sa-save-tuser-form');
      if (saveTUserForm) {
        saveTUserForm.addEventListener('submit', async function (ev) {
          ev.preventDefault();
          var submitBtn = overlay.querySelector('#ms-tu-modal-submit');
          var msgEl = overlay.querySelector('#ms-tu-modal-msg');
          var fd = new FormData(saveTUserForm);
          var permEl = saveTUserForm.querySelector('#ms-sa-tuser-perm-tree');
          var selectedMods = permEl ? collectUserPermTreeKeys(permEl) : undefined;
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = '⏳ Guardando...';
          }
          var res = await apiSuperAdmin('POST', {
            action: 'save_tenant_user',
            slug: STATE_SA.managingUsersSlug,
            username: fd.get('username'),
            name: fd.get('name'),
            role: fd.get('role'),
            password: fd.get('password'),
            whatsapp: fd.get('whatsapp'),
            modules: selectedMods
          });
          if (res && res.ok) {
            closeTenantUserFichaModal();
            showFeedback(res.message || 'Usuario habilitado.', false);
            var listRes = await apiSuperAdmin('GET', {
              action: 'tenant_users',
              slug: STATE_SA.managingUsersSlug
            });
            STATE_SA.managingUsersList = (listRes && listRes.users) || [];
            renderBody();
          } else {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = '💾 Guardar Ficha y Permisos';
            }
            var errTxt = (res && res.message) || 'Error al guardar usuario.';
            if (msgEl) {
              msgEl.style.color = '#b91c1c';
              msgEl.textContent = '❌ ' + errTxt;
            }
            showFeedback(errTxt, true);
          }
        });
      }
    }

    var openNewTUserBtn = bodyEl.querySelector('#ms-sa-tuser-open-new');
    if (openNewTUserBtn) {
      openNewTUserBtn.addEventListener('click', function () {
        openTenantUserFichaModal(null);
      });
    }

    bodyEl.querySelectorAll('[data-edit-tuser]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var uName = String(btn.getAttribute('data-edit-tuser') || '').toLowerCase();
        var found = (STATE_SA.managingUsersList || []).find(function (x) {
          return String(x.username || '').toLowerCase() === uName;
        });
        if (!found) return;
        openTenantUserFichaModal(found);
      });
    });

    bodyEl.querySelectorAll('[data-del-tuser]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var u = btn.getAttribute('data-del-tuser');
        var res = await apiSuperAdmin('POST', {
          action: 'delete_tenant_user',
          slug: STATE_SA.managingUsersSlug,
          username: u
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          var listRes = await apiSuperAdmin('GET', {
            action: 'tenant_users',
            slug: STATE_SA.managingUsersSlug
          });
          STATE_SA.managingUsersList = (listRes && listRes.users) || [];
          renderBody();
        }
      });
    });

    bodyEl.querySelectorAll('[data-gen-mp]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-gen-mp');
        var tObj = ((STATE_SA.data && STATE_SA.data.tenants) || []).find(function (x) {
          return x.slug === slug;
        });
        var curSub = (tObj && tObj.subscription) || {};
        var amountTxt = fmtArs.format(Number(curSub.activeMonthlyAmount || 0)) + '/mes';
        var prevLabel = btn.textContent;

        btn.disabled = true;
        btn.textContent = '⏳ Generando...';
        var res = await apiSuperAdmin('POST', {
          action: 'generate_mp_link',
          slug: slug
        });
        btn.disabled = false;
        btn.textContent = prevLabel;

        if (res && res.ok) {
          var mpUrl = res.subscription && res.subscription.mpInitPoint ? String(res.subscription.mpInitPoint) : '';
          var autoCopied = false;
          if (mpUrl) {
            try {
              if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(mpUrl);
                autoCopied = true;
              }
            } catch (_eClip) {}
            if (!autoCopied) {
              try {
                var taTmp = document.createElement('textarea');
                taTmp.value = mpUrl;
                taTmp.style.position = 'fixed';
                taTmp.style.opacity = '0';
                document.body.appendChild(taTmp);
                taTmp.select();
                autoCopied = Boolean(document.execCommand('copy'));
                document.body.removeChild(taTmp);
              } catch (_eClip2) {}
            }
          }
          showFeedback(
            autoCopied ? '📋 Link de pago de Mercado Pago generado y copiado al portapapeles.' : res.message,
            false
          );
          await reloadSuperAdminData(true);
          if (mpUrl) {
            var urlsNow = tObj ? resolveTenantPublicUrls(tObj) : { erpUrl: '', carritoUrl: '' };
            var visNow = tObj ? getTenantModuleVisibility(tObj) : { hasCarrito: false };
            var waNum = String((tObj && tObj.branding && tObj.branding.whatsappDigits) || '').replace(/\D/g, '');
            var waShareUrl =
              'https://wa.me/' +
              waNum +
              '?text=' +
              encodeURIComponent(
                '¡Hola! Te compartimos el enlace de adhesión al abono mensual de ' +
                  ((tObj && tObj.fantasy_name) || slug) +
                  ' por débito automático de Mercado Pago (' +
                  amountTxt +
                  '):\n' +
                  mpUrl +
                  (urlsNow.erpUrl ? '\n\n🖥️ Acceso al Sistema: ' + urlsNow.erpUrl : '') +
                  (visNow.hasCarrito && urlsNow.carritoUrl ? '\n🛒 Carrito Web: ' + urlsNow.carritoUrl : '')
              );
            await openMiniSistemaDialog({
              badge: 'LINK MERCADO PAGO',
              title: 'Link de Adhesión Listo — ' + ((tObj && tObj.fantasy_name) || slug),
              messageHtml:
                '<div style="display:grid;gap:0.75rem;">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">' +
                    '<div><strong>Abono mensual:</strong> ' + esc(amountTxt) + '</div>' +
                    (autoCopied
                      ? '<span style="background:#dcfce7;color:#065f46;font-size:0.75rem;font-weight:800;padding:0.2rem 0.6rem;border-radius:999px;">✓ Copiado al portapapeles</span>'
                      : '') +
                  '</div>' +
                  '<div style="display:grid;grid-template-columns:1fr auto;gap:0.45rem;align-items:center;">' +
                    '<input type="text" readonly class="ms-sa-input" value="' + esc(mpUrl) + '" onclick="this.select()" style="font-size:0.8rem;font-weight:700;color:#0f766e;">' +
                    '<button type="button" class="ms-sa-btn" data-copy-url="' + esc(mpUrl) + '" style="white-space:nowrap;">📋 Copiar</button>' +
                  '</div>' +
                  '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem;">' +
                    '<a class="ms-sa-btn" href="' + esc(waShareUrl) + '" target="_blank" style="text-align:center;justify-content:center;">📲 Enviar por WhatsApp</a>' +
                    '<a class="ms-sa-btn ms-sa-btn--outline" href="' + esc(mpUrl) + '" target="_blank" style="text-align:center;justify-content:center;">🔗 Abrir Link MP</a>' +
                  '</div>' +
                '</div>',
              confirmLabel: 'Cerrar',
              hideCancel: true
            });
          }
        } else {
          var errMp = (res && res.message) || 'Error generando link de Mercado Pago.';
          showFeedback(errMp, true);
          await openMiniSistemaDialog({
            danger: true,
            badge: 'MERCADO PAGO',
            title: 'No se pudo generar el link de adhesión',
            message: errMp,
            confirmLabel: 'Entendido',
            hideCancel: true
          });
        }
      });
    });

    bodyEl.querySelectorAll('[data-reprov-opt1]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-reprov-opt1');
        var res = await apiSuperAdmin('POST', { action: 'reprovision_option1_domain', slug: slug });
        showFeedback((res && res.message) || 'Proceso ejecutado.', !(res && res.ok));
        await reloadSuperAdminData(true);
      });
    });

    bodyEl.querySelectorAll('[data-toggle-status]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-toggle-status');
        var curr = btn.getAttribute('data-curr-status');
        var next = curr === 'active' ? 'suspended' : 'active';
        var res = await apiSuperAdmin('POST', {
          action: 'update_tenant',
          slug: slug,
          status: next
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-delete-tenant]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-delete-tenant');
        var tName = btn.getAttribute('data-tenant-name') || slug;
        if (!slug) return;
        var okDel = await openMiniSistemaDialog({
          badge: 'ELIMINAR COMERCIO',
          title: 'Eliminar comercio habilitado',
          message:
            '¿Eliminar definitivamente "' +
            tName +
            '" (/' +
            slug +
            ')? Se borrará el registro del comercio, sus usuarios y toda su base de datos aislada. Esta acción no se puede deshacer.',
          confirmLabel: '🗑️ Eliminar Comercio',
          danger: true
        });
        if (!okDel) return;
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'delete_tenant',
          slug: slug
        });
        btn.disabled = false;
        if (res && res.ok) {
          if (STATE_SA.lastCreatedDemoBanner && STATE_SA.lastCreatedDemoBanner.slug === slug) {
            STATE_SA.lastCreatedDemoBanner = null;
          }
          showFeedback(res.message || 'Comercio eliminado correctamente.', false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo eliminar el comercio.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-tenant-actividad]').forEach(function (sel) {
      sel.addEventListener('change', async function () {
        var slug = sel.getAttribute('data-tenant-actividad');
        var act = sel.value;
        sel.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'update_tenant',
          slug: slug,
          actividadNegocio: act
        });
        sel.disabled = false;
        if (res && res.ok) {
          showFeedback('Actividad de "' + slug + '" actualizada a ' + act.toUpperCase() + '.', false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo actualizar la actividad.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-save-tenant-maxusers]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-save-tenant-maxusers');
        var inp = bodyEl.querySelector('[data-tenant-maxusers-inp="' + slug + '"]');
        var maxU = Math.max(0, Math.min(500, Math.round(Number((inp && inp.value) || 0))));
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'update_tenant',
          slug: slug,
          maxUsers: maxU
        });
        btn.disabled = false;
        if (res && res.ok) {
          showFeedback(
            maxU > 0
              ? 'Cupo máximo de "' + slug + '" actualizado a ' + maxU + ' usuarios.'
              : 'Cupo de usuarios de "' + slug + '" configurado sin límite.',
            false
          );
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo actualizar el cupo de usuarios.', true);
        }
      });
    });

    bodyEl.querySelectorAll('[data-save-tenant-cajas]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-save-tenant-cajas');
        var inp = bodyEl.querySelector('[data-tenant-cajas-inp="' + slug + '"]');
        var cajasN = Math.max(0, Math.min(20, Math.round(Number((inp && inp.value) || 0))));
        btn.disabled = true;
        var res = await apiSuperAdmin('POST', {
          action: 'update_tenant',
          slug: slug,
          cajasCount: cajasN
        });
        btn.disabled = false;
        if (res && res.ok) {
          showFeedback(
            cajasN > 0
              ? 'Cajas habilitadas de "' + slug + '" actualizadas a ' + cajasN + (cajasN === 1 ? ' caja.' : ' cajas.')
              : 'Cajas POS deshabilitadas para "' + slug + '".',
            false
          );
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudo actualizar la cantidad de cajas.', true);
        }
      });
    });

    // Gestión de Módulos Habilitados de un comercio existente
    bodyEl.querySelectorAll('[data-manage-modules]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var slug = btn.getAttribute('data-manage-modules');
        var tenants = (STATE_SA.data && STATE_SA.data.tenants) || [];
        var targetT = tenants.find(function (t) { return t.slug === slug; });
        if (!targetT) return;
        var enList = Array.isArray(targetT.enabled_modules) ? targetT.enabled_modules : [];
        var enSet = {};
        enList.forEach(function (k) { enSet[String(k || '').trim().toLowerCase()] = true; });
        var selMap = {};
        ((STATE_SA.data && STATE_SA.data.commercialModules) || []).forEach(function (m) {
          var subs = getModuleSubmodules(m);
          var hasAnyChild = subs.some(function (s) {
            return enSet[s.key.toLowerCase()] || (s.key === 'facturacion:caja' && enList.some(function (ek) { return /^facturacion:caja\d+$/i.test(ek); }));
          });
          if (subs.length === 0) {
            if (enSet[m.key.toLowerCase()]) selMap[m.key] = true;
          } else {
            subs.forEach(function (s) {
              var isCaja = s.key === 'facturacion:caja';
              var hasSub = isCaja
                ? enList.some(function (ek) { return /^facturacion:caja\d+$/i.test(ek); }) || Boolean(enSet['facturacion:caja'])
                : Boolean(enSet[s.key.toLowerCase()]);
              if (hasSub || (!hasAnyChild && enSet[m.key.toLowerCase()])) {
                selMap[s.key] = true;
              }
            });
          }
        });
        STATE_SA.managingUsersSlug = null;
        STATE_SA.managingModulesSlug = slug;
        STATE_SA.managingModulesSelected = selMap;
        renderBody();
      });
    });

    var backFromMods = bodyEl.querySelector('#ms-sa-back-tenants-mods');
    if (backFromMods) {
      backFromMods.addEventListener('click', function () {
        STATE_SA.managingModulesSlug = null;
        renderBody();
      });
    }

    bodyEl.querySelectorAll('[data-tm-mod-chk]').forEach(function (chk) {
      if (chk.getAttribute('data-tm-indeterminate') === '1') {
        chk.indeterminate = true;
      }
      chk.addEventListener('change', function () {
        var mKey = chk.getAttribute('data-tm-mod-chk');
        var mod = ((STATE_SA.data && STATE_SA.data.commercialModules) || []).find(function (x) { return x.key === mKey; });
        if (!mod) return;
        var nextVal = Boolean(chk.checked);
        var subs = getModuleSubmodules(mod);
        if (subs.length > 0) {
          subs.forEach(function (s) {
            STATE_SA.managingModulesSelected[s.key] = nextVal;
          });
        } else {
          STATE_SA.managingModulesSelected[mKey] = nextVal;
        }
        renderBody();
      });
    });

    bodyEl.querySelectorAll('[data-tm-sub-chk]').forEach(function (sChk) {
      sChk.addEventListener('change', function () {
        var sKey = sChk.getAttribute('data-tm-sub-chk');
        STATE_SA.managingModulesSelected[sKey] = Boolean(sChk.checked);
        renderBody();
      });
    });

    var saveTenantModsBtn = bodyEl.querySelector('#ms-sa-save-tmods-btn');
    if (saveTenantModsBtn) {
      saveTenantModsBtn.addEventListener('click', async function () {
        var slug = STATE_SA.managingModulesSlug;
        if (!slug) return;
        var allMods = (STATE_SA.data && STATE_SA.data.commercialModules) || [];
        var selectedSubKeys = [];
        var selectedModKeys = [];
        allMods.forEach(function (m) {
          var subs = getModuleSubmodules(m);
          var anyOn = subs.length === 0 ? Boolean(STATE_SA.managingModulesSelected[m.key]) : false;
          subs.forEach(function (s) {
            if (STATE_SA.managingModulesSelected[s.key]) {
              selectedSubKeys.push(s.key);
              anyOn = true;
            }
          });
          if (anyOn) selectedModKeys.push(m.key);
        });
        saveTenantModsBtn.disabled = true;
        saveTenantModsBtn.textContent = '⏳ Guardando...';
        var res = await apiSuperAdmin('POST', {
          action: 'update_tenant',
          slug: slug,
          commercialModuleKeys: selectedModKeys,
          selectedSubmoduleKeys: selectedSubKeys
        });
        saveTenantModsBtn.disabled = false;
        saveTenantModsBtn.textContent = '💾 Guardar Módulos';
        if (res && res.ok) {
          showFeedback('Módulos de "' + slug + '" actualizados (' + selectedModKeys.length + ' módulos · ' + selectedSubKeys.length + ' submódulos).', false);
          STATE_SA.managingModulesSlug = null;
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudieron actualizar los módulos.', true);
        }
      });
    }

    // Tab Credenciales AFIP + Secretos
    bodyEl.querySelectorAll('[data-open-afip-tenant]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var slug = btn.getAttribute('data-open-afip-tenant') || 'minisistema';
        STATE_SA.afipSelectedSlug = slug;
        var res = await apiSuperAdmin('GET', { action: 'tenant_afip', slug: slug });
        if (res && res.ok) {
          STATE_SA.afipTenantInfo = res;
        }
        openSuperAdminView('secrets');
      });
    });

    var afipSlugSelect = bodyEl.querySelector('#ms-sa-afip-slug');
    if (afipSlugSelect) {
      afipSlugSelect.addEventListener('change', async function () {
        var slug = afipSlugSelect.value || 'minisistema';
        STATE_SA.afipSelectedSlug = slug;
        var res = await apiSuperAdmin('GET', { action: 'tenant_afip', slug: slug });
        if (res && res.ok) {
          STATE_SA.afipTenantInfo = res;
        }
        renderBody();
      });
    }

    var openArcaModBtn = bodyEl.querySelector('#ms-sa-open-arca-module');
    if (openArcaModBtn) {
      openArcaModBtn.addEventListener('click', function () {
        var arcaNavBtn = document.querySelector('[data-open-section="sec-admin-comprobantes"]');
        if (arcaNavBtn) {
          arcaNavBtn.click();
        } else {
          var menuSec = document.getElementById('sec-menu-superadmin');
          var detailSec = document.getElementById('sec-superadmin-detail');
          if (menuSec) menuSec.hidden = true;
          if (detailSec) detailSec.hidden = true;
          var arcaSec = document.getElementById('sec-admin-comprobantes');
          if (arcaSec) arcaSec.hidden = false;
        }
      });
    }

    var afipCertFile = bodyEl.querySelector('#ms-sa-afip-cert-file');
    if (afipCertFile) {
      afipCertFile.addEventListener('change', function () {
        if (afipCertFile.files && afipCertFile.files[0]) {
          var r = new FileReader();
          r.onload = function () {
            var txtEl = bodyEl.querySelector('#ms-sa-afip-cert-txt');
            if (txtEl) txtEl.value = String(r.result || '').trim();
            showFeedback('Certificado Digital .CRT cargado en el campo.', false);
          };
          r.readAsText(afipCertFile.files[0]);
        }
      });
    }

    var afipKeyFile = bodyEl.querySelector('#ms-sa-afip-key-file');
    if (afipKeyFile) {
      afipKeyFile.addEventListener('change', function () {
        if (afipKeyFile.files && afipKeyFile.files[0]) {
          var r = new FileReader();
          r.onload = function () {
            var txtEl = bodyEl.querySelector('#ms-sa-afip-key-txt');
            if (txtEl) txtEl.value = String(r.result || '').trim();
            showFeedback('Clave Privada .KEY cargada en el campo.', false);
          };
          r.readAsText(afipKeyFile.files[0]);
        }
      });
    }

    var afipForm = bodyEl.querySelector('#ms-sa-afip-form');
    if (afipForm) {
      afipForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        var fd = new FormData(afipForm);
        var slug = String(fd.get('slug') || 'minisistema').trim();
        var res = await apiSuperAdmin('POST', {
          action: 'save_tenant_afip_credentials',
          slug: slug,
          cuit: String(fd.get('cuit') || '').trim(),
          titular: String(fd.get('titular') || '').trim(),
          ptoVta: String(fd.get('ptoVta') || '0002').trim(),
          entorno: String(fd.get('entorno') || 'produccion').trim(),
          certPem: String(fd.get('certPem') || '').trim(),
          keyPem: String(fd.get('keyPem') || '').trim()
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          var infoRes = await apiSuperAdmin('GET', { action: 'tenant_afip', slug: slug });
          if (infoRes && infoRes.ok) {
            STATE_SA.afipTenantInfo = infoRes;
          }
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'Error al guardar credenciales AFIP / ARCA.', true);
        }
      });
    }

    var testMpBtn = bodyEl.querySelector('#ms-sa-test-mp-btn');
    if (testMpBtn) {
      testMpBtn.addEventListener('click', async function () {
        testMpBtn.disabled = true;
        var res = await apiSuperAdmin('POST', { action: 'test_mp_connection' });
        testMpBtn.disabled = false;
        if (res && res.ok) {
          showFeedback(res.message, false);
          await openMiniSistemaDialog({
            badge: 'MERCADO PAGO',
            title: 'Conexión verificada',
            message: res.message,
            confirmLabel: 'Aceptar',
            hideCancel: true
          });
        } else {
          var errMsg = (res && res.message) || 'No se pudo verificar la conexión con Mercado Pago.';
          showFeedback(errMsg, true);
          await openMiniSistemaDialog({
            danger: true,
            badge: 'MERCADO PAGO',
            title: 'Error de conexión',
            message: errMsg,
            confirmLabel: 'Entendido',
            hideCancel: true
          });
        }
      });
    }

    var secretsForm = bodyEl.querySelector('#ms-sa-secrets-form');
    if (secretsForm) {
      secretsForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        var fd = new FormData(secretsForm);
        var secrets = {};
        [
          'mp_access_token',
          'mp_public_key',
          'github_token',
          'github_owner',
          'vercel_token',
          'vercel_team_id',
          'ml_client_id',
          'ml_client_secret'
        ].forEach(function (k) {
          var v = String(fd.get(k) || '').trim();
          if (v !== '' || k === 'mp_public_key' || k === 'github_owner' || k === 'vercel_team_id' || k === 'ml_client_id') {
            secrets[k] = v;
          }
        });
        var res = await apiSuperAdmin('POST', {
          action: 'save_platform_secrets',
          secrets: secrets
        });
        if (res && res.ok) {
          showFeedback(res.message, false);
          await reloadSuperAdminData(true);
        } else {
          showFeedback((res && res.message) || 'No se pudieron guardar las credenciales.', true);
        }
      });
    }
  }

  function bindGlobalNavIntegration() {
    if (window.__MS_SA_NAV_BOUND__) return;
    window.__MS_SA_NAV_BOUND__ = true;

    window.addEventListener('ms:client-saved', async function (ev) {
      var savedCli = ev && ev.detail && ev.detail.client;
      if (!savedCli || !savedCli.id) return;
      await ensureSaClientesLoaded(true);
      if (STATE_SA.activeView === 'new' || STATE_SA.activeView === 'pricing') {
        STATE_SA.enableClientId = String(savedCli.id);
        renderBody();
      } else if (STATE_SA.activeView === 'quotes' && STATE_SA.quotesSubMode === 'editor') {
        applySaClientToQuoteDraft(savedCli);
        renderBody();
      }
    });

    document.addEventListener(
      'click',
      function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== 'function') return;

        var homeBtn = target.closest(
          '#topbar-home-btn, #btn-topbar-back-facturacion, [data-open-section], #ms-megasistemas-home-card, #ms-minisistemas-medida-home-card, #ms-appcadi-home-card, #ms-campodirecto-home-card, #ms-clubfidel-home-card, #ms-cv-home-card, #ms-personal-home-card, #ms-turnos-home-card, #ms-inmo-home-card, #ms-micontador-home-card, #ms-gestion-consultorios-home-card, #ms-gestion-web-home-card'
        );
        if (homeBtn) {
          var menuSec = document.getElementById('sec-menu-superadmin');
          var detailSec = document.getElementById('sec-superadmin-detail');
          var isSaActive = (menuSec && !menuSec.hidden) || (detailSec && !detailSec.hidden);

          if (homeBtn.id === 'btn-topbar-back-facturacion' && isSaActive) {
            ev.preventDefault();
            ev.stopPropagation();
            if (detailSec && !detailSec.hidden) {
              openSuperAdminView('menu');
            } else {
              closeSuperAdminSectionsToHome();
            }
            return;
          }

          if (menuSec) menuSec.hidden = true;
          if (detailSec) detailSec.hidden = true;
        }
      },
      true
    );
  }

  function bindSuperAdminCardEvents(card) {
    if (!card || card.__msBound) return;
    card.__msBound = true;
    card.addEventListener('click', function () {
      openSuperAdminView('menu');
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openSuperAdminView('menu');
      }
    });
  }

  function syncSuperAdminEntrypointVisibility() {
    bindGlobalNavIntegration();
    var allowed = isDanielGeneralAdmin();
    var existingBtn = document.getElementById('ms-open-superadmin-btn');
    if (existingBtn) {
      existingBtn.remove();
    }

    var inicioGrid = document.querySelector('#sec-inicio .modules-grid');
    var existingCard = document.getElementById('ms-superadmin-home-card');
    if (allowed && inicioGrid && !existingCard) {
      var card = document.createElement('article');
      card.id = 'ms-superadmin-home-card';
      card.className = 'module-card';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.style.border = '2px solid #56D7A1';
      card.style.background = 'linear-gradient(135deg, #112D3A 0%, #183f52 100%)';
      card.style.color = '#FFFFFF';
      card.style.cursor = 'pointer';
      card.innerHTML =
        '<div class="module-icon" aria-hidden="true" style="background:#56D7A1;color:#112D3A;">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>' +
          '</svg>' +
        '</div>' +
        '<h3 style="margin:0;color:#FFFFFF;">Administrador General</h3>';
      bindSuperAdminCardEvents(card);
      inicioGrid.insertBefore(card, inicioGrid.firstChild);
      existingCard = card;
    } else if (existingCard) {
      bindSuperAdminCardEvents(existingCard);
      existingCard.hidden = !allowed;
      existingCard.style.display = allowed ? '' : 'none';
      if (allowed && inicioGrid && inicioGrid.firstElementChild !== existingCard) {
        inicioGrid.insertBefore(existingCard, inicioGrid.firstElementChild);
      }
    }

    if (allowed && window.__MS_PENDING_HOME_CARD__ === 'ms-superadmin-home-card') {
      window.__MS_PENDING_HOME_CARD__ = '';
      openSuperAdminView('menu');
    }
  }

  window.__SUPERADMIN_REFRESH_CRM_BADGE__ = function () {
    // Mantenido por compatibilidad; las tarjetas .module-card no muestran pills según regla de diseño
  };

  syncSuperAdminEntrypointVisibility();
  setInterval(syncSuperAdminEntrypointVisibility, 900);
  document.addEventListener('DOMContentLoaded', syncSuperAdminEntrypointVisibility);
  window.addEventListener('pageshow', syncSuperAdminEntrypointVisibility);
})();
