import { defaultFetch, type FetchLike, timeoutSignal } from "../http.ts";

const LOOKUP_TIMEOUT_MS = 60_000;

interface RawArtist {
  id?: number;
  artistName?: string;
  path?: string;
  monitored?: boolean;
}

interface RawRelease {
  foreignReleaseId: string;
  monitored: boolean;
  trackCount?: number;
  format?: string;
}

interface RawAlbum {
  id?: number;
  title: string;
  foreignAlbumId: string;
  releaseDate?: string;
  monitored?: boolean;
  artist?: RawArtist;
  releases?: RawRelease[];
  statistics?: { trackFileCount?: number; trackCount?: number; totalTrackCount?: number };
}

export interface LidarrAlbum {
  id: number | null;
  title: string;
  artist: string;
  artistId: number | null;
  artistMonitored: boolean;
  artistFolder: string | null;
  year: number | null;
  releaseId: string | null;
  monitored: boolean;
  owned: boolean;
}

export interface LidarrTrack {
  title: string;
  disc: number;
  number: number;
  lengthSec: number | null;
  trackId: string;
  recordingId: string;
}

export interface LidarrOptions {
  url: string;
  apiKey: string;
  fetch?: FetchLike;
}

function lastSegment(path: string | undefined): string | null {
  return path?.split("/").filter(Boolean).pop() ?? null;
}

function toAlbum(raw: RawAlbum): LidarrAlbum {
  const files = raw.statistics?.trackFileCount ?? 0;
  const tracks = raw.statistics?.totalTrackCount ?? raw.statistics?.trackCount ?? 0;
  const year = Number(raw.releaseDate?.slice(0, 4));
  return {
    id: raw.id || null,
    title: raw.title,
    artist: raw.artist?.artistName ?? "",
    artistId: raw.artist?.id || null,
    artistMonitored: raw.artist?.monitored ?? false,
    artistFolder: lastSegment(raw.artist?.path),
    year: year > 1 ? year : null,
    releaseId: raw.releases?.find((release) => release.monitored)?.foreignReleaseId ?? null,
    monitored: raw.monitored ?? false,
    owned: files > 0 && files >= tracks,
  };
}

export class LidarrClient {
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: LidarrOptions) {
    this.fetchImpl = options.fetch ?? defaultFetch;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.options.url}/api/v1/${path}`, {
      method,
      headers: { "X-Api-Key": this.options.apiKey, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: timeoutSignal(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Lidarr ${method} ${path.split("?")[0]} failed (${response.status})`);
    }
    return (await response.json()) as T;
  }

  private async lookupRaw(releaseGroupId: string): Promise<RawAlbum | null> {
    const found = await this.request<RawAlbum[]>(
      "GET",
      `album/lookup?term=${encodeURIComponent(`lidarr:${releaseGroupId}`)}`,
    );
    return found.find((album) => album.foreignAlbumId === releaseGroupId) ?? null;
  }

  async lookup(releaseGroupId: string): Promise<LidarrAlbum | null> {
    const raw = await this.lookupRaw(releaseGroupId);
    return raw?.id ? this.getAlbum(raw.id) : raw ? toAlbum(raw) : null;
  }

  async getAlbum(id: number): Promise<LidarrAlbum> {
    return toAlbum(await this.request<RawAlbum>("GET", `album/${id}`));
  }

  async addAlbum(releaseGroupId: string): Promise<LidarrAlbum> {
    const [raw, roots] = await Promise.all([
      this.lookupRaw(releaseGroupId),
      this.request<
        { path: string; defaultQualityProfileId: number; defaultMetadataProfileId: number }[]
      >("GET", "rootfolder"),
    ]);
    const root = roots[0];
    if (!raw || !root) {
      throw new Error("Lidarr has no such album or no music folder");
    }
    const added = await this.request<RawAlbum>("POST", "album", {
      ...raw,
      monitored: true,
      addOptions: { searchForNewAlbum: false },
      artist: {
        ...raw.artist,
        monitored: true,
        monitorNewItems: "none",
        rootFolderPath: root.path,
        qualityProfileId: root.defaultQualityProfileId,
        metadataProfileId: root.defaultMetadataProfileId,
        addOptions: { monitor: "none", searchForMissingAlbums: false },
      },
    });
    return toAlbum(added);
  }

  async monitorArtist(id: number): Promise<void> {
    await this.request("PUT", "artist/editor", { artistIds: [id], monitored: true });
  }

  async preferCommonEdition(albumId: number): Promise<boolean> {
    const raw = await this.request<RawAlbum>("GET", `album/${albumId}`);
    const best = commonEdition(raw.releases ?? []);
    if (!best || best.monitored) {
      return false;
    }
    await this.request("PUT", `album/${albumId}`, {
      ...raw,
      releases: raw.releases?.map((release) => ({ ...release, monitored: release === best })),
    });
    return true;
  }

  async monitor(id: number): Promise<void> {
    await this.request("PUT", "album/monitor", { albumIds: [id], monitored: true });
  }

  async tracks(albumId: number): Promise<LidarrTrack[]> {
    const raw = await this.request<
      {
        title: string;
        mediumNumber: number;
        trackNumber: string;
        absoluteTrackNumber: number;
        duration?: number;
        foreignTrackId: string;
        foreignRecordingId: string;
      }[]
    >("GET", `track?albumId=${albumId}`);
    return raw
      .sort(
        (a, b) => a.mediumNumber - b.mediumNumber || a.absoluteTrackNumber - b.absoluteTrackNumber,
      )
      .map((track) => ({
        title: track.title,
        disc: track.mediumNumber,
        number: track.absoluteTrackNumber,
        lengthSec: track.duration ? Math.round(track.duration / 1000) : null,
        trackId: track.foreignTrackId,
        recordingId: track.foreignRecordingId,
      }));
  }

  async folders(albumId: number): Promise<string[]> {
    const files = await this.request<{ path: string }[]>("GET", `trackfile?albumId=${albumId}`);
    const folders = files.map((file) => file.path.split("/").filter(Boolean).slice(1, 3).join("/"));
    return [...new Set(folders)];
  }
}

export function commonEdition<T extends Omit<RawRelease, "foreignReleaseId">>(
  releases: T[],
): T | null {
  const counts = new Map<number, number>();
  for (const { trackCount = 0 } of releases) {
    counts.set(trackCount, (counts.get(trackCount) ?? 0) + 1);
  }
  const usual = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  const same = releases.filter((release) => (release.trackCount ?? 0) === usual);
  const rank = (release: T) =>
    release.format === "Digital Media" ? 0 : /CD/.test(release.format ?? "") ? 1 : 2;
  return same.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

export function albumFolderName(year: number, title: string): string {
  const name = title
    .replace(/: /g, " - ")
    .replace(/:/g, "-")
    .replace(/[\\/]/g, "+")
    .replace(/[<>|"]/g, "")
    .replace(/\?/g, "!")
    .replace(/\*/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim();
  return `${year} - ${name}`.replace(/[\s.-]+$/, "");
}
