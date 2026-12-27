export interface Config {
  port: number;
  host: string;
  databasePath: string;
  apiToken: string | null;
  lastfmApiKey: string | null;
  lastfmUsername: string | null;
  listenbrainzUsername: string | null;
  listenbrainzToken: string | null;
  pollIntervalMs: number;
  pollAlertAfterFailures: number;
  telegramBotToken: string | null;
  telegramChatId: string | null;
  diaryTargetYear: number;
  allowedOrigins: string[];
  publicUrl: string | null;
  extensionXpiPath: string | null;
  lidarrUrl: string | null;
  lidarrApiKey: string | null;
  fetcherUrl: string | null;
  libraryMinScore: number;
  libraryChartPerWeek: number;
}

export type Env = Record<string, string | undefined>;

function readString(env: Env, key: string): string | null {
  const value = env[key]?.trim();
  return value ? value : null;
}

function readInt(env: Env, key: string, fallback: number, min: number): number {
  const raw = readString(env, key);
  if (raw === null) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`Invalid ${key}: expected an integer >= ${min}`);
  }
  return parsed;
}

export function loadConfig(env: Env = process.env): Config {
  if (readString(env, "LISTENBRAINZ_USERNAME") && !readString(env, "LISTENBRAINZ_TOKEN")) {
    throw new Error(
      "LISTENBRAINZ_TOKEN is required with LISTENBRAINZ_USERNAME: ListenBrainz blocks anonymous API calls",
    );
  }
  return {
    port: readInt(env, "PORT", 3456, 1),
    host: readString(env, "HOST") ?? "0.0.0.0",
    databasePath: readString(env, "DATABASE_PATH") ?? "./data/records-recap.db",
    apiToken: readString(env, "API_TOKEN"),
    lastfmApiKey: readString(env, "LASTFM_API_KEY"),
    lastfmUsername: readString(env, "LASTFM_USERNAME"),
    listenbrainzUsername: readString(env, "LISTENBRAINZ_USERNAME"),
    listenbrainzToken: readString(env, "LISTENBRAINZ_TOKEN"),
    pollIntervalMs: readInt(env, "POLL_INTERVAL_MS", 300_000, 1000),
    pollAlertAfterFailures: readInt(env, "POLL_ALERT_AFTER_FAILURES", 3, 1),
    telegramBotToken: readString(env, "TELEGRAM_BOT_TOKEN"),
    telegramChatId: readString(env, "TELEGRAM_CHAT_ID"),
    diaryTargetYear: readInt(env, "DIARY_TARGET_YEAR", 2026, 1000),
    allowedOrigins: (readString(env, "ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
    publicUrl: readString(env, "PUBLIC_URL")?.replace(/\/+$/, "") ?? null,
    extensionXpiPath: readString(env, "EXTENSION_XPI_PATH"),
    lidarrUrl: readString(env, "LIDARR_URL")?.replace(/\/+$/, "") ?? null,
    lidarrApiKey: readString(env, "LIDARR_API_KEY"),
    fetcherUrl: readString(env, "FETCHER_URL")?.replace(/\/+$/, "") ?? null,
    libraryMinScore: readInt(env, "LIBRARY_MIN_SCORE", 8, 1),
    libraryChartPerWeek: readInt(env, "LIBRARY_CHART_PER_WEEK", 5, 0),
  };
}

export function isLastfmConfigured(config: Config): boolean {
  return config.lastfmApiKey !== null && config.lastfmUsername !== null;
}

export function isListenbrainzConfigured(config: Config): boolean {
  return config.listenbrainzUsername !== null;
}

export type ScrobbleSourceKind = "listenbrainz" | "lastfm";

export function scrobbleSourceKind(config: Config): ScrobbleSourceKind | null {
  if (isListenbrainzConfigured(config)) {
    return "listenbrainz";
  }
  return isLastfmConfigured(config) ? "lastfm" : null;
}

export function isTelegramConfigured(config: Config): boolean {
  return config.telegramBotToken !== null && config.telegramChatId !== null;
}
