const EDITION_TAG_PATTERN =
  /\s*[([](?:[^()[\]]*?\b(?:deluxe|super deluxe|remaster(?:ed)?|expanded|extended|bonus\s+track(?:s)?|explicit|clean|complete|anniversary|special\s+(?:edition|version)|limited\s+edition|legacy\s+edition|collector'?s|standard|digital|reissue|ep|lp|mixtape|single)\b[^()[\]]*)[)\]]/gi;

const TRAILING_EDITION_DASH_PATTERN =
  /\s+[-–—]\s+(?:(?:ep|lp|mixtape|single)|(?:[^-–—]*?\b(?:deluxe|super deluxe|remaster(?:ed)?|expanded|extended|bonus\s+track(?:s)?|anniversary|special\s+(?:edition|version)|limited\s+edition|legacy\s+edition|collector'?s|reissue)\b[^-–—]*))$/gi;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const DIARY_DATE_HEADING_REGEX = new RegExp(
  `^(?:${MONTHS.join("|")})\\s+(?:[1-9]|[12][0-9]|3[01])(?:st|nd|rd|th)$`,
  "i",
);

export function stripEditionNoise(title: string): string {
  let cleaned = title;
  let previous = "";
  while (cleaned !== previous) {
    previous = cleaned;
    cleaned = cleaned
      .replace(EDITION_TAG_PATTERN, "")
      .replace(TRAILING_EDITION_DASH_PATTERN, "")
      .trim();
  }
  return cleaned;
}

export function normalizeTextToken(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeAlbumKey(artist: string, title: string): string {
  const normalizedArtist = normalizeTextToken(artist);
  const normalizedTitle = normalizeTextToken(stripEditionNoise(title));
  return `${normalizedArtist}::${normalizedTitle}`;
}

export function formatOrdinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${day}th`;
  }
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

export function formatDiaryDate(input: Date | string): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const month = MONTHS[date.getMonth()];
  if (!month) {
    throw new Error(`Invalid date provided to formatDiaryDate: ${String(input)}`);
  }
  return `${month} ${formatOrdinalDay(date.getDate())}`;
}

export function formatLocalIsoDate(input: Date | string): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function normalizeDiaryDateLabel(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isDiaryDateHeading(text: string): boolean {
  return DIARY_DATE_HEADING_REGEX.test(text.trim().replace(/\s+/g, " "));
}

export function normalizeRymReleaseUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname !== "rateyourmusic.com" && parsed.hostname !== "www.rateyourmusic.com") {
      return null;
    }
    if (!parsed.pathname.startsWith("/release/")) {
      return null;
    }
    const trimmedPath = parsed.pathname.replace(/\/+$/, "");
    return `https://rateyourmusic.com${trimmedPath}/`;
  } catch {
    return null;
  }
}

export function buildRymSearchUrl(artist: string, title: string): string {
  const query = `${artist.trim()} ${stripEditionNoise(title)}`.trim();
  const params = new URLSearchParams({
    searchterm: query,
    searchtype: "l",
  });
  return `https://rateyourmusic.com/search?${params.toString()}`;
}
