/* ============================================================================
 * MiniSistema — Motor y Mesa Interactiva de Truco Argentino (Compartido ERP + App)
 * ============================================================================
 * - Pre-DNI / Pre-inicio: muestra 6 cartas boca abajo como recién repartidas.
 * - Al ingresar DNI (o "Jugar ahora" en App): reparte y revela las 3 cartas del usuario,
 *   sortea quién es Mano (si es la Máquina, pone su primera carta; si es el Usuario, espera),
 *   y habilita Envido / Real Envido / Falta Envido + Truco / Quiero Re Truco / Quiero Vale Cuatro
 *   + juego directo de las 3 cartas.
 * - Al ganar el usuario, el backend sortea un premio aleatorio del sector Premios Aleatorios
 *   y emite el código TR-0001 (o TR-DEMO-xxxx para DNI de prueba).
 * ============================================================================ */
(function () {
  if (window.MS_TRUCO) return;

  var PALO_LABELS = {
    espada: 'Espadas',
    basto: 'Bastos',
    oro: 'Oros',
    copa: 'Copas'
  };

  var PALO_COLORS = {
    espada: '#1d4ed8',
    basto: '#15803d',
    oro: '#b45309',
    copa: '#b91c1c'
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanDni(v) {
    return String(v || '').replace(/\D/g, '').slice(0, 10);
  }

  // Jerarquía oficial del Truco Argentino (mayor número = gana)
  function cardTrucoRank(card) {
    if (!card) return 0;
    var v = Number(card.valor);
    var p = String(card.palo || '');
    if (v === 1 && p === 'espada') return 14;
    if (v === 1 && p === 'basto') return 13;
    if (v === 7 && p === 'espada') return 12;
    if (v === 7 && p === 'oro') return 11;
    if (v === 3) return 10;
    if (v === 2) return 9;
    if (v === 1) return 8; // 1 oro / 1 copa
    if (v === 12) return 7;
    if (v === 11) return 6;
    if (v === 10) return 5;
    if (v === 7) return 4; // 7 basto / 7 copa
    if (v === 6) return 3;
    if (v === 5) return 2;
    return 1; // 4
  }

  function envidoCardVal(v) {
    var n = Number(v);
    return n >= 10 ? 0 : n;
  }

  function calcEnvidoScore(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return 0;
    var best = 0;
    for (var i = 0; i < cards.length; i++) {
      var single = envidoCardVal(cards[i].valor);
      if (single > best) best = single;
      for (var j = i + 1; j < cards.length; j++) {
        if (cards[i].palo === cards[j].palo) {
          var pair = 20 + envidoCardVal(cards[i].valor) + envidoCardVal(cards[j].valor);
          if (pair > best) best = pair;
        }
      }
    }
    return best;
  }

  function suitSvg(palo, size) {
    var s = size || 28;
    if (palo === 'espada') {
      return (
        '<svg width="' + s + '" height="' + s + '" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
          '<path d="M16 3L19.5 9V21H12.5V9L16 3Z" fill="#2563eb" stroke="#1e3a8a" stroke-width="1.5" stroke-linejoin="round"/>' +
          '<line x1="16" y1="6" x2="16" y2="20" stroke="#93c5fd" stroke-width="1.3"/>' +
          '<rect x="9" y="20.5" width="14" height="3" rx="1.5" fill="#d97706" stroke="#92400e" stroke-width="1.2"/>' +
          '<rect x="14.2" y="23.5" width="3.6" height="5" rx="1" fill="#78350f"/>' +
          '<circle cx="16" cy="29" r="1.8" fill="#d97706"/>' +
        '</svg>'
      );
    }
    if (palo === 'basto') {
      return (
        '<svg width="' + s + '" height="' + s + '" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
          '<path d="M13 28L12 10C12 6.5 14 4 16 4C18 4 20 6.5 20 10L19 28H13Z" fill="#16a34a" stroke="#14532d" stroke-width="1.5"/>' +
          '<path d="M11 11L13.5 13M21 15L18.5 17M11.5 20L14 21.5" stroke="#14532d" stroke-width="1.6" stroke-linecap="round"/>' +
          '<ellipse cx="16" cy="9" rx="1.6" ry="2.2" fill="#86efac" opacity="0.7"/>' +
        '</svg>'
      );
    }
    if (palo === 'oro') {
      return (
        '<svg width="' + s + '" height="' + s + '" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
          '<circle cx="16" cy="16" r="11" fill="#f59e0b" stroke="#92400e" stroke-width="1.8"/>' +
          '<circle cx="16" cy="16" r="7.5" fill="#fde68a" stroke="#b45309" stroke-width="1.3"/>' +
          '<circle cx="16" cy="16" r="3" fill="#d97706"/>' +
        '</svg>'
      );
    }
    // copa
    return (
      '<svg width="' + s + '" height="' + s + '" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
        '<path d="M9 5H23V12C23 16.2 19.9 19.5 16 19.5C12.1 19.5 9 16.2 9 12V5Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.5"/>' +
        '<rect x="14.2" y="19.5" width="3.6" height="6" fill="#d97706" stroke="#7f1d1d" stroke-width="1.2"/>' +
        '<path d="M10.5 27.5H21.5L20 25H12L10.5 27.5Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.4" stroke-linejoin="round"/>' +
      '</svg>'
    );
  }

  function renderCardBackHtml(extraClass) {
    return (
      '<div class="ms-truco-card is-back ' + (extraClass || '') + '" aria-label="Carta boca abajo">' +
        '<div class="ms-truco-card-back-inner">' +
          '<div class="ms-truco-card-back-diamond"></div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCardFaceHtml(card, opts) {
    opts = opts || {};
    var p = card.palo;
    var v = card.valor;
    var color = PALO_COLORS[p] || '#111827';
    var cls = 'ms-truco-card is-face' +
      (opts.playable ? ' is-playable' : '') +
      (opts.disabled ? ' is-disabled' : '') +
      (opts.extraClass ? ' ' + opts.extraClass : '');
    var tag = opts.interactive ? 'button' : 'div';
    var attrs = opts.interactive
      ? ' type="button" data-truco-play-idx="' + opts.idx + '"' + (opts.playable ? '' : ' disabled')
      : '';
    var titleTxt = v + ' de ' + (PALO_LABELS[p] || p);
    return (
      '<' + tag + ' class="' + cls + '"' + attrs + ' title="' + esc(titleTxt) + '" aria-label="' + esc(titleTxt) + '">' +
        '<span class="ms-truco-card-corner is-top" style="color:' + color + ';">' +
          '<strong>' + esc(v) + '</strong>' +
          suitSvg(p, 14) +
        '</span>' +
        '<span class="ms-truco-card-center">' + suitSvg(p, 36) + '</span>' +
        '<span class="ms-truco-card-corner is-bot" style="color:' + color + ';">' +
          '<strong>' + esc(v) + '</strong>' +
          suitSvg(p, 14) +
        '</span>' +
      '</' + tag + '>'
    );
  }

  function injectTrucoStyles() {
    if (document.getElementById('ms-truco-styles')) return;
    var st = document.createElement('style');
    st.id = 'ms-truco-styles';
    st.textContent =
      '.ms-truco-wrap{width:100%;max-width:780px;margin:0 auto;display:flex;flex-direction:column;gap:0.85rem;}' +
      '.ms-truco-topbar{display:flex;align-items:center;justify-content:center;gap:0.65rem;flex-wrap:wrap;}' +
      '.ms-truco-dni-input{flex:1 1 220px;max-width:290px;height:46px;padding:0 1rem;border-radius:11px;border:2px solid var(--gold,#56D7A1);background:#ffffff;color:#111827;font-size:1.05rem;font-weight:800;letter-spacing:0.06em;text-align:center;box-sizing:border-box;}' +
      '.ms-truco-dni-input::placeholder{color:#6b7280;font-weight:600;letter-spacing:0.02em;}' +
      '.ms-truco-start-btn{min-width:210px;height:46px;padding:0 1.4rem;border-radius:11px;border:none;background:linear-gradient(135deg,var(--gold,#d4a017),var(--gold-dark,#b45309));color:#111827;font-size:0.96rem;font-weight:900;letter-spacing:0.04em;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 6px 16px rgba(0,0,0,0.18);}' +
      '.ms-truco-start-btn:disabled{opacity:0.6;cursor:not-allowed;}' +
      '[data-brand="minisistema"] .ms-truco-start-btn{background:#56D7A1;color:#112D3A;}' +
      '.ms-truco-table{position:relative;border-radius:18px;padding:1rem 0.9rem;background:radial-gradient(ellipse at center,#195b3e 0%,#103d29 68%,#0a281b 100%);border:3px solid var(--gold,#56D7A1);box-shadow:0 14px 30px rgba(0,0,0,0.28),inset 0 0 36px rgba(0,0,0,0.35);color:#ffffff;display:flex;flex-direction:column;gap:0.75rem;}' +
      '.ms-truco-hud{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:0.5rem;padding:0.45rem 0.7rem;border-radius:10px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.14);font-size:0.84rem;font-weight:800;}' +
      '.ms-truco-hud-side{display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;}' +
      '.ms-truco-hud-side.is-right{justify-content:flex-end;text-align:right;}' +
      '.ms-truco-mano-tag{padding:0.14rem 0.48rem;border-radius:6px;background:var(--gold,#56D7A1);color:#111827;font-size:0.7rem;font-weight:900;letter-spacing:0.04em;text-transform:uppercase;}' +
      '.ms-truco-score-pill{font-variant-numeric:tabular-nums;color:#fde68a;}' +
      '.ms-truco-status{text-align:center;min-height:36px;padding:0.48rem 0.85rem;border-radius:10px;background:rgba(0,0,0,0.32);border:1px solid rgba(255,255,255,0.15);font-size:0.9rem;font-weight:800;color:#ffffff;display:flex;align-items:center;justify-content:center;}' +
      '.ms-truco-status.is-alert{background:rgba(212,160,23,0.24);border-color:var(--gold,#56D7A1);color:#fef08a;}' +
      '.ms-truco-hand-row{display:flex;justify-content:center;align-items:center;gap:0.65rem;min-height:112px;}' +
      '.ms-truco-arena{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.55rem;padding:0.6rem 0.45rem;border-radius:12px;background:rgba(0,0,0,0.18);border:1px dashed rgba(255,255,255,0.18);min-height:122px;align-items:center;}' +
      '.ms-truco-baza{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.3rem;min-height:108px;}' +
      '.ms-truco-baza-cards{display:flex;align-items:center;justify-content:center;gap:0.3rem;min-height:92px;}' +
      '.ms-truco-card{width:76px;height:110px;border-radius:9px;box-sizing:border-box;position:relative;flex-shrink:0;transition:transform 0.16s ease,box-shadow 0.16s ease,opacity 0.16s ease;user-select:none;}' +
      '.ms-truco-card.is-mini{width:62px;height:90px;border-radius:8px;}' +
      '.ms-truco-card.is-back{background:linear-gradient(135deg,#112D3A 0%,#1d4b5f 100%);border:2.5px solid #f8fafc;padding:5px;box-shadow:0 5px 12px rgba(0,0,0,0.35);}' +
      '.ms-truco-card-back-inner{width:100%;height:100%;border-radius:5px;border:1.5px solid var(--gold,#56D7A1);background:repeating-linear-gradient(45deg,rgba(255,255,255,0.08) 0 5px,transparent 5px 10px);display:flex;align-items:center;justify-content:center;}' +
      '.ms-truco-card-back-diamond{width:22px;height:22px;transform:rotate(45deg);border:2px solid var(--gold,#56D7A1);background:rgba(86,215,161,0.18);}' +
      '.ms-truco-card.is-face{background:#fffdf7;border:2px solid #d6cbb5;padding:0;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 14px rgba(0,0,0,0.3);}' +
      '.ms-truco-card.is-playable{cursor:pointer;border-color:var(--gold,#56D7A1);}' +
      '.ms-truco-card.is-playable:hover{transform:translateY(-8px) scale(1.03);box-shadow:0 12px 22px rgba(0,0,0,0.42);}' +
      '.ms-truco-card.is-disabled{opacity:0.78;cursor:default;}' +
      '.ms-truco-card-corner{position:absolute;display:flex;flex-direction:column;align-items:center;line-height:1;font-weight:900;font-size:0.86rem;gap:1px;}' +
      '.ms-truco-card.is-mini .ms-truco-card-corner{font-size:0.76rem;}' +
      '.ms-truco-card-corner.is-top{top:4px;left:5px;}' +
      '.ms-truco-card-corner.is-bot{bottom:4px;right:5px;transform:rotate(180deg);}' +
      '.ms-truco-card-center{display:flex;align-items:center;justify-content:center;}' +
      '.ms-truco-card.is-mini .ms-truco-card-center svg{width:26px;height:26px;}' +
      '.ms-truco-actions{display:flex;flex-direction:column;gap:0.5rem;}' +
      '.ms-truco-btn-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.5rem;}' +
      '.ms-truco-btn-row.is-resp{grid-template-columns:repeat(auto-fit,minmax(120px,1fr));}' +
      '.ms-truco-act-btn{width:100%;height:42px;padding:0 0.5rem;border-radius:10px;border:1.5px solid rgba(255,255,255,0.28);background:rgba(15,23,42,0.72);color:#ffffff;font-size:0.84rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-align:center;transition:transform 0.12s ease,background 0.12s ease,opacity 0.12s ease;}' +
      '.ms-truco-act-btn:hover:not(:disabled){background:rgba(15,23,42,0.92);border-color:var(--gold,#56D7A1);transform:translateY(-1px);}' +
      '.ms-truco-act-btn:disabled{opacity:0.38;cursor:not-allowed;transform:none;}' +
      '.ms-truco-act-btn.is-primary{background:linear-gradient(135deg,var(--gold,#d4a017),var(--gold-dark,#b45309));border-color:var(--gold,#d4a017);color:#111827;font-weight:900;}' +
      '[data-brand="minisistema"] .ms-truco-act-btn.is-primary{background:#56D7A1;border-color:#56D7A1;color:#112D3A;}' +
      '.ms-truco-act-btn.is-danger{background:rgba(185,28,28,0.82);border-color:#fca5a5;color:#ffffff;}' +
      '.ms-truco-prizes-box{display:flex;flex-direction:column;gap:0.45rem;padding:0.7rem 0.85rem;border-radius:12px;background:var(--bg-card,#ffffff);border:1px solid var(--border-subtle,#e5e7eb);}' +
      '.ms-truco-prizes-title{font-size:0.8rem;font-weight:800;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted,#64748b);}' +
      '.ms-truco-prizes-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:0.5rem;}' +
      '.ms-truco-prize-chip{display:flex;align-items:center;gap:0.5rem;padding:0.45rem 0.55rem;border-radius:9px;background:var(--bg-elevated,#f8fafc);border:1px solid var(--border-subtle,#e5e7eb);min-height:46px;box-sizing:border-box;}' +
      '.ms-truco-prize-chip img{width:34px;height:34px;object-fit:contain;border-radius:6px;background:#ffffff;border:1px solid var(--border-subtle,#e5e7eb);flex-shrink:0;}' +
      '.ms-truco-prize-chip-ico{width:34px;height:34px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;background:#112D3A;color:#56D7A1;font-weight:900;font-size:0.72rem;flex-shrink:0;}' +
      '.ms-truco-prize-chip-name{font-size:0.8rem;font-weight:800;color:var(--text-primary,#111827);line-height:1.2;}' +
      '@media (max-width:520px){' +
        '.ms-truco-card{width:66px;height:96px;}' +
        '.ms-truco-card.is-mini{width:52px;height:76px;}' +
        '.ms-truco-act-btn{font-size:0.76rem;height:40px;padding:0 0.3rem;}' +
        '.ms-truco-table{padding:0.75rem 0.55rem;}' +
      '}';
    document.head.appendChild(st);
  }

  function resolveOpponentBrandName(opts) {
    if (opts && opts.brandName && String(opts.brandName).trim()) {
      return String(opts.brandName).trim();
    }
    var boot = (typeof window !== 'undefined' && window.__ERP_TENANT_BOOT__) || {};
    var brand = (typeof window !== 'undefined' && window.ERP_BRAND) || {};
    var docEl = typeof document !== 'undefined' ? document.documentElement : null;
    var dataBrand = (docEl && docEl.getAttribute('data-brand')) || '';
    var dataTenant = (docEl && docEl.getAttribute('data-tenant')) || '';
    var host = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
    var slug = String(boot.slug || brand.slug || dataTenant || '').trim().toLowerCase();

    if (
      slug === 'casanueva' ||
      brand.isCasaNueva ||
      dataBrand === 'casanueva' ||
      /(^|\.)cn\.com\.ar$/i.test(host)
    ) {
      return 'Casa Nueva Super';
    }
    if (
      slug === 'paseoalberdi' ||
      brand.isPaseoAlberdi ||
      dataBrand === 'paseo-alberdi' ||
      /paseoalberdi/i.test(host)
    ) {
      return 'Paseo Alberdi';
    }
    if (boot.isBase || slug === 'minisistema') {
      return 'MiniSistema';
    }
    var customName = String(
      boot.fantasyName || boot.businessName || brand.name || brand.fullName || ''
    ).trim();
    if (customName) {
      if (/^casa nueva(\s+supermercado)?$/i.test(customName)) {
        return 'Casa Nueva Super';
      }
      return customName;
    }
    return 'MiniSistema';
  }

  function mount(containerEl, opts) {
    if (!containerEl) return null;
    injectTrucoStyles();
    opts = opts || {};

    var apiUrl = opts.apiUrl || '/sistema/api/juegos.php';
    var mode = opts.mode === 'app' ? 'app' : 'kiosco';
    var fixedDni = cleanDni(opts.clientDni || '');
    var clientInfo = opts.clientInfo || {};
    var opponentName = resolveOpponentBrandName(opts);
    var premiosActivos = Array.isArray(opts.premios)
      ? opts.premios.filter(function (p) { return p && p.tipo !== 'siga_participando'; })
      : [];

    var state = {
      phase: 'idle', // 'idle' | 'loading' | 'playing' | 'awaiting_user_response' | 'finishing'
      handToken: '',
      esDemo: false,
      aiIsMano: false,
      userCards: [],
      aiCards: [],
      userPlayed: [false, false, false],
      aiPlayed: [false, false, false],
      rounds: [
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null }
      ],
      roundIdx: 0,
      turn: 'user', // 'user' | 'ai'
      envidoResolved: false,
      envidoChain: [], // e.g. ['envido', 'real_envido']
      envidoUserPts: 0,
      envidoAiPts: 0,
      trucoLevel: 0, // 0=none, 1=truco(2), 2=retruco(3), 3=vale4(4)
      trucoHolder: 'both', // 'both' | 'user' | 'ai' (quién tiene el quiero para subir)
      pendingPrompt: null, // { kind: 'envido'|'truco', nextOptions: [], label: '', callType: '' }
      statusText: mode === 'app' && fixedDni.length >= 6
        ? 'Presioná "Jugar ahora" para dar vuelta tus cartas'
        : 'Ingresá tu DNI para dar vuelta tus cartas',
      statusAlert: false,
      busyAi: false,
      trucoWinner: null,
      trucoUserPts: 0,
      trucoAiPts: 0,
      destroyed: false
    };

    function resetToIdle(keepStatus) {
      state.phase = 'idle';
      state.handToken = '';
      state.aiIsMano = false;
      state.userCards = [];
      state.aiCards = [];
      state.userPlayed = [false, false, false];
      state.aiPlayed = [false, false, false];
      state.rounds = [
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null }
      ];
      state.roundIdx = 0;
      state.turn = 'user';
      state.envidoResolved = false;
      state.envidoChain = [];
      state.envidoUserPts = 0;
      state.envidoAiPts = 0;
      state.trucoLevel = 0;
      state.trucoHolder = 'both';
      state.pendingPrompt = null;
      state.busyAi = false;
      state.trucoWinner = null;
      state.trucoUserPts = 0;
      state.trucoAiPts = 0;
      state.statusAlert = false;
      if (!keepStatus) {
        state.statusText = mode === 'app' && fixedDni.length >= 6
          ? 'Presioná "Jugar ahora" para dar vuelta tus cartas'
          : 'Ingresá tu DNI para dar vuelta tus cartas';
      }
      render();
      if (mode === 'kiosco') {
        var inp = containerEl.querySelector('#ms-truco-dni-input');
        if (inp) {
          inp.value = '';
          setTimeout(function () { try { inp.focus(); } catch (_e) {} }, 60);
        }
      }
    }

    function calcEnvidoChainPoints(chain, accepted) {
      if (!chain || chain.length === 0) return 0;
      var hasFalta = chain.indexOf('falta_envido') >= 0;
      if (!accepted) {
        if (chain.length === 1) return 1;
        var prev = chain.slice(0, chain.length - 1);
        var sumPrev = 0;
        for (var i = 0; i < prev.length; i++) {
          sumPrev += prev[i] === 'real_envido' ? 3 : 2;
        }
        return Math.max(1, sumPrev);
      }
      if (hasFalta) return 15;
      var total = 0;
      for (var k = 0; k < chain.length; k++) {
        total += chain[k] === 'real_envido' ? 3 : 2;
      }
      return total;
    }

    function trucoLevelPoints(lvl) {
      if (lvl === 1) return 2;
      if (lvl === 2) return 3;
      if (lvl === 3) return 4;
      return 1;
    }

    function canUserSingEnvido() {
      if (state.phase !== 'playing' || state.busyAi) return false;
      if (state.envidoResolved) return false;
      if (state.roundIdx > 0) return false;
      if (state.rounds[0].user !== null) return false;
      if (state.trucoLevel > 0) return false;
      return state.turn === 'user';
    }

    function canUserSingTruco(targetLevel) {
      if (state.phase !== 'playing' || state.busyAi) return false;
      if (state.turn !== 'user') return false;
      if (targetLevel === 1) return state.trucoLevel === 0;
      if (targetLevel === 2) return state.trucoLevel === 1 && state.trucoHolder === 'user';
      if (targetLevel === 3) return state.trucoLevel === 2 && state.trucoHolder === 'user';
      return false;
    }

    function setStatus(txt, isAlert) {
      state.statusText = txt;
      state.statusAlert = Boolean(isAlert);
    }

    function checkTrucoHandWinner() {
      var r0 = state.rounds[0].winner;
      var r1 = state.rounds[1].winner;
      var r2 = state.rounds[2].winner;
      if (!r0) return null;

      if (r1) {
        if (r0 === 'parda' && r1 !== 'parda') return r1;
        if (r1 === 'parda' && r0 !== 'parda') return r0;
        if (r0 !== 'parda' && r0 === r1) return r0;
      }
      if (r2) {
        if (r2 !== 'parda') return r2;
        if (r0 !== 'parda') return r0;
        if (r1 !== 'parda') return r1;
        return state.aiIsMano ? 'ai' : 'user'; // 3 pardas gana Mano
      }
      return null;
    }

    function evaluateCompletedBaza(idx) {
      var r = state.rounds[idx];
      if (!r || !r.user || !r.ai) return false;
      var ru = cardTrucoRank(r.user);
      var ra = cardTrucoRank(r.ai);
      if (ru > ra) r.winner = 'user';
      else if (ra > ru) r.winner = 'ai';
      else r.winner = 'parda';

      var handWin = checkTrucoHandWinner();
      if (handWin) {
        var pts = trucoLevelPoints(state.trucoLevel);
        state.trucoWinner = handWin;
        if (handWin === 'user') state.trucoUserPts = pts;
        else state.trucoAiPts = pts;
        finishHand();
        return true;
      }

      // Pasar a siguiente baza
      state.roundIdx = idx + 1;
      state.envidoResolved = true;
      var nextLeader = r.winner === 'parda' ? (state.aiIsMano ? 'ai' : 'user') : r.winner;
      state.turn = nextLeader;
      var bazaMsg =
        r.winner === 'user'
          ? 'Ganaste la ' + (idx + 1) + 'ª baza · Tu turno'
          : r.winner === 'ai'
            ? opponentName + ' ganó la ' + (idx + 1) + 'ª baza'
            : 'Parda en la ' + (idx + 1) + 'ª baza';
      setStatus(bazaMsg, false);
      render();
      if (nextLeader === 'ai') {
        scheduleAiTurn();
      }
      return true;
    }

    function aiAvailableCards() {
      var list = [];
      for (var i = 0; i < state.aiCards.length; i++) {
        if (!state.aiPlayed[i]) {
          list.push({ idx: i, card: state.aiCards[i], rank: cardTrucoRank(state.aiCards[i]) });
        }
      }
      list.sort(function (a, b) { return a.rank - b.rank; });
      return list;
    }

    function pickAiCardIndex() {
      var avail = aiAvailableCards();
      if (avail.length === 0) return -1;
      var cur = state.rounds[state.roundIdx];
      if (cur && cur.user) {
        // Responder a carta del usuario: ganar con la mínima ganadora si existe
        var targetRank = cardTrucoRank(cur.user);
        for (var i = 0; i < avail.length; i++) {
          if (avail[i].rank > targetRank) return avail[i].idx;
        }
        // Intentar empatar (parda) si ya ganó la 1ª baza
        if (state.roundIdx > 0 && state.rounds[0].winner === 'ai') {
          for (var j = 0; j < avail.length; j++) {
            if (avail[j].rank === targetRank) return avail[j].idx;
          }
        }
        // Si no puede ganar, tirar la más baja
        return avail[0].idx;
      }
      // Máquina inicia la baza
      if (state.roundIdx === 0 && avail.length >= 2) {
        // Jugar carta intermedia o fuerte en primera
        return avail[avail.length - 1].rank >= 11 ? avail[1].idx : avail[avail.length - 1].idx;
      }
      return avail[avail.length - 1].idx;
    }

    function aiHandPowerScore() {
      var avail = aiAvailableCards();
      var sum = 0;
      for (var i = 0; i < avail.length; i++) sum += avail[i].rank;
      var avg = avail.length > 0 ? sum / avail.length : 0;
      if (state.rounds[0].winner === 'ai') avg += 2.5;
      if (state.rounds[0].winner === 'user') avg -= 2.0;
      return avg;
    }

    function scheduleAiTurn() {
      if (state.destroyed || state.phase !== 'playing') return;
      state.busyAi = true;
      render();
      setTimeout(function () {
        if (state.destroyed || state.phase !== 'playing') return;
        state.busyAi = false;

        // Si es 2ª o 3ª baza y la máquina tiene buena mano, puede cantar Truco / Re Truco
        var canAiTruco =
          state.roundIdx >= 1 &&
          state.rounds[state.roundIdx].ai === null &&
          ((state.trucoLevel === 0 && aiHandPowerScore() >= 9.5) ||
            (state.trucoLevel === 1 && state.trucoHolder === 'ai' && aiHandPowerScore() >= 11.2));

        if (canAiTruco && Math.random() < 0.42) {
          var nextLvl = state.trucoLevel + 1;
          var label = nextLvl === 1 ? '¡Truco!' : '¡Quiero Re Truco!';
          state.phase = 'awaiting_user_response';
          state.pendingPrompt = {
            kind: 'truco',
            targetLevel: nextLvl,
            label: label
          };
          setStatus(opponentName + ' canta: ' + label, true);
          render();
          return;
        }

        var aiIdx = pickAiCardIndex();
        if (aiIdx < 0) return;
        state.aiPlayed[aiIdx] = true;
        var card = state.aiCards[aiIdx];
        state.rounds[state.roundIdx].ai = card;

        if (state.rounds[state.roundIdx].user) {
          evaluateCompletedBaza(state.roundIdx);
        } else {
          state.turn = 'user';
          setStatus(
            opponentName + ' jugó ' + card.valor + ' de ' + PALO_LABELS[card.palo] + ' · Tu turno',
            false
          );
          render();
        }
      }, 550);
    }

    function handleUserPlayCard(idx) {
      if (state.phase !== 'playing' || state.busyAi || state.turn !== 'user') return;
      if (state.userPlayed[idx]) return;
      var card = state.userCards[idx];
      if (!card) return;

      state.userPlayed[idx] = true;
      state.rounds[state.roundIdx].user = card;
      if (state.roundIdx === 0 && state.rounds[0].ai !== null) {
        state.envidoResolved = true;
      }

      if (state.rounds[state.roundIdx].ai) {
        evaluateCompletedBaza(state.roundIdx);
      } else {
        state.turn = 'ai';
        setStatus('Jugaste ' + card.valor + ' de ' + PALO_LABELS[card.palo] + ' · Turno de ' + opponentName + '...', false);
        render();
        scheduleAiTurn();
      }
    }

    function resolveEnvidoShowdown() {
      var uEnv = calcEnvidoScore(state.userCards);
      var aEnv = calcEnvidoScore(state.aiCards);
      var pts = calcEnvidoChainPoints(state.envidoChain, true);
      var userWins = uEnv > aEnv || (uEnv === aEnv && !state.aiIsMano);
      state.envidoResolved = true;
      if (userWins) {
        state.envidoUserPts = pts;
        setStatus(
          '¡Ganaste el Envido! Vos: ' + uEnv + ' · ' + opponentName + ': ' + aEnv + ' (+' + pts + ' pts)',
          true
        );
      } else {
        state.envidoAiPts = pts;
        setStatus(
          'Envido para ' + opponentName + ' · Vos: ' + uEnv + ' · ' + opponentName + ': ' + aEnv + ' (+' + pts + ' pts)',
          true
        );
      }
      state.phase = 'playing';
      state.pendingPrompt = null;
      render();
      if (state.turn === 'ai') {
        scheduleAiTurn();
      }
    }

    function handleUserSingEnvido(callType) {
      if (!canUserSingEnvido()) return;
      state.envidoChain = [callType];
      state.busyAi = true;
      var callLabel =
        callType === 'falta_envido'
          ? 'Falta Envido'
          : callType === 'real_envido'
            ? 'Real Envido'
            : 'Envido';
      setStatus('Cantaste ' + callLabel + ' · Esperando respuesta...', false);
      render();

      setTimeout(function () {
        if (state.destroyed) return;
        state.busyAi = false;
        var aEnv = calcEnvidoScore(state.aiCards);

        // La máquina decide si sube, quiere o no quiere
        if (callType === 'envido' && aEnv >= 30 && Math.random() < 0.45) {
          state.envidoChain.push('real_envido');
          state.phase = 'awaiting_user_response';
          state.pendingPrompt = {
            kind: 'envido',
            callType: 'real_envido',
            label: '¡Real Envido!'
          };
          setStatus(opponentName + ' retruca: ¡Real Envido!', true);
          render();
          return;
        }
        if (callType === 'real_envido' && aEnv >= 32 && Math.random() < 0.4) {
          state.envidoChain.push('falta_envido');
          state.phase = 'awaiting_user_response';
          state.pendingPrompt = {
            kind: 'envido',
            callType: 'falta_envido',
            label: '¡Falta Envido!'
          };
          setStatus(opponentName + ' retruca: ¡Falta Envido!', true);
          render();
          return;
        }

        var threshold = callType === 'falta_envido' ? 29 : callType === 'real_envido' ? 27 : 24;
        if (aEnv >= threshold) {
          resolveEnvidoShowdown();
        } else {
          var ptsNoQuiero = calcEnvidoChainPoints(state.envidoChain, false);
          state.envidoResolved = true;
          state.envidoUserPts = ptsNoQuiero;
          setStatus(opponentName + ' dijo: No quiero (+' + ptsNoQuiero + ' pt para vos) · Seguí jugando', true);
          render();
        }
      }, 550);
    }

    function handleUserSingTruco(targetLevel) {
      if (!canUserSingTruco(targetLevel)) return;
      state.busyAi = true;
      var callLabel =
        targetLevel === 3
          ? 'Quiero Vale Cuatro'
          : targetLevel === 2
            ? 'Quiero Re Truco'
            : 'Truco';
      setStatus('Cantaste ' + callLabel + ' · Esperando respuesta...', false);
      render();

      setTimeout(function () {
        if (state.destroyed) return;
        state.busyAi = false;
        var power = aiHandPowerScore();

        // Puede retrucar si tiene mano muy fuerte
        if (targetLevel < 3 && power >= (targetLevel === 1 ? 11.3 : 12.4) && Math.random() < 0.42) {
          var aiRaise = targetLevel + 1;
          var aiLbl = aiRaise === 2 ? '¡Quiero Re Truco!' : '¡Quiero Vale Cuatro!';
          state.trucoLevel = targetLevel;
          state.phase = 'awaiting_user_response';
          state.pendingPrompt = {
            kind: 'truco',
            targetLevel: aiRaise,
            label: aiLbl
          };
          setStatus(opponentName + ' retruca: ' + aiLbl, true);
          render();
          return;
        }

        var acceptThreshold = targetLevel === 3 ? 10.2 : targetLevel === 2 ? 8.8 : 7.0;
        if (power >= acceptThreshold || Math.random() < 0.25) {
          state.trucoLevel = targetLevel;
          state.trucoHolder = 'ai';
          setStatus(opponentName + ' dijo: ¡Quiero! · Tu turno', true);
          render();
        } else {
          var pts = trucoLevelPoints(targetLevel - 1);
          state.trucoWinner = 'user';
          state.trucoUserPts = pts;
          setStatus(opponentName + ' dijo: No quiero · ¡Ganaste la mano (+' + pts + ' pts)!', true);
          finishHand();
        }
      }, 550);
    }

    function handleUserResponse(action) {
      if (state.phase !== 'awaiting_user_response' || !state.pendingPrompt) return;
      var p = state.pendingPrompt;

      if (p.kind === 'envido') {
        if (action === 'quiero') {
          resolveEnvidoShowdown();
          return;
        }
        if (action === 'no_quiero') {
          var ptsNo = calcEnvidoChainPoints(state.envidoChain, false);
          state.envidoResolved = true;
          state.envidoAiPts = ptsNo;
          state.phase = 'playing';
          state.pendingPrompt = null;
          setStatus('Dijiste No quiero (+' + ptsNo + ' pts para ' + opponentName + ') · Tu turno', false);
          render();
          if (state.turn === 'ai') scheduleAiTurn();
          return;
        }
        if (action === 'falta_envido') {
          state.envidoChain.push('falta_envido');
          state.phase = 'playing';
          state.pendingPrompt = null;
          state.busyAi = true;
          setStatus('Cantaste ¡Falta Envido! · Esperando respuesta...', false);
          render();
          setTimeout(function () {
            if (state.destroyed) return;
            state.busyAi = false;
            if (calcEnvidoScore(state.aiCards) >= 30) {
              resolveEnvidoShowdown();
            } else {
              var ptsW = calcEnvidoChainPoints(state.envidoChain, false);
              state.envidoResolved = true;
              state.envidoUserPts = ptsW;
              setStatus(opponentName + ' dijo: No quiero (+' + ptsW + ' pts para vos) · Tu turno', true);
              render();
              if (state.turn === 'ai') scheduleAiTurn();
            }
          }, 550);
          return;
        }
      }

      if (p.kind === 'truco') {
        if (action === 'quiero') {
          state.trucoLevel = p.targetLevel;
          state.trucoHolder = 'user';
          state.phase = 'playing';
          state.pendingPrompt = null;
          setStatus('Dijiste ¡Quiero! · Sigue el juego', false);
          render();
          if (state.turn === 'ai') scheduleAiTurn();
          return;
        }
        if (action === 'no_quiero') {
          var aiPts = trucoLevelPoints(p.targetLevel - 1);
          state.trucoWinner = 'ai';
          state.trucoAiPts = aiPts;
          state.pendingPrompt = null;
          setStatus('Dijiste No quiero · Gana ' + opponentName, true);
          finishHand();
          return;
        }
        if (action === 'raise_truco' && p.targetLevel < 3) {
          var nextLvl = p.targetLevel + 1;
          state.trucoLevel = p.targetLevel;
          state.trucoHolder = 'user';
          state.phase = 'playing';
          state.pendingPrompt = null;
          state.turn = 'user';
          handleUserSingTruco(nextLvl);
          return;
        }
      }
    }

    function handleGoToMazo() {
      if (state.phase !== 'playing' || state.busyAi) return;
      var pts = trucoLevelPoints(state.trucoLevel);
      state.trucoWinner = 'ai';
      state.trucoAiPts = pts;
      setStatus('Te fuiste al mazo · Gana ' + opponentName, true);
      finishHand();
    }

    async function finishHand() {
      if (state.phase === 'finishing') return;
      state.phase = 'finishing';
      state.pendingPrompt = null;
      state.busyAi = false;

      var userTotal = state.envidoUserPts + state.trucoUserPts;
      var aiTotal = state.envidoAiPts + state.trucoAiPts;
      var playerWon = userTotal > aiTotal || (userTotal === aiTotal && state.trucoWinner === 'user');

      setStatus(
        playerWon
          ? '¡GANASTE LA PARTIDA! (' + userTotal + ' a ' + aiTotal + ') · Sorteando premio...'
          : 'Gana ' + opponentName + ' (' + aiTotal + ' a ' + userTotal + ')',
        true
      );
      render();

      var resp = null;
      try {
        var r = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'truco_finish',
            handToken: state.handToken,
            playerWon: playerWon,
            summary: {
              userPoints: userTotal,
              aiPoints: aiTotal,
              envidoUserPts: state.envidoUserPts,
              envidoAiPts: state.envidoAiPts,
              trucoLevel: state.trucoLevel
            }
          })
        });
        resp = await r.json();
      } catch (_e) {
        resp = { ok: false, message: 'No se pudo conectar con el servidor.' };
      }

      if (typeof opts.onHandFinished === 'function') {
        opts.onHandFinished(resp, playerWon);
      }

      setTimeout(function () {
        if (state.destroyed) return;
        if (resp && resp.ok && resp.won && resp.codigoRecord) {
          if (typeof opts.onWin === 'function') {
            opts.onWin(resp, function () { resetToIdle(false); });
          } else {
            resetToIdle(false);
          }
        } else if (playerWon && resp && resp.ok && !resp.codigoRecord) {
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('¡Ganaste la partida de Truco! (' + userTotal + ' a ' + aiTotal + ')', function () {
              resetToIdle(false);
            });
          } else {
            resetToIdle(false);
          }
        } else if (!playerWon) {
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('Gana ' + opponentName + ' (' + aiTotal + ' a ' + userTotal + ') · ¡Gracias por participar!', function () {
              resetToIdle(false);
            });
          } else {
            resetToIdle(false);
          }
        } else {
          if (typeof opts.onNotice === 'function') {
            opts.onNotice((resp && resp.message) || 'No se pudo registrar el resultado.', function () {
              resetToIdle(false);
            });
          } else {
            resetToIdle(false);
          }
        }
      }, 650);
    }

    async function handleStartGame() {
      if (state.phase !== 'idle') return;
      var inp = containerEl.querySelector('#ms-truco-dni-input');
      var dniToPlay = mode === 'app' && fixedDni.length >= 6
        ? fixedDni
        : cleanDni(inp ? inp.value : '');

      if (dniToPlay.length < 6) {
        if (typeof opts.onToast === 'function') {
          opts.onToast('Ingresá un número de documento (DNI) válido para jugar.', true);
        }
        if (inp) inp.focus();
        return;
      }

      state.phase = 'loading';
      setStatus('Repartiendo cartas...', false);
      render();

      var resp = null;
      try {
        var r = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'truco_start',
            origen: mode === 'kiosco' ? 'kiosco_windows' : 'app',
            clienteDni: dniToPlay,
            clienteId: mode === 'app' ? (clientInfo.id || null) : null,
            clienteCodigo: mode === 'app' ? (clientInfo.codigo || '') : '',
            clienteNombre: mode === 'app' ? (clientInfo.nombre || '') : ''
          })
        });
        resp = await r.json();
      } catch (_e) {
        resp = { ok: false, message: 'No se pudo conectar con el servidor.' };
      }

      if (!resp || !resp.ok) {
        resetToIdle(false);
        if (resp && resp.limitReached) {
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('Próxima posibilidad mañana', function () {
              var di = containerEl.querySelector('#ms-truco-dni-input');
              if (di) di.focus();
            });
          }
        } else if (typeof opts.onToast === 'function') {
          opts.onToast((resp && resp.message) || 'No se pudo iniciar la partida.', true);
        }
        return;
      }

      if (Array.isArray(resp.premiosActivos) && resp.premiosActivos.length > 0) {
        premiosActivos = resp.premiosActivos;
      }

      state.phase = 'playing';
      state.handToken = String(resp.handToken || '');
      state.esDemo = Boolean(resp.esDemo);
      state.aiIsMano = Boolean(resp.aiIsMano);
      state.userCards = Array.isArray(resp.userCards) ? resp.userCards : [];
      state.aiCards = Array.isArray(resp.aiCards) ? resp.aiCards : [];
      state.userPlayed = [false, false, false];
      state.aiPlayed = [false, false, false];
      state.rounds = [
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null },
        { user: null, ai: null, winner: null }
      ];
      state.roundIdx = 0;
      state.envidoResolved = false;
      state.envidoChain = [];
      state.envidoUserPts = 0;
      state.envidoAiPts = 0;
      state.trucoLevel = 0;
      state.trucoHolder = 'both';
      state.pendingPrompt = null;
      state.turn = state.aiIsMano ? 'ai' : 'user';

      if (typeof opts.onHandStarted === 'function') {
        opts.onHandStarted(resp);
      }

      if (state.aiIsMano) {
        setStatus(opponentName + ' es Mano · Jugando primera carta...', false);
        render();
        scheduleAiTurn();
      } else {
        setStatus('Sos Mano · Elegí una carta o cantá Envido / Truco', false);
        render();
      }
    }

    function renderPrizesStripHtml() {
      if (!premiosActivos || premiosActivos.length === 0) return '';
      var itemsHtml = premiosActivos.map(function (p) {
        var thumb = p.imagenUrl
          ? '<img src="' + esc(p.imagenUrl) + '" alt="">'
          : '<span class="ms-truco-prize-chip-ico">' + esc(p.icono || '🎁') + '</span>';
        return (
          '<div class="ms-truco-prize-chip">' +
            thumb +
            '<span class="ms-truco-prize-chip-name">' + esc(p.nombre) + '</span>' +
          '</div>'
        );
      }).join('');
      return (
        '<div class="ms-truco-prizes-box">' +
          '<div class="ms-truco-prizes-title">Premios Aleatorios en Juego</div>' +
          '<div class="ms-truco-prizes-list">' + itemsHtml + '</div>' +
        '</div>'
      );
    }

    function render() {
      var showDniInput = !(mode === 'app' && fixedDni.length >= 6);
      var isIdle = state.phase === 'idle';
      var isLoading = state.phase === 'loading';
      var isPlaying = state.phase === 'playing';
      var isResp = state.phase === 'awaiting_user_response';

      // Cartas Máquina (arriba): 3 boca abajo al inicio; se ocultan las ya jugadas en mesa
      var aiCardsHtml = '';
      if (isIdle || isLoading) {
        aiCardsHtml = renderCardBackHtml() + renderCardBackHtml() + renderCardBackHtml();
      } else {
        for (var a = 0; a < 3; a++) {
          if (!state.aiPlayed[a]) {
            aiCardsHtml += renderCardBackHtml();
          }
        }
      }

      // Cartas Usuario (abajo): 3 boca abajo antes del DNI; boca arriba al empezar
      var userCardsHtml = '';
      if (isIdle || isLoading) {
        userCardsHtml = renderCardBackHtml() + renderCardBackHtml() + renderCardBackHtml();
      } else {
        var canClickCard = isPlaying && !state.busyAi && state.turn === 'user';
        for (var u = 0; u < 3; u++) {
          if (!state.userPlayed[u] && state.userCards[u]) {
            userCardsHtml += renderCardFaceHtml(state.userCards[u], {
              interactive: true,
              idx: u,
              playable: canClickCard,
              disabled: !canClickCard
            });
          }
        }
      }

      // Arena central (3 bazas)
      var arenaHtml = '';
      for (var b = 0; b < 3; b++) {
        var r = state.rounds[b];
        var cardsPair = '';
        if (r.ai) cardsPair += renderCardFaceHtml(r.ai, { extraClass: 'is-mini' });
        if (r.user) cardsPair += renderCardFaceHtml(r.user, { extraClass: 'is-mini' });
        arenaHtml +=
          '<div class="ms-truco-baza">' +
            '<div class="ms-truco-baza-cards">' + cardsPair + '</div>' +
          '</div>';
      }

      // Controles: Envido / Real Envido / Falta Envido + Truco / Quiero Re Truco / Quiero Vale Cuatro
      var controlsHtml = '';
      if (isResp && state.pendingPrompt) {
        var p = state.pendingPrompt;
        var raiseBtn = '';
        if (p.kind === 'envido' && p.callType === 'real_envido') {
          raiseBtn = '<button type="button" class="ms-truco-act-btn is-primary" data-truco-resp="falta_envido">Falta Envido</button>';
        } else if (p.kind === 'truco' && p.targetLevel < 3) {
          var nextLbl = p.targetLevel === 1 ? 'Quiero Re Truco' : 'Quiero Vale Cuatro';
          raiseBtn = '<button type="button" class="ms-truco-act-btn is-primary" data-truco-resp="raise_truco">' + nextLbl + '</button>';
        }
        controlsHtml =
          '<div class="ms-truco-btn-row is-resp">' +
            '<button type="button" class="ms-truco-act-btn is-primary" data-truco-resp="quiero">Quiero</button>' +
            raiseBtn +
            '<button type="button" class="ms-truco-act-btn is-danger" data-truco-resp="no_quiero">No Quiero</button>' +
          '</div>';
      } else {
        var envOk = canUserSingEnvido();
        var tr1Ok = canUserSingTruco(1);
        var tr2Ok = canUserSingTruco(2);
        var tr3Ok = canUserSingTruco(3);
        var mazoOk = isPlaying && !state.busyAi;

        controlsHtml =
          '<div class="ms-truco-btn-row">' +
            '<button type="button" class="ms-truco-act-btn" data-truco-env="envido"' + (envOk ? '' : ' disabled') + '>Envido</button>' +
            '<button type="button" class="ms-truco-act-btn" data-truco-env="real_envido"' + (envOk ? '' : ' disabled') + '>Real Envido</button>' +
            '<button type="button" class="ms-truco-act-btn" data-truco-env="falta_envido"' + (envOk ? '' : ' disabled') + '>Falta Envido</button>' +
          '</div>' +
          '<div class="ms-truco-btn-row">' +
            '<button type="button" class="ms-truco-act-btn' + (tr1Ok ? ' is-primary' : '') + '" data-truco-call="1"' + (tr1Ok ? '' : ' disabled') + '>Truco</button>' +
            '<button type="button" class="ms-truco-act-btn' + (tr2Ok ? ' is-primary' : '') + '" data-truco-call="2"' + (tr2Ok ? '' : ' disabled') + '>Quiero Re Truco</button>' +
            '<button type="button" class="ms-truco-act-btn' + (tr3Ok ? ' is-primary' : '') + '" data-truco-call="3"' + (tr3Ok ? '' : ' disabled') + '>Quiero Vale Cuatro</button>' +
          '</div>' +
          (mazoOk
            ? '<div class="ms-truco-btn-row" style="grid-template-columns:1fr;">' +
                '<button type="button" class="ms-truco-act-btn is-danger" data-truco-mazo="1" style="height:36px;">Irse al Mazo</button>' +
              '</div>'
            : '');
      }

      var userTotalPts = state.envidoUserPts + state.trucoUserPts;
      var aiTotalPts = state.envidoAiPts + state.trucoAiPts;

      var topBarHtml = isIdle || isLoading
        ? '<div class="ms-truco-topbar">' +
            (showDniInput
              ? '<input type="tel" id="ms-truco-dni-input" class="ms-truco-dni-input" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="12" placeholder="Ingresá tu DNI" autocomplete="off"' + (isLoading ? ' disabled' : '') + '>'
              : '') +
            '<button type="button" id="ms-truco-start-btn" class="ms-truco-start-btn"' + (isLoading ? ' disabled' : '') + '>' +
              (isLoading ? 'REPARTIENDO...' : 'JUGAR AHORA') +
            '</button>' +
          '</div>'
        : '';

      containerEl.innerHTML =
        '<div class="ms-truco-wrap">' +
          topBarHtml +
          '<div class="ms-truco-table">' +
            '<div class="ms-truco-hud">' +
              '<div class="ms-truco-hud-side">' +
                '<span>' + esc(opponentName) + '</span>' +
                (!isIdle && !isLoading && state.aiIsMano ? '<span class="ms-truco-mano-tag">Mano</span>' : '') +
                '<span class="ms-truco-score-pill">' + aiTotalPts + ' pts</span>' +
              '</div>' +
              '<div style="font-size:0.78rem;opacity:0.85;">TRUCO</div>' +
              '<div class="ms-truco-hud-side is-right">' +
                '<span class="ms-truco-score-pill">' + userTotalPts + ' pts</span>' +
                (!isIdle && !isLoading && !state.aiIsMano ? '<span class="ms-truco-mano-tag">Mano</span>' : '') +
                '<span>Vos</span>' +
              '</div>' +
            '</div>' +
            '<div class="ms-truco-hand-row" aria-label="Cartas de ' + esc(opponentName) + '">' + aiCardsHtml + '</div>' +
            '<div class="ms-truco-arena" aria-label="Mesa de Truco">' + arenaHtml + '</div>' +
            '<div class="ms-truco-status' + (state.statusAlert ? ' is-alert' : '') + '">' + esc(state.statusText) + '</div>' +
            '<div class="ms-truco-hand-row" aria-label="Tus Cartas">' + userCardsHtml + '</div>' +
            '<div class="ms-truco-actions">' + controlsHtml + '</div>' +
          '</div>' +
          renderPrizesStripHtml() +
        '</div>';

      // Bindings
      var startBtn = containerEl.querySelector('#ms-truco-start-btn');
      if (startBtn) startBtn.addEventListener('click', handleStartGame);
      var dniInp = containerEl.querySelector('#ms-truco-dni-input');
      if (dniInp) {
        dniInp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleStartGame();
          }
        });
      }
      containerEl.querySelectorAll('[data-truco-play-idx]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = parseInt(btn.getAttribute('data-truco-play-idx'), 10);
          handleUserPlayCard(idx);
        });
      });
      containerEl.querySelectorAll('[data-truco-env]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          handleUserSingEnvido(btn.getAttribute('data-truco-env'));
        });
      });
      containerEl.querySelectorAll('[data-truco-call]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          handleUserSingTruco(parseInt(btn.getAttribute('data-truco-call'), 10));
        });
      });
      containerEl.querySelectorAll('[data-truco-resp]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          handleUserResponse(btn.getAttribute('data-truco-resp'));
        });
      });
      var mazoBtn = containerEl.querySelector('[data-truco-mazo]');
      if (mazoBtn) {
        mazoBtn.addEventListener('click', handleGoToMazo);
      }
    }

    render();
    if (mode === 'kiosco') {
      var initInp = containerEl.querySelector('#ms-truco-dni-input');
      if (initInp) setTimeout(function () { try { initInp.focus(); } catch (_e) {} }, 60);
    }

    return {
      reset: function () { resetToIdle(false); },
      destroy: function () { state.destroyed = true; }
    };
  }

  window.MS_TRUCO = {
    mount: mount,
    cardTrucoRank: cardTrucoRank,
    calcEnvidoScore: calcEnvidoScore
  };
})();
