import type { Database as BunDatabase } from "bun:sqlite";
import { createApp } from "../apps/server/src/api/app.ts";
import { Repository } from "../apps/server/src/db/repository.ts";
import { applySchema } from "../apps/server/src/db/schema.ts";
import { stripEditionNoise } from "../packages/shared/src/index.ts";
import type { DemoHandler } from "./kit/fetch-bridge.ts";
import type { Database } from "./kit/sqlite.ts";
import { INCOMING_SCROBBLE_QUEUE, seedDemoRepo } from "./seed.ts";

export interface DemoPolledAlbum {
  artist: string;
  rawTitle: string;
  cleanTitle: string;
  releaseYear: number;
  albumId: number;
}

export function prepareDemoDb(db: Database): void {
  const bunDb = db as unknown as BunDatabase;
  applySchema(bunDb);
  const repo = new Repository(bunDb);
  seedDemoRepo(repo);
}

export function createDemoBackend(
  db: Database,
  opts: { onAlbumDetected?: (detected: DemoPolledAlbum) => void; origin?: string } = {},
): { handler: DemoHandler; repo: Repository } {
  const bunDb = db as unknown as BunDatabase;
  const repo = new Repository(bunDb);

  const poller = {
    async pollOnce() {
      const cursor = Number(repo.getState("demo_poll_cursor") ?? "0");
      const next = INCOMING_SCROBBLE_QUEUE[cursor];
      const now = new Date().toISOString();
      repo.setState("last_polled_at", now);
      if (!next) {
        return { scrobblesFetched: 3, completedAlbums: 0, notified: 0 };
      }
      const cleanTitle = stripEditionNoise(next.rawTitle);
      const album = repo.upsertAlbum({
        artist: next.rawArtist,
        title: cleanTitle,
        releaseYear: next.releaseYear,
        releaseType: next.releaseType,
        trackCount: next.trackCount,
        rymUrl: next.rymUrl,
        rymReleaseId: next.rymReleaseId,
        coverUrl: next.coverUrl,
      });
      repo.recordListen({
        albumId: album.id,
        startedAt: new Date(Date.now() - 38 * 60_000).toISOString(),
        completedAt: now,
        tracksScrobbled: next.trackCount,
        completionRatio: 1,
        diaryQueued: next.releaseYear === 2026 && next.releaseType !== "other",
      });
      repo.ensureRating(album.id);
      repo.setState("demo_poll_cursor", String(cursor + 1));
      opts.onAlbumDetected?.({
        artist: album.artist,
        rawTitle: next.rawTitle,
        cleanTitle: album.title,
        releaseYear: next.releaseYear,
        albumId: album.id,
      });
      return {
        scrobblesFetched: next.trackCount,
        completedAlbums: 1,
        notified: 1,
      };
    },
  };

  const allowedOrigins = opts.origin ? [opts.origin] : [];
  const app = createApp({
    repo,
    apiToken: null,
    diaryTargetYear: 2026,
    telegramEnabled: true,
    poller,
    allowedOrigins,
  });

  const handler: DemoHandler = async (req: Request): Promise<Response> => {
    const res = await app.fetch(req);
    return res;
  };

  return { handler, repo };
}
