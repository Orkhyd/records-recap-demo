import { errorMessage } from "./http.ts";
import type { Notifier } from "./notifier/types.ts";

export interface PollHealthMonitorOptions {
  notifier: Pick<Notifier, "alert">;
  sourceName: string;
  threshold?: number;
  onWarning?: (message: string) => void;
}

export class PollHealthMonitor {
  private consecutiveFailures = 0;
  private alerted = false;
  private readonly threshold: number;
  private readonly warn: (message: string) => void;

  constructor(private readonly options: PollHealthMonitorOptions) {
    this.threshold = Math.max(1, options.threshold ?? 3);
    this.warn = options.onWarning ?? ((message) => console.error(message));
  }

  get failures(): number {
    return this.consecutiveFailures;
  }

  async recordFailure(error: unknown): Promise<void> {
    this.consecutiveFailures += 1;
    if (this.alerted || this.consecutiveFailures < this.threshold) {
      return;
    }
    this.alerted = await this.send(
      `⚠️ ${this.options.sourceName} polling has failed ${this.consecutiveFailures} times in a row, so finished albums won't be detected.\nLast error: ${errorMessage(error)}`,
    );
  }

  async recordSuccess(): Promise<void> {
    const wasAlerted = this.alerted;
    const failures = this.consecutiveFailures;
    this.consecutiveFailures = 0;
    this.alerted = false;
    if (wasAlerted) {
      await this.send(
        `✅ ${this.options.sourceName} polling recovered after ${failures} failed attempts.`,
      );
    }
  }

  private async send(text: string): Promise<boolean> {
    try {
      await this.options.notifier.alert(text);
      return true;
    } catch (error) {
      this.warn(`Poll health alert failed: ${errorMessage(error)}`);
      return false;
    }
  }
}
