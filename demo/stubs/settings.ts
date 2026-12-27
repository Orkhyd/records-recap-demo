import { browser } from "./wxt-browser.ts";

export interface Settings {
  serverUrl: string;
  apiToken: string;
  diaryListUrl: string;
  desktopNotifications: boolean;
  pollMinutes: number;
}

export const DEMO_DIARY_URL = "https://rateyourmusic.com/list/demo-listener/2026-listeners-diary/";

export const DEFAULT_SETTINGS: Settings = {
  serverUrl:
    typeof globalThis.location !== "undefined" && globalThis.location.origin
      ? globalThis.location.origin
      : "https://records-recap-demo.orkhyd.com",
  apiToken: "",
  diaryListUrl: DEMO_DIARY_URL,
  desktopNotifications: true,
  pollMinutes: 5,
};

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

export function validateSettings(settings: Settings): Settings {
  const server = new URL(settings.serverUrl);
  if (!["http:", "https:"].includes(server.protocol) || server.username || server.password) {
    throw new Error("Server URL must be an HTTP(S) URL without credentials.");
  }
  if (server.protocol === "http:" && !isLoopbackHost(server.hostname)) {
    throw new Error("Server URL must use HTTPS (plain HTTP is only allowed for localhost).");
  }
  if (settings.diaryListUrl) {
    const diary = new URL(settings.diaryListUrl);
    if (diary.origin !== "https://rateyourmusic.com" || !/^\/lists?\//.test(diary.pathname)) {
      throw new Error("Diary URL must be a rateyourmusic.com list URL.");
    }
  }
  if (
    !Number.isFinite(settings.pollMinutes) ||
    settings.pollMinutes < 1 ||
    settings.pollMinutes > 1440
  ) {
    throw new Error("Poll interval must be between 1 and 1440 minutes.");
  }
  return {
    ...settings,
    serverUrl: server.href.replace(/\/+$/, ""),
    apiToken: settings.apiToken.trim(),
  };
}

export async function getSettings(): Promise<Settings> {
  const stored = (await browser.storage.local.get("settings")) as { settings?: Partial<Settings> };
  return { ...DEFAULT_SETTINGS, ...stored.settings };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ settings: validateSettings(settings) });
}
