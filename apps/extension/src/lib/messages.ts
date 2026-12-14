import type {
  ChartAlbumEntry,
  ChartKey,
  DiaryAppendItem,
  HalfStarScore,
  KnownAlbumEntry,
  ReleaseType,
} from "@records-recap/shared";

export interface ReleaseContext {
  kind: "release";
  rymUrl: string;
  rymReleaseId: string | null;
  releaseYear: number | null;
  releaseType: ReleaseType;
  artist: string | null;
  title: string;
}

export interface DiaryContext {
  kind: "diary";
  url: string;
  lastDateLabel: string | null;
  isLastPage: boolean;
}

export type PageContext = ReleaseContext | DiaryContext | { kind: "other"; url: string };

export interface ScannedListResult {
  albums: KnownAlbumEntry[];
  pagesScanned: number;
  stoppedEarly: boolean;
}

export interface ScannedChartResult {
  charts: { chart: ChartKey; albums: ChartAlbumEntry[] }[];
  ratings: "complete" | "partial" | "signed-out";
}

export type PageMessage =
  | { type: "GET_PAGE_CONTEXT" }
  | { type: "HIGHLIGHT_RATING" | "APPLY_RATING"; score: HalfStarScore }
  | { type: "INSPECT_DIARY_LAST_DATE" }
  | { type: "SCAN_LIST_PAGE" }
  | { type: "SCAN_ALL_LIST_PAGES" }
  | { type: "SCAN_TOP_CHARTS" }
  | { type: "PREPARE_DIARY_APPEND"; mode: "date"; dateLabel: string; blurb: string }
  | { type: "PREPARE_DIARY_APPEND"; mode: "release"; item: DiaryAppendItem };

export type PageResponse =
  | {
      ok: true;
      context?: PageContext;
      message?: string;
      applied?: boolean;
      scanned?: ScannedListResult;
      charts?: ScannedChartResult;
    }
  | { ok: false; error: string };

export function isPageMessage(value: unknown): value is PageMessage {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  return [
    "GET_PAGE_CONTEXT",
    "HIGHLIGHT_RATING",
    "APPLY_RATING",
    "INSPECT_DIARY_LAST_DATE",
    "SCAN_LIST_PAGE",
    "SCAN_ALL_LIST_PAGES",
    "SCAN_TOP_CHARTS",
    "PREPARE_DIARY_APPEND",
  ].includes(String(value.type));
}
