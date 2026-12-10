/* ==========================================================================
   MOTOR COMPARTIDO: RUEDA DE LA FORTUNA — MINISISTEMA ERP & APP / SALÓN
   Expone window.MS_RULETA.mount(container, options)
   - SVG vectorial HiDPI con <image preserveAspectRatio="xMidYMid meet"> (1:1 sin deformar)
   - Casilleros configurables (8, 12, 16, 20, 24) con premios intercalados y Siga Participando
   - Giro suave acelerado por GPU (6,4s) frenando exactamente en el gajo sorteado
   - DNI obligatorio en Salón / automático en App, 1 jugada/día, DNI demo 22.523.947
   ========================================================================== */
(function () {
  'use strict';

  var SLICE_PALETTE = [
    '#d97706', // dorado ámbar
    '#16a34a', // verde esmeralda
    '#0284c7', // azul cielo
    '#e11d48', // carmesí
    '#7c3aed', // violeta
    '#ea580c', // naranja
    '#0d9488', // turquesa
    '#ca8a04', // oro brillante
    '#2563eb', // azul real
    '#db2777'  // magenta
  ];
  var SIGA_COLORS = ['#1e293b', '#334155'];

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

  function shortLabel(text, maxLen) {
    var s = String(text || '').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(3, maxLen - 1)).trim() + '…';
  }

  function injectRuletaStyles() {
    if (document.getElementById('ms-ruleta-engine-styles')) return;
    var style = document.createElement('style');
    style.id = 'ms-ruleta-engine-styles';
    style.textContent =
      '.ms-rf-wrap{--rf-size:min(86vw,356px);--rf-accent:#d4a017;display:flex;flex-direction:column;align-items:center;gap:1.05rem;width:100%;max-width:760px;margin:0 auto;box-sizing:border-box;}' +
      '@media (min-width:900px){' +
        '.ms-rf-wrap{--rf-size:clamp(420px,56vh,540px);max-width:920px;}' +
      '}' +
      ':fullscreen .ms-rf-wrap,.is-juegos-fullscreen .ms-rf-wrap{--rf-size:clamp(460px,64vh,630px);max-width:980px;}' +
      '.ms-rf-controls{width:min(100%,var(--rf-size));display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;box-sizing:border-box;}' +
      '.ms-rf-controls.is-app-auto{grid-template-columns:1fr;}' +
      '.ms-rf-dni-field{display:flex;flex-direction:column;gap:0.3rem;min-width:0;}' +
      '.ms-rf-dni-field[hidden]{display:none !important;}' +
      '.ms-rf-dni-label{font-size:0.76rem;font-weight:900;letter-spacing:0.05em;text-transform:uppercase;color:var(--rf-accent,#d4a017);padding-left:0.15rem;}' +
      '.ms-rf-dni-input{width:100%;height:54px;padding:0 0.75rem;border-radius:12px;border:2.5px solid var(--rf-accent,#d4a017);background:#ffffff;color:#111827;font-size:1.1rem;font-weight:900;letter-spacing:0.05em;text-align:center;box-sizing:border-box;box-shadow:0 4px 14px rgba(0,0,0,0.2);}' +
      '.ms-rf-spin-btn{width:100%;height:54px;min-height:54px;padding:0 1rem;border-radius:12px;font-size:1rem;font-weight:900;letter-spacing:0.04em;white-space:nowrap;justify-content:center;box-sizing:border-box;cursor:pointer;border:none;background:var(--rf-accent,#d4a017);color:#111827;box-shadow:0 6px 18px rgba(0,0,0,0.24);transition:transform 0.14s,opacity 0.14s;}' +
      '.ms-rf-spin-btn:hover:not(:disabled){transform:translateY(-1px);}' +
      '.ms-rf-spin-btn:disabled{opacity:0.6;cursor:not-allowed;}' +
      '.ms-rf-wheel-stage{position:relative;width:var(--rf-size);height:var(--rf-size);display:flex;align-items:center;justify-content:center;user-select:none;-webkit-user-select:none;}' +
      '.ms-rf-pointer{position:absolute;top:-14px;left:50%;transform:translateX(-50%);z-index:8;width:36px;height:44px;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.45));transition:transform 0.18s ease;}' +
      '.ms-rf-pointer.is-win{transform:translateX(-50%) scale(1.16);filter:drop-shadow(0 0 14px rgba(34,197,94,0.85));}' +
      '.ms-rf-ring{position:relative;width:100%;height:100%;border-radius:50%;padding:10px;box-sizing:border-box;background:radial-gradient(circle at 30% 30%,#3f3f46 0%,#18181b 65%,#09090b 100%);border:4px solid var(--rf-accent,#d4a017);box-shadow:0 16px 40px rgba(0,0,0,0.38),inset 0 0 18px rgba(0,0,0,0.65);}' +
      '.ms-rf-ring.is-win{border-color:#22c55e;box-shadow:0 0 34px rgba(34,197,94,0.5),0 16px 40px rgba(0,0,0,0.38);}' +
      '.ms-rf-rotor{width:100%;height:100%;border-radius:50%;will-change:transform;transform:rotate(0deg);}' +
      '.ms-rf-rotor svg{width:100%;height:100%;display:block;border-radius:50%;}' +
      '.ms-rf-hub{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:6;width:19%;height:19%;min-width:56px;min-height:56px;border-radius:50%;background:#ffffff;border:3.5px solid var(--rf-accent,#d4a017);box-shadow:0 6px 18px rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;overflow:hidden;padding:6px;box-sizing:border-box;pointer-events:none;}' +
      '.ms-rf-hub img{width:100%;height:100%;object-fit:contain;display:block;}' +
      '.ms-rf-hub-star{font-size:1.5rem;line-height:1;}' +
      '.ms-rf-status{min-height:24px;font-size:0.95rem;font-weight:800;text-align:center;color:var(--text-primary,#f8fafc);}';
    document.head.appendChild(style);
  }

  /**
   * Construye exactamente N casilleros intercalando premios activos y "Siga Participando"
   */
  function buildWheelSegments(premios, casillerosCount) {
    var N = Math.max(6, Math.min(24, parseInt(casillerosCount || '12', 10) || 12));
    var list = Array.isArray(premios) ? premios.filter(function (p) { return p && p.activo !== false; }) : [];
    var sigaItem = list.find(function (p) { return p.tipo === 'siga_participando'; }) || {
      id: 'rf_siga',
      nombre: 'Siga Participando',
      tipo: 'siga_participando',
      icono: '🍀',
      imagenUrl: ''
    };
    var winners = list.filter(function (p) { return p.tipo !== 'siga_participando'; });

    if (winners.length === 0) {
      var onlySiga = [];
      for (var k = 0; k < N; k++) onlySiga.push(sigaItem);
      return onlySiga;
    }

    // Determinar cuántos casilleros de premios vs Siga Participando
    var minSiga = Math.max(2, Math.round(N * 0.35));
    var maxWinSlots = Math.max(1, N - minSiga);
    var winSlotsCount;
    if (winners.length <= maxWinSlots) {
      winSlotsCount = Math.max(winners.length, Math.min(maxWinSlots, Math.round(N * 0.55)));
    } else {
      // Si hay muchos premios, mostrar tantos premios distintos como entren dejando al menos 2 Siga Participando
      winSlotsCount = Math.min(winners.length, Math.max(1, N - 2));
    }
    var sigaSlotsCount = Math.max(0, N - winSlotsCount);

    // Seleccionar los premios para winSlotsCount (asegurando variedad y repitiendo si sobran lugares)
    var orderedWinners = winners.slice().sort(function (a, b) {
      return (Number(b.cantidadPorCiclo) || 0) - (Number(a.cantidadPorCiclo) || 0);
    });
    var winList = [];
    for (var w = 0; w < winSlotsCount; w++) {
      winList.push(orderedWinners[w % orderedWinners.length]);
    }

    // Intercalar uniformemente winList y sigaSlotsCount usando algoritmo de Bresenham
    var segments = new Array(N);
    var sigaPositions = {};
    if (sigaSlotsCount > 0) {
      for (var s = 0; s < sigaSlotsCount; s++) {
        var pos = Math.floor(((s + 0.5) * N) / sigaSlotsCount);
        while (sigaPositions[pos]) pos = (pos + 1) % N;
        sigaPositions[pos] = true;
      }
    }
    var wCursor = 0;
    for (var idx = 0; idx < N; idx++) {
      if (sigaPositions[idx]) {
        segments[idx] = sigaItem;
      } else {
        segments[idx] = winList[wCursor % winList.length];
        wCursor++;
      }
    }
    return segments;
  }

  function buildWheelSvg(segments, uidPrefix) {
    var N = segments.length;
    var cx = 250;
    var cy = 250;
    var R = 240;
    var sliceAngle = 360 / N;
    var defs = [];
    var slices = [];
    var pegs = [];
    var colorIdx = 0;
    var sigaIdx = 0;

    // Tamaño adaptativo de foto y texto según cantidad de casilleros
    var imgBox = N <= 8 ? 64 : N <= 12 ? 52 : N <= 16 ? 42 : N <= 20 ? 34 : 28;
    var imgDist = N <= 12 ? 168 : N <= 16 ? 174 : 182;
    var txtDist = N <= 12 ? 148 : N <= 16 ? 156 : 168;
    var fontSize = N <= 8 ? 16 : N <= 12 ? 13.5 : N <= 16 ? 11.5 : N <= 20 ? 10 : 8.8;
    var subFontSize = N <= 12 ? 9.5 : 8;
    var maxChars = N <= 8 ? 15 : N <= 12 ? 13 : N <= 16 ? 11 : 9;

    for (var i = 0; i < N; i++) {
      var item = segments[i];
      var isSiga = item.tipo === 'siga_participando';
      var startDeg = i * sliceAngle - 90;
      var endDeg = (i + 1) * sliceAngle - 90;
      var midDeg = startDeg + sliceAngle / 2;

      var rad1 = (startDeg * Math.PI) / 180;
      var rad2 = (endDeg * Math.PI) / 180;
      var radMid = (midDeg * Math.PI) / 180;

      var x1 = cx + R * Math.cos(rad1);
      var y1 = cy + R * Math.sin(rad1);
      var x2 = cx + R * Math.cos(rad2);
      var y2 = cy + R * Math.sin(rad2);
      var largeArc = sliceAngle > 180 ? 1 : 0;

      var fill;
      if (isSiga) {
        fill = SIGA_COLORS[sigaIdx % SIGA_COLORS.length];
        sigaIdx++;
      } else {
        fill = SLICE_PALETTE[colorIdx % SLICE_PALETTE.length];
        colorIdx++;
      }

      var pathD =
        'M ' + cx + ' ' + cy +
        ' L ' + x1.toFixed(2) + ' ' + y1.toFixed(2) +
        ' A ' + R + ' ' + R + ' 0 ' + largeArc + ' 1 ' + x2.toFixed(2) + ' ' + y2.toFixed(2) +
        ' Z';

      var contentHtml = '';
      if (item.imagenUrl) {
        var ix = cx + imgDist * Math.cos(radMid);
        var iy = cy + imgDist * Math.sin(radMid);
        var clipId = uidPrefix + '_clip_' + i;
        var half = imgBox / 2;
        var rotImg = midDeg + 90;
        defs.push(
          '<clipPath id="' + clipId + '">' +
            '<rect x="' + (-half + 2) + '" y="' + (-half + 2) + '" width="' + (imgBox - 4) + '" height="' + (imgBox - 4) + '" rx="6" ry="6"></rect>' +
          '</clipPath>'
        );
        var lblDist = imgDist - half - 14;
        var lx = cx + lblDist * Math.cos(radMid);
        var ly = cy + lblDist * Math.sin(radMid);
        contentHtml =
          '<g transform="translate(' + ix.toFixed(2) + ',' + iy.toFixed(2) + ') rotate(' + rotImg.toFixed(2) + ')">' +
            '<rect x="' + (-half) + '" y="' + (-half) + '" width="' + imgBox + '" height="' + imgBox + '" rx="8" ry="8" fill="#ffffff" stroke="rgba(15,23,42,0.22)" stroke-width="1.5"></rect>' +
            '<image href="' + esc(item.imagenUrl) + '" x="' + (-half + 3) + '" y="' + (-half + 3) + '" width="' + (imgBox - 6) + '" height="' + (imgBox - 6) + '" preserveAspectRatio="xMidYMid meet" clip-path="url(#' + clipId + ')"></image>' +
          '</g>' +
          (N <= 16
            ? '<g transform="translate(' + lx.toFixed(2) + ',' + ly.toFixed(2) + ') rotate(' + rotImg.toFixed(2) + ')">' +
                '<text x="0" y="0" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-weight="800" font-size="' + subFontSize + '" style="text-shadow:0 1px 2px rgba(0,0,0,0.65);">' +
                  esc(shortLabel(item.nombre, maxChars)) +
                '</text>' +
              '</g>'
            : '');
      } else {
        var tx = cx + txtDist * Math.cos(radMid);
        var ty = cy + txtDist * Math.sin(radMid);
        // Texto orientado a lo largo del radio (fácil de leer en cualquier cantidad de gajos)
        var radialRot = midDeg;
        var flip = midDeg > 90 && midDeg < 270;
        if (flip) radialRot += 180;
        var labelMain = isSiga
          ? (N <= 12 ? '🍀 SIGA' : '🍀')
          : shortLabel(item.icono && item.icono !== '🎁' ? item.icono : item.nombre, maxChars);
        var labelSub = !isSiga && item.icono && item.icono !== '🎁' && N <= 16
          ? shortLabel(item.nombre, maxChars + 2)
          : (isSiga && N <= 12 ? 'PARTICIPANDO' : '');
        contentHtml =
          '<g transform="translate(' + tx.toFixed(2) + ',' + ty.toFixed(2) + ') rotate(' + radialRot.toFixed(2) + ')">' +
            '<text x="0" y="' + (labelSub ? -6 : 0) + '" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-weight="900" font-size="' + fontSize + '" style="text-shadow:0 1px 3px rgba(0,0,0,0.55);">' +
              esc(labelMain) +
            '</text>' +
            (labelSub
              ? '<text x="0" y="9" text-anchor="middle" dominant-baseline="middle" fill="rgba(255,255,255,0.9)" font-family="system-ui,-apple-system,sans-serif" font-weight="700" font-size="' + subFontSize + '" style="text-shadow:0 1px 2px rgba(0,0,0,0.5);">' +
                  esc(labelSub) +
                '</text>'
              : '') +
          '</g>';
      }

      slices.push(
        '<g>' +
          '<path d="' + pathD + '" fill="' + fill + '" stroke="rgba(255,255,255,0.42)" stroke-width="2"></path>' +
          contentHtml +
        '</g>'
      );

      // Clavija metálica perimetral en el borde de cada gajo
      var px = cx + (R - 6) * Math.cos(rad1);
      var py = cy + (R - 6) * Math.sin(rad1);
      pegs.push(
        '<circle cx="' + px.toFixed(2) + '" cy="' + py.toFixed(2) + '" r="4.5" fill="#fef08a" stroke="#713f12" stroke-width="1.4"></circle>'
      );
    }

    return (
      '<svg viewBox="0 0 500 500" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' + defs.join('') + '</defs>' +
        slices.join('') +
        '<circle cx="250" cy="250" r="240" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="4"></circle>' +
        pegs.join('') +
      '</svg>'
    );
  }

  function mount(container, options) {
    if (!container) return null;
    injectRuletaStyles();

    var opts = options || {};
    var mode = opts.mode === 'app' ? 'app' : 'kiosco';
    var apiUrl = opts.apiUrl || '/sistema/api/juegos.php';
    var accentColor = opts.accentColor || '#d4a017';
    var brandLogo = opts.brandLogo || '';
    var casilleros = Math.max(6, Math.min(24, parseInt(opts.casillerosRueda || '12', 10) || 12));
    var premios = Array.isArray(opts.premios) ? opts.premios : [];
    var clientDni = cleanDni(opts.clientDni || '');
    var clientInfo = opts.clientInfo || {};
    var autoUseAppDni = mode === 'app' && clientDni.length >= 6;
    var disabledNoTurns = Boolean(opts.noTurns);

    var segments = buildWheelSegments(premios, casilleros);
    var uidPrefix = 'rf_' + Math.random().toString(36).slice(2, 8);
    var currentDeg = 0;
    var spinning = false;
    var destroyed = false;
    var spinTimer = null;

    container.innerHTML =
      '<div class="ms-rf-wrap" style="--rf-accent:' + esc(accentColor) + ';">' +
        '<div class="ms-rf-controls' + (autoUseAppDni ? ' is-app-auto' : '') + '">' +
          '<div class="ms-rf-dni-field"' + (autoUseAppDni ? ' hidden' : '') + '>' +
            '<label class="ms-rf-dni-label" for="' + uidPrefix + '_dni">N° DE DOCUMENTO (DNI)</label>' +
            '<input type="tel" id="' + uidPrefix + '_dni" class="ms-rf-dni-input" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="14" placeholder="Ingresá tu DNI" autocomplete="off" value="' + esc(autoUseAppDni ? clientDni : '') + '"' + (autoUseAppDni ? ' readonly' : '') + '>' +
          '</div>' +
          '<button type="button" id="' + uidPrefix + '_spin" class="ms-rf-spin-btn"' + (disabledNoTurns ? ' disabled' : '') + '>' +
            (disabledNoTurns ? 'VOLVÉ MAÑANA' : 'GIRAR RUEDA') +
          '</button>' +
        '</div>' +

        '<div class="ms-rf-wheel-stage">' +
          '<div class="ms-rf-pointer" id="' + uidPrefix + '_ptr">' +
            '<svg viewBox="0 0 40 48" width="36" height="44">' +
              '<polygon points="20,46 4,8 36,8" fill="' + esc(accentColor) + '" stroke="#111827" stroke-width="3" stroke-linejoin="round"></polygon>' +
              '<circle cx="20" cy="12" r="5" fill="#ffffff" stroke="#111827" stroke-width="2"></circle>' +
            '</svg>' +
          '</div>' +
          '<div class="ms-rf-ring" id="' + uidPrefix + '_ring">' +
            '<div class="ms-rf-rotor" id="' + uidPrefix + '_rotor">' +
              buildWheelSvg(segments, uidPrefix) +
            '</div>' +
            '<div class="ms-rf-hub">' +
              (brandLogo
                ? '<img src="' + esc(brandLogo) + '" alt="">'
                : '<span class="ms-rf-hub-star">⭐</span>') +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="ms-rf-status" id="' + uidPrefix + '_status"></div>' +
      '</div>';

    var dniInp = container.querySelector('#' + uidPrefix + '_dni');
    var spinBtn = container.querySelector('#' + uidPrefix + '_spin');
    var rotorEl = container.querySelector('#' + uidPrefix + '_rotor');
    var ringEl = container.querySelector('#' + uidPrefix + '_ring');
    var ptrEl = container.querySelector('#' + uidPrefix + '_ptr');
    var statusEl = container.querySelector('#' + uidPrefix + '_status');

    function rebuildWheelIfNeeded(targetPremio) {
      if (!targetPremio) return;
      var hasMatch = segments.some(function (s) { return s.id === targetPremio.id; });
      if (hasMatch) return;
      // Si el premio sorteado no estaba en los N casilleros (por haber más premios que gajos), reemplazar un gajo ganador
      var replaceIdx = segments.findIndex(function (s) { return s.tipo !== 'siga_participando'; });
      if (replaceIdx < 0) replaceIdx = 0;
      segments[replaceIdx] = targetPremio;
      if (rotorEl) {
        rotorEl.innerHTML = buildWheelSvg(segments, uidPrefix);
      }
    }

    function pickTargetSliceIndex(won, premioGanado) {
      var matches = [];
      if (won && premioGanado) {
        rebuildWheelIfNeeded(premioGanado);
        for (var i = 0; i < segments.length; i++) {
          if (segments[i].id === premioGanado.id) matches.push(i);
        }
      } else {
        for (var j = 0; j < segments.length; j++) {
          if (segments[j].tipo === 'siga_participando') matches.push(j);
        }
      }
      if (matches.length === 0) return 0;
      return matches[Math.floor(Math.random() * matches.length)];
    }

    function spinToSliceIndex(sliceIdx, isWin) {
      return new Promise(function (resolve) {
        if (!rotorEl || destroyed) { resolve(); return; }
        var N = segments.length;
        var sliceAngle = 360 / N;
        // El gajo i va desde i*sliceAngle hasta (i+1)*sliceAngle medido en sentido horario desde las 12 en punto.
        // Para que el centro de ese gajo quede bajo el puntero (0°), el ángulo final (mod 360) debe ser:
        // (360 - (sliceIdx * sliceAngle + sliceAngle / 2)) % 360
        var jitter = (Math.random() - 0.5) * sliceAngle * 0.5;
        var targetCenter = sliceIdx * sliceAngle + sliceAngle / 2 + jitter;
        var desiredMod = ((360 - targetCenter) % 360 + 360) % 360;
        var currentMod = ((currentDeg % 360) + 360) % 360;
        var delta = desiredMod - currentMod;
        if (delta < 0) delta += 360;
        var extraSpins = (6 + Math.floor(Math.random() * 3)) * 360;
        currentDeg = currentDeg + extraSpins + delta;

        var durationMs = 6400;
        rotorEl.style.transition = 'transform ' + durationMs + 'ms cubic-bezier(0.08, 0.88, 0.14, 1)';
        rotorEl.style.transform = 'rotate(' + currentDeg.toFixed(2) + 'deg)';

        spinTimer = setTimeout(function () {
          if (destroyed) { resolve(); return; }
          if (ringEl) ringEl.classList.toggle('is-win', Boolean(isWin));
          if (ptrEl) ptrEl.classList.toggle('is-win', Boolean(isWin));
          resolve();
        }, durationMs + 80);
      });
    }

    async function handleSpin() {
      if (spinning || destroyed) return;
      var dni = autoUseAppDni ? clientDni : cleanDni(dniInp ? dniInp.value : '');
      if (dni.length < 6) {
        if (typeof opts.onToast === 'function') {
          opts.onToast('Ingresá un número de documento (DNI) válido para girar.', true);
        }
        if (dniInp && !autoUseAppDni) dniInp.focus();
        return;
      }

      spinning = true;
      if (spinBtn) {
        spinBtn.disabled = true;
        spinBtn.textContent = 'GIRANDO...';
      }
      if (ringEl) ringEl.classList.remove('is-win');
      if (ptrEl) ptrEl.classList.remove('is-win');
      if (statusEl) statusEl.textContent = '';

      var resp;
      try {
        var r = await fetch(apiUrl, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'play',
            juegoKey: 'ruleta',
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
          spinBtn.textContent = 'GIRAR RUEDA';
        }
        if (dniInp && !autoUseAppDni) dniInp.value = '';
        if (resp && resp.limitReached) {
          if (autoUseAppDni && spinBtn) {
            spinBtn.disabled = true;
            spinBtn.textContent = 'VOLVÉ MAÑANA';
          }
          if (typeof opts.onNotice === 'function') {
            opts.onNotice('Próxima posibilidad mañana', function () {
              if (dniInp && !autoUseAppDni) dniInp.focus();
            });
          }
        } else if (typeof opts.onToast === 'function') {
          opts.onToast((resp && resp.message) || 'No se pudo girar la rueda.', true);
          if (dniInp && !autoUseAppDni) dniInp.focus();
        }
        return;
      }

      if (typeof opts.onSpinStarted === 'function') {
        opts.onSpinStarted(resp);
      }

      var targetIdx = pickTargetSliceIndex(Boolean(resp.won), resp.premioGanado);
      await spinToSliceIndex(targetIdx, Boolean(resp.won));

      if (destroyed) return;
      spinning = false;

      if (autoUseAppDni && !resp.esDemo) {
        if (spinBtn) {
          spinBtn.disabled = true;
          spinBtn.textContent = 'VOLVÉ MAÑANA';
        }
      } else {
        if (spinBtn) {
          spinBtn.disabled = false;
          spinBtn.textContent = 'GIRAR RUEDA';
        }
        if (dniInp && !autoUseAppDni) {
          dniInp.value = '';
        }
      }

      if (resp.won && resp.codigoRecord) {
        if (statusEl) statusEl.textContent = '🎉 ' + (resp.codigoRecord.premioNombre || '¡Ganaste!');
        if (typeof opts.onWin === 'function') {
          opts.onWin(resp, function () {
            if (dniInp && !autoUseAppDni) dniInp.focus();
          });
        }
      } else {
        if (statusEl) statusEl.textContent = '🍀 Siga Participando';
        if (dniInp && !autoUseAppDni) dniInp.focus();
      }
    }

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
        if (spinTimer) clearTimeout(spinTimer);
        container.innerHTML = '';
      }
    };
  }

  window.MS_RULETA = {
    mount: mount,
    buildWheelSegments: buildWheelSegments
  };
})();
