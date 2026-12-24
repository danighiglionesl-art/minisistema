import crypto from "crypto";

export interface BingoPlayerCardState {
  dni: string;
  grid: (number | null)[][]; // 3 filas x 9 columnas (15 números, 5 por fila)
  numbers: number[]; // 15 números ordenados
  drawnBalls: number[]; // bolillas 1..90 ya sorteadas para este DNI en esta edición
  matchedNumbers: number[]; // números del cartón ya acertados
  completedRows: number[]; // índices de filas (0..2) ya completadas
  fullCardCompleted: boolean;
  lastPlayedDate: string;
  createdAt: string;
}

export interface BingoEditionSummary {
  edicionNumero: number;
  iniciadoAt: string;
  finalizadoAt: string;
  duracionDias: number;
  motivoCierre: "plazo_cumplido" | "corte_manual";
  cerradoPor: string;
  totalJugadores: number;
  totalBolillasSacadas: number;
  totalLineas: number;
  totalCartonesLlenos: number;
}

export interface BingoStateRecord {
  edicionNumero: number;
  activo: boolean;
  duracionDias: number;
  iniciadoAt: string;
  fechaInicioIso: string;
  fechaFinIso: string;
  cortadoManualmente: boolean;
  cortadoAt: string | null;
  cortadoPor: string | null;
  cartonesPorDni: Record<string, BingoPlayerCardState>;
  historialEdiciones: BingoEditionSummary[];
}

export const DEFAULT_BINGO_DURACION_DIAS = 30;
export const MIN_BINGO_DURACION_DIAS = 1;
export const MAX_BINGO_DURACION_DIAS = 365;

export function addDaysIsoBingo(startIso: string, deltaDays: number): string {
  const baseMs = Date.parse(`${startIso}T12:00:00Z`);
  const d = new Date((Number.isFinite(baseMs) ? baseMs : Date.now()) + deltaDays * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function diffDaysIsoBingo(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T12:00:00Z`);
  const b = Date.parse(`${toIso}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

export function buildDefaultBingoState(todayIso: string, duracionDias = DEFAULT_BINGO_DURACION_DIAS): BingoStateRecord {
  const cleanDur = Math.max(
    MIN_BINGO_DURACION_DIAS,
    Math.min(MAX_BINGO_DURACION_DIAS, Math.round(Number(duracionDias) || DEFAULT_BINGO_DURACION_DIAS))
  );
  return {
    edicionNumero: 1,
    activo: true,
    duracionDias: cleanDur,
    iniciadoAt: new Date().toISOString(),
    fechaInicioIso: todayIso,
    fechaFinIso: addDaysIsoBingo(todayIso, cleanDur - 1),
    cortadoManualmente: false,
    cortadoAt: null,
    cortadoPor: null,
    cartonesPorDni: {},
    historialEdiciones: [],
  };
}

export function isBingoEditionFinished(state: BingoStateRecord, todayIso: string): boolean {
  if (!state) return true;
  if (state.cortadoManualmente || !state.activo) return true;
  if (state.fechaFinIso && todayIso > state.fechaFinIso) return true;
  return false;
}

export function getBingoDaysRemaining(state: BingoStateRecord, todayIso: string): number {
  if (isBingoEditionFinished(state, todayIso)) return 0;
  const diff = diffDaysIsoBingo(todayIso, state.fechaFinIso);
  return Math.max(1, diff + 1);
}

export function buildBingoEditionStats(state: BingoStateRecord, demoDni = "22523947") {
  const entries = Object.values(state.cartonesPorDni || {}).filter(
    (c) => c && c.dni && c.dni !== demoDni
  );
  let totalBolillasSacadas = 0;
  let totalLineas = 0;
  let totalCartonesLlenos = 0;
  for (const c of entries) {
    totalBolillasSacadas += Array.isArray(c.drawnBalls) ? c.drawnBalls.length : 0;
    totalLineas += Array.isArray(c.completedRows) ? c.completedRows.length : 0;
    if (c.fullCardCompleted) totalCartonesLlenos += 1;
  }
  return {
    totalJugadores: entries.length,
    totalBolillasSacadas,
    totalLineas,
    totalCartonesLlenos,
  };
}

function shuffleArray<T>(arr: T[]): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Genera un cartón clásico de Bingo Argentino (90 bolillas):
 * - 3 filas × 9 columnas
 * - Exactamente 5 números por fila (15 números en total)
 * - Cada columna tiene entre 1 y 3 números ordenados de menor a mayor
 * - Rangos por columna: Col 0 (1-9), Col 1 (10-19), ..., Col 7 (70-79), Col 8 (80-90)
 */
export function generateBingo90Card(): { grid: (number | null)[][]; numbers: number[] } {
  // 1. Repartir cuántos números van en cada columna (total 15, cada col 1..3)
  const colCounts = new Array<number>(9).fill(1);
  let remaining = 6; // 9 + 6 = 15
  while (remaining > 0) {
    const col = crypto.randomInt(0, 9);
    if (colCounts[col] < 3) {
      colCounts[col] += 1;
      remaining -= 1;
    }
  }

  // 2. Asignar filas asegurando exactamente 5 números por fila
  const rowMatrix: boolean[][] = [
    new Array<boolean>(9).fill(false),
    new Array<boolean>(9).fill(false),
    new Array<boolean>(9).fill(false),
  ];
  const rowCounts = [0, 0, 0];

  // Primero columnas con 3 números (ocupan las 3 filas)
  for (let c = 0; c < 9; c++) {
    if (colCounts[c] === 3) {
      rowMatrix[0][c] = true;
      rowMatrix[1][c] = true;
      rowMatrix[2][c] = true;
      rowCounts[0]++;
      rowCounts[1]++;
      rowCounts[2]++;
    }
  }

  // Luego columnas con 2 números: priorizar las 2 filas con menor carga
  const colsWith2 = shuffleArray(
    Array.from({ length: 9 }, (_, i) => i).filter((c) => colCounts[c] === 2)
  );
  for (const c of colsWith2) {
    const rowsByLoad = [0, 1, 2].sort((a, b) => {
      if (rowCounts[a] !== rowCounts[b]) return rowCounts[a] - rowCounts[b];
      return crypto.randomInt(0, 2) === 0 ? -1 : 1;
    });
    const r1 = rowsByLoad[0];
    const r2 = rowsByLoad[1];
    rowMatrix[r1][c] = true;
    rowMatrix[r2][c] = true;
    rowCounts[r1]++;
    rowCounts[r2]++;
  }

  // Por último columnas con 1 número: asignar a la fila con menor carga (< 5)
  const colsWith1 = shuffleArray(
    Array.from({ length: 9 }, (_, i) => i).filter((c) => colCounts[c] === 1)
  );
  for (const c of colsWith1) {
    const rowsByLoad = [0, 1, 2].sort((a, b) => {
      if (rowCounts[a] !== rowCounts[b]) return rowCounts[a] - rowCounts[b];
      return crypto.randomInt(0, 2) === 0 ? -1 : 1;
    });
    const r = rowsByLoad[0];
    rowMatrix[r][c] = true;
    rowCounts[r]++;
  }

  // Rebalancear si alguna fila quedó != 5 (garantía matemática)
  let safety = 0;
  while ((rowCounts[0] !== 5 || rowCounts[1] !== 5 || rowCounts[2] !== 5) && safety < 40) {
    safety++;
    const overRow = rowCounts.findIndex((cnt) => cnt > 5);
    const underRow = rowCounts.findIndex((cnt) => cnt < 5);
    if (overRow < 0 || underRow < 0) break;
    const swappableCols = shuffleArray(Array.from({ length: 9 }, (_, i) => i)).filter(
      (c) => rowMatrix[overRow][c] && !rowMatrix[underRow][c]
    );
    if (swappableCols.length === 0) break;
    const c = swappableCols[0];
    rowMatrix[overRow][c] = false;
    rowMatrix[underRow][c] = true;
    rowCounts[overRow]--;
    rowCounts[underRow]++;
  }

  // 3. Elegir los números por columna y ordenarlos ascendentemente de arriba a abajo
  const grid: (number | null)[][] = [
    new Array<number | null>(9).fill(null),
    new Array<number | null>(9).fill(null),
    new Array<number | null>(9).fill(null),
  ];
  const allNumbers: number[] = [];

  for (let c = 0; c < 9; c++) {
    const minVal = c === 0 ? 1 : c * 10;
    const maxVal = c === 8 ? 90 : c * 10 + 9;
    const pool: number[] = [];
    for (let v = minVal; v <= maxVal; v++) pool.push(v);
    const activeRows = [0, 1, 2].filter((r) => rowMatrix[r][c]);
    const picked = shuffleArray(pool)
      .slice(0, activeRows.length)
      .sort((a, b) => a - b);
    activeRows.forEach((r, idx) => {
      grid[r][c] = picked[idx];
      allNumbers.push(picked[idx]);
    });
  }

  allNumbers.sort((a, b) => a - b);
  return { grid, numbers: allNumbers };
}

export function createPlayerBingoCard(dni: string): BingoPlayerCardState {
  const { grid, numbers } = generateBingo90Card();
  return {
    dni,
    grid,
    numbers,
    drawnBalls: [],
    matchedNumbers: [],
    completedRows: [],
    fullCardCompleted: false,
    lastPlayedDate: "",
    createdAt: new Date().toISOString(),
  };
}

export function evaluateBingoBallOnCard(
  card: BingoPlayerCardState,
  ball: number
): {
  isHit: boolean;
  hitType: "miss" | "numero" | "linea" | "carton_lleno";
  multiplicador: 1 | 2 | 3;
  newCompletedRows: number[];
} {
  if (!card.drawnBalls.includes(ball)) {
    card.drawnBalls.push(ball);
  }
  const isHit = card.numbers.includes(ball);
  if (!isHit) {
    return { isHit: false, hitType: "miss", multiplicador: 1, newCompletedRows: [] };
  }

  if (!card.matchedNumbers.includes(ball)) {
    card.matchedNumbers.push(ball);
    card.matchedNumbers.sort((a, b) => a - b);
  }

  const matchedSet = new Set(card.matchedNumbers);
  const prevRows = new Set(card.completedRows || []);
  const newCompletedRows: number[] = [];

  for (let r = 0; r < 3; r++) {
    const rowNums = (card.grid[r] || []).filter((v): v is number => typeof v === "number");
    if (rowNums.length > 0 && rowNums.every((n) => matchedSet.has(n))) {
      if (!prevRows.has(r)) {
        prevRows.add(r);
        newCompletedRows.push(r);
      }
    }
  }
  card.completedRows = Array.from(prevRows).sort((a, b) => a - b);

  const isFullNow = card.numbers.every((n) => matchedSet.has(n));
  if (isFullNow && !card.fullCardCompleted) {
    card.fullCardCompleted = true;
    return {
      isHit: true,
      hitType: "carton_lleno",
      multiplicador: 3,
      newCompletedRows,
    };
  }

  if (newCompletedRows.length > 0) {
    return {
      isHit: true,
      hitType: "linea",
      multiplicador: 2,
      newCompletedRows,
    };
  }

  return {
    isHit: true,
    hitType: "numero",
    multiplicador: 1,
    newCompletedRows: [],
  };
}

export function pickBingoBallForOutcome(
  card: BingoPlayerCardState,
  shouldWin: boolean
): number {
  const drawnSet = new Set(card.drawnBalls || []);
  const cardSet = new Set(card.numbers || []);

  if (shouldWin) {
    const remainingCardNums = card.numbers.filter((n) => !drawnSet.has(n));
    if (remainingCardNums.length > 0) {
      return remainingCardNums[crypto.randomInt(0, remainingCardNums.length)];
    }
  }

  const nonCardAvailable: number[] = [];
  for (let b = 1; b <= 90; b++) {
    if (!drawnSet.has(b) && !cardSet.has(b)) {
      nonCardAvailable.push(b);
    }
  }
  if (nonCardAvailable.length > 0) {
    return nonCardAvailable[crypto.randomInt(0, nonCardAvailable.length)];
  }

  // Fallback si ya salieron las 75 no-cartón
  const anyRemaining: number[] = [];
  for (let b = 1; b <= 90; b++) {
    if (!drawnSet.has(b)) anyRemaining.push(b);
  }
  if (anyRemaining.length > 0) {
    return anyRemaining[crypto.randomInt(0, anyRemaining.length)];
  }
  return crypto.randomInt(1, 91);
}

export function normalizeBingoState(raw: any, todayIso: string): BingoStateRecord {
  const def = buildDefaultBingoState(todayIso);
  if (!raw || typeof raw !== "object") return def;

  const dur = Math.max(
    MIN_BINGO_DURACION_DIAS,
    Math.min(MAX_BINGO_DURACION_DIAS, Math.round(Number(raw.duracionDias) || DEFAULT_BINGO_DURACION_DIAS))
  );
  const fechaInicioIso = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.fechaInicioIso || ""))
    ? String(raw.fechaInicioIso)
    : todayIso;
  const fechaFinIso = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.fechaFinIso || ""))
    ? String(raw.fechaFinIso)
    : addDaysIsoBingo(fechaInicioIso, dur - 1);

  const rawCartones = raw.cartonesPorDni && typeof raw.cartonesPorDni === "object" ? raw.cartonesPorDni : {};
  const cartonesPorDni: Record<string, BingoPlayerCardState> = {};
  for (const [k, val] of Object.entries(rawCartones)) {
    const v = val as any;
    if (!v || typeof v !== "object" || !Array.isArray(v.grid) || v.grid.length !== 3) continue;
    const dniClean = String(v.dni || k).replace(/\D+/g, "");
    if (!dniClean) continue;
    cartonesPorDni[dniClean] = {
      dni: dniClean,
      grid: v.grid,
      numbers: Array.isArray(v.numbers) ? v.numbers.map(Number).filter((n: number) => n >= 1 && n <= 90) : [],
      drawnBalls: Array.isArray(v.drawnBalls) ? v.drawnBalls.map(Number).filter((n: number) => n >= 1 && n <= 90) : [],
      matchedNumbers: Array.isArray(v.matchedNumbers) ? v.matchedNumbers.map(Number).filter((n: number) => n >= 1 && n <= 90) : [],
      completedRows: Array.isArray(v.completedRows) ? v.completedRows.map(Number).filter((r: number) => r >= 0 && r <= 2) : [],
      fullCardCompleted: Boolean(v.fullCardCompleted),
      lastPlayedDate: String(v.lastPlayedDate || ""),
      createdAt: String(v.createdAt || ""),
    };
  }

  return {
    edicionNumero: Math.max(1, Math.round(Number(raw.edicionNumero) || 1)),
    activo: raw.activo === undefined ? true : Boolean(raw.activo),
    duracionDias: dur,
    iniciadoAt: String(raw.iniciadoAt || def.iniciadoAt),
    fechaInicioIso,
    fechaFinIso,
    cortadoManualmente: Boolean(raw.cortadoManualmente),
    cortadoAt: raw.cortadoAt ? String(raw.cortadoAt) : null,
    cortadoPor: raw.cortadoPor ? String(raw.cortadoPor) : null,
    cartonesPorDni,
    historialEdiciones: Array.isArray(raw.historialEdiciones) ? raw.historialEdiciones.slice(0, 30) : [],
  };
}
