import type { PendingAlbumItem } from "@records-recap/shared";
import type { Repository } from "../db/repository.ts";
import { errorMessage } from "../http.ts";
import { isSingleRelease } from "../lastfm/detector.ts";
import type { AlbumMetadataResolver } from "../lastfm/metadata.ts";
import type { Notifier } from "../notifier/types.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const SUGGESTION_GAP_MS = 20 * HOUR_MS;
export const RESUGGEST_MS = 7 * DAY_MS;
const IDLE_MS = 10 * MINUTE_MS;
const JUST_FINISHED_MS = 45 * MINUTE_MS;
const HABIT_WINDOW_MS = 90 * DAY_MS;
const MIN_HABIT_LISTENS = 15;
const HABIT_THRESHOLD = 0.6;
const EARLIEST_HOUR = 9;
const LATEST_HOUR = 22;
const DEFAULT_HOURS = new Set([18, 19, 20, 21]);
const MAX_CANDIDATES = 5;
const STATE_LAST_SUGGESTED = "relisten_last_suggested_at";
const STATE_LAST_SOURCE = "relisten_last_source";

function isWeekend(date: Date): boolean {
  return date.getDay() === 0 || date.getDay() === 6;
}

export function usualListeningHours(starts: Date[], now: Date): Set<number> {
  const relevant = starts.filter((start) => isWeekend(start) === isWeekend(now));
  if (relevant.length < MIN_HABIT_LISTENS) {
    return DEFAULT_HOURS;
  }
  const counts = new Array<number>(24).fill(0);
  for (const start of relevant) {
    const hour = start.getHours();
    counts[hour] = (counts[hour] ?? 0) + 1;
  }
  const smoothed = counts.map(
    (count, hour) => count + ((counts[(hour + 23) % 24] ?? 0) + (counts[(hour + 1) % 24] ?? 0)) / 2,
  );
  const allowed = smoothed.map((score, hour) =>
    hour >= EARLIEST_HOUR && hour < LATEST_HOUR ? score : 0,
  );
  const peak = Math.max(...allowed);
  if (peak === 0) {
    return DEFAULT_HOURS;
  }
  return new Set(allowed.flatMap((score, hour) => (score >= peak * HABIT_THRESHOLD ? [hour] : [])));
}

export interface ListeningActivity {
  nowPlaying: boolean;
  lastScrobbleAt: number;
}

export interface RelistenAdvisorDeps {
  repo: Repository;
  notifier: Pick<Notifier, "enabled" | "suggestRelisten">;
  resolver: Pick<AlbumMetadataResolver, "resolve">;
  now?: () => number;
  onWarning?: (message: string) => void;
}

export class RelistenAdvisor {
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  constructor(private readonly deps: RelistenAdvisorDeps) {
    this.now = deps.now ?? Date.now;
    this.warn = deps.onWarning ?? ((message) => console.error(message));
  }

  isOpportune(activity: ListeningActivity): boolean {
    const { repo } = this.deps;
    const now = this.now();
    const date = new Date(now);
    const hour = date.getHours();
    if (hour < EARLIEST_HOUR || hour >= LATEST_HOUR) {
      return false;
    }
    if (activity.nowPlaying || now - activity.lastScrobbleAt < IDLE_MS) {
      return false;
    }
    const last = Number(repo.getState(STATE_LAST_SUGGESTED) ?? "0");
    if (now - last < SUGGESTION_GAP_MS) {
      return false;
    }
    const latest = repo.getLatestCompletion();
    if (latest !== null && now - latest <= JUST_FINISHED_MS) {
      return true;
    }
    return usualListeningHours(repo.listListenStarts(now - HABIT_WINDOW_MS), date).has(hour);
  }

  async maybeSuggest(activity: ListeningActivity): Promise<boolean> {
    if (!this.deps.notifier.enabled || !this.isOpportune(activity)) {
      return false;
    }
    return this.send(this.deps.repo.listRelisten(this.now()));
  }

  async suggestNow(): Promise<boolean> {
    return this.send(this.deps.repo.listRelisten());
  }

  private rank(items: PendingAlbumItem[]): PendingAlbumItem[] {
    const heard = items.filter((item) => item.latestListen !== null);
    const imported = items.filter((item) => item.latestListen === null);
    return this.deps.repo.getState(STATE_LAST_SOURCE) === "heard"
      ? [...imported, ...heard]
      : [...heard, ...imported];
  }

  private async prepare(item: PendingAlbumItem): Promise<PendingAlbumItem | null> {
    const { repo, resolver } = this.deps;
    const { album } = item;
    if (album.trackCount !== null) {
      return item;
    }
    try {
      const meta = await resolver.resolve(album.normalizedKey, album.artist, album.title);
      if (!meta) {
        return item;
      }
      if (isSingleRelease(meta)) {
        repo.ignoreAlbum(album.id);
        return null;
      }
      repo.upsertAlbum({
        artist: album.artist,
        title: album.title,
        releaseYear: meta.releaseYear,
        releaseType: meta.releaseType ?? undefined,
        trackCount: meta.trackCount,
        durationSec: meta.durationSec,
        coverUrl: meta.coverUrl,
        mbid: meta.mbid,
      });
      return repo.getPendingItem(album.id);
    } catch (error) {
      this.warn(
        `Metadata lookup failed for ${album.artist} - ${album.title}: ${errorMessage(error)}`,
      );
      return item;
    }
  }

  private async send(items: PendingAlbumItem[]): Promise<boolean> {
    const { repo, notifier } = this.deps;
    for (const candidate of this.rank(items).slice(0, MAX_CANDIDATES)) {
      const item = await this.prepare(candidate);
      if (!item || !repo.isRelistenQueued(item.album.id)) {
        continue;
      }
      await notifier.suggestRelisten(item);
      const now = this.now();
      repo.setState(STATE_LAST_SUGGESTED, String(now));
      repo.setState(STATE_LAST_SOURCE, item.latestListen ? "heard" : "imported");
      repo.snoozeAlbum(item.album.id, RESUGGEST_MS);
      return true;
    }
    return false;
  }
}
