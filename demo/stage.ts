import { box, cover, el, icon } from "../apps/extension/entrypoints/sidepanel/dom.ts";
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
import { createMusic } from "./music.ts";
import { createPlayer } from "./player.ts";
import { ALL_TIME_CHART_SEED, nextAlbum, YEAR_2026_CHART_SEED } from "./seed.ts";
import { DEMO_DIARY_URL } from "./stubs/settings.ts";
import { announceDemoTab, type DemoBrowserBridge } from "./stubs/wxt-browser.ts";

type StageView = "player" | "music" | "rym";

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
  queueId?: number;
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
  "artist" | "title" | "releaseYear" | "releaseType" | "rymUrl" | "rymReleaseId" | "coverUrl"
>;

function releaseView(album: AlbumLike): RymReleaseView {
  return {
    artist: album.artist,
    title: album.title,
    releaseYear: album.releaseYear,
    releaseType: album.releaseType,
    rymUrl:
      album.rymUrl ??
      `https://rateyourmusic.com/release/album/demo/${encodeURIComponent(album.title)}/`,
    rymReleaseId: album.rymReleaseId,
    coverUrl: album.coverUrl,
    highlightedScore: null,
    appliedScore: null,
  };
}

function nowTime(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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
  let activeView: StageView = "player";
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

  const diaryEntries: DiaryEntry[] = JSON.parse(repo.getState("demo_diary") ?? "null") ?? [
    { kind: "date", text: "December 10th", blurb: "Late-night desk rotation" },
    { kind: "release", text: "Orchid Club — Slow Motion (2026) [Album]" },
    { kind: "date", text: "December 12th", blurb: "Rain on the skylights" },
    { kind: "release", text: "Mireille K. — Station Nine Tapes (2026) [EP]" },
  ];
  let lastDiaryDateLabel = diaryEntries.findLast((entry) => entry.kind === "date")?.text ?? null;
  const pending = repo.listPending();
  const latest = Number(repo.getState("demo_latest"));
  const first = pending.find((item) => item.album.id === latest) ?? pending[0];
  const telegramLog: TelegramBubble[] = [
    {
      sender: "bot",
      title: first ? "Album finished" : "Caught up",
      body: first ? "" : "Finish another album to get a rating prompt.",
      albumId: first?.album.id,
      time: nowTime(),
    },
  ];
  let messageIndex = 0;
  let arrival = 0;
  const player = createPlayer(triggerDemoPoll);
  const mobile = matchMedia("(max-width: 930px)");
  const bar = el("nav", "", "stage-bar");
  bar.setAttribute("aria-label", "Demo sections");
  const content = el("div", "", "content");
  root.replaceChildren(bar, content);

  function show(view: StageView) {
    activeView = view;
    root.classList.remove("queue-open");
    render();
    content.scrollTop = 0;
    announceDemoTab();
  }

  const music = createMusic(repo, {
    play: (album) => {
      repo.setState("demo_selection", album.rymReleaseId);
      opts.onPersist();
      player(album, true);
      show("player");
    },
    open: (album) => {
      currentRelease = releaseView(album);
      rymMode = "release";
      show("rym");
    },
    save: () => {
      opts.onPersist();
      opts.refreshSidepanel();
    },
    more: () => show("music"),
  });

  function saveDiary() {
    repo.setState("demo_diary", JSON.stringify(diaryEntries));
    opts.onPersist();
    render();
    content.scrollTop = content.scrollHeight;
  }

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
    if (activeView !== "rym") return { kind: "other", url: location.href };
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
    messageIndex = telegramLog.length - 1;
    arrival = performance.now();
  }

  function notifyDetected(detected: DemoPolledAlbum): void {
    pushTelegram({
      sender: "bot",
      title: "Album finished",
      body: detected.rawTitle !== detected.cleanTitle ? `Tagged “${detected.rawTitle}”` : "",
      albumId: detected.albumId,
      time: nowTime(),
    });
    show("player");
    if (mobile.matches)
      content.querySelector(".chat")?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  async function triggerDemoPoll(): Promise<void> {
    try {
      const res = await fetch("/api/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error();
      opts.refreshSidepanel();
    } catch {
      pushTelegram({
        sender: "bot",
        title: "Couldn’t finish the album",
        body: "Try the last track again.",
        time: nowTime(),
      });
      render();
    }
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
    const pick = chart.find((entry) => !entry.suggestedAt) ?? chart[0];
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

  function applyRating(score: HalfStarScore) {
    currentRelease.appliedScore = score;
    currentRelease.highlightedScore = null;
    repo.setState(`demo_stars_${currentRelease.rymUrl}`, String(score));
    opts.onPersist();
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
        applyRating(score);
      };
      row.append(star);
    }
    return row;
  }

  function releasePage(): HTMLElement {
    const body = el("div", "", "web-page");
    const head = el("div", "", "web-release");
    const saved = Number(repo.getState(`demo_stars_${currentRelease.rymUrl}`));
    currentRelease.appliedScore = HALF_STAR_SCORES.find((value) => value === saved) ?? null;
    head.append(box("div", "web-art", cover("release", currentRelease)));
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
    const applied = currentRelease.appliedScore;
    const stars = el("span", "★★★★★", "web-score");
    stars.setAttribute("aria-hidden", "true");
    stars.style.setProperty("--score", `${(applied ?? 0) * 10}%`);
    info.append(stars);
    head.append(info);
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
      const links = el("div", "", "web-others");
      for (const album of others) {
        const link = box("button", "web-link", cover("other", album), el("span", album.title));
        link.type = "button";
        link.onclick = () => {
          currentRelease = releaseView(album);
          render();
          announceDemoTab();
        };
        links.append(link);
      }
      body.append(el("h3", "In your queue"), links);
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
    bar.append(el("strong", "RateYourMusic"));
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

  async function answerTelegram(
    path: string,
    payload: unknown,
    said: string,
    queueId?: number,
  ): Promise<void> {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    pushTelegram({
      sender: "user",
      title: res.ok ? "You" : "Already handled",
      queueId: res.ok ? queueId : undefined,
      body: res.ok ? said : "Try /pending to see what’s left.",
      time: nowTime(),
    });
    opts.refreshSidepanel();
    render();
  }

  function renderTelegramStage(): HTMLElement {
    const plane = icon("M1 6 13 1 11 13 6 9 10 5 5 8Z", 18);
    const heading = box(
      "div",
      "section-head",
      box("span", "plane", plane),
      el("h3", "Telegram"),
      el("span", "Records Recap bot", "bot-name"),
    );
    const commands = el("div", "", "chat-commands");
    for (const cmd of ["/pending", "/relisten", "/top", "/2026"] as const) {
      const key = el("button", cmd);
      key.onclick = () => void runTelegramCommand(cmd);
      commands.append(key);
    }
    heading.append(commands);
    const message = telegramLog[messageIndex] as TelegramBubble;
    const card = el("div", "", "message");
    card.setAttribute("role", "status");
    if (arrival && performance.now() - arrival < 200) {
      card.classList.add("arrived");
    }
    const item = message.albumId ? repo.getPendingItem(message.albumId) : null;
    const pending = item?.rating.status === "pending" && !item.rating.snoozedUntil;
    const text = el("div", "", "message-text");
    const header = box("div", "message-head", text, el("time", message.time));
    if (item) {
      const { album, latestListen, rating } = item;
      const title = pending
        ? "Album finished"
        : rating.scoreHalfStars
          ? formatScoreSummary(rating.scoreHalfStars)
          : "Set aside";
      const count = latestListen?.tracksScrobbled ?? 0;
      const meta = count && album.trackCount ? ` · ${count}/${album.trackCount} tracks` : "";
      text.append(
        el("strong", `${title} · ${album.title}`),
        el("p", album.artist + (album.releaseYear ? ` (${album.releaseYear})` : "") + meta),
      );
      if (message.body.startsWith("Tagged")) text.append(el("small", message.body));
      header.prepend(cover("chat", album));
    } else {
      text.append(el("strong", message.title), el("p", message.body));
    }
    if (message.queueId && repo.getRating(message.queueId)?.status === "rated") {
      const open = el("button", "Open in queue", "later");
      open.onclick = () => {
        if (mobile.matches) {
          root.classList.add("queue-open");
          render();
        }
        document
          .querySelector<HTMLButtonElement>(`[data-focus="row:album-${message.queueId}"]`)
          ?.click();
      };
      header.insertBefore(open, header.lastChild);
    }
    card.append(header);
    if (item && pending) {
      const { id, title } = item.album;
      const keys = el("div", "", "chat-keys");
      for (const score of HALF_STAR_SCORES) {
        const label = (score / 2).toFixed(1);
        const key = el("button", label);
        key.append(el("span", "★", "star"));
        key.setAttribute("aria-label", `Rate ${title} ${label} stars`);
        key.onclick = () =>
          void answerTelegram(
            `/api/albums/${id}/rate`,
            { scoreHalfStars: score, note: null },
            `${title} · ${formatScoreSummary(score)} · Ready to sync`,
            id,
          );
        keys.append(key);
      }
      const later = el("button", "Hear it again first", "snooze");
      later.onclick = () =>
        void answerTelegram(
          `/api/albums/${id}/skip`,
          { mode: "snooze" },
          `${title} · Saved to Listen again`,
        );
      header.insertBefore(later, header.lastChild);
      card.append(keys);
    }
    const wrap = box("section", "chat", heading, card);
    if (telegramLog.length > 1) {
      const history = el("div", "", "history");
      for (const [delta, label] of [
        [-1, "Earlier"],
        [1, "Newer"],
      ] as const) {
        const key = el("button", label);
        key.disabled = !telegramLog[messageIndex + delta];
        key.onclick = () => {
          messageIndex += delta;
          render();
        };
        history.append(key);
      }
      card.append(history);
    }
    return wrap;
  }

  function render(): void {
    const brand = el("strong", "Records Recap", "brand");
    const tabs = el("div", "", "tabs");
    const queueOpen = mobile.matches && root.classList.contains("queue-open");
    for (const [view, label] of [
      ["player", "Player"],
      ["music", "Music"],
      ["rym", "RateYourMusic"],
      ["queue", "Queue"],
    ] as const) {
      const tab = el("button", label, `tab ${view}-tab`);
      tab.setAttribute("aria-pressed", String(queueOpen ? view === "queue" : view === activeView));
      tab.onclick = () => {
        if (view === "queue") {
          root.classList.add("queue-open");
          render();
        } else show(view);
      };
      tabs.append(tab);
    }
    bar.replaceChildren(brand, tabs);
    const wrap = el("div", "", "paper");
    if (activeView === "player")
      wrap.append(player(nextAlbum(repo)), renderTelegramStage(), music.shelf());
    if (activeView === "music") wrap.append(music.library());
    if (activeView === "rym") wrap.append(renderRymStage());
    content.replaceChildren(wrap);
  }

  mobile.onchange = () => {
    root.classList.remove("queue-open");
    render();
  };

  const bridge: DemoBrowserBridge = {
    async onOpenTab(url: string): Promise<void> {
      if (/\/lists?\//.test(url)) {
        rymMode = "diary";
      } else {
        rymMode = "release";
        currentRelease = resolveReleaseFromUrl(url);
      }
      show("rym");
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
        root.classList.remove("queue-open");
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
        root.classList.remove("queue-open");
        activeView = "rym";
        rymMode = "release";
        applyRating(message.score);
        return {
          ok: true,
          applied: true,
          message: `The page now says ${(message.score / 2).toFixed(1)}. Check it, then confirm.`,
        };
      }
      if (message.type === "PREPARE_DIARY_APPEND") {
        root.classList.remove("queue-open");
        activeView = "rym";
        rymMode = "diary";
        if (message.mode === "date") {
          lastDiaryDateLabel = message.dateLabel;
          diaryEntries.push({
            kind: "date",
            text: message.dateLabel,
            blurb: message.blurb.trim() || undefined,
          });
          saveDiary();
          return {
            ok: true,
            message: `${message.dateLabel} is at the bottom of the list.`,
          };
        }
        diaryEntries.push({
          kind: "release",
          text: `${message.item.artist} — ${message.item.title} (${message.item.releaseYear ?? 2026})`,
        });
        saveDiary();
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
