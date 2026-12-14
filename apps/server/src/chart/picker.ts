import { type ChartKey, normalizeTextToken, stripEditionNoise } from "@records-recap/shared";
import type { Repository } from "../db/repository.ts";
import type { ChartAlbum } from "../db/rows.ts";
import { errorMessage } from "../http.ts";

export const HEARD_MIN_PLAYS = 5;
const HISTORY_TTL_MS = 60 * 60 * 1000;

export interface AlbumPlays {
  artist: string;
  title: string;
  plays: number;
}

export interface ListenHistory {
  getAlbumPlays(): Promise<AlbumPlays[]>;
}

export type ChartDraw =
  | { kind: "empty" }
  | { kind: "finished"; total: number }
  | {
      kind: "pick";
      album: ChartAlbum;
      unheard: number;
      total: number;
      historyFailed: boolean;
    };

export interface ChartPickerDeps {
  repo: Repository;
  history: ListenHistory | null;
  random?: () => number;
  now?: () => number;
  onWarning?: (message: string) => void;
}

function titleToken(title: string): string {
  return normalizeTextToken(stripEditionNoise(title)) || title.trim().toLowerCase();
}

function artistTokens(artist: string): string[] {
  return artist.split(/\s*[/;,&]\s*/).map(normalizeTextToken);
}

function artistsOverlap(a: string, b: string): boolean {
  const left = artistTokens(a);
  const right = artistTokens(b);
  return left.some((one) =>
    right.some(
      (other) =>
        one === "" ||
        other === "" ||
        ` ${one} `.includes(` ${other} `) ||
        ` ${other} `.includes(` ${one} `),
    ),
  );
}

export function countPlays(
  album: Pick<ChartAlbum, "artist" | "title">,
  history: AlbumPlays[],
): number {
  const title = titleToken(album.title);
  return history
    .filter(
      (entry) => titleToken(entry.title) === title && artistsOverlap(album.artist, entry.artist),
    )
    .reduce((sum, entry) => sum + entry.plays, 0);
}

export class ChartPicker {
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private cached: { plays: AlbumPlays[]; expiresAt: number } | null = null;

  constructor(private readonly deps: ChartPickerDeps) {
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
    this.warn = deps.onWarning ?? ((message) => console.error(message));
  }

  private async loadHistory(): Promise<{ plays: AlbumPlays[]; failed: boolean }> {
    if (!this.deps.history) {
      return { plays: [], failed: false };
    }
    if (this.cached && this.cached.expiresAt > this.now()) {
      return { plays: this.cached.plays, failed: false };
    }
    try {
      const plays = await this.deps.history.getAlbumPlays();
      this.cached = { plays, expiresAt: this.now() + HISTORY_TTL_MS };
      return { plays, failed: false };
    } catch (error) {
      this.warn(`Listening history lookup failed: ${errorMessage(error)}`);
      return { plays: this.cached?.plays ?? [], failed: this.cached === null };
    }
  }

  async draw(key: ChartKey, excludeId?: number): Promise<ChartDraw> {
    const { repo } = this.deps;
    const chart = repo.listChart(key);
    if (chart.length === 0) {
      return { kind: "empty" };
    }
    const history = await this.loadHistory();
    const unheard = chart.filter(
      (album) =>
        !album.rated &&
        !album.heard &&
        !repo.isAlbumHandled(album) &&
        countPlays(album, history.plays) < HEARD_MIN_PLAYS,
    );
    const others = unheard.filter((album) => album.id !== excludeId);
    const pool = others.length > 0 ? others : unheard;
    const fresh = pool.filter((album) => album.suggestedAt === null);
    const candidates = fresh.length > 0 ? fresh : pool;
    const album = candidates[Math.floor(this.random() * candidates.length)];
    if (!album) {
      return { kind: "finished", total: chart.length };
    }
    repo.markChartSuggested(album.id);
    return {
      kind: "pick",
      album,
      unheard: unheard.length,
      total: chart.length,
      historyFailed: history.failed,
    };
  }
}
