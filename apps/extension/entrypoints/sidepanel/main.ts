import {
  buildRymSearchUrl,
  HALF_STAR_SCORES,
  type HalfStarScore,
  type StatsSummary,
} from "@records-recap/shared";
import { browser } from "wxt/browser";
import { ApiClient } from "../../src/lib/api";
import { addFinishedToday, type FinishedAlbum, getFinishedToday } from "../../src/lib/finished";
import type { PageContext, PageMessage, PageResponse } from "../../src/lib/messages";
import {
  buildListenList,
  buildQueue,
  DIARY_YEAR,
  goesToDiary,
  heardLabel,
  type Move,
  nextMove,
  type QueueItem,
} from "../../src/lib/queue";
import { buildDiaryDateText, diaryReleaseReference } from "../../src/lib/rym-dom";
import {
  DEFAULT_SETTINGS,
  getSettings,
  type Settings,
  saveSettings,
  validateSettings,
} from "../../src/lib/settings";
import { box, checkbox, cover, el, field, icon, keepFocus, TICK } from "./dom";
import { ratingBar, scoreText } from "./rating-bar";
import "./style.css";

const FILTER_FROM = 6;
const CONTEXT_EVERY_MS = 3000;
const MESSAGE_FOR_MS = 7000;
const FINISH_PAUSE_MS = 700;

function required<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Sidebar elements missing.");
  return node;
}

const mainElement = required("#main");
const statusElement = required("#status");
const leftElement = required("#left");
const checkButton = required<HTMLButtonElement>("#check");
const settingsButton = required<HTMLButtonElement>("#toggle-settings");

let settings: Settings = { ...DEFAULT_SETTINGS };
let api = new ApiClient(settings);
let view: "queue" | "settings" = "queue";
let queue: QueueItem[] = [];
let listed: QueueItem[] = [];
let finished: FinishedAlbum[] = [];
let stats: StatsSummary | null = null;
let lastDiaryDate: string | null = null;
let context: PageContext | null = null;
let currentKey: string | null = null;
let finishing: QueueItem | null = null;
let loaded = false;
let failure = "";
let snapshot = "";
let busy = false;
let draftArtist = "";
let draftAlbum = "";
let draftList = "";
let listenFilter = "";
let messageTimer = 0;
const open = { add: false, paste: false };
const scores = new Map<string, HalfStarScore>();
const notes = new Map<string, string>();
const blurbs = new Map<string, string>();
const applied = new Map<string, string>();
const accepted = new Map<string, string>();
const prepared = new Set<string>();

function announce(text: string, error = false) {
  window.clearTimeout(messageTimer);
  statusElement.textContent = text;
  statusElement.classList.toggle("error", error);
  if (text && !error) messageTimer = window.setTimeout(() => announce(""), MESSAGE_FOR_MS);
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

function button(
  text: string,
  handler: () => Promise<void> | void,
  kind: "do" | "plain" | "quiet" = "plain",
): HTMLButtonElement {
  const node = el("button", text, kind);
  node.type = "button";
  node.dataset.focus = `${kind}:${text}`;
  node.onclick = () => void perform(handler);
  return node;
}

function current(): QueueItem | null {
  const all = [...queue, ...listed];
  return all.find((item) => item.key === currentKey) ?? queue[0] ?? null;
}

function waiting(): QueueItem[] {
  return queue.filter((item) => item.key !== finishing?.key);
}

function scrollToTop() {
  mainElement.closest(".panel")?.scrollTo({ top: 0 });
  document.scrollingElement?.scrollTo({ top: 0 });
}

function select(item: QueueItem) {
  currentKey = item.key;
  render();
  scrollToTop();
  mainElement.querySelector<HTMLElement>("#album-title")?.focus({ preventScroll: true });
  void readContext();
}

function draftScore(item: QueueItem): HalfStarScore | null {
  return scores.get(item.key) ?? item.score;
}

function draftNote(item: QueueItem): string {
  return notes.get(item.key) ?? item.note ?? "";
}

function hasDraft(item: QueueItem): boolean {
  return draftScore(item) !== item.score || draftNote(item).trim() !== (item.note ?? "").trim();
}

async function page(message: PageMessage): Promise<PageResponse & { ok: true }> {
  const response = (await browser.runtime.sendMessage(message)) as PageResponse | undefined;
  if (!response) throw new Error("Background service unavailable. Reopen the sidebar.");
  if (!response.ok) throw new Error(response.error);
  return response;
}

async function readContext() {
  let next: PageContext | null = null;
  try {
    next = (await page({ type: "GET_PAGE_CONTEXT" })).context ?? null;
  } catch {}
  if (JSON.stringify(next) === JSON.stringify(context)) return;
  context = next;
  if (view === "queue" && !finishing) render();
}

async function openRym(url: string) {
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
}

function openRelease(item: QueueItem) {
  return openRym(item.rymUrl ?? buildRymSearchUrl(item.artist, item.title));
}

async function reload() {
  const results = await Promise.all([
    api.pending(),
    api.relisten(),
    api.syncQueue(),
    api.diaryQueue(),
    api.stats(),
    getFinishedToday(),
  ]);
  const [pending, relisten, sync, diary, summary, today] = results;
  const next = JSON.stringify(results);
  const changed = next !== snapshot || !loaded || failure !== "";
  snapshot = next;
  queue = buildQueue(pending.items, sync.items, diary.groups);
  listed = buildListenList(relisten.items);
  lastDiaryDate = diary.lastAppendedDateLabel;
  stats = summary;
  finished = today;
  loaded = true;
  failure = "";
  if (changed) render();
  void browser.runtime.sendMessage({ type: "REFRESH_BADGE" }).catch(() => undefined);
}

async function refreshQuietly() {
  if (busy || finishing || view !== "queue" || !loaded) return;
  await reload().catch(() => undefined);
}

function forget(item: QueueItem) {
  scores.delete(item.key);
  notes.delete(item.key);
  applied.delete(item.key);
  accepted.delete(item.key);
  prepared.delete(item.key);
}

async function finish(item: QueueItem, message: string) {
  finished = await addFinishedToday(item);
  finishing = item;
  forget(item);
  render();
  announce(message);
  await new Promise((resolve) => setTimeout(resolve, FINISH_PAUSE_MS));
  finishing = null;
  currentKey = null;
  snapshot = "";
  await reload();
}

async function saveRating(item: QueueItem) {
  const score = draftScore(item);
  if (!score) throw new Error("Choose a rating first.");
  await api.rate(item.albumId, {
    scoreHalfStars: score,
    note: draftNote(item).trim() || null,
  });
  forget(item);
  currentKey = `album-${item.albumId}`;
  snapshot = "";
  await reload();
  await readContext();
}

async function applyStars(item: QueueItem, type: "APPLY_RATING" | "HIGHLIGHT_RATING") {
  if (!item.score) throw new Error("Save a rating first.");
  const result = await page({ type, score: item.score });
  if (type === "APPLY_RATING" && context?.kind === "release") {
    applied.set(item.key, context.rymUrl);
    render();
  }
  announce(result.message ?? "Check the stars on RateYourMusic.");
}

async function confirmStars(item: QueueItem) {
  const confirmed = context?.kind === "release" ? context.rymUrl : null;
  const release = (await page({ type: "GET_PAGE_CONTEXT" })).context;
  if (release?.kind !== "release") throw new Error("Go back to the release page to confirm.");
  if (release.rymUrl !== confirmed) {
    context = release;
    render();
    throw new Error("The open release changed. Check the stars on this page first.");
  }
  const result = await api.markSynced(item.albumId, {
    rymUrl: release.rymUrl,
    rymReleaseId: release.rymReleaseId,
    releaseYear: release.releaseYear,
    releaseType: release.releaseType,
  });
  if (!result.queuedForDiary) {
    await finish(item, `${item.title} is done.`);
    return;
  }
  forget(item);
  currentKey = `album-${item.albumId}`;
  snapshot = "";
  await reload();
}

async function fillDiary(item: QueueItem, mode: "date" | "release") {
  if (!item.append) return;
  const result = await page(
    mode === "date"
      ? {
          type: "PREPARE_DIARY_APPEND",
          mode,
          dateLabel: item.append.diaryDateLabel,
          blurb: blurbs.get(item.append.dateIso) ?? "",
        }
      : { type: "PREPARE_DIARY_APPEND", mode, item: item.append },
  );
  if (mode === "release") prepared.add(item.key);
  render();
  announce(result.message ?? "Form filled. Check it and submit it on RateYourMusic.");
  await readContext();
}

async function confirmDiary(item: QueueItem) {
  if (!item.append) return;
  await api.markAppended(item.append.listenId, { diaryDateLabel: item.append.diaryDateLabel });
  await finish(item, `${item.title} is done.`);
}

async function copyDiary(item: QueueItem, mode: "date" | "release") {
  if (!item.append) return;
  await navigator.clipboard.writeText(
    mode === "date"
      ? buildDiaryDateText(item.append.diaryDateLabel, blurbs.get(item.append.dateIso) ?? "")
      : diaryReleaseReference(item.append),
  );
  announce(
    mode === "date"
      ? "Date copied. Paste it as a text item on RateYourMusic."
      : "Release copied. Paste it into the add release form.",
  );
}

interface StepLine {
  title: string;
  detail: string;
  action: HTMLButtonElement | null;
  extras: (HTMLElement | null)[];
}

function rateLine(item: QueueItem, state: "done" | "now" | "later"): StepLine {
  const score = draftScore(item);
  const save = button("Save", () => saveRating(item), "do");
  save.disabled = !score;
  save.id = "save-rating";
  return {
    title: "Save the rating",
    detail:
      state === "done" && item.score
        ? `${scoreText(item.score)}, kept on your server`
        : "On your server first",
    action: state === "now" ? save : null,
    extras: [],
  };
}

function rymLine(item: QueueItem, state: "done" | "now" | "later", move: Move): StepLine {
  const title = "Put it on RateYourMusic";
  if (state === "done") {
    return { title, detail: "Saved on the release page", action: null, extras: [] };
  }
  if (state === "later") {
    return { title, detail: "Fills the stars on the release page", action: null, extras: [] };
  }
  const score = item.score ? scoreText(item.score) : "";
  const same = button("It's already there", () => confirmStars(item), "quiet");
  if (move === "confirm-rating") {
    return {
      title,
      detail: "Check that the stars were saved",
      action: button("It's saved", () => confirmStars(item), "do"),
      extras: [button("Apply again", () => applyStars(item, "APPLY_RATING"), "quiet")],
    };
  }
  if (move === "apply") {
    return {
      title,
      detail: context?.kind === "release" ? `On the page of ${context.title}` : "",
      action: button(`Apply ${score}`, () => applyStars(item, "APPLY_RATING"), "do"),
      extras: [
        button("Show me the star", () => applyStars(item, "HIGHLIGHT_RATING"), "quiet"),
        same,
      ],
    };
  }
  const other = context?.kind === "release" ? context : null;
  return {
    title,
    detail: item.rymUrl ? "Opens the release page" : "Opens a search, then pick the release",
    action: button("Open", () => openRelease(item), "do"),
    extras: other
      ? [
          el("p", `The open page is ${other.title}.`),
          button(
            "It's the same album",
            () => {
              accepted.set(item.key, other.rymUrl);
              render();
            },
            "quiet",
          ),
        ]
      : [],
  };
}

function diaryLine(item: QueueItem, state: "done" | "now" | "later", move: Move): StepLine {
  const title = `Add it to the ${DIARY_YEAR} diary`;
  const label = item.append?.diaryDateLabel ?? "";
  if (state !== "now") {
    return {
      title,
      detail: state === "done" ? `Under ${label}` : "Under the day you finished it",
      action: null,
      extras: [],
    };
  }
  const copy = (mode: "date" | "release") => button("Copy", () => copyDiary(item, mode), "quiet");
  const there = button("It's already there", () => confirmDiary(item), "quiet");
  switch (move) {
    case "set-diary":
      return {
        title,
        detail: "Needs the address of your diary list",
        action: button("Set it", () => show("settings"), "do"),
        extras: [there],
      };
    case "last-page":
      return {
        title,
        detail: "Go to the last page of the list",
        action: null,
        extras: [there],
      };
    case "add-date": {
      const blurb = el("textarea");
      blurb.rows = 1;
      blurb.placeholder = "A few words about the day, if you like";
      blurb.dataset.focus = "blurb";
      blurb.setAttribute("aria-label", "A few words about the day");
      const day = item.append?.dateIso ?? "";
      blurb.value = blurbs.get(day) ?? "";
      blurb.oninput = () => blurbs.set(day, blurb.value);
      return {
        title,
        detail: `${label} isn't in the list yet`,
        action: button("Add the date", () => fillDiary(item, "date"), "do"),
        extras: [blurb, copy("date"), there],
      };
    }
    case "add-release":
      return {
        title,
        detail: `Under ${label}`,
        action: button("Add", () => fillDiary(item, "release"), "do"),
        extras: [copy("release"), there],
      };
    case "confirm-diary":
      return {
        title,
        detail: "Submit the form on RateYourMusic",
        action: button("It's there", () => confirmDiary(item), "do"),
        extras: [
          button("Fill it again", () => fillDiary(item, "release"), "quiet"),
          copy("release"),
        ],
      };
    default:
      return {
        title,
        detail: lastDiaryDate ? `Under ${label}. Last date: ${lastDiaryDate}` : `Under ${label}`,
        action: button("Open", () => openRym(settings.diaryListUrl), "do"),
        extras: [there],
      };
  }
}

function stepList(item: QueueItem): HTMLElement {
  const done = finishing?.key === item.key;
  const at = done ? 3 : hasDraft(item) ? 0 : ["rate", "rym", "diary"].indexOf(item.step);
  const move = nextMove(item, {
    context,
    diaryListUrl: settings.diaryListUrl,
    appliedUrl: applied.get(item.key) ?? null,
    acceptedUrl: accepted.get(item.key) ?? null,
    prepared: prepared.has(item.key),
  });
  const list = el("ol", "", "steps");
  const makers = [rateLine, rymLine];
  if (goesToDiary(item, context)) makers.push(diaryLine);
  makers.forEach((make, index) => {
    const ready = index > 0 || draftScore(item) !== null;
    const state = index < at ? "done" : index === at ? "now" : "later";
    const line = make(item, state, move);
    const extras = line.extras.filter((extra) => extra !== null);
    list.append(
      box(
        "li",
        state === "now" && !ready ? "now waiting" : state,
        box("span", "pip", state === "done" ? icon(TICK) : null),
        box(
          "div",
          "",
          el("b", line.title),
          el("small", line.detail),
          state === "done" ? el("span", "Done", "sr") : null,
        ),
        line.action,
        extras.length ? box("div", "extras", ...extras) : null,
      ),
    );
  });
  return list;
}

function albumCard(item: QueueItem): HTMLElement {
  const title = el("h2", item.title);
  title.id = "album-title";
  title.tabIndex = -1;
  const note = el("textarea", "", "note");
  note.rows = 1;
  note.placeholder = "A quick thought, if you like";
  note.setAttribute("aria-label", "Note about this album");
  note.dataset.focus = "note";
  note.value = draftNote(item);
  const refreshSteps = () => {
    card.querySelector(".steps")?.replaceWith(stepList(item));
  };
  note.oninput = () => {
    notes.set(item.key, note.value);
    refreshSteps();
  };
  const card = box(
    "section",
    "card",
    box(
      "div",
      "album",
      cover("card", item),
      box(
        "div",
        "",
        el("p", heardLabel(item), "heard"),
        title,
        el("p", item.releaseYear ? `${item.artist}, ${item.releaseYear}` : item.artist, "by"),
      ),
    ),
    ratingBar(draftScore(item), (score) => {
      scores.set(item.key, score);
      refreshSteps();
    }),
    note,
    stepList(item),
  );
  if (item.step === "rate") card.append(alsoRow(item));
  return card;
}

function alsoRow(item: QueueItem): HTMLElement {
  if (item.listed) {
    return box(
      "div",
      "also",
      button("Open on RateYourMusic", () => openRelease(item)),
      button("Take it off the list", async () => {
        await api.removeRelisten(item.albumId);
        forget(item);
        currentKey = null;
        await reload();
        announce(`${item.title} is off your list.`);
      }),
    );
  }
  return box(
    "div",
    "also",
    button("Hear it again first", async () => {
      await api.skip(item.albumId, { mode: "snooze" });
      forget(item);
      currentKey = null;
      await reload();
      announce(`${item.title} moved to your list to hear.`);
    }),
    button("Not an album", async () => {
      await api.skip(item.albumId, { mode: "ignore" });
      forget(item);
      currentKey = null;
      await reload();
      announce(`${item.title} won't come back.`);
    }),
  );
}

function restCard(): HTMLElement {
  if (failure) {
    return box(
      "section",
      "card rest",
      el("h2", "No connection to your server"),
      el("p", failure),
      box(
        "div",
        "also",
        button("Try again", start, "do"),
        button("Settings", () => show("settings")),
      ),
    );
  }
  if (!loaded) return box("section", "card rest", el("p", "Getting your albums…"));
  const next = listed[0];
  return box(
    "section",
    "card rest",
    el("h2", "All caught up"),
    el(
      "p",
      next
        ? `The next album you finish shows up here. ${next.title} by ${next.artist} is first on your list to hear.`
        : "The next album you finish shows up here.",
    ),
    box("div", "also", button("Check for new albums", checkForAlbums, "do")),
  );
}

function albumRow(item: QueueItem, chosen: boolean): HTMLElement {
  const row = box(
    "button",
    "row",
    cover("row", item),
    box("span", "", el("b", item.title), el("small", item.artist)),
    el("em", item.score && !item.listed ? scoreText(item.score) : ""),
  );
  row.type = "button";
  row.dataset.focus = `row:${item.key}`;
  if (chosen) row.setAttribute("aria-current", "true");
  row.onclick = () => select(item);
  return box("li", "", row);
}

function listRows(chosen: QueueItem | null): HTMLElement[] {
  const query = listenFilter.trim().toLowerCase();
  const visible = listed.filter((item) =>
    `${item.artist} ${item.title}`.toLowerCase().includes(query),
  );
  if (!visible.length) return [el("li", "Nothing on your list matches.", "empty")];
  return visible.map((item) => albumRow(item, item.key === chosen?.key));
}

function sideLists(): HTMLElement {
  const chosen = finishing ?? current();
  const side = el("aside");
  if (waiting().length) {
    side.append(
      el("h3", "To finish"),
      box("ul", "", ...waiting().map((item) => albumRow(item, item.key === chosen?.key))),
    );
  }
  if (finished.length) {
    side.append(
      el("h3", "Done today"),
      box(
        "ul",
        "",
        ...finished.map((album) =>
          box(
            "li",
            "row",
            cover("done", album),
            box("span", "", el("b", album.title), el("small", album.artist)),
            el("em", album.score ? scoreText(album.score) : ""),
          ),
        ),
      ),
    );
  }
  const add = button(
    open.add ? "Close" : "Add",
    () => {
      open.add = !open.add;
      render();
      if (open.add) mainElement.querySelector<HTMLElement>("#listen-artist")?.focus();
    },
    "quiet",
  );
  add.dataset.focus = "toggle-add";
  add.setAttribute("aria-expanded", String(open.add));
  add.setAttribute("aria-label", open.add ? "Close the add form" : "Add an album to hear");
  side.append(box("div", "head", el("h3", "To hear"), add));
  if (open.add) side.append(addForm());
  if (!listed.length) {
    side.append(el("p", "Albums you want to hear, or hear again, wait here.", "empty"));
    return side;
  }
  const rows = box("ul", "", ...listRows(chosen));
  if (listed.length >= FILTER_FROM) {
    const search = el("input");
    search.type = "search";
    search.placeholder = "Find an artist or album";
    search.setAttribute("aria-label", "Find an album on your list");
    search.dataset.focus = "filter";
    search.value = listenFilter;
    search.oninput = () => {
      listenFilter = search.value;
      rows.replaceChildren(...listRows(finishing ?? current()));
    };
    side.append(search);
  }
  side.append(rows);
  return side;
}

async function addAlbum(payload: Parameters<ApiClient["addListen"]>[0]): Promise<boolean> {
  const result = await api.addListen(payload);
  if (result.outcome === "added") {
    await reload();
    announce(`${payload.title} is on your list to hear.`);
    return true;
  }
  announce(
    result.outcome === "alreadyQueued"
      ? `${payload.title} is already on your list.`
      : `You already rated ${payload.title}.`,
  );
  return false;
}

function textInput(
  id: string,
  placeholder: string,
  value: string,
  onInput: (value: string) => void,
): HTMLInputElement {
  const input = el("input");
  input.id = id;
  input.type = "text";
  input.placeholder = placeholder;
  input.autocomplete = "off";
  input.dataset.focus = id;
  input.value = value;
  input.oninput = () => onInput(input.value);
  return input;
}

function openReleaseRow(): HTMLElement | null {
  if (context?.kind !== "release") return null;
  const release = context;
  const artist = release.artist;
  return box(
    "div",
    "open-release",
    box(
      "p",
      "",
      el("small", "Open on RateYourMusic"),
      el("b", artist ? `${release.title}, ${artist}` : release.title),
    ),
    button(
      artist ? "Add this one" : "Use its title",
      async () => {
        if (!artist) {
          draftAlbum = release.title;
          render();
          return;
        }
        await addAlbum({
          artist,
          title: release.title,
          rymUrl: release.rymUrl,
          rymReleaseId: release.rymReleaseId,
          releaseYear: release.releaseYear,
          releaseType: release.releaseType,
        });
      },
      "do",
    ),
  );
}

function addForm(): HTMLElement {
  const submit = el("button", "Add to the list", "do");
  submit.type = "submit";
  const form = box(
    "form",
    "",
    field(
      "Artist",
      textInput("listen-artist", "Radiohead", draftArtist, (value) => {
        draftArtist = value;
      }),
    ),
    field(
      "Album",
      textInput("listen-album", "Kid A", draftAlbum, (value) => {
        draftAlbum = value;
      }),
    ),
    submit,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    void perform(async () => {
      const artist = draftArtist.trim();
      const title = draftAlbum.trim();
      if (!artist || !title) throw new Error("Enter both an artist and an album title.");
      if (!(await addAlbum({ artist, title }))) return;
      draftArtist = "";
      draftAlbum = "";
      render();
    });
  };

  const text = el("textarea");
  text.rows = 4;
  text.placeholder = "Artist - Album, one per line";
  text.dataset.focus = "paste-list";
  text.value = draftList;
  text.oninput = () => {
    draftList = text.value;
  };
  const file = el("input");
  file.type = "file";
  file.accept = ".csv,.txt,text/csv,text/plain";
  const many = box(
    "details",
    "",
    el("summary", "Add several at once"),
    field("One album per line", text),
    field("Or a playlist file", file),
    box(
      "div",
      "also",
      button("Add these", async () => {
        const list = draftList.trim() || (await file.files?.[0]?.text()) || "";
        if (!list.trim()) throw new Error("Paste albums or choose a file first.");
        const result = await api.importRelisten(list);
        draftList = "";
        snapshot = "";
        await reload();
        announce(
          `${result.added} added, ${result.alreadyQueued} already listed, ${result.alreadyHandled} already rated or ignored.`,
        );
      }),
      button("Take the unrated ones from the open RateYourMusic list", () => scanList("unrated")),
    ),
  );
  many.open = open.paste;
  many.ontoggle = () => {
    open.paste = many.open;
  };
  return box("div", "add", openReleaseRow(), form, many);
}

async function scanList(mode: "unrated" | "all" | "page") {
  announce("Reading the open list, one page every 1.4 seconds…");
  const { scanned } = await page({
    type: mode === "page" ? "SCAN_LIST_PAGE" : "SCAN_ALL_LIST_PAGES",
  });
  if (!scanned?.albums.length) {
    throw new Error("No releases on the open page. Open your RateYourMusic list or ratings first.");
  }
  const early = scanned.stoppedEarly ? " It stopped early, so do the remaining pages by hand." : "";
  if (mode === "unrated") {
    const result = await api.importRelistenList({ albums: scanned.albums });
    await reload();
    announce(
      `${result.added} added, ${result.alreadyQueued} already listed, ${result.alreadyHandled} rated, ignored or single.${early}`,
    );
    return;
  }
  const summary = await api.importKnownAlbums({ albums: scanned.albums });
  await reload();
  announce(
    `${scanned.pagesScanned} ${scanned.pagesScanned === 1 ? "page" : "pages"} read: ${summary.imported} new, ${summary.updated} updated, ${summary.clearedPending} taken out of the queue.${early}`,
  );
}

async function syncTopCharts() {
  announce("Reading the top 100s and your ratings, one page every 1.4 seconds…");
  const { charts: scan } = await page({ type: "SCAN_TOP_CHARTS" });
  if (!scan) throw new Error("No chart found. Reload the RateYourMusic page and try again.");
  const synced: string[] = [];
  for (const entry of scan.charts) {
    const { stored, rated } = await api.importChart(entry);
    const command = entry.chart === "all-time" ? "/top" : `/${entry.chart}`;
    synced.push(`${command}: ${stored} albums, ${rated} already rated`);
  }
  const note =
    scan.ratings === "signed-out"
      ? " You're not signed in there, so your ratings weren't checked."
      : scan.ratings === "partial"
        ? " Some of your ratings pages couldn't be read. Update again to finish."
        : "";
  announce(`${synced.join(". ")}.${note}`);
}

async function checkForAlbums() {
  announce("Looking at your latest scrobbles…");
  const result = await api.poll();
  await reload();
  announce(
    result.completedAlbums
      ? `${result.completedAlbums} new ${result.completedAlbums === 1 ? "album" : "albums"} to rate.`
      : "No new full album yet.",
  );
}

async function requestOrigin(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl);
    await browser.permissions?.request?.({
      origins: [`${parsed.protocol}//${parsed.hostname}/*`],
    });
  } catch {}
}

function connectionForm(): HTMLElement {
  const input = (type: string, value: string, name: string) => {
    const node = el("input");
    node.type = type;
    node.value = value;
    node.autocomplete = "off";
    node.dataset.focus = name;
    return node;
  };
  const serverUrl = input("url", settings.serverUrl, "serverUrl");
  const apiToken = input("password", settings.apiToken, "apiToken");
  const diaryListUrl = input("url", settings.diaryListUrl, "diaryListUrl");
  const pollMinutes = input("number", String(settings.pollMinutes), "pollMinutes");
  pollMinutes.min = "1";
  pollMinutes.max = "1440";
  const notifications = el("input");
  notifications.checked = settings.desktopNotifications;
  const save = async () => {
    const next = {
      ...settings,
      serverUrl: serverUrl.value.trim(),
      apiToken: apiToken.value,
      diaryListUrl: diaryListUrl.value.trim(),
      pollMinutes: Number(pollMinutes.value),
      desktopNotifications: notifications.checked,
    };
    await requestOrigin(next.serverUrl);
    await saveSettings(next);
    settings = await getSettings();
    api = new ApiClient(settings);
    await reload();
    render();
    announce("Settings saved.");
  };
  const test = async () => {
    const candidate = {
      ...settings,
      serverUrl: serverUrl.value.trim(),
      apiToken: apiToken.value.trim(),
    };
    if (!candidate.serverUrl) throw new Error("Enter a server address first.");
    validateSettings(candidate);
    announce(`Testing ${candidate.serverUrl}…`);
    await requestOrigin(candidate.serverUrl);
    const health = await new ApiClient(candidate).status();
    const polled = health.lastPolledAt
      ? new Date(health.lastPolledAt).toLocaleString("en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "never";
    announce(`Connected. ${health.counts.pendingCount} to rate, last check ${polled}.`);
  };
  const submit = el("button", "Save", "do");
  submit.type = "submit";
  const form = box(
    "form",
    "",
    field("Server address", serverUrl),
    field("API token", apiToken),
    el("small", "Kept in this browser only."),
    field(`${DIARY_YEAR} diary list on RateYourMusic`, diaryListUrl),
    field("Update the badge every (minutes)", pollMinutes),
    checkbox("Tell me when an album is ready to rate", notifications),
    box("div", "also", submit, button("Test the connection", test)),
  );
  form.noValidate = true;
  form.onsubmit = (event) => {
    event.preventDefault();
    void perform(save);
  };
  return form;
}

function catalogueImport(): HTMLElement {
  const file = el("input");
  file.type = "file";
  file.accept = ".csv,text/csv";
  return box(
    "section",
    "",
    el("h3", "Already rated on RateYourMusic"),
    el("p", "Import your catalogue export so old ratings never come back as new albums."),
    field("Catalogue file (CSV)", file),
    box(
      "div",
      "also",
      button("Import the file", async () => {
        const chosen = file.files?.[0];
        if (!chosen) throw new Error("Choose a CSV file first.");
        announce("Reading the file…");
        const result = await api.importRymCsv(await chosen.text());
        await reload();
        render();
        announce(`${result.imported} rated albums imported, ${result.skipped} skipped.`);
      }),
    ),
  );
}

function ratingSpread(summary: StatsSummary): HTMLElement {
  const highest = Math.max(1, ...HALF_STAR_SCORES.map((score) => summary.distribution[score] ?? 0));
  const bars = HALF_STAR_SCORES.map((score) => {
    const count = summary.distribution[score] ?? 0;
    const bar = el("i");
    bar.style.height = `${Math.round((count / highest) * 100)}%`;
    const column = box("li", "", bar, el("small", score % 2 ? "" : String(score / 2)));
    column.title = `${count} at ${scoreText(score)}`;
    column.setAttribute("aria-label", column.title);
    return column;
  });
  const average =
    summary.averageHalfStars === null
      ? ""
      : `, ${(summary.averageHalfStars / 2).toFixed(1)} stars on average`;
  return box(
    "section",
    "",
    el("h3", "So far"),
    el(
      "p",
      `${summary.totalAlbums} albums, ${summary.totalListens} full listens, ${summary.syncedCount} on RateYourMusic${average}.`,
    ),
    box("ul", "spread", ...bars),
  );
}

function settingsView(): HTMLElement {
  return box(
    "div",
    "settings",
    connectionForm(),
    box(
      "section",
      "",
      el("h3", "Already in your diary"),
      el(
        "p",
        `Open page 1 of your diary, or your ratings page, so albums listed there are not asked again.${lastDiaryDate ? ` Last date added from here: ${lastDiaryDate}.` : ""}`,
      ),
      box(
        "div",
        "also",
        button("Read every page", () => scanList("all")),
        button("Only this page", () => scanList("page")),
      ),
    ),
    catalogueImport(),
    box(
      "section",
      "",
      el("h3", "Top 100s for the Telegram bot"),
      el(
        "p",
        `/top suggests an unheard album from the all-time chart, /${new Date().getFullYear()} from this year's. Keep a RateYourMusic page open while they update.`,
      ),
      box("div", "also", button("Update the top 100s", syncTopCharts)),
    ),
    stats ? ratingSpread(stats) : null,
  );
}

function show(next: typeof view) {
  view = next;
  render();
  scrollToTop();
}

function render() {
  const count = waiting().length;
  leftElement.textContent = !loaded ? "" : count ? `${count} to finish` : "All caught up";
  settingsButton.textContent = view === "settings" ? "Back" : "Settings";
  checkButton.hidden = view === "settings";
  mainElement.classList.toggle("queue", view === "queue");
  keepFocus(mainElement, () => {
    if (view === "settings") {
      mainElement.replaceChildren(settingsView());
      return;
    }
    const item = finishing ?? (failure ? null : current());
    mainElement.replaceChildren(item ? albumCard(item) : restCard());
    if (loaded && !failure) mainElement.append(sideLists());
  });
}

async function start() {
  try {
    settings = await getSettings();
    api = new ApiClient(settings);
    await reload();
    await readContext();
  } catch (error) {
    failure = error instanceof Error ? error.message : "Try again in a moment.";
    render();
  }
}

checkButton.onclick = () => void perform(checkForAlbums);
settingsButton.onclick = () => show(view === "settings" ? "queue" : "settings");
browser.tabs.onActivated.addListener(() => {
  void readContext();
});
browser.tabs.onUpdated.addListener((_id, changes) => {
  if (changes.status === "complete") void readContext();
});
window.addEventListener("focus", () => void refreshQuietly());
window.setInterval(() => {
  if (view === "queue" && !document.hidden && !busy) void readContext();
}, CONTEXT_EVERY_MS);
render();
void perform(start);
