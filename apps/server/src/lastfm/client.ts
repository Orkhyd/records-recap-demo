import { defaultFetch, type FetchLike, timeoutSignal } from "../http.ts";

export interface LastfmTrack {
  artist: string;
  album: string;
  name: string;
  playedAt: number | null;
  nowPlaying: boolean;
  coverUrl: string | null;
  releaseUrl?: string | null;
}

export interface LastfmAlbumInfo {
  trackCount: number | null;
  durationSec: number | null;
  coverUrl: string | null;
  mbid: string | null;
}

export interface RecentTracksResult {
  tracks: LastfmTrack[];
  nowPlaying: LastfmTrack | null;
}

export interface LastfmClientOptions {
  apiKey: string;
  username: string;
  fetch?: FetchLike;
  baseUrl?: string;
  pageSize?: number;
  maxPages?: number;
}

export class LastfmError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message);
    this.name = "LastfmError";
  }
}

interface RawImage {
  size?: string;
  "#text"?: string;
}

interface RawTrack {
  name?: string;
  artist?: { "#text"?: string; name?: string };
  album?: { "#text"?: string };
  image?: RawImage[];
  date?: { uts?: string };
  "@attr"?: { nowplaying?: string };
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function pickImage(images: RawImage[] | undefined): string | null {
  const candidates = (images ?? []).filter((image) => image["#text"]);
  const preferred =
    candidates.find((image) => image.size === "extralarge") ??
    candidates.find((image) => image.size === "large") ??
    candidates[candidates.length - 1];
  const url = preferred?.["#text"];
  return url ? url : null;
}

function parseTrack(raw: RawTrack): LastfmTrack | null {
  const name = raw.name?.trim();
  const artist = (raw.artist?.["#text"] ?? raw.artist?.name ?? "").trim();
  const album = (raw.album?.["#text"] ?? "").trim();
  if (!name || !artist) {
    return null;
  }
  const nowPlaying = raw["@attr"]?.nowplaying === "true";
  const uts = raw.date?.uts ? Number(raw.date.uts) : null;
  return {
    artist,
    album,
    name,
    playedAt: uts !== null && Number.isFinite(uts) ? uts * 1000 : null,
    nowPlaying,
    coverUrl: pickImage(raw.image),
  };
}

export class LastfmClient {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly pageSize: number;
  private readonly maxPages: number;

  constructor(private readonly options: LastfmClientOptions) {
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.baseUrl = options.baseUrl ?? "https://ws.audioscrobbler.com/2.0/";
    this.pageSize = options.pageSize ?? 200;
    this.maxPages = options.maxPages ?? 5;
  }

  private async request(
    method: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const url = new URL(this.baseUrl);
    url.searchParams.set("method", method);
    url.searchParams.set("api_key", this.options.apiKey);
    url.searchParams.set("format", "json");
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    const response = await this.fetchImpl(url.toString(), {
      headers: { "User-Agent": "records-recap/0.1" },
      signal: timeoutSignal(),
    });
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new LastfmError(`Last.fm returned an invalid response (${response.status})`, null);
    }
    if (typeof body.error === "number") {
      throw new LastfmError(String(body.message ?? "Last.fm error"), body.error);
    }
    if (!response.ok) {
      throw new LastfmError(`Last.fm request failed (${response.status})`, null);
    }
    return body;
  }

  async getRecentTracks(
    fromTs: number | null,
    page: number,
  ): Promise<{
    tracks: LastfmTrack[];
    totalPages: number;
  }> {
    const params: Record<string, string> = {
      user: this.options.username,
      limit: String(this.pageSize),
      page: String(page),
    };
    if (fromTs !== null) {
      params.from = String(Math.floor(fromTs));
    }
    const body = await this.request("user.getRecentTracks", params);
    const recent = (body.recenttracks ?? {}) as {
      track?: RawTrack | RawTrack[];
      "@attr"?: { totalPages?: string };
    };
    const tracks = asArray(recent.track).flatMap((raw) => {
      const parsed = parseTrack(raw);
      return parsed ? [parsed] : [];
    });
    const totalPages = Number(recent["@attr"]?.totalPages ?? "1");
    return { tracks, totalPages: Number.isFinite(totalPages) ? totalPages : 1 };
  }

  async getRecentTracksSince(fromTs: number | null): Promise<RecentTracksResult> {
    const collected: LastfmTrack[] = [];
    let nowPlaying: LastfmTrack | null = null;
    const first = await this.getRecentTracks(fromTs, 1);
    const totalPages = Math.max(1, first.totalPages);

    for (const track of first.tracks) {
      if (track.nowPlaying) {
        nowPlaying = track;
      }
    }

    if (totalPages <= this.maxPages) {
      for (const track of first.tracks) {
        if (!track.nowPlaying && track.playedAt !== null) {
          collected.push(track);
        }
      }
      for (let page = 2; page <= totalPages; page += 1) {
        const result = await this.getRecentTracks(fromTs, page);
        for (const track of result.tracks) {
          if (!track.nowPlaying && track.playedAt !== null) {
            collected.push(track);
          }
        }
      }
      return { tracks: collected, nowPlaying };
    }

    const endPage = Math.max(1, totalPages - this.maxPages + 1);
    for (let page = totalPages; page >= endPage; page -= 1) {
      const result = await this.getRecentTracks(fromTs, page);
      for (const track of result.tracks) {
        if (!track.nowPlaying && track.playedAt !== null) {
          collected.push(track);
        }
      }
    }
    return { tracks: collected, nowPlaying };
  }

  async getAlbumInfo(
    artist: string,
    album: string,
    mbid?: string | null,
  ): Promise<LastfmAlbumInfo | null> {
    const params: Record<string, string> = mbid ? { mbid } : { artist, album, autocorrect: "1" };
    let body: Record<string, unknown>;
    try {
      body = await this.request("album.getInfo", params);
    } catch (error) {
      if (error instanceof LastfmError && error.code === 6) {
        return null;
      }
      throw error;
    }
    const info = body.album as
      | {
          mbid?: string;
          image?: RawImage[];
          tracks?: {
            track?: Array<{ duration?: string | number }> | { duration?: string | number };
          };
        }
      | undefined;
    if (!info) {
      return null;
    }
    const tracks = asArray(info.tracks?.track);
    const durations = tracks.map((track) => Number(track.duration ?? 0));
    const totalDuration = durations.reduce(
      (sum, value) => sum + (Number.isFinite(value) ? value : 0),
      0,
    );
    return {
      trackCount: tracks.length > 0 ? tracks.length : null,
      durationSec: totalDuration > 0 ? totalDuration : null,
      coverUrl: pickImage(info.image),
      mbid: info.mbid ? info.mbid : null,
    };
  }
}
