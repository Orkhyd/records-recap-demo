import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  type AddListenAlbumPayload,
  type AddListenAlbumResponse,
  type AlbumRecord,
  type ChartAlbumEntry,
  type ChartKey,
  type DiaryAppendGroup,
  type DiaryAppendItem,
  formatDiaryDate,
  formatLocalIsoDate,
  HALF_STAR_SCORES,
  type HalfStarScore,
  type ImportChartResponse,
  type ImportKnownAlbumsResponse,
  type ImportRelistenResponse,
  isHalfStarScore,
  type KnownAlbumEntry,
  type ListenRecord,
  type MarkRymSyncedPayload,
  normalizeAlbumKey,
  normalizeTextToken,
  type PendingAlbumItem,
  type QueueCountsResponse,
  type RatingRecord,
  type ReleaseType,
  type RymSyncItem,
  type StatsSummary,
  stripEditionNoise,
} from "@records-recap/shared";
import { type CsvCell, stringifyCsv } from "../csv.ts";
import {
  type AlbumRow,
  type ChartAlbum,
  type ChartRow,
  type ListenRow,
  type RatingRow,
  type ScrobbleRow,
  toAlbum,
  toChartAlbum,
  toListen,
  toRating,
} from "./rows.ts";

export const DEFAULT_SNOOZE_MS = 20 * 60 * 60 * 1000;

export interface UpsertAlbumInput {
  artist: string;
  title: string;
  releaseYear?: number | null;
  releaseType?: ReleaseType;
  trackCount?: number | null;
  durationSec?: number | null;
  coverUrl?: string | null;
  mbid?: string | null;
  rymUrl?: string | null;
  rymReleaseId?: string | null;
}

export interface RecordListenInput {
  albumId: number;
  startedAt: string;
  completedAt: string;
  tracksScrobbled: number;
  completionRatio: number;
}

export interface NewScrobble {
  artist: string;
  album: string;
  track: string;
  playedAt: number;
  coverUrl: string | null;
  releaseUrl?: string | null;
}

export interface StoredScrobble {
  id: number;
  artist: string;
  album: string;
  track: string;
  albumKey: string;
  playedAt: number;
  coverUrl: string | null;
  releaseUrl: string | null;
}

export interface ImportedRating {
  artist: string;
  title: string;
  releaseYear: number | null;
  scoreHalfStars: HalfStarScore;
}

export interface ExportEntry {
  album: AlbumRecord;
  rating: RatingRecord | null;
  listens: ListenRecord[];
}

export interface ExportPayload {
  exportedAt: string;
  entries: ExportEntry[];
}

const STATE_IGNORED_PREFIX = "ignored_album_";
const STATE_LAST_DIARY_LABEL = "last_diary_date_label";

function cleanNote(note: string | null | undefined): string | null {
  if (typeof note !== "string") {
    return null;
  }
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export class Repository {
  constructor(
    private readonly db: Database,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private getRow<T>(sql: string, ...params: SQLQueryBindings[]): T | null {
    return (this.db.query(sql).get(...params) as T | null | undefined) ?? null;
  }

  private allRows<T>(sql: string, ...params: SQLQueryBindings[]): T[] {
    return this.db.query(sql).all(...params) as T[];
  }

  private exec(sql: string, ...params: SQLQueryBindings[]): { changes: number; lastId: number } {
    const result = this.db.query(sql).run(...params);
    return { changes: result.changes, lastId: Number(result.lastInsertRowid) };
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  getState(key: string): string | null {
    return (
      this.getRow<{ value: string }>("SELECT value FROM sync_state WHERE key = ?", key)?.value ??
      null
    );
  }

  pruneNumberedState(prefix: string, keep: number): number {
    return this.exec(
      `DELETE FROM sync_state WHERE substr(key, 1, length(?1)) = ?1 AND key NOT IN (
         SELECT key FROM sync_state WHERE substr(key, 1, length(?1)) = ?1
         ORDER BY CAST(substr(key, length(?1) + 1) AS INTEGER) DESC LIMIT ?2)`,
      prefix,
      keep,
    ).changes;
  }

  deleteState(key: string): void {
    this.exec("DELETE FROM sync_state WHERE key = ?", key);
  }

  setState(key: string, value: string): void {
    this.exec(
      "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  getAlbum(id: number): AlbumRecord | null {
    const row = this.getRow<AlbumRow>("SELECT * FROM albums WHERE id = ?", id);
    return row ? toAlbum(row) : null;
  }

  findAlbumByKey(normalizedKey: string): AlbumRecord | null {
    const row = this.getRow<AlbumRow>(
      "SELECT * FROM albums WHERE normalized_key = ?",
      normalizedKey,
    );
    return row ? toAlbum(row) : null;
  }

  findAlbum(artist: string, title: string): AlbumRecord | null {
    const row = this.findMatchingAlbumRow(artist, title);
    return row ? toAlbum(row) : null;
  }

  getAlbumDurationSec(id: number): number | null {
    return (
      this.getRow<{ duration_sec: number | null }>(
        "SELECT duration_sec FROM albums WHERE id = ?",
        id,
      )?.duration_sec ?? null
    );
  }

  private findMatchingAlbumRow(artist: string, title: string): AlbumRow | null {
    const normalizedKey = normalizeAlbumKey(artist, title);
    const exact = this.getRow<AlbumRow>(
      "SELECT * FROM albums WHERE normalized_key = ?",
      normalizedKey,
    );
    if (exact) {
      return exact;
    }
    const normalizedTitle = normalizeTextToken(stripEditionNoise(title));
    if (!normalizedTitle) {
      return null;
    }
    const candidates = this.allRows<AlbumRow>(
      "SELECT * FROM albums WHERE normalized_key LIKE ?",
      `%::${normalizedTitle}`,
    );
    const incomingParts = new Set(
      artist
        .split(/\s*(?:\/|&|,|\bx\b|\band\b)\s*/i)
        .map((part) => normalizeTextToken(part))
        .filter(Boolean),
    );
    const incomingWhole = normalizeTextToken(artist);
    for (const row of candidates) {
      const existingParts = new Set(
        row.artist
          .split(/\s*(?:\/|&|,|\bx\b|\band\b)\s*/i)
          .map((part) => normalizeTextToken(part))
          .filter(Boolean),
      );
      const existingWhole = normalizeTextToken(row.artist);
      if (existingParts.has(incomingWhole) || incomingParts.has(existingWhole)) {
        return row;
      }
    }
    return null;
  }

  upsertAlbum(input: UpsertAlbumInput): AlbumRecord {
    const normalizedKey = normalizeAlbumKey(input.artist, input.title);
    const existing = this.findMatchingAlbumRow(input.artist, input.title);
    if (!existing) {
      const title = stripEditionNoise(input.title) || input.title.trim();
      const { lastId } = this.exec(
        `INSERT INTO albums
          (artist, title, normalized_key, release_year, release_type, track_count, duration_sec, cover_url, mbid, rym_url, rym_release_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.artist.trim(),
        title,
        normalizedKey,
        input.releaseYear ?? null,
        input.releaseType ?? "album",
        input.trackCount ?? null,
        input.durationSec ?? null,
        input.coverUrl ?? null,
        input.mbid ?? null,
        input.rymUrl ?? null,
        input.rymReleaseId ?? null,
        this.nowIso(),
      );
      const created = this.getAlbum(lastId);
      if (!created) {
        throw new Error("Album insertion failed");
      }
      return created;
    }
    this.exec(
      `UPDATE albums SET
         release_year = COALESCE(?, release_year),
         release_type = COALESCE(?, release_type),
         track_count = COALESCE(?, track_count),
         duration_sec = COALESCE(?, duration_sec),
         cover_url = COALESCE(?, cover_url),
         mbid = COALESCE(?, mbid),
         rym_url = COALESCE(?, rym_url),
         rym_release_id = COALESCE(?, rym_release_id)
       WHERE id = ?`,
      input.releaseYear ?? null,
      input.releaseType ?? null,
      input.trackCount ?? null,
      input.durationSec ?? null,
      input.coverUrl ?? null,
      input.mbid ?? null,
      input.rymUrl ?? null,
      input.rymReleaseId ?? null,
      existing.id,
    );
    const updated = this.getAlbum(existing.id);
    if (!updated) {
      throw new Error("Album update failed");
    }
    return updated;
  }

  recordListen(input: RecordListenInput): ListenRecord {
    const { lastId } = this.exec(
      `INSERT INTO listens (album_id, started_at, completed_at, tracks_scrobbled, completion_ratio)
       VALUES (?, ?, ?, ?, ?)`,
      input.albumId,
      input.startedAt,
      input.completedAt,
      input.tracksScrobbled,
      input.completionRatio,
    );
    const listen = this.getListen(lastId);
    if (!listen) {
      throw new Error("Listen insertion failed");
    }
    return listen;
  }

  getListen(id: number): ListenRecord | null {
    const row = this.getRow<ListenRow>("SELECT * FROM listens WHERE id = ?", id);
    return row ? toListen(row) : null;
  }

  getLatestListen(albumId: number): ListenRecord | null {
    const row = this.getRow<ListenRow>(
      "SELECT * FROM listens WHERE album_id = ? ORDER BY completed_at DESC, id DESC LIMIT 1",
      albumId,
    );
    return row ? toListen(row) : null;
  }

  listListens(albumId: number): ListenRecord[] {
    return this.allRows<ListenRow>(
      "SELECT * FROM listens WHERE album_id = ? ORDER BY completed_at ASC, id ASC",
      albumId,
    ).map(toListen);
  }

  getRating(albumId: number): RatingRecord | null {
    const row = this.getRow<RatingRow>("SELECT * FROM ratings WHERE album_id = ?", albumId);
    return row ? toRating(row) : null;
  }

  ensureRating(albumId: number): RatingRecord {
    this.exec(
      "INSERT OR IGNORE INTO ratings (album_id, status, updated_at) VALUES (?, 'pending', ?)",
      albumId,
      this.nowIso(),
    );
    const rating = this.getRating(albumId);
    if (!rating) {
      throw new Error("Rating creation failed");
    }
    return rating;
  }

  rateAlbum(albumId: number, score: number, note?: string | null): RymSyncItem | null {
    if (!isHalfStarScore(score)) {
      throw new RangeError("scoreHalfStars must be an integer between 1 and 10");
    }
    const album = this.getAlbum(albumId);
    if (!album) {
      return null;
    }
    const existing = this.ensureRating(albumId);
    const now = this.nowIso();
    const nextNote = note === undefined ? existing.note : cleanNote(note);
    this.exec(
      `UPDATE ratings SET score_half_stars = ?, note = ?, status = 'rated', rated_at = ?,
         synced_at = NULL, snoozed_until = NULL, updated_at = ?
       WHERE album_id = ?`,
      score,
      nextNote,
      now,
      now,
      albumId,
    );
    return this.getRymSyncItem(albumId);
  }

  snoozeAlbum(albumId: number, snoozeMs: number = DEFAULT_SNOOZE_MS): boolean {
    const rating = this.getRating(albumId);
    if (rating?.status !== "pending") {
      return false;
    }
    const now = this.clock();
    this.exec(
      "UPDATE ratings SET snoozed_until = ?, updated_at = ? WHERE album_id = ?",
      new Date(now.getTime() + snoozeMs).toISOString(),
      now.toISOString(),
      albumId,
    );
    return true;
  }

  ignoreAlbum(albumId: number): boolean {
    const rating = this.getRating(albumId);
    if (rating?.status !== "pending") {
      return false;
    }
    this.exec(
      "UPDATE ratings SET status = 'skipped', snoozed_until = NULL, updated_at = ? WHERE album_id = ?",
      this.nowIso(),
      albumId,
    );
    this.setState(`${STATE_IGNORED_PREFIX}${albumId}`, "1");
    return true;
  }

  markSynced(
    albumId: number,
    payload: MarkRymSyncedPayload,
    diaryTargetYear: number,
  ): { queuedForDiary: boolean } | null {
    return this.transaction(() => {
      const album = this.getAlbum(albumId);
      const rating = this.getRating(albumId);
      if (
        !album ||
        !rating ||
        rating.scoreHalfStars === null ||
        (rating.status !== "rated" && rating.status !== "synced")
      ) {
        return null;
      }
      const now = this.nowIso();
      const releaseYear = payload.releaseYear ?? album.releaseYear;
      const releaseType = payload.releaseType ?? album.releaseType;
      this.exec(
        `UPDATE albums SET rym_url = ?, rym_release_id = COALESCE(?, rym_release_id),
           release_year = COALESCE(?, release_year), release_type = ?
         WHERE id = ?`,
        payload.rymUrl,
        payload.rymReleaseId ?? null,
        payload.releaseYear ?? null,
        releaseType,
        albumId,
      );
      this.exec(
        "UPDATE ratings SET status = 'synced', synced_at = ?, snoozed_until = NULL, updated_at = ? WHERE album_id = ?",
        now,
        now,
        albumId,
      );
      const eligible =
        payload.queueDiaryAppend !== undefined
          ? payload.queueDiaryAppend
          : releaseYear === diaryTargetYear && releaseType !== "other";
      if (!eligible) {
        return { queuedForDiary: false };
      }
      const listen = this.getRow<ListenRow>(
        `SELECT * FROM listens WHERE album_id = ? AND diary_appended_at IS NULL
         ORDER BY completed_at DESC, id DESC LIMIT 1`,
        albumId,
      );
      if (!listen) {
        return { queuedForDiary: false };
      }
      this.exec("UPDATE listens SET diary_queued = 1 WHERE id = ?", listen.id);
      return { queuedForDiary: true };
    });
  }

  markDiaryAppended(listenId: number, diaryDateLabel: string): boolean {
    return this.transaction(() => {
      const { changes } = this.exec(
        "UPDATE listens SET diary_appended_at = ? WHERE id = ? AND diary_appended_at IS NULL",
        this.nowIso(),
        listenId,
      );
      if (changes === 0) {
        return false;
      }
      const label = diaryDateLabel.trim();
      if (label) {
        this.setState(STATE_LAST_DIARY_LABEL, label);
      }
      return true;
    });
  }

  getLastDiaryDateLabel(): string | null {
    return this.getState(STATE_LAST_DIARY_LABEL);
  }

  importSyncedRating(input: ImportedRating): boolean {
    return this.transaction(() => {
      const album = this.upsertAlbum({
        artist: input.artist,
        title: input.title,
        releaseYear: input.releaseYear,
      });
      const existing = this.getRating(album.id);
      if (existing && (existing.status === "rated" || existing.status === "synced")) {
        return false;
      }
      this.ensureRating(album.id);
      const now = this.nowIso();
      this.exec(
        `UPDATE ratings SET score_half_stars = ?, status = 'synced', rated_at = ?, synced_at = ?,
           snoozed_until = NULL, updated_at = ?
         WHERE album_id = ?`,
        input.scoreHalfStars,
        now,
        now,
        now,
        album.id,
      );
      return true;
    });
  }

  importKnownAlbums(entries: KnownAlbumEntry[]): ImportKnownAlbumsResponse {
    return this.transaction(() => {
      let imported = 0;
      let updated = 0;
      let clearedPending = 0;
      const now = this.nowIso();

      for (const entry of entries) {
        const artist = entry.artist.trim();
        const title = entry.title.trim();
        if (!artist || !title) {
          continue;
        }
        const existed = this.findMatchingAlbumRow(artist, title) !== null;
        const album = this.upsertAlbum({
          artist,
          title,
          releaseYear: entry.releaseYear ?? null,
          releaseType: entry.releaseType,
          rymUrl: entry.rymUrl ?? null,
          rymReleaseId: entry.rymReleaseId ?? null,
        });
        if (existed) {
          updated += 1;
        } else {
          imported += 1;
        }

        if (entry.alreadyInDiary) {
          this.exec(
            `UPDATE listens
             SET diary_queued = 0, diary_appended_at = COALESCE(diary_appended_at, ?)
             WHERE album_id = ?`,
            now,
            album.id,
          );
        }

        const existingRating = this.getRating(album.id);
        const hasScore = isHalfStarScore(entry.scoreHalfStars);
        if (!existingRating) {
          this.ensureRating(album.id);
          if (hasScore) {
            this.exec(
              `UPDATE ratings
               SET score_half_stars = ?, status = 'synced', rated_at = ?, synced_at = ?,
                   snoozed_until = NULL, updated_at = ?
               WHERE album_id = ?`,
              entry.scoreHalfStars as HalfStarScore,
              now,
              now,
              now,
              album.id,
            );
          } else {
            this.exec(
              `UPDATE ratings
               SET status = 'skipped', snoozed_until = NULL, updated_at = ?
               WHERE album_id = ?`,
              now,
              album.id,
            );
          }
          continue;
        }

        if (existingRating.status === "pending") {
          if (!hasScore && existingRating.snoozedUntil !== null) {
            continue;
          }
          clearedPending += 1;
          if (hasScore) {
            this.exec(
              `UPDATE ratings
               SET score_half_stars = ?, status = 'synced', rated_at = ?, synced_at = ?,
                   snoozed_until = NULL, updated_at = ?
               WHERE album_id = ?`,
              entry.scoreHalfStars as HalfStarScore,
              now,
              now,
              now,
              album.id,
            );
          } else {
            this.exec(
              `UPDATE ratings
               SET status = 'skipped', snoozed_until = NULL, updated_at = ?
               WHERE album_id = ?`,
              now,
              album.id,
            );
          }
        } else if (existingRating.status === "skipped" && hasScore) {
          this.exec(
            `UPDATE ratings
             SET score_half_stars = ?, status = 'synced', rated_at = ?, synced_at = ?,
                 snoozed_until = NULL, updated_at = ?
             WHERE album_id = ?`,
            entry.scoreHalfStars as HalfStarScore,
            now,
            now,
            now,
            album.id,
          );
        }
      }

      return { imported, updated, clearedPending };
    });
  }

  private buildPendingItem(row: RatingRow): PendingAlbumItem | null {
    const album = this.getAlbum(row.album_id);
    if (!album) {
      return null;
    }
    return { album, rating: toRating(row), latestListen: this.getLatestListen(album.id) };
  }

  getPendingItem(albumId: number): PendingAlbumItem | null {
    const row = this.getRow<RatingRow>("SELECT * FROM ratings WHERE album_id = ?", albumId);
    return row ? this.buildPendingItem(row) : null;
  }

  listPending(): PendingAlbumItem[] {
    const rows = this.allRows<RatingRow>(
      "SELECT * FROM ratings WHERE status = 'pending' AND snoozed_until IS NULL ORDER BY id ASC",
    );
    return rows.flatMap((row) => {
      const item = this.buildPendingItem(row);
      return item ? [item] : [];
    });
  }

  listBest(year: number, minScore: number): AlbumRecord[] {
    return this.allRows<AlbumRow>(
      `SELECT a.* FROM albums a JOIN ratings r ON r.album_id = a.id
       WHERE a.release_year = ? AND r.score_half_stars >= ? AND r.status IN ('rated', 'synced')
       ORDER BY r.score_half_stars DESC, r.rated_at DESC`,
      year,
      minScore,
    ).map(toAlbum);
  }

  listRelisten(dueAtMs?: number): PendingAlbumItem[] {
    const rows = this.allRows<RatingRow>(
      `SELECT * FROM ratings WHERE status = 'pending' AND snoozed_until IS NOT NULL
       AND (? IS NULL OR snoozed_until <= ?) ORDER BY snoozed_until ASC, id ASC`,
      ...(dueAtMs === undefined
        ? [null, null]
        : [new Date(dueAtMs).toISOString(), new Date(dueAtMs).toISOString()]),
    );
    return rows.flatMap((row) => {
      const item = this.buildPendingItem(row);
      return item ? [item] : [];
    });
  }

  isRelistenQueued(albumId: number): boolean {
    const rating = this.getRating(albumId);
    return rating?.status === "pending" && rating.snoozedUntil !== null;
  }

  finishRelisten(albumId: number): boolean {
    if (!this.isRelistenQueued(albumId)) {
      return false;
    }
    this.exec(
      "UPDATE ratings SET snoozed_until = NULL, updated_at = ? WHERE album_id = ?",
      this.nowIso(),
      albumId,
    );
    return true;
  }

  queueRelisten(
    artist: string,
    title: string,
  ): { albumId: number; outcome: keyof ImportRelistenResponse } {
    const album = this.upsertAlbum({ artist, title });
    const existing = this.getRating(album.id);
    if (existing && existing.status !== "pending") {
      return { albumId: album.id, outcome: "alreadyHandled" };
    }
    if (this.isRelistenQueued(album.id)) {
      return { albumId: album.id, outcome: "alreadyQueued" };
    }
    this.ensureRating(album.id);
    this.snoozeAlbum(album.id, 0);
    return { albumId: album.id, outcome: "added" };
  }

  addListenAlbum(input: AddListenAlbumPayload): AddListenAlbumResponse {
    return this.transaction(() => {
      const album = this.upsertAlbum({
        artist: input.artist,
        title: input.title,
        rymUrl: input.rymUrl ?? null,
        rymReleaseId: input.rymReleaseId ?? null,
        releaseYear: input.releaseYear ?? null,
        releaseType: input.releaseType,
      });
      const existing = this.getRating(album.id);
      if (existing && (existing.status === "rated" || existing.status === "synced")) {
        return { outcome: "alreadyRated", item: null };
      }
      if (this.isRelistenQueued(album.id)) {
        return { outcome: "alreadyQueued", item: this.getPendingItem(album.id) };
      }
      if (existing?.status === "skipped") {
        const now = this.nowIso();
        this.exec("DELETE FROM sync_state WHERE key = ?", `${STATE_IGNORED_PREFIX}${album.id}`);
        this.exec(
          "UPDATE ratings SET status = 'pending', snoozed_until = ?, updated_at = ? WHERE album_id = ?",
          now,
          now,
          album.id,
        );
        return { outcome: "added", item: this.getPendingItem(album.id) };
      }
      this.ensureRating(album.id);
      this.snoozeAlbum(album.id, 0);
      return { outcome: "added", item: this.getPendingItem(album.id) };
    });
  }

  removeRelisten(albumId: number): boolean {
    return this.transaction(() => {
      if (!this.isRelistenQueued(albumId)) {
        return false;
      }
      if (this.getLatestListen(albumId) === null) {
        this.exec("DELETE FROM ratings WHERE album_id = ?", albumId);
        this.exec(
          "DELETE FROM albums WHERE id = ? AND NOT EXISTS (SELECT 1 FROM listens WHERE album_id = ?)",
          albumId,
          albumId,
        );
        return true;
      }
      return this.ignoreAlbum(albumId);
    });
  }

  queueUnratedFromList(entries: KnownAlbumEntry[]): ImportRelistenResponse {
    return this.transaction(() => {
      const result: ImportRelistenResponse = { added: 0, alreadyQueued: 0, alreadyHandled: 0 };
      const scored = entries.filter((entry) => isHalfStarScore(entry.scoreHalfStars));
      this.importKnownAlbums(scored);
      result.alreadyHandled += scored.length;
      for (const entry of entries) {
        if (isHalfStarScore(entry.scoreHalfStars)) {
          continue;
        }
        if (entry.releaseType === "other") {
          result.alreadyHandled += 1;
          continue;
        }
        const album = this.upsertAlbum({
          artist: entry.artist,
          title: entry.title,
          releaseYear: entry.releaseYear,
          releaseType: entry.releaseType,
          rymUrl: entry.rymUrl,
          rymReleaseId: entry.rymReleaseId,
        });
        if (
          this.getRating(album.id)?.status === "skipped" &&
          this.getState(`${STATE_IGNORED_PREFIX}${album.id}`) === null
        ) {
          this.exec(
            "UPDATE ratings SET status = 'pending', snoozed_until = NULL, updated_at = ? WHERE album_id = ?",
            this.nowIso(),
            album.id,
          );
        }
        result[this.queueRelisten(entry.artist, entry.title).outcome] += 1;
      }
      return result;
    });
  }

  importChart(chart: ChartKey, entries: ChartAlbumEntry[]): ImportChartResponse {
    return this.transaction(() => {
      this.exec("UPDATE chart_albums SET position = NULL WHERE chart = ?", chart);
      for (const entry of entries) {
        this.exec(
          `INSERT INTO chart_albums
             (chart, rym_url, position, artist, title, release_year, release_type, rym_release_id, cover_url, spotify_url, rated, heard)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
             COALESCE((SELECT MAX(heard) FROM chart_albums WHERE rym_url = ?2), 0))
           ON CONFLICT(chart, rym_url) DO UPDATE SET
             position = excluded.position, artist = excluded.artist, title = excluded.title,
             release_year = excluded.release_year, release_type = excluded.release_type,
             rym_release_id = excluded.rym_release_id, cover_url = excluded.cover_url,
             spotify_url = excluded.spotify_url, rated = MAX(rated, excluded.rated)`,
          chart,
          entry.rymUrl,
          entry.position,
          entry.artist,
          entry.title,
          entry.releaseYear,
          entry.releaseType,
          entry.rymReleaseId,
          entry.coverUrl,
          entry.spotifyUrl,
          entry.rated ? 1 : 0,
        );
      }
      const stored = this.listChart(chart);
      return { stored: stored.length, rated: stored.filter((album) => album.rated).length };
    });
  }

  listChart(chart: ChartKey): ChartAlbum[] {
    return this.allRows<ChartRow>(
      "SELECT * FROM chart_albums WHERE chart = ? AND position IS NOT NULL ORDER BY position ASC",
      chart,
    ).map(toChartAlbum);
  }

  getChartAlbum(id: number): ChartAlbum | null {
    const row = this.getRow<ChartRow>("SELECT * FROM chart_albums WHERE id = ?", id);
    return row ? toChartAlbum(row) : null;
  }

  markChartHeard(id: number): void {
    this.exec(
      "UPDATE chart_albums SET heard = 1 WHERE rym_url = (SELECT rym_url FROM chart_albums WHERE id = ?)",
      id,
    );
  }

  markChartSuggested(id: number): void {
    this.exec("UPDATE chart_albums SET suggested_at = ? WHERE id = ?", this.nowIso(), id);
  }

  isAlbumHandled(album: Pick<ChartAlbumEntry, "artist" | "title" | "rymUrl">): boolean {
    const row =
      this.getRow<AlbumRow>("SELECT * FROM albums WHERE rym_url = ?", album.rymUrl) ??
      (normalizeTextToken(stripEditionNoise(album.title))
        ? this.findMatchingAlbumRow(album.artist, album.title)
        : null);
    if (!row) {
      return false;
    }
    const status = this.getRating(row.id)?.status ?? "pending";
    return status !== "pending" || this.getLatestListen(row.id) !== null;
  }

  listHiddenAlbums(): Set<string> {
    return new Set(
      this.allRows<{ album_key: string }>("SELECT album_key FROM hidden_albums").map(
        (row) => row.album_key,
      ),
    );
  }

  setAlbumHidden(albumKey: string, hidden: boolean): void {
    if (hidden) {
      this.exec(
        "INSERT OR IGNORE INTO hidden_albums (album_key, hidden_at) VALUES (?, ?)",
        albumKey,
        this.nowIso(),
      );
    } else {
      this.exec("DELETE FROM hidden_albums WHERE album_key = ?", albumKey);
    }
  }

  getLatestCompletion(): number | null {
    const latest = this.getRow<{ completed_at: string | null }>(
      "SELECT MAX(completed_at) AS completed_at FROM listens",
    )?.completed_at;
    return latest ? Date.parse(latest) : null;
  }

  listListenStarts(sinceMs: number): Date[] {
    return this.allRows<{ started_at: string }>(
      "SELECT started_at FROM listens WHERE started_at >= ?",
      new Date(sinceMs).toISOString(),
    ).map((row) => new Date(row.started_at));
  }

  private relistenCount(): number {
    return this.count(
      "SELECT COUNT(*) AS n FROM ratings WHERE status = 'pending' AND snoozed_until IS NOT NULL",
    );
  }

  getRymSyncItem(albumId: number): RymSyncItem | null {
    const album = this.getAlbum(albumId);
    const rating = this.getRating(albumId);
    if (!album || !rating || rating.scoreHalfStars === null) {
      return null;
    }
    return {
      album,
      rating: { ...rating, scoreHalfStars: rating.scoreHalfStars },
      latestListen: this.getLatestListen(albumId),
    };
  }

  listRymSyncQueue(): RymSyncItem[] {
    const rows = this.allRows<RatingRow>(
      "SELECT * FROM ratings WHERE status = 'rated' AND score_half_stars IS NOT NULL ORDER BY rated_at ASC, id ASC",
    );
    return rows.flatMap((row) => {
      const item = this.getRymSyncItem(row.album_id);
      return item ? [item] : [];
    });
  }

  getDiaryQueue(): { groups: DiaryAppendGroup[]; lastAppendedDateLabel: string | null } {
    const rows = this.allRows<
      AlbumRow & {
        listen_id: number;
        completed_at: string;
        score_half_stars: number | null;
        note: string | null;
      }
    >(
      `SELECT l.id AS listen_id, l.completed_at AS completed_at, a.id, a.artist, a.title,
              a.normalized_key, a.release_year, a.release_type, a.track_count, a.duration_sec,
              a.cover_url, a.mbid, a.rym_url, a.rym_release_id, a.created_at,
              r.score_half_stars AS score_half_stars, r.note AS note
       FROM listens l
       JOIN albums a ON a.id = l.album_id
       LEFT JOIN ratings r ON r.album_id = a.id
       WHERE l.diary_queued = 1 AND l.diary_appended_at IS NULL
       ORDER BY l.completed_at ASC, l.id ASC`,
    );
    const groups = new Map<string, DiaryAppendGroup>();
    for (const row of rows) {
      const completed = new Date(row.completed_at);
      const dateIso = formatLocalIsoDate(completed);
      const diaryDateLabel = formatDiaryDate(completed);
      const item: DiaryAppendItem = {
        listenId: row.listen_id,
        albumId: row.id,
        artist: row.artist,
        title: row.title,
        releaseYear: row.release_year,
        releaseType: row.release_type as ReleaseType,
        coverUrl: row.cover_url,
        rymUrl: row.rym_url,
        rymReleaseId: row.rym_release_id,
        completedAt: row.completed_at,
        dateIso,
        diaryDateLabel,
        scoreHalfStars: row.score_half_stars as HalfStarScore | null,
        note: row.note,
      };
      const group = groups.get(dateIso);
      if (group) {
        group.items.push(item);
      } else {
        groups.set(dateIso, { dateIso, diaryDateLabel, items: [item] });
      }
    }
    return {
      groups: [...groups.values()].sort((a, b) => a.dateIso.localeCompare(b.dateIso)),
      lastAppendedDateLabel: this.getLastDiaryDateLabel(),
    };
  }

  private count(sql: string, ...params: SQLQueryBindings[]): number {
    return this.getRow<{ n: number }>(sql, ...params)?.n ?? 0;
  }

  private diaryPendingCount(): number {
    return this.count(
      "SELECT COUNT(*) AS n FROM listens WHERE diary_queued = 1 AND diary_appended_at IS NULL",
    );
  }

  getCounts(): QueueCountsResponse {
    return {
      pendingCount: this.count(
        "SELECT COUNT(*) AS n FROM ratings WHERE status = 'pending' AND snoozed_until IS NULL",
      ),
      relistenCount: this.relistenCount(),
      rymSyncCount: this.count("SELECT COUNT(*) AS n FROM ratings WHERE status = 'rated'"),
      diaryAppendCount: this.diaryPendingCount(),
    };
  }

  getStats(): StatsSummary {
    const distribution = Object.fromEntries(HALF_STAR_SCORES.map((score) => [score, 0])) as Record<
      HalfStarScore,
      number
    >;
    const scoreRows = this.allRows<{ score_half_stars: number; n: number }>(
      `SELECT score_half_stars, COUNT(*) AS n FROM ratings
       WHERE score_half_stars IS NOT NULL AND status IN ('rated', 'synced')
       GROUP BY score_half_stars`,
    );
    let total = 0;
    let weighted = 0;
    for (const row of scoreRows) {
      if (isHalfStarScore(row.score_half_stars)) {
        distribution[row.score_half_stars] = row.n;
        total += row.n;
        weighted += row.score_half_stars * row.n;
      }
    }
    return {
      totalAlbums: this.count("SELECT COUNT(*) AS n FROM albums"),
      totalListens: this.count("SELECT COUNT(*) AS n FROM listens"),
      pendingCount: this.count(
        "SELECT COUNT(*) AS n FROM ratings WHERE status = 'pending' AND snoozed_until IS NULL",
      ),
      relistenCount: this.relistenCount(),
      ratedUnsyncedCount: this.count("SELECT COUNT(*) AS n FROM ratings WHERE status = 'rated'"),
      syncedCount: this.count("SELECT COUNT(*) AS n FROM ratings WHERE status = 'synced'"),
      diaryPendingCount: this.diaryPendingCount(),
      averageHalfStars: total > 0 ? Math.round((weighted / total) * 100) / 100 : null,
      distribution,
    };
  }

  exportAll(): ExportPayload {
    const albums = this.allRows<AlbumRow>("SELECT * FROM albums ORDER BY id ASC").map(toAlbum);
    return {
      exportedAt: this.nowIso(),
      entries: albums.map((album) => ({
        album,
        rating: this.getRating(album.id),
        listens: this.listListens(album.id),
      })),
    };
  }

  exportCsv(): string {
    const header: CsvCell[] = [
      "artist",
      "title",
      "release_year",
      "release_type",
      "status",
      "score_half_stars",
      "rym_stars",
      "note",
      "rated_at",
      "synced_at",
      "rym_url",
      "listens",
      "last_listened_at",
    ];
    const rows = this.exportAll().entries.map(({ album, rating, listens }): CsvCell[] => [
      album.artist,
      album.title,
      album.releaseYear,
      album.releaseType,
      rating?.status ?? null,
      rating?.scoreHalfStars ?? null,
      rating?.scoreHalfStars != null ? rating.scoreHalfStars / 2 : null,
      rating?.note ?? null,
      rating?.ratedAt ?? null,
      rating?.syncedAt ?? null,
      album.rymUrl,
      listens.length,
      listens.at(-1)?.completedAt ?? null,
    ]);
    return stringifyCsv([header, ...rows]);
  }

  insertScrobbles(scrobbles: NewScrobble[]): number {
    return this.transaction(() => {
      let inserted = 0;
      for (const scrobble of scrobbles) {
        const { changes } = this.exec(
          `INSERT OR IGNORE INTO scrobbles (artist, album, track, album_key, played_at, cover_url, release_url)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          scrobble.artist,
          scrobble.album,
          scrobble.track,
          normalizeAlbumKey(scrobble.artist, scrobble.album),
          scrobble.playedAt,
          scrobble.coverUrl,
          scrobble.releaseUrl ?? null,
        );
        inserted += changes;
      }
      return inserted;
    });
  }

  listUnresolvedScrobbles(sinceMs: number): StoredScrobble[] {
    return this.allRows<ScrobbleRow>(
      "SELECT * FROM scrobbles WHERE resolved = 0 AND played_at >= ? ORDER BY played_at ASC, id ASC",
      sinceMs,
    ).map((row) => ({
      id: row.id,
      artist: row.artist,
      album: row.album,
      track: row.track,
      albumKey: row.album_key,
      playedAt: row.played_at,
      coverUrl: row.cover_url,
      releaseUrl: row.release_url,
    }));
  }

  resolveScrobbles(ids: number[], listenId: number | null): void {
    this.transaction(() => {
      for (const id of ids) {
        this.exec("UPDATE scrobbles SET resolved = 1, listen_id = ? WHERE id = ?", listenId, id);
      }
    });
  }

  pruneScrobbles(olderThanMs: number): number {
    return this.exec("DELETE FROM scrobbles WHERE played_at < ?", olderThanMs).changes;
  }
}
