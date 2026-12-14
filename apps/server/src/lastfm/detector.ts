import { formatLocalIsoDate, normalizeTextToken } from "@records-recap/shared";

export interface DetectorScrobble {
  id: number;
  artist: string;
  album: string;
  track: string;
  albumKey: string;
  playedAt: number;
  coverUrl: string | null;
  releaseUrl?: string | null;
}

export interface DetectorOptions {
  windowMs: number;
  cooldownMs: number;
  completionThreshold: number;
  minTracks: number;
  minDurationSec: number;
  minDistinctForLookup: number;
}

export const DEFAULT_DETECTOR_OPTIONS: DetectorOptions = {
  windowMs: 6 * 60 * 60 * 1000,
  cooldownMs: 10 * 60 * 1000,
  completionThreshold: 0.8,
  minTracks: 4,
  minDurationSec: 15 * 60,
  minDistinctForLookup: 2,
};

export interface AlbumSession {
  albumKey: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  releaseUrl: string | null;
  scrobbles: DetectorScrobble[];
  startedAt: number;
  lastPlayedAt: number;
  distinctTracks: number;
}

export interface AlbumMeta {
  trackCount: number | null;
  durationSec: number | null;
  isSingle?: boolean;
}

export type SessionVerdict =
  | { kind: "single" }
  | { kind: "unknown-length" }
  | { kind: "incomplete"; ratio: number }
  | { kind: "complete"; ratio: number };

function isSameLocalDay(a: number, b: number): boolean {
  return formatLocalIsoDate(new Date(a)) === formatLocalIsoDate(new Date(b));
}

function countDistinctTracks(scrobbles: DetectorScrobble[]): number {
  return new Set(scrobbles.map((scrobble) => normalizeTextToken(scrobble.track))).size;
}

function buildSession(scrobbles: DetectorScrobble[]): AlbumSession {
  const first = scrobbles[0] as DetectorScrobble;
  const last = scrobbles[scrobbles.length - 1] as DetectorScrobble;
  return {
    albumKey: first.albumKey,
    artist: first.artist,
    album: first.album,
    coverUrl: scrobbles.find((scrobble) => scrobble.coverUrl)?.coverUrl ?? null,
    releaseUrl: scrobbles.find((scrobble) => scrobble.releaseUrl)?.releaseUrl ?? null,
    scrobbles,
    startedAt: first.playedAt,
    lastPlayedAt: last.playedAt,
    distinctTracks: countDistinctTracks(scrobbles),
  };
}

export function groupSessions(
  scrobbles: DetectorScrobble[],
  options: Pick<DetectorOptions, "windowMs"> = DEFAULT_DETECTOR_OPTIONS,
): AlbumSession[] {
  const sorted = [...scrobbles].sort((a, b) => a.playedAt - b.playedAt || a.id - b.id);
  const byAlbum = new Map<string, DetectorScrobble[][]>();
  for (const scrobble of sorted) {
    const buckets = byAlbum.get(scrobble.albumKey) ?? [];
    const current = buckets[buckets.length - 1];
    const start = current?.[0];
    const joins =
      current !== undefined &&
      start !== undefined &&
      (scrobble.playedAt - start.playedAt <= options.windowMs ||
        isSameLocalDay(start.playedAt, scrobble.playedAt));
    if (joins && current) {
      current.push(scrobble);
    } else {
      buckets.push([scrobble]);
    }
    byAlbum.set(scrobble.albumKey, buckets);
  }
  return [...byAlbum.values()]
    .flatMap((buckets) => buckets.map(buildSession))
    .sort((a, b) => a.startedAt - b.startedAt);
}

export function isCooledDown(
  session: AlbumSession,
  allScrobbles: DetectorScrobble[],
  now: number,
  options: Pick<DetectorOptions, "cooldownMs"> = DEFAULT_DETECTOR_OPTIONS,
  nowPlayingKey: string | null = null,
): boolean {
  if (nowPlayingKey !== null && nowPlayingKey === session.albumKey) {
    return false;
  }
  if (now - session.lastPlayedAt >= options.cooldownMs) {
    return true;
  }
  return allScrobbles.some(
    (scrobble) =>
      scrobble.albumKey !== session.albumKey && scrobble.playedAt > session.lastPlayedAt,
  );
}

export function isSingleRelease(
  meta: AlbumMeta,
  options: Pick<DetectorOptions, "minTracks" | "minDurationSec"> = DEFAULT_DETECTOR_OPTIONS,
): boolean {
  if (meta.isSingle) {
    return true;
  }
  const trackCount = meta.trackCount ?? 0;
  if (trackCount >= options.minTracks) {
    return false;
  }
  return meta.durationSec === null || meta.durationSec < options.minDurationSec;
}

export function evaluateSession(
  session: AlbumSession,
  meta: AlbumMeta,
  options: DetectorOptions = DEFAULT_DETECTOR_OPTIONS,
): SessionVerdict {
  if (meta.isSingle) {
    return { kind: "single" };
  }
  if (meta.trackCount === null || meta.trackCount <= 0) {
    return { kind: "unknown-length" };
  }
  if (isSingleRelease(meta, options)) {
    return { kind: "single" };
  }
  const ratio = Math.min(1, session.distinctTracks / meta.trackCount);
  if (ratio >= options.completionThreshold) {
    return { kind: "complete", ratio };
  }
  return { kind: "incomplete", ratio };
}
