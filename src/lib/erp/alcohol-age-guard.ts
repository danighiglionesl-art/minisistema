type AnyObj = Record<string, any>;

const ALCOHOL_RUBRO_RE =
  /\b(ALCOHOL|ALCOHOLIC\w*|VINOS?|CERVEZAS?|APERITIVOS?|ESPUMANTES?|LICORES?|WHISK(?:Y|EY)S?|FERNETS?|DESTILADOS?|SIDRAS?|CHAMPAGNES?|VINOTECA)\b/;

const NON_ALCOHOL_EXCLUSION_RE = /\b(SIN\s+ALCOHOL|0(?:\.|,)0\s*%?|0\s*%|ZERO\s+ALCOHOL|NO\s+ALCOHOL)\b/;

const ALCOHOL_PRODUCT_KEYWORD_RE =
  /\b(FERNET|CERVEZA|BRAHMA|QUILMES|STELLA\s+ARTOIS|HEINEKEN|CORONA|ANDES\s+ORIGEN|SCHNEIDER|IMPERIAL|BUDWEISER|ISENBECK|MILLER|VINO|MALBEC|CABERNET|SYRAH|BONARDA|CHARDONNAY|MERLOT|TEMPRANILLO|TORRONTES|SAUVIGNON|ESPUMANTE|CHAMPAGNE|SIDRA|WHISKY|WHISKEY|VODKA|GIN|TEQUILA|LICOR|GANCIA|CAMPARI|APEROL|CINZANO|MARTINI|VERMOUTH|DR\.?\s*LEMON|SMIRNOFF|ABSOLUT|CHANDON|FRIZZE|PRONTO\s+SHAKE|SKYY|BRANCA|VITTONE|CYNAR|AMARGO\s+OBRERO|BAILEYS|JAGERMEISTER|CHIVAS|JOHNNIE\s+WALKER|WHITE\s+HORSE|VAT\s*69|OLD\s+SMUGGLER|CRIADORES|HAVANA\s+CLUB|BACARDI|BOMBAY|BEEFEATER|TANQUERAY|ALMA\s+MORA|RUTINI|TRUMPETER|LUIGI\s+BOSCA|NORTON|TRAPICHE|SANTA\s+JULIA|TERMIDOR|VI[NÑ]AS?\s+DE\s+BALBO|NOVECENTO|MUMM|SALENTEIN|CATENA|NIETO\s+SENETINER|EL\s+ESTECO|CALLIA|PORTILLO)\b/;

const GENERIC_OR_BEVERAGE_RUBRO_RE = /\b(BEBIDA|BEBIDAS|SIN\s+RUBRO|VARIOS|GENERAL|OTROS|PROMOCION|OFERTAS|COMBOS)\b/;

function normalizeUpperNoAccents(raw: unknown): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim();
}

export function todayArgentinaIsoDate(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

export function parseBirthDateYmd(raw: unknown): { y: number; m: number; d: number } | null {
  const s = String(raw || "").trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return { y, m: mo, d };
    }
  }

  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return { y, m: mo, d };
    }
  }

  return null;
}

export function extractClientBirthDateRaw(cli: AnyObj | null | undefined): string {
  if (!cli || typeof cli !== "object") return "";
  return String(
    cli.fechaNacimiento ||
      cli.fn ||
      cli.fnac ||
      cli.fecha_nacimiento ||
      ""
  ).trim();
}

export function computeAgeYearsArgentina(
  rawBirthDate: unknown,
  todayIso?: string
): number | null {
  const bd = parseBirthDateYmd(rawBirthDate);
  if (!bd) return null;
  const iso = todayIso || todayArgentinaIsoDate();
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [ty, tm, td] = parts;
  let age = ty - bd.y;
  if (tm < bd.m || (tm === bd.m && td < bd.d)) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

export function isMinorFromBirthDate(
  rawBirthDate: unknown,
  todayIso?: string
): boolean {
  const age = computeAgeYearsArgentina(rawBirthDate, todayIso);
  return age !== null && age < 18;
}

export function isAlcoholRestrictedByBirthDate(
  rawBirthDate: unknown,
  todayIso?: string
): boolean {
  const age = computeAgeYearsArgentina(rawBirthDate, todayIso);
  return age === null || age < 18;
}

export function isAlcoholicRubroName(rawRubroName: unknown): boolean {
  const norm = normalizeUpperNoAccents(rawRubroName);
  if (!norm) return false;
  if (NON_ALCOHOL_EXCLUSION_RE.test(norm)) return false;
  return ALCOHOL_RUBRO_RE.test(norm);
}

export function isAlcoholicArticleOrPremio(params: {
  rubroId?: number | null;
  rubroName?: unknown;
  rubrosById?: Map<number, string> | null;
  nombre?: unknown;
  articuloNombre?: unknown;
  soloMayores18?: unknown;
}): boolean {
  if (params.soloMayores18 === true) return true;

  const explicitRubro = String(params.rubroName || "").trim();
  const mappedRubro =
    !explicitRubro && params.rubrosById && Number(params.rubroId) > 0
      ? params.rubrosById.get(Number(params.rubroId)) || ""
      : explicitRubro;

  const normRubro = normalizeUpperNoAccents(mappedRubro);
  if (normRubro) {
    if (NON_ALCOHOL_EXCLUSION_RE.test(normRubro)) return false;
    if (ALCOHOL_RUBRO_RE.test(normRubro)) return true;
    if (!GENERIC_OR_BEVERAGE_RUBRO_RE.test(normRubro)) return false;
  }

  const label = normalizeUpperNoAccents(params.articuloNombre || params.nombre || "");
  if (!label) return false;
  if (NON_ALCOHOL_EXCLUSION_RE.test(label)) return false;
  return ALCOHOL_PRODUCT_KEYWORD_RE.test(label);
}

export function buildAlcoholicArticleIdsSet(catalog: AnyObj | null | undefined): Set<number> {
  const set = new Set<number>();
  if (!catalog || typeof catalog !== "object") return set;

  const rubrosById = new Map<number, string>();
  const rubros: AnyObj[] = Array.isArray(catalog.rubros) ? catalog.rubros : [];
  for (const r of rubros) {
    if (!r || typeof r !== "object") continue;
    const rid = Number(r.id || 0);
    if (rid > 0) {
      rubrosById.set(rid, String(r.nombre || r.no || "").trim());
    }
  }

  const arts: AnyObj[] = Array.isArray(catalog.articulos) ? catalog.articulos : [];
  for (const a of arts) {
    if (!a || typeof a !== "object") continue;
    const aid = Number(a.id || 0);
    if (aid <= 0) continue;
    const isAlc = isAlcoholicArticleOrPremio({
      rubroId: Number(a.r ?? a.rubroId ?? 0) || null,
      rubroName: a.rubroNombre || a.rn || "",
      rubrosById,
      nombre: a.n || a.no || "",
      soloMayores18: a.soloMayores18,
    });
    if (isAlc) {
      set.add(aid);
    }
  }

  return set;
}
