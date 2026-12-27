import type { Repository } from "../apps/server/src/db/repository.ts";
import {
  type ChartAlbumEntry,
  type ReleaseType,
  stripEditionNoise,
} from "../packages/shared/src/index.ts";

export interface IncomingScrobbleAlbum {
  rawArtist: string;
  rawTitle: string;
  releaseYear: number;
  releaseType: ReleaseType;
  trackCount: number;
  source: "Last.fm" | "ListenBrainz";
  track: string;
  duration: number;
  rymUrl: string;
  rymReleaseId: string;
  coverUrl: string;
}

export const INCOMING_SCROBBLE_QUEUE: readonly IncomingScrobbleAlbum[] = [
  {
    rawArtist: "Soraia Vale",
    source: "Last.fm",
    track: "Breakwater",
    duration: 258,
    rawTitle: "Glass Harbour (Deluxe Edition)",
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 11,
    coverUrl: "/covers/glass-harbour.svg",
    rymUrl: "https://rateyourmusic.com/release/album/soraia-vale/glass-harbour/",
    rymReleaseId: "14820911",
  },
  {
    rawArtist: "Kojiro & The Velvet Static",
    source: "ListenBrainz",
    track: "Last Train Home",
    duration: 196,
    rawTitle: "Subway Nocturnes (2026 Remaster)",
    releaseYear: 2026,
    releaseType: "ep",
    trackCount: 6,
    coverUrl: "/covers/subway-nocturnes.svg",
    rymUrl: "https://rateyourmusic.com/release/ep/kojiro-and-the-velvet-static/subway-nocturnes/",
    rymReleaseId: "14820944",
  },
  {
    rawArtist: "Maren Solberg",
    source: "Last.fm",
    track: "Ice Fields",
    duration: 309,
    rawTitle: "Winter Telemetry [Expanded Edition]",
    releaseYear: 2025,
    releaseType: "album",
    trackCount: 9,
    coverUrl: "/covers/winter-telemetry.svg",
    rymUrl: "https://rateyourmusic.com/release/album/maren-solberg/winter-telemetry/",
    rymReleaseId: "14201833",
  },
  {
    rawArtist: "Atelier Brume",
    source: "ListenBrainz",
    track: "Les phares",
    duration: 233,
    rawTitle: "L'Heure Bleue (Bonus Track Version)",
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 10,
    coverUrl: "/covers/lheure-bleue.svg",
    rymUrl: "https://rateyourmusic.com/release/album/atelier-brume/lheure-bleue/",
    rymReleaseId: "14821002",
  },
  {
    rawArtist: "Noemi Lark",
    rawTitle: "Copper & Static",
    source: "Last.fm",
    track: "Overtone",
    duration: 252,
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 8,
    coverUrl: "/covers/copper-static.svg",
    rymUrl: "https://rateyourmusic.com/release/album/noemi-lark/copper-and-static/",
    rymReleaseId: "14811021",
  },
  {
    rawArtist: "Boreal Ensemble",
    rawTitle: "Stations of Rain",
    source: "ListenBrainz",
    track: "Eastbound",
    duration: 274,
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 12,
    coverUrl: "/covers/stations-of-rain.svg",
    rymUrl: "https://rateyourmusic.com/release/album/boreal-ensemble/stations-of-rain/",
    rymReleaseId: "14811209",
  },
];

export function remainingAlbums(repo: Repository): IncomingScrobbleAlbum[] {
  return INCOMING_SCROBBLE_QUEUE.filter((record) => {
    const album = repo.findAlbum(record.rawArtist, stripEditionNoise(record.rawTitle));
    if (!album) return true;
    const rating = repo.getRating(album.id);
    return !repo.getLatestListen(album.id) && (!rating || rating.status === "pending");
  });
}

export function nextAlbum(repo: Repository): IncomingScrobbleAlbum | undefined {
  const available = remainingAlbums(repo);
  const selected = repo.getState("demo_selection");
  return available.find((album) => album.rymReleaseId === selected) ?? available[0];
}

export const ALL_TIME_CHART_SEED: readonly ChartAlbumEntry[] = [
  {
    position: 1,
    artist: "Talk Talk",
    title: "Laughing Stock",
    releaseYear: 1991,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/talk-talk/laughing-stock/",
    rymReleaseId: "10041",
    coverUrl: null,
    spotifyUrl: "https://open.spotify.com/search/Talk%20Talk%20Laughing%20Stock",
    rated: false,
  },
  {
    position: 2,
    artist: "Fishmans",
    title: "Long Season",
    releaseYear: 1996,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/fishmans/long-season/",
    rymReleaseId: "10082",
    coverUrl: null,
    spotifyUrl: "https://open.spotify.com/search/Fishmans%20Long%20Season",
    rated: false,
  },
  {
    position: 3,
    artist: "Portishead",
    title: "Dummy",
    releaseYear: 1994,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/portishead/dummy/",
    rymReleaseId: "10119",
    coverUrl: null,
    spotifyUrl: "https://open.spotify.com/search/Portishead%20Dummy",
    rated: false,
  },
  {
    position: 4,
    artist: "Cocteau Twins",
    title: "Heaven or Las Vegas",
    releaseYear: 1990,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/cocteau-twins/heaven-or-las-vegas/",
    rymReleaseId: "10155",
    coverUrl: null,
    spotifyUrl: "https://open.spotify.com/search/Cocteau%20Twins%20Heaven%20or%20Las%20Vegas",
    rated: false,
  },
];

export const YEAR_2026_CHART_SEED: readonly ChartAlbumEntry[] = [
  {
    position: 1,
    artist: "Noemi Lark",
    title: "Copper & Static",
    releaseYear: 2026,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/noemi-lark/copper-and-static/",
    rymReleaseId: "14811021",
    coverUrl: "/covers/copper-static.svg",
    spotifyUrl: "https://open.spotify.com/search/Noemi%20Lark%20Copper%20Static",
    rated: false,
  },
  {
    position: 2,
    artist: "Boreal Ensemble",
    title: "Stations of Rain",
    releaseYear: 2026,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/boreal-ensemble/stations-of-rain/",
    rymReleaseId: "14811209",
    coverUrl: "/covers/stations-of-rain.svg",
    spotifyUrl: "https://open.spotify.com/search/Boreal%20Ensemble%20Stations%20of%20Rain",
    rated: false,
  },
  {
    position: 3,
    artist: "Tomaš K.",
    title: "Night Tram Tapes",
    releaseYear: 2026,
    releaseType: "ep",
    rymUrl: "https://rateyourmusic.com/release/ep/tomas-k/night-tram-tapes/",
    rymReleaseId: "14811540",
    coverUrl: null,
    spotifyUrl: "https://open.spotify.com/search/Tomas%20K%20Night%20Tram%20Tapes",
    rated: false,
  },
];

function isoOffset(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3600_000).toISOString();
}

export function seedDemoRepo(repo: Repository): void {
  if (repo.getState("demo_seeded") === "1") return;

  const pending1 = repo.upsertAlbum({
    artist: "Lina Okafor",
    title: "Velvet Meridian",
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 10,
    coverUrl: "/covers/velvet-meridian.svg",
    rymUrl: "https://rateyourmusic.com/release/album/lina-okafor/velvet-meridian/",
    rymReleaseId: "14801122",
  });
  repo.recordListen({
    albumId: pending1.id,
    startedAt: isoOffset(47),
    completedAt: isoOffset(46.2),
    tracksScrobbled: 10,
    completionRatio: 1,
  });
  repo.ensureRating(pending1.id);

  const pending2 = repo.upsertAlbum({
    artist: "Broadcast",
    title: "Tender Buttons",
    releaseYear: 2005,
    releaseType: "album",
    trackCount: 14,
    rymUrl: "https://rateyourmusic.com/release/album/broadcast/tender-buttons/",
    rymReleaseId: "392811",
  });
  repo.recordListen({
    albumId: pending2.id,
    startedAt: isoOffset(7),
    completedAt: isoOffset(6.1),
    tracksScrobbled: 13,
    completionRatio: 0.93,
  });
  repo.ensureRating(pending2.id);

  const sync1 = repo.upsertAlbum({
    artist: "Céline & The Kinetoscopes",
    title: "Afterimage Suite",
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 9,
    coverUrl: "/covers/afterimage-suite.svg",
    rymUrl: "https://rateyourmusic.com/release/album/celine-and-the-kinetoscopes/afterimage-suite/",
    rymReleaseId: "14802410",
  });
  repo.recordListen({
    albumId: sync1.id,
    startedAt: isoOffset(26),
    completedAt: isoOffset(25.1),
    tracksScrobbled: 9,
    completionRatio: 1,
  });
  repo.rateAlbum(sync1.id, 9, "Lush Rhodes chords and crisp percussion throughout side B.");

  const sync2 = repo.upsertAlbum({
    artist: "Boards of Canada",
    title: "Geogaddi",
    releaseYear: 2002,
    releaseType: "album",
    trackCount: 23,
    rymUrl: "https://rateyourmusic.com/release/album/boards-of-canada/geogaddi/",
    rymReleaseId: "58102",
  });
  repo.recordListen({
    albumId: sync2.id,
    startedAt: isoOffset(32),
    completedAt: isoOffset(30.8),
    tracksScrobbled: 21,
    completionRatio: 0.91,
  });
  repo.rateAlbum(sync2.id, 10, "Still unmatched tape-haze atmosphere.");

  const diary1 = repo.upsertAlbum({
    artist: "Haruomi Takahashi",
    title: "Driftwood Signals",
    releaseYear: 2026,
    releaseType: "album",
    trackCount: 8,
    coverUrl: "/covers/driftwood-signals.svg",
    rymUrl: "https://rateyourmusic.com/release/album/haruomi-takahashi/driftwood-signals/",
    rymReleaseId: "14800908",
  });
  repo.recordListen({
    albumId: diary1.id,
    startedAt: isoOffset(18),
    completedAt: isoOffset(17.2),
    tracksScrobbled: 8,
    completionRatio: 1,
  });
  repo.rateAlbum(diary1.id, 8, "Warm guitar harmonics and nocturnal pacing.");
  repo.markSynced(
    diary1.id,
    {
      rymUrl:
        diary1.rymUrl ??
        "https://rateyourmusic.com/release/album/haruomi-takahashi/driftwood-signals/",
      rymReleaseId: diary1.rymReleaseId,
      releaseYear: 2026,
      releaseType: "album",
      queueDiaryAppend: true,
    },
    2026,
  );

  const done1 = repo.upsertAlbum({
    artist: "Mireille K.",
    title: "Station Nine Tapes",
    releaseYear: 2026,
    releaseType: "ep",
    trackCount: 5,
    coverUrl: "/covers/station-nine-tapes.svg",
    rymUrl: "https://rateyourmusic.com/release/ep/mireille-k/station-nine-tapes/",
    rymReleaseId: "14799100",
  });
  const doneListen = repo.recordListen({
    albumId: done1.id,
    startedAt: isoOffset(74),
    completedAt: isoOffset(73.4),
    tracksScrobbled: 5,
    completionRatio: 1,
  });
  repo.rateAlbum(done1.id, 8, "Tight 22-minute midnight EP.");
  repo.markSynced(
    done1.id,
    {
      rymUrl: done1.rymUrl ?? "https://rateyourmusic.com/release/ep/mireille-k/station-nine-tapes/",
      rymReleaseId: done1.rymReleaseId,
      releaseYear: 2026,
      releaseType: "ep",
      queueDiaryAppend: true,
    },
    2026,
  );
  repo.markDiaryAppended(doneListen.id, "December 12th");

  repo.addListenAlbum({
    artist: "Nala Sinephro",
    title: "Endlessness",
    releaseYear: 2024,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/nala-sinephro/endlessness/",
    rymReleaseId: "13901201",
  });
  repo.addListenAlbum({
    artist: "Stereolab",
    title: "Dots and Loops",
    releaseYear: 1997,
    releaseType: "album",
    rymUrl: "https://rateyourmusic.com/release/album/stereolab/dots-and-loops/",
    rymReleaseId: "44120",
  });

  repo.importChart("all-time", [...ALL_TIME_CHART_SEED]);
  repo.importChart("2026", [...YEAR_2026_CHART_SEED]);
  repo.setState("last_polled_at", isoOffset(0.1));
  repo.setState("demo_seeded", "1");
}
