import { defaultFetch, type FetchLike, timeoutSignal } from "../http.ts";
import type { LidarrTrack } from "./lidarr.ts";

const REQUEST_TIMEOUT_MS = 60_000;

export interface CopyJob {
  key: string;
  artist: string;
  title: string;
  year: number | null;
  releaseId: string | null;
  releaseGroupId: string | null;
  tracks: LidarrTrack[];
}

export interface PlaylistFile {
  name: string;
  albums: { artist: string; title: string; key: string | null }[];
}

export interface MixTrack {
  artist: string;
  title: string;
  album: string;
  lengthSec: number | null;
  recordingId: string | null;
}

export type CopyStatus =
  | { status: "running" | "missing" | "unknown" }
  | { status: "ready"; source: string; tracks: number }
  | { status: "failed"; error: string };

export class FetcherClient {
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: { url: string; fetch?: FetchLike }) {
    this.fetchImpl = options.fetch ?? defaultFetch;
  }

  private async request<T>(path: string, body?: unknown): Promise<T | null> {
    const response = await this.fetchImpl(`${this.options.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: timeoutSignal(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404 && body === undefined) {
      return null;
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(`Downloader ${path} failed: ${detail?.error ?? response.status}`);
    }
    return (await response.json()) as T;
  }

  async submit(job: CopyJob): Promise<void> {
    await this.request("/jobs", job);
  }

  async submitMix(key: string, tracks: MixTrack[]): Promise<void> {
    await this.request("/mixes", { key, tracks });
  }

  async status(key: string): Promise<CopyStatus> {
    return (await this.request<CopyStatus>(`/jobs/${key}`)) ?? { status: "unknown" };
  }

  async hide(folder: string): Promise<void> {
    await this.request("/hide", { folder });
  }

  async tagged(folder: string): Promise<boolean> {
    return (await this.request<{ tagged: boolean }>("/tagged", { folder }))?.tagged ?? false;
  }

  async writePlaylists(playlists: PlaylistFile[]): Promise<void> {
    await this.request("/playlists", { playlists });
  }

  async swap(key: string, folders: string[]): Promise<void> {
    await this.request("/swap", { key, folders });
  }
}
