import { Database } from "bun:sqlite";
import type { ChartAlbumEntry } from "@records-recap/shared";
import { Repository } from "./db/repository.ts";
import { applySchema } from "./db/schema.ts";

export interface TestClock {
  now: Date;
  read: () => Date;
  advance: (ms: number) => void;
}

export function createClock(start: Date = new Date(2026, 10, 23, 12, 0, 0)): TestClock {
  const clock: TestClock = {
    now: start,
    read: () => clock.now,
    advance: (ms) => {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
  return clock;
}

export function createTestRepo(clock: TestClock = createClock()): Repository {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  applySchema(db);
  return new Repository(db, clock.read);
}

export function seedAlbum(
  repo: Repository,
  overrides: { artist?: string; title?: string; releaseYear?: number | null } = {},
) {
  const album = repo.upsertAlbum({
    artist: overrides.artist ?? "Shea",
    title: overrides.title ?? "Eskipade",
    releaseYear: overrides.releaseYear ?? 2026,
    releaseType: "ep",
    trackCount: 6,
  });
  repo.ensureRating(album.id);
  return album;
}

export function seedListen(repo: Repository, albumId: number, completedAt: Date) {
  return repo.recordListen({
    albumId,
    startedAt: new Date(completedAt.getTime() - 30 * 60 * 1000).toISOString(),
    completedAt: completedAt.toISOString(),
    tracksScrobbled: 6,
    completionRatio: 1,
  });
}

export function chartEntry(
  position: number,
  overrides: Partial<ChartAlbumEntry> = {},
): ChartAlbumEntry {
  return {
    position,
    artist: `Artist ${position}`,
    title: `Album ${position}`,
    rymUrl: `https://rateyourmusic.com/release/album/artist-${position}/album-${position}/`,
    rymReleaseId: String(position),
    releaseYear: 1990,
    releaseType: "album",
    coverUrl: null,
    spotifyUrl: null,
    rated: false,
    ...overrides,
  };
}
