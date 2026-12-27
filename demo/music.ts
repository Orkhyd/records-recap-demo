import { box, cover, el, icon } from "../apps/extension/entrypoints/sidepanel/dom.ts";
import type { Repository } from "../apps/server/src/db/repository.ts";
import { type AlbumRecord, stripEditionNoise } from "../packages/shared/src/index.ts";
import { type IncomingScrobbleAlbum, nextAlbum, remainingAlbums } from "./seed.ts";

type RecordInfo = Pick<
  AlbumRecord,
  "artist" | "title" | "releaseYear" | "releaseType" | "coverUrl" | "rymReleaseId" | "rymUrl"
>;
const playlists = [
  "Recommended",
  "RYM Top 100",
  "RYM 2026",
  "To rate",
  "Listen again",
  "Best of 2026",
] as const;
type Playlist = (typeof playlists)[number];

function info(album: IncomingScrobbleAlbum) {
  return { ...album, artist: album.rawArtist, title: stripEditionNoise(album.rawTitle) };
}

export function createMusic(
  repo: Repository,
  actions: {
    play: (album: IncomingScrobbleAlbum) => void;
    open: (album: RecordInfo) => void;
    save: () => void;
    more: () => void;
  },
) {
  let selected: Playlist = "Recommended";

  function records(): RecordInfo[] {
    switch (selected) {
      case "Recommended":
        return remainingAlbums(repo).map(info);
      case "To rate":
        return repo.listPending().map(({ album }) => album);
      case "Listen again":
        return repo.listRelisten().map(({ album }) => album);
      case "Best of 2026":
        return repo.listBest(2026, 8);
      default:
        return repo
          .listChart(selected === "RYM 2026" ? "2026" : "all-time")
          .filter((album) => !album.heard && !album.rated && !repo.isAlbumHandled(album));
    }
  }

  function shelf() {
    const current = nextAlbum(repo);
    const picks = remainingAlbums(repo).filter((album) => album !== current);
    const more = el("button", "All music", "more");
    more.append(icon("M1 7h12M8 2l5 5-5 5", 15));
    more.onclick = () => {
      selected = "Recommended";
      actions.more();
    };
    const grid = el("div", "", "picks");
    for (const album of picks) {
      const record = info(album);
      const pick = box(
        "button",
        "pick",
        cover("shelf", record),
        el("b", record.title),
        el("span", record.artist),
      );
      pick.setAttribute("aria-label", `Play ${record.title} by ${record.artist}`);
      pick.onclick = () => actions.play(album);
      grid.append(pick);
    }
    const section = box(
      "section",
      "shelf",
      box("div", "section-head", el("h3", "Recommended"), el("span", "Weekly mix", "label"), more),
      grid,
    );
    section.hidden = !picks.length;
    return section;
  }

  function library() {
    const music = el("section", "", "library");
    function draw() {
      const filters = el("div", "", "filters");
      for (const name of playlists) {
        const tab = el("button", name);
        tab.setAttribute("aria-pressed", String(selected === name));
        tab.onclick = () => {
          selected = name;
          draw();
        };
        filters.append(tab);
      }
      const list = el("ul", "", "music-list");
      const items = records();
      const playable = remainingAlbums(repo);
      for (const album of items) {
        const demo = playable.find((entry) => entry.rymUrl === album.rymUrl);
        const existing = repo.findAlbum(album.artist, album.title);
        const title = box(
          "button",
          "record",
          cover("music", album),
          box("span", "", el("b", album.title), el("span", album.artist)),
        );
        title.onclick = () => actions.open(album);
        const row = box("li", "", title);
        if (demo) {
          const play = el("button", "Play", "dark");
          play.onclick = () => actions.play(demo);
          row.append(play);
        }
        if (selected === "Recommended" || selected.startsWith("RYM")) {
          const saved = existing && repo.isRelistenQueued(existing.id);
          const later = el("button", saved ? "Saved" : "Later", "later");
          later.disabled = !!saved;
          later.onclick = () => {
            repo.upsertAlbum(album);
            repo.addListenAlbum(album);
            actions.save();
            draw();
          };
          row.append(later);
        } else {
          const open = el("button", "View on RYM", "later");
          open.onclick = title.onclick;
          row.append(open);
        }
        list.append(row);
      }
      const note =
        selected === "Recommended"
          ? "Weekly picks from ListenBrainz. Play a final track or save the album for later."
          : selected.startsWith("RYM")
            ? "Unheard picks from the chart. Save an album to Listen again."
            : "This playlist follows your ratings and listening queue.";
      music.replaceChildren(
        el("p", "Navidrome playlists", "label"),
        el("h2", "New music"),
        filters,
        el("p", note, "intro"),
        list,
      );
      if (!items.length) music.append(el("p", "No more records in this selection.", "intro"));
    }
    draw();
    return music;
  }
  return { shelf, library };
}
