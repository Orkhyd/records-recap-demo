import type { Repository } from "../db/repository.ts";
import { errorMessage } from "../http.ts";
import type { Notifier } from "../notifier/types.ts";
import type { FetcherClient, MixTrack } from "./fetcher.ts";

export const MIX_CHECK_MS = 6 * 60 * 60 * 1000;
export const MIX_RETRY_MS = 30 * 60 * 1000;
export const MIX_POLL_MS = 60 * 1000;
export const STATE_MIX = "library_weekly_mix";

export interface WeeklyExploration {
  week: string;
  tracks: MixTrack[];
}

export interface WeeklyMixDeps {
  repo: Repository;
  source: { getWeeklyExploration(): Promise<WeeklyExploration | null> };
  fetcher: Pick<FetcherClient, "submitMix" | "status">;
  notifier: Pick<Notifier, "alert">;
  now?: () => number;
  onWarning?: (message: string) => void;
}

export class WeeklyMix {
  private nextAt = 0;
  private readonly now: () => number;

  constructor(private readonly deps: WeeklyMixDeps) {
    this.now = deps.now ?? Date.now;
  }

  async tick(): Promise<void> {
    if (this.now() < this.nextAt) {
      return;
    }
    this.nextAt = this.now() + MIX_RETRY_MS;
    try {
      this.nextAt = this.now() + (await this.check());
    } catch (error) {
      const warn = this.deps.onWarning ?? ((message: string) => console.error(message));
      warn(`Weekly mix failed: ${errorMessage(error)}`);
    }
  }

  private async check(): Promise<number> {
    const { repo, source, fetcher, notifier } = this.deps;
    const mix = await source.getWeeklyExploration();
    if (!mix || mix.tracks.length === 0) {
      return MIX_CHECK_MS;
    }
    const key = `weekly-${mix.week}`;
    if (repo.getState(STATE_MIX) === key) {
      return MIX_CHECK_MS;
    }
    const copy = await fetcher.status(key);
    if (copy.status === "running") {
      return MIX_POLL_MS;
    }
    if (copy.status === "ready") {
      repo.setState(STATE_MIX, key);
      await notifier.alert(
        `✨ Your "Recommended" playlist in Navidrome has ${copy.tracks} new tracks.`,
        { silent: true },
      );
      return MIX_CHECK_MS;
    }
    await fetcher.submitMix(key, mix.tracks);
    return copy.status === "failed" ? MIX_CHECK_MS : MIX_POLL_MS;
  }
}
