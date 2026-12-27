import type { PendingAlbumItem } from "@records-recap/shared";
import type { Acquisition } from "../library/store.ts";

export interface MissingAlbumPrompt {
  artist: string;
  title: string;
  tracksScrobbled: number;
  harmonyUrl: string;
  releaseUrl: string | null;
}

export interface Notifier {
  readonly enabled: boolean;
  notify(item: PendingAlbumItem): Promise<void>;
  suggestRelisten(item: PendingAlbumItem): Promise<void>;
  notifyMissingMetadata(item: MissingAlbumPrompt): Promise<void>;
  dismissMissingMetadata?(albumKey: string, fallbackText?: string): Promise<void>;
  alert(text: string, options?: { silent?: boolean }): Promise<void>;
  askRelease(item: Acquisition, options?: { silent?: boolean }): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}
