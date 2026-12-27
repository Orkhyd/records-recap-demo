import type { AlbumPlays } from "../chart/picker.ts";
import { defaultFetch, type FetchLike, isHttpUrl, timeoutSignal } from "../http.ts";
import type { LastfmTrack, RecentTracksResult } from "../lastfm/client.ts";
import type { FreshRelease } from "../library/discover.ts";
import type { WeeklyExploration } from "../library/weekly-mix.ts";

export interface ListenBrainzClientOptions {
  username: string;
  token?: string | null;
  fetch?: FetchLike;
  baseUrl?: string;
  pageSize?: number;
  maxPages?: number;
}

export class ListenBrainzError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "ListenBrainzError";
  }
}

interface RawAdditionalInfo {
  release_artist_name?: string | null;
  release_artist_names?: string[] | null;
  albumartist?: string | null;
  spotify_album_id?: string | null;
  release_url?: string | null;
  album_url?: string | null;
}

interface RawTrackMetadata {
  artist_name?: string;
  track_name?: string;
  release_name?: string;
  additional_info?: RawAdditionalInfo | null;
  mbid_mapping?: {
    caa_id?: number | string | null;
    caa_release_mbid?: string | null;
  } | null;
}

interface RawListen {
  listened_at?: number;
  playing_now?: boolean;
  track_metadata?: RawTrackMetadata;
}

interface RawListensPayload {
  payload?: { listens?: RawListen[] };
}

interface RawAlbumStatsPayload {
  payload?: {
    release_groups?: Array<{
      artist_name?: string | null;
      release_group_name?: string | null;
      listen_count?: number;
    }>;
  };
}

interface RawFreshReleases {
  payload?: {
    releases?: Array<{
      artist_credit_name?: string | null;
      release_name?: string | null;
      release_date?: string | null;
      release_group_mbid?: string | null;
      release_group_primary_type?: string | null;
      release_group_secondary_type?: string | null;
      caa_release_mbid?: string | null;
      confidence?: number | null;
    }>;
  };
}

interface RawPlaylist {
  playlist?: {
    title?: string;
    date?: string;
    identifier?: string;
    track?: Array<{
      title?: string;
      creator?: string;
      album?: string;
      duration?: number | null;
      identifier?: string[] | string;
    }>;
  };
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
const MAX_PAGE_SIZE = 1000;

function coverFromMapping(mapping: RawTrackMetadata["mbid_mapping"]): string | null {
  const release = mapping?.caa_release_mbid;
  const caaId = mapping?.caa_id;
  if (!release || caaId === undefined || caaId === null || caaId === "") {
    return null;
  }
  return `https://coverartarchive.org/release/${encodeURIComponent(release)}/${encodeURIComponent(String(caaId))}-500.jpg`;
}

function pickAlbumArtist(meta: RawTrackMetadata | undefined): string {
  const info = meta?.additional_info;
  const fromRelease = info?.release_artist_name?.trim();
  if (fromRelease) {
    return fromRelease;
  }
  const fromReleaseList = info?.release_artist_names
    ?.map((name) => name.trim())
    .filter(Boolean)
    .join(", ");
  if (fromReleaseList) {
    return fromReleaseList;
  }
  const fromAlbumArtist = info?.albumartist?.trim();
  if (fromAlbumArtist) {
    return fromAlbumArtist;
  }
  return meta?.artist_name?.trim() ?? "";
}

const SPOTIFY_ALBUM_ID = /^[A-Za-z0-9]{22}$/;

function pickReleaseUrl(meta: RawTrackMetadata | undefined): string | null {
  const info = meta?.additional_info;
  const spotify = info?.spotify_album_id?.trim();
  if (spotify) {
    if (isHttpUrl(spotify)) {
      return spotify;
    }
    if (SPOTIFY_ALBUM_ID.test(spotify)) {
      return `https://open.spotify.com/album/${spotify}`;
    }
  }
  for (const candidate of [info?.release_url, info?.album_url]) {
    const url = candidate?.trim();
    if (isHttpUrl(url)) {
      return url;
    }
  }
  return null;
}

function parseListen(raw: RawListen, nowPlaying: boolean): LastfmTrack | null {
  const meta = raw.track_metadata;
  const name = meta?.track_name?.trim();
  const artist = pickAlbumArtist(meta);
  if (!name || !artist) {
    return null;
  }
  const seconds = typeof raw.listened_at === "number" ? raw.listened_at : null;
  return {
    artist,
    album: meta?.release_name?.trim() ?? "",
    name,
    playedAt: !nowPlaying && seconds !== null && Number.isFinite(seconds) ? seconds * 1000 : null,
    nowPlaying,
    coverUrl: coverFromMapping(meta?.mbid_mapping),
    releaseUrl: pickReleaseUrl(meta),
  };
}

export class ListenBrainzClient {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly pageSize: number;
  private readonly maxPages: number;

  constructor(private readonly options: ListenBrainzClientOptions) {
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.baseUrl = (options.baseUrl ?? "https://api.listenbrainz.org").replace(/\/+$/, "");
    this.pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, options.pageSize ?? MAX_PAGE_SIZE));
    this.maxPages = options.maxPages ?? 5;
  }

  private async request<T>(
    path: string,
    params: Record<string, string>,
    scope: "user" | "stats/user" | "playlist" = "user",
  ): Promise<T> {
    const owner = scope === "playlist" ? "" : `${encodeURIComponent(this.options.username)}/`;
    const url = new URL(`${this.baseUrl}/1/${scope}/${owner}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      "User-Agent": "records-recap/0.1",
      Accept: "application/json",
    };
    if (this.options.token) {
      headers.Authorization = `Token ${this.options.token}`;
    }
    const response = await this.fetchImpl(url.toString(), { headers, signal: timeoutSignal() });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const detail =
        body && typeof body === "object" && "error" in body ? String(body.error) : null;
      throw new ListenBrainzError(
        `ListenBrainz request failed (${response.status})${detail ? `: ${detail}` : ""}`,
        response.status,
      );
    }
    if (!body || typeof body !== "object") {
      throw new ListenBrainzError(
        `ListenBrainz returned an invalid response (${response.status})`,
        null,
      );
    }
    return body as T;
  }

  async getAlbumPlays(): Promise<AlbumPlays[]> {
    const body = await this.request<RawAlbumStatsPayload>(
      "release-groups",
      { range: "all_time", count: String(MAX_PAGE_SIZE) },
      "stats/user",
    );
    return (body.payload?.release_groups ?? []).flatMap((group) => {
      const title = group.release_group_name?.trim();
      return title
        ? [{ artist: group.artist_name?.trim() ?? "", title, plays: group.listen_count ?? 0 }]
        : [];
    });
  }

  async getFreshReleases(): Promise<FreshRelease[]> {
    const body = await this.request<RawFreshReleases>("fresh_releases", {
      past: "true",
      future: "true",
      days: "30",
    });
    return (body.payload?.releases ?? []).flatMap((raw) => {
      const artist = raw.artist_credit_name?.trim();
      const title = raw.release_name?.trim();
      const date = raw.release_date ?? "";
      if (!artist || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return [];
      }
      return [
        {
          artist,
          title,
          date,
          type: raw.release_group_primary_type ?? null,
          extraType: raw.release_group_secondary_type ?? null,
          releaseGroupId: raw.release_group_mbid ?? null,
          coverUrl: raw.caa_release_mbid
            ? `https://coverartarchive.org/release/${encodeURIComponent(raw.caa_release_mbid)}/front-250`
            : null,
          confidence: raw.confidence ?? 0,
        },
      ];
    });
  }

  async getWeeklyExploration(): Promise<WeeklyExploration | null> {
    const created = await this.request<{ playlists?: RawPlaylist[] }>("playlists/createdfor", {
      count: "25",
    });
    const latest = (created.playlists ?? [])
      .flatMap(({ playlist }) => {
        const id = playlist?.identifier?.match(UUID)?.[0];
        const week = playlist?.title?.match(/^Weekly Exploration .*(\d{4}-\d{2}-\d{2})/)?.[1];
        return id && week ? [{ id, week }] : [];
      })
      .sort((a, b) => b.week.localeCompare(a.week))[0];
    if (!latest) {
      return null;
    }
    const body = await this.request<RawPlaylist>(latest.id, {}, "playlist");
    const tracks = (body.playlist?.track ?? []).flatMap((raw) => {
      const artist = raw.creator?.trim();
      const title = raw.title?.trim();
      return artist && title
        ? [
            {
              artist,
              title,
              album: raw.album?.trim() || title,
              lengthSec: raw.duration ? raw.duration / 1000 : null,
              recordingId: [raw.identifier ?? []].flat()[0]?.match(UUID)?.[0] ?? null,
            },
          ]
        : [];
    });
    return { week: latest.week, tracks };
  }

  async getListensAfter(minTs: number | null): Promise<LastfmTrack[]> {
    const body = await this.request<RawListensPayload>("listens", {
      ...(minTs === null ? {} : { min_ts: String(Math.floor(minTs)) }),
      count: String(this.pageSize),
    });
    return (body.payload?.listens ?? []).flatMap((raw) => {
      const parsed = parseListen(raw, false);
      return parsed && parsed.playedAt !== null ? [parsed] : [];
    });
  }

  async getPlayingNow(): Promise<LastfmTrack | null> {
    const body = await this.request<RawListensPayload>("playing-now", {});
    const raw = body.payload?.listens?.[0];
    return raw ? parseListen(raw, true) : null;
  }

  async getRecentTracksSince(fromTs: number | null): Promise<RecentTracksResult> {
    const collected: LastfmTrack[] = [];
    let cursor = fromTs === null ? null : Math.floor(fromTs);
    for (let page = 0; page < this.maxPages; page += 1) {
      const listens = await this.getListensAfter(cursor);
      collected.push(...listens);
      const newest = listens.reduce((max, track) => Math.max(max, track.playedAt ?? 0), 0);
      if (cursor === null || listens.length < this.pageSize || newest <= cursor * 1000) {
        break;
      }
      cursor = Math.floor(newest / 1000);
    }
    const nowPlaying = await this.getPlayingNow();
    return { tracks: collected, nowPlaying };
  }
}
