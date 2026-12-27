import { normalizeTextToken, stripEditionNoise } from "@records-recap/shared";
import type { Repository } from "../db/repository.ts";
import { errorMessage } from "../http.ts";
import type { Notifier } from "../notifier/types.ts";
import type { FetcherClient } from "./fetcher.ts";
import { albumFolderName, type LidarrClient } from "./lidarr.ts";
import type { Acquisition, AcquisitionStore, ReleaseGroup } from "./store.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
export const MAX_ATTEMPTS = 6;
export const TRACKS_WAIT_MS = 3 * MINUTE;
export const FLAC_CHECK_MS = 2 * MINUTE;
export const TAGS_WAIT_MS = 3 * HOUR;
const MAX_CHOICES = 4;
const WEEK_MS = 7 * 24 * HOUR;
const QUIET_FROM_HOUR = 22;
const QUIET_UNTIL_HOUR = 9;
const STATE_CHART_NEXT = "library_chart_next_at";
const STATE_SINCE = "library_ratings_since";

export interface ReleaseGroupSource {
  getReleaseGroup(releaseMbid: string): Promise<ReleaseGroup | null>;
  searchReleaseGroups(artist: string, title: string): Promise<ReleaseGroup[]>;
}

export interface AcquirerDeps {
  repo: Repository;
  store: AcquisitionStore;
  lidarr: Pick<
    LidarrClient,
    | "lookup"
    | "getAlbum"
    | "addAlbum"
    | "monitor"
    | "monitorArtist"
    | "preferCommonEdition"
    | "tracks"
    | "folders"
  >;
  fetcher: Pick<FetcherClient, "submit" | "status" | "hide" | "tagged" | "swap">;
  musicbrainz: ReleaseGroupSource;
  notifier: Pick<Notifier, "alert" | "askRelease">;
  minScore: number;
  chartPerWeek?: number;
  now?: () => number;
  onWarning?: (message: string) => void;
}

const SOURCE_NAMES: Record<string, string> = {
  bandcamp: "Bandcamp",
  "youtube-music": "YouTube Music",
};

function sameTitle(a: string, b: string): boolean {
  const token = (value: string) =>
    normalizeTextToken(stripEditionNoise(value)) || value.trim().toLowerCase();
  return token(a) === token(b);
}

function sameArtist(a: string, b: string): boolean {
  const left = ` ${normalizeTextToken(a) || a.trim().toLowerCase()} `;
  const right = ` ${normalizeTextToken(b) || b.trim().toLowerCase()} `;
  return left.includes(right) || right.includes(left);
}

export function pickRelease(
  album: Pick<Acquisition, "artist" | "title" | "releaseYear">,
  found: ReleaseGroup[],
): ReleaseGroup | null {
  const same = found.filter(
    (group) =>
      group.type?.toLowerCase() !== "single" &&
      sameTitle(group.title, album.title) &&
      sameArtist(group.artist, album.artist),
  );
  if (same.length <= 1) {
    return same[0] ?? null;
  }
  const sameYear = same.filter(
    (group) => album.releaseYear !== null && group.year === album.releaseYear,
  );
  return sameYear.length === 1 ? (sameYear[0] ?? null) : null;
}

export class LibraryAcquirer {
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: AcquirerDeps) {
    this.now = deps.now ?? Date.now;
    this.warn = deps.onWarning ?? ((message) => console.error(message));
  }

  request(
    artist: string,
    title: string,
    known: { releaseGroupId?: string | null; releaseYear?: number | null } = {},
  ): Acquisition {
    const { repo, store } = this.deps;
    const releaseYear = known.releaseYear ?? null;
    const item = this.requestAlbum(repo.upsertAlbum({ artist, title, releaseYear }).id);
    if (item.state === "queued" && known.releaseGroupId) {
      store.move(item.id, "matched", { releaseGroupId: known.releaseGroupId });
    }
    return store.get(item.id) ?? item;
  }

  requestAlbum(albumId: number): Acquisition {
    const { store } = this.deps;
    const item = store.request(albumId, "asked");
    if (item.reason === "chart" && item.state !== "owned") {
      store.markAsked(item.id);
      if (item.state === "waiting") {
        store.move(item.id, "adding");
      }
    }
    return store.forAlbum(albumId) ?? item;
  }

  list(): Acquisition[] {
    return this.deps.store.list();
  }

  choose(id: number, index: number): Acquisition | null {
    const item = this.deps.store.get(id);
    const choice = item?.choices[index];
    if (item?.state !== "choosing" || !choice) {
      return null;
    }
    this.deps.store.move(id, "matched", { releaseGroupId: choice.id });
    return this.deps.store.get(id);
  }

  cancelChoice(id: number): boolean {
    if (this.deps.store.get(id)?.state !== "choosing") {
      return false;
    }
    this.deps.store.move(id, "failed", { error: "Cancelled" });
    return true;
  }

  tick(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const { repo, store, minScore } = this.deps;
    const since = repo.getState(STATE_SINCE);
    if (since === null) {
      repo.setState(STATE_SINCE, new Date(this.now()).toISOString());
    } else {
      for (const albumId of store.newlyRated(minScore, since)) {
        store.request(albumId, "rated");
      }
    }
    this.requestFromChart();
    for (const item of store.due()) {
      try {
        await this.step(item);
      } catch (error) {
        await this.retry(item, errorMessage(error));
      }
    }
  }

  private requestFromChart(): void {
    const { repo, store, chartPerWeek = 0 } = this.deps;
    if (chartPerWeek === 0 || this.now() < Number(repo.getState(STATE_CHART_NEXT) ?? "0")) {
      return;
    }
    const next = repo.listChart("all-time").find((entry) => {
      const album = repo.findAlbum(entry.artist, entry.title);
      return album === null || store.forAlbum(album.id) === null;
    });
    if (next) {
      const { artist, title, releaseYear } = next;
      store.request(repo.upsertAlbum({ artist, title, releaseYear }).id, "chart");
      repo.setState(STATE_CHART_NEXT, String(this.now() + Math.round(WEEK_MS / chartPerWeek)));
    }
  }

  private silent(item: Acquisition): boolean {
    const hour = new Date(this.now()).getHours();
    return item.reason === "chart" || hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR;
  }

  private async retry(item: Acquisition, reason: string): Promise<void> {
    const attempts = item.attempts + 1;
    this.warn(`Library request ${item.artist} - ${item.title} (${item.state}): ${reason}`);
    if (item.state !== "waiting" && attempts >= MAX_ATTEMPTS) {
      await this.fail(item, reason);
      return;
    }
    this.deps.store.update(item.id, {
      attempts,
      error: reason,
      dueAt: this.now() + Math.min(HOUR, 30 * SECOND * 2 ** Math.min(attempts, 7)),
    });
  }

  private async fail(item: Acquisition, reason: string): Promise<void> {
    this.deps.store.move(item.id, "failed", { error: reason });
    await this.say(
      item,
      `⚠️ ${item.artist} — ${item.title}\nCouldn't add it to Navidrome: ${reason}`,
    );
  }

  private async say(item: Acquisition, text: string): Promise<void> {
    try {
      await this.deps.notifier.alert(text, { silent: this.silent(item) });
    } catch (error) {
      this.warn(`Library message failed: ${errorMessage(error)}`);
    }
  }

  private async step(item: Acquisition): Promise<void> {
    switch (item.state) {
      case "queued":
        return this.match(item);
      case "matched":
        return this.add(item);
      case "adding":
        return this.startCopy(item);
      case "copying":
        return this.checkCopy(item);
      case "waiting":
        return this.checkFlac(item);
    }
  }

  private async match(item: Acquisition): Promise<void> {
    const { musicbrainz, store, notifier } = this.deps;
    const known = item.mbid ? await musicbrainz.getReleaseGroup(item.mbid) : null;
    const sure = known ? pickRelease(item, [known]) : null;
    const found = sure ? [sure] : await musicbrainz.searchReleaseGroups(item.artist, item.title);
    const picked = sure ?? pickRelease(item, found);
    if (picked) {
      store.move(item.id, "matched", { releaseGroupId: picked.id });
      return;
    }
    const choices = found.slice(0, MAX_CHOICES);
    if (choices.length === 0) {
      await this.fail(item, "it isn't on MusicBrainz yet. Add it there, then ask again.");
      return;
    }
    await notifier.askRelease({ ...item, choices }, { silent: this.silent(item) });
    store.move(item.id, "choosing", { choices });
  }

  private async add(item: Acquisition): Promise<void> {
    const { lidarr, store } = this.deps;
    const groupId = item.releaseGroupId as string;
    const known = await lidarr.lookup(groupId);
    if (!known) {
      throw new Error("Lidarr doesn't know this album yet");
    }
    if (known.owned) {
      store.move(item.id, "owned", { lidarrAlbumId: known.id });
      if (item.reason === "asked") {
        await this.say(item, `💿 ${item.artist} — ${item.title}\nAlready in your library.`);
      }
      if (item.reason === "chart") {
        this.deps.repo.setState(STATE_CHART_NEXT, "0");
      }
      return;
    }
    if (known.artistId !== null && !known.artistMonitored) {
      if (await this.isBeingAdded(known.artistId)) {
        store.update(item.id, { dueAt: this.now() + 10 * SECOND });
        return;
      }
      await this.fail(item, `${known.artist} is paused in Lidarr. Turn the artist back on first.`);
      return;
    }
    const album = known.id === null ? await lidarr.addAlbum(groupId) : known;
    if (album.id === null) {
      throw new Error("Lidarr didn't save the album");
    }
    store.move(item.id, "adding", {
      lidarrAlbumId: album.id,
      dueAt: this.now() + (known.id === null ? 10 * SECOND : 0),
    });
  }

  private async isBeingAdded(artistId: number): Promise<boolean> {
    const { lidarr, store } = this.deps;
    const albumIds = store
      .list()
      .flatMap((item) =>
        item.state === "adding" && item.lidarrAlbumId ? [item.lidarrAlbumId] : [],
      );
    const albums = await Promise.all(albumIds.map((id) => lidarr.getAlbum(id)));
    return albums.some((album) => album.artistId === artistId);
  }

  private async startCopy(item: Acquisition): Promise<void> {
    const { lidarr, fetcher, store } = this.deps;
    const albumId = item.lidarrAlbumId as number;
    const [album, tracks] = await Promise.all([lidarr.getAlbum(albumId), lidarr.tracks(albumId)]);
    if (tracks.length === 0 && this.now() - item.stateSince < TRACKS_WAIT_MS) {
      store.update(item.id, { dueAt: this.now() + 10 * SECOND });
      return;
    }
    if (album.artistId !== null && !album.artistMonitored) {
      await lidarr.monitorArtist(album.artistId);
    }
    if (!album.monitored) {
      await lidarr.monitor(albumId);
    }
    const settling = this.now() - item.stateSince < TRACKS_WAIT_MS;
    if (settling && (await lidarr.preferCommonEdition(albumId))) {
      store.update(item.id, { dueAt: this.now() + 10 * SECOND });
      return;
    }
    if (item.reason === "chart") {
      store.move(item.id, "waiting");
      return;
    }
    const folder =
      album.artistFolder && album.year !== null
        ? `${album.artistFolder}/${albumFolderName(album.year, album.title)}`
        : null;
    await fetcher.submit({
      key: String(item.id),
      artist: album.artist || item.artist,
      title: album.title,
      year: album.year,
      releaseId: album.releaseId,
      releaseGroupId: item.releaseGroupId,
      tracks,
    });
    store.move(item.id, "copying", { folder, dueAt: this.now() + 10 * SECOND });
  }

  private async checkCopy(item: Acquisition): Promise<void> {
    const { fetcher, store } = this.deps;
    const copy = await fetcher.status(String(item.id));
    if (copy.status === "running") {
      store.update(item.id, { dueAt: this.now() + 10 * SECOND });
      return;
    }
    if (copy.status === "unknown") {
      store.move(item.id, "adding");
      return;
    }
    const label = `${item.artist} — ${item.title}`;
    if (copy.status === "ready") {
      if (item.folder) {
        await fetcher.hide(item.folder);
      }
      store.move(item.id, "waiting", { copySource: copy.source });
      const source = SOURCE_NAMES[copy.source] ?? copy.source;
      await this.say(
        item,
        `🎧 ${label}\nReady in Navidrome (${source}). The FLAC will replace it when Soulseek finds it.`,
      );
      return;
    }
    if (copy.status === "failed") {
      this.warn(`Temporary copy failed for ${label}: ${copy.error}`);
    }
    store.move(item.id, "waiting");
    await this.say(
      item,
      `🔎 ${label}\nNo instant copy found. I'll tell you when the FLAC arrives.`,
    );
  }

  private async checkFlac(item: Acquisition): Promise<void> {
    const { lidarr, fetcher, store } = this.deps;
    const albumId = item.lidarrAlbumId as number;
    const album = await lidarr.getAlbum(albumId);
    if (!album.owned) {
      store.update(item.id, { dueAt: this.now() + FLAC_CHECK_MS, completeAt: null });
      return;
    }
    const folders = await lidarr.folders(albumId);
    if (item.copySource) {
      const completeAt = item.completeAt ?? this.now();
      const tagged = (await Promise.all(folders.map((folder) => fetcher.tagged(folder)))).every(
        Boolean,
      );
      if (!tagged && this.now() - completeAt < TAGS_WAIT_MS) {
        store.update(item.id, { dueAt: this.now() + FLAC_CHECK_MS, completeAt });
        return;
      }
    }
    await fetcher.swap(String(item.id), [
      ...new Set([...(item.folder ? [item.folder] : []), ...folders]),
    ]);
    store.move(item.id, "owned");
    await this.say(item, `💿 ${item.artist} — ${item.title}\nThe FLAC is in Navidrome.`);
  }
}
