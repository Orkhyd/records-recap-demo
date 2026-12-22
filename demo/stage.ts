import type {
  DiaryContext,
  PageContext,
  PageMessage,
  PageResponse,
  ReleaseContext,
} from "../apps/extension/src/lib/messages.ts";
import type { Repository } from "../apps/server/src/db/repository.ts";
import {
  type AlbumRecord,
  formatScoreSummary,
  HALF_STAR_SCORES,
  type HalfStarScore,
  type PendingAlbumItem,
  type ReleaseType,
} from "../packages/shared/src/index.ts";
import type { DemoPolledAlbum } from "./backend.ts";
import { ALL_TIME_CHART_SEED, YEAR_2026_CHART_SEED } from "./seed.ts";
import { DEMO_DIARY_URL } from "./stubs/settings.ts";
import { announceDemoTab, type DemoBrowserBridge } from "./stubs/wxt-browser.ts";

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
  coverUrl: string | null;
  highlightedScore: HalfStarScore | null;
  appliedScore: HalfStarScore | null;
}

type AlbumLike = Pick<
  AlbumRecord,
  "id" | "artist" | "title" | "releaseYear" | "releaseType" | "rymUrl" | "rymReleaseId" | "coverUrl"
>;

function releaseView(album: AlbumLike): RymReleaseView {
  return {
    artist: album.artist,
    title: album.title,
    releaseYear: album.releaseYear,
    releaseType: album.releaseType,
    rymUrl: album.rymUrl ?? `https://rateyourmusic.com/release/album/demo/${album.id}/`,
    rymReleaseId: album.rymReleaseId ?? String(14800000 + album.id),
    coverUrl: album.coverUrl,
    highlightedScore: null,
    appliedScore: null,
  };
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
    coverUrl: "/covers/afterimage-suite.svg",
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
      title: "Album finished",
      body: "Lina Okafor — Velvet Meridian (2026)\n10/10 tracks (100%). Tap a rating, or keep it to hear again.",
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
    if (exact) return releaseView(exact);
    const parsed = new URL(url);
    const searchTerm = (parsed.searchParams.get("searchterm") ?? "").toLowerCase();
    const matched = allItems.find((a) =>
      searchTerm
        ? `${a.artist} ${a.title}`.toLowerCase().includes(searchTerm.split(" ")[0] ?? "")
        : false,
    );
    if (matched) return releaseView(matched);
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
        ? `Tagged “${detected.rawTitle}”, saved as “${detected.cleanTitle}”.\n`
        : "";
    pushTelegram({
      sender: "bot",
      title: "Album finished",
      body: `${detected.artist} — ${detected.cleanTitle} (${detected.releaseYear})\n${cleanedNote}Tap a rating, or keep it to hear again.`,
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
        title: "Nothing new",
        body: "You have played every sample album. Press Reset at the top to start over.",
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
          title: "To rate",
          body: "Nothing to rate. Finish another album to get a new prompt.",
          time: nowTime(),
        });
      } else {
        const first = items[0] as PendingAlbumItem;
        pushTelegram({
          sender: "bot",
          title: `${items.length} to rate`,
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
        : "Your list is empty.";
      pushTelegram({
        sender: "bot",
        title: `To hear (${list.length})`,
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
        title: "Top 100",
        body: "You have heard everything in this chart.",
        time: nowTime(),
      });
    } else {
      repo.markChartSuggested(pick.id);
      opts.onPersist();
      pushTelegram({
        sender: "bot",
        title: `${chartKey === "all-time" ? "All-time top 100" : "Top 100 of 2026"}, number ${pick.position ?? "?"}`,
        body: `${pick.artist} — ${pick.title}${pick.releaseYear ? ` (${pick.releaseYear})` : ""}`,
        time: nowTime(),
      });
    }
    render();
  }

  function starRow(): HTMLElement {
    const row = el("div", "", "web-stars");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Your rating on this page");
    for (const score of HALF_STAR_SCORES) {
      const star = el("button", (score / 2).toFixed(1), "web-star");
      star.type = "button";
      star.setAttribute("aria-label", `${(score / 2).toFixed(1)} stars`);
      star.classList.toggle("lit", score <= (currentRelease.appliedScore ?? 0));
      star.classList.toggle("outlined", currentRelease.highlightedScore === score);
      star.onclick = () => {
        currentRelease.appliedScore = score;
        currentRelease.highlightedScore = null;
        render();
      };
      row.append(star);
    }
    return row;
  }

  function releasePage(): HTMLElement {
    const body = el("div", "", "web-page");
    const head = el("div", "", "web-release");
    if (currentRelease.coverUrl) {
      const art = el("img", "", "web-art");
      art.src = currentRelease.coverUrl;
      art.alt = "";
      head.append(art);
    } else head.append(el("div", currentRelease.title, "web-art web-art-blank"));
    const info = el("div");
    info.append(
      el("h2", currentRelease.title),
      el("p", currentRelease.artist, "web-artist"),
      el(
        "p",
        `${currentRelease.releaseType === "ep" ? "EP" : "Album"}, ${currentRelease.releaseYear ?? "year unknown"}`,
        "web-dim",
      ),
    );
    head.append(info);
    const applied = currentRelease.appliedScore;
    const highlighted = currentRelease.highlightedScore;
    body.append(
      head,
      el(
        "p",
        applied
          ? `You rated this ${(applied / 2).toFixed(1)}. Saved.`
          : highlighted
            ? `Records Recap points at ${(highlighted / 2).toFixed(1)}.`
            : "You haven't rated this yet.",
        "web-rated",
      ),
      starRow(),
    );
    const albums = [...repo.listRymSyncQueue(), ...repo.listPending()].map((item) => item.album);
    const others = albums.filter((album) => album.rymUrl !== currentRelease.rymUrl).slice(0, 4);
    if (others.length) {
      const links = el("p", "Other pages to visit: ", "web-others");
      for (const album of others) {
        const link = el("button", album.title, "web-link");
        link.type = "button";
        link.onclick = () => {
          currentRelease = releaseView(album);
          render();
          announceDemoTab();
        };
        links.append(link);
      }
      body.append(links);
    }
    return body;
  }

  function diaryPage(): HTMLElement {
    const body = el("div", "", "web-page");
    const list = el("ul", "", "web-diary");
    for (const entry of diaryEntries) {
      const li = el("li", entry.text, entry.kind === "date" ? "web-date" : "");
      if (entry.blurb) li.append(el("span", entry.blurb, "web-dim"));
      list.append(li);
    }
    body.append(
      el("h2", "2026 Listener's Diary"),
      el("p", "Last page of the list", "web-dim"),
      list,
    );
    return body;
  }

  function renderRymStage(): HTMLElement {
    const wrap = el("section", "", "web");
    const bar = el("div", "", "web-bar");
    bar.append(el("code", rymMode === "diary" ? DEMO_DIARY_URL : currentRelease.rymUrl));
    for (const [mode, label] of [
      ["release", "Release"],
      ["diary", "Diary list"],
    ] as const) {
      const tab = el("button", label);
      tab.type = "button";
      tab.setAttribute("aria-pressed", String(rymMode === mode));
      tab.onclick = () => {
        rymMode = mode;
        render();
        announceDemoTab();
      };
      bar.append(tab);
    }
    wrap.append(bar, rymMode === "release" ? releasePage() : diaryPage());
    return wrap;
  }

  async function answerTelegram(path: string, payload: unknown, said: string): Promise<void> {
    await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    pushTelegram({ sender: "user", title: "You", body: said, time: nowTime() });
    opts.refreshSidepanel();
    render();
  }

  function renderTelegramStage(): HTMLElement {
    const wrap = el("section", "", "chat");
    wrap.append(el("strong", "Records Recap bot", "chat-head"));
    const feed = el("div", "", "chat-feed");
    for (const bubble of telegramLog) {
      const message = el("div", "", `chat-message ${bubble.sender}`);
      if (bubble.sender === "bot") message.append(el("strong", bubble.title));
      message.append(el("p", bubble.body), el("time", bubble.time));
      const pending = bubble.albumId === undefined ? null : repo.getPendingItem(bubble.albumId);
      if (pending) {
        const { id, title } = pending.album;
        const keyboard = el("div", "", "chat-keys");
        for (const score of HALF_STAR_SCORES.filter((value) => value >= 6)) {
          const key = el("button", (score / 2).toFixed(1));
          key.type = "button";
          key.onclick = () =>
            void answerTelegram(
              `/api/albums/${id}/rate`,
              { scoreHalfStars: score, note: null },
              `${title}: ${formatScoreSummary(score)}`,
            );
          keyboard.append(key);
        }
        const later = el("button", "Hear it again first");
        later.type = "button";
        later.onclick = () =>
          void answerTelegram(
            `/api/albums/${id}/skip`,
            { mode: "snooze" },
            `${title}: hear it again first`,
          );
        keyboard.append(later);
        message.append(keyboard);
      }
      feed.append(message);
    }
    const commands = el("div", "", "chat-commands");
    for (const command of ["/pending", "/relisten", "/top", "/2026"] as const) {
      const key = el("button", command);
      key.type = "button";
      key.onclick = () => void runTelegramCommand(command);
      commands.append(key);
    }
    wrap.append(feed, commands);
    queueMicrotask(() => {
      feed.scrollTop = feed.scrollHeight;
    });
    return wrap;
  }

  function render(): void {
    const bar = el("div", "", "stage-bar");
    for (const [name, label] of [
      ["rym", "RateYourMusic page"],
      ["telegram", "Telegram bot"],
    ] as const) {
      const tab = el("button", label, "stage-tab");
      tab.type = "button";
      tab.setAttribute("aria-pressed", String(activeView === name));
      tab.onclick = () => {
        activeView = name;
        render();
      };
      bar.append(tab);
    }
    const play = el("button", "Finish another album", "stage-play");
    play.type = "button";
    play.onclick = () => void triggerDemoPoll();
    bar.append(play);
    root.replaceChildren(bar, activeView === "rym" ? renderRymStage() : renderTelegramStage());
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
      announceDemoTab();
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
          message: `The page now points at ${(message.score / 2).toFixed(1)}.`,
        };
      }
      if (message.type === "APPLY_RATING") {
        activeView = "rym";
        rymMode = "release";
        currentRelease.highlightedScore = null;
        currentRelease.appliedScore = message.score;
        render();
        return {
          ok: true,
          applied: true,
          message: `The page now says ${(message.score / 2).toFixed(1)}. Check it, then confirm.`,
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
            message: `${message.dateLabel} is at the bottom of the list.`,
          };
        }
        diaryEntries.push({
          kind: "release",
          text: `${message.item.artist} — ${message.item.title} (${message.item.releaseYear ?? 2026})`,
        });
        render();
        return {
          ok: true,
          message: `${message.item.title} is at the bottom of the list. Check it, then confirm.`,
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
