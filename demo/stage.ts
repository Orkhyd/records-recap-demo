import type {
  DiaryContext,
  PageContext,
  PageMessage,
  PageResponse,
  ReleaseContext,
} from "../apps/extension/src/lib/messages.ts";
import type { Repository } from "../apps/server/src/db/repository.ts";
import {
  formatScoreSummary,
  HALF_STAR_SCORES,
  type HalfStarScore,
  type PendingAlbumItem,
  type ReleaseType,
} from "../packages/shared/src/index.ts";
import type { DemoPolledAlbum } from "./backend.ts";
import { ALL_TIME_CHART_SEED, YEAR_2026_CHART_SEED } from "./seed.ts";
import { DEMO_DIARY_URL } from "./stubs/settings.ts";
import type { DemoBrowserBridge } from "./stubs/wxt-browser.ts";

type StageView = "rym" | "telegram";

interface DiaryEntry {
  kind: "date" | "release";
  text: string;
  blurb?: string;
}

interface TelegramBubble {
  sender: "bot" | "user";
  title: string;
  body: string;
  albumId?: number;
  time: string;
}

interface RymReleaseView {
  artist: string;
  title: string;
  releaseYear: number | null;
  releaseType: ReleaseType;
  rymUrl: string;
  rymReleaseId: string | null;
  highlightedScore: HalfStarScore | null;
  appliedScore: HalfStarScore | null;
}

function nowTime(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export function mountDemoStage(
  root: HTMLElement,
  repo: Repository,
  opts: {
    refreshSidepanel: () => void;
    onPersist: () => void;
  },
): {
  bridge: DemoBrowserBridge;
  notifyDetected: (detected: DemoPolledAlbum) => void;
  render: () => void;
} {
  let activeView: StageView = "rym";
  let rymMode: "release" | "diary" = "release";
  let currentRelease: RymReleaseView = {
    artist: "Céline & The Kinetoscopes",
    title: "Afterimage Suite",
    releaseYear: 2026,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/celine-and-the-kinetoscopes/afterimage-suite/",
    rymReleaseId: "14802410",
    highlightedScore: null,
    appliedScore: null,
  };
  let lastDiaryDateLabel = "December 12th";
  const diaryEntries: DiaryEntry[] = [
    { kind: "date", text: "December 10th", blurb: "late-night desk rotation" },
    { kind: "release", text: "Boreal Ensemble — Stations of Rain (2026) [Album]" },
    { kind: "date", text: "December 12th", blurb: "rain on the skylights" },
    { kind: "release", text: "Mireille K. — Station Nine Tapes (2026) [EP]" },
  ];

  const telegramLog: TelegramBubble[] = [
    {
      sender: "bot",
      title: "Completed album detected · Last.fm",
      body: "Lina Okafor — Velvet Meridian (2026)\n10/10 tracks (100%). Tap a rating below or snooze to your listen list.",
      albumId: repo.listPending()[0]?.album.id,
      time: nowTime(),
    },
  ];

  function resolveReleaseFromUrl(url: string): RymReleaseView {
    const clean = url.split("?")[0] ?? url;
    const allItems = [
      ...repo.listRymSyncQueue().map((i) => i.album),
      ...repo.listPending().map((i) => i.album),
      ...repo.listRelisten().map((i) => i.album),
    ];
    const exact = allItems.find((a) => a.rymUrl && clean.startsWith(a.rymUrl.replace(/\/$/, "")));
    if (exact) {
      return {
        artist: exact.artist,
        title: exact.title,
        releaseYear: exact.releaseYear,
        releaseType: exact.releaseType,
        rymUrl: exact.rymUrl ?? clean,
        rymReleaseId: exact.rymReleaseId,
        highlightedScore: null,
        appliedScore: null,
      };
    }
    const parsed = new URL(url);
    const searchTerm = (parsed.searchParams.get("searchterm") ?? "").toLowerCase();
    const matched = allItems.find((a) =>
      searchTerm
        ? `${a.artist} ${a.title}`.toLowerCase().includes(searchTerm.split(" ")[0] ?? "")
        : false,
    );
    if (matched) {
      return {
        artist: matched.artist,
        title: matched.title,
        releaseYear: matched.releaseYear,
        releaseType: matched.releaseType,
        rymUrl: matched.rymUrl ?? `https://rateyourmusic.com/release/album/demo/${matched.id}/`,
        rymReleaseId: matched.rymReleaseId ?? String(14800000 + matched.id),
        highlightedScore: null,
        appliedScore: null,
      };
    }
    return currentRelease;
  }

  function currentPageContext(): PageContext {
    if (rymMode === "diary") {
      const ctx: DiaryContext = {
        kind: "diary",
        url: DEMO_DIARY_URL,
        lastDateLabel: lastDiaryDateLabel,
        isLastPage: true,
      };
      return ctx;
    }
    const ctx: ReleaseContext = {
      kind: "release",
      rymUrl: currentRelease.rymUrl,
      rymReleaseId: currentRelease.rymReleaseId,
      releaseYear: currentRelease.releaseYear,
      releaseType: currentRelease.releaseType,
      artist: currentRelease.artist,
      title: currentRelease.title,
    };
    return ctx;
  }

  function pushTelegram(bubble: TelegramBubble): void {
    telegramLog.push(bubble);
    if (telegramLog.length > 16) telegramLog.shift();
  }

  function notifyDetected(detected: DemoPolledAlbum): void {
    const cleanedNote =
      detected.rawTitle !== detected.cleanTitle
        ? `Cleaned tag: “${detected.rawTitle}” → “${detected.cleanTitle}”\n`
        : "";
    pushTelegram({
      sender: "bot",
      title: "New full-album listen detected",
      body: `${detected.artist} — ${detected.cleanTitle} (${detected.releaseYear})\n${cleanedNote}Tap a 0.5★–5.0★ score or send to your listen list.`,
      albumId: detected.albumId,
      time: nowTime(),
    });
    render();
  }

  async function triggerDemoPoll(): Promise<void> {
    const res = await fetch("/api/poll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const data = (await res.json()) as { completedAlbums: number };
    if (data.completedAlbums === 0) {
      pushTelegram({
        sender: "bot",
        title: "Last.fm poller",
        body: "All sample scrobbles have been played. Use Reset in the top banner to replay them.",
        time: nowTime(),
      });
    }
    opts.refreshSidepanel();
    render();
  }

  async function runTelegramCommand(
    cmd: "/pending" | "/relisten" | "/top" | "/2026",
  ): Promise<void> {
    pushTelegram({ sender: "user", title: "You", body: cmd, time: nowTime() });
    if (cmd === "/pending") {
      const items = repo.listPending();
      if (!items.length) {
        pushTelegram({
          sender: "bot",
          title: "Pending queue",
          body: "No unrated albums waiting. Trigger a simulated scrobble to test a new prompt.",
          time: nowTime(),
        });
      } else {
        const first = items[0] as PendingAlbumItem;
        pushTelegram({
          sender: "bot",
          title: `${items.length} pending album${items.length === 1 ? "" : "s"}`,
          body: `${first.album.artist} — ${first.album.title}${first.album.releaseYear ? ` (${first.album.releaseYear})` : ""}`,
          albumId: first.album.id,
          time: nowTime(),
        });
      }
      render();
      return;
    }
    if (cmd === "/relisten") {
      const list = repo.listRelisten();
      const summary = list.length
        ? list.map((item) => `• ${item.album.artist} — ${item.album.title}`).join("\n")
        : "Your listen list is empty.";
      pushTelegram({
        sender: "bot",
        title: `Listen / re-listen list (${list.length})`,
        body: summary,
        time: nowTime(),
      });
      render();
      return;
    }
    const chartKey = cmd === "/top" ? "all-time" : "2026";
    const chart = repo.listChart(chartKey).filter((entry) => !entry.heard && !entry.rated);
    const pick = chart[0];
    if (!pick) {
      pushTelegram({
        sender: "bot",
        title: `RYM ${chartKey} chart`,
        body: "No unheard picks left in this chart.",
        time: nowTime(),
      });
    } else {
      repo.markChartSuggested(pick.id);
      opts.onPersist();
      pushTelegram({
        sender: "bot",
        title: `RYM ${chartKey === "all-time" ? "All-Time Top 100" : "2026 Top 100"} · #${pick.position ?? "?"}`,
        body: `${pick.artist} — ${pick.title}${pick.releaseYear ? ` (${pick.releaseYear})` : ""}`,
        time: nowTime(),
      });
    }
    render();
  }

  function renderRymStage(): HTMLElement {
    const wrap = el("section", "", "demo-browser");

    const chrome = el("div", "", "demo-browser-bar");
    const urlText = rymMode === "diary" ? DEMO_DIARY_URL : currentRelease.rymUrl;
    chrome.append(el("span", "RYM", "demo-browser-badge"), el("code", urlText, "demo-browser-url"));
    const switcher = el("div", "", "demo-browser-switch");
    const relBtn = el("button", "Release page", rymMode === "release" ? "active" : "");
    relBtn.type = "button";
    relBtn.onclick = () => {
      rymMode = "release";
      render();
    };
    const diaryBtn = el("button", "2026 Diary list", rymMode === "diary" ? "active" : "");
    diaryBtn.type = "button";
    diaryBtn.onclick = () => {
      rymMode = "diary";
      render();
    };
    switcher.append(relBtn, diaryBtn);
    chrome.append(switcher);
    wrap.append(chrome);

    const body = el("div", "", "demo-rym-page");
    if (rymMode === "release") {
      const quickBar = el("div", "", "demo-rym-pills");
      const candidates = [
        ...repo.listRymSyncQueue().map((i) => i.album),
        ...repo.listPending().map((i) => i.album),
      ];
      for (const album of candidates.slice(0, 4)) {
        const pill = el("button", `${album.artist} — ${album.title}`, "demo-pill-btn");
        pill.type = "button";
        if (album.rymUrl === currentRelease.rymUrl) pill.classList.add("active");
        pill.onclick = () => {
          currentRelease = {
            artist: album.artist,
            title: album.title,
            releaseYear: album.releaseYear,
            releaseType: album.releaseType,
            rymUrl: album.rymUrl ?? `https://rateyourmusic.com/release/album/demo/${album.id}/`,
            rymReleaseId: album.rymReleaseId ?? String(14800000 + album.id),
            highlightedScore: null,
            appliedScore: null,
          };
          render();
        };
        quickBar.append(pill);
      }
      if (quickBar.childElementCount > 0) body.append(quickBar);

      const header = el("div", "", "demo-rym-release-head");
      const art = el("div", currentRelease.title.slice(0, 2).toUpperCase(), "demo-rym-art");
      const info = el("div", "", "demo-rym-info");
      info.append(
        el(
          "span",
          `${currentRelease.releaseType.toUpperCase()} · ${currentRelease.releaseYear ?? "—"}`,
          "demo-rym-kicker",
        ),
        el("h2", currentRelease.title),
        el("p", currentRelease.artist, "demo-rym-artist"),
      );
      header.append(art, info);
      body.append(header);

      const ratingBox = el("div", "", "demo-rym-rating-box");
      ratingBox.append(
        el(
          "div",
          currentRelease.appliedScore
            ? `Saved on RYM: ${formatScoreSummary(currentRelease.appliedScore)}`
            : currentRelease.highlightedScore
              ? `Highlighted by extension: ${formatScoreSummary(currentRelease.highlightedScore)}`
              : "Use the Sync tab in the sidepanel (Highlight Star / Apply Star) or click a star here:",
          "demo-rym-status",
        ),
      );
      const starRow = el("div", "", "demo-rym-stars");
      for (const score of HALF_STAR_SCORES) {
        const btn = el("button", `${(score / 2).toFixed(1)}★`, "demo-rym-star");
        btn.type = "button";
        if (currentRelease.highlightedScore === score) btn.classList.add("highlighted");
        if (currentRelease.appliedScore === score) btn.classList.add("applied");
        btn.onclick = () => {
          currentRelease.appliedScore = score;
          currentRelease.highlightedScore = score;
          render();
        };
        starRow.append(btn);
      }
      ratingBox.append(starRow);
      body.append(ratingBox);
    } else {
      body.append(
        el("span", "RATEYOURMUSIC LIST · LAST PAGE", "demo-rym-kicker"),
        el("h2", "2026 Listener's Diary"),
        el(
          "p",
          "Append-only log of 2026 non-single listens. Open the Diary tab on the right and click Append Date / Append Release to watch entries land here.",
          "demo-rym-sub",
        ),
      );
      const list = el("ul", "", "demo-diary-list");
      for (const entry of diaryEntries) {
        const li = el("li", "", entry.kind === "date" ? "demo-diary-date" : "demo-diary-release");
        li.append(el("strong", entry.text));
        if (entry.blurb) li.append(el("span", ` — ${entry.blurb}`, "demo-diary-blurb"));
        list.append(li);
      }
      body.append(list);
    }

    wrap.append(body);
    return wrap;
  }

  function renderTelegramStage(): HTMLElement {
    const wrap = el("section", "", "demo-telegram");

    const head = el("div", "", "demo-tg-head");
    head.append(
      el("strong", "@records_recap_bot"),
      el("span", "1-tap RYM rating nudges · synced to SQLite WASM", "demo-tg-sub"),
    );
    wrap.append(head);

    const feed = el("div", "", "demo-tg-feed");
    for (const bubble of telegramLog) {
      const card = el("div", "", `demo-tg-msg ${bubble.sender}`);
      const top = el("div", "", "demo-tg-msg-head");
      top.append(el("strong", bubble.title), el("span", bubble.time));
      card.append(top, el("p", bubble.body, "demo-tg-msg-body"));

      if (bubble.albumId !== undefined) {
        const pendingItem = repo.getPendingItem(bubble.albumId);
        if (pendingItem) {
          const kb = el("div", "", "demo-tg-keyboard");
          for (const score of [6, 7, 8, 9, 10] as HalfStarScore[]) {
            const b = el("button", `${(score / 2).toFixed(1)}★`, "demo-tg-btn");
            b.type = "button";
            b.onclick = async () => {
              await fetch(`/api/albums/${pendingItem.album.id}/rate`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ scoreHalfStars: score, note: "Rated via Telegram demo" }),
              });
              pushTelegram({
                sender: "user",
                title: "You",
                body: `Rated ${pendingItem.album.title}: ${formatScoreSummary(score)}`,
                time: nowTime(),
              });
              opts.refreshSidepanel();
              render();
            };
            kb.append(b);
          }
          const snooze = el("button", "Snooze", "demo-tg-btn secondary");
          snooze.type = "button";
          snooze.onclick = async () => {
            await fetch(`/api/albums/${pendingItem.album.id}/skip`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ mode: "snooze" }),
            });
            pushTelegram({
              sender: "user",
              title: "You",
              body: `Snoozed ${pendingItem.album.title} to listen list`,
              time: nowTime(),
            });
            opts.refreshSidepanel();
            render();
          };
          kb.append(snooze);
          card.append(kb);
        }
      }
      feed.append(card);
    }
    wrap.append(feed);

    const commands = el("div", "", "demo-tg-commands");
    for (const cmd of ["/pending", "/relisten", "/top", "/2026"] as const) {
      const btn = el("button", cmd, "demo-tg-cmd");
      btn.type = "button";
      btn.onclick = () => void runTelegramCommand(cmd);
      commands.append(btn);
    }
    wrap.append(commands);
    return wrap;
  }

  function render(): void {
    root.replaceChildren();

    const toolbar = el("div", "", "demo-stage-bar");
    const tabs = el("div", "", "demo-stage-tabs");

    const rymTabBtn = el("button", "Simulated RYM Tab", activeView === "rym" ? "active" : "");
    rymTabBtn.type = "button";
    rymTabBtn.onclick = () => {
      activeView = "rym";
      render();
    };

    const tgTabBtn = el("button", "Telegram Bot", activeView === "telegram" ? "active" : "");
    tgTabBtn.type = "button";
    tgTabBtn.onclick = () => {
      activeView = "telegram";
      render();
    };

    tabs.append(rymTabBtn, tgTabBtn);

    const pollBtn = el("button", "+ Simulate completed album listen", "demo-poll-btn");
    pollBtn.type = "button";
    pollBtn.onclick = () => void triggerDemoPoll();

    toolbar.append(tabs, pollBtn);
    root.append(toolbar);
    root.append(activeView === "rym" ? renderRymStage() : renderTelegramStage());
  }

  const bridge: DemoBrowserBridge = {
    async onOpenTab(url: string): Promise<void> {
      activeView = "rym";
      if (/\/lists?\//.test(url)) {
        rymMode = "diary";
      } else {
        rymMode = "release";
        currentRelease = resolveReleaseFromUrl(url);
      }
      render();
    },
    async onMessage(message: PageMessage | { type: "REFRESH_BADGE" }): Promise<PageResponse> {
      if (message.type === "REFRESH_BADGE") {
        render();
        return { ok: true };
      }
      if (message.type === "GET_PAGE_CONTEXT" || message.type === "INSPECT_DIARY_LAST_DATE") {
        return { ok: true, context: currentPageContext() };
      }
      if (message.type === "HIGHLIGHT_RATING") {
        activeView = "rym";
        rymMode = "release";
        currentRelease.highlightedScore = message.score;
        render();
        return {
          ok: true,
          message: `Highlighted ${formatScoreSummary(message.score)} on the simulated RYM page.`,
        };
      }
      if (message.type === "APPLY_RATING") {
        activeView = "rym";
        rymMode = "release";
        currentRelease.highlightedScore = message.score;
        currentRelease.appliedScore = message.score;
        render();
        return {
          ok: true,
          applied: true,
          message: `Applied ${formatScoreSummary(message.score)} on the simulated RYM page.`,
        };
      }
      if (message.type === "PREPARE_DIARY_APPEND") {
        activeView = "rym";
        rymMode = "diary";
        if (message.mode === "date") {
          lastDiaryDateLabel = message.dateLabel;
          diaryEntries.push({
            kind: "date",
            text: message.dateLabel,
            blurb: message.blurb.trim() || undefined,
          });
          render();
          return {
            ok: true,
            message: `Appended date divider “${message.dateLabel}” to the 2026 Diary.`,
          };
        }
        diaryEntries.push({
          kind: "release",
          text: `${message.item.artist} — ${message.item.title} (${message.item.releaseYear ?? 2026})`,
        });
        render();
        return {
          ok: true,
          message: `Appended “${message.item.title}” to the 2026 Diary. Tick the confirmation box and click Mark Appended.`,
        };
      }
      if (message.type === "SCAN_LIST_PAGE" || message.type === "SCAN_ALL_LIST_PAGES") {
        return {
          ok: true,
          scanned: {
            pagesScanned: 1,
            stoppedEarly: false,
            albums: [
              {
                artist: "Mireille K.",
                title: "Station Nine Tapes",
                rymUrl: "https://rateyourmusic.com/release/ep/mireille-k/station-nine-tapes/",
                rymReleaseId: "14799100",
                releaseYear: 2026,
                releaseType: "ep",
                alreadyInDiary: true,
                scoreHalfStars: 8,
              },
              {
                artist: "Autechre",
                title: "LP5",
                rymUrl: "https://rateyourmusic.com/release/album/autechre/lp5/",
                rymReleaseId: "22140",
                releaseYear: 1998,
                releaseType: "album",
                alreadyInDiary: false,
                scoreHalfStars: null,
              },
            ],
          },
        };
      }
      if (message.type === "SCAN_TOP_CHARTS") {
        return {
          ok: true,
          charts: {
            ratings: "complete",
            charts: [
              { chart: "all-time", albums: [...ALL_TIME_CHART_SEED] },
              { chart: "2026", albums: [...YEAR_2026_CHART_SEED] },
            ],
          },
        };
      }
      return { ok: false, error: "Unsupported demo message." };
    },
  };

  render();
  return { bridge, notifyDetected, render };
}
