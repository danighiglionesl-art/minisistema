/* ==========================================================================
   MOTOR COMPARTIDO: RULETA DE CASINO — MINISISTEMA ERP & APP / SALÓN
   Expone window.MS_RULETA_CASINO.mount(container, options)
   - Ruleta Europea auténtica (0..36) con bolilla animada por requestAnimationFrame
   - Paño verde de casino SIN laterales (solo 0 y plenos 1..36)
   - Plenos configurables por jugada (mín. 3, máx. 12)
   - Integrado con pool compartido de premios, DNI obligatorio en Salón / auto en App
   ========================================================================== */
(function () {
  'use strict';

  var WHEEL_ORDER = [
    0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
    5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26
  ];

  var RED_NUMBERS = {
    1: true, 3: true, 5: true, 7: true, 9: true, 12: true, 14: true, 16: true, 18: true,
    19: true, 21: true, 23: true, 25: true, 27: true, 30: true, 32: true, 34: true, 36: true
  };

  function getNumberColor(n) {
    if (n === 0) return 'green';
    return RED_NUMBERS[n] ? 'red' : 'black';
  }

  function getNumberColorLabel(n) {
    if (n === 0) return 'VERDE';
    return RED_NUMBERS[n] ? 'ROJO' : 'NEGRO';
  }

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

  function injectCasinoRuletaStyles() {
    if (document.getElementById('ms-ruleta-casino-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-ruleta-casino-styles';
    style.textContent =
      '.ms-rc-wrap{--rc-accent:#d4a017;display:flex;flex-direction:column;align-items:center;gap:1rem;width:100%;max-width:980px;margin:0 auto;box-sizing:border-box;}' +
      '.ms-rc-controls{width:100%;max-width:560px;display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;box-sizing:border-box;}' +
      '.ms-rc-controls.is-app-auto{grid-template-columns:1fr;max-width:340px;}' +
      '.ms-rc-dni-field{display:flex;flex-direction:column;gap:0.3rem;min-width:0;}' +
      '.ms-rc-dni-field[hidden]{display:none !important;}' +
      '.ms-rc-dni-input{width:100%;height:54px;padding:0 0.75rem;border-radius:12px;border:2.5px solid var(--rc-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.1rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;box-shadow:0 4px 14px rgba(0,0,0,0.2);}' +
      '.ms-rc-spin-btn{width:100%;height:54px;min-height:54px;padding:0 1rem;border-radius:12px;font-size:1rem;font-weight:900;letter-spacing:0.04em;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;cursor:pointer;border:none;background:var(--rc-accent,#d4a017);color:#111827;box-shadow:0 6px 18px rgba(0,0,0,0.24);transition:transform 0.14s,opacity 0.14s;}' +
      '.ms-rc-spin-btn:hover:not(:disabled){transform:translateY(-1px);}' +
      '.ms-rc-spin-btn:disabled{opacity:0.58;cursor:not-allowed;}' +

      '.ms-rc-arena{width:100%;display:grid;grid-template-columns:minmax(270px,340px) minmax(0,1fr);gap:1.15rem;align-items:center;box-sizing:border-box;}' +
      ':fullscreen .ms-rc-arena,.is-juegos-fullscreen .ms-rc-arena{max-width:1120px;grid-template-columns:minmax(320px,410px) minmax(0,1fr);gap:1.5rem;}' +
      '@media (max-width:860px){.ms-rc-arena{grid-template-columns:1fr;justify-items:center;}}' +

      '.ms-rc-wheel-box{position:relative;width:min(82vw,330px);height:min(82vw,330px);display:flex;align-items:center;justify-content:center;user-select:none;-webkit-user-select:none;}' +
      ':fullscreen .ms-rc-wheel-box,.is-juegos-fullscreen .ms-rc-wheel-box{width:min(44vh,400px);height:min(44vh,400px);}' +
      '.ms-rc-wheel-box svg{width:100%;height:100%;display:block;filter:drop-shadow(0 14px 28px rgba(0,0,0,0.42));}' +
      '.ms-rc-result-pill{position:absolute;bottom:-10px;left:50%;transform:translateX(-50%);z-index:6;padding:0.28rem 0.9rem;border-radius:999px;font-size:0.86rem;font-weight:900;letter-spacing:0.04em;color:#ffffff;border:2px solid var(--rc-accent,#d4a017);background:#111827;box-shadow:0 6px 16px rgba(0,0,0,0.35);white-space:nowrap;opacity:0;transition:opacity 0.25s,transform 0.25s;}' +
      '.ms-rc-result-pill.is-show{opacity:1;transform:translateX(-50%) translateY(0);}' +
      '.ms-rc-result-pill.is-red{background:#b91c1c;}' +
      '.ms-rc-result-pill.is-black{background:#111827;}' +
      '.ms-rc-result-pill.is-green{background:#15803d;}' +

      '.ms-rc-felt-col{width:100%;display:flex;flex-direction:column;gap:0.65rem;min-width:0;}' +
      '.ms-rc-felt{width:100%;padding:0.75rem;border-radius:16px;background:radial-gradient(ellipse at 50% 40%,#166534 0%,#14532d 55%,#0b351c 100%);border:3px solid var(--rc-accent,#d4a017);box-shadow:inset 0 0 28px rgba(0,0,0,0.42),0 12px 28px rgba(0,0,0,0.28);box-sizing:border-box;user-select:none;-webkit-user-select:none;}' +
      '.ms-rc-grid{display:grid;grid-template-columns:52px repeat(12,minmax(0,1fr));grid-template-rows:repeat(3,54px);gap:4px;}' +
      ':fullscreen .ms-rc-grid,.is-juegos-fullscreen .ms-rc-grid{grid-template-columns:60px repeat(12,minmax(0,1fr));grid-template-rows:repeat(3,64px);gap:5px;}' +
      '.ms-rc-cell{position:relative;display:flex;align-items:center;justify-content:center;border-radius:8px;border:1.5px solid rgba(255,255,255,0.28);background:rgba(255,255,255,0.04);color:#ffffff;font-weight:900;font-size:0.96rem;cursor:pointer;padding:0;transition:transform 0.1s,background 0.14s,border-color 0.14s,box-shadow 0.14s;box-sizing:border-box;overflow:visible;}' +
      '.ms-rc-cell:hover:not(:disabled){background:rgba(255,255,255,0.16);border-color:var(--rc-accent,#d4a017);transform:scale(1.03);z-index:2;}' +
      '.ms-rc-cell:disabled{cursor:default;}' +
      '.ms-rc-cell--zero{grid-column:1;grid-row:1 / span 3;background:linear-gradient(180deg,#15803d 0%,#166534 100%);border-color:rgba(255,255,255,0.4);font-size:1.15rem;border-radius:10px;}' +
      '.ms-rc-num-oval{width:34px;height:34px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:0.9rem;font-weight:900;line-height:1;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,0.32);pointer-events:none;}' +
      '.ms-rc-num-oval--red{background:#b91c1c;color:#ffffff;}' +
      '.ms-rc-num-oval--black{background:#111827;color:#ffffff;}' +
      '.ms-rc-num-oval--green{background:#15803d;color:#ffffff;width:38px;height:38px;font-size:1.05rem;}' +

      '.ms-rc-cell.is-picked{border-color:var(--rc-accent,#d4a017);background:rgba(212,160,23,0.22);box-shadow:0 0 0 2px rgba(212,160,23,0.45);z-index:3;}' +
      '.ms-rc-chip{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:34px;height:34px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fffbeb 0%,var(--rc-accent,#d4a017) 58%,#92400e 100%);border:3px dashed #ffffff;box-shadow:0 4px 12px rgba(0,0,0,0.55),inset 0 0 0 2px rgba(17,24,39,0.25);display:flex;align-items:center;justify-content:center;font-size:0.82rem;font-weight:900;color:#111827;pointer-events:none;animation:msRcChipPop 0.16s ease-out;}' +
      '@keyframes msRcChipPop{from{transform:translate(-50%,-50%) scale(0.5);opacity:0;}to{transform:translate(-50%,-50%) scale(1);opacity:1;}}' +
      '.ms-rc-cell.is-landed{border-color:#ffffff;box-shadow:0 0 0 3px #ffffff,0 0 18px rgba(255,255,255,0.75);z-index:5;}' +
      '.ms-rc-cell.is-hit{border-color:#22c55e;background:rgba(34,197,94,0.36);box-shadow:0 0 0 3px #22c55e,0 0 24px rgba(34,197,94,0.85);z-index:6;}' +

      '.ms-rc-felt-bar{display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;padding:0.15rem 0.1rem;}' +
      '.ms-rc-counter{display:inline-flex;align-items:center;gap:0.45rem;padding:0.42rem 0.85rem;border-radius:10px;background:var(--bg-elevated,rgba(15,23,42,0.08));border:1px solid var(--border-subtle,rgba(148,163,184,0.32));font-size:0.86rem;font-weight:800;color:var(--text-primary,#111827);}' +
      '.ms-rc-felt-actions{display:grid;grid-template-columns:1fr 1fr;gap:0.5rem;}' +
      '.ms-rc-mini-btn{height:38px;min-width:104px;padding:0 0.85rem;border-radius:10px;border:1px solid var(--border-subtle,rgba(148,163,184,0.4));background:var(--bg-card,#ffffff);color:var(--text-primary,#111827);font-size:0.84rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:opacity 0.14s,border-color 0.14s;}' +
      '.ms-rc-mini-btn:hover:not(:disabled){border-color:var(--rc-accent,#d4a017);}' +
      '.ms-rc-mini-btn:disabled{opacity:0.5;cursor:not-allowed;}' +
      '.ms-rc-status{min-height:22px;font-size:0.95rem;font-weight:800;text-align:center;color:var(--text-primary,#111827);}' +

      '@media (max-width:640px){' +
        '.ms-rc-wheel-box{width:min(76vw,278px);height:min(76vw,278px);}' +
        '.ms-rc-felt{padding:0.55rem;}' +
        '.ms-rc-grid{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:44px repeat(12,42px);gap:4px;}' +
        '.ms-rc-cell--zero{grid-column:1 / span 3;grid-row:1;border-radius:10px;}' +
        '.ms-rc-num-oval{width:30px;height:30px;font-size:0.84rem;}' +
        '.ms-rc-chip{width:30px;height:30px;font-size:0.78rem;}' +
        '.ms-rc-felt-bar{justify-content:center;}' +
      '}';
    document.head.appendChild(style);
  }

  function buildCasinoWheelSvg(uid, accentColor) {
    var cx = 250;
    var cy = 250;
    var N = WHEEL_ORDER.length; // 37
    var step = 360 / N;
    var rOuter = 200;
    var rMid = 148;
    var rInner = 112;
    var pocketsHtml = [];
    var fretsHtml = [];
    var labelsHtml = [];

    for (var i = 0; i < N; i++) {
      var num = WHEEL_ORDER[i];
      var col = getNumberColor(num);
      var fill = col === 'green' ? '#15803d' : col === 'red' ? '#b91c1c' : '#111827';
      var fillInner = col === 'green' ? '#166534' : col === 'red' ? '#991b1b' : '#09090b';
      var startDeg = i * step - 90 - step / 2;
      var endDeg = startDeg + step;
      var midDeg = i * step - 90;

      var r1 = (startDeg * Math.PI) / 180;
      var r2 = (endDeg * Math.PI) / 180;
      var rm = (midDeg * Math.PI) / 180;

      // Número exterior (banda rMid..rOuter)
      var ox1 = cx + rOuter * Math.cos(r1);
      var oy1 = cy + rOuter * Math.sin(r1);
      var ox2 = cx + rOuter * Math.cos(r2);
      var oy2 = cy + rOuter * Math.sin(r2);
      var mx2 = cx + rMid * Math.cos(r2);
      var my2 = cy + rMid * Math.sin(r2);
      var mx1 = cx + rMid * Math.cos(r1);
      var my1 = cy + rMid * Math.sin(r1);

      pocketsHtml.push(
        '<path d="M ' + ox1.toFixed(2) + ' ' + oy1.toFixed(2) +
        ' A ' + rOuter + ' ' + rOuter + ' 0 0 1 ' + ox2.toFixed(2) + ' ' + oy2.toFixed(2) +
        ' L ' + mx2.toFixed(2) + ' ' + my2.toFixed(2) +
        ' A ' + rMid + ' ' + rMid + ' 0 0 0 ' + mx1.toFixed(2) + ' ' + my1.toFixed(2) +
        ' Z" fill="' + fill + '"></path>'
      );

      // Casillero interior donde cae la bolilla (rInner..rMid)
      var ix2 = cx + rInner * Math.cos(r2);
      var iy2 = cy + rInner * Math.sin(r2);
      var ix1 = cx + rInner * Math.cos(r1);
      var iy1 = cy + rInner * Math.sin(r1);
      pocketsHtml.push(
        '<path d="M ' + mx1.toFixed(2) + ' ' + my1.toFixed(2) +
        ' A ' + rMid + ' ' + rMid + ' 0 0 1 ' + mx2.toFixed(2) + ' ' + my2.toFixed(2) +
        ' L ' + ix2.toFixed(2) + ' ' + iy2.toFixed(2) +
        ' A ' + rInner + ' ' + rInner + ' 0 0 0 ' + ix1.toFixed(2) + ' ' + iy1.toFixed(2) +
        ' Z" fill="' + fillInner + '"></path>'
      );

      // Separador metálico (fret)
      fretsHtml.push(
        '<line x1="' + ix1.toFixed(2) + '" y1="' + iy1.toFixed(2) +
        '" x2="' + ox1.toFixed(2) + '" y2="' + oy1.toFixed(2) +
        '" stroke="#eab308" stroke-width="1.4" stroke-opacity="0.85"></line>'
      );

      // Texto del número radial
      var rTxt = 175;
      var tx = cx + rTxt * Math.cos(rm);
      var ty = cy + rTxt * Math.sin(rm);
      var rot = midDeg + 90;
      labelsHtml.push(
        '<text x="' + tx.toFixed(2) + '" y="' + ty.toFixed(2) +
        '" transform="rotate(' + rot.toFixed(2) + ' ' + tx.toFixed(2) + ' ' + ty.toFixed(2) + ')" ' +
        'text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-family="system-ui,Arial,sans-serif" font-size="13.5" font-weight="900">' +
        num + '</text>'
      );
    }

    // 8 deflectores metálicos (rombos) en la pista exterior
    var deflectorsHtml = [];
    for (var d = 0; d < 8; d++) {
      var dDeg = d * 45;
      var dRad = (dDeg * Math.PI) / 180;
      var dx = cx + 221 * Math.cos(dRad);
      var dy = cy + 221 * Math.sin(dRad);
      deflectorsHtml.push(
        '<rect x="' + (dx - 6).toFixed(1) + '" y="' + (dy - 2.5).toFixed(1) +
        '" width="12" height="5" rx="2" fill="#facc15" stroke="#713f12" stroke-width="0.8" ' +
        'transform="rotate(' + (dDeg + 90) + ' ' + dx.toFixed(1) + ' ' + dy.toFixed(1) + ')"></rect>'
      );
    }

    return (
      '<svg viewBox="0 0 500 500" aria-label="Ruleta de Casino">' +
        '<defs>' +
          '<radialGradient id="' + uid + '_wood" cx="35%" cy="30%" r="70%">' +
            '<stop offset="0%" stop-color="#7c2d12"></stop>' +
            '<stop offset="60%" stop-color="#451a03"></stop>' +
            '<stop offset="100%" stop-color="#1c0a00"></stop>' +
          '</radialGradient>' +
          '<radialGradient id="' + uid + '_cone" cx="35%" cy="30%" r="70%">' +
            '<stop offset="0%" stop-color="#3f3f46"></stop>' +
            '<stop offset="70%" stop-color="#18181b"></stop>' +
            '<stop offset="100%" stop-color="#09090b"></stop>' +
          '</radialGradient>' +
          '<radialGradient id="' + uid + '_gold" cx="35%" cy="30%" r="70%">' +
            '<stop offset="0%" stop-color="#fef08a"></stop>' +
            '<stop offset="55%" stop-color="' + esc(accentColor) + '"></stop>' +
            '<stop offset="100%" stop-color="#854d0e"></stop>' +
          '</radialGradient>' +
          '<radialGradient id="' + uid + '_ball_grad" cx="35%" cy="30%" r="65%">' +
            '<stop offset="0%" stop-color="#ffffff"></stop>' +
            '<stop offset="65%" stop-color="#f1f5f9"></stop>' +
            '<stop offset="100%" stop-color="#94a3b8"></stop>' +
          '</radialGradient>' +
        '</defs>' +

        // Cuerpo de madera exterior + pista de la bolilla
        '<circle cx="250" cy="250" r="246" fill="url(#' + uid + '_wood)" stroke="' + esc(accentColor) + '" stroke-width="5"></circle>' +
        '<circle cx="250" cy="250" r="230" fill="#291206" stroke="#ca8a04" stroke-width="2"></circle>' +
        '<circle cx="250" cy="250" r="206" fill="#0f172a" stroke="#eab308" stroke-width="2.5"></circle>' +
        deflectorsHtml.join('') +

        // Rotor giratorio (números + casilleros + torre central)
        '<g id="' + uid + '_rotor" transform="rotate(0 250 250)">' +
          pocketsHtml.join('') +
          fretsHtml.join('') +
          '<circle cx="250" cy="250" r="' + rMid + '" fill="none" stroke="#eab308" stroke-width="2"></circle>' +
          '<circle cx="250" cy="250" r="' + rInner + '" fill="url(#' + uid + '_cone)" stroke="#eab308" stroke-width="3"></circle>' +
          labelsHtml.join('') +
          // Torreta central de casino (cruz metálica giratoria)
          '<line x1="176" y1="250" x2="324" y2="250" stroke="url(#' + uid + '_gold)" stroke-width="8" stroke-linecap="round"></line>' +
          '<line x1="250" y1="176" x2="250" y2="324" stroke="url(#' + uid + '_gold)" stroke-width="8" stroke-linecap="round"></line>' +
          '<circle cx="176" cy="250" r="7" fill="url(#' + uid + '_gold)"></circle>' +
          '<circle cx="324" cy="250" r="7" fill="url(#' + uid + '_gold)"></circle>' +
          '<circle cx="250" cy="176" r="7" fill="url(#' + uid + '_gold)"></circle>' +
          '<circle cx="250" cy="324" r="7" fill="url(#' + uid + '_gold)"></circle>' +
          '<circle cx="250" cy="250" r="34" fill="url(#' + uid + '_gold)" stroke="#fef08a" stroke-width="2.5"></circle>' +
          '<circle cx="250" cy="250" r="14" fill="#18181b" stroke="#fef08a" stroke-width="2"></circle>' +
        '</g>' +

        // Bolilla de marfil (posición animada en JS)
        '<g id="' + uid + '_ball" transform="translate(250, 38)">' +
          '<circle cx="1.5" cy="2" r="8.5" fill="rgba(0,0,0,0.45)"></circle>' +
          '<circle cx="0" cy="0" r="8" fill="url(#' + uid + '_ball_grad)" stroke="#ffffff" stroke-width="0.9"></circle>' +
        '</g>' +
      '</svg>'
    );
  }

  function buildFeltNumbersHtml() {
    var html = [];
    // Cero (0)
    html.push(
      '<button type="button" class="ms-rc-cell ms-rc-cell--zero" data-rc-num="0" aria-label="Pleno 0">' +
        '<span class="ms-rc-num-oval ms-rc-num-oval--green">0</span>' +
      '</button>'
    );
    // En desktop usamos orden auténtico de paño horizontal (filas: 3..36, 2..35, 1..34).
    // Para que en móvil vertical quede 1,2,3 / 4,5,6 ... / 34,35,36 usamos grid-column y grid-row explícitos con CSS o generamos orden estándar 1..36 con ubicación CSS.
    // Más limpio y 100% preciso en ambos layouts: generar en orden de escritorio (row 1: 3..36, row 2: 2..35, row 3: 1..34) y en móvil ajustar order CSS!
    for (var n = 1; n <= 36; n++) {
      var col = getNumberColor(n);
      var colIdx = Math.ceil(n / 3) + 1; // 2..13 en desktop
      var rowFromBottom = ((n - 1) % 3); // 0->bottom(row3), 1->mid(row2), 2->top(row1)
      var deskRow = 3 - rowFromBottom;
      html.push(
        '<button type="button" class="ms-rc-cell" data-rc-num="' + n + '" data-desk-col="' + colIdx + '" data-desk-row="' + deskRow + '" aria-label="Pleno ' + n + '">' +
          '<span class="ms-rc-num-oval ms-rc-num-oval--' + col + '">' + n + '</span>' +
        '</button>'
      );
    }
    return html.join('');
  }

  function mount(container, options) {
    if (!container) return null;
    injectCasinoRuletaStyles();

    var opts = options || {};
    var mode = opts.mode === 'kiosco' ? 'kiosco' : 'app';
    var apiUrl = String(opts.apiUrl || '/sistema/api/juegos.php');
    var accentColor = String(opts.accentColor || '#d4a017');
    var plenosCount = Math.max(3, Math.min(12, parseInt(opts.plenosPorJugada || '3', 10) || 3));
    var clientDni = cleanDni(opts.clientDni || '');
    var clientInfo = opts.clientInfo || {};
    var autoUseAppDni = mode === 'app' && clientDni.length >= 6;
    var noTurns = Boolean(opts.noTurns);

    var uid = 'rc_' + Math.random().toString(36).slice(2, 8);
    var destroyed = false;
    var spinning = false;
    var rafId = null;
    var rotorDeg = 0;
    var chosenList = [];
    var lastLandedNum = null;

    container.innerHTML =
      '<div class="ms-rc-wrap" style="--rc-accent:' + esc(accentColor) + ';">' +
        '<div class="ms-rc-controls' + (autoUseAppDni ? ' is-app-auto' : '') + '">' +
          '<div class="ms-rc-dni-field"' + (autoUseAppDni ? ' hidden' : '') + '>' +
            '<input type="tel" class="ms-rc-dni-input" id="' + uid + '_dni" aria-label="Número de documento (DNI)" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="14" placeholder="Ingresá tu DNI" autocomplete="off" value="' + (autoUseAppDni ? esc(clientDni) : '') + '">' +
          '</div>' +
          '<button type="button" class="ms-rc-spin-btn" id="' + uid + '_spin"' + (noTurns ? ' disabled' : '') + '>' + (noTurns ? 'VOLVÉ MAÑANA' : 'GIRAR RULETA') + '</button>' +
        '</div>' +

        '<div class="ms-rc-arena">' +
          '<div class="ms-rc-wheel-box">' +
            buildCasinoWheelSvg(uid, accentColor) +
            '<div class="ms-rc-result-pill" id="' + uid + '_res_pill"></div>' +
          '</div>' +

          '<div class="ms-rc-felt-col">' +
            '<div class="ms-rc-felt">' +
              '<div class="ms-rc-grid" id="' + uid + '_grid">' +
                buildFeltNumbersHtml() +
              '</div>' +
            '</div>' +
            '<div class="ms-rc-felt-bar">' +
              '<div class="ms-rc-counter" id="' + uid + '_counter">Plenos: 0 / ' + plenosCount + '</div>' +
              '<div class="ms-rc-felt-actions">' +
                '<button type="button" class="ms-rc-mini-btn" id="' + uid + '_rand">Azar (' + plenosCount + ')</button>' +
                '<button type="button" class="ms-rc-mini-btn" id="' + uid + '_clear">Limpiar</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="ms-rc-status" id="' + uid + '_status"></div>' +
      '</div>';

    var dniInp = container.querySelector('#' + uid + '_dni');
    var spinBtn = container.querySelector('#' + uid + '_spin');
    var rotorEl = container.querySelector('#' + uid + '_rotor');
    var ballEl = container.querySelector('#' + uid + '_ball');
    var resPillEl = container.querySelector('#' + uid + '_res_pill');
    var gridEl = container.querySelector('#' + uid + '_grid');
    var counterEl = container.querySelector('#' + uid + '_counter');
    var randBtn = container.querySelector('#' + uid + '_rand');
    var clearBtn = container.querySelector('#' + uid + '_clear');
    var statusEl = container.querySelector('#' + uid + '_status');

    // Posicionar celdas 1..36 según layout desktop (3x12) vs móvil (12x3)
    var mqlMobile = window.matchMedia ? window.matchMedia('(max-width: 640px)') : null;
    function applyGridLayoutPositions() {
      if (!gridEl) return;
      var isMob = Boolean(mqlMobile && mqlMobile.matches);
      var cells = gridEl.querySelectorAll('.ms-rc-cell[data-desk-col]');
      cells.forEach(function (btn) {
        if (isMob) {
          btn.style.gridColumn = '';
          btn.style.gridRow = '';
        } else {
          btn.style.gridColumn = btn.getAttribute('data-desk-col');
          btn.style.gridRow = btn.getAttribute('data-desk-row');
        }
      });
    }
    applyGridLayoutPositions();
    if (mqlMobile && typeof mqlMobile.addEventListener === 'function') {
      mqlMobile.addEventListener('change', applyGridLayoutPositions);
    }

    function syncFeltUi() {
      if (!gridEl) return;
      var chosenSet = {};
      chosenList.forEach(function (n) { chosenSet[n] = true; });
      gridEl.querySelectorAll('.ms-rc-cell').forEach(function (btn) {
        var n = parseInt(btn.getAttribute('data-rc-num'), 10);
        var isPicked = Boolean(chosenSet[n]);
        btn.classList.toggle('is-picked', isPicked);
        var existingChip = btn.querySelector('.ms-rc-chip');
        if (isPicked && !existingChip) {
          var chip = document.createElement('span');
          chip.className = 'ms-rc-chip';
          chip.textContent = String(n);
          btn.appendChild(chip);
        } else if (!isPicked && existingChip) {
          existingChip.remove();
        }
        btn.disabled = spinning || noTurns;
      });
      if (counterEl) {
        counterEl.textContent = 'Plenos: ' + chosenList.length + ' / ' + plenosCount;
      }
      if (randBtn) randBtn.disabled = spinning || noTurns;
      if (clearBtn) clearBtn.disabled = spinning || noTurns || chosenList.length === 0;
    }

    function clearLandedMarks() {
      lastLandedNum = null;
      if (gridEl) {
        gridEl.querySelectorAll('.ms-rc-cell').forEach(function (btn) {
          btn.classList.remove('is-landed', 'is-hit');
        });
      }
      if (resPillEl) {
        resPillEl.className = 'ms-rc-result-pill';
        resPillEl.textContent = '';
      }
    }

    if (gridEl) {
      gridEl.addEventListener('click', function (e) {
        if (spinning || noTurns) return;
        var btn = e.target && e.target.closest ? e.target.closest('.ms-rc-cell') : null;
        if (!btn) return;
        var n = parseInt(btn.getAttribute('data-rc-num'), 10);
        if (!isFinite(n) || n < 0 || n > 36) return;
        clearLandedMarks();
        var idx = chosenList.indexOf(n);
        if (idx >= 0) {
          chosenList.splice(idx, 1);
        } else {
          if (chosenList.length >= plenosCount) {
            if (typeof opts.onToast === 'function') {
              opts.onToast('Ya elegiste ' + plenosCount + ' plenos. Tocá una ficha para cambiarla.', false);
            }
            return;
          }
          chosenList.push(n);
        }
        syncFeltUi();
      });
    }

    if (randBtn) {
      randBtn.addEventListener('click', function () {
        if (spinning || noTurns) return;
        clearLandedMarks();
        var pool = [];
        for (var i = 0; i <= 36; i++) pool.push(i);
        chosenList = [];
        for (var k = 0; k < plenosCount && pool.length > 0; k++) {
          var rIdx = Math.floor(Math.random() * pool.length);
          chosenList.push(pool.splice(rIdx, 1)[0]);
        }
        syncFeltUi();
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (spinning || noTurns) return;
        clearLandedMarks();
        chosenList = [];
        syncFeltUi();
      });
    }

    function setBallPolar(angleDeg, radius) {
      if (!ballEl) return;
      var rad = (angleDeg * Math.PI) / 180;
      var bx = 250 + radius * Math.cos(rad);
      var by = 250 + radius * Math.sin(rad);
      ballEl.setAttribute('transform', 'translate(' + bx.toFixed(2) + ', ' + by.toFixed(2) + ')');
    }

    function animateCasinoSpin(winningNumber, isWin) {
      return new Promise(function (resolve) {
        if (destroyed || !rotorEl || !ballEl) { resolve(); return; }
        var pocketIdx = WHEEL_ORDER.indexOf(winningNumber);
        if (pocketIdx < 0) pocketIdx = 0;
        var step = 360 / WHEEL_ORDER.length;
        var pocketLocalDeg = pocketIdx * step - 90;

        var startRotor = rotorDeg;
        var extraRotorSpins = (4 + Math.random() * 1.5) * 360;
        var endRotor = startRotor + extraRotorSpins;

        // El ángulo final exacto del casillero ganador en coordenadas del SVG:
        var finalPocketWorldDeg = endRotor + pocketLocalDeg;
        // La bolilla gira en sentido ANTIHORARIO (ángulo decreciente) ~6.5 vueltas y cae exactamente en finalPocketWorldDeg
        var totalBallTravelDeg = -(6 * 360 + Math.random() * 180);
        var startBallDeg = finalPocketWorldDeg - totalBallTravelDeg;

        var R_TRACK = 212;
        var R_POCKET = 132;
        var durationMs = 6200;
        var startTs = null;

        function frame(ts) {
          if (destroyed) { resolve(); return; }
          if (startTs === null) startTs = ts;
          var elapsed = ts - startTs;
          var t = Math.min(1, elapsed / durationMs);

          // Rotor: desaceleración suave cúbica
          var rotorEase = 1 - Math.pow(1 - t, 3);
          var curRotor = startRotor + (endRotor - startRotor) * rotorEase;
          rotorDeg = curRotor;
          rotorEl.setAttribute('transform', 'rotate(' + curRotor.toFixed(2) + ' 250 250)');

          // Posición exacta del casillero ganador en este instante
          var curPocketWorldDeg = curRotor + pocketLocalDeg;

          // Bolilla: órbita libre hasta t=0.72, caída espiral 0.72..0.88, asentada girando en el casillero 0.88..1.0
          var curBallDeg;
          var curBallR;
          if (t < 0.72) {
            var p1 = t / 0.72;
            var orbitEase = 1 - Math.pow(1 - p1, 2.2);
            // Al final de p1 (t=0.72), sincronizar ángulo cerca de curPocketWorldDeg + ~140°
            var targetAtDrop = curPocketWorldDeg + 125;
            curBallDeg = startBallDeg + (targetAtDrop - startBallDeg) * orbitEase;
            curBallR = R_TRACK;
          } else if (t < 0.88) {
            var p2 = (t - 0.72) / 0.16;
            var dropEase = 1 - Math.pow(1 - p2, 2.5);
            var remainAngle = 125 * (1 - dropEase);
            curBallDeg = curPocketWorldDeg + remainAngle;
            // Pequeño rebote al entrar al casillero
            var bounce = Math.sin(p2 * Math.PI * 2.5) * (1 - p2) * 8;
            curBallR = R_TRACK - (R_TRACK - R_POCKET) * dropEase + Math.abs(bounce);
          } else {
            var p3 = (t - 0.88) / 0.12;
            var settleJitter = Math.sin(p3 * Math.PI * 2) * (1 - p3) * 1.4;
            curBallDeg = curPocketWorldDeg + settleJitter;
            curBallR = R_POCKET;
          }
          setBallPolar(curBallDeg, curBallR);

          if (t < 1) {
            rafId = requestAnimationFrame(frame);
          } else {
            rotorDeg = endRotor % 360;
            rotorEl.setAttribute('transform', 'rotate(' + rotorDeg.toFixed(2) + ' 250 250)');
            setBallPolar(rotorDeg + pocketLocalDeg, R_POCKET);
            lastLandedNum = winningNumber;

            var col = getNumberColor(winningNumber);
            if (resPillEl) {
              resPillEl.className = 'ms-rc-result-pill is-show is-' + col;
              resPillEl.textContent = winningNumber + ' · ' + getNumberColorLabel(winningNumber);
            }
            if (gridEl) {
              var winCell = gridEl.querySelector('.ms-rc-cell[data-rc-num="' + winningNumber + '"]');
              if (winCell) {
                winCell.classList.add(isWin ? 'is-hit' : 'is-landed');
              }
            }
            resolve();
          }
        }

        rafId = requestAnimationFrame(frame);
      });
    }

    async function handleSpin() {
      if (spinning || destroyed || noTurns) return;
      var dni = autoUseAppDni ? clientDni : cleanDni(dniInp ? dniInp.value : '');
      if (dni.length < 6) {
        if (typeof opts.onToast === 'function') {
          opts.onToast('Ingresá un número de documento (DNI) válido para jugar.', true);
        }
        if (dniInp && !autoUseAppDni) dniInp.focus();
        return;
      }
      if (chosenList.length !== plenosCount) {
        if (typeof opts.onToast === 'function') {
          opts.onToast('Elegí exactamente ' + plenosCount + ' plenos en el paño antes de girar.', true);
        }
        return;
      }

      spinning = true;
      clearLandedMarks();
      syncFeltUi();
      if (spinBtn) {
        spinBtn.disabled = true;
        spinBtn.textContent = 'GIRANDO...';
      }
      if (statusEl) statusEl.textContent = '';

      var resp;
      try {
        var r = await fetch(apiUrl, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'play',
            juegoKey: 'ruleta_casino',
            chosenNumbers: chosenList.slice(),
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
        spinning = false;
        if (spinBtn) {
          spinBtn.disabled = false;
          spinBtn.textContent = 'GIRAR RULETA';
        }
        if (dniInp && !autoUseAppDni) dniInp.value = '';
        if (resp && resp.limitReached) {
          if (autoUseAppDni) {
            noTurns = true;
            if (spinBtn) {
              spinBtn.disabled = true;
              spinBtn.textContent = 'VOLVÉ MAÑANA';
            }
          }
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('Próxima posibilidad mañana', function () {
              if (dniInp && !autoUseAppDni) dniInp.focus();
            });
          }
        } else if (typeof opts.onToast === 'function') {
          opts.onToast((resp && resp.message) || 'No se pudo girar la ruleta.', true);
          if (dniInp && !autoUseAppDni) dniInp.focus();
        }
        syncFeltUi();
        return;
      }

      if (typeof opts.onSpinStarted === 'function') {
        opts.onSpinStarted(resp);
      }

      var winNum =
        typeof resp.winningNumber === 'number' && resp.winningNumber >= 0 && resp.winningNumber <= 36
          ? resp.winningNumber
          : chosenList[0] || 0;

      await animateCasinoSpin(winNum, Boolean(resp.won));

      if (destroyed) return;
      spinning = false;

      if (autoUseAppDni && !resp.esDemo) {
        noTurns = true;
        if (spinBtn) {
          spinBtn.disabled = true;
          spinBtn.textContent = 'VOLVÉ MAÑANA';
        }
      } else {
        if (spinBtn) {
          spinBtn.disabled = false;
          spinBtn.textContent = 'GIRAR RULETA';
        }
        if (dniInp && !autoUseAppDni) {
          dniInp.value = '';
        }
      }
      syncFeltUi();

      if (resp.won && resp.codigoRecord) {
        if (statusEl) {
          statusEl.textContent = '🎉 ¡Salió el ' + winNum + '! ' + (resp.codigoRecord.premioNombre || '¡Ganaste!');
        }
        if (typeof opts.onWin === 'function') {
          opts.onWin(resp, function () {
            if (!autoUseAppDni) {
              chosenList = [];
              clearLandedMarks();
              syncFeltUi();
              if (dniInp) dniInp.focus();
            }
          });
        }
      } else {
        if (statusEl) {
          statusEl.textContent = '🍀 Salió el ' + winNum + ' (' + getNumberColorLabel(winNum) + ') · Siga Participando';
        }
        if (!autoUseAppDni) {
          setTimeout(function () {
            if (destroyed || spinning) return;
            chosenList = [];
            syncFeltUi();
            if (dniInp) dniInp.focus();
          }, 1600);
        }
      }
    }

    syncFeltUi();
    if (spinBtn) spinBtn.addEventListener('click', handleSpin);
    if (dniInp && !autoUseAppDni) {
      setTimeout(function () { if (!destroyed) dniInp.focus(); }, 60);
      dniInp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); handleSpin(); }
      });
    }

    return {
      destroy: function () {
        destroyed = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (mqlMobile && typeof mqlMobile.removeEventListener === 'function') {
          mqlMobile.removeEventListener('change', applyGridLayoutPositions);
        }
        container.innerHTML = '';
      }
    };
  }

  window.MS_RULETA_CASINO = {
    mount: mount,
    WHEEL_ORDER: WHEEL_ORDER
  };
})();
