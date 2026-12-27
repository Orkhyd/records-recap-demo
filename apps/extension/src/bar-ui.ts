import { browser } from "wxt/browser";
import type { PageContext, ReleaseContext } from "./lib/messages";
import {
  type BarMessage,
  type BarReply,
  type BarView,
  barView,
  nextItem,
  rymAddress,
  starsText,
  syncedPayload,
} from "./lib/rym-bar";
import { getPageContext, highlightRating } from "./lib/rym-dom";

const STYLE = `
:host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: min(460px, calc(100vw - 32px)); box-sizing: border-box; padding: 10px 12px; border-radius: 10px; background: #1d211b; color: #f1f4ec; font: 14px/1.35 system-ui, sans-serif; box-shadow: 0 6px 24px rgb(0 0 0 / 35%); }
.text { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
button { font: inherit; padding: 6px 10px; border: 1px solid #55604c; border-radius: 7px; background: transparent; color: inherit; cursor: pointer; }
button.main { background: #b5e48c; border-color: #b5e48c; color: #16200e; font-weight: 600; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
button:disabled { opacity: 0.6; cursor: default; }
`;

const TARGET = "records-recap-target";
const SKIPPED = "records-recap-skipped";
const CLOSED = "records-recap-closed";

async function ask(message: BarMessage): Promise<BarReply> {
  try {
    return (await browser.runtime.sendMessage(message)) as BarReply;
  } catch {
    return { ok: false, error: "Reload this page to reconnect the extension." };
  }
}

function skippedIds(): number[] {
  return (sessionStorage.getItem(SKIPPED) ?? "").split(",").filter(Boolean).map(Number);
}

export async function mountRymBar(doc: Document): Promise<void> {
  if (sessionStorage.getItem(CLOSED)) return;
  const queue = await ask({ type: "BAR_QUEUE" });
  if (!queue.ok) return;
  const items = queue.items ?? [];
  const context: PageContext = getPageContext(doc, location.href);
  const release: ReleaseContext | null = context.kind === "release" ? context : null;

  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const bar = doc.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Records Recap");
  root.append(style, bar);

  const text = (value: string) => {
    const node = doc.createElement("span");
    node.className = "text";
    node.setAttribute("role", "status");
    node.textContent = value;
    return node;
  };
  const button = (label: string, main: boolean, action: () => void | Promise<void>) => {
    const node = doc.createElement("button");
    node.type = "button";
    node.textContent = label;
    if (main) node.className = "main";
    node.addEventListener("click", (event) => {
      if (event.isTrusted) void action();
    });
    return node;
  };
  const close = () => {
    const node = button("×", false, () => {
      sessionStorage.setItem(CLOSED, "1");
      host.remove();
    });
    node.setAttribute("aria-label", "Hide until this tab is closed");
    return node;
  };
  const goTo = (doneId: number) => {
    const next = nextItem(items, doneId, skippedIds());
    if (!next) {
      sessionStorage.removeItem(TARGET);
      bar.replaceChildren(text("All your ratings are on RYM."), close());
      return;
    }
    sessionStorage.setItem(TARGET, String(next.album.id));
    location.assign(rymAddress(next));
  };
  const skip = (id: number) =>
    button("Skip", false, () => {
      sessionStorage.setItem(SKIPPED, [...skippedIds(), id].join(","));
      goTo(id);
    });
  const get = () => {
    if (!release?.artist) return [];
    const { artist, title } = release;
    const node = button("⬇️ Get", false, async () => {
      node.disabled = true;
      const reply = await ask({ type: "BAR_GET", artist, title });
      node.textContent = reply.ok ? "On its way" : "Get failed";
      node.title = reply.ok ? "Telegram will tell you when it's in Navidrome." : reply.error;
      node.disabled = reply.ok;
    });
    return [node];
  };

  const show = (view: BarView) => {
    if (view.kind === "hidden") {
      if (release?.artist) bar.replaceChildren(text("Add this to Navidrome?"), ...get(), close());
      else host.remove();
      return;
    }
    if (view.kind === "start") {
      const { next, count } = view;
      bar.replaceChildren(
        text(`${count} rating${count === 1 ? "" : "s"} ready for RYM`),
        button("Start", true, () => {
          sessionStorage.setItem(TARGET, String(next.album.id));
          location.assign(rymAddress(next));
        }),
        ...get(),
        close(),
      );
      return;
    }
    const { item } = view;
    const score = item.rating.scoreHalfStars;
    const name = `${item.album.artist} — ${item.album.title}`;
    if (view.kind === "find") {
      bar.replaceChildren(
        text(`Open ${name} to rate it ${starsText(score)}`),
        skip(item.album.id),
        close(),
      );
      return;
    }
    if (view.kind === "check") {
      bar.replaceChildren(
        text(`Is this ${name}?`),
        button("Yes", true, () => show({ ...view, kind: "rate" })),
        skip(item.album.id),
        close(),
      );
      return;
    }
    const saved = async () => {
      const reply = await ask({
        type: "BAR_SYNCED",
        albumId: item.album.id,
        payload: syncedPayload(view.release),
      });
      if (reply.ok) goTo(item.album.id);
      else bar.replaceChildren(text(reply.error), button("Try again", true, saved), close());
    };
    bar.replaceChildren(
      text(name),
      button(`Rate ${starsText(score)}`, true, () => {
        let message = `Do you see ${starsText(score)} on RYM?`;
        try {
          highlightRating(doc, score).click();
        } catch {
          message = `Give it ${starsText(score)} on the page, then continue.`;
        }
        bar.replaceChildren(text(message), button("Saved, next", true, saved), close());
      }),
      skip(item.album.id),
      close(),
    );
  };
  const target = Number(sessionStorage.getItem(TARGET)) || null;
  doc.body.append(host);
  show(barView(items, context, target, skippedIds()));
}
