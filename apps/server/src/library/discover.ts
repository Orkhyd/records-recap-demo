import { type ChartKey, normalizeAlbumKey } from "@records-recap/shared";
import type { Repository } from "../db/repository.ts";
import { errorMessage } from "../http.ts";
import { type Acquisition, type AcquisitionStore, describeLibraryItem } from "./store.ts";

export const RELEASES_CACHE_MS = 6 * 60 * 60 * 1000;
export const RELEASES_RETRY_MS = 5 * 60 * 1000;
const SECTION_LIMIT = 60;
const LIBRARY_LIMIT = 40;
const TYPES = new Set(["Album", "EP"]);
const EXTRA_TYPES = new Set(["Mixtape/Street"]);

export interface FreshRelease {
  artist: string;
  title: string;
  date: string;
  type: string | null;
  extraType: string | null;
  releaseGroupId: string | null;
  coverUrl: string | null;
  confidence: number;
}

export interface DiscoverAlbum {
  id: string;
  artist: string;
  title: string;
  year: number | null;
  date: string | null;
  type: string | null;
  position: number | null;
  coverUrl: string | null;
  rymUrl: string | null;
  releaseGroupId: string | null;
  saved: boolean;
  request: { state: Acquisition["state"]; label: string } | null;
}

export interface DiscoverResponse {
  year: number;
  releases: DiscoverAlbum[];
  upcoming: DiscoverAlbum[];
  chart: DiscoverAlbum[];
  requests: { artist: string; title: string; state: Acquisition["state"]; label: string }[];
  problem: string | null;
}

export interface DiscoverDeps {
  repo: Repository;
  store: AcquisitionStore;
  source: { getFreshReleases(): Promise<FreshRelease[]> } | null;
  now?: () => number;
}

type Found = Omit<DiscoverAlbum, "id" | "saved" | "request">;

export class Discover {
  private readonly now: () => number;
  private fresh: FreshRelease[] = [];
  private problem: string | null = null;
  private refreshAt = 0;
  private loading: Promise<void> | null = null;

  constructor(private readonly deps: DiscoverDeps) {
    this.now = deps.now ?? Date.now;
  }

  hide(id: string, hidden: boolean): void {
    this.deps.repo.setAlbumHidden(id, hidden);
  }

  async list(): Promise<DiscoverResponse> {
    this.loading ??= this.refresh().finally(() => {
      this.loading = null;
    });
    await this.loading;
    const { repo, store } = this.deps;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const year = Number(today.slice(0, 4));
    const hidden = repo.listHiddenAlbums();
    const releases = this.fresh
      .filter(
        ({ type, extraType }) =>
          TYPES.has(type ?? "") && (extraType === null || EXTRA_TYPES.has(extraType)),
      )
      .map(({ confidence, extraType, ...release }) => ({
        release: {
          ...release,
          year: Number(release.date.slice(0, 4)),
          position: null,
          rymUrl: null,
        },
        confidence,
      }));
    const chart = repo
      .listChart(String(year) as ChartKey)
      .filter((album) => !album.heard && !album.rated)
      .map((album) => ({
        artist: album.artist,
        title: album.title,
        year: album.releaseYear ?? year,
        date: null,
        type: null,
        position: album.position,
        coverUrl: album.coverUrl ?? null,
        rymUrl: album.rymUrl,
        releaseGroupId: null,
      }));
    const show = (albums: Found[]) => this.present(albums, hidden);
    return {
      year,
      releases: show(
        releases
          .filter(({ release }) => release.date <= today)
          .sort((a, b) => b.confidence - a.confidence)
          .map(({ release }) => release),
      ),
      upcoming: show(
        releases
          .filter(({ release }) => release.date > today)
          .sort((a, b) => a.release.date.localeCompare(b.release.date))
          .map(({ release }) => release),
      ),
      chart: show(chart),
      requests: store
        .list()
        .slice(0, LIBRARY_LIMIT)
        .map((item) => ({
          artist: item.artist,
          title: item.title,
          state: item.state,
          label: describeLibraryItem(item),
        })),
      problem: this.problem,
    };
  }

  private present(albums: Found[], hidden: Set<string>): DiscoverAlbum[] {
    const { repo, store } = this.deps;
    const seen = new Set<string>();
    const shown: DiscoverAlbum[] = [];
    for (const album of albums) {
      const id = normalizeAlbumKey(album.artist, album.title);
      if (seen.has(id) || hidden.has(id)) {
        continue;
      }
      seen.add(id);
      const known = repo.findAlbum(album.artist, album.title);
      if (known && repo.isAlbumHandled({ ...album, rymUrl: album.rymUrl ?? "" })) {
        continue;
      }
      const item = known ? store.forAlbum(known.id) : null;
      shown.push({
        ...album,
        id,
        saved: known !== null && repo.isRelistenQueued(known.id),
        request: item ? { state: item.state, label: describeLibraryItem(item) } : null,
      });
      if (shown.length === SECTION_LIMIT) {
        break;
      }
    }
    return shown;
  }

  private async refresh(): Promise<void> {
    if (!this.deps.source || this.now() < this.refreshAt) {
      return;
    }
    try {
      this.fresh = await this.deps.source.getFreshReleases();
      this.problem = null;
      this.refreshAt = this.now() + RELEASES_CACHE_MS;
    } catch (error) {
      console.error(`New releases failed: ${errorMessage(error)}`);
      this.problem = "ListenBrainz isn't answering, so new releases may be missing or out of date.";
      this.refreshAt = this.now() + RELEASES_RETRY_MS;
    }
  }
}
