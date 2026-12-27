import {
  type AlbumRecord,
  type ChartKey,
  formatScoreSummary,
  HALF_STAR_SCORES,
  isChartKey,
  isHalfStarScore,
  normalizeAlbumKey,
  type PendingAlbumItem,
  parseRatingInput,
} from "@records-recap/shared";
import type { ChartDraw } from "../chart/picker.ts";
import type { Repository } from "../db/repository.ts";
import type { ChartAlbum } from "../db/rows.ts";
import {
  defaultFetch,
  errorMessage,
  type FetchLike,
  OUTBOUND_TIMEOUT_MS,
  timeoutSignal,
} from "../http.ts";
import type { LibraryAcquirer } from "../library/acquirer.ts";
import { type Acquisition, describeLibraryItem } from "../library/store.ts";
import { type PollResult, STATE_MB_MISSING_PREFIX } from "../poller.ts";
import { importRelisten } from "../relisten/importer.ts";
import type { MissingAlbumPrompt, Notifier } from "./types.ts";

export { buildHarmonyUrl } from "./harmony.ts";

export interface TelegramChat {
  id: number | string;
}

export interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  text?: string;
  photo?: unknown[];
  reply_to_message?: { message_id: number };
}

export interface TelegramCallbackQuery {
  id: string;
  data?: string;
  from?: { id: number | string };
  message?: TelegramMessage;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface TelegramNotifierOptions {
  botToken: string;
  chatId: string;
  repo: Repository;
  onPoll: () => Promise<PollResult>;
  onRelisten?: () => Promise<boolean>;
  onChartDraw?: (chart: ChartKey, excludeId?: number) => Promise<ChartDraw>;
  getLibrary?: () => Pick<
    LibraryAcquirer,
    "request" | "requestAlbum" | "choose" | "cancelChoice" | "list"
  > | null;
  extensionUrl?: string | null;
  createPageLink?: (() => string) | null;
  fetch?: FetchLike;
  baseUrl?: string;
  longPollSeconds?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onWarning?: (message: string) => void;
}

const STATE_OFFSET = "tg_offset";
const STATE_LAST_ALBUM = "tg_last_album";
const STATE_LAST_MESSAGE = "tg_last_msg";
const MESSAGE_KEY_PREFIX = "tg_msg_";
const MISSING_MESSAGE_KEY_PREFIX = "tg_mb_msg_";
const MISSING_ALBUM_KEY_PREFIX = "tg_mb_album_";
export const MESSAGE_KEYS_KEPT = 500;
const PENDING_CARDS_LIMIT = 5;
const RELISTEN_LINES_LIMIT = 20;
const RELISTEN_POSTPONE_MS = 7 * 24 * 60 * 60 * 1000;
export const RECHECK_CALLBACK = "p";
const CHART_NEXT = "tn";
const CHART_HEARD = "th";
const CHART_ADD = "ta";
const CHART_GET = "tg";
const GET_ALBUM = "g";
const GET_CHOICE = "gc";
const GET_CANCEL = "gx";
const LIBRARY_LINES_LIMIT = 15;

export function formatStars(score: number): string {
  return `${(score / 2).toFixed(1)}★`;
}

export function buildKeyboard(albumId: number): { inline_keyboard: InlineButton[][] } {
  const scoreButtons = HALF_STAR_SCORES.map((score) => ({
    text: formatStars(score),
    callback_data: `r:${albumId}:${score}`,
  }));
  return {
    inline_keyboard: [
      scoreButtons.slice(0, 5),
      scoreButtons.slice(5, 10),
      [
        { text: "Snooze", callback_data: `s:${albumId}` },
        { text: "Ignore", callback_data: `i:${albumId}` },
      ],
    ],
  };
}

export function buildRelistenKeyboard(albumId: number): { inline_keyboard: InlineButton[][] } {
  return {
    inline_keyboard: [
      ...buildKeyboard(albumId).inline_keyboard.slice(0, 2),
      [
        { text: "⬇️ Get", callback_data: `${GET_ALBUM}:${albumId}` },
        { text: "Not now", callback_data: `l:${albumId}` },
        { text: "Drop", callback_data: `i:${albumId}` },
      ],
    ],
  };
}

function albumLabel(album: Pick<AlbumRecord, "artist" | "title">): string {
  return `${album.artist} — ${album.title}`;
}

function buildChartLinks(album: ChartAlbum): InlineButton[] {
  return [
    { text: "RYM", url: album.rymUrl },
    ...(album.spotifyUrl ? [{ text: "Spotify", url: album.spotifyUrl }] : []),
    { text: "⬇️ Get", callback_data: `${CHART_GET}:${album.id}` },
  ];
}

export function buildChartKeyboard(album: ChartAlbum): { inline_keyboard: InlineButton[][] } {
  return {
    inline_keyboard: [
      buildChartLinks(album),
      [
        { text: "🎲 Another", callback_data: `${CHART_NEXT}:${album.id}` },
        { text: "Heard it", callback_data: `${CHART_HEARD}:${album.id}` },
        { text: "Add to list", callback_data: `${CHART_ADD}:${album.id}` },
      ],
    ],
  };
}

function chartName(chart: ChartKey, size: number): string {
  return chart === "all-time" ? `RYM's all-time top ${size}` : `RYM's top ${size} of ${chart}`;
}

export function formatChartPick(draw: Extract<ChartDraw, { kind: "pick" }>): string {
  const { album, unheard, total } = draw;
  const year = album.releaseYear === null ? "" : ` (${album.releaseYear})`;
  const lines = [
    `🎲 #${album.position} on ${chartName(album.chart, total)}`,
    `${albumLabel(album)}${year}`,
    `${unheard} of ${total} left to hear.`,
  ];
  if (draw.historyFailed) {
    lines.push("ListenBrainz didn't answer, so you may have played this one already.");
  }
  return lines.join("\n");
}

export function buildMissingMetadataKeyboard(harmonyUrl: string): {
  inline_keyboard: InlineButton[][];
} {
  return {
    inline_keyboard: [
      [{ text: "Add via Harmony", url: harmonyUrl }],
      [{ text: "Added — Check again", callback_data: RECHECK_CALLBACK }],
    ],
  };
}

export function formatMissingMetadata(item: MissingAlbumPrompt): string {
  return `🔍 Not on MusicBrainz yet\n${albumLabel(item)} (${item.tracksScrobbled} tracks)\nAdd it via Harmony, then tap below to re-check.`;
}

function parseMissingPromptAlbumKey(text: string | undefined): string | null {
  const line = text?.split("\n")[1]?.trim();
  if (!line) {
    return null;
  }
  const match = line.match(/^(.+?)\s+—\s+(.+?)\s+\(\d+\s+tracks?\)$/);
  if (!match?.[1] || !match?.[2]) {
    return null;
  }
  return normalizeAlbumKey(match[1], match[2]);
}

function describeExistingRatingStatus(status: string | undefined): string {
  switch (status) {
    case "rated":
      return "already rated";
    case "synced":
      return "already synced";
    case "skipped":
      return "ignored";
    default:
      return "already in /pending";
  }
}

export class TelegramNotifier implements Notifier {
  readonly enabled = true;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly chatId: string;
  private readonly repo: Repository;
  private readonly longPollSeconds: number;
  private readonly retryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly warn: (message: string) => void;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private running = false;

  constructor(private readonly options: TelegramNotifierOptions) {
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.baseUrl = options.baseUrl ?? "https://api.telegram.org";
    this.chatId = String(options.chatId);
    this.repo = options.repo;
    this.longPollSeconds = options.longPollSeconds ?? 30;
    this.retryDelayMs = options.retryDelayMs ?? 5000;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.warn = options.onWarning ?? ((message) => console.error(message));
  }

  async call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const longPoll = typeof body.timeout === "number" ? body.timeout * 1000 : 0;
    const response = await this.fetchImpl(`${this.baseUrl}/bot${this.options.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: timeoutSignal(longPoll + OUTBOUND_TIMEOUT_MS, signal),
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
    } | null;
    if (!payload?.ok) {
      throw new Error(`Telegram ${method} failed: ${payload?.description ?? response.status}`);
    }
    return payload.result as T;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.abort = new AbortController();
    this.loop = this.runLoop(this.abort.signal);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort?.abort();
    await this.loop?.catch(() => undefined);
    this.loop = null;
    this.abort = null;
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    while (this.running) {
      try {
        const offset = Number(this.repo.getState(STATE_OFFSET) ?? "0");
        const updates = await this.call<TelegramUpdate[]>(
          "getUpdates",
          {
            offset,
            timeout: this.longPollSeconds,
            allowed_updates: ["message", "callback_query"],
          },
          signal,
        );
        for (const update of updates) {
          this.repo.setState(STATE_OFFSET, String(update.update_id + 1));
          try {
            await this.handleUpdate(update);
          } catch (error) {
            this.warn(`Telegram update ${update.update_id} failed: ${errorMessage(error)}`);
          }
        }
      } catch (error) {
        if (!this.running) {
          break;
        }
        this.warn(`Telegram polling error: ${errorMessage(error)}`);
        await this.sleep(this.retryDelayMs);
      }
    }
  }

  private isAuthorizedChat(chatId: number | string | undefined): boolean {
    return chatId !== undefined && String(chatId) === this.chatId;
  }

  private rememberMessage(messageId: number, albumId: number): void {
    this.repo.setState(`${MESSAGE_KEY_PREFIX}${messageId}`, String(albumId));
    this.repo.pruneNumberedState(MESSAGE_KEY_PREFIX, MESSAGE_KEYS_KEPT);
    this.repo.setState(STATE_LAST_ALBUM, String(albumId));
    this.repo.setState(STATE_LAST_MESSAGE, String(messageId));
  }

  private async sendText(text: string, replyMarkup?: unknown, silent = false): Promise<number> {
    const message = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: this.chatId,
      text,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      ...(silent ? { disable_notification: true } : {}),
    });
    return message.message_id;
  }

  async notify(item: PendingAlbumItem): Promise<void> {
    const { album } = item;
    const text = `${albumLabel(album)}\nReply with 1-10 or 0.5-5.0 (optional note), or tap a rating.`;
    const messageId = await this.sendCard(album, text, buildKeyboard(album.id));
    this.rememberMessage(messageId, album.id);
  }

  async alert(text: string, options: { silent?: boolean } = {}): Promise<void> {
    await this.sendText(text, undefined, options.silent);
  }

  async askRelease(item: Acquisition, options: { silent?: boolean } = {}): Promise<void> {
    const choices = item.choices.map((choice, index) => [
      {
        text: `${choice.artist} — ${choice.title} (${[choice.type, choice.year].filter(Boolean).join(", ")})`,
        callback_data: `${GET_CHOICE}:${item.id}:${index}`,
      },
    ]);
    const markup = {
      inline_keyboard: [
        ...choices,
        [{ text: "None of these", callback_data: `${GET_CANCEL}:${item.id}` }],
      ],
    };
    await this.sendText(`🤔 Which one is it?\n${albumLabel(item)}`, markup, options.silent);
  }

  async notifyMissingMetadata(item: MissingAlbumPrompt): Promise<void> {
    const messageId = await this.sendText(
      formatMissingMetadata(item),
      buildMissingMetadataKeyboard(item.harmonyUrl),
    );
    const albumKey = normalizeAlbumKey(item.artist, item.title);
    this.repo.setState(`${MISSING_MESSAGE_KEY_PREFIX}${albumKey}`, String(messageId));
    this.repo.setState(`${MISSING_ALBUM_KEY_PREFIX}${messageId}`, albumKey);
    this.repo.pruneNumberedState(MISSING_ALBUM_KEY_PREFIX, MESSAGE_KEYS_KEPT);
  }

  async dismissMissingMetadata(albumKey: string, fallbackText?: string): Promise<void> {
    const messageKey = `${MISSING_MESSAGE_KEY_PREFIX}${albumKey}`;
    const rawId = this.repo.getState(messageKey);
    this.repo.deleteState(messageKey);
    const messageId = rawId ? Number.parseInt(rawId, 10) : Number.NaN;
    if (!Number.isInteger(messageId) || messageId <= 0) {
      return;
    }
    this.repo.deleteState(`${MISSING_ALBUM_KEY_PREFIX}${messageId}`);
    await this.dismissMessage(
      { message_id: messageId, chat: { id: this.chatId } },
      fallbackText ?? "✅ Found on MusicBrainz.",
    );
  }

  async suggestRelisten(item: PendingAlbumItem): Promise<void> {
    const { album, latestListen } = item;
    const reason = latestListen
      ? "You still owe this one a score."
      : "On your list, still unrated.";
    const text = `🎧 Time for a re-listen?\n${albumLabel(album)}\n${reason}\nPlay it and I'll ask for a rating when it's done, or rate it now.`;
    const messageId = await this.sendCard(album, text, buildRelistenKeyboard(album.id));
    this.repo.setState(`${MESSAGE_KEY_PREFIX}${messageId}`, String(album.id));
  }

  private async sendCard(
    album: Pick<AlbumRecord, "coverUrl">,
    text: string,
    markup: unknown,
  ): Promise<number> {
    let messageId: number | null = null;
    if (album.coverUrl) {
      try {
        const sent = await this.call<{ message_id: number }>("sendPhoto", {
          chat_id: this.chatId,
          photo: album.coverUrl,
          caption: text,
          reply_markup: markup,
        });
        messageId = sent.message_id;
      } catch (error) {
        this.warn(`Telegram sendPhoto failed, falling back to text: ${errorMessage(error)}`);
      }
    }
    return messageId ?? this.sendText(text, markup);
  }

  async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }
    if (update.message) {
      await this.handleMessage(update.message);
    }
  }

  private async editConfirmation(message: TelegramMessage, text: string): Promise<void> {
    const common = {
      chat_id: message.chat.id,
      message_id: message.message_id,
      reply_markup: { inline_keyboard: [] },
    };
    try {
      if (message.photo) {
        await this.call("editMessageCaption", { ...common, caption: text });
      } else {
        await this.call("editMessageText", { ...common, text });
      }
    } catch (error) {
      this.warn(`Telegram edit failed: ${errorMessage(error)}`);
    }
  }

  private async dismissMessage(message: TelegramMessage, fallbackText: string): Promise<void> {
    try {
      await this.call("deleteMessage", {
        chat_id: message.chat.id,
        message_id: message.message_id,
      });
    } catch {
      await this.editConfirmation(message, fallbackText);
    }
  }

  private async handleCallback(query: TelegramCallbackQuery): Promise<void> {
    const chatId = query.message?.chat.id ?? query.from?.id;
    if (!this.isAuthorizedChat(chatId)) {
      return;
    }
    const [action, rawAlbumId, rawScore] = (query.data ?? "").split(":");
    if (action === RECHECK_CALLBACK) {
      await this.recheckMusicBrainz(query);
      return;
    }
    if (
      action === CHART_GET ||
      action === GET_ALBUM ||
      action === GET_CHOICE ||
      action === GET_CANCEL
    ) {
      await this.handleLibraryCallback(query, action, Number(rawAlbumId), Number(rawScore));
      return;
    }
    if (action === CHART_NEXT || action === CHART_HEARD || action === CHART_ADD) {
      await this.handleChartCallback(query, action, Number(rawAlbumId));
      return;
    }
    const albumId = Number(rawAlbumId);
    const album = Number.isInteger(albumId) ? this.repo.getAlbum(albumId) : null;
    if (!album || !query.message) {
      await this.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Unknown album",
      });
      return;
    }
    const label = albumLabel(album);

    if (action === "r") {
      const score = Number(rawScore);
      const item = isHalfStarScore(score) ? this.repo.rateAlbum(album.id, score) : null;
      if (!item || !isHalfStarScore(score)) {
        await this.call("answerCallbackQuery", {
          callback_query_id: query.id,
          text: "Invalid rating",
        });
        return;
      }
      const summary = formatScoreSummary(score);
      await this.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: `Rated ${summary}`,
      });
      await this.dismissMessage(query.message, `${label}\n✅ Rated ${summary}`);
      return;
    }

    if (action === "s" || action === "i" || action === "l") {
      const ok =
        action === "s"
          ? this.repo.snoozeAlbum(album.id)
          : action === "l"
            ? this.repo.isRelistenQueued(album.id) &&
              this.repo.snoozeAlbum(album.id, RELISTEN_POSTPONE_MS)
            : this.repo.ignoreAlbum(album.id);
      if (!ok) {
        await this.call("answerCallbackQuery", {
          callback_query_id: query.id,
          text: "Already handled",
        });
        return;
      }
      const verb =
        action === "s"
          ? "⏰ Snoozed for a re-listen"
          : action === "l"
            ? "⏰ Maybe next week"
            : "🚫 Ignored";
      await this.call("answerCallbackQuery", { callback_query_id: query.id, text: verb });
      await this.dismissMessage(query.message, `${label}\n${verb}`);
      return;
    }

    await this.call("answerCallbackQuery", { callback_query_id: query.id, text: "Unknown action" });
  }

  private async handleLibraryCallback(
    query: TelegramCallbackQuery,
    action: string,
    id: number,
    index: number,
  ): Promise<void> {
    const answer = (text: string) =>
      this.call("answerCallbackQuery", { callback_query_id: query.id, text });
    const library = this.options.getLibrary?.() ?? null;
    if (!library) {
      await answer("Navidrome downloads aren't set up");
      return;
    }
    if (action === GET_CHOICE || action === GET_CANCEL) {
      const item = action === GET_CHOICE ? library.choose(id, index) : null;
      const cancelled = action === GET_CANCEL && library.cancelChoice(id);
      const text = item ? "Got it, downloading" : cancelled ? "Cancelled" : "Already handled";
      await answer(text);
      if (query.message) {
        await this.dismissMessage(query.message, text);
      }
      return;
    }
    const album = !Number.isInteger(id)
      ? null
      : action === CHART_GET
        ? this.repo.getChartAlbum(id)
        : this.repo.getAlbum(id);
    if (!album) {
      await answer("Unknown album");
      return;
    }
    const item =
      action === CHART_GET
        ? library.request(album.artist, album.title)
        : library.requestAlbum(album.id);
    await answer(`${album.title}: ${describeLibraryItem(item)}`);
  }

  private async getAlbum(text: string): Promise<void> {
    const library = this.options.getLibrary?.() ?? null;
    if (!library) {
      await this.sendText("Navidrome downloads aren't set up on the server.");
      return;
    }
    if (!text) {
      const items = library.list();
      const lines = items
        .slice(0, LIBRARY_LINES_LIMIT)
        .map((item) => `• ${albumLabel(item)}: ${describeLibraryItem(item)}`);
      await this.sendText(
        lines.length > 0 ? lines.join("\n") : "Send /get Artist - Album to add one to Navidrome.",
      );
      return;
    }
    const [artist, ...rest] = text.split(/\s+[-–—]\s+/);
    const title = rest.join(" - ").trim();
    if (!artist?.trim() || !title) {
      await this.sendText("Send it like this: /get Artist - Album");
      return;
    }
    const item = library.request(artist.trim(), title);
    await this.sendText(`⬇️ ${albumLabel(item)}: ${describeLibraryItem(item)}`);
  }

  private async handleChartCallback(
    query: TelegramCallbackQuery,
    action: string,
    chartId: number,
  ): Promise<void> {
    const album = Number.isInteger(chartId) ? this.repo.getChartAlbum(chartId) : null;
    const { message } = query;
    if (!album || !message) {
      await this.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Unknown album",
      });
      return;
    }
    if (action === CHART_ADD) {
      const { outcome, item } = this.repo.addListenAlbum(album);
      const text =
        outcome === "added"
          ? "Added to your listen list"
          : outcome === "alreadyQueued"
            ? "Already on your listen list"
            : "Already rated";
      await this.call("answerCallbackQuery", { callback_query_id: query.id, text });
      if (item) {
        this.repo.setState(`${MESSAGE_KEY_PREFIX}${message.message_id}`, String(item.album.id));
      }
      await this.call("editMessageReplyMarkup", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        reply_markup: { inline_keyboard: [buildChartLinks(album)] },
      });
      return;
    }
    if (action === CHART_HEARD) {
      this.repo.markChartHeard(album.id);
    }
    const verb = action === CHART_HEARD ? "✅ Marked as heard" : "🎲 Skipped";
    await this.call("answerCallbackQuery", { callback_query_id: query.id, text: verb });
    await this.dismissMessage(message, `${albumLabel(album)}\n${verb}`);
    await this.sendChartPick(album.chart, album.id);
  }

  private async sendChartPick(chart: ChartKey, excludeId?: number): Promise<void> {
    const draw = (await this.options.onChartDraw?.(chart, excludeId)) ?? { kind: "empty" };
    if (draw.kind === "empty") {
      await this.sendText(
        `No ${chart} chart yet. Open rateyourmusic.com in your browser, then use Sync RYM Top 100s in the extension's Listen tab.`,
      );
      return;
    }
    if (draw.kind === "finished") {
      await this.sendText(`You've heard everything on ${chartName(chart, draw.total)} 🎉`);
      return;
    }
    await this.sendCard(draw.album, formatChartPick(draw), buildChartKeyboard(draw.album));
  }

  private resolvePromptAlbumKey(message: TelegramMessage | undefined): string | null {
    if (!message) {
      return null;
    }
    const mapped = this.repo.getState(`${MISSING_ALBUM_KEY_PREFIX}${message.message_id}`);
    return mapped ?? parseMissingPromptAlbumKey(message.text);
  }

  private clearMissingTracking(albumKey: string | null, messageId: number | undefined): void {
    if (albumKey) {
      this.repo.deleteState(`${MISSING_MESSAGE_KEY_PREFIX}${albumKey}`);
    }
    if (messageId !== undefined) {
      this.repo.deleteState(`${MISSING_ALBUM_KEY_PREFIX}${messageId}`);
    }
  }

  private async recheckMusicBrainz(query: TelegramCallbackQuery): Promise<void> {
    await this.call("answerCallbackQuery", {
      callback_query_id: query.id,
      text: "Checking MusicBrainz…",
    });
    const albumKey = this.resolvePromptAlbumKey(query.message);
    const messageId = query.message?.message_id;
    const wasTracked =
      albumKey !== null &&
      messageId !== undefined &&
      this.repo.getState(`${MISSING_MESSAGE_KEY_PREFIX}${albumKey}`) === String(messageId);
    let result: PollResult;
    try {
      result = await this.options.onPoll();
    } catch (error) {
      await this.sendText(`Check failed: ${errorMessage(error)}`);
      return;
    }
    const alreadyDismissed =
      wasTracked &&
      albumKey !== null &&
      this.repo.getState(`${MISSING_MESSAGE_KEY_PREFIX}${albumKey}`) !== String(messageId);
    const label = query.message?.text?.split("\n")[1];

    const lookupError = albumKey
      ? result.lookupErrors?.find((entry) => entry.albumKey === albumKey)
      : result.lookupErrors?.[0];
    if (lookupError) {
      await this.sendText(
        `MusicBrainz lookup failed (${lookupError.message}). Tap again in a moment.`,
      );
      return;
    }

    const skippedSingle = albumKey !== null && (result.skippedSingles?.includes(albumKey) ?? false);
    if (skippedSingle) {
      this.clearMissingTracking(albumKey, messageId);
      const status = "🎵 Found on MusicBrainz as a single (ignored).";
      if (query.message && !alreadyDismissed) {
        await this.dismissMessage(query.message, label ? `${label}\n${status}` : status);
      }
      await this.sendText(label ? `${label}\n${status}` : status);
      return;
    }

    const incomplete = albumKey !== null && (result.incompleteAlbums?.includes(albumKey) ?? false);
    if (incomplete) {
      this.clearMissingTracking(albumKey, messageId);
      const status = "Found on MusicBrainz, but not enough tracks were played for a full listen.";
      if (query.message && !alreadyDismissed) {
        await this.dismissMessage(query.message, label ? `${label}\n${status}` : status);
      }
      await this.sendText(label ? `${label}\n${status}` : status);
      return;
    }

    const stillMissingThisAlbum =
      albumKey !== null && this.repo.getState(`${STATE_MB_MISSING_PREFIX}${albumKey}`) !== null;
    if (result.completedAlbums > 0 && !stillMissingThisAlbum) {
      this.clearMissingTracking(albumKey, messageId);
      const status = `✅ Found on MusicBrainz, ${result.completedAlbums} album(s) detected.`;
      if (query.message && !alreadyDismissed) {
        await this.dismissMessage(query.message, label ? `${label}\n${status}` : status);
      } else if (!query.message) {
        await this.sendText(status);
      } else if (result.notified === 0 && albumKey) {
        const existing = this.repo.findAlbumByKey(albumKey);
        if (existing) {
          const detail = describeExistingRatingStatus(this.repo.getRating(existing.id)?.status);
          await this.sendText(`${albumLabel(existing)}\n✅ Found on MusicBrainz (${detail}).`);
        }
      }
      return;
    }

    const existing = !stillMissingThisAlbum && albumKey ? this.repo.findAlbumByKey(albumKey) : null;
    if (existing) {
      this.clearMissingTracking(albumKey, messageId);
      const detail = describeExistingRatingStatus(this.repo.getRating(existing.id)?.status);
      const status = `✅ Already detected on MusicBrainz (${detail}).`;
      if (query.message && !alreadyDismissed) {
        await this.dismissMessage(query.message, `${albumLabel(existing)}\n${status}`);
      }
      await this.sendText(`${albumLabel(existing)}\n${status}`);
      return;
    }

    await this.sendText(
      "Still not found on MusicBrainz. New releases can take a few minutes to show up, tap again shortly.",
    );
  }

  private async handleMessage(message: TelegramMessage): Promise<void> {
    if (!this.isAuthorizedChat(message.chat.id)) {
      return;
    }
    const text = message.text?.trim();
    if (!text) {
      return;
    }
    if (text.startsWith("/")) {
      await this.handleCommand(text);
      return;
    }
    await this.handleRatingReply(message, text);
  }

  private async handleRatingReply(message: TelegramMessage, text: string): Promise<void> {
    const parsed = parseRatingInput(text);
    if (!parsed) {
      await this.sendText("Send a rating like 8, 4.0 or 3.5 great album.");
      return;
    }
    let albumId: number | null = null;
    let cardMessageId: number | null = null;
    const lastMessage = this.repo.getState(STATE_LAST_MESSAGE);
    if (message.reply_to_message) {
      cardMessageId = message.reply_to_message.message_id;
      const mapped = this.repo.getState(`${MESSAGE_KEY_PREFIX}${cardMessageId}`);
      albumId = mapped ? Number(mapped) : null;
      if (albumId === null) {
        await this.sendText("I can't tell which album that reply is for.");
        return;
      }
    } else {
      const last = this.repo.getState(STATE_LAST_ALBUM);
      albumId = last ? Number(last) : null;
      const parsedMessageId = lastMessage ? Number.parseInt(lastMessage, 10) : Number.NaN;
      cardMessageId = Number.isInteger(parsedMessageId) ? parsedMessageId : null;
    }
    const album = albumId === null ? null : this.repo.getAlbum(albumId);
    if (!album) {
      await this.sendText("No album to rate yet.");
      return;
    }
    this.repo.rateAlbum(album.id, parsed.scoreHalfStars, parsed.note);
    if (cardMessageId !== null && Number.isInteger(cardMessageId) && cardMessageId > 0) {
      try {
        await this.call("deleteMessage", { chat_id: message.chat.id, message_id: cardMessageId });
      } catch (error) {
        this.warn(`Telegram delete failed: ${errorMessage(error)}`);
      }
      if (lastMessage === String(cardMessageId)) {
        this.repo.deleteState(STATE_LAST_MESSAGE);
      }
    }
    const suffix = parsed.note ? `\n${parsed.note}` : "";
    await this.sendText(
      `✅ ${albumLabel(album)}\nRated ${formatScoreSummary(parsed.scoreHalfStars)}${suffix}`,
    );
  }

  private async handleCommand(text: string): Promise<void> {
    const command = (text.split(/\s+/)[0] ?? "").split("@")[0]?.toLowerCase();
    switch (command) {
      case "/pending":
        await this.sendPending();
        return;
      case "/relisten":
        await this.sendRelisten();
        return;
      case "/add":
        await this.addRelisten(text.replace(/^\S+\s*/, ""));
        return;
      case "/get":
        await this.getAlbum(text.replace(/^\S+\s*/, "").trim());
        return;
      case "/new":
        await this.sendPageLink();
        return;
      case "/top":
        await this.sendChartPick("all-time");
        return;
      case "/stats":
        await this.sendStats();
        return;
      case "/poll":
        await this.runPoll();
        return;
      case "/extension":
        await this.sendExtensionLink();
        return;
      default: {
        const year = command?.slice(1);
        if (year !== "all-time" && isChartKey(year)) {
          await this.sendChartPick(year);
          return;
        }
        await this.sendText(
          `Commands: /pending, /relisten, /add Artist - Album, /get Artist - Album, /new, /top, /${new Date().getFullYear()}, /extension, /stats, /poll. Reply to an album with 1-10 or 0.5-5.0.`,
        );
      }
    }
  }

  private async sendExtensionLink(): Promise<void> {
    const url = this.options.extensionUrl;
    if (!url) {
      await this.sendText("No extension download URL is configured (set PUBLIC_URL).");
      return;
    }
    await this.sendText("Open this link in Zen / Firefox to install or update the extension:", {
      inline_keyboard: [[{ text: "Install extension (.xpi)", url }]],
    });
  }

  private async sendPageLink(): Promise<void> {
    const url = this.options.createPageLink?.();
    if (!url) {
      await this.sendText("The new releases page isn't set up on the server (set PUBLIC_URL).");
      return;
    }
    await this.sendText(
      "New releases for you. This link signs in one browser and works for 10 minutes. After that, bookmark the page.",
      { inline_keyboard: [[{ text: "Open new releases", url }]] },
    );
  }

  private async sendPending(): Promise<void> {
    const items = this.repo.listPending();
    if (items.length === 0) {
      await this.sendText("Nothing pending 🎉");
      return;
    }
    const lines = items.map((item) => `• ${albumLabel(item.album)}`);
    await this.sendText(`Pending (${items.length}):\n${lines.join("\n")}`);
    for (const item of items.slice(0, PENDING_CARDS_LIMIT)) {
      await this.notify(item);
    }
  }

  private async sendRelisten(): Promise<void> {
    const items = this.repo.listRelisten();
    if (items.length === 0) {
      await this.sendText("Re-listen list is empty. Snooze an album or use /add Artist - Album.");
      return;
    }
    const lines = items.slice(0, RELISTEN_LINES_LIMIT).map((item) => `• ${albumLabel(item.album)}`);
    const hidden = items.length - lines.length;
    if (hidden > 0) {
      lines.push(`…and ${hidden} more`);
    }
    await this.sendText(`Re-listen list (${items.length}):\n${lines.join("\n")}`);
    try {
      await this.options.onRelisten?.();
    } catch (error) {
      await this.sendText(`Suggestion failed: ${errorMessage(error)}`);
    }
  }

  private async addRelisten(text: string): Promise<void> {
    const result = importRelisten(this.repo, text);
    if (result.added + result.alreadyQueued + result.alreadyHandled === 0) {
      await this.sendText("Send /add followed by one or more lines like: Artist - Album");
      return;
    }
    await this.sendText(
      `Re-listen list: ${result.added} added, ${result.alreadyQueued} already there, ${result.alreadyHandled} already rated or ignored.`,
    );
  }

  private async sendStats(): Promise<void> {
    const stats = this.repo.getStats();
    const average =
      stats.averageHalfStars === null ? "n/a" : `${(stats.averageHalfStars / 2).toFixed(2)} ★`;
    await this.sendText(
      [
        `Albums: ${stats.totalAlbums} (${stats.totalListens} listens)`,
        `Pending: ${stats.pendingCount}`,
        `To re-listen: ${stats.relistenCount}`,
        `Rated, not on RYM: ${stats.ratedUnsyncedCount}`,
        `Synced: ${stats.syncedCount}`,
        `Diary queue: ${stats.diaryPendingCount}`,
        `Average: ${average}`,
      ].join("\n"),
    );
  }

  private async runPoll(): Promise<void> {
    try {
      const result = await this.options.onPoll();
      await this.sendText(
        `Polled: ${result.scrobblesFetched} scrobbles, ${result.completedAlbums} albums, ${result.notified} notified.`,
      );
    } catch (error) {
      await this.sendText(`Poll failed: ${errorMessage(error)}`);
    }
  }
}
