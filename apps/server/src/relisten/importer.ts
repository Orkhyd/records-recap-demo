import type { ImportRelistenResponse } from "@records-recap/shared";
import { normalizeTextToken, stripEditionNoise } from "@records-recap/shared";
import { parseCsv } from "../csv.ts";
import type { Repository } from "../db/repository.ts";

export interface RelistenEntry {
  artist: string;
  title: string;
}

const ALBUM_HEADERS = ["albumname", "albumtitle", "album"];
const ARTIST_HEADERS = [
  "albumartistnames",
  "albumartistname",
  "albumartist",
  "artistnames",
  "artistname",
  "artists",
  "artist",
];

function headerIndex(headers: string[], candidates: string[]): number {
  for (const candidate of candidates) {
    const index = headers.indexOf(candidate);
    if (index !== -1) {
      return index;
    }
  }
  return -1;
}

export function parseRelistenText(text: string): RelistenEntry[] {
  const rows = parseCsv(text);
  const headers = (rows[0] ?? []).map((cell) => cell.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const albumIndex = headerIndex(headers, ALBUM_HEADERS);
  const artistIndex = headerIndex(headers, ARTIST_HEADERS);
  if (albumIndex !== -1 && artistIndex !== -1) {
    return rows.slice(1).map((row) => ({
      artist: (row[artistIndex] ?? "").trim().replace(/\s*;\s*/g, " & "),
      title: (row[albumIndex] ?? "").trim(),
    }));
  }
  return text.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^(?:[•*-]\s+|\d+[.)]\s+)?(.+?)\s+[-–—]\s+(.+)$/u);
    return match?.[1] && match[2] ? [{ artist: match[1].trim(), title: match[2].trim() }] : [];
  });
}

export function importRelisten(repo: Repository, text: string): ImportRelistenResponse {
  const result: ImportRelistenResponse = { added: 0, alreadyQueued: 0, alreadyHandled: 0 };
  const seen = new Set<number>();
  repo.transaction(() => {
    for (const entry of parseRelistenText(text)) {
      if (
        !normalizeTextToken(entry.artist) ||
        !normalizeTextToken(stripEditionNoise(entry.title))
      ) {
        continue;
      }
      const { albumId, outcome } = repo.queueRelisten(entry.artist, entry.title);
      if (!seen.has(albumId)) {
        seen.add(albumId);
        result[outcome] += 1;
      }
    }
  });
  return result;
}
