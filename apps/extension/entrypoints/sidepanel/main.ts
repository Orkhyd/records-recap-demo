import {
  buildRymSearchUrl,
  type DiaryAppendGroup,
  type DiaryAppendItem,
  formatScoreSummary,
  HALF_STAR_SCORES,
  type HalfStarScore,
  type PendingAlbumItem,
  type RymSyncItem,
  type StatsSummary,
} from "@records-recap/shared";
import { browser } from "wxt/browser";
import { ApiClient } from "../../src/lib/api";
import type { PageContext, PageMessage, PageResponse } from "../../src/lib/messages";
import { buildDiaryDateText, diaryReleaseReference, needsDateDivider } from "../../src/lib/rym-dom";
import {
  DEFAULT_SETTINGS,
  getSettings,
  type Settings,
  saveSettings,
  validateSettings,
} from "../../src/lib/settings";
import "./style.css";

type Tab = "rate" | "listen" | "sync" | "diary" | "settings";
let settings: Settings = { ...DEFAULT_SETTINGS };
let api = new ApiClient(settings);
let tab: Tab = "rate";
let pending: PendingAlbumItem[] = [];
let relisten: PendingAlbumItem[] = [];
let sync: RymSyncItem[] = [];
let groups: DiaryAppendGroup[] = [];
let stats: StatsSummary | null = null;
let lastServerDate: string | null = null;
let context: PageContext | null = null;
let contextError = "Open a RYM release or diary in the active tab.";
let busy = false;
let draftArtist = "";
let draftAlbum = "";
let listenFilter = "";
let expandedRateId: number | null = null;
const choices = new Map<number, HalfStarScore>();
const notes = new Map<number, string>();
const blurbs = new Map<string, string>();
const main = document.querySelector<HTMLElement>("#main");
const status = document.querySelector<HTMLElement>("#status");
if (!main || !status) throw new Error("Sidebar elements missing.");
const mainElement = main;
const statusElement = status;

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
function announce(text: string, error = false) {
  statusElement.textContent = text;
  statusElement.classList.toggle("error", error);
}
function button(
  text: string,
  handler: () => Promise<void> | void,
  primary = false,
): HTMLButtonElement {
  const node = el("button", text, primary ? "primary" : "");
  node.type = "button";
  node.onclick = () => void perform(handler);
  return node;
}
async function perform(handler: () => Promise<void> | void) {
  if (busy) return;
  busy = true;
  mainElement.setAttribute("aria-busy", "true");
  try {
    await handler();
  } catch (error) {
    announce(error instanceof Error ? error.message : "Action failed. Try again.", true);
  } finally {
    busy = false;
    mainElement.removeAttribute("aria-busy");
  }
}
function actions(...buttons: HTMLButtonElement[]): HTMLElement {
  const row = el("div", "", "actions");
  row.append(...buttons);
  return row;
}
function albumHeader(album: {
  title: string;
  artist: string;
  coverUrl: string | null;
}): HTMLElement {
  const row = el("div", "", "album");
  if (album.coverUrl && /^https:\/\//.test(album.coverUrl)) {
    const img = el("img", "", "cover");
    img.src = album.coverUrl;
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    row.append(img);
  }
  const description = el("div");
  description.append(el("h2", album.title), el("div", album.artist, "muted"));
  row.append(description);
  return row;
}
function field(labelText: string, input: HTMLInputElement | HTMLTextAreaElement): HTMLLabelElement {
  const label = el("label", labelText);
  label.append(input);
  return label;
}
async function page(message: PageMessage): Promise<PageResponse & { ok: true }> {
  const response = (await browser.runtime.sendMessage(message)) as PageResponse | undefined;
  if (!response) throw new Error("Background service unavailable. Reopen the sidebar.");
  if (!response.ok) throw new Error(response.error);
  if (response.context) context = response.context;
  return response;
}
async function readContext() {
  try {
    const response = await page({ type: "GET_PAGE_CONTEXT" });
    context = response.context ?? null;
    contextError = "";
  } catch (error) {
    context = null;
    contextError = error instanceof Error ? error.message : "RYM unavailable.";
  }
  const target = mainElement.querySelector<HTMLElement>("#page-context");
  if (target) fillContext(target);
  const listenTarget = mainElement.querySelector<HTMLElement>("#listen-context");
  if (listenTarget) fillListenContext(listenTarget);
  updateDiaryDateState();
}
function fillListenContext(target: HTMLElement) {
  target.replaceChildren();
  if (context?.kind !== "release") {
    target.hidden = true;
    return;
  }
  target.hidden = false;
  const release = context;
  const label = release.artist ? `${release.artist} — ${release.title}` : release.title;
  target.append(el("strong", "Open RYM release"), el("p", label));
  if (release.artist) {
    target.append(
      actions(
        button(
          "Add to Listen List",
          async () => {
            const result = await api.addListen({
              artist: release.artist ?? "",
              title: release.title,
              rymUrl: release.rymUrl,
              rymReleaseId: release.rymReleaseId,
              releaseYear: release.releaseYear,
              releaseType: release.releaseType,
            });
            await reload();
            announce(
              result.outcome === "added"
                ? `Added ${release.artist} — ${release.title} to your listen list.`
                : result.outcome === "alreadyQueued"
                  ? "Already on your listen list."
                  : "You already rated this album.",
            );
          },
          true,
        ),
      ),
    );
  } else {
    target.append(
      actions(
        button("Fill album title", () => {
          draftAlbum = release.title;
          const albumInput = mainElement.querySelector<HTMLInputElement>("#listen-album-input");
          if (albumInput) albumInput.value = draftAlbum;
          announce("Album title filled. Enter the artist to add it.");
        }),
      ),
    );
  }
}
function fillContext(target: HTMLElement) {
  target.replaceChildren();
  if (context?.kind === "release") {
    target.append(
      el("strong", "Active RYM release"),
      el("p", context.title),
      el(
        "p",
        `${context.releaseYear ?? "Year unknown"} · ${context.releaseType} · ID ${context.rymReleaseId ?? "unknown"}`,
      ),
      el("p", context.rymUrl),
    );
  } else if (context?.kind === "diary") {
    target.append(
      el(
        "strong",
        context.isLastPage ? "Diary · current last page" : "Diary · navigate to the last page",
      ),
      el("p", `Last date divider: ${context.lastDateLabel ?? "none found"}`),
    );
  } else target.append(el("p", contextError || "Open the matching RYM release or diary list."));
}
function contextBox(): HTMLElement {
  const box = el("div", "", "context");
  box.id = "page-context";
  fillContext(box);
  return box;
}
async function open(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid RateYourMusic URL.");
  }
  if (
    parsed.protocol !== "https:" ||
    (parsed.hostname !== "rateyourmusic.com" && parsed.hostname !== "www.rateyourmusic.com")
  ) {
    throw new Error("Refused to open non-RateYourMusic URL.");
  }
  await browser.tabs.create({ url: parsed.toString() });
  announce("Opened on RYM. Check the release matches your album.");
}
async function reload() {
  const [pendingResult, relistenResult, syncResult, diaryResult, statsResult] = await Promise.all([
    api.pending(),
    api.relisten(),
    api.syncQueue(),
    api.diaryQueue(),
    api.stats(),
  ]);
  pending = pendingResult.items;
  relisten = relistenResult.items;
  sync = syncResult.items;
  groups = diaryResult.groups;
  lastServerDate = diaryResult.lastAppendedDateLabel;
  stats = statsResult;
  for (const [id, value] of [
    ["rate", pending.length],
    ["listen", relisten.length],
    ["sync", sync.length],
    ["diary", groups.reduce((total, group) => total + group.items.length, 0)],
  ] as const) {
    const node = document.querySelector(`#${id}-count`);
    if (node) node.textContent = String(value);
  }
  render();
  void browser.runtime.sendMessage({ type: "REFRESH_BADGE" }).catch(() => undefined);
}
async function runListScan(allPages: boolean, unratedOnly = false) {
  announce(
    allPages
      ? "Scanning RYM pages (1.4s between pages to stay polite)…"
      : "Scanning current RYM page…",
  );
  const result = await page({ type: allPages ? "SCAN_ALL_LIST_PAGES" : "SCAN_LIST_PAGE" });
  const scanned = result.scanned;
  if (!scanned || scanned.albums.length === 0) {
    throw new Error(
      "No releases found on the active RYM tab. Open your RYM list or ratings page first.",
    );
  }
  announce(`Sending ${scanned.albums.length} releases to Tower…`);
  if (unratedOnly) {
    const queued = await api.importRelistenList({ albums: scanned.albums });
    await reload();
    announce(
      `${queued.added} unrated added to listen list, ${queued.alreadyQueued} already listed, ${queued.alreadyHandled} rated, ignored or single${scanned.stoppedEarly ? " (scan stopped early)" : ""}.`,
    );
    return;
  }
  const summary = await api.importKnownAlbums({ albums: scanned.albums });
  await reload();
  const note = scanned.stoppedEarly ? " (stopped early — scan remaining pages manually)" : "";
  announce(
    `Scanned ${scanned.pagesScanned} page(s): ${summary.imported} new, ${summary.updated} updated, ${summary.clearedPending} pending cleared${note}.`,
  );
}
async function syncTopCharts() {
  announce("Reading the RYM top 100s and your ratings (1.4s between pages to stay polite)…");
  const { charts: scan } = await page({ type: "SCAN_TOP_CHARTS" });
  if (!scan) throw new Error("No chart found. Reload the RYM page and try again.");
  const synced: string[] = [];
  for (const entry of scan.charts) {
    const { stored, rated } = await api.importChart(entry);
    const command = entry.chart === "all-time" ? "/top" : `/${entry.chart}`;
    synced.push(`${command}: ${stored} albums, ${rated} already rated`);
  }
  const note =
    scan.ratings === "signed-out"
      ? " You're not signed in to RYM, so your ratings weren't checked."
      : scan.ratings === "partial"
        ? " Some of your ratings pages couldn't be read. Sync again to finish."
        : "";
  announce(`Synced. ${synced.join(". ")}.${note}`);
}
function renderRate() {
  mainElement.append(
    button("Poll scrobbles now", async () => {
      const result = await api.poll();
      await reload();
      announce(
        `${result.scrobblesFetched} scrobbles fetched · ${result.completedAlbums} completed albums.`,
      );
    }),
  );
  if (!pending.length)
    mainElement.append(el("p", "All caught up. Completed albums will appear here.", "empty"));
  renderRatingCards(pending, ["snooze", "ignore"]);
}
function buildRatingControls(
  item: PendingAlbumItem,
  modes: ("snooze" | "ignore")[],
  submitLabel = "Rate",
): HTMLElement[] {
  const grid = el("div", "", "stars");
  const submit = button(
    submitLabel,
    async () => {
      const score = choices.get(item.album.id);
      if (!score) throw new Error("Choose a star rating first.");
      await api.rate(item.album.id, {
        scoreHalfStars: score,
        note: (notes.get(item.album.id) ?? item.rating.note)?.trim() || null,
      });
      choices.delete(item.album.id);
      notes.delete(item.album.id);
      if (expandedRateId === item.album.id) expandedRateId = null;
      await reload();
      announce("Rating saved. Ready in RYM Sync.");
    },
    true,
  );
  submit.disabled = !choices.has(item.album.id);
  for (const score of HALF_STAR_SCORES) {
    const star = button(`${(score / 2).toFixed(1)}★`, () => {
      choices.set(item.album.id, score);
      for (const child of grid.children) child.setAttribute("aria-pressed", String(child === star));
      submit.disabled = false;
    });
    star.setAttribute("aria-label", formatScoreSummary(score));
    star.setAttribute("aria-pressed", String(choices.get(item.album.id) === score));
    star.append(el("small", `${score}/10`));
    grid.append(star);
  }
  const note = el("textarea");
  note.placeholder = "A quick thought, if you like…";
  note.value = notes.get(item.album.id) ?? item.rating.note ?? "";
  note.oninput = () => notes.set(item.album.id, note.value);
  return [
    grid,
    field("Note (optional)", note),
    actions(
      submit,
      ...modes.map((mode) =>
        button(mode === "snooze" ? "Snooze" : "Ignore", async () => {
          await api.skip(item.album.id, { mode });
          await reload();
          announce(mode === "snooze" ? "Moved to your listen list." : "Album ignored.");
        }),
      ),
    ),
  ];
}
function renderRatingCards(
  items: PendingAlbumItem[],
  modes: ("snooze" | "ignore")[],
  target: HTMLElement = mainElement,
) {
  for (const item of items) {
    const card = el("article", "", "card");
    card.append(albumHeader(item.album), ...buildRatingControls(item, modes));
    target.append(card);
  }
}
function renderListenItems(target: HTMLElement) {
  target.replaceChildren();
  if (!relisten.length) {
    target.append(
      el("p", "No albums queued yet. Add one above or snooze an album from Rate.", "empty"),
    );
    return;
  }
  const query = listenFilter.trim().toLowerCase();
  const visible = query
    ? relisten.filter(
        (item) =>
          item.album.artist.toLowerCase().includes(query) ||
          item.album.title.toLowerCase().includes(query),
      )
    : relisten;
  if (!visible.length) {
    target.append(el("p", "No matching albums in your listen list.", "empty"));
    return;
  }
  for (const item of visible) {
    const card = el("article", "", "card");
    card.append(albumHeader(item.album));
    const meta = el("div", "", "meta-row");
    meta.append(
      el(
        "span",
        item.latestListen ? "Re-listen" : "To listen",
        item.latestListen ? "pill" : "pill new",
      ),
    );
    if (item.album.releaseYear) meta.append(el("span", String(item.album.releaseYear), "pill"));
    card.append(meta);
    const expanded = expandedRateId === item.album.id;
    card.append(
      actions(
        button("Open on RYM", () =>
          open(item.album.rymUrl ?? buildRymSearchUrl(item.album.artist, item.album.title)),
        ),
        button(expanded ? "Hide Rating" : "Rate", () => {
          expandedRateId = expanded ? null : item.album.id;
          renderListenItems(target);
        }),
        button("Remove", async () => {
          await api.removeRelisten(item.album.id);
          if (expandedRateId === item.album.id) expandedRateId = null;
          await reload();
          announce(`Removed ${item.album.artist} — ${item.album.title} from listen list.`);
        }),
      ),
    );
    if (expanded) {
      const drawer = el("div", "", "rate-drawer");
      drawer.append(...buildRatingControls(item, [], "Save Rating"));
      card.append(drawer);
    }
    target.append(card);
  }
}
function renderListen() {
  const quickContext = el("div", "", "context");
  quickContext.id = "listen-context";
  fillListenContext(quickContext);

  const form = el("form", "", "card");
  form.append(
    el("h3", "Add album to listen to"),
    el("p", "Added albums join your queue and prompt for a rating once you finish them.", "muted"),
  );
  const artistInput = el("input");
  artistInput.id = "listen-artist-input";
  artistInput.type = "text";
  artistInput.placeholder = "e.g. Radiohead";
  artistInput.autocomplete = "off";
  artistInput.value = draftArtist;
  artistInput.oninput = () => {
    draftArtist = artistInput.value;
  };
  const albumInput = el("input");
  albumInput.id = "listen-album-input";
  albumInput.type = "text";
  albumInput.placeholder = "e.g. Kid A";
  albumInput.autocomplete = "off";
  albumInput.value = draftAlbum;
  albumInput.oninput = () => {
    draftAlbum = albumInput.value;
  };
  const addSubmit = el("button", "Add to List", "primary");
  addSubmit.type = "submit";
  const submitRow = el("div", "", "actions");
  submitRow.append(addSubmit);
  form.append(field("Artist", artistInput), field("Album", albumInput), submitRow);
  form.onsubmit = (event) => {
    event.preventDefault();
    void perform(async () => {
      const artist = artistInput.value.trim();
      const title = albumInput.value.trim();
      if (!artist || !title) throw new Error("Enter both an artist and an album title.");
      const result = await api.addListen({ artist, title });
      if (result.outcome === "added") {
        draftArtist = "";
        draftAlbum = "";
        await reload();
        announce(`Added ${artist} — ${title} to your listen list.`);
        return;
      }
      if (result.outcome === "alreadyQueued") {
        announce(`${artist} — ${title} is already on your listen list.`);
        return;
      }
      announce(`${artist} — ${title} is already rated.`);
    });
  };

  const bulk = el("details", "", "card");
  const bulkText = el("textarea");
  bulkText.placeholder = "Artist - Album, one per line";
  const bulkFile = el("input");
  bulkFile.type = "file";
  bulkFile.accept = ".csv,.txt,text/csv,text/plain";
  bulk.append(
    el("summary", "Bulk add or import"),
    el(
      "p",
      "Paste Artist - Album lines, upload a playlist CSV, or queue unrated albums from an open RYM list.",
      "muted",
    ),
    field("Albums", bulkText),
    field("Or a playlist file", bulkFile),
    actions(
      button("Import List", async () => {
        const text = bulkText.value.trim() || (await bulkFile.files?.[0]?.text()) || "";
        if (!text.trim()) throw new Error("Paste albums or choose a file first.");
        const result = await api.importRelisten(text);
        bulkText.value = "";
        await reload();
        announce(
          `${result.added} added, ${result.alreadyQueued} already listed, ${result.alreadyHandled} already rated or ignored.`,
        );
      }),
      button("Queue Unrated from RYM List", () => runListScan(true, true)),
    ),
  );

  const chart = el("div", "", "card");
  chart.append(
    el("h3", "RYM Top 100s"),
    el(
      "p",
      `Lets the Telegram bot pick an album you haven't heard: /top for all-time, /${new Date().getFullYear()} for this year. Needs an RYM page in the active tab.`,
      "muted",
    ),
    actions(button("Sync RYM Top 100s", syncTopCharts)),
  );

  const listHeader = el("div", "", "section-header");
  listHeader.append(el("h3", `Listen list (${relisten.length})`));

  const listContainer = el("div");
  listContainer.id = "listen-items";
  renderListenItems(listContainer);

  mainElement.append(quickContext, form, bulk, chart, listHeader);
  if (relisten.length >= 6) {
    const search = el("input");
    search.type = "search";
    search.placeholder = "Filter by artist or album…";
    search.value = listenFilter;
    search.oninput = () => {
      listenFilter = search.value;
      renderListenItems(listContainer);
    };
    mainElement.append(search);
  }
  mainElement.append(listContainer);
}
function renderSync() {
  mainElement.append(
    contextBox(),
    el(
      "p",
      "Open a release, verify the match, then apply your rating. Mark synced after RYM confirms it saved.",
      "muted",
    ),
  );
  if (!sync.length) mainElement.append(el("p", "No ratings waiting for RYM.", "empty"));
  for (const item of sync) {
    const card = el("article", "", "card");
    card.append(
      albumHeader(item.album),
      el("div", formatScoreSummary(item.rating.scoreHalfStars), "score"),
    );
    if (item.rating.note) card.append(el("p", item.rating.note, "note"));
    const mark = button(
      "Mark Synced",
      async () => {
        const result = await page({ type: "GET_PAGE_CONTEXT" });
        const release = result.context;
        if (release?.kind !== "release")
          throw new Error("Open the matched RYM release before marking synced.");
        if (confirmedUrl !== release.rymUrl)
          throw new Error(
            "The active release changed. Confirm the rating on the current release again.",
          );
        await api.markSynced(item.album.id, {
          rymUrl: release.rymUrl,
          rymReleaseId: release.rymReleaseId,
          releaseYear: release.releaseYear,
          releaseType: release.releaseType,
        });
        await reload();
        announce("Marked synced. Eligible 2026 releases are queued in Diary.");
      },
      true,
    );
    mark.disabled = true;
    let confirmedUrl: string | null = null;
    const confirmation = el("input");
    confirmation.type = "checkbox";
    confirmation.onchange = () => {
      confirmedUrl = confirmation.checked && context?.kind === "release" ? context.rymUrl : null;
      mark.disabled = !confirmedUrl;
    };
    const check = field("I verified this release and RYM saved my rating ", confirmation);
    card.append(
      actions(
        button("Open / Next", () =>
          open(item.album.rymUrl ?? buildRymSearchUrl(item.album.artist, item.album.title)),
        ),
        button("Highlight", async () => {
          const result = await page({
            type: "HIGHLIGHT_RATING",
            score: item.rating.scoreHalfStars,
          });
          announce(result.message ?? "Star highlighted.");
        }),
        button("Apply Star", async () => {
          const result = await page({ type: "APPLY_RATING", score: item.rating.scoreHalfStars });
          announce(result.message ?? "Check RYM saved the rating.");
        }),
      ),
      check,
      actions(mark),
    );
    mainElement.append(card);
  }
}
function diaryIsCorrect(): boolean {
  if (context?.kind !== "diary" || !settings.diaryListUrl) return false;
  const listIdentity = (url: string) =>
    new URL(url).pathname.split("/").filter(Boolean).slice(0, 3).join("/");
  return listIdentity(context.url) === listIdentity(settings.diaryListUrl);
}
function updateDiaryDateState() {
  for (const target of mainElement.querySelectorAll<HTMLElement>("[data-date-state]")) {
    const label = target.dataset.dateState;
    if (!label) continue;
    const diary = context?.kind === "diary" ? context : null;
    const present =
      diaryIsCorrect() && diary?.isLastPage && !needsDateDivider(diary.lastDateLabel, label);
    target.textContent = present
      ? "Date divider already at the bottom of the open list."
      : diaryIsCorrect() && diary?.isLastPage
        ? "Date divider needed on the open last page."
        : "Open the configured diary’s last page to check its date divider.";
    const append = target.parentElement?.querySelector<HTMLButtonElement>("[data-append-date]");
    if (append) append.disabled = Boolean(present);
  }
}
async function prepareDiary(message: PageMessage) {
  await readContext();
  if (!diaryIsCorrect())
    throw new Error("Open the configured Diary List before preparing an append.");
  const result = await page(message);
  announce(result.message ?? "Prepared. Review and submit on RYM.");
}
function renderDiaryItem(item: DiaryAppendItem): HTMLElement {
  const card = el("article", "", "card");
  card.append(albumHeader(item));
  const marked = button("Mark Appended", async () => {
    await api.markAppended(item.listenId, { diaryDateLabel: item.diaryDateLabel });
    await reload();
    announce("Listen marked appended.");
  });
  marked.disabled = true;
  const confirm = el("input");
  confirm.type = "checkbox";
  confirm.onchange = () => {
    marked.disabled = !confirm.checked;
  };
  card.append(
    actions(
      button("Append Release", () =>
        prepareDiary({ type: "PREPARE_DIARY_APPEND", mode: "release", item }),
      ),
      button("Copy Entry", async () => {
        await navigator.clipboard.writeText(diaryReleaseReference(item));
        announce("Release reference copied. Paste into RYM’s add release form.");
      }),
    ),
    field("I submitted this release to the diary on RYM ", confirm),
    actions(marked),
  );
  return card;
}
function renderDiary() {
  mainElement.append(
    contextBox(),
    actions(
      button("Open Diary List", async () => {
        if (!settings.diaryListUrl) throw new Error("Set your Diary List URL in Settings first.");
        await open(settings.diaryListUrl);
      }),
      button("Scan Open List (All Pages)", () => runListScan(true), true),
      button("Queue Unrated for Re-listen", () => runListScan(true, true)),
      button("Scan Current Page", () => runListScan(false)),
    ),
    el(
      "p",
      "Use Scan Open List on page 1 of your RYM diary (or your RYM ratings page) to record already-entered releases so they won't re-prompt. For appending new releases, open the last page and Add item. Queue Unrated for Re-listen scans the open list from this page onward: import your RYM catalog CSV in Settings first, so only unrated albums are queued.",
      "muted",
    ),
  );
  if (lastServerDate)
    mainElement.append(el("p", `Last server-confirmed date: ${lastServerDate}`, "muted"));
  if (!groups.length) mainElement.append(el("p", "No 2026 releases waiting to append.", "empty"));
  for (const group of groups) {
    const section = el("section", "", "group");
    section.append(el("h2", group.diaryDateLabel));
    const dateState = el("p", "", "muted");
    dateState.dataset.dateState = group.diaryDateLabel;
    const blurb = el("textarea");
    blurb.placeholder = "A few words about the day…";
    blurb.value = blurbs.get(group.dateIso) ?? "";
    blurb.oninput = () => blurbs.set(group.dateIso, blurb.value);
    const appendDate = button("Append Date Divider", () =>
      prepareDiary({
        type: "PREPARE_DIARY_APPEND",
        mode: "date",
        dateLabel: group.diaryDateLabel,
        blurb: blurb.value,
      }),
    );
    appendDate.dataset.appendDate = "true";
    section.append(
      dateState,
      field("Day blurb (optional)", blurb),
      actions(
        appendDate,
        button("Copy Date Divider", async () => {
          await navigator.clipboard.writeText(
            buildDiaryDateText(group.diaryDateLabel, blurb.value),
          );
          announce("Date divider copied. Paste as a text item on RYM.");
        }),
      ),
    );
    for (const item of group.items) section.append(renderDiaryItem(item));
    mainElement.append(section);
  }
  updateDiaryDateState();
}
function renderSettings() {
  const form = el("form");
  const inputs: Partial<Record<keyof Settings, HTMLInputElement>> = {};
  for (const [key, title, type] of [
    ["serverUrl", "Server URL", "url"],
    ["apiToken", "API token", "password"],
    ["diaryListUrl", "2026 Diary List URL", "url"],
    ["pollMinutes", "Poll interval (minutes)", "number"],
  ] as const) {
    const input = el("input");
    input.type = type;
    input.value = String(settings[key]);
    input.autocomplete = "off";
    if (key === "pollMinutes") {
      input.min = "1";
      input.max = "1440";
    }
    inputs[key] = input;
    form.append(field(title, input));
  }
  const notifications = el("input");
  notifications.type = "checkbox";
  notifications.checked = settings.desktopNotifications;
  form.append(field("Desktop notifications ", notifications));
  const requestOriginPermission = async (rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl);
      await browser.permissions?.request?.({
        origins: [`${parsed.protocol}//${parsed.hostname}/*`],
      });
    } catch {}
  };
  const save = async () => {
    const next = {
      ...settings,
      serverUrl: inputs.serverUrl?.value.trim() ?? "",
      apiToken: inputs.apiToken?.value ?? "",
      diaryListUrl: inputs.diaryListUrl?.value.trim() ?? "",
      pollMinutes: Number(inputs.pollMinutes?.value),
      desktopNotifications: notifications.checked,
    };
    await requestOriginPermission(next.serverUrl);
    await saveSettings(next);
    settings = await getSettings();
    api = new ApiClient(settings);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
  };
  form.append(
    actions(
      button(
        "Save Settings",
        async () => {
          announce("Saving settings…");
          await save();
          await reload();
          announce("Settings saved.");
        },
        true,
      ),
      button("Test Connection", async () => {
        const candidateUrl = inputs.serverUrl?.value.trim() ?? "";
        const candidateToken = inputs.apiToken?.value.trim() ?? "";
        if (!candidateUrl) throw new Error("Enter a Server URL first.");
        validateSettings({ ...settings, serverUrl: candidateUrl, apiToken: candidateToken });
        announce(`Testing ${candidateUrl}…`);
        await requestOriginPermission(candidateUrl);
        const probe = new ApiClient({ serverUrl: candidateUrl, apiToken: candidateToken });
        const health = await probe.status();
        announce(
          health.ok
            ? `Connected · ${health.counts.pendingCount} pending · last poll ${health.lastPolledAt ?? "not yet run"}`
            : "Server health check failed.",
        );
      }),
    ),
  );
  const csvInput = el("input");
  csvInput.type = "file";
  csvInput.accept = ".csv,text/csv";
  const csvCard = el("div", "", "card");
  csvCard.append(
    el("h3", "Import RYM Catalog CSV (optional)"),
    el("p", "Skip all historically rated albums from your RYM profile export.", "muted"),
    csvInput,
    actions(
      button("Import CSV", async () => {
        const file = csvInput.files?.[0];
        if (!file) throw new Error("Choose a CSV file first.");
        announce("Importing RYM CSV…");
        const text = await file.text();
        const result = await api.importRymCsv(text);
        await reload();
        announce(`Imported ${result.imported} rated albums (${result.skipped} skipped).`);
      }),
    ),
  );
  mainElement.append(
    form,
    el(
      "p",
      "The token is stored locally in this browser. Use HTTPS when connecting outside your trusted network.",
      "muted",
    ),
    csvCard,
  );
  if (stats) {
    const grid = el("div", "", "stats");
    for (const [title, value] of [
      ["Albums", stats.totalAlbums],
      ["Listens", stats.totalListens],
      ["Synced", stats.syncedCount],
      [
        "Average stars",
        stats.averageHalfStars === null ? "—" : (stats.averageHalfStars / 2).toFixed(1),
      ],
    ] as const) {
      const cell = el("div", title);
      cell.append(el("strong", String(value)));
      grid.append(cell);
    }
    mainElement.append(grid);
  }
}
function render() {
  mainElement.replaceChildren();
  for (const node of document.querySelectorAll<HTMLElement>("[data-tab]"))
    node.setAttribute("aria-pressed", String(node.dataset.tab === tab));
  ({
    rate: renderRate,
    listen: renderListen,
    sync: renderSync,
    diary: renderDiary,
    settings: renderSettings,
  })[tab]();
}
for (const node of document.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
  node.onclick = () => {
    tab = node.dataset.tab as Tab;
    render();
    void readContext();
  };
}
document.querySelector<HTMLButtonElement>("#refresh")?.addEventListener(
  "click",
  () =>
    void perform(async () => {
      await reload();
      await readContext();
      announce("Queues refreshed.");
    }),
);
browser.tabs.onActivated.addListener(() => {
  void readContext();
});
browser.tabs.onUpdated.addListener((_id, changes) => {
  if (changes.status === "complete") void readContext();
});
window.setInterval(() => {
  if (tab === "sync" || tab === "diary" || tab === "listen") void readContext();
}, 3000);
void (async () => {
  try {
    settings = await getSettings();
    api = new ApiClient(settings);
    render();
    await reload();
    await readContext();
    announce("Ready. Your queues are up to date.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Action failed. Try again.", true);
  }
})();
