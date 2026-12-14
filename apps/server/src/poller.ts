import { normalizeAlbumKey } from "@records-recap/shared";
import type { Repository } from "./db/repository.ts";
import { errorMessage } from "./http.ts";
import type { RecentTracksResult } from "./lastfm/client.ts";
import {
  type AlbumSession,
  DEFAULT_DETECTOR_OPTIONS,
  type DetectorOptions,
  evaluateSession,
  groupSessions,
  isCooledDown,
} from "./lastfm/detector.ts";
import type { AlbumMetadataResolver } from "./lastfm/metadata.ts";
import { buildHarmonyUrl } from "./notifier/harmony.ts";
import type { Notifier } from "./notifier/types.ts";
import type { RelistenAdvisor } from "./relisten/advisor.ts";

export interface PollLookupError {
  albumKey: string;
  message: string;
}

export interface PollResult {
  scrobblesFetched: number;
  completedAlbums: number;
  notified: number;
  lookupErrors?: PollLookupError[];
  skippedSingles?: string[];
  incompleteAlbums?: string[];
}

export interface ScrobbleSource {
  getRecentTracksSince(fromTs: number | null): Promise<RecentTracksResult>;
}

export interface PollerDeps {
  repo: Repository;
  source: ScrobbleSource;
  resolver: Pick<AlbumMetadataResolver, "resolve" | "enrichRelease">;
  notifier: Pick<Notifier, "notify"> &
    Partial<Pick<Notifier, "notifyMissingMetadata" | "dismissMissingMetadata">>;
  advisor?: Pick<RelistenAdvisor, "maybeSuggest">;
  now?: () => number;
  options?: Partial<DetectorOptions>;
  onWarning?: (message: string) => void;
}

const STATE_CURSOR = "last_scrobble_ts";
const STATE_LAST_POLLED = "last_polled_at";
const INITIAL_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MISSING_METADATA_GRACE_MS = 48 * 60 * 60 * 1000;
export const STATE_MB_MISSING_PREFIX = "mb_missing_";

export class Poller {
  private inflight: Promise<PollResult> | null = null;
  private readonly now: () => number;
  private readonly options: DetectorOptions;
  private readonly warn: (message: string) => void;

  constructor(private readonly deps: PollerDeps) {
    this.now = deps.now ?? Date.now;
    this.options = { ...DEFAULT_DETECTOR_OPTIONS, ...deps.options };
    this.warn = deps.onWarning ?? ((message) => console.error(message));
  }

  pollOnce(): Promise<PollResult> {
    if (!this.inflight) {
      this.inflight = this.run().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async run(): Promise<PollResult> {
    const { repo, source, resolver, notifier } = this.deps;
    const now = this.now();
    const cursorRaw = repo.getState(STATE_CURSOR);
    const cursor = cursorRaw ? Number(cursorRaw) : Math.floor((now - INITIAL_LOOKBACK_MS) / 1000);

    const recent = await source.getRecentTracksSince(cursor);
    const fresh = recent.tracks.flatMap((track) =>
      track.album && track.playedAt !== null
        ? [
            {
              artist: track.artist,
              album: track.album,
              track: track.name,
              playedAt: track.playedAt,
              coverUrl: track.coverUrl,
              releaseUrl: track.releaseUrl ?? null,
            },
          ]
        : [],
    );
    const scrobblesFetched = repo.insertScrobbles(fresh);
    const newest = recent.tracks.reduce((max, track) => Math.max(max, track.playedAt ?? 0), 0);
    if (newest > 0) {
      repo.setState(STATE_CURSOR, String(Math.floor(newest / 1000)));
    }
    repo.setState(STATE_LAST_POLLED, new Date(now).toISOString());

    const nowPlayingKey = recent.nowPlaying?.album
      ? normalizeAlbumKey(recent.nowPlaying.artist, recent.nowPlaying.album)
      : null;
    const earliestFresh = fresh.reduce((min, item) => Math.min(min, item.playedAt), now);
    const scanFrom = Math.min(now - RETENTION_MS, earliestFresh - this.options.windowMs);
    const unresolved = repo.listUnresolvedScrobbles(scanFrom);
    const sessions = groupSessions(unresolved, this.options);

    let completedAlbums = 0;
    let notified = 0;
    const lookupErrors: PollLookupError[] = [];
    const skippedSingles: string[] = [];
    const incompleteAlbums: string[] = [];

    for (const session of sessions) {
      if (!isCooledDown(session, unresolved, now, this.options, nowPlayingKey)) {
        continue;
      }
      const aged = now - session.lastPlayedAt > this.options.windowMs;
      const ids = session.scrobbles.map((scrobble) => scrobble.id);
      if (session.distinctTracks < this.options.minDistinctForLookup) {
        if (aged) {
          repo.resolveScrobbles(ids, null);
        }
        continue;
      }

      let meta = null;
      try {
        meta = await resolver.resolve(
          session.albumKey,
          session.artist,
          session.album,
          session.distinctTracks,
          session.releaseUrl,
        );
      } catch (error) {
        const message = errorMessage(error);
        lookupErrors.push({ albumKey: session.albumKey, message });
        this.warn(`Metadata lookup failed for ${session.artist} - ${session.album}: ${message}`);
        continue;
      }
      if (!meta) {
        if (session.distinctTracks < this.options.minTracks) {
          if (aged) {
            repo.resolveScrobbles(ids, null);
          }
          continue;
        }
        const promptedAt = await this.promptMissingMetadata(session, now);
        const graceStart = promptedAt ?? session.lastPlayedAt;
        if (now - graceStart > MISSING_METADATA_GRACE_MS) {
          repo.resolveScrobbles(ids, null);
          await this.clearMissingPrompt(session.albumKey);
        }
        continue;
      }

      const verdict = evaluateSession(session, meta, this.options);
      if (verdict.kind === "single") {
        repo.resolveScrobbles(ids, null);
        skippedSingles.push(session.albumKey);
        await this.clearMissingPrompt(
          session.albumKey,
          `${session.artist} — ${session.album}\n🎵 Found on MusicBrainz as a single (ignored).`,
        );
        continue;
      }
      if (verdict.kind !== "complete") {
        incompleteAlbums.push(session.albumKey);
        if (aged) {
          repo.resolveScrobbles(ids, null);
        }
        await this.clearMissingPrompt(
          session.albumKey,
          `${session.artist} — ${session.album}\nFound on MusicBrainz, but not enough tracks were played for a full listen.`,
        );
        continue;
      }

      const enrichment =
        meta.releaseYear === null
          ? await resolver.enrichRelease(session.artist, session.album)
          : null;
      const album = repo.upsertAlbum({
        artist: session.artist,
        title: session.album,
        releaseYear: meta.releaseYear ?? enrichment?.releaseYear ?? null,
        releaseType: meta.releaseType ?? enrichment?.releaseType ?? undefined,
        trackCount: meta.trackCount,
        durationSec: meta.durationSec,
        coverUrl: meta.coverUrl ?? session.coverUrl,
        mbid: meta.mbid,
      });
      const listen = repo.recordListen({
        albumId: album.id,
        startedAt: new Date(session.startedAt).toISOString(),
        completedAt: new Date(session.lastPlayedAt).toISOString(),
        tracksScrobbled: session.distinctTracks,
        completionRatio: verdict.ratio,
      });
      repo.resolveScrobbles(ids, listen.id);
      await this.clearMissingPrompt(
        session.albumKey,
        `${session.artist} — ${session.album}\n✅ Found on MusicBrainz.`,
      );
      completedAlbums += 1;

      if (repo.getRating(album.id) && !repo.finishRelisten(album.id)) {
        continue;
      }
      repo.ensureRating(album.id);
      const item = repo.getPendingItem(album.id);
      if (!item) {
        continue;
      }
      try {
        await notifier.notify(item);
        notified += 1;
      } catch (error) {
        this.warn(
          `Notification failed for ${album.artist} - ${album.title}: ${errorMessage(error)}`,
        );
      }
    }

    repo.pruneScrobbles(now - RETENTION_MS);
    try {
      await this.deps.advisor?.maybeSuggest({
        nowPlaying: recent.nowPlaying !== null,
        lastScrobbleAt: Math.max(newest, cursor * 1000),
      });
    } catch (error) {
      this.warn(`Re-listen suggestion failed: ${errorMessage(error)}`);
    }
    return {
      scrobblesFetched,
      completedAlbums,
      notified,
      ...(lookupErrors.length > 0 ? { lookupErrors } : {}),
      ...(skippedSingles.length > 0 ? { skippedSingles } : {}),
      ...(incompleteAlbums.length > 0 ? { incompleteAlbums } : {}),
    };
  }

  private async clearMissingPrompt(albumKey: string, fallbackText?: string): Promise<void> {
    const { repo, notifier } = this.deps;
    const key = `${STATE_MB_MISSING_PREFIX}${albumKey}`;
    const hadPrompt = repo.getState(key) !== null;
    repo.deleteState(key);
    if (!hadPrompt || !notifier.dismissMissingMetadata) {
      return;
    }
    try {
      await notifier.dismissMissingMetadata(albumKey, fallbackText);
    } catch (error) {
      this.warn(
        `Dismissing missing-metadata prompt failed for ${albumKey}: ${errorMessage(error)}`,
      );
    }
  }

  private async promptMissingMetadata(session: AlbumSession, now: number): Promise<number | null> {
    const { repo, notifier } = this.deps;
    if (!notifier.notifyMissingMetadata) {
      return null;
    }
    const key = `${STATE_MB_MISSING_PREFIX}${session.albumKey}`;
    const promptedAt = Number(repo.getState(key) ?? Number.NaN);
    if (Number.isFinite(promptedAt) && now - promptedAt < RETENTION_MS) {
      return promptedAt;
    }
    try {
      await notifier.notifyMissingMetadata({
        artist: session.artist,
        title: session.album,
        tracksScrobbled: session.distinctTracks,
        harmonyUrl: buildHarmonyUrl(session.releaseUrl),
        releaseUrl: session.releaseUrl,
      });
      repo.setState(key, String(now));
      return now;
    } catch (error) {
      this.warn(
        `Missing-metadata prompt failed for ${session.artist} - ${session.album}: ${errorMessage(error)}`,
      );
      return null;
    }
  }
}
