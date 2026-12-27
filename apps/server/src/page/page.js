const nav = document.querySelector("nav");
const list = document.querySelector("#list");
const note = document.querySelector("#note");
const toast = document.querySelector("#toast");
const REFRESH_MS = 15_000;
const MOVING = new Set(["queued", "matched", "adding", "copying"]);
let data = null;
let tab = "releases";
let toastTimer = 0;
let refreshTimer = 0;

const tabs = () => [
  ["releases", "For you", "Albums and EPs of the last 30 days, artists you play most first."],
  ["upcoming", "Coming soon", "Announced for the next weeks by artists you play."],
  ["chart", `RYM ${data?.year ?? ""}`, "The RYM chart of the year, without what you've heard."],
  ["requests", "Downloads", "What you asked for, newest first."],
];

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null));
  return node;
}

async function call(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(answer.error ?? `The server answered ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return answer;
}

function say(text, action, onAction) {
  clearTimeout(toastTimer);
  toast.replaceChildren(text);
  if (action) {
    toast.append(element("button", { type: "button", textContent: action, onclick: onAction }));
  }
  toast.hidden = false;
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 7000);
}

async function attempt(button, work) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    button.disabled = false;
    say(error.status ? error.message : "Can't reach the server. Check that Tailscale is on.");
  }
}

const payload = (album) => ({
  artist: album.artist,
  title: album.title,
  releaseYear: album.year,
  rymUrl: album.rymUrl,
});

function get(button, album) {
  return attempt(button, async () => {
    await call("/api/library", { ...payload(album), releaseGroupId: album.releaseGroupId });
    say(`Getting ${album.title}. It should be playable in a few minutes.`);
    await load();
  });
}

function save(button, album) {
  return attempt(button, async () => {
    await call("/api/relisten", payload(album));
    album.saved = true;
    button.textContent = "Saved";
    say(`${album.title} is on your listen list.`);
  });
}

function hide(button, album) {
  return attempt(button, async () => {
    await call("/api/discover/hide", { id: album.id, hidden: true });
    data[tab] = data[tab].filter((other) => other.id !== album.id);
    render();
    say(`Hid ${album.title}.`, "Undo", async () => {
      toast.hidden = true;
      await call("/api/discover/hide", { id: album.id, hidden: false }).catch(() => undefined);
      await load();
    });
  });
}

function day(date) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });
}

function link(text, url) {
  return element("a", { textContent: text, href: url, target: "_blank", rel: "noreferrer" });
}

function albumRow(album) {
  const query = encodeURIComponent(`${album.artist} ${album.title}`);
  const facts = [
    album.position ? `#${album.position}` : null,
    album.type,
    album.date ? day(album.date) : null,
  ].filter(Boolean);
  const cover = element("div", { className: "cover" });
  if (album.coverUrl) {
    const image = element("img", { alt: "", loading: "lazy", src: album.coverUrl });
    image.onerror = () => image.remove();
    cover.append(image);
  }
  const waiting = album.request && album.request.state !== "failed";
  const action = (className, textContent, onAction) =>
    element("button", {
      type: "button",
      className,
      textContent,
      onclick: (event) => onAction(event.currentTarget, album),
    });
  const later = action("soft", album.saved ? "Saved" : "Later", save);
  later.disabled = album.saved;
  return element(
    "li",
    {},
    cover,
    element(
      "div",
      {},
      element("h2", { textContent: album.title }),
      element("p", { className: "by", textContent: album.artist }),
      element(
        "p",
        { className: "meta" },
        facts.length > 0 ? `${facts.join(", ")} · ` : "",
        link("Preview", `https://music.youtube.com/search?q=${query}`),
        " · ",
        link(
          "RYM",
          album.rymUrl ?? `https://rateyourmusic.com/search?searchterm=${query}&searchtype=l`,
        ),
      ),
      element(
        "div",
        { className: "actions" },
        waiting
          ? element("span", { className: "state good", textContent: capital(album.request.label) })
          : tab === "upcoming"
            ? null
            : action("do", "Get", get),
        waiting ? null : later,
        action("quiet", "Hide", hide),
      ),
    ),
  );
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function requestRow(item) {
  return element(
    "li",
    { className: "plain" },
    element(
      "div",
      {},
      element("h2", { textContent: item.title }),
      element("p", { className: "by", textContent: item.artist }),
      element("p", {
        className: item.state === "owned" ? "state good" : "state",
        textContent: capital(item.label),
      }),
      item.state === "failed"
        ? element(
            "div",
            { className: "actions" },
            element("button", {
              type: "button",
              className: "soft",
              textContent: "Try again",
              onclick: (event) => get(event.currentTarget, item),
            }),
          )
        : null,
    ),
  );
}

function render() {
  nav.replaceChildren(
    ...tabs().map(([id, label]) => {
      const button = element("button", { type: "button", textContent: label });
      button.setAttribute("aria-current", String(id === tab));
      button.onclick = () => {
        tab = id;
        scrollTo(0, 0);
        render();
      };
      return button;
    }),
  );
  const items = data[tab];
  const intro = tabs().find(([id]) => id === tab)[2];
  const empty = tab === "requests" ? "Nothing asked for yet." : "Nothing new here right now.";
  const problem = tab === "releases" || tab === "upcoming" ? data.problem : null;
  note.textContent = problem ?? (items.length > 0 ? intro : empty);
  list.replaceChildren(...items.map(tab === "requests" ? requestRow : albumRow));
}

async function load() {
  clearTimeout(refreshTimer);
  data = await call("/api/discover");
  render();
  if (data.requests.some((item) => MOVING.has(item.state))) {
    refreshTimer = setTimeout(() => {
      if (document.visibilityState === "visible") {
        load().catch(() => undefined);
      }
    }, REFRESH_MS);
  }
}

async function start() {
  note.textContent = "Loading…";
  const code = location.hash.slice(1);
  if (code) {
    history.replaceState(null, "", location.pathname);
    await call("/new/login", { code }).catch(() => undefined);
  }
  try {
    await load();
  } catch (error) {
    note.textContent =
      error.status === 401
        ? "Send /new to your Telegram bot and open its link to sign in this browser."
        : error.status
          ? error.message
          : "Can't reach the server. Check that Tailscale is on, then reload.";
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && data) {
    load().catch(() => undefined);
  }
});
addEventListener("hashchange", start);
start();
