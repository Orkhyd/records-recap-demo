import {
  type ChartAlbumEntry,
  type ChartKey,
  normalizeRymReleaseUrl,
  normalizeTextToken,
  TOP_CHART_SIZE,
} from "@records-recap/shared";
import type { ScannedChartResult } from "./messages";
import { inferReleaseType } from "./rym-dom";

const ORIGIN = "https://rateyourmusic.com";
const MAX_CHART_PAGES = 5;
const MAX_RATING_PAGES = 200;
const PAGE_DELAY_MS = 1400;

export type FetchDocument = (url: string) => Promise<Document>;

function cleanText(node: Element | null): string {
  return node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function localizedName(node: Element): string {
  const original = cleanText(node.querySelector(".ui_name_locale_original") ?? node);
  if (normalizeTextToken(original)) return original;
  return cleanText(node.querySelector(".ui_name_locale_language")) || original;
}

function releaseUrl(link: Element | null): string | null {
  const href = link?.getAttribute("href");
  return href ? normalizeRymReleaseUrl(new URL(href, ORIGIN).toString()) : null;
}

function ratingKey(rymUrl: string): string {
  return rymUrl.toLowerCase();
}

function coverUrl(item: Element): string | null {
  const image = item.querySelector(".page_charts_section_charts_item_image img");
  const source = image?.getAttribute("data-src") ?? image?.getAttribute("src");
  if (!source || source.startsWith("data:")) return null;
  const url = new URL(source, ORIGIN);
  return url.protocol === "https:" ? url.href : null;
}

function spotifyUrl(item: Element): string | null {
  const raw = item.querySelector("[data-medialink][data-links]")?.getAttribute("data-links");
  if (!raw) return null;
  try {
    const links = (JSON.parse(raw) as { spotify?: Record<string, { default?: boolean }> }).spotify;
    const ids = Object.entries(links ?? {});
    const id = (ids.find(([, link]) => link.default) ?? ids[0])?.[0];
    return id && /^[A-Za-z0-9]+$/.test(id) ? `https://open.spotify.com/album/${id}` : null;
  } catch {
    return null;
  }
}

export function parseChartPage(doc: Document): Omit<ChartAlbumEntry, "position" | "rated">[] {
  return Array.from(doc.querySelectorAll(".page_charts_section_charts_item")).flatMap((item) => {
    const link = item.querySelector("a.page_charts_section_charts_item_link");
    const rymUrl = releaseUrl(link);
    const artist =
      Array.from(
        item.querySelectorAll(".page_charts_section_charts_item_credited_links_primary a.artist"),
      )
        .map(localizedName)
        .join(" / ") ||
      cleanText(item.querySelector(".page_charts_section_charts_item_credited_text")) ||
      "Various Artists";
    const title = link ? localizedName(link) : "";
    if (!rymUrl || !title) return [];
    const year = cleanText(item.querySelector(".page_charts_section_charts_item_date")).match(
      /\b(?:19|20)\d{2}\b/,
    );
    return [
      {
        artist,
        title,
        rymUrl,
        rymReleaseId: item.id.match(/(\d+)$/)?.[1] ?? null,
        releaseYear: year ? Number(year[0]) : null,
        releaseType: inferReleaseType(
          cleanText(item.querySelector(".page_charts_section_charts_item_release_type")),
          rymUrl,
        ),
        coverUrl: coverUrl(item),
        spotifyUrl: spotifyUrl(item),
      },
    ];
  });
}

export function parseRatedUrls(doc: Document): string[] {
  return Array.from(doc.querySelectorAll('tr[id^="page_catalog_item_"]')).flatMap((row) => {
    const url = releaseUrl(row.querySelector('a[href*="/release/"]'));
    return url ? [url] : [];
  });
}

export function lastCollectionPage(doc: Document): number {
  return Array.from(doc.querySelectorAll(".navspan .navlinknum, .navspan .navlinkcurrent")).reduce(
    (max, node) => Math.max(max, Number.parseInt(cleanText(node), 10) || 1),
    1,
  );
}

export function signedInUser(doc: Document): string | null {
  const href = doc
    .querySelector('#header_extended_section a[href*="/~"], .header_extended_section a[href*="/~"]')
    ?.getAttribute("href");
  const name = href?.match(/\/~([^/?#]+)/)?.[1];
  return name ? decodeURIComponent(name) : null;
}

async function scanRatings(
  user: string,
  fetchDocument: FetchDocument,
  sleep: (ms: number) => Promise<void>,
): Promise<{ rated: Set<string>; complete: boolean }> {
  const base = `${ORIGIN}/collection/${encodeURIComponent(user)}/r0.5-5.0`;
  const rated = new Set<string>();
  let lastPage = 1;
  for (let number = 1; number <= lastPage; number += 1) {
    if (number > MAX_RATING_PAGES) return { rated, complete: false };
    await sleep(PAGE_DELAY_MS);
    let urls: string[];
    try {
      const doc = await fetchDocument(number === 1 ? base : `${base}/${number}`);
      urls = parseRatedUrls(doc);
      lastPage = Math.max(lastPage, lastCollectionPage(doc));
    } catch {
      return { rated, complete: false };
    }
    if (urls.length === 0) return { rated, complete: false };
    for (const url of urls) rated.add(ratingKey(url));
  }
  return { rated, complete: true };
}

async function scanChart(
  chart: ChartKey,
  fetchDocument: FetchDocument,
  sleep: (ms: number) => Promise<void>,
): Promise<ChartAlbumEntry[]> {
  const base = `${ORIGIN}/charts/top/album/${chart}/`;
  const albums: ChartAlbumEntry[] = [];
  for (let number = 1; number <= MAX_CHART_PAGES; number += 1) {
    if (number > 1) await sleep(PAGE_DELAY_MS);
    const doc = await fetchDocument(number === 1 ? base : `${base}${number}/`);
    const found = parseChartPage(doc).filter(
      (entry) => !albums.some((album) => album.rymUrl === entry.rymUrl),
    );
    for (const entry of found.slice(0, TOP_CHART_SIZE - albums.length)) {
      albums.push({ ...entry, position: albums.length + 1, rated: false });
    }
    const hasNext = doc.querySelector("a.ui_pagination_next[href]") !== null;
    if (found.length === 0 || albums.length >= TOP_CHART_SIZE || !hasNext) break;
  }
  return albums;
}

export async function scanTopCharts(
  current: Document,
  fetchDocument: FetchDocument,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
  year: number = new Date().getFullYear(),
): Promise<ScannedChartResult> {
  const allTime = await scanChart("all-time", fetchDocument, sleep);
  if (allTime.length < TOP_CHART_SIZE) {
    throw new Error(
      `Only ${allTime.length} of ${TOP_CHART_SIZE} all-time chart albums could be read. Open that chart on RYM once, then try again.`,
    );
  }
  await sleep(PAGE_DELAY_MS);
  const yearKey: ChartKey = `${year}`;
  const yearAlbums = await scanChart(yearKey, fetchDocument, sleep);
  const charts: ScannedChartResult["charts"] = [{ chart: "all-time", albums: allTime }];
  if (yearAlbums.length > 0) charts.push({ chart: yearKey, albums: yearAlbums });
  const user = signedInUser(current);
  if (!user) return { charts, ratings: "signed-out" };
  const { rated, complete } = await scanRatings(user, fetchDocument, sleep);
  return {
    charts: charts.map(({ chart, albums }) => ({
      chart,
      albums: albums.map((album) => ({ ...album, rated: rated.has(ratingKey(album.rymUrl)) })),
    })),
    ratings: complete ? "complete" : "partial",
  };
}
