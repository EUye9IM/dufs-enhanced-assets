export interface SubtitleTrackOption {
  /** Video.js text-track id derived from index/kind/language/label. */
  id: string;
  streamIndex: number;
  label: string;
  language: string;
  codec: string;
  supported: boolean;
  reason: string;
  default?: boolean;
}

export interface SubtitleTracksInfo {
  options: SubtitleTrackOption[];
  selectedId: string | null;
}

const LANGUAGE_ALIASES: Record<string, string> = {
  afr: "af",
  alb: "sq",
  sqi: "sq",
  amh: "am",
  ara: "ar",
  arm: "hy",
  hye: "hy",
  asm: "as",
  aze: "az",
  baq: "eu",
  eus: "eu",
  bel: "be",
  ben: "bn",
  bos: "bs",
  bul: "bg",
  bur: "my",
  mya: "my",
  cat: "ca",
  chi: "zh",
  zho: "zh",
  cze: "cs",
  ces: "cs",
  dan: "da",
  dut: "nl",
  nld: "nl",
  ell: "el",
  gre: "el",
  eng: "en",
  est: "et",
  fas: "fa",
  per: "fa",
  fin: "fi",
  fra: "fr",
  fre: "fr",
  geo: "ka",
  kat: "ka",
  ger: "de",
  deu: "de",
  gle: "ga",
  glg: "gl",
  guj: "gu",
  heb: "he",
  hin: "hi",
  hrv: "hr",
  hun: "hu",
  ice: "is",
  isl: "is",
  ind: "id",
  ita: "it",
  jpn: "ja",
  kan: "kn",
  kaz: "kk",
  khm: "km",
  kor: "ko",
  lao: "lo",
  lav: "lv",
  lit: "lt",
  mac: "mk",
  mkd: "mk",
  mal: "ml",
  mar: "mr",
  may: "ms",
  msa: "ms",
  mon: "mn",
  nor: "no",
  ori: "or",
  pan: "pa",
  pol: "pl",
  por: "pt",
  rum: "ro",
  ron: "ro",
  rus: "ru",
  sin: "si",
  slo: "sk",
  slk: "sk",
  slv: "sl",
  spa: "es",
  srp: "sr",
  swa: "sw",
  swe: "sv",
  tam: "ta",
  tel: "te",
  tha: "th",
  tib: "bo",
  bod: "bo",
  tur: "tr",
  ukr: "uk",
  urd: "ur",
  uzb: "uz",
  vie: "vi",
  wel: "cy",
  cym: "cy",
  zul: "zu",
};

export function normalizeLanguageTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/_/g, "-");
}

export function primaryLanguage(tag: string): string {
  const normalized = normalizeLanguageTag(tag);
  if (!normalized) return "";
  const primary = normalized.split("-")[0];
  return LANGUAGE_ALIASES[primary] ?? primary;
}

function displayLanguage(tag: string): string {
  const normalized = normalizeLanguageTag(tag);
  if (!normalized) return "";
  try {
    return (new Intl.DisplayNames(["en"], { type: "language" }).of(normalized) ?? "").toLowerCase();
  } catch {
    return "";
  }
}

function pickPreferredMatch(
  matches: SubtitleTrackOption[],
  preferDefault: boolean,
): SubtitleTrackOption | undefined {
  if (matches.length === 0) return undefined;
  if (preferDefault) {
    const flagged = matches.find((track) => track.default);
    if (flagged) return flagged;
  }
  return matches[0];
}

/**
 * Pick the default subtitle track for the browser's preferred languages.
 * Supported tracks are matched by exact tag first, then by primary language
 * (including ISO 639-2/3-letter Matroska language codes). If nothing matches,
 * a supported track flagged as default is used, otherwise `null` (Off).
 */
export function selectDefaultSubtitleTrack(
  tracks: readonly SubtitleTrackOption[],
  preferredLanguages: readonly string[],
): string | null {
  const supported = tracks.filter((track) => track.supported);
  if (supported.length === 0) return null;

  for (const preferred of preferredLanguages) {
    const normalized = normalizeLanguageTag(preferred);
    if (!normalized) continue;
    const exact = pickPreferredMatch(
      supported.filter((track) => normalizeLanguageTag(track.language) === normalized),
      true,
    );
    if (exact) return exact.id;

    const preferredPrimary = primaryLanguage(normalized);
    if (!preferredPrimary) continue;
    const primary = pickPreferredMatch(
      supported.filter((track) => primaryLanguage(track.language) === preferredPrimary),
      true,
    );
    if (primary) return primary.id;

    const preferredDisplay = displayLanguage(preferredPrimary);
    if (!preferredDisplay) continue;
    const byDisplay = pickPreferredMatch(
      supported.filter((track) => {
        const trackPrimary = primaryLanguage(track.language);
        return trackPrimary !== "" && displayLanguage(trackPrimary) === preferredDisplay;
      }),
      true,
    );
    if (byDisplay) return byDisplay.id;
  }

  return supported.find((track) => track.default)?.id ?? null;
}

export function videoJsTextTrackId(index: number, language: string, label: string): string {
  return `track:${index}:subtitles:${language}:${label}`;
}
