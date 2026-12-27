import {
  buildRymSearchUrl,
  type HalfStarScore,
  type MarkRymSyncedPayload,
  normalizeAlbumKey,
  normalizeRymReleaseUrl,
  normalizeTextToken,
  type RymSyncItem,
  stripEditionNoise,
} from "@records-recap/shared";
import type { PageContext, ReleaseContext } from "./messages";

export type BarMessage =
  | { type: "BAR_QUEUE" }
  | { type: "BAR_SYNCED"; albumId: number; payload: MarkRymSyncedPayload }
  | { type: "BAR_GET"; artist: string; title: string };

export type BarReply =
  | { ok: true; items?: RymSyncItem[]; state?: string }
  | { ok: false; error: string };

export type BarView =
  | { kind: "hidden" }
  | { kind: "start"; count: number; next: RymSyncItem }
  | { kind: "find"; item: RymSyncItem }
  | { kind: "check"; item: RymSyncItem; release: ReleaseContext }
  | { kind: "rate"; item: RymSyncItem; release: ReleaseContext };

export function isBarMessage(value: unknown): value is BarMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    ["BAR_QUEUE", "BAR_SYNCED", "BAR_GET"].includes(String(value.type))
  );
}

export function isSameRelease(item: RymSyncItem, release: ReleaseContext): boolean {
  const { album } = item;
  if (album.rymReleaseId && release.rymReleaseId) {
    return album.rymReleaseId === release.rymReleaseId;
  }
  if (album.rymUrl) {
    return normalizeRymReleaseUrl(album.rymUrl) === normalizeRymReleaseUrl(release.rymUrl);
  }
  if (!release.artist) return false;
  const title = normalizeTextToken(stripEditionNoise(album.title));
  return (
    title !== "" &&
    normalizeAlbumKey(album.artist, album.title) ===
      normalizeAlbumKey(release.artist, release.title)
  );
}

export function barView(
  items: RymSyncItem[],
  context: PageContext,
  targetId: number | null,
  skipped: number[],
): BarView {
  const release = context.kind === "release" ? context : null;
  const match = release && items.find((item) => isSameRelease(item, release));
  if (release && match) return { kind: "rate", item: match, release };
  const left = items.filter((item) => !skipped.includes(item.album.id));
  const next = left[0];
  if (!next) return { kind: "hidden" };
  const target = left.find((item) => item.album.id === targetId);
  if (target && release) return { kind: "check", item: target, release };
  if (target) return { kind: "find", item: target };
  return { kind: "start", count: left.length, next };
}

export function nextItem(
  items: RymSyncItem[],
  doneId: number,
  skipped: number[],
): RymSyncItem | null {
  return items.find((item) => item.album.id !== doneId && !skipped.includes(item.album.id)) ?? null;
}

export function rymAddress(item: RymSyncItem): string {
  return (
    normalizeRymReleaseUrl(item.album.rymUrl ?? "") ??
    buildRymSearchUrl(item.album.artist, item.album.title)
  );
}

export function syncedPayload(release: ReleaseContext): MarkRymSyncedPayload {
  return {
    rymUrl: release.rymUrl,
    rymReleaseId: release.rymReleaseId,
    releaseYear: release.releaseYear,
    releaseType: release.releaseType,
  };
}

export function starsText(score: HalfStarScore): string {
  return `${(score / 2).toFixed(1)}★`;
}
