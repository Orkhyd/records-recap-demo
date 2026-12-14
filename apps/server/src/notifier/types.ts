import type { PendingAlbumItem } from "@records-recap/shared";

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
  alert(text: string): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}
