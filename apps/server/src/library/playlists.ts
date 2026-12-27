import type { AlbumRecord } from "@records-recap/shared";
import type { Repository } from "../db/repository.ts";
import type { FetcherClient, PlaylistFile } from "./fetcher.ts";
import type { AcquisitionStore } from "./store.ts";
import { STATE_MIX } from "./weekly-mix.ts";

export const PLAYLIST_EVERY_MS = 5 * 60 * 1000;
const BEST_FROM = 8;

export interface PlaylistDeps {
  repo: Repository;
  store: AcquisitionStore;
  fetcher: Pick<FetcherClient, "writePlaylists">;
  now?: () => number;
}

export class PlaylistWriter {
  private nextAt = 0;
  private readonly now: () => number;

  constructor(private readonly deps: PlaylistDeps) {
    this.now = deps.now ?? Date.now;
  }

  build(): PlaylistFile[] {
    const { repo, store } = this.deps;
    const year = new Date(this.now()).getFullYear();
    const copies = new Map(
      store
        .list()
        .filter((item) => item.state === "waiting" && item.copySource)
        .map((item) => [item.albumId, String(item.id)]),
    );
    const toFile = (name: string, albums: Pick<AlbumRecord, "id" | "artist" | "title">[]) => ({
      name,
      albums: albums.map(({ id, artist, title }) => ({
        artist,
        title,
        key: copies.get(id) ?? null,
      })),
    });
    const mix = repo.getState(STATE_MIX);
    const chart = repo.listChart("all-time").map((entry) => ({
      id: repo.findAlbum(entry.artist, entry.title)?.id ?? 0,
      artist: entry.artist,
      title: entry.title,
    }));
    return [
      toFile(
        "To rate",
        repo.listPending().map((item) => item.album),
      ),
      toFile(
        "Listen again",
        repo.listRelisten().map((item) => item.album),
      ),
      toFile(`Best of ${year}`, repo.listBest(year, BEST_FROM)),
      toFile("RYM Top 100", chart),
      ...(mix ? [{ name: "Recommended", albums: [{ artist: "", title: "", key: mix }] }] : []),
    ];
  }

  async write(): Promise<void> {
    if (this.now() < this.nextAt) {
      return;
    }
    this.nextAt = this.now() + PLAYLIST_EVERY_MS;
    await this.deps.fetcher.writePlaylists(this.build());
  }
}
