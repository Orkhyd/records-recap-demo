import type { PageMessage, PageResponse } from "../../apps/extension/src/lib/messages.ts";

export interface DemoBrowserBridge {
  onMessage(message: PageMessage | { type: "REFRESH_BADGE" }): Promise<PageResponse>;
  onOpenTab(url: string): Promise<void>;
}

const STORAGE_PREFIX = "records-recap-demo:ext:";
let bridge: DemoBrowserBridge | null = null;

export function connectDemoBrowserBridge(next: DemoBrowserBridge): void {
  bridge = next;
}

function readLocal(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(`${STORAGE_PREFIX}${key}`);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
  } catch {}
}

export const browser = {
  storage: {
    local: {
      async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
        if (typeof keys === "string") {
          const v = readLocal(keys);
          return v === undefined ? {} : { [keys]: v };
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            const v = readLocal(key);
            if (v !== undefined) out[key] = v;
          }
          return out;
        }
        return {};
      },
      async set(items: Record<string, unknown>): Promise<void> {
        for (const [key, value] of Object.entries(items)) {
          writeLocal(key, value);
        }
      },
    },
  },
  tabs: {
    async create(props: { url?: string }): Promise<{ id: number; url?: string }> {
      if (props.url && bridge) {
        await bridge.onOpenTab(props.url);
      }
      return { id: 1, url: props.url };
    },
  },
  runtime: {
    async sendMessage(message: PageMessage | { type: "REFRESH_BADGE" }): Promise<PageResponse> {
      if (!bridge) {
        return { ok: false, error: "Demo browser bridge is not connected yet." };
      }
      return bridge.onMessage(message);
    },
  },
};
