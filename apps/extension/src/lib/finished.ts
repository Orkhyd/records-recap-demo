import type { HalfStarScore } from "@records-recap/shared";
import { browser } from "wxt/browser";
import { type QueueItem, todayKey } from "./queue";

export interface FinishedAlbum {
  key: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  score: HalfStarScore | null;
}

interface FinishedDay {
  day: string;
  albums: FinishedAlbum[];
}

const STORAGE_KEY = "finishedToday";

export async function getFinishedToday(now = new Date()): Promise<FinishedAlbum[]> {
  const stored = (await browser.storage.local.get(STORAGE_KEY)) as {
    [STORAGE_KEY]?: FinishedDay;
  };
  const day = stored[STORAGE_KEY];
  return day?.day === todayKey(now) && Array.isArray(day.albums) ? day.albums : [];
}

export async function addFinishedToday(
  item: QueueItem,
  now = new Date(),
): Promise<FinishedAlbum[]> {
  const albums = [
    {
      key: item.key,
      title: item.title,
      artist: item.artist,
      coverUrl: item.coverUrl,
      score: item.score,
    },
    ...(await getFinishedToday(now)).filter((album) => album.key !== item.key),
  ];
  await browser.storage.local.set({ [STORAGE_KEY]: { day: todayKey(now), albums } });
  return albums;
}
