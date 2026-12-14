import { parseRatingInput } from "@records-recap/shared";
import { parseCsv } from "../csv.ts";
import type { Repository } from "../db/repository.ts";

export interface CsvImportResult {
  imported: number;
  skipped: number;
}

export class CsvImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvImportError";
  }
}

function headerKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseYear(value: string): number | null {
  const match = value.match(/\d{4}/);
  return match ? Number(match[0]) : null;
}

export function importRymCsv(repo: Repository, csv: string): CsvImportResult {
  const rows = parseCsv(csv);
  const headerRow = rows[0];
  if (!headerRow) {
    throw new CsvImportError("CSV is empty");
  }
  const columns = new Map<string, number>();
  headerRow.forEach((header, index) => {
    const key = headerKey(header);
    if (!columns.has(key)) {
      columns.set(key, index);
    }
  });
  const titleIndex = columns.get("title");
  const ratingIndex = columns.get("rating");
  if (titleIndex === undefined || ratingIndex === undefined) {
    throw new CsvImportError("CSV must contain Title and Rating columns");
  }
  const firstIndex = columns.get("firstname");
  const lastIndex = columns.get("lastname");
  const dateIndex = columns.get("releasedate");

  let imported = 0;
  let skipped = 0;

  repo.transaction(() => {
    for (const row of rows.slice(1)) {
      const title = (row[titleIndex] ?? "").trim();
      const artist = [
        firstIndex === undefined ? "" : (row[firstIndex] ?? "").trim(),
        lastIndex === undefined ? "" : (row[lastIndex] ?? "").trim(),
      ]
        .filter((part) => part.length > 0)
        .join(" ");
      const parsed = parseRatingInput((row[ratingIndex] ?? "").trim());
      if (!title || !artist || !parsed) {
        skipped += 1;
        continue;
      }
      const added = repo.importSyncedRating({
        artist,
        title,
        releaseYear: dateIndex === undefined ? null : parseYear(row[dateIndex] ?? ""),
        scoreHalfStars: parsed.scoreHalfStars,
      });
      if (added) {
        imported += 1;
      } else {
        skipped += 1;
      }
    }
  });

  return { imported, skipped };
}
