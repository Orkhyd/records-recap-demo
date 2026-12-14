export type HalfStarScore = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export const HALF_STAR_SCORES: readonly HalfStarScore[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export interface ParsedRatingInput {
  scoreHalfStars: HalfStarScore;
  rymStars: number;
  note: string | null;
}

export function isHalfStarScore(value: unknown): value is HalfStarScore {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10;
}

export function halfStarsToRymStars(score: HalfStarScore): number {
  return score / 2;
}

export function rymStarsToHalfStars(stars: number): HalfStarScore | null {
  if (!Number.isFinite(stars)) {
    return null;
  }
  const doubled = stars * 2;
  if (Math.abs(doubled - Math.round(doubled)) > 1e-9) {
    return null;
  }
  const candidate = Math.round(doubled);
  return isHalfStarScore(candidate) ? candidate : null;
}

export function formatRymStars(score: HalfStarScore): string {
  return `${halfStarsToRymStars(score).toFixed(1)} ★`;
}

export function formatScoreSummary(score: HalfStarScore): string {
  return `${formatRymStars(score)} (${score}/10)`;
}

const RATING_TOKEN_REGEX =
  /^(\d+(?:[.,]\d+)?|\.[5]|,[5])(?:\s*(\/\s*(?:10|5)|[*★]))?(?:(?:\s+[-–—:]\s*|\s+)(.*))?$/u;

export function parseRatingInput(raw: string): ParsedRatingInput | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(RATING_TOKEN_REGEX);
  if (!match) {
    return null;
  }

  const rawNumber = match[1];
  const rawSuffix = match[2]?.replace(/\s+/g, "") ?? "";
  const rawNote = match[3]?.trim() ?? "";
  if (!rawNumber) {
    return null;
  }

  const normalizedNumber = rawNumber.replace(",", ".");
  const numeric = Number(normalizedNumber);
  if (!Number.isFinite(numeric)) {
    return null;
  }

  const hasDecimal = normalizedNumber.includes(".");
  let scoreHalfStars: HalfStarScore | null = null;

  if (rawSuffix === "/10") {
    scoreHalfStars = isHalfStarScore(numeric) ? numeric : null;
  } else if (rawSuffix === "/5" || rawSuffix === "*" || rawSuffix === "★" || hasDecimal) {
    scoreHalfStars = rymStarsToHalfStars(numeric);
  } else {
    scoreHalfStars = isHalfStarScore(numeric) ? numeric : null;
  }

  if (scoreHalfStars === null) {
    return null;
  }

  return {
    scoreHalfStars,
    rymStars: halfStarsToRymStars(scoreHalfStars),
    note: rawNote.length > 0 ? rawNote : null,
  };
}
