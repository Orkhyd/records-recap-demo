import type { Notifier } from "./types.ts";

export class NoopNotifier implements Notifier {
  readonly enabled = false;

  async notify(): Promise<void> {}

  async suggestRelisten(): Promise<void> {}

  async notifyMissingMetadata(): Promise<void> {}

  async dismissMissingMetadata(): Promise<void> {}

  async alert(): Promise<void> {}

  async askRelease(): Promise<void> {}

  start(): void {}

  async stop(): Promise<void> {}
}
