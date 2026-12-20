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
    espada: '#1e3a8a',
    basto: '#14532d',
    oro: '#92400e',
    copa: '#991b1b'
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

  // ============================================================================
  // BARAJA ESPAÑOLA REALISTA (Estilo Fournier / Casino Argentino · SVG Vectorial)
  // ============================================================================
  function renderPintaFrameSvg(palo) {
    // Marco tradicional con pintas: Oro=0 cortes, Copa=1 corte, Espada=2 cortes, Basto=3 cortes
    var stroke = '#2b241d';
    var topBot = '';
    if (palo === 'oro') {
      topBot =
        '<line x1="9" y1="9" x2="111" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="9" y1="175" x2="111" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>';
    } else if (palo === 'copa') {
      topBot =
        '<line x1="9" y1="9" x2="52" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="68" y1="9" x2="111" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="9" y1="175" x2="52" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="68" y1="175" x2="111" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>';
    } else if (palo === 'espada') {
      topBot =
        '<line x1="9" y1="9" x2="36" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="48" y1="9" x2="72" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="84" y1="9" x2="111" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="9" y1="175" x2="36" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="48" y1="175" x2="72" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="84" y1="175" x2="111" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>';
    } else {
      // basto: 3 cortes
      topBot =
        '<line x1="9" y1="9" x2="29" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="38" y1="9" x2="55" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="65" y1="9" x2="82" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="91" y1="9" x2="111" y2="9" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="9" y1="175" x2="29" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="38" y1="175" x2="55" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="65" y1="175" x2="82" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
        '<line x1="91" y1="175" x2="111" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>';
    }
    return (
      topBot +
      '<line x1="9" y1="9" x2="9" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
      '<line x1="111" y1="9" x2="111" y2="175" stroke="' + stroke + '" stroke-width="1.35"/>' +
      '<rect x="12" y="12" width="96" height="160" fill="none" stroke="rgba(146,64,14,0.18)" stroke-width="0.6"/>'
    );
  }

  function pipSymbolAt(palo, cx, cy, scale, rotDeg) {
    var tr = 'translate(' + cx + ',' + cy + ')' + (rotDeg ? ' rotate(' + rotDeg + ')' : '') + ' scale(' + scale + ')';
    if (palo === 'oro') {
      return (
        '<g transform="' + tr + '">' +
          '<circle cx="0" cy="0" r="14.5" fill="#d97706" stroke="#78350f" stroke-width="1.5"/>' +
          '<circle cx="0" cy="0" r="11.6" fill="#facc15" stroke="#b45309" stroke-width="1"/>' +
          '<circle cx="0" cy="0" r="8.2" fill="#fde047" stroke="#b45309" stroke-width="0.8"/>' +
          '<path d="M0 -7.5 L1.8 -2.4 L7.2 -2.4 L2.8 0.8 L4.4 6.2 L0 3 L-4.4 6.2 L-2.8 0.8 L-7.2 -2.4 L-1.8 -2.4 Z" fill="#d97706" stroke="#92400e" stroke-width="0.6"/>' +
          '<ellipse cx="-4" cy="-5" rx="3.2" ry="1.8" transform="rotate(-30 -4 -5)" fill="#fef9c3" opacity="0.75"/>' +
        '</g>'
      );
    }
    if (palo === 'copa') {
      return (
        '<g transform="' + tr + '">' +
          '<path d="M-11 -13 L11 -13 L9.5 -2 C9 4.5 5 8 0 8 C-5 8 -9 4.5 -9.5 -2 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.4" stroke-linejoin="round"/>' +
          '<path d="M-8.5 -10.5 L8.5 -10.5 L7.5 -3.5 C7 1.2 4 4 0 4 C-4 4 -7 1.2 -7.5 -3.5 Z" fill="#dc2626"/>' +
          '<path d="M-6 -10.5 L0 -10.5 L-1 -3.5 L-5.5 -3.5 Z" fill="#ef4444" opacity="0.65"/>' +
          '<rect x="-12" y="-15" width="24" height="3" rx="1.2" fill="#fbbf24" stroke="#78350f" stroke-width="1"/>' +
          '<rect x="-2.6" y="7.5" width="5.2" height="6.5" fill="#d97706" stroke="#78350f" stroke-width="1.1"/>' +
          '<ellipse cx="0" cy="10.5" rx="4.2" ry="2" fill="#fbbf24" stroke="#78350f" stroke-width="0.9"/>' +
          '<path d="M-9.5 16.5 C-7 13.5 7 13.5 9.5 16.5 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.3" stroke-linejoin="round"/>' +
        '</g>'
      );
    }
    if (palo === 'espada') {
      return (
        '<g transform="' + tr + '">' +
          '<path d="M0 -18 L4.4 -11.5 L3.6 7 L-3.6 7 L-4.4 -11.5 Z" fill="#93c5fd" stroke="#1e3a8a" stroke-width="1.3" stroke-linejoin="round"/>' +
          '<path d="M0 -18 L4.4 -11.5 L3.6 7 L0 7 Z" fill="#2563eb"/>' +
          '<line x1="0" y1="-15" x2="0" y2="6.5" stroke="#eff6ff" stroke-width="1.1"/>' +
          '<path d="M-9.5 7.5 C-6 5.5 6 5.5 9.5 7.5 L8 10.2 C4.5 9 -4.5 9 -8 10.2 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.1"/>' +
          '<rect x="-2.1" y="9.8" width="4.2" height="6.5" rx="1" fill="#7f1d1d" stroke="#450a0a" stroke-width="0.9"/>' +
          '<circle cx="0" cy="17.5" r="2.6" fill="#fbbf24" stroke="#78350f" stroke-width="1"/>' +
        '</g>'
      );
    }
    // basto
    return (
      '<g transform="' + tr + '">' +
        '<path d="M-3.2 -16.5 C-1 -18.2 1 -18.2 3.2 -16.5 L5.2 14.5 C5.4 17 2.8 18.2 0 18.2 C-2.8 18.2 -5.4 17 -5.2 14.5 Z" fill="#b45309" stroke="#451a03" stroke-width="1.35"/>' +
        '<path d="M0 -17.5 C1.6 -17.5 2.7 -17 3.2 -16.5 L5.2 14.5 C5.3 16.5 3.1 17.8 0 18 Z" fill="#92400e"/>' +
        '<path d="M-2.2 -14 L-3.2 14" stroke="#fcd34d" stroke-width="1.2" opacity="0.55" stroke-linecap="round"/>' +
        '<ellipse cx="-3.8" cy="-7" rx="1.6" ry="2.6" transform="rotate(-15 -3.8 -7)" fill="#451a03"/>' +
        '<ellipse cx="3.8" cy="2" rx="1.7" ry="2.8" transform="rotate(14 3.8 2)" fill="#451a03"/>' +
        '<ellipse cx="-3.4" cy="9" rx="1.5" ry="2.2" transform="rotate(-12 -3.4 9)" fill="#451a03"/>' +
        '<path d="M-4 -10 C-9 -12 -10 -7 -5 -6 Z" fill="#16a34a" stroke="#14532d" stroke-width="0.9"/>' +
        '<path d="M4 -3 C9 -6 10 -1 5 1 Z" fill="#22c55e" stroke="#14532d" stroke-width="0.9"/>' +
      '</g>'
    );
  }

  function renderAceArtworkSvg(palo) {
    if (palo === 'espada') {
      return (
        '<g>' +
          '<ellipse cx="60" cy="94" rx="22" ry="44" fill="rgba(37,99,235,0.06)"/>' +
          '<path d="M42 128 C48 118 72 118 78 128 C70 134 50 134 42 128 Z" fill="#b91c1c" opacity="0.85"/>' +
          '<path d="M60 22 L69 38 L66.5 114 L53.5 114 L51 38 Z" fill="#dbeafe" stroke="#1e3a8a" stroke-width="1.8" stroke-linejoin="round"/>' +
          '<path d="M60 22 L69 38 L66.5 114 L60 114 Z" fill="#3b82f6"/>' +
          '<line x1="60" y1="27" x2="60" y2="112" stroke="#ffffff" stroke-width="1.6"/>' +
          '<path d="M36 115 C45 109 75 109 84 115 L81 122 C72 118 48 118 39 122 Z" fill="#f59e0b" stroke="#78350f" stroke-width="1.5" stroke-linejoin="round"/>' +
          '<circle cx="38" cy="118" r="3" fill="#fbbf24" stroke="#78350f" stroke-width="1"/>' +
          '<circle cx="82" cy="118" r="3" fill="#fbbf24" stroke="#78350f" stroke-width="1"/>' +
          '<rect x="55" y="121" width="10" height="24" rx="2.5" fill="#991b1b" stroke="#450a0a" stroke-width="1.4"/>' +
          '<path d="M55 127 L65 130 M55 133 L65 136 M55 139 L65 142" stroke="#fbbf24" stroke-width="1.3"/>' +
          '<circle cx="60" cy="150" r="6" fill="#fbbf24" stroke="#78350f" stroke-width="1.5"/>' +
          '<circle cx="60" cy="150" r="2.5" fill="#dc2626"/>' +
        '</g>'
      );
    }
    if (palo === 'basto') {
      return (
        '<g>' +
          '<path d="M40 72 C30 62 32 50 44 54 C46 62 45 68 40 72 Z" fill="#16a34a" stroke="#14532d" stroke-width="1.4"/>' +
          '<path d="M80 56 C90 46 88 34 76 38 C74 46 75 52 80 56 Z" fill="#22c55e" stroke="#14532d" stroke-width="1.4"/>' +
          '<path d="M42 126 C30 120 30 108 42 110 C45 117 45 122 42 126 Z" fill="#22c55e" stroke="#14532d" stroke-width="1.4"/>' +
          '<path d="M78 112 C90 104 88 92 76 96 C74 103 75 108 78 112 Z" fill="#16a34a" stroke="#14532d" stroke-width="1.4"/>' +
          '<path d="M52 26 C57 22 63 22 68 26 L74 150 C74 157 67 161 60 161 C53 161 46 157 46 150 Z" fill="#b45309" stroke="#451a03" stroke-width="2"/>' +
          '<path d="M60 23 C63 23 66 24 68 26 L74 150 C74 156 68 160 60 160 Z" fill="#78350f"/>' +
          '<path d="M54 34 L50 148" stroke="#fde68a" stroke-width="2.2" opacity="0.55" stroke-linecap="round"/>' +
          '<ellipse cx="50" cy="58" rx="4" ry="7" transform="rotate(-14 50 58)" fill="#451a03"/>' +
          '<ellipse cx="70" cy="88" rx="4.5" ry="7.5" transform="rotate(14 70 88)" fill="#451a03"/>' +
          '<ellipse cx="51" cy="122" rx="4" ry="6.5" transform="rotate(-10 51 122)" fill="#451a03"/>' +
          '<circle cx="60" cy="70" r="3" fill="#451a03" opacity="0.5"/>' +
          '<circle cx="58" cy="108" r="2.6" fill="#451a03" opacity="0.5"/>' +
        '</g>'
      );
    }
    if (palo === 'oro') {
      return (
        '<g>' +
          '<circle cx="60" cy="92" r="41" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="5 3"/>' +
          '<circle cx="60" cy="92" r="35" fill="#d97706" stroke="#78350f" stroke-width="2.2"/>' +
          '<circle cx="60" cy="92" r="29" fill="#facc15" stroke="#b45309" stroke-width="1.5"/>' +
          '<circle cx="60" cy="92" r="22" fill="#fde047" stroke="#92400e" stroke-width="1.2"/>' +
          '<path d="M60 72 L64.5 84 L77 84 L67 91.5 L70.8 104 L60 96.5 L49.2 104 L53 91.5 L43 84 L55.5 84 Z" fill="#d97706" stroke="#78350f" stroke-width="1.1"/>' +
          '<circle cx="60" cy="92" r="5" fill="#fef08a" stroke="#92400e" stroke-width="1"/>' +
          '<ellipse cx="48" cy="78" rx="8" ry="4" transform="rotate(-35 48 78)" fill="#fef9c3" opacity="0.72"/>' +
        '</g>'
      );
    }
    // As de Copas
    return (
      '<g>' +
        '<path d="M32 54 L88 54 L82 88 C80 104 71 112 60 112 C49 112 40 104 38 88 Z" fill="#f59e0b" stroke="#78350f" stroke-width="2" stroke-linejoin="round"/>' +
        '<path d="M38 60 L82 60 L78 86 C76 98 69 104 60 104 C51 104 44 98 42 86 Z" fill="#dc2626"/>' +
        '<path d="M44 60 L58 60 L56 96 L46 92 Z" fill="#f87171" opacity="0.45"/>' +
        '<rect x="29" y="47" width="62" height="8" rx="3" fill="#fbbf24" stroke="#78350f" stroke-width="1.8"/>' +
        '<circle cx="60" cy="51" r="2.4" fill="#dc2626"/>' +
        '<rect x="53" y="112" width="14" height="24" fill="#d97706" stroke="#78350f" stroke-width="1.8"/>' +
        '<ellipse cx="60" cy="123" rx="12" ry="5" fill="#fbbf24" stroke="#78350f" stroke-width="1.5"/>' +
        '<path d="M36 147 C43 134 77 134 84 147 Z" fill="#f59e0b" stroke="#78350f" stroke-width="2" stroke-linejoin="round"/>' +
        '<path d="M44 147 L76 147" stroke="#fef08a" stroke-width="2"/>' +
      '</g>'
    );
  }

  function renderCourtArtworkSvg(valor, palo) {
    var v = Number(valor);
    var roleName = v === 12 ? 'REY' : v === 11 ? 'CABALLO' : 'SOTA';
    var cloakMain = palo === 'espada' ? '#1d4ed8' : palo === 'basto' ? '#15803d' : palo === 'oro' ? '#b45309' : '#b91c1c';
    var cloakTrim = '#fbbf24';

    var figureSvg = '';
    if (v === 12) {
      // Rey con corona real, barba, manto y palo en la mano
      figureSvg =
        '<g>' +
          '<rect x="18" y="34" width="84" height="116" rx="10" fill="rgba(251,191,36,0.1)" stroke="rgba(146,64,14,0.22)" stroke-width="1"/>' +
          // Manto real
          '<path d="M30 144 L36 86 C40 76 48 72 60 72 C72 72 80 76 84 86 L90 144 Z" fill="' + cloakMain + '" stroke="#2b241d" stroke-width="1.8"/>' +
          '<path d="M46 76 L60 144 L74 76 Z" fill="#fef3c7" stroke="#92400e" stroke-width="1.2"/>' +
          '<path d="M46 76 L60 98 L74 76" fill="none" stroke="' + cloakTrim + '" stroke-width="2.5"/>' +
          // Cabeza y barba
          '<circle cx="60" cy="60" r="13" fill="#fde2c4" stroke="#78350f" stroke-width="1.4"/>' +
          '<path d="M48 63 C50 73 70 73 72 63 C68 68 52 68 48 63 Z" fill="#57534e" stroke="#292524" stroke-width="1"/>' +
          '<circle cx="55.5" cy="58" r="1.4" fill="#1f2937"/>' +
          '<circle cx="64.5" cy="58" r="1.4" fill="#1f2937"/>' +
          // Corona dorada
          '<path d="M46 50 L44 37 L53 44 L60 34 L67 44 L76 37 L74 50 Z" fill="#facc15" stroke="#78350f" stroke-width="1.5" stroke-linejoin="round"/>' +
          '<circle cx="60" cy="44" r="2.2" fill="#dc2626"/>' +
          // Palo sostenido
          pipSymbolAt(palo, 84, 96, 0.95, 10) +
        '</g>';
    } else if (v === 11) {
      // Caballo con jinete y palo en alto
      figureSvg =
        '<g>' +
          '<rect x="18" y="34" width="84" height="116" rx="10" fill="rgba(251,191,36,0.1)" stroke="rgba(146,64,14,0.22)" stroke-width="1"/>' +
          // Cuerpo del caballo encabritado
          '<path d="M28 136 C28 112 42 98 62 96 C78 94 86 106 86 124 L86 142 L74 142 L74 122 L46 122 L40 142 L28 142 Z" fill="#f5f5f4" stroke="#44403c" stroke-width="1.7" stroke-linejoin="round"/>' +
          // Cuello y cabeza del caballo
          '<path d="M34 108 L26 84 C25 78 30 73 36 74 L44 80 L48 98 Z" fill="#e7e5e4" stroke="#44403c" stroke-width="1.6" stroke-linejoin="round"/>' +
          '<circle cx="33" cy="80" r="1.5" fill="#1f2937"/>' +
          // Gualdrapa / montura
          '<path d="M45 96 L78 96 L82 118 L43 118 Z" fill="' + cloakMain + '" stroke="' + cloakTrim + '" stroke-width="1.8"/>' +
          // Jinete
          '<path d="M52 96 L55 68 L71 68 L74 96 Z" fill="' + cloakMain + '" stroke="#2b241d" stroke-width="1.5"/>' +
          '<circle cx="63" cy="58" r="9.5" fill="#fde2c4" stroke="#78350f" stroke-width="1.3"/>' +
          '<path d="M52 54 C54 45 72 45 74 54 Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.2"/>' +
          '<circle cx="60" cy="57" r="1.2" fill="#1f2937"/>' +
          // Palo en alto
          pipSymbolAt(palo, 86, 72, 0.88, 12) +
        '</g>';
    } else {
      // Sota (10): paje de pie con sombrero emplumado
      figureSvg =
        '<g>' +
          '<rect x="18" y="34" width="84" height="116" rx="10" fill="rgba(251,191,36,0.1)" stroke="rgba(146,64,14,0.22)" stroke-width="1"/>' +
          // Piernas / botas
          '<rect x="46" y="114" width="10" height="28" rx="3" fill="#44403c" stroke="#1c1917" stroke-width="1.2"/>' +
          '<rect x="64" y="114" width="10" height="28" rx="3" fill="#44403c" stroke="#1c1917" stroke-width="1.2"/>' +
          // Jubón / túnica medieval
          '<path d="M38 118 L43 74 C48 70 72 70 77 74 L82 118 Z" fill="' + cloakMain + '" stroke="#2b241d" stroke-width="1.6"/>' +
          '<rect x="41" y="96" width="38" height="6" fill="#fbbf24" stroke="#78350f" stroke-width="1"/>' +
          // Cabeza
          '<circle cx="60" cy="59" r="11.5" fill="#fde2c4" stroke="#78350f" stroke-width="1.4"/>' +
          '<circle cx="56" cy="58" r="1.3" fill="#1f2937"/>' +
          '<circle cx="64" cy="58" r="1.3" fill="#1f2937"/>' +
          // Sombrero emplumado
          '<path d="M44 52 C48 41 72 41 76 52 Z" fill="' + cloakMain + '" stroke="#2b241d" stroke-width="1.4"/>' +
          '<path d="M68 44 C78 36 86 38 82 46" fill="none" stroke="#f59e0b" stroke-width="2.6" stroke-linecap="round"/>' +
          // Palo en mano
          pipSymbolAt(palo, 84, 86, 0.9, 10) +
        '</g>';
    }

    return (
      figureSvg +
      '<rect x="26" y="141" width="68" height="15" rx="4" fill="#2b241d" opacity="0.9"/>' +
      '<text x="60" y="152" text-anchor="middle" fill="#fef3c7" font-family="Georgia,serif" font-size="9.5" font-weight="700" letter-spacing="1.2">' + roleName + '</text>'
    );
  }

  function renderNumberPipsSvg(valor, palo) {
    var v = Number(valor);
    if (v === 1) return renderAceArtworkSvg(palo);
    if (v >= 10) return renderCourtArtworkSvg(v, palo);

    var sc = v <= 3 ? 1.05 : v <= 5 ? 0.88 : 0.78;
    var coords = [];
    if (v === 2) {
      coords = [
        [60, 56, 0],
        [60, 128, 180]
      ];
    } else if (v === 3) {
      coords = [
        [60, 46, 0],
        [60, 92, 0],
        [60, 138, 180]
      ];
    } else if (v === 4) {
      coords = [
        [41, 56, 0], [79, 56, 0],
        [41, 128, 180], [79, 128, 180]
      ];
    } else if (v === 5) {
      coords = [
        [40, 52, 0], [80, 52, 0],
        [60, 92, 0],
        [40, 132, 180], [80, 132, 180]
      ];
    } else if (v === 6) {
      coords = [
        [40, 48, 0], [80, 48, 0],
        [40, 92, 0], [80, 92, 0],
        [40, 136, 180], [80, 136, 180]
      ];
    } else {
      // 7 clásico español: 3 izq + 1 centro superior + 3 der
      coords = [
        [37, 46, 0], [83, 46, 0],
        [60, 69, 0],
        [37, 92, 0], [83, 92, 0],
        [37, 138, 180], [83, 138, 180]
      ];
    }

    var out = '';
    for (var i = 0; i < coords.length; i++) {
      out += pipSymbolAt(palo, coords[i][0], coords[i][1], sc, coords[i][2]);
    }
    return out;
  }

  function renderCardBackHtml(extraClass) {
    return (
      '<div class="ms-truco-card is-back ' + (extraClass || '') + '" aria-label="Carta boca abajo">' +
        '<svg viewBox="0 0 120 184" width="100%" height="100%" aria-hidden="true">' +
          '<rect x="1" y="1" width="118" height="182" rx="9" fill="#faf5e8" stroke="#c8b99a" stroke-width="1.5"/>' +
          '<rect x="8" y="8" width="104" height="168" rx="6" fill="#7f1d1d" stroke="#d4a017" stroke-width="1.6"/>' +
          '<rect x="13" y="13" width="94" height="158" rx="4" fill="none" stroke="rgba(253,224,71,0.55)" stroke-width="1" stroke-dasharray="3 2"/>' +
          '<path d="M16 32 L32 16 M16 56 L56 16 M16 80 L80 16 M16 104 L104 16 M16 128 L104 40 M16 152 L104 64 M28 168 L104 92 M52 168 L104 116 M76 168 L104 140" stroke="rgba(253,224,71,0.16)" stroke-width="1"/>' +
          '<path d="M104 32 L88 16 M104 56 L64 16 M104 80 L40 16 M104 104 L16 16 M104 128 L16 40 M104 152 L16 64 M92 168 L16 92 M68 168 L16 116 M44 168 L16 140" stroke="rgba(253,224,71,0.16)" stroke-width="1"/>' +
          '<polygon points="60,54 84,92 60,130 36,92" fill="#450a0a" stroke="#facc15" stroke-width="1.6"/>' +
          '<polygon points="60,64 76,92 60,120 44,92" fill="none" stroke="rgba(253,224,71,0.65)" stroke-width="1"/>' +
          '<circle cx="60" cy="92" r="10" fill="#facc15" stroke="#78350f" stroke-width="1.2"/>' +
          '<circle cx="60" cy="92" r="5" fill="#991b1b"/>' +
          '<circle cx="20" cy="20" r="2.5" fill="#facc15"/>' +
          '<circle cx="100" cy="20" r="2.5" fill="#facc15"/>' +
          '<circle cx="20" cy="164" r="2.5" fill="#facc15"/>' +
          '<circle cx="100" cy="164" r="2.5" fill="#facc15"/>' +
        '</svg>' +
      '</div>'
    );
  }

  var _cardSvgUid = 0;

  function renderCardFaceHtml(card, opts) {
    opts = opts || {};
    var p = card.palo;
    var v = Number(card.valor);
    var color = PALO_COLORS[p] || '#1f2937';
    var cls = 'ms-truco-card is-face' +
      (opts.playable ? ' is-playable' : '') +
      (opts.disabled ? ' is-disabled' : '') +
      (opts.extraClass ? ' ' + opts.extraClass : '');
    var tag = opts.interactive ? 'button' : 'div';
    var attrs = opts.interactive
      ? ' type="button" data-truco-play-idx="' + opts.idx + '"' + (opts.playable ? '' : ' disabled')
      : '';
    var titleTxt = v + ' de ' + (PALO_LABELS[p] || p);
    var numFontSize = v >= 10 ? 15.5 : 17.5;
    var paperGradId = 'ms-cp-' + (++_cardSvgUid);

    var cardSvg =
      '<svg viewBox="0 0 120 184" width="100%" height="100%" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="' + paperGradId + '" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="#fffef9"/>' +
            '<stop offset="65%" stop-color="#fbf5e6"/>' +
            '<stop offset="100%" stop-color="#f2e6cc"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<rect x="1" y="1" width="118" height="182" rx="9" fill="url(#' + paperGradId + ')" stroke="#cbbba0" stroke-width="1.5"/>' +
        renderPintaFrameSvg(p) +
        '<text x="15" y="29" fill="' + color + '" font-family="Georgia, \'Times New Roman\', serif" font-size="' + numFontSize + '" font-weight="700">' + esc(v) + '</text>' +
        '<g transform="rotate(180 60 92)">' +
          '<text x="15" y="29" fill="' + color + '" font-family="Georgia, \'Times New Roman\', serif" font-size="' + numFontSize + '" font-weight="700">' + esc(v) + '</text>' +
        '</g>' +
        renderNumberPipsSvg(v, p) +
      '</svg>';

    return (
      '<' + tag + ' class="' + cls + '"' + attrs + ' title="' + esc(titleTxt) + '" aria-label="' + esc(titleTxt) + '">' +
        cardSvg +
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
      '.ms-truco-hand-row{display:flex;justify-content:center;align-items:center;gap:0.75rem;min-height:136px;}' +
      '.ms-truco-arena{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.55rem;padding:0.65rem 0.45rem;border-radius:12px;background:rgba(0,0,0,0.18);border:1px dashed rgba(255,255,255,0.18);min-height:126px;align-items:center;}' +
      '.ms-truco-baza{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.3rem;min-height:112px;}' +
      '.ms-truco-baza-cards{display:flex;align-items:center;justify-content:center;gap:0.28rem;min-height:106px;}' +
      '.ms-truco-card{width:88px;height:135px;border-radius:9px;box-sizing:border-box;position:relative;flex-shrink:0;padding:0;border:none;background:transparent;display:inline-flex;align-items:center;justify-content:center;filter:drop-shadow(0 6px 10px rgba(0,0,0,0.42));transition:transform 0.16s ease,filter 0.16s ease,opacity 0.16s ease;user-select:none;overflow:hidden;}' +
      '.ms-truco-card svg{display:block;width:100%;height:100%;}' +
      '.ms-truco-card.is-mini{width:68px;height:104px;border-radius:7px;}' +
      '.ms-truco-card.is-playable{cursor:pointer;}' +
      '.ms-truco-card.is-playable:hover{transform:translateY(-9px) scale(1.04);filter:drop-shadow(0 14px 18px rgba(0,0,0,0.52));}' +
      '.ms-truco-card.is-disabled{opacity:0.84;cursor:default;}' +
      '.ms-truco-hand-row .ms-truco-card:first-child:not(:only-child){transform:rotate(-2.5deg);}' +
      '.ms-truco-hand-row .ms-truco-card:last-child:not(:only-child){transform:rotate(2.5deg);}' +
      '.ms-truco-hand-row .ms-truco-card.is-playable:first-child:not(:only-child):hover{transform:translateY(-9px) scale(1.04) rotate(-1deg);}' +
      '.ms-truco-hand-row .ms-truco-card.is-playable:last-child:not(:only-child):hover{transform:translateY(-9px) scale(1.04) rotate(1deg);}' +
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
        '.ms-truco-hand-row{min-height:116px;gap:0.5rem;}' +
        '.ms-truco-card{width:74px;height:114px;}' +
        '.ms-truco-card.is-mini{width:54px;height:83px;}' +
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
