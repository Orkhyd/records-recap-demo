import type { Database } from "bun:sqlite";

export type AcquisitionState =
  | "queued"
  | "choosing"
  | "matched"
  | "adding"
  | "copying"
  | "waiting"
  | "owned"
  | "failed";

export interface ReleaseGroup {
  id: string;
  artist: string;
  title: string;
  year: number | null;
  type: string | null;
}

export interface Acquisition {
  id: number;
  albumId: number;
  artist: string;
  title: string;
  releaseYear: number | null;
  mbid: string | null;
  reason: "rated" | "asked" | "chart";
  state: AcquisitionState;
  choices: ReleaseGroup[];
  releaseGroupId: string | null;
  lidarrAlbumId: number | null;
  folder: string | null;
  copySource: string | null;
  completeAt: number | null;
  attempts: number;
  error: string | null;
  dueAt: number;
  stateSince: number;
}

const LIBRARY_STATES: Record<AcquisitionState, string> = {
  queued: "looking it up",
  choosing: "waiting for your choice",
  matched: "asking Lidarr",
  adding: "asking Lidarr",
  copying: "downloading a first copy",
  waiting: "waiting for the FLAC",
  owned: "in your library",
  failed: "failed",
};

export function describeLibraryItem(item: Acquisition): string {
  const playable = item.state === "waiting" && item.copySource ? "playable, " : "";
  return `${playable}${LIBRARY_STATES[item.state]}`;
}

interface Row {
  id: number;
  album_id: number;
  artist: string;
  title: string;
  release_year: number | null;
  mbid: string | null;
  reason: string;
  state: string;
  choices: string;
  release_group_id: string | null;
  lidarr_album_id: number | null;
  folder: string | null;
  copy_source: string | null;
  complete_at: number | null;
  attempts: number;
  error: string | null;
  due_at: number;
  state_since: number;
}

export type AcquisitionPatch = Partial<
  Pick<
    Acquisition,
    | "choices"
    | "releaseGroupId"
    | "lidarrAlbumId"
    | "folder"
    | "copySource"
    | "completeAt"
    | "attempts"
    | "error"
    | "dueAt"
  >
>;

const SELECT = `SELECT q.*, a.artist, a.title, a.release_year, a.mbid
  FROM acquisitions q JOIN albums a ON a.id = q.album_id`;

const COLUMNS: Record<keyof AcquisitionPatch, string> = {
  choices: "choices",
  releaseGroupId: "release_group_id",
  lidarrAlbumId: "lidarr_album_id",
  folder: "folder",
  copySource: "copy_source",
  completeAt: "complete_at",
  attempts: "attempts",
  error: "error",
  dueAt: "due_at",
};

function toAcquisition(row: Row): Acquisition {
  return {
    id: row.id,
    albumId: row.album_id,
    artist: row.artist,
    title: row.title,
    releaseYear: row.release_year,
    mbid: row.mbid,
    reason: row.reason as Acquisition["reason"],
    state: row.state as AcquisitionState,
    choices: JSON.parse(row.choices) as ReleaseGroup[],
    releaseGroupId: row.release_group_id,
    lidarrAlbumId: row.lidarr_album_id,
    folder: row.folder,
    copySource: row.copy_source,
    completeAt: row.complete_at,
    attempts: row.attempts,
    error: row.error,
    dueAt: row.due_at,
    stateSince: row.state_since,
  };
}

export class AcquisitionStore {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  get(id: number): Acquisition | null {
    const row = this.db.query<Row, [number]>(`${SELECT} WHERE q.id = ?`).get(id);
    return row ? toAcquisition(row) : null;
  }

  forAlbum(albumId: number): Acquisition | null {
    const row = this.db.query<Row, [number]>(`${SELECT} WHERE q.album_id = ?`).get(albumId);
    return row ? toAcquisition(row) : null;
  }

  request(albumId: number, reason: Acquisition["reason"]): Acquisition {
    const now = this.now();
    this.db
      .query(
        `INSERT INTO acquisitions (album_id, reason, state, state_since, requested_at)
         VALUES (?, ?, 'queued', ?, ?)
         ON CONFLICT (album_id) DO UPDATE SET state = 'queued', reason = excluded.reason,
           state_since = excluded.state_since, due_at = 0, attempts = 0, error = NULL, choices = '[]'
         WHERE acquisitions.state IN ('failed', 'choosing')`,
      )
      .run(albumId, reason, now, now);
    const saved = this.forAlbum(albumId);
    if (!saved) {
      throw new Error("Could not save the request");
    }
    return saved;
  }

  move(id: number, state: AcquisitionState, patch: AcquisitionPatch = {}): void {
    this.update(id, { attempts: 0, dueAt: 0, error: null, ...patch });
    this.db
      .query("UPDATE acquisitions SET state = ?, state_since = ? WHERE id = ?")
      .run(state, this.now(), id);
  }

  markAsked(id: number): void {
    this.db.query("UPDATE acquisitions SET reason = 'asked' WHERE id = ?").run(id);
  }

  update(id: number, patch: AcquisitionPatch): void {
    for (const [key, value] of Object.entries(patch) as [keyof AcquisitionPatch, unknown][]) {
      const stored = key === "choices" ? JSON.stringify(value) : (value as string | number | null);
      this.db.query(`UPDATE acquisitions SET ${COLUMNS[key]} = ? WHERE id = ?`).run(stored, id);
    }
  }

  due(): Acquisition[] {
    return this.db
      .query<Row, [number]>(
        `${SELECT} WHERE q.state NOT IN ('choosing', 'owned', 'failed') AND q.due_at <= ? ORDER BY q.id`,
      )
      .all(this.now())
      .map(toAcquisition);
  }

  list(): Acquisition[] {
    return this.db.query<Row, []>(`${SELECT} ORDER BY q.id DESC`).all().map(toAcquisition);
  }

  newlyRated(minScore: number, sinceIso: string): number[] {
    return this.db
      .query<{ album_id: number }, [number, string]>(
        `SELECT r.album_id FROM ratings r LEFT JOIN acquisitions q ON q.album_id = r.album_id
         WHERE r.status = 'rated' AND r.score_half_stars >= ? AND r.rated_at >= ? AND q.id IS NULL`,
      )
      .all(minScore, sinceIso)
      .map((row) => row.album_id);
  }
}
