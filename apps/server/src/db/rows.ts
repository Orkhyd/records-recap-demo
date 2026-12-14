import type {
  AlbumRecord,
  ChartAlbumEntry,
  ChartKey,
  HalfStarScore,
  ListenRecord,
  RatingRecord,
  RatingStatus,
  ReleaseType,
} from "@records-recap/shared";

export interface AlbumRow {
  id: number;
  artist: string;
  title: string;
  normalized_key: string;
  release_year: number | null;
  release_type: string;
  track_count: number | null;
  duration_sec: number | null;
  cover_url: string | null;
  mbid: string | null;
  rym_url: string | null;
  rym_release_id: string | null;
  created_at: string;
}

export interface ListenRow {
  id: number;
  album_id: number;
  started_at: string;
  completed_at: string;
  tracks_scrobbled: number;
  completion_ratio: number;
  diary_queued: number;
  diary_appended_at: string | null;
}

export interface RatingRow {
  id: number;
  album_id: number;
  score_half_stars: number | null;
  note: string | null;
  status: string;
  rated_at: string | null;
  synced_at: string | null;
  snoozed_until: string | null;
  updated_at: string;
}

export interface ScrobbleRow {
  id: number;
  artist: string;
  album: string;
  track: string;
  album_key: string;
  played_at: number;
  cover_url: string | null;
  release_url: string | null;
}

export interface ChartRow {
  id: number;
  chart: string;
  rym_url: string;
  position: number;
  artist: string;
  title: string;
  release_year: number | null;
  release_type: string;
  rym_release_id: string | null;
  cover_url: string | null;
  spotify_url: string | null;
  rated: number;
  heard: number;
  suggested_at: string | null;
}

export interface ChartAlbum extends ChartAlbumEntry {
  id: number;
  chart: ChartKey;
  heard: boolean;
  suggestedAt: string | null;
}

export function toChartAlbum(row: ChartRow): ChartAlbum {
  return {
    id: row.id,
    chart: row.chart as ChartKey,
    position: row.position,
    artist: row.artist,
    title: row.title,
    rymUrl: row.rym_url,
    rymReleaseId: row.rym_release_id,
    releaseYear: row.release_year,
    releaseType: row.release_type as ReleaseType,
    coverUrl: row.cover_url,
    spotifyUrl: row.spotify_url,
    rated: row.rated === 1,
    heard: row.heard === 1,
    suggestedAt: row.suggested_at,
  };
}

export function toAlbum(row: AlbumRow): AlbumRecord {
  return {
    id: row.id,
    artist: row.artist,
    title: row.title,
    normalizedKey: row.normalized_key,
    releaseYear: row.release_year,
    releaseType: row.release_type as ReleaseType,
    trackCount: row.track_count,
    coverUrl: row.cover_url,
    mbid: row.mbid,
    rymUrl: row.rym_url,
    rymReleaseId: row.rym_release_id,
    createdAt: row.created_at,
  };
}

export function toListen(row: ListenRow): ListenRecord {
  return {
    id: row.id,
    albumId: row.album_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    tracksScrobbled: row.tracks_scrobbled,
    completionRatio: row.completion_ratio,
    diaryAppendedAt: row.diary_appended_at,
  };
}

export function toRating(row: RatingRow): RatingRecord {
  return {
    id: row.id,
    albumId: row.album_id,
    scoreHalfStars: row.score_half_stars as HalfStarScore | null,
    note: row.note,
    status: row.status as RatingStatus,
    ratedAt: row.rated_at,
    syncedAt: row.synced_at,
    snoozedUntil: row.snoozed_until,
    updatedAt: row.updated_at,
  };
}
