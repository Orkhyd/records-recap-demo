import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { ApiClient } from "../src/lib/api";
import { isPageMessage, type PageResponse } from "../src/lib/messages";
import { type BarMessage, type BarReply, isBarMessage } from "../src/lib/rym-bar";
import { getSettings } from "../src/lib/settings";

const ALARM = "records-recap-poll";

export default defineBackground(() => {
  let polling = false;
  const action = browser.action;

  async function refresh() {
    if (polling) return;
    polling = true;
    try {
      const settings = await getSettings();
      const api = new ApiClient(settings);
      const counts = await api.counts();
      const total = counts.pendingCount + counts.rymSyncCount;
      await action.setBadgeText({ text: total ? String(total) : "" });
      await action.setBadgeBackgroundColor({ color: "#527a49" });
      await action.setTitle({
        title: `${counts.pendingCount} to rate · ${counts.rymSyncCount} to sync`,
      });
      const pending = await api.pending();
      const stored = await browser.storage.local.get("notifiedPendingIds");
      const seen = new Set<number>(
        Array.isArray(stored.notifiedPendingIds) ? stored.notifiedPendingIds : [],
      );
      if (settings.desktopNotifications) {
        for (const item of pending.items) {
          if (seen.has(item.album.id)) continue;
          await browser.notifications.create(`pending-${item.album.id}`, {
            type: "basic",
            iconUrl: browser.runtime.getURL("/icon.png"),
            title: "Album ready to rate",
            message: `${item.album.artist} — ${item.album.title}`,
          });
        }
      }
      await browser.storage.local.set({
        notifiedPendingIds: pending.items.map((item) => item.album.id),
      });
    } catch {
      await action.setBadgeText({ text: "!" });
      await action.setBadgeBackgroundColor({ color: "#a34747" });
      await action.setTitle({
        title: "Records Recap server unavailable. Open Settings to reconnect.",
      });
    } finally {
      polling = false;
    }
  }

  async function answerBar(message: BarMessage): Promise<BarReply> {
    try {
      const api = new ApiClient(await getSettings());
      if (message.type === "BAR_QUEUE") return { ok: true, items: (await api.syncQueue()).items };
      if (message.type === "BAR_GET") {
        return { ok: true, state: (await api.getAlbum(message.artist, message.title)).state };
      }
      await api.markSynced(message.albumId, message.payload);
      void refresh();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Server unavailable." };
    }
  }

  async function configure() {
    const settings = await getSettings();
    await browser.alarms.create(ALARM, {
      periodInMinutes: settings.pollMinutes,
      delayInMinutes: 0.1,
    });
  }

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void refresh();
  });
  browser.runtime.onInstalled.addListener(() => {
    void configure();
    void refresh();
  });
  browser.runtime.onStartup.addListener(() => {
    void configure();
    void refresh();
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      void configure();
      void refresh();
    }
  });
  if (import.meta.env.BROWSER === "firefox") {
    browser.action.onClicked.addListener(() => {
      const firefox = browser as typeof browser & { sidebarAction: { open(): Promise<void> } };
      void firefox.sidebarAction.open();
    });
  } else {
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return;
    if (sender.tab) {
      if (!sender.url?.startsWith("https://rateyourmusic.com/") || !isBarMessage(message)) return;
      void answerBar(message).then(sendResponse);
      return true;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "REFRESH_BADGE"
    ) {
      void refresh()
        .then(() => sendResponse({ ok: true } satisfies PageResponse))
        .catch(() => sendResponse({ ok: false, error: "Badge refresh failed." }));
      return true;
    }
    if (!isPageMessage(message)) return;
    void (async (): Promise<PageResponse> => {
      try {
        const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab?.id || !tab.url?.startsWith("https://rateyourmusic.com/")) {
          return { ok: false, error: "Open a RateYourMusic page in the active tab first." };
        }
        return await browser.tabs.sendMessage(tab.id, message);
      } catch {
        return {
          ok: false,
          error: "RYM page unavailable. Reload the page after installing the extension.",
        };
      }
    })().then(sendResponse);
    return true;
  });
});
