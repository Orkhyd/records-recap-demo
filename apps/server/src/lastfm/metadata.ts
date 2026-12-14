import type { ReleaseType } from "@records-recap/shared";
import { errorMessage } from "../http.ts";
import type { LastfmClient } from "./client.ts";
import type { AlbumMeta } from "./detector.ts";
import type { MusicBrainzClient } from "./musicbrainz.ts";

export interface ResolvedAlbumMeta extends AlbumMeta {
  coverUrl: string | null;
  mbid: string | null;
  releaseYear: number | null;
  releaseType: ReleaseType | null;
}

interface CacheEntry {
  meta: ResolvedAlbumMeta | null;
  expiresAt: number;
}

export interface AlbumMetadataResolverOptions {
  lastfm: Pick<LastfmClient, "getAlbumInfo"> | null;
  musicbrainz:
    | (Pick<MusicBrainzClient, "lookupRelease"> &
        Partial<Pick<MusicBrainzClient, "getReleaseDurationSec" | "lookupReleaseByUrl">>)
    | null;
  minTracks?: number;
  now?: () => number;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  onWarning?: (message: string) => void;
}

export class AlbumMetadataResolver {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly now: () => number;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;
  private readonly warn: (message: string) => void;

  constructor(private readonly options: AlbumMetadataResolverOptions) {
    this.now = options.now ?? Date.now;
    this.positiveTtlMs = options.positiveTtlMs ?? 24 * 60 * 60 * 1000;
    this.negativeTtlMs = options.negativeTtlMs ?? 30 * 60 * 1000;
    this.warn = options.onWarning ?? ((message) => console.error(message));
  }

  async resolve(
    cacheKey: string,
    artist: string,
    album: string,
    observedTracks?: number,
    releaseUrl?: string | null,
  ): Promise<ResolvedAlbumMeta | null> {
    const cached = this.cache.get(cacheKey);
    const stalePartial =
      cached?.meta !== null &&
      cached?.meta !== undefined &&
      observedTracks !== undefined &&
      (cached.meta.trackCount ?? 0) < observedTracks;
    if (cached && cached.expiresAt > this.now() && !stalePartial) {
      return cached.meta;
    }
    const meta = await this.fetchMeta(artist, album, observedTracks, releaseUrl);
    this.cache.set(cacheKey, {
      meta,
      expiresAt: this.now() + (meta ? this.positiveTtlMs : this.negativeTtlMs),
    });
    return meta;
  }

  clearNegativeCache(): void {
    for (const [key, entry] of this.cache) {
      if (entry.meta === null) {
        this.cache.delete(key);
      }
    }
  }

  async enrichRelease(
    artist: string,
    album: string,
  ): Promise<{ releaseYear: number | null; releaseType: ReleaseType | null } | null> {
    if (!this.options.musicbrainz) {
      return null;
    }
    try {
      const release = await this.options.musicbrainz.lookupRelease(artist, album);
      return release
        ? { releaseYear: release.releaseYear, releaseType: release.releaseType }
        : null;
    } catch (error) {
      this.warn(`MusicBrainz enrichment failed: ${errorMessage(error)}`);
      return null;
    }
  }

  private async fetchMeta(
    artist: string,
    album: string,
    observedTracks?: number,
    releaseUrl?: string | null,
  ): Promise<ResolvedAlbumMeta | null> {
    const info = this.options.lastfm ? await this.options.lastfm.getAlbumInfo(artist, album) : null;
    let meta: ResolvedAlbumMeta = {
      trackCount: info?.trackCount ?? null,
      durationSec: info?.durationSec ?? null,
      coverUrl: info?.coverUrl ?? null,
      mbid: info?.mbid ?? null,
      releaseYear: null,
      releaseType: null,
    };
    const count = meta.trackCount ?? 0;
    const needsFallback =
      count <= 0 || count < 4 || (observedTracks !== undefined && count < observedTracks);
    if (needsFallback && this.options.musicbrainz) {
      try {
        const byUrl =
          releaseUrl && this.options.musicbrainz.lookupReleaseByUrl
            ? await this.options.musicbrainz.lookupReleaseByUrl(releaseUrl)
            : null;
        const release =
          byUrl && (byUrl.trackCount !== null || byUrl.isSingle)
            ? byUrl
            : ((await this.options.musicbrainz.lookupRelease(artist, album)) ?? byUrl);
        if (release) {
          const resolvedTrackCount =
            release.trackCount !== null && release.trackCount >= count
              ? release.trackCount
              : meta.trackCount;
          meta = {
            ...meta,
            trackCount: resolvedTrackCount,
            mbid: meta.mbid ?? release.mbid,
            releaseYear: release.releaseYear,
            releaseType: release.releaseType,
            ...(release.isSingle ? { isSingle: true } : {}),
          };
        }
      } catch (error) {
        if (count <= 0) {
          throw error;
        }
        this.warn(`MusicBrainz lookup failed: ${errorMessage(error)}`);
      }
    }
    const minTracks = this.options.minTracks ?? 4;
    const resolvedCount = meta.trackCount ?? 0;
    if (
      !meta.isSingle &&
      resolvedCount > 0 &&
      resolvedCount < minTracks &&
      meta.durationSec === null &&
      meta.mbid &&
      this.options.musicbrainz?.getReleaseDurationSec
    ) {
      meta = {
        ...meta,
        durationSec: await this.options.musicbrainz.getReleaseDurationSec(meta.mbid),
      };
    }
    return (meta.trackCount ?? 0) > 0 || meta.isSingle ? meta : null;
  }
}
