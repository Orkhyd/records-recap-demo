import type { HalfStarScore } from "./ratings.ts";

export type ReleaseType = "album" | "ep" | "mixtape" | "other";

export type RatingStatus = "pending" | "rated" | "skipped" | "synced";

export interface AlbumRecord {
  id: number;
  artist: string;
  title: string;
  normalizedKey: string;
  releaseYear: number | null;
  releaseType: ReleaseType;
  trackCount: number | null;
  coverUrl: string | null;
  mbid: string | null;
  rymUrl: string | null;
  rymReleaseId: string | null;
  createdAt: string;
}

export interface ListenRecord {
  id: number;
  albumId: number;
  startedAt: string;
  completedAt: string;
  tracksScrobbled: number;
  completionRatio: number;
  diaryAppendedAt: string | null;
}

export interface RatingRecord {
  id: number;
  albumId: number;
  scoreHalfStars: HalfStarScore | null;
  note: string | null;
  status: RatingStatus;
  ratedAt: string | null;
  syncedAt: string | null;
  snoozedUntil: string | null;
  updatedAt: string;
}

export interface PendingAlbumItem {
  album: AlbumRecord;
  rating: RatingRecord;
  latestListen: ListenRecord | null;
}

export interface RymSyncItem {
  album: AlbumRecord;
  rating: RatingRecord & { scoreHalfStars: HalfStarScore };
  latestListen: ListenRecord | null;
}

export interface DiaryAppendItem {
  listenId: number;
  albumId: number;
  artist: string;
  title: string;
  releaseYear: number | null;
  releaseType: ReleaseType;
  coverUrl: string | null;
  rymUrl: string | null;
  rymReleaseId: string | null;
  completedAt: string;
  dateIso: string;
  diaryDateLabel: string;
  scoreHalfStars: HalfStarScore | null;
  note: string | null;
}

export interface DiaryAppendGroup {
  dateIso: string;
  diaryDateLabel: string;
  items: DiaryAppendItem[];
}

export interface RateAlbumPayload {
  scoreHalfStars: HalfStarScore;
  note?: string | null;
}

export interface SkipAlbumPayload {
  mode: "snooze" | "ignore";
}

export interface MarkRymSyncedPayload {
  rymUrl: string;
  rymReleaseId?: string | null;
  releaseYear?: number | null;
  releaseType?: ReleaseType;
  queueDiaryAppend?: boolean;
}

export interface MarkDiaryAppendedPayload {
  diaryDateLabel: string;
}

export interface QueueCountsResponse {
  pendingCount: number;
  relistenCount: number;
  rymSyncCount: number;
  diaryAppendCount: number;
}

export interface StatsSummary {
  totalAlbums: number;
  totalListens: number;
  pendingCount: number;
  relistenCount: number;
  ratedUnsyncedCount: number;
  syncedCount: number;
  diaryPendingCount: number;
  averageHalfStars: number | null;
  distribution: Record<HalfStarScore, number>;
}

export interface HealthResponse {
  ok: true;
}

export interface StatusResponse {
  ok: true;
  lastPolledAt: string | null;
  telegramEnabled: boolean;
  counts: QueueCountsResponse;
}

export interface KnownAlbumEntry {
  artist: string;
  title: string;
  rymUrl?: string | null;
  rymReleaseId?: string | null;
  releaseYear?: number | null;
  releaseType?: ReleaseType;
  alreadyInDiary?: boolean;
  scoreHalfStars?: HalfStarScore | null;
}

export interface ImportRelistenResponse {
  added: number;
  alreadyQueued: number;
  alreadyHandled: number;
}

export interface AddListenAlbumPayload {
  artist: string;
  title: string;
  rymUrl?: string | null;
  rymReleaseId?: string | null;
  releaseYear?: number | null;
  releaseType?: ReleaseType;
}

export interface AddListenAlbumResponse {
  outcome: "added" | "alreadyQueued" | "alreadyRated";
  item: PendingAlbumItem | null;
}

export const TOP_CHART_SIZE = 100;

export type ChartKey = "all-time" | `${number}`;

export function isChartKey(value: unknown): value is ChartKey {
  return value === "all-time" || (typeof value === "string" && /^(?:19|20)\d{2}$/.test(value));
}

export interface ChartAlbumEntry {
  position: number;
  artist: string;
  title: string;
  rymUrl: string;
  rymReleaseId: string | null;
  releaseYear: number | null;
  releaseType: ReleaseType;
  coverUrl: string | null;
  spotifyUrl: string | null;
  rated: boolean;
}

export interface ImportChartPayload {
  chart: ChartKey;
  albums: ChartAlbumEntry[];
}

export interface ImportChartResponse {
  stored: number;
  rated: number;
}

export interface ImportKnownAlbumsPayload {
  albums: KnownAlbumEntry[];
}

export interface ImportKnownAlbumsResponse {
  imported: number;
  updated: number;
  clearedPending: number;
}
