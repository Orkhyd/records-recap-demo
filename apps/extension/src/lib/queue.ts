import {
  type AlbumRecord,
  type DiaryAppendGroup,
  type DiaryAppendItem,
  formatDiaryDate,
  formatLocalIsoDate,
  type HalfStarScore,
  normalizeAlbumKey,
  normalizeRymReleaseUrl,
  normalizeTextToken,
  type PendingAlbumItem,
  type ReleaseType,
  type RymSyncItem,
  stripEditionNoise,
} from "@records-recap/shared";
import type { DiaryContext, PageContext, ReleaseContext } from "./messages";
import { needsDateDivider } from "./rym-dom";

export const DIARY_YEAR = 2026;

export const SCORE_WORDS: Record<HalfStarScore, string> = {
  1: "Awful",
  2: "Bad",
  3: "Weak",
  4: "Below average",
  5: "Average",
  6: "Fine",
  7: "Good",
  8: "Great",
  9: "Excellent",
  10: "All-time favourite",
};

export type QueueStep = "rate" | "rym" | "diary";

export interface QueueItem {
  key: string;
  albumId: number;
  step: QueueStep;
  listed: boolean;
  forDiary: boolean;
  artist: string;
  title: string;
  releaseYear: number | null;
  releaseType: ReleaseType;
  coverUrl: string | null;
  rymUrl: string | null;
  rymReleaseId: string | null;
  tracksHeard: number | null;
  trackCount: number | null;
  finishedAt: string | null;
  score: HalfStarScore | null;
  note: string | null;
  append: DiaryAppendItem | null;
}

export type Move =
  | "save"
  | "open-release"
  | "apply"
  | "confirm-rating"
  | "set-diary"
  | "open-diary"
  | "last-page"
  | "add-date"
  | "add-release"
  | "confirm-diary";

export interface MoveState {
  context: PageContext | null;
  diaryListUrl: string;
  appliedUrl: string | null;
  acceptedUrl: string | null;
  prepared: boolean;
}

function isDiaryRelease(releaseYear: number | null, releaseType: ReleaseType): boolean {
  return releaseYear === DIARY_YEAR && releaseType !== "other";
}

function fromAlbum(
  album: AlbumRecord,
  item: PendingAlbumItem | RymSyncItem,
  step: QueueStep,
  listed: boolean,
): QueueItem {
  const listen = item.latestListen;
  return {
    key: `album-${album.id}`,
    albumId: album.id,
    step,
    listed,
    forDiary:
      isDiaryRelease(album.releaseYear, album.releaseType) &&
      listen !== null &&
      listen.diaryAppendedAt === null,
    artist: album.artist,
    title: album.title,
    releaseYear: album.releaseYear,
    releaseType: album.releaseType,
    coverUrl: album.coverUrl,
    rymUrl: album.rymUrl,
    rymReleaseId: album.rymReleaseId,
    tracksHeard: listen?.tracksScrobbled ?? null,
    trackCount: album.trackCount,
    finishedAt: listen?.completedAt ?? null,
    score: item.rating.scoreHalfStars,
    note: item.rating.note,
    append: null,
  };
}

function fromAppend(item: DiaryAppendItem, key: string): QueueItem {
  return {
    key,
    albumId: item.albumId,
    step: "diary",
    listed: false,
    forDiary: true,
    artist: item.artist,
    title: item.title,
    releaseYear: item.releaseYear,
    releaseType: item.releaseType,
    coverUrl: item.coverUrl,
    rymUrl: item.rymUrl,
    rymReleaseId: item.rymReleaseId,
    tracksHeard: null,
    trackCount: null,
    finishedAt: item.completedAt,
    score: item.scoreHalfStars,
    note: item.note,
    append: item,
  };
}

function oldestFirst(a: QueueItem, b: QueueItem): number {
  const time = (item: QueueItem) =>
    item.finishedAt ? Date.parse(item.finishedAt) : Number.MAX_SAFE_INTEGER;
  return time(a) - time(b);
}

export function buildQueue(
  pending: PendingAlbumItem[],
  sync: RymSyncItem[],
  groups: DiaryAppendGroup[],
): QueueItem[] {
  const items = [
    ...pending.map((item) => fromAlbum(item.album, item, "rate", false)),
    ...sync.map((item) => fromAlbum(item.album, item, "rym", false)),
  ];
  const taken = new Set(items.map((item) => item.key));
  const appends = groups
    .flatMap((group) => group.items)
    .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
  for (const append of appends) {
    const albumKey = `album-${append.albumId}`;
    const key = taken.has(albumKey) ? `listen-${append.listenId}` : albumKey;
    taken.add(key);
    items.push(fromAppend(append, key));
  }
  return items.sort(oldestFirst);
}

export function buildListenList(relisten: PendingAlbumItem[]): QueueItem[] {
  return relisten.map((item) => fromAlbum(item.album, item, "rate", true));
}

export function matchesRelease(item: QueueItem, release: ReleaseContext): boolean {
  if (item.rymReleaseId && release.rymReleaseId) return item.rymReleaseId === release.rymReleaseId;
  if (
    item.rymUrl &&
    normalizeRymReleaseUrl(item.rymUrl) === normalizeRymReleaseUrl(release.rymUrl)
  ) {
    return true;
  }
  if (release.artist) {
    return (
      normalizeAlbumKey(item.artist, item.title) ===
      normalizeAlbumKey(release.artist, release.title)
    );
  }
  return (
    normalizeTextToken(stripEditionNoise(item.title)) ===
    normalizeTextToken(stripEditionNoise(release.title))
  );
}

export function isDiaryList(
  context: PageContext | null,
  diaryListUrl: string,
): context is DiaryContext {
  if (context?.kind !== "diary" || !diaryListUrl) return false;
  const identity = (url: string) =>
    new URL(url).pathname.split("/").filter(Boolean).slice(0, 3).join("/");
  return identity(context.url) === identity(diaryListUrl);
}

export function goesToDiary(item: QueueItem, context: PageContext | null): boolean {
  if (item.forDiary) return true;
  return (
    item.releaseYear === null &&
    item.finishedAt !== null &&
    context?.kind === "release" &&
    matchesRelease(item, context) &&
    isDiaryRelease(context.releaseYear, context.releaseType)
  );
}

export function nextMove(item: QueueItem, state: MoveState): Move {
  const { context } = state;
  if (item.step === "rate") return "save";
  if (item.step === "rym") {
    if (context?.kind !== "release") return "open-release";
    if (!matchesRelease(item, context) && state.acceptedUrl !== context.rymUrl) {
      return "open-release";
    }
    return state.appliedUrl === context.rymUrl ? "confirm-rating" : "apply";
  }
  if (state.prepared) return "confirm-diary";
  if (!state.diaryListUrl) return "set-diary";
  if (!isDiaryList(context, state.diaryListUrl)) return "open-diary";
  if (!context.isLastPage) return "last-page";
  const label = item.append?.diaryDateLabel;
  return label && needsDateDivider(context.lastDateLabel, label) ? "add-date" : "add-release";
}

export function finishedLabel(iso: string, now = new Date()): string {
  const finished = new Date(iso);
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(finished)) / 86_400_000);
  if (days <= 0) {
    const clock = finished.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return `at ${clock}`;
  }
  if (days === 1) return "yesterday";
  if (days < 7) return finished.toLocaleDateString("en-GB", { weekday: "long" });
  return formatDiaryDate(finished);
}

export function heardLabel(item: QueueItem, now = new Date()): string {
  if (item.listed) return item.finishedAt ? "On your list to hear again" : "On your list to hear";
  if (!item.finishedAt) return "Ready to rate";
  const when = finishedLabel(item.finishedAt, now);
  if (item.tracksHeard === null) return `Finished ${when}`;
  const tracks =
    item.trackCount === null
      ? `${item.tracksHeard} tracks`
      : `${Math.min(item.tracksHeard, item.trackCount)} of ${item.trackCount} tracks`;
  return `${tracks}, finished ${when}`;
}

export function todayKey(now = new Date()): string {
  return formatLocalIsoDate(now);
}
