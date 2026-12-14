import type { KnownAlbumEntry } from "@records-recap/shared";
import { normalizeAlbumKey } from "@records-recap/shared";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { isPageMessage, type PageResponse, type ScannedListResult } from "../src/lib/messages";
import { scanTopCharts } from "../src/lib/rym-chart";
import {
  buildDiaryDateText,
  diaryReleaseReference,
  findNextListPageUrl,
  getPageContext,
  highlightRating,
  inspectDiary,
  needsDateDivider,
  parseListReleases,
  prepareDiaryForm,
} from "../src/lib/rym-dom";

const MAX_SCAN_PAGES = 50;
const SCAN_DELAY_MS = 1400;

async function scanAllPages(): Promise<ScannedListResult> {
  const seen = new Set<string>();
  const collected: KnownAlbumEntry[] = [];
  const addUnique = (items: KnownAlbumEntry[]) => {
    for (const item of items) {
      const key = item.rymUrl ?? normalizeAlbumKey(item.artist, item.title);
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
    }
  };

  addUnique(parseListReleases(document, location.href));
  let pagesScanned = 1;
  let nextUrl = findNextListPageUrl(document, location.href);
  let stoppedEarly = false;
  const visited = new Set<string>([location.href]);

  while (nextUrl && pagesScanned < MAX_SCAN_PAGES) {
    if (visited.has(nextUrl)) break;
    visited.add(nextUrl);
    await new Promise((resolve) => setTimeout(resolve, SCAN_DELAY_MS));
    let response: Response;
    try {
      response = await fetch(nextUrl, { credentials: "same-origin" });
    } catch {
      stoppedEarly = true;
      break;
    }
    if (!response.ok) {
      stoppedEarly = true;
      break;
    }
    const html = await response.text();
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const pageItems = parseListReleases(parsed, nextUrl);
    if (pageItems.length === 0 && !parsed.querySelector("#user_list, .list_item, table.mbgen")) {
      stoppedEarly = true;
      break;
    }
    addUnique(pageItems);
    pagesScanned += 1;
    nextUrl = findNextListPageUrl(parsed, nextUrl);
  }

  return { albums: collected, pagesScanned, stoppedEarly };
}

async function fetchRymDocument(url: string): Promise<Document> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`RYM answered ${response.status}. Try again in a minute.`);
  const doc = new DOMParser().parseFromString(await response.text(), "text/html");
  if (/just a moment|un instant/i.test(doc.title)) {
    throw new Error("RYM asked for a Cloudflare check. Reload the RYM page, then try again.");
  }
  return doc;
}

export default defineContentScript({
  matches: ["https://rateyourmusic.com/*"],
  main() {
    browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || !isPageMessage(message)) return;
      if (message.type === "SCAN_ALL_LIST_PAGES") {
        void scanAllPages()
          .then((scanned): PageResponse => ({ ok: true, scanned }))
          .catch(
            (error): PageResponse => ({
              ok: false,
              error: error instanceof Error ? error.message : "List scan failed.",
            }),
          )
          .then(sendResponse);
        return true;
      }
      if (message.type === "SCAN_TOP_CHARTS") {
        void scanTopCharts(document, fetchRymDocument)
          .then((charts): PageResponse => ({ ok: true, charts }))
          .catch(
            (error): PageResponse => ({
              ok: false,
              error: error instanceof Error ? error.message : "Chart scan failed.",
            }),
          )
          .then(sendResponse);
        return true;
      }
      const run = (): PageResponse => {
        try {
          const context = getPageContext(document, location.href);
          if (message.type === "GET_PAGE_CONTEXT") return { ok: true, context };
          if (message.type === "SCAN_LIST_PAGE") {
            const albums = parseListReleases(document, location.href);
            return {
              ok: true,
              context,
              scanned: { albums, pagesScanned: 1, stoppedEarly: false },
            };
          }
          if (message.type === "INSPECT_DIARY_LAST_DATE") {
            if (context.kind !== "diary")
              throw new Error("Open your RYM diary list in the active tab.");
            return { ok: true, context };
          }
          if (message.type === "HIGHLIGHT_RATING" || message.type === "APPLY_RATING") {
            if (context.kind !== "release") throw new Error("Open the matching RYM release first.");
            const target = highlightRating(document, message.score);
            if (message.type === "APPLY_RATING") target.click();
            return {
              ok: true,
              context,
              applied: message.type === "APPLY_RATING",
              message:
                message.type === "APPLY_RATING"
                  ? "Star clicked. Confirm RYM saved the rating before marking synced."
                  : "Target star highlighted.",
            };
          }
          if (message.type === "PREPARE_DIARY_APPEND") {
            if (context.kind !== "diary")
              throw new Error("Open your diary list and its Add item form first.");
            const diary = inspectDiary(document, location.href);
            if (!diary.isLastPage)
              throw new Error(
                "Navigate to the last diary page first. Only the current page is inspected.",
              );
            if (message.mode === "date") {
              if (!needsDateDivider(diary.lastDateLabel, message.dateLabel))
                throw new Error("This date divider already exists at the bottom of this page.");
              prepareDiaryForm(
                document,
                "date",
                buildDiaryDateText(message.dateLabel, message.blurb),
              );
            } else {
              if (needsDateDivider(diary.lastDateLabel, message.item.diaryDateLabel))
                throw new Error("Append the date divider on RYM before adding this release.");
              prepareDiaryForm(document, "release", diaryReleaseReference(message.item));
            }
            return {
              ok: true,
              context,
              message:
                "Form filled. Review and submit it on RYM, then mark the release appended here.",
            };
          }
          return { ok: false, error: "Unknown action." };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : "RYM action failed.",
          };
        }
      };
      sendResponse(run());
      return true;
    });
  },
});
