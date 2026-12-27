import { type ReleaseType, stripEditionNoise } from "@records-recap/shared";
import { defaultFetch, type FetchLike, isHttpUrl, timeoutSignal } from "../http.ts";
import type { ReleaseGroup } from "../library/store.ts";

export interface MusicBrainzRelease {
  mbid: string | null;
  trackCount: number | null;
  releaseYear: number | null;
  releaseType: ReleaseType | null;
  isSingle?: boolean;
}

export interface MusicBrainzClientOptions {
  userAgent?: string;
  fetch?: FetchLike;
  baseUrl?: string;
  minIntervalMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface RawRelease {
  id?: string;
  score?: number;
  date?: string;
  "track-count"?: number;
  "artist-credit"?: Array<{ name?: string; artist?: { name?: string } }>;
  media?: Array<{ "track-count"?: number }>;
  "release-group"?: RawReleaseGroup;
}

interface RawReleaseGroup {
  id?: string;
  title?: string;
  score?: number;
  "artist-credit"?: Array<{ name?: string; joinphrase?: string }>;
  "first-release-date"?: string;
  "primary-type"?: string;
  "secondary-types"?: string[];
}

interface RawUrlLookup {
  relations?: Array<{
    "target-type"?: string;
    release?: { id?: string };
  }>;
}

function normalizeLookupUrl(rawUrl: string): string | null {
  if (!isHttpUrl(rawUrl)) {
    return null;
  }
  const parsed = new URL(rawUrl);
  if (parsed.hostname === "open.spotify.com") {
    return `https://open.spotify.com${parsed.pathname.replace(/\/+$/, "")}`;
  }
  return parsed.toString();
}

function isPrimarySingle(primary: string | undefined): boolean {
  return primary?.toLowerCase() === "single";
}

function escapeLucene(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function releaseTitleCandidates(title: string): string[] {
  const trimmed = title.trim();
  const stripped = stripEditionNoise(trimmed);
  return stripped && stripped !== trimmed ? [trimmed, stripped] : [trimmed];
}

function normalizeName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function fuzzyArtistTerms(artist: string): string {
  return normalizeName(artist)
    .split(" ")
    .filter((token) => token.length > 0)
    .map((token) => (token.length >= 3 ? `${token}~` : token))
    .join(" ");
}

function creditMatchesArtist(release: RawRelease, artist: string): boolean {
  const wanted = ` ${normalizeName(artist)} `;
  return (release["artist-credit"] ?? []).some((credit) =>
    [credit.name, credit.artist?.name].some((name) => {
      const normalized = name ? normalizeName(name) : "";
      return normalized.length > 0 && wanted.includes(` ${normalized} `);
    }),
  );
}

function parseYear(date: string | undefined): number | null {
  const match = date?.match(/^(\d{4})/);
  return match?.[1] ? Number(match[1]) : null;
}

function mapReleaseType(primary: string | undefined, secondary: string[]): ReleaseType {
  if (secondary.some((type) => type.toLowerCase() === "mixtape/street")) {
    return "mixtape";
  }
  switch (primary?.toLowerCase()) {
    case "album":
      return "album";
    case "ep":
      return "ep";
    default:
      return "other";
  }
}

function toReleaseGroup(raw: RawReleaseGroup | undefined): ReleaseGroup | null {
  if (!raw?.id || !raw.title) {
    return null;
  }
  return {
    id: raw.id,
    title: raw.title,
    artist: (raw["artist-credit"] ?? [])
      .map((credit) => `${credit.name ?? ""}${credit.joinphrase ?? ""}`)
      .join(""),
    year: parseYear(raw["first-release-date"]),
    type: raw["primary-type"] ?? null,
  };
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) {
    return 0;
  }
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  return 0;
}

export class MusicBrainzClient {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private lastRequestAt = 0;

  constructor(options: MusicBrainzClientOptions = {}) {
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.baseUrl = options.baseUrl ?? "https://musicbrainz.org/ws/2";
    this.userAgent =
      options.userAgent ?? "records-recap/0.1 ( https://github.com/records-recap/records-recap )";
    this.minIntervalMs = options.minIntervalMs ?? 1100;
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.retryBaseMs = Math.max(0, options.retryBaseMs ?? 1500);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  private async throttle(): Promise<void> {
    const wait = this.lastRequestAt + this.minIntervalMs - this.now();
    if (wait > 0) {
      await this.sleep(wait);
    }
    this.lastRequestAt = this.now();
  }

  private async requestJson<T>(url: URL, allowNotFound = false): Promise<T | null> {
    for (let attempt = 0; ; attempt += 1) {
      await this.throttle();
      const response = await this.fetchImpl(url.toString(), {
        headers: { "User-Agent": this.userAgent, Accept: "application/json" },
        signal: timeoutSignal(),
      });
      if (allowNotFound && response.status === 404) {
        return null;
      }
      if ((response.status === 503 || response.status === 429) && attempt < this.maxRetries) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        const backoffMs = this.retryBaseMs * 2 ** attempt;
        await this.sleep(Math.max(retryAfterMs, backoffMs));
        continue;
      }
      if (!response.ok) {
        throw new Error(`MusicBrainz request failed (${response.status})`);
      }
      return (await response.json()) as T;
    }
  }

  async getReleaseDurationSec(mbid: string): Promise<number | null> {
    const url = new URL(`${this.baseUrl}/release/${encodeURIComponent(mbid)}`);
    url.searchParams.set("inc", "recordings");
    url.searchParams.set("fmt", "json");
    const body = await this.requestJson<{
      media?: Array<{ tracks?: Array<{ length?: number | null }> }>;
    }>(url, true);
    if (!body) {
      return null;
    }
    const totalMs = (body.media ?? [])
      .flatMap((medium) => medium.tracks ?? [])
      .reduce((sum, track) => sum + (typeof track.length === "number" ? track.length : 0), 0);
    return totalMs > 0 ? Math.round(totalMs / 1000) : null;
  }

  async lookupReleaseByUrl(releaseUrl: string): Promise<MusicBrainzRelease | null> {
    const resource = normalizeLookupUrl(releaseUrl);
    if (!resource) {
      return null;
    }
    const urlLookup = new URL(`${this.baseUrl}/url`);
    urlLookup.searchParams.set("resource", resource);
    urlLookup.searchParams.set("inc", "release-rels");
    urlLookup.searchParams.set("fmt", "json");
    const urlBody = await this.requestJson<RawUrlLookup>(urlLookup, true);
    const releaseId = (urlBody?.relations ?? []).find(
      (relation) => relation["target-type"] === "release" && relation.release?.id,
    )?.release?.id;
    if (!releaseId) {
      return null;
    }
    const releaseLookup = new URL(`${this.baseUrl}/release/${encodeURIComponent(releaseId)}`);
    releaseLookup.searchParams.set("inc", "media+release-groups");
    releaseLookup.searchParams.set("fmt", "json");
    const release = await this.requestJson<RawRelease>(releaseLookup, true);
    if (!release) {
      return null;
    }
    const totalTracks = (release.media ?? []).reduce(
      (sum, medium) =>
        sum + (typeof medium["track-count"] === "number" ? medium["track-count"] : 0),
      0,
    );
    const group = release["release-group"];
    const single = isPrimarySingle(group?.["primary-type"]);
    return {
      mbid: release.id ?? releaseId,
      trackCount: totalTracks > 0 ? totalTracks : null,
      releaseYear: parseYear(group?.["first-release-date"]) ?? parseYear(release.date),
      releaseType: group
        ? mapReleaseType(group["primary-type"], group["secondary-types"] ?? [])
        : null,
      ...(single ? { isSingle: true } : {}),
    };
  }

  async getReleaseGroup(releaseMbid: string): Promise<ReleaseGroup | null> {
    const url = new URL(`${this.baseUrl}/release/${encodeURIComponent(releaseMbid)}`);
    url.searchParams.set("inc", "release-groups+artist-credits");
    url.searchParams.set("fmt", "json");
    const release = await this.requestJson<RawRelease>(url, true);
    return toReleaseGroup(release?.["release-group"]);
  }

  async searchReleaseGroups(artist: string, title: string): Promise<ReleaseGroup[]> {
    for (const candidate of releaseTitleCandidates(title)) {
      const url = new URL(`${this.baseUrl}/release-group/`);
      url.searchParams.set(
        "query",
        `releasegroup:"${escapeLucene(candidate)}" AND artist:(${fuzzyArtistTerms(artist) || `"${escapeLucene(artist)}"`})`,
      );
      url.searchParams.set("fmt", "json");
      url.searchParams.set("limit", "10");
      const body = await this.requestJson<{ "release-groups"?: RawReleaseGroup[] }>(url);
      const found = (body?.["release-groups"] ?? [])
        .filter((group) => (group.score ?? 0) >= 60)
        .flatMap((group) => toReleaseGroup(group) ?? []);
      if (found.length > 0) {
        return found;
      }
    }
    return [];
  }

  private async searchReleases(query: string): Promise<RawRelease[]> {
    const url = new URL(`${this.baseUrl}/release/`);
    url.searchParams.set("query", query);
    url.searchParams.set("fmt", "json");
    url.searchParams.set("limit", "10");
    const body = await this.requestJson<{ releases?: RawRelease[] }>(url);
    return (body?.releases ?? []).filter((release) => (release.score ?? 0) >= 70);
  }

  async lookupRelease(artist: string, title: string): Promise<MusicBrainzRelease | null> {
    const titles = releaseTitleCandidates(title);
    const exactArtist = `artist:"${escapeLucene(artist)}"`;
    let releases: RawRelease[] = [];
    for (const candidate of titles) {
      releases = await this.searchReleases(
        `release:"${escapeLucene(candidate)}" AND ${exactArtist}`,
      );
      if (releases.length > 0) {
        break;
      }
    }
    const fuzzyTerms = fuzzyArtistTerms(artist);
    if (releases.length === 0 && fuzzyTerms) {
      for (const candidate of titles) {
        releases = (
          await this.searchReleases(
            `release:"${escapeLucene(candidate)}" AND artist:(${fuzzyTerms})`,
          )
        ).filter((release) => creditMatchesArtist(release, artist));
        if (releases.length > 0) {
          break;
        }
      }
    }
    const best = releases[0];
    if (!best) {
      return null;
    }
    const groupId = best["release-group"]?.id;
    const siblings = releases.filter(
      (release) => groupId === undefined || release["release-group"]?.id === groupId,
    );
    const years = siblings.flatMap((release) => {
      const year = parseYear(release.date);
      return year === null ? [] : [year];
    });
    const group = best["release-group"];
    const trackCount = best["track-count"];
    const single = isPrimarySingle(group?.["primary-type"]);
    return {
      mbid: best.id ?? null,
      trackCount: typeof trackCount === "number" && trackCount > 0 ? trackCount : null,
      releaseYear: years.length > 0 ? Math.min(...years) : null,
      releaseType: group
        ? mapReleaseType(group["primary-type"], group["secondary-types"] ?? [])
        : null,
      ...(single ? { isSingle: true } : {}),
    };
  }
}
