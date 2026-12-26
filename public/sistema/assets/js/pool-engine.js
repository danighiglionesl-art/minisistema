/* ==========================================================================
   MOTOR COMPARTIDO: POOL — MINISISTEMA ERP & APP / SALÓN
   Expone window.MS_POOL.mount(container, options)
   - Mesa de pool 8x5 con 6 agujeros (A, B, C arriba · D, E, F abajo)
   - La bola parte en diagonal 45° y rebota en cada banda siempre en diagonal
   - El jugador elige en cuál de los 6 agujeros cae la bola (clic directo en el
     agujero o en los botones A..F) y ve la animación completa de trayectoria
   - Integrado con pool compartido de premios, DNI obligatorio en Salón / auto en App
   ========================================================================== */
(function () {
  'use strict';

  var GRID_W = 8;
  var GRID_H = 5;
  var POCKETS = [
    { id: 'A', gx: 0, gy: 0, row: 'top' },
    { id: 'B', gx: 4, gy: 0, row: 'top' },
    { id: 'C', gx: 8, gy: 0, row: 'top' },
    { id: 'D', gx: 0, gy: 5, row: 'bot' },
    { id: 'E', gx: 4, gy: 5, row: 'bot' },
    { id: 'F', gx: 8, gy: 5, row: 'bot' }
  ];

  // Geometría SVG de la mesa
  var CELL = 64;
  var PAD_X = 56;
  var PAD_Y = 58;
  var SVG_W = PAD_X * 2 + GRID_W * CELL; // 624
  var SVG_H = PAD_Y * 2 + GRID_H * CELL; // 436

  function toSvgX(gx) { return PAD_X + gx * CELL; }
  function toSvgY(gy) { return PAD_Y + gy * CELL; }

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

  function simulatePath(x0, y0, dx0, dy0) {
    var points = [{ x: x0, y: y0, isBounce: false }];
    var x = x0;
    var y = y0;
    var dx = dx0;
    var dy = dy0;
    var steps = 0;
    var hitPocket = null;
    while (steps < 200) {
      x += dx;
      y += dy;
      steps++;
      for (var i = 0; i < POCKETS.length; i++) {
        if (x === POCKETS[i].gx && y === POCKETS[i].gy) {
          points.push({ x: x, y: y, isBounce: false, pocket: POCKETS[i].id });
          hitPocket = POCKETS[i].id;
          return { points: points, pocket: hitPocket };
        }
      }
      var bounced = false;
      if (x === 0 || x === GRID_W) { dx = -dx; bounced = true; }
      if (y === 0 || y === GRID_H) { dy = -dy; bounced = true; }
      if (bounced) {
        points.push({ x: x, y: y, isBounce: true });
      }
    }
    return { points: points, pocket: hitPocket };
  }

  function injectPoolStyles() {
    if (document.getElementById('ms-pool-engine-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-pool-engine-styles';
    style.textContent =
      '.ms-pl-wrap{--pl-accent:#d4a017;display:flex;flex-direction:column;align-items:center;gap:0.95rem;width:100%;max-width:780px;margin:0 auto;box-sizing:border-box;}' +
      ':fullscreen .ms-pl-wrap,.is-juegos-fullscreen .ms-pl-wrap{max-width:960px;}' +
      '.ms-pl-controls{width:100%;max-width:560px;display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;box-sizing:border-box;}' +
      '.ms-pl-controls.is-app-auto{grid-template-columns:1fr;max-width:340px;}' +
      '.ms-pl-dni-field{display:flex;flex-direction:column;gap:0.3rem;min-width:0;}' +
      '.ms-pl-dni-field[hidden]{display:none !important;}' +
      '.ms-pl-dni-input{width:100%;height:54px;padding:0 0.75rem;border-radius:12px;border:2.5px solid var(--pl-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.1rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;box-shadow:0 4px 14px rgba(0,0,0,0.2);}' +
      '.ms-pl-start-btn{width:100%;height:54px;min-height:54px;padding:0 1rem;border-radius:12px;font-size:1rem;font-weight:900;letter-spacing:0.04em;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;cursor:pointer;border:none;background:var(--pl-accent,#d4a017);color:#111827;box-shadow:0 6px 18px rgba(0,0,0,0.24);transition:transform 0.14s,opacity 0.14s;}' +
      '.ms-pl-start-btn:hover:not(:disabled){transform:translateY(-1px);}' +
      '.ms-pl-start-btn:disabled{opacity:0.58;cursor:not-allowed;}' +

      '.ms-pl-table-shell{width:100%;max-width:740px;padding:0.7rem;border-radius:18px;background:linear-gradient(160deg,#1c1917 0%,#292524 52%,#171514 100%);border:3px solid var(--pl-accent,#d4a017);box-shadow:0 16px 38px rgba(0,0,0,0.34),inset 0 0 18px rgba(0,0,0,0.55);box-sizing:border-box;user-select:none;-webkit-user-select:none;}' +
      ':fullscreen .ms-pl-table-shell,.is-juegos-fullscreen .ms-pl-table-shell{max-width:920px;}' +
      '.ms-pl-table-svg{width:100%;height:auto;display:block;}' +
      '.ms-pl-pocket-hit{cursor:pointer;}' +
      '.ms-pl-pocket-hit.is-disabled{cursor:default;}' +
      '.ms-pl-pocket-hit:not(.is-disabled):hover .ms-pl-pocket-ring{stroke-width:4;filter:drop-shadow(0 0 8px rgba(255,255,255,0.65));}' +

      '.ms-pl-picks{width:100%;max-width:740px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;box-sizing:border-box;}' +
      ':fullscreen .ms-pl-picks,.is-juegos-fullscreen .ms-pl-picks{max-width:920px;}' +
      '.ms-pl-pick-btn{height:48px;min-height:48px;border-radius:12px;border:2px solid var(--border-subtle,rgba(148,163,184,0.45));background:var(--bg-card,#ffffff);color:var(--text-primary,#111827);font-size:1.05rem;font-weight:900;letter-spacing:0.04em;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:transform 0.12s,border-color 0.14s,background 0.14s,box-shadow 0.14s;box-sizing:border-box;}' +
      '.ms-pl-pick-btn:hover:not(:disabled){border-color:var(--pl-accent,#d4a017);transform:translateY(-1px);box-shadow:0 4px 12px rgba(0,0,0,0.16);}' +
      '.ms-pl-pick-btn:disabled{opacity:0.5;cursor:not-allowed;}' +
      '.ms-pl-pick-btn.is-chosen{border-color:var(--pl-accent,#d4a017);background:var(--pl-accent,#d4a017);color:#111827;opacity:1;}' +
      '.ms-pl-pick-btn.is-correct{border-color:#16a34a;background:#16a34a;color:#ffffff;opacity:1;box-shadow:0 0 18px rgba(22,163,74,0.55);}' +
      '.ms-pl-pick-btn.is-wrong{border-color:#dc2626;background:#dc2626;color:#ffffff;opacity:1;}' +
      '.ms-pl-status{min-height:24px;font-size:0.96rem;font-weight:800;text-align:center;color:var(--text-primary,#111827);}' +
      '@media (max-width:560px){' +
        '.ms-pl-table-shell{padding:0.45rem;border-radius:14px;}' +
        '.ms-pl-picks{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}' +
        '.ms-pl-pick-btn{height:44px;min-height:44px;font-size:0.98rem;}' +
      '}';
    document.head.appendChild(style);
  }

  function buildTableSvg(uid, accentColor) {
    var gridLines = [];
    for (var c = 1; c < GRID_W; c++) {
      var x = toSvgX(c);
      gridLines.push(
        '<line x1="' + x + '" y1="' + PAD_Y + '" x2="' + x + '" y2="' + (PAD_Y + GRID_H * CELL) + '" stroke="rgba(255,255,255,0.14)" stroke-width="1.2" stroke-dasharray="5 5"/>'
      );
    }
    for (var r = 1; r < GRID_H; r++) {
      var y = toSvgY(r);
      gridLines.push(
        '<line x1="' + PAD_X + '" y1="' + y + '" x2="' + (PAD_X + GRID_W * CELL) + '" y2="' + y + '" stroke="rgba(255,255,255,0.14)" stroke-width="1.2" stroke-dasharray="5 5"/>'
      );
    }

    var pocketsHtml = POCKETS.map(function (p) {
      var px = toSvgX(p.gx);
      var py = toSvgY(p.gy);
      var lblY = p.row === 'top' ? py - 34 : py + 34;
      return (
        '<g class="ms-pl-pocket-hit is-disabled" data-pl-pocket="' + p.id + '" role="button" tabindex="0" aria-label="Agujero ' + p.id + '">' +
          '<circle cx="' + px + '" cy="' + py + '" r="28" fill="transparent"/>' +
          '<circle id="' + uid + '_pk_ring_' + p.id + '" class="ms-pl-pocket-ring" cx="' + px + '" cy="' + py + '" r="18" fill="#090d0b" stroke="' + esc(accentColor) + '" stroke-width="2.5"/>' +
          '<circle cx="' + px + '" cy="' + py + '" r="13" fill="#000000"/>' +
          '<rect id="' + uid + '_pk_badge_' + p.id + '" x="' + (px - 18) + '" y="' + (lblY - 14) + '" width="36" height="28" rx="8" fill="#0f172a" stroke="' + esc(accentColor) + '" stroke-width="1.8"/>' +
          '<text id="' + uid + '_pk_txt_' + p.id + '" x="' + px + '" y="' + (lblY + 1) + '" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="15" font-weight="900" font-family="system-ui,-apple-system,sans-serif">' + p.id + '</text>' +
        '</g>'
      );
    }).join('');

    return (
      '<svg class="ms-pl-table-svg" viewBox="0 0 ' + SVG_W + ' ' + SVG_H + '" role="img" aria-label="Mesa de Pool con 6 agujeros A, B, C, D, E y F">' +
        '<defs>' +
          '<radialGradient id="' + uid + '_felt" cx="50%" cy="46%" r="65%">' +
            '<stop offset="0%" stop-color="#166534"/>' +
            '<stop offset="65%" stop-color="#14532d"/>' +
            '<stop offset="100%" stop-color="#0a2e1a"/>' +
          '</radialGradient>' +
          '<radialGradient id="' + uid + '_ball" cx="35%" cy="30%" r="70%">' +
            '<stop offset="0%" stop-color="#ffffff"/>' +
            '<stop offset="65%" stop-color="#f1f5f9"/>' +
            '<stop offset="100%" stop-color="#cbd5e1"/>' +
          '</radialGradient>' +
        '</defs>' +

        // Marco exterior del paño
        '<rect x="' + (PAD_X - 10) + '" y="' + (PAD_Y - 10) + '" width="' + (GRID_W * CELL + 20) + '" height="' + (GRID_H * CELL + 20) + '" rx="14" fill="#0c2618" stroke="' + esc(accentColor) + '" stroke-width="3"/>' +
        // Paño verde
        '<rect x="' + PAD_X + '" y="' + PAD_Y + '" width="' + (GRID_W * CELL) + '" height="' + (GRID_H * CELL) + '" rx="6" fill="url(#' + uid + '_felt)" stroke="rgba(255,255,255,0.3)" stroke-width="1.5"/>' +
        // Grilla 8x5
        gridLines.join('') +
        // Trazo animado de la trayectoria
        '<path id="' + uid + '_trail" d="" fill="none" stroke="' + esc(accentColor) + '" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="8 6" opacity="0.92"/>' +
        // Destello de rebote
        '<circle id="' + uid + '_bounce" cx="-50" cy="-50" r="10" fill="none" stroke="' + esc(accentColor) + '" stroke-width="3" opacity="0"/>' +
        // Flecha inicial de dirección 45°
        '<g id="' + uid + '_arrow" opacity="0">' +
          '<line id="' + uid + '_arrow_line" x1="0" y1="0" x2="0" y2="0" stroke="' + esc(accentColor) + '" stroke-width="3.6" stroke-dasharray="6 5" stroke-linecap="round"/>' +
          '<polygon id="' + uid + '_arrow_head" points="0,0 0,0 0,0" fill="' + esc(accentColor) + '"/>' +
        '</g>' +
        // 6 Agujeros (A..F)
        pocketsHtml +
        // Bola blanca
        '<g id="' + uid + '_ball_grp" opacity="0">' +
          '<circle cx="2" cy="3" r="12" fill="rgba(0,0,0,0.4)"/>' +
          '<circle id="' + uid + '_ball_body" cx="0" cy="0" r="12" fill="url(#' + uid + '_ball)" stroke="#0f172a" stroke-width="1.5"/>' +
          '<circle cx="-3.5" cy="-3.5" r="3" fill="#ffffff" opacity="0.85"/>' +
        '</g>' +
      '</svg>'
    );
  }

  function mount(container, options) {
    if (!container) return { destroy: function () {} };
    injectPoolStyles();

    var opts = options || {};
    var mode = opts.mode === 'kiosco' ? 'kiosco' : 'app';
    var apiUrl = opts.apiUrl || '/sistema/api/juegos.php';
    var accentColor = opts.accentColor || '#d4a017';
    var clientDni = cleanDni(opts.clientDni || '');
    var clientInfo = opts.clientInfo || {};
    var autoUseAppDni = mode === 'app' && clientDni.length >= 6;
    var noTurns = Boolean(opts.noTurns);

    var uid = 'pl_' + Math.random().toString(36).slice(2, 8);
    var destroyed = false;
    var phase = 'idle'; // 'idle' | 'starting' | 'choose' | 'animating' | 'done'
    var rafId = null;
    var autoClearTimer = null;
    var activeHand = null; // { poolToken, x0, y0, dx0, dy0 }

    container.innerHTML =
      '<div class="ms-pl-wrap" style="--pl-accent:' + esc(accentColor) + ';">' +
        '<div class="ms-pl-controls' + (autoUseAppDni ? ' is-app-auto' : '') + '">' +
          '<div class="ms-pl-dni-field"' + (autoUseAppDni ? ' hidden' : '') + '>' +
            '<input type="tel" class="ms-pl-dni-input" id="' + uid + '_dni" aria-label="Número de documento (DNI)" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="14" placeholder="Ingresá tu DNI" autocomplete="off" value="' + (autoUseAppDni ? esc(clientDni) : '') + '">' +
          '</div>' +
          '<button type="button" class="ms-pl-start-btn" id="' + uid + '_start"' + (noTurns ? ' disabled' : '') + '>' + (noTurns ? 'VOLVÉ MAÑANA' : 'JUGAR AHORA') + '</button>' +
        '</div>' +

        '<div class="ms-pl-table-shell">' +
          buildTableSvg(uid, accentColor) +
        '</div>' +

        '<div class="ms-pl-picks" id="' + uid + '_picks" role="group" aria-label="Elegir agujero A a F">' +
          POCKETS.map(function (p) {
            return '<button type="button" class="ms-pl-pick-btn" data-pl-pick="' + p.id + '" disabled>' + p.id + '</button>';
          }).join('') +
        '</div>' +

        '<div class="ms-pl-status" id="' + uid + '_status"></div>' +
      '</div>';

    var dniInp = container.querySelector('#' + uid + '_dni');
    var startBtn = container.querySelector('#' + uid + '_start');
    var picksWrap = container.querySelector('#' + uid + '_picks');
    var statusEl = container.querySelector('#' + uid + '_status');
    var trailEl = container.querySelector('#' + uid + '_trail');
    var bounceEl = container.querySelector('#' + uid + '_bounce');
    var arrowGrp = container.querySelector('#' + uid + '_arrow');
    var arrowLine = container.querySelector('#' + uid + '_arrow_line');
    var arrowHead = container.querySelector('#' + uid + '_arrow_head');
    var ballGrp = container.querySelector('#' + uid + '_ball_grp');

    function resetPocketVisuals() {
      POCKETS.forEach(function (p) {
        var ring = container.querySelector('#' + uid + '_pk_ring_' + p.id);
        var badge = container.querySelector('#' + uid + '_pk_badge_' + p.id);
        var txt = container.querySelector('#' + uid + '_pk_txt_' + p.id);
        if (ring) {
          ring.setAttribute('stroke', accentColor);
          ring.setAttribute('stroke-width', '2.5');
        }
        if (badge) {
          badge.setAttribute('fill', '#0f172a');
          badge.setAttribute('stroke', accentColor);
        }
        if (txt) txt.setAttribute('fill', '#ffffff');
      });
      if (picksWrap) {
        picksWrap.querySelectorAll('.ms-pl-pick-btn').forEach(function (btn) {
          btn.classList.remove('is-chosen', 'is-correct', 'is-wrong');
        });
      }
    }

    function setPocketStyle(id, kind) {
      var ring = container.querySelector('#' + uid + '_pk_ring_' + id);
      var badge = container.querySelector('#' + uid + '_pk_badge_' + id);
      var txt = container.querySelector('#' + uid + '_pk_txt_' + id);
      var stroke = kind === 'correct' ? '#22c55e' : kind === 'wrong' ? '#ef4444' : accentColor;
      var fill = kind === 'correct' ? '#16a34a' : kind === 'wrong' ? '#dc2626' : accentColor;
      var txtCol = kind === 'chosen' ? '#111827' : '#ffffff';
      if (ring) {
        ring.setAttribute('stroke', stroke);
        ring.setAttribute('stroke-width', '4');
      }
      if (badge) {
        badge.setAttribute('fill', fill);
        badge.setAttribute('stroke', stroke);
      }
      if (txt) txt.setAttribute('fill', txtCol);
    }

    function setChoosingEnabled(enabled) {
      container.querySelectorAll('.ms-pl-pocket-hit').forEach(function (g) {
        g.classList.toggle('is-disabled', !enabled);
      });
      if (picksWrap) {
        picksWrap.querySelectorAll('.ms-pl-pick-btn').forEach(function (btn) {
          btn.disabled = !enabled;
        });
      }
    }

    function clearAutoClearTimer() {
      if (autoClearTimer) {
        clearTimeout(autoClearTimer);
        autoClearTimer = null;
      }
    }

    function clearBoard() {
      clearAutoClearTimer();
      resetPocketVisuals();
      setChoosingEnabled(false);
      if (ballGrp) ballGrp.setAttribute('opacity', '0');
      if (arrowGrp) arrowGrp.setAttribute('opacity', '0');
      if (trailEl) trailEl.setAttribute('d', '');
      if (bounceEl) bounceEl.setAttribute('opacity', '0');
      if (statusEl) statusEl.textContent = '';
    }

    function scheduleBoardAutoClear() {
      clearAutoClearTimer();
      autoClearTimer = setTimeout(function () {
        autoClearTimer = null;
        if (destroyed) return;
        if (phase === 'idle' || phase === 'done') {
          clearBoard();
        }
      }, 10000);
    }

    function placeBallAndArrow(x0, y0, dx0, dy0) {
      var sx = toSvgX(x0);
      var sy = toSvgY(y0);
      if (ballGrp) {
        ballGrp.setAttribute('transform', 'translate(' + sx + ', ' + sy + ') scale(1)');
        ballGrp.setAttribute('opacity', '1');
      }
      if (trailEl) trailEl.setAttribute('d', '');
      if (bounceEl) bounceEl.setAttribute('opacity', '0');

      // Flecha 45° indicando el primer tramo (1.15 celdas de largo)
      var len = CELL * 1.12;
      var norm = Math.SQRT1_2;
      var ux = dx0 * norm;
      var uy = dy0 * norm;
      var x1 = sx + ux * 16;
      var y1 = sy + uy * 16;
      var x2 = sx + ux * len;
      var y2 = sy + uy * len;
      var headLen = 13;
      var headW = 8;
      var bx = x2 - ux * headLen;
      var by = y2 - uy * headLen;
      var px = -uy * headW;
      var py = ux * headW;

      if (arrowLine) {
        arrowLine.setAttribute('x1', x1.toFixed(1));
        arrowLine.setAttribute('y1', y1.toFixed(1));
        arrowLine.setAttribute('x2', bx.toFixed(1));
        arrowLine.setAttribute('y2', by.toFixed(1));
      }
      if (arrowHead) {
        arrowHead.setAttribute(
          'points',
          x2.toFixed(1) + ',' + y2.toFixed(1) + ' ' +
          (bx + px).toFixed(1) + ',' + (by + py).toFixed(1) + ' ' +
          (bx - px).toFixed(1) + ',' + (by - py).toFixed(1)
        );
      }
      if (arrowGrp) arrowGrp.setAttribute('opacity', '1');
    }

    function animateTrajectory(x0, y0, dx0, dy0) {
      return new Promise(function (resolve) {
        var sim = simulatePath(x0, y0, dx0, dy0);
        var pts = sim.points;
        if (!pts || pts.length < 2) { resolve(sim.pocket); return; }

        if (arrowGrp) arrowGrp.setAttribute('opacity', '0');

        // Construir segmentos en coordenadas SVG y longitudes acumuladas
        var segs = [];
        var totalLen = 0;
        for (var i = 0; i < pts.length - 1; i++) {
          var ax = toSvgX(pts[i].x);
          var ay = toSvgY(pts[i].y);
          var bx = toSvgX(pts[i + 1].x);
          var by = toSvgY(pts[i + 1].y);
          var segLen = Math.hypot(bx - ax, by - ay);
          segs.push({
            ax: ax,
            ay: ay,
            bx: bx,
            by: by,
            len: segLen,
            startDist: totalLen,
            endDist: totalLen + segLen,
            endIsBounce: Boolean(pts[i + 1].isBounce)
          });
          totalLen += segLen;
        }

        // Velocidad constante y legible (~430 px/seg, acotada entre 1.8s y 5.2s)
        var moveDurationMs = Math.max(1800, Math.min(5200, (totalLen / 420) * 1000));
        var sinkDurationMs = 360;
        var startTs = null;
        var lastBounceIdx = -1;
        var bounceFlashStart = 0;
        var bounceFlashX = -50;
        var bounceFlashY = -50;

        function frame(ts) {
          if (destroyed) { resolve(sim.pocket); return; }
          if (startTs === null) startTs = ts;
          var elapsed = ts - startTs;

          if (elapsed < moveDurationMs) {
            var dist = (elapsed / moveDurationMs) * totalLen;
            var curX = segs[0].ax;
            var curY = segs[0].ay;
            var dParts = ['M ' + segs[0].ax.toFixed(1) + ' ' + segs[0].ay.toFixed(1)];

            for (var s = 0; s < segs.length; s++) {
              var seg = segs[s];
              if (dist >= seg.endDist) {
                dParts.push('L ' + seg.bx.toFixed(1) + ' ' + seg.by.toFixed(1));
                if (seg.endIsBounce && s > lastBounceIdx) {
                  lastBounceIdx = s;
                  bounceFlashStart = ts;
                  bounceFlashX = seg.bx;
                  bounceFlashY = seg.by;
                }
              } else {
                var frac = seg.len > 0 ? (dist - seg.startDist) / seg.len : 0;
                curX = seg.ax + (seg.bx - seg.ax) * frac;
                curY = seg.ay + (seg.by - seg.ay) * frac;
                dParts.push('L ' + curX.toFixed(1) + ' ' + curY.toFixed(1));
                break;
              }
            }

            if (trailEl) trailEl.setAttribute('d', dParts.join(' '));
            if (ballGrp) {
              ballGrp.setAttribute('transform', 'translate(' + curX.toFixed(1) + ', ' + curY.toFixed(1) + ') scale(1)');
              ballGrp.setAttribute('opacity', '1');
            }

            if (bounceEl && bounceFlashStart > 0) {
              var bAge = ts - bounceFlashStart;
              if (bAge < 280) {
                var bt = bAge / 280;
                bounceEl.setAttribute('cx', bounceFlashX.toFixed(1));
                bounceEl.setAttribute('cy', bounceFlashY.toFixed(1));
                bounceEl.setAttribute('r', (8 + bt * 18).toFixed(1));
                bounceEl.setAttribute('opacity', (1 - bt).toFixed(2));
              } else {
                bounceEl.setAttribute('opacity', '0');
              }
            }

            rafId = requestAnimationFrame(frame);
          } else {
            // Fase final: caer dentro del agujero
            var fullPath = ['M ' + segs[0].ax.toFixed(1) + ' ' + segs[0].ay.toFixed(1)];
            for (var k = 0; k < segs.length; k++) {
              fullPath.push('L ' + segs[k].bx.toFixed(1) + ' ' + segs[k].by.toFixed(1));
            }
            if (trailEl) trailEl.setAttribute('d', fullPath.join(' '));
            if (bounceEl) bounceEl.setAttribute('opacity', '0');

            var lastSeg = segs[segs.length - 1];
            var sinkT = Math.min(1, (elapsed - moveDurationMs) / sinkDurationMs);
            var scale = Math.max(0.2, 1 - sinkT * 0.8);
            var op = Math.max(0, 1 - sinkT);
            if (ballGrp) {
              ballGrp.setAttribute(
                'transform',
                'translate(' + lastSeg.bx.toFixed(1) + ', ' + lastSeg.by.toFixed(1) + ') scale(' + scale.toFixed(2) + ')'
              );
              ballGrp.setAttribute('opacity', op.toFixed(2));
            }

            if (sinkT < 1) {
              rafId = requestAnimationFrame(frame);
            } else {
              resolve(sim.pocket);
            }
          }
        }

        rafId = requestAnimationFrame(frame);
      });
    }

    async function handleStart() {
      if (destroyed || noTurns || phase === 'starting' || phase === 'choose' || phase === 'animating') return;
      var dni = autoUseAppDni ? clientDni : cleanDni(dniInp ? dniInp.value : '');
      if (dni.length < 6) {
        if (typeof opts.onToast === 'function') {
          opts.onToast('Ingresá un número de documento (DNI) válido para jugar.', true);
        }
        if (dniInp && !autoUseAppDni) dniInp.focus();
        return;
      }

      phase = 'starting';
      clearAutoClearTimer();
      resetPocketVisuals();
      setChoosingEnabled(false);
      if (startBtn) {
        startBtn.disabled = true;
        startBtn.textContent = 'PREPARANDO...';
      }
      if (statusEl) statusEl.textContent = '';

      var resp;
      try {
        var r = await fetch(apiUrl, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pool_start',
            origen: mode === 'kiosco' ? 'kiosco_windows' : 'app',
            clienteDni: dni,
            clienteId: !autoUseAppDni ? null : (clientInfo.id || null),
            clienteCodigo: !autoUseAppDni ? '' : (clientInfo.codigo || ''),
            clienteNombre: !autoUseAppDni ? '' : (clientInfo.nombre || '')
          })
        });
        resp = await r.json().catch(function () {
          return { ok: false, message: 'Error de conexión.' };
        });
      } catch (_e) {
        resp = { ok: false, message: 'No se pudo conectar con el servidor.' };
      }

      if (destroyed) return;

      if (!resp || !resp.ok) {
        phase = 'idle';
        if (startBtn) {
          startBtn.disabled = false;
          startBtn.textContent = 'JUGAR AHORA';
        }
        if (dniInp && !autoUseAppDni) dniInp.value = '';
        if (resp && resp.limitReached) {
          if (autoUseAppDni) {
            noTurns = true;
            if (startBtn) {
              startBtn.disabled = true;
              startBtn.textContent = 'VOLVÉ MAÑANA';
            }
          }
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('Próxima posibilidad mañana', function () {
              if (dniInp && !autoUseAppDni) dniInp.focus();
            });
          }
        } else if (typeof opts.onToast === 'function') {
          opts.onToast((resp && resp.message) || 'No se pudo iniciar la jugada.', true);
          if (dniInp && !autoUseAppDni) dniInp.focus();
        }
        return;
      }

      if (typeof opts.onHandStarted === 'function') {
        opts.onHandStarted(resp);
      }

      activeHand = {
        poolToken: resp.poolToken,
        x0: Number(resp.x0),
        y0: Number(resp.y0),
        dx0: Number(resp.dx0),
        dy0: Number(resp.dy0),
        esDemo: Boolean(resp.esDemo)
      };

      phase = 'choose';
      placeBallAndArrow(activeHand.x0, activeHand.y0, activeHand.dx0, activeHand.dy0);
      setChoosingEnabled(true);
      if (startBtn) {
        startBtn.disabled = true;
        startBtn.textContent = 'ELEGÍ UN AGUJERO';
      }
      if (statusEl) {
        statusEl.textContent = '¿En qué agujero cae la bola? Rebota en cada banda siempre en diagonal.';
      }
    }

    async function handlePickPocket(pocketId) {
      if (destroyed || phase !== 'choose' || !activeHand) return;
      phase = 'animating';
      setChoosingEnabled(false);

      // Resaltar elección del jugador
      setPocketStyle(pocketId, 'chosen');
      var chosenBtn = picksWrap && picksWrap.querySelector('[data-pl-pick="' + pocketId + '"]');
      if (chosenBtn) chosenBtn.classList.add('is-chosen');
      if (startBtn) startBtn.textContent = 'TIRANDO...';
      if (statusEl) statusEl.textContent = 'Elegiste el agujero ' + pocketId + '...';

      var handSnap = activeHand;
      var finishPromise = fetch(apiUrl, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pool_finish',
          poolToken: handSnap.poolToken,
          chosenPocket: pocketId
        })
      })
        .then(function (r) {
          return r.json().catch(function () { return { ok: false, message: 'Error de conexión.' }; });
        })
        .catch(function () {
          return { ok: false, message: 'No se pudo conectar con el servidor.' };
        });

      var animPromise = animateTrajectory(handSnap.x0, handSnap.y0, handSnap.dx0, handSnap.dy0);
      var results = await Promise.all([finishPromise, animPromise]);
      if (destroyed) return;

      var resp = results[0];
      var realPocket = (resp && resp.correctPocket) || results[1];
      activeHand = null;
      phase = 'done';

      // Resaltar resultado en mesa y botones
      if (realPocket) {
        setPocketStyle(realPocket, 'correct');
        var realBtn = picksWrap && picksWrap.querySelector('[data-pl-pick="' + realPocket + '"]');
        if (realBtn) {
          realBtn.classList.remove('is-chosen');
          realBtn.classList.add('is-correct');
        }
      }
      if (realPocket && pocketId !== realPocket) {
        setPocketStyle(pocketId, 'wrong');
        if (chosenBtn) {
          chosenBtn.classList.remove('is-chosen');
          chosenBtn.classList.add('is-wrong');
        }
      }

      if (autoUseAppDni && !handSnap.esDemo) {
        noTurns = true;
        if (startBtn) {
          startBtn.disabled = true;
          startBtn.textContent = 'VOLVÉ MAÑANA';
        }
      } else {
        if (startBtn) {
          startBtn.disabled = false;
          startBtn.textContent = 'JUGAR AHORA';
        }
        if (dniInp && !autoUseAppDni) {
          dniInp.value = '';
        }
      }

      if (!resp || !resp.ok) {
        if (typeof opts.onToast === 'function') {
          opts.onToast((resp && resp.message) || 'No se pudo completar la jugada.', true);
        }
        phase = 'idle';
        return;
      }

      if (resp.won && resp.codigoRecord) {
        if (statusEl) {
          statusEl.textContent = '🎉 ¡Acertaste el agujero ' + realPocket + '! ' + (resp.codigoRecord.premioNombre || '¡Ganaste!');
        }
        scheduleBoardAutoClear();
        if (typeof opts.onWin === 'function') {
          opts.onWin(resp, function () {
            phase = 'idle';
            if (!autoUseAppDni && dniInp) dniInp.focus();
          });
        } else {
          phase = 'idle';
        }
      } else {
        if (statusEl) {
          statusEl.textContent = resp.matchedPocket
            ? '🎱 ¡Acertaste el agujero ' + realPocket + '! Sin premios disponibles en el ciclo actual.'
            : '🍀 La bola cayó en el agujero ' + realPocket + ' · Siga Participando';
        }
        phase = 'idle';
        scheduleBoardAutoClear();
        if (!autoUseAppDni && dniInp) {
          setTimeout(function () {
            if (!destroyed && phase === 'idle') dniInp.focus();
          }, 900);
        }
      }
    }

    // Tablero limpio hasta iniciar una nueva jugada
    clearBoard();

    if (startBtn) startBtn.addEventListener('click', handleStart);
    if (dniInp && !autoUseAppDni) {
      setTimeout(function () { if (!destroyed) dniInp.focus(); }, 60);
      dniInp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); handleStart(); }
      });
    }

    container.querySelectorAll('.ms-pl-pocket-hit').forEach(function (g) {
      var pk = g.getAttribute('data-pl-pocket');
      var onSelect = function () {
        if (phase === 'choose' && pk) handlePickPocket(pk);
      };
      g.addEventListener('click', onSelect);
      g.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      });
    });

    if (picksWrap) {
      picksWrap.querySelectorAll('.ms-pl-pick-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pk = btn.getAttribute('data-pl-pick');
          if (phase === 'choose' && pk) handlePickPocket(pk);
        });
      });
    }

    return {
      destroy: function () {
        destroyed = true;
        clearAutoClearTimer();
        if (rafId) cancelAnimationFrame(rafId);
        container.innerHTML = '';
      }
    };
  }

  window.MS_POOL = {
    mount: mount,
    simulatePath: simulatePath
  };
})();
