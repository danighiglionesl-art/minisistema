/* ==========================================================================
   MOTOR COMPARTIDO: BINGO 90 BOLILLAS — MINISISTEMA ERP & APP / SALÓN
   Expone window.MS_BINGO.mount(container, options)
   - Bolillero animado con bolillas girando y salida de bolilla sorteada
   - Cartón clásico argentino 3×9 (15 números, 5 por fila) único por DNI
   - Tablero 1–90 con todos los números que salieron en la edición vigente
   - 1 bolilla por día por DNI (App + Salón compartidos, DNI demo 22.523.947)
   - Acierto = premio aleatorio | Línea = ×2 | Cartón Lleno = ×3
   ========================================================================== */
(function () {
  'use strict';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanDni(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length === 11 && /^(20|23|24|27|30|33|34)/.test(d)) return d.slice(2, 10);
    return d;
  }

  function ballColorForNumber(n) {
    var num = Number(n) || 1;
    if (num <= 18) return '#e11d48';
    if (num <= 36) return '#2563eb';
    if (num <= 54) return '#16a34a';
    if (num <= 72) return '#d97706';
    return '#7c3aed';
  }

  function resolveAccentHex() {
    var boot = window.__ERP_TENANT_BOOT__ || {};
    var slug = String(boot.slug || '').toLowerCase();
    var isCN = slug === 'casanueva' || /cn\.com\.ar/i.test(window.location.hostname || '');
    if (isCN) return '#d4a017';
    return boot.accentHex || '#56D7A1';
  }

  function injectBingoStyles() {
    if (document.getElementById('ms-bingo-engine-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-bingo-engine-styles';
    style.textContent =
      '.ms-bg-wrap{--bg-accent:#d4a017;display:flex;flex-direction:column;align-items:center;gap:0.95rem;width:100%;max-width:940px;margin:0 auto;box-sizing:border-box;}' +
      '.ms-bg-top-meta{width:100%;display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;font-size:0.78rem;font-weight:800;color:var(--text-secondary,#94a3b8);}' +
      '.ms-bg-ed-pill{display:inline-flex;align-items:center;gap:0.35rem;padding:0.25rem 0.7rem;border-radius:999px;background:rgba(212,160,23,0.14);border:1px solid var(--bg-accent);color:var(--bg-accent);font-size:0.76rem;font-weight:800;}' +
      '.ms-bg-ed-pill.is-ended{background:rgba(239,68,68,0.14);border-color:#ef4444;color:#ef4444;}' +
      '.ms-bg-controls{width:100%;max-width:560px;display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;box-sizing:border-box;}' +
      '.ms-bg-controls.is-app-auto{grid-template-columns:1fr;max-width:340px;}' +
      '.ms-bg-dni-field{display:flex;flex-direction:column;gap:0.28rem;min-width:0;}' +
      '.ms-bg-dni-field[hidden]{display:none !important;}' +
      '.ms-bg-dni-label{font-size:0.74rem;font-weight:900;letter-spacing:0.05em;text-transform:uppercase;color:var(--bg-accent);padding-left:0.15rem;}' +
      '.ms-bg-dni-input{width:100%;height:50px;padding:0 0.75rem;border-radius:12px;border:2px solid var(--bg-accent);background:#ffffff;color:#111827;font-size:1.05rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;}' +
      '.ms-bg-draw-btn{width:100%;height:50px;min-height:50px;padding:0 1rem;border-radius:12px;font-size:0.96rem;font-weight:900;letter-spacing:0.04em;white-space:nowrap;cursor:pointer;border:none;background:var(--bg-accent);color:#111827;box-shadow:0 6px 18px rgba(0,0,0,0.22);transition:transform 0.14s,opacity 0.14s;}' +
      '.ms-bg-draw-btn:hover:not(:disabled){transform:translateY(-1px);}' +
      '.ms-bg-draw-btn:disabled{opacity:0.58;cursor:not-allowed;}' +
      '.ms-bg-stage-grid{width:100%;display:grid;grid-template-columns:minmax(220px,280px) minmax(0,1fr);gap:1rem;align-items:stretch;}' +
      '@media (max-width:780px){.ms-bg-stage-grid{grid-template-columns:1fr;}}' +
      '.ms-bg-cage-panel{border-radius:16px;border:1.5px solid var(--border-subtle,rgba(255,255,255,0.12));background:linear-gradient(160deg,#111827 0%,#1f2937 100%);padding:1rem;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.8rem;color:#ffffff;position:relative;overflow:hidden;}' +
      '.ms-bg-cage-wrap{position:relative;width:168px;height:168px;display:flex;align-items:center;justify-content:center;}' +
      '.ms-bg-cage-drum{width:146px;height:146px;border-radius:50%;border:4px solid var(--bg-accent);background:radial-gradient(circle at 35% 30%,rgba(255,255,255,0.18),rgba(15,23,42,0.88) 72%);box-shadow:inset 0 0 22px rgba(0,0,0,0.7),0 10px 26px rgba(0,0,0,0.45);position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;}' +
      '.ms-bg-cage-drum.is-spinning{animation:msBgSpinDrum 0.45s linear infinite;}' +
      '@keyframes msBgSpinDrum{0%{transform:rotate(0deg);}100%{transform:rotate(360deg);}}' +
      '.ms-bg-mini-ball{position:absolute;width:24px;height:24px;border-radius:50%;font-size:0.65rem;font-weight:900;color:#ffffff;display:flex;align-items:center;justify-content:center;box-shadow:inset -3px -3px 6px rgba(0,0,0,0.35),0 2px 5px rgba(0,0,0,0.4);will-change:transform;}' +
      '.ms-bg-cage-drum.is-spinning .ms-bg-mini-ball{animation:msBgMiniTumble 0.42s ease-in-out infinite alternate;}' +
      '.ms-bg-cage-drum.is-spinning .ms-bg-mini-ball.is-center-ball{animation:msBgCenterOrbit 0.5s linear infinite;}' +
      '@keyframes msBgMiniTumble{0%{transform:translate(0,0) rotate(0deg) scale(1);}50%{transform:translate(6px,-6px) rotate(-180deg) scale(1.06);}100%{transform:translate(-5px,5px) rotate(-360deg) scale(0.95);}}' +
      '@keyframes msBgCenterOrbit{0%{transform:translate(16px,0) rotate(0deg);}25%{transform:translate(0,16px) rotate(-90deg);}50%{transform:translate(-16px,0) rotate(-180deg);}75%{transform:translate(0,-16px) rotate(-270deg);}100%{transform:translate(16px,0) rotate(-360deg);}}' +
      '.ms-bg-drawn-ball-wrap{display:flex;flex-direction:column;align-items:center;gap:0.3rem;min-height:84px;justify-content:center;}' +
      '.ms-bg-drawn-ball{width:68px;height:68px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:1.75rem;font-weight:900;color:#ffffff;border:3px solid rgba(255,255,255,0.85);box-shadow:inset -6px -6px 14px rgba(0,0,0,0.35),0 10px 24px rgba(0,0,0,0.45);font-variant-numeric:tabular-nums;transition:transform 0.28s cubic-bezier(0.22,1,0.36,1);}' +
      '.ms-bg-drawn-ball.is-spinning{animation:msBgDrawnSpin 0.36s linear infinite;}' +
      '@keyframes msBgDrawnSpin{0%{transform:rotate(0deg) scale(0.94);}50%{transform:rotate(180deg) scale(1.05);}100%{transform:rotate(360deg) scale(0.94);}}' +
      '.ms-bg-drawn-ball.is-pop{transform:scale(1.1);}' +
      '.ms-bg-drawn-ball.is-empty{background:rgba(255,255,255,0.08);border-color:rgba(255,255,255,0.25);font-size:1.1rem;color:rgba(255,255,255,0.55);}' +
      '.ms-bg-status{min-height:24px;font-size:0.86rem;font-weight:800;text-align:center;line-height:1.35;color:#f8fafc;}' +
      '.ms-bg-status.is-win{color:#4ade80;}' +
      '.ms-bg-status.is-mega{color:#fde047;font-size:0.95rem;}' +
      '.ms-bg-card-panel{border-radius:16px;border:1.5px solid var(--bg-accent);background:var(--bg-card,#ffffff);padding:0.95rem;display:flex;flex-direction:column;gap:0.7rem;box-sizing:border-box;}' +
      '.ms-bg-card-head{display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;}' +
      '.ms-bg-card-title{margin:0;font-size:0.92rem;font-weight:900;color:var(--text-primary,#111827);}' +
      '.ms-bg-card-stats{font-size:0.76rem;font-weight:700;color:var(--text-secondary,#64748b);}' +
      '.ms-bg-card-grid{display:grid;grid-template-columns:repeat(9,1fr);gap:4px;width:100%;}' +
      '.ms-bg-cell{aspect-ratio:1/1;min-height:34px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:0.92rem;font-weight:900;font-variant-numeric:tabular-nums;border:1px solid var(--border-subtle,#cbd5e1);background:var(--bg-elevated,#f8fafc);color:var(--text-primary,#0f172a);position:relative;transition:transform 0.2s,background 0.2s;}' +
      '.ms-bg-cell.is-blank{background:repeating-linear-gradient(135deg,rgba(148,163,184,0.12) 0 4px,rgba(148,163,184,0.04) 4px 8px);border-color:rgba(148,163,184,0.22);}' +
      '.ms-bg-cell.is-hit{background:var(--bg-accent);color:#111827;border-color:var(--bg-accent);box-shadow:0 3px 10px rgba(0,0,0,0.2);}' +
      '.ms-bg-cell.is-row-done{background:#16a34a;color:#ffffff;border-color:#15803d;}' +
      '.ms-bg-cell.is-latest{transform:scale(1.08);box-shadow:0 0 0 3px rgba(250,204,21,0.75);z-index:2;}' +
      '@media (max-width:480px){.ms-bg-cell{min-height:28px;font-size:0.78rem;border-radius:6px;}}' +
      '.ms-bg-mult-bar{display:flex;align-items:center;justify-content:center;gap:0.45rem;flex-wrap:wrap;font-size:0.72rem;font-weight:800;}' +
      '.ms-bg-mult-chip{padding:0.2rem 0.55rem;border-radius:999px;background:var(--bg-elevated,rgba(148,163,184,0.14));color:var(--text-primary,#0f172a);border:1px solid var(--border-subtle,#cbd5e1);}' +
      '.ms-bg-board-panel{width:100%;border-radius:16px;border:1px solid var(--border-subtle,#cbd5e1);background:var(--bg-card,#ffffff);padding:0.85rem 0.95rem;box-sizing:border-box;}' +
      '.ms-bg-board-head{display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.55rem;}' +
      '.ms-bg-board-title{margin:0;font-size:0.84rem;font-weight:800;color:var(--text-primary,#111827);}' +
      '.ms-bg-board-grid{display:grid;grid-template-columns:repeat(15,1fr);gap:3px;}' +
      '@media (max-width:720px){.ms-bg-board-grid{grid-template-columns:repeat(10,1fr);}}' +
      '.ms-bg-bnum{height:24px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:0.7rem;font-weight:700;font-variant-numeric:tabular-nums;background:var(--bg-elevated,rgba(148,163,184,0.12));color:var(--text-secondary,#94a3b8);border:1px solid transparent;}' +
      '.ms-bg-bnum.is-drawn{background:#334155;color:#ffffff;font-weight:800;}' +
      '.ms-bg-bnum.is-drawn-hit{background:var(--bg-accent);color:#111827;font-weight:900;}' +
      '.ms-bg-bnum.is-drawn-latest{box-shadow:0 0 0 2px #facc15;}';
    document.head.appendChild(style);
  }

  function renderMiniBallsHtml() {
    var samples = [
      { n: 7, x: 24, y: 26 },
      { n: 23, x: 64, y: 18 },
      { n: 41, x: 96, y: 42 },
      { n: 58, x: 30, y: 74 },
      { n: 74, x: 74, y: 84 },
      { n: 89, x: 102, y: 92 },
      { n: 15, x: 58, y: 56, isCenter: true },
      { n: 62, x: 18, y: 100 }
    ];
    return samples
      .map(function (b, idx) {
        return (
          '<span class="ms-bg-mini-ball' +
          (b.isCenter ? ' is-center-ball' : '') +
          '" style="left:' +
          b.x +
          'px;top:' +
          b.y +
          'px;background:' +
          ballColorForNumber(b.n) +
          ';animation-delay:-' +
          ((idx * 0.07).toFixed(2)) +
          's;">' +
          b.n +
          '</span>'
        );
      })
      .join('');
  }

  function mount(container, options) {
    if (!container) return null;
    injectBingoStyles();

    var opts = options || {};
    var mode = opts.mode === 'app' ? 'app' : 'kiosco';
    var apiUrl = opts.apiUrl || '/sistema/api/juegos.php';
    var fixedDni = cleanDni(opts.clientDni || '');
    var isAppAuto = mode === 'app' && fixedDni.length >= 6;
    var accent = resolveAccentHex();

    var state = {
      busy: false,
      edition: opts.edition || null,
      card: null,
      lastBall: null,
      loadedDni: '',
      destroyed: false
    };

    container.innerHTML =
      '<div class="ms-bg-wrap" style="--bg-accent:' + esc(accent) + ';">' +
        '<div class="ms-bg-top-meta">' +
          '<span class="ms-bg-ed-pill" id="ms-bg-ed-pill">Bingo · 90 bolillas</span>' +
          '<span id="ms-bg-ed-dates"></span>' +
        '</div>' +
        '<div class="ms-bg-controls' + (isAppAuto ? ' is-app-auto' : '') + '">' +
          '<div class="ms-bg-dni-field"' + (isAppAuto ? ' hidden' : '') + '>' +
            '<label class="ms-bg-dni-label" for="ms-bg-dni-input">Ingresá tu DNI</label>' +
            '<input type="tel" id="ms-bg-dni-input" class="ms-bg-dni-input" inputmode="numeric" pattern="[0-9]*" maxlength="14" placeholder="Ej: 32456789" autocomplete="off" value="' + esc(isAppAuto ? fixedDni : '') + '">' +
          '</div>' +
          '<button type="button" id="ms-bg-draw-btn" class="ms-bg-draw-btn">SACAR BOLILLA</button>' +
        '</div>' +
        '<div class="ms-bg-stage-grid">' +
          '<div class="ms-bg-cage-panel">' +
            '<div class="ms-bg-cage-wrap">' +
              '<div class="ms-bg-cage-drum" id="ms-bg-cage-drum">' + renderMiniBallsHtml() + '</div>' +
            '</div>' +
            '<div class="ms-bg-drawn-ball-wrap">' +
              '<div class="ms-bg-drawn-ball is-empty" id="ms-bg-drawn-ball">—</div>' +
              '<div class="ms-bg-status" id="ms-bg-status">Sacá tu bolilla del día</div>' +
            '</div>' +
          '</div>' +
          '<div class="ms-bg-card-panel">' +
            '<div class="ms-bg-card-head">' +
              '<h4 class="ms-bg-card-title" id="ms-bg-card-title">Tu Cartón de Bingo</h4>' +
              '<span class="ms-bg-card-stats" id="ms-bg-card-stats">Ingresá tu DNI para ver tu cartón</span>' +
            '</div>' +
            '<div class="ms-bg-card-grid" id="ms-bg-card-grid"></div>' +
            '<div class="ms-bg-mult-bar">' +
              '<span class="ms-bg-mult-chip">1 Número: Premio</span>' +
              '<span class="ms-bg-mult-chip">Línea: ×2</span>' +
              '<span class="ms-bg-mult-chip">Cartón Lleno: ×3</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="ms-bg-board-panel">' +
          '<div class="ms-bg-board-head">' +
            '<h4 class="ms-bg-board-title">Tablero de bolillas salidas (1 al 90)</h4>' +
            '<span class="ms-bg-card-stats" id="ms-bg-board-count">0 / 90</span>' +
          '</div>' +
          '<div class="ms-bg-board-grid" id="ms-bg-board-grid"></div>' +
        '</div>' +
      '</div>';

    var dniInp = container.querySelector('#ms-bg-dni-input');
    var drawBtn = container.querySelector('#ms-bg-draw-btn');
    var drumEl = container.querySelector('#ms-bg-cage-drum');
    var ballEl = container.querySelector('#ms-bg-drawn-ball');
    var statusEl = container.querySelector('#ms-bg-status');
    var edPill = container.querySelector('#ms-bg-ed-pill');
    var edDates = container.querySelector('#ms-bg-ed-dates');
    var cardGrid = container.querySelector('#ms-bg-card-grid');
    var cardTitle = container.querySelector('#ms-bg-card-title');
    var cardStats = container.querySelector('#ms-bg-card-stats');
    var boardGrid = container.querySelector('#ms-bg-board-grid');
    var boardCount = container.querySelector('#ms-bg-board-count');

    function fmtIsoAr(iso) {
      var p = String(iso || '').split('-');
      return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : '';
    }

    function renderEditionHeader() {
      var ed = state.edition;
      if (!ed) return;
      if (edPill) {
        if (ed.finalizado) {
          edPill.className = 'ms-bg-ed-pill is-ended';
          edPill.textContent = 'Edición #' + ed.edicionNumero + ' · Finalizada';
        } else {
          edPill.className = 'ms-bg-ed-pill';
          var dTxt = ed.diasRestantes === 1 ? 'Último día' : 'Quedan ' + ed.diasRestantes + ' días';
          edPill.textContent = 'Edición #' + ed.edicionNumero + ' · ' + dTxt;
        }
      }
      if (edDates) {
        edDates.textContent =
          ed.fechaInicioIso && ed.fechaFinIso
            ? fmtIsoAr(ed.fechaInicioIso) + ' al ' + fmtIsoAr(ed.fechaFinIso)
            : '';
      }
      if (drawBtn && ed.finalizado) {
        drawBtn.disabled = true;
        drawBtn.textContent = 'BINGO FINALIZADO';
      }
    }

    function renderCardAndBoard() {
      var card = state.card;
      var matchedSet = {};
      var drawnSet = {};
      var doneRows = {};

      if (card) {
        (card.matchedNumbers || []).forEach(function (n) { matchedSet[n] = true; });
        (card.drawnBalls || []).forEach(function (n) { drawnSet[n] = true; });
        (card.completedRows || []).forEach(function (r) { doneRows[r] = true; });
      }

      if (cardGrid) {
        if (!card || !Array.isArray(card.grid)) {
          var emptyHtml = '';
          for (var i = 0; i < 27; i++) {
            emptyHtml += '<div class="ms-bg-cell is-blank"></div>';
          }
          cardGrid.innerHTML = emptyHtml;
          if (cardTitle) cardTitle.textContent = 'Tu Cartón de Bingo';
          if (cardStats) cardStats.textContent = isAppAuto ? 'Cargando cartón...' : 'Ingresá tu DNI para ver tu cartón';
        } else {
          var cellsHtml = '';
          for (var r = 0; r < 3; r++) {
            var rowArr = card.grid[r] || [];
            for (var c = 0; c < 9; c++) {
              var val = rowArr[c];
              if (val == null) {
                cellsHtml += '<div class="ms-bg-cell is-blank"></div>';
              } else {
                var isHit = Boolean(matchedSet[val]);
                var isRowDone = isHit && Boolean(doneRows[r]);
                var isLatest = state.lastBall === val;
                var cls = 'ms-bg-cell';
                if (isRowDone) cls += ' is-row-done';
                else if (isHit) cls += ' is-hit';
                if (isLatest) cls += ' is-latest';
                cellsHtml += '<div class="' + cls + '">' + val + '</div>';
              }
            }
          }
          cardGrid.innerHTML = cellsHtml;
          if (cardTitle) cardTitle.textContent = 'Cartón DNI ' + card.dni;
          var hitCount = (card.matchedNumbers || []).length;
          var linesCount = (card.completedRows || []).length;
          if (cardStats) {
            cardStats.textContent =
              'Acertados: ' + hitCount + '/15' + (linesCount > 0 ? ' · Líneas: ' + linesCount : '');
          }
        }
      }

      if (boardGrid) {
        var bHtml = '';
        for (var n = 1; n <= 90; n++) {
          var isDrawn = Boolean(drawnSet[n]);
          var isDrawnHit = isDrawn && Boolean(matchedSet[n]);
          var bCls = 'ms-bg-bnum';
          if (isDrawnHit) bCls += ' is-drawn-hit';
          else if (isDrawn) bCls += ' is-drawn';
          if (state.lastBall === n) bCls += ' is-drawn-latest';
          bHtml += '<span class="' + bCls + '">' + n + '</span>';
        }
        boardGrid.innerHTML = bHtml;
      }
      if (boardCount) {
        var drawnLen = card && Array.isArray(card.drawnBalls) ? card.drawnBalls.length : 0;
        boardCount.textContent = drawnLen + ' / 90 salidas';
      }
    }

    function setDrawnBallDisplay(num, statusText, statusClass) {
      if (ballEl) {
        if (num == null) {
          ballEl.className = 'ms-bg-drawn-ball is-empty';
          ballEl.style.background = '';
          ballEl.textContent = '—';
        } else {
          ballEl.className = 'ms-bg-drawn-ball is-pop';
          ballEl.style.background = ballColorForNumber(num);
          ballEl.textContent = String(num);
        }
      }
      if (statusEl) {
        statusEl.className = 'ms-bg-status' + (statusClass ? ' ' + statusClass : '');
        statusEl.textContent = statusText || '';
      }
    }

    async function loadCardForDni(dniVal) {
      var d = cleanDni(dniVal);
      try {
        var qs = '?action=bingo_card' + (d.length >= 6 ? '&clienteDni=' + encodeURIComponent(d) : '');
        var res = await fetch(apiUrl + qs, { cache: 'no-store' });
        var data = await res.json();
        if (state.destroyed || !data || !data.ok) return;
        state.edition = data.edition || state.edition;
        state.card = data.card || null;
        state.loadedDni = d;
        if (state.card && Array.isArray(state.card.drawnBalls) && state.card.drawnBalls.length > 0) {
          var latest = state.card.drawnBalls[state.card.drawnBalls.length - 1];
          state.lastBall = latest;
          setDrawnBallDisplay(latest, 'Última bolilla salida: ' + latest, '');
        } else {
          state.lastBall = null;
          setDrawnBallDisplay(null, 'Sacá tu bolilla del día', '');
        }
        renderEditionHeader();
        renderCardAndBoard();
      } catch (_e) {}
    }

    async function handleDraw() {
      if (state.busy) return;
      if (state.edition && state.edition.finalizado) {
        if (typeof opts.onNotice === 'function') {
          opts.onNotice('Esta edición del Bingo ya finalizó.');
        }
        return;
      }
      var dniToPlay = isAppAuto ? fixedDni : cleanDni(dniInp ? dniInp.value : '');
      if (!dniToPlay || dniToPlay.length < 6) {
        if (typeof opts.onToast === 'function') opts.onToast('Ingresá un DNI válido para jugar.', true);
        if (dniInp) dniInp.focus();
        return;
      }

      state.busy = true;
      if (drawBtn) {
        drawBtn.disabled = true;
        drawBtn.textContent = 'GIRANDO BOLILLERO...';
      }
      if (drumEl) drumEl.classList.add('is-spinning');
      setDrawnBallDisplay(null, 'Mezclando las 90 bolillas...', '');

      var miniBalls = drumEl ? drumEl.querySelectorAll('.ms-bg-mini-ball') : [];
      var spinAnimTimer = setInterval(function () {
        if (ballEl) {
          var rnd = Math.floor(1 + Math.random() * 90);
          ballEl.className = 'ms-bg-drawn-ball is-spinning';
          ballEl.style.background = ballColorForNumber(rnd);
          ballEl.textContent = String(rnd);
        }
        if (miniBalls && miniBalls.length > 0) {
          for (var i = 0; i < miniBalls.length; i++) {
            var rn = Math.floor(1 + Math.random() * 90);
            miniBalls[i].textContent = String(rn);
            miniBalls[i].style.background = ballColorForNumber(rn);
          }
        }
      }, 90);

      var animMinWait = new Promise(function (resolve) { setTimeout(resolve, 2100); });
      var respData = null;
      var reqErr = null;

      try {
        var fetchPromise = fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bingo_draw',
            clienteDni: dniToPlay,
            clienteId: opts.clientId || null,
            clienteCodigo: opts.clientCodigo || '',
            origen: mode === 'kiosco' ? 'kiosco_windows' : 'app'
          })
        }).then(function (r) { return r.json(); });

        var both = await Promise.all([fetchPromise, animMinWait]);
        respData = both[0];
      } catch (err) {
        reqErr = err;
        await animMinWait;
      }

      clearInterval(spinAnimTimer);
      if (drumEl) drumEl.classList.remove('is-spinning');
      if (state.destroyed) return;

      state.busy = false;
      if (drawBtn) {
        drawBtn.disabled = false;
        drawBtn.textContent = 'SACAR BOLILLA';
      }

      if (reqErr || !respData || !respData.ok) {
        var msg = (respData && respData.message) || 'No se pudo sacar la bolilla. Intentá nuevamente.';
        setDrawnBallDisplay(state.lastBall, msg, '');
        if (respData && respData.limitReached && typeof opts.onNotice === 'function') {
          opts.onNotice(msg, function () { if (mode === 'kiosco' && dniInp) dniInp.focus(); });
        } else if (typeof opts.onToast === 'function') {
          opts.onToast(msg, true);
        }
        return;
      }

      state.edition = respData.edition || state.edition;
      state.card = respData.card || state.card;
      state.lastBall = respData.ball;

      var statusMsg = '';
      var statusCls = '';
      if (respData.hitType === 'carton_lleno') {
        statusMsg = '¡CARTÓN LLENO! Salió el ' + respData.ball + ' · PREMIO ×3';
        statusCls = 'is-mega';
      } else if (respData.hitType === 'linea') {
        statusMsg = '¡LÍNEA! Salió el ' + respData.ball + ' · PREMIO ×2';
        statusCls = 'is-mega';
      } else if (respData.isHit) {
        statusMsg = '¡Acertaste el ' + respData.ball + ' en tu cartón!';
        statusCls = 'is-win';
      } else {
        statusMsg = 'Salió el ' + respData.ball + ' · No está en tu cartón. ¡Seguí participando!';
        statusCls = '';
      }

      setDrawnBallDisplay(respData.ball, statusMsg, statusCls);
      renderEditionHeader();
      renderCardAndBoard();

      if (typeof opts.onResult === 'function') {
        opts.onResult(respData);
      }

      if (respData.won && respData.codigoRecord && typeof opts.onWin === 'function') {
        setTimeout(function () {
          if (state.destroyed) return;
          opts.onWin(respData, function () {
            if (mode === 'kiosco' && dniInp) {
              dniInp.focus();
            }
          });
        }, 550);
      }
    }

    if (drawBtn) {
      drawBtn.addEventListener('click', handleDraw);
    }

    var dniLookupTimer = null;
    if (dniInp && !isAppAuto) {
      dniInp.addEventListener('input', function () {
        var d = cleanDni(dniInp.value);
        clearTimeout(dniLookupTimer);
        if (d.length >= 6 && d !== state.loadedDni) {
          dniLookupTimer = setTimeout(function () {
            loadCardForDni(d);
          }, 320);
        }
      });
      dniInp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleDraw();
        }
      });
    }

    renderEditionHeader();
    renderCardAndBoard();
    loadCardForDni(isAppAuto ? fixedDni : '');

    return {
      destroy: function () {
        state.destroyed = true;
        clearTimeout(dniLookupTimer);
      },
      reloadCard: function (newDni) {
        loadCardForDni(newDni || (isAppAuto ? fixedDni : (dniInp ? dniInp.value : '')));
      }
    };
  }

  window.MS_BINGO = {
    mount: mount
  };
})();
