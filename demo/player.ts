import { box, el, icon } from "../apps/extension/entrypoints/sidepanel/dom.ts";
import { stripEditionNoise } from "../packages/shared/src/index.ts";
import type { IncomingScrobbleAlbum } from "./seed.ts";

const PLAY = "M3 1.5 12 7 3 12.5Z";
const PAUSE = "M3 2h3v10H3zM8 2h3v10H8z";
const NEXT = "M1.5 2 9 7l-7.5 5zM10 2h2v10h-2z";

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function createPlayer(finish: () => Promise<void>) {
  const deck = el("section", "", "deck");
  let current: IncomingScrobbleAlbum | undefined;
  let playing = true;
  let elapsed = 0;
  let last = performance.now();
  let completing = false;
  const toggle = el("button", "", "transport");
  const skip = el("button", "Finish album", "finish");
  skip.append(icon(NEXT, 16));
  const status = el("span");
  const time = el("span");
  const wave = el("div", "", "wave");
  const seek = el("input");
  seek.type = "range";
  seek.min = "0";
  seek.setAttribute("aria-label", "Seek in the simulated last track");
  for (let i = 0; i < 96; i++) {
    const bar = el("i");
    const envelope = 0.6 + 0.27 * Math.sin(i / 5) + 0.13 * Math.sin(i / 2);
    bar.style.setProperty("--index", String(i));
    bar.style.height = `${12 + 86 * envelope * Math.abs(Math.sin(i * 42.39 + 0.8))}%`;
    wave.append(bar);
  }
  wave.append(seek);

  function paint() {
    if (!current) return;
    const fraction = Math.min(1, elapsed / current.duration);
    seek.value = String(Math.floor(elapsed));
    time.textContent = clock(elapsed);
    seek.setAttribute("aria-valuetext", `${time.textContent} of ${clock(current.duration)}`);
    wave.style.setProperty("--progress", String(fraction * 96));
  }

  function playback(next: boolean) {
    last = performance.now();
    playing = next;
    deck.classList.toggle("playing", playing);
    status.textContent = playing ? "Now playing" : elapsed ? "Paused" : "Up next";
    toggle.replaceChildren(icon(playing ? PAUSE : PLAY, 18));
    toggle.setAttribute("aria-label", playing ? "Pause" : "Play");
  }

  async function complete() {
    if (!current || completing) return;
    completing = true;
    elapsed = current.duration;
    paint();
    playback(false);
    status.textContent = "Album finished";
    skip.disabled = toggle.disabled = seek.disabled = true;
    try {
      await finish();
    } finally {
      completing = false;
      skip.disabled = toggle.disabled = seek.disabled = false;
    }
  }

  toggle.onclick = () => playback(!playing);
  skip.onclick = () => void complete();
  seek.oninput = () => {
    elapsed = seek.valueAsNumber;
    paint();
  };
  seek.onchange = () => {
    if (current && elapsed >= current.duration) void complete();
  };
  window.setInterval(() => {
    const now = performance.now();
    const delta = (now - last) / 1000;
    last = now;
    if (!playing || !current || document.hidden || !deck.getClientRects().length) return;
    elapsed += Math.min(delta, 1);
    if (elapsed >= current.duration) void complete();
    else paint();
  }, 250);

  return (album: IncomingScrobbleAlbum | undefined, start = false) => {
    if (!album) {
      current = undefined;
      deck.replaceChildren(
        box(
          "div",
          "empty",
          el("h2", "That’s the last record."),
          el("p", "Finish your ratings in the queue, or use Reset to play the collection again."),
        ),
      );
      return deck;
    }
    if (current === album && !start) return deck;
    const first = !current;
    current = album;
    elapsed = first || start ? album.duration - 66 : 0;
    playback(first || start);
    seek.max = String(album.duration);
    paint();
    const art = el("img");
    art.alt = "";
    art.src = album.coverUrl;
    const flags = box(
      "div",
      "flags",
      box("span", "signal", el("i"), el("i"), el("i"), el("i")),
      status,
      el("span", album.source, "source"),
    );
    const track = box(
      "div",
      "track",
      el("b", album.track),
      el("span", `Track ${album.trackCount} / ${album.trackCount}`),
    );
    const details = box(
      "div",
      "details",
      flags,
      el("h2", stripEditionNoise(album.rawTitle)),
      el("p", album.rawArtist, "artist"),
      track,
      wave,
      box("div", "times", time, el("span", clock(album.duration))),
      box("div", "controls", toggle, skip),
    );
    deck.replaceChildren(box("div", "sleeve", box("div", "vinyl", el("i")), art), details);
    return deck;
  };
}
