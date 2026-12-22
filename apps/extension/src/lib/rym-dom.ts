import {
  type DiaryAppendItem,
  type HalfStarScore,
  isDiaryDateHeading,
  isHalfStarScore,
  type KnownAlbumEntry,
  normalizeAlbumKey,
  normalizeDiaryDateLabel,
  normalizeRymReleaseUrl,
  type ReleaseType,
  rymStarsToHalfStars,
} from "@records-recap/shared";
import type { DiaryContext, PageContext, ReleaseContext } from "./messages";

function firstAttribute(doc: Document, selector: string, attribute: string): string | null {
  return doc.querySelector(selector)?.getAttribute(attribute) ?? null;
}

export function parseReleasePage(doc: Document, url: string): ReleaseContext | null {
  const rymUrl = normalizeRymReleaseUrl(
    firstAttribute(doc, 'link[rel="canonical"]', "href") ?? url,
  );
  if (!rymUrl || !new URL(url).pathname.startsWith("/release/")) return null;
  const rawId =
    firstAttribute(doc, "[data-release-id]", "data-release-id") ??
    firstAttribute(doc, ".release_page[data-album-id]", "data-album-id") ??
    firstAttribute(doc, '[data-assoc-type="l"][data-assoc-id]', "data-assoc-id") ??
    firstAttribute(
      doc,
      'input[name="release_id"], input[name="album_id"], input#album_id',
      "value",
    ) ??
    doc.querySelector('[id^="rating_block_"]')?.id.replace("rating_block_", "") ??
    firstAttribute(doc, ".album_shortcut", "title")?.match(/\[Album(\d+)\]/i)?.[1] ??
    null;
  const infoRows = Array.from(doc.querySelectorAll("tr"));
  const rowValue = (label: string) =>
    infoRows
      .find(
        (row) => row.querySelector("th, .info_hdr")?.textContent?.trim().toLowerCase() === label,
      )
      ?.querySelector("td:not(.info_hdr)")
      ?.textContent?.trim();
  const rawDate =
    firstAttribute(doc, '[itemprop="datePublished"]', "content") ??
    doc.querySelector('[itemprop="datePublished"]')?.textContent ??
    rowValue("released") ??
    rowValue("release date") ??
    "";
  const yearMatch = rawDate.match(/\b(?:19|20)\d{2}\b/);
  const rawType = (
    firstAttribute(doc, "[data-release-type]", "data-release-type") ??
    rowValue("type") ??
    new URL(rymUrl).pathname.split("/")[2] ??
    ""
  ).toLowerCase();
  const releaseType: ReleaseType = /\bep\b/.test(rawType)
    ? "ep"
    : /mixtape/.test(rawType)
      ? "mixtape"
      : /^(?:album|lp|studio album)$/.test(rawType)
        ? "album"
        : "other";
  const artistRowCell = infoRows
    .find(
      (row) => row.querySelector("th, .info_hdr")?.textContent?.trim().toLowerCase() === "artist",
    )
    ?.querySelector("td:not(.info_hdr)");
  const byArtistNode = doc.querySelector('[itemprop="byArtist"]');
  const albumInfoNode = doc.querySelector("table.album_info, .album_info");
  const artistCandidates = [
    ...(byArtistNode ? findArtistNames(byArtistNode) : []),
    ...(albumInfoNode ? findArtistNames(albumInfoNode) : []),
    ...(artistRowCell ? findArtistNames(artistRowCell) : []),
  ];
  const uniqueArtists = [...new Set(artistCandidates)];
  const titleByMatch = doc.title.match(/^.+?\s+by\s+(.+?)\s*(?:\(|\[|\||-|$)/i)?.[1]?.trim();
  const artist =
    uniqueArtists.length > 0
      ? uniqueArtists.join(" / ")
      : byArtistNode?.textContent?.trim() ||
        artistRowCell?.textContent?.trim() ||
        titleByMatch ||
        null;
  return {
    kind: "release",
    rymUrl,
    rymReleaseId: rawId?.match(/^\d+$/) ? rawId : null,
    releaseYear: yearMatch ? Number(yearMatch[0]) : null,
    releaseType,
    artist,
    title: doc.querySelector("h1")?.textContent?.trim() ?? doc.title,
  };
}

export function ratingTargetValue(score: HalfStarScore, scale: "stars" | "half-stars"): string {
  if (!isHalfStarScore(score)) throw new Error("Rating must be between 1 and 10.");
  return scale === "stars" ? (score / 2).toFixed(1) : String(score);
}

export function findRatingTarget(doc: Document, score: HalfStarScore): HTMLElement | null {
  if (!isHalfStarScore(score)) return null;
  const stars = score / 2;
  const widget = doc.querySelector(
    '#rating, #rating_widget, [id^="rating_block_"], .rating_widget, [data-rating-widget], .release_my_catalog .my_catalog_rating',
  );
  if (!widget) return null;
  const matches: HTMLElement[] = [];
  for (const node of widget.querySelectorAll<HTMLElement>(
    "[data-rating], [data-stars], [data-score], [id], [title], input[value]",
  )) {
    const starValue = node.getAttribute("data-stars");
    const halfValue = node.getAttribute("data-score") ?? node.getAttribute("data-rating");
    const title = node.getAttribute("title")?.match(/^\s*(\d(?:\.\d)?)\s*(?:stars?|★)\s*$/i);
    const id = node.id.match(/^(?:star|rating)[_-](\d+)$/);
    const radio = node.matches('input[type="radio"][name="rating"]')
      ? node.getAttribute("value")
      : null;
    if (
      (starValue !== null && rymStarsToHalfStars(Number(starValue)) === score) ||
      (halfValue !== null && Number(halfValue) === score) ||
      (title?.[1] && Number(title[1]) === stars) ||
      (id?.[1] && Number(id[1]) === score) ||
      (radio !== null && Number(radio) === score)
    )
      matches.push(node);
  }
  const leaf = matches.find(
    (candidate) => !matches.some((other) => other !== candidate && candidate.contains(other)),
  );
  return leaf ?? matches[0] ?? null;
}

export function highlightRating(doc: Document, score: HalfStarScore): HTMLElement {
  const target = findRatingTarget(doc, score);
  if (!target)
    throw new Error(
      "RYM rating widget not recognized. Rate it by hand on RYM, then press “It’s already there”.",
    );
  for (const previous of doc.querySelectorAll<HTMLElement>("[data-records-recap-rating]")) {
    previous.style.outline = previous.dataset.recordsRecapOutline ?? "";
    previous.style.outlineOffset = previous.dataset.recordsRecapOffset ?? "";
    delete previous.dataset.recordsRecapRating;
    delete previous.dataset.recordsRecapOutline;
    delete previous.dataset.recordsRecapOffset;
  }
  target.dataset.recordsRecapOutline = target.style.outline;
  target.dataset.recordsRecapOffset = target.style.outlineOffset;
  target.dataset.recordsRecapRating = String(score);
  target.style.outline = "3px solid #b5e48c";
  target.style.outlineOffset = "3px";
  target.scrollIntoView?.({ block: "center", behavior: "smooth" });
  return target;
}

export function lastDiaryDate(doc: Document): string | null {
  const nodes = doc.querySelectorAll(
    "#user_list .generic_title .rendered_text, .list_item .list_item_title, .list_item .list_item_text, .list_item .list_item_comment, .list_item .list_item_description, .list_item h2, .list_item h3, #user_list .list_header, #user_list tr .list_header, [data-diary-date]",
  );
  let last: string | null = null;
  for (const node of nodes) {
    const copy = node.cloneNode(true) as Element;
    for (const br of copy.querySelectorAll("br")) br.replaceWith(doc.createTextNode("\n"));
    const firstLine = (copy.textContent ?? "").trim().split(/\r?\n/)[0]?.trim() ?? "";
    if (isDiaryDateHeading(firstLine)) last = firstLine.replace(/\s+/g, " ");
    else {
      for (const child of node.querySelectorAll("b, strong, p, div")) {
        const text = child.textContent?.trim() ?? "";
        if (isDiaryDateHeading(text)) last = text.replace(/\s+/g, " ");
      }
    }
  }
  return last;
}

export function isLastDiaryPage(doc: Document): boolean {
  return !Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(
      'a[rel="next"], .navspan a, .pagination a, .page_links a, #nav_bottom a, #nav_top a, a.navlinknext',
    ),
  ).some((link) => {
    const label = (
      link.getAttribute("aria-label") ??
      link.getAttribute("title") ??
      link.textContent ??
      ""
    ).trim();
    return (
      link.rel === "next" ||
      link.classList.contains("navlinknext") ||
      /^(?:next(?:\s*page)?\s*[>»›]?|[>»›]+|last)$/i.test(label)
    );
  });
}

export function inspectDiary(doc: Document, url: string): DiaryContext {
  return {
    kind: "diary",
    url,
    lastDateLabel: lastDiaryDate(doc),
    isLastPage: isLastDiaryPage(doc),
  };
}

export function needsDateDivider(lastLabel: string | null, desired: string): boolean {
  if (!isDiaryDateHeading(desired)) throw new Error("Invalid diary date heading.");
  return (
    lastLabel === null || normalizeDiaryDateLabel(lastLabel) !== normalizeDiaryDateLabel(desired)
  );
}

export function buildDiaryDateText(label: string, blurb = ""): string {
  if (!isDiaryDateHeading(label)) throw new Error("Invalid diary date heading.");
  return [label.trim().replace(/\s+/g, " "), blurb.trim()].filter(Boolean).join("\n\n");
}

export function diaryReleaseReference(
  item: Pick<DiaryAppendItem, "rymReleaseId" | "rymUrl">,
): string {
  if (item.rymReleaseId && /^\d+$/.test(item.rymReleaseId)) return `[Album${item.rymReleaseId}]`;
  const url = item.rymUrl ? normalizeRymReleaseUrl(item.rymUrl) : null;
  if (url) return url;
  throw new Error("No RYM release ID or URL is available. Match this release on RYM first.");
}

export function getPageContext(doc: Document, url: string): PageContext {
  const release = parseReleasePage(doc, url);
  if (release) return release;
  if (/^\/lists?\//.test(new URL(url).pathname)) return inspectDiary(doc, url);
  return { kind: "other", url };
}

export function prepareDiaryForm(doc: Document, mode: "date" | "release", text: string): void {
  const selector =
    mode === "date"
      ? 'textarea[name="text"], textarea[name="item_text"], textarea#list_item_text, textarea[name="description"]'
      : 'input[name="release_id"], input[name="item_id"], input[name="searchterm"], input#list_search';
  const field = doc.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!field || field.disabled || field.readOnly)
    throw new Error(
      "Open RYM’s Add item form and select the correct text/release mode, or press Copy and paste it yourself.",
    );
  const value =
    mode === "release" && /^(?:release_id|item_id)$/.test(field.name)
      ? text.match(/^\[Album(\d+)\]$/)?.[1]
      : text;
  if (!value)
    throw new Error("This form needs a numeric release ID. Press Copy and search for it yourself.");
  field.value = value;
  const EventConstructor = doc.defaultView?.Event ?? Event;
  field.dispatchEvent(new EventConstructor("input", { bubbles: true }));
  field.dispatchEvent(new EventConstructor("change", { bubbles: true }));
  field.focus();
}

export function inferReleaseType(text: string, rymUrl: string | null): ReleaseType {
  const lowered = text.toLowerCase();
  if (/\[ep\]|\bep\b/.test(lowered)) return "ep";
  if (/\[mixtape\]|\bmixtape\b/.test(lowered)) return "mixtape";
  if (rymUrl) {
    const segment = new URL(rymUrl).pathname.split("/")[2]?.toLowerCase() ?? "";
    if (segment === "ep") return "ep";
    if (segment === "mixtape") return "mixtape";
    if (segment === "album") return "album";
    if (segment === "single") return "other";
  }
  return "album";
}

function parseRowRating(row: Element): HalfStarScore | null {
  const candidates = row.querySelectorAll<HTMLElement>(
    ".or_q_rating_date_s img[title], .or_q_rating_date_s img[alt], .or_q_rating_date_s, [data-rating], [data-stars]",
  );
  for (const node of candidates) {
    const raw =
      node.getAttribute("title") ??
      node.getAttribute("alt") ??
      node.getAttribute("data-stars") ??
      node.textContent ??
      "";
    const starMatch = raw.match(/\b([0-5](?:\.[05]0?)?)\s*(?:stars?|★)/i);
    if (starMatch?.[1]) {
      const parsed = rymStarsToHalfStars(Number(starMatch[1]));
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function findTextAlbumLink(container: Element): HTMLAnchorElement | null {
  for (const selector of ["a.list_album", "a.album", 'a[href*="/release/"]']) {
    for (const link of container.querySelectorAll<HTMLAnchorElement>(selector)) {
      if ((link.textContent?.trim() ?? "").length > 0) {
        return link;
      }
    }
  }
  return null;
}

function findArtistNames(container: Element): string[] {
  const names: string[] = [];
  for (const selector of ["a.list_artist", "a.artist", 'a[href*="/artist/"]']) {
    for (const link of container.querySelectorAll<HTMLAnchorElement>(selector)) {
      const text = link.textContent?.trim() ?? "";
      if (text.length > 0 && !names.includes(text)) {
        names.push(text);
      }
    }
    if (names.length > 0) {
      return names;
    }
  }
  return names;
}

export function parseListReleases(doc: Document, pageUrl: string): KnownAlbumEntry[] {
  const parsedPage = new URL(pageUrl);
  const alreadyInDiary = /^\/lists?\//.test(parsedPage.pathname);
  const candidateRows = Array.from(
    doc.querySelectorAll(
      "#user_list tr, .list_item, tr.trodd, tr.treven, table.mbgen tr, tr.or_q_albumartist, tr.or_q_review_td",
    ),
  );
  const containerSet = new Set<Element>(candidateRows);
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/release/"]')) {
    if (!(link.textContent?.trim() ?? "")) continue;
    const parent = link.closest("tr, .list_item, li, article");
    if (parent) containerSet.add(parent);
  }
  const seen = new Set<string>();
  const entries: KnownAlbumEntry[] = [];

  for (const row of containerSet) {
    const albumLink = findTextAlbumLink(row);
    const title = albumLink?.textContent?.trim() ?? "";
    if (!albumLink || !title) continue;

    const artist = findArtistNames(row).join(" / ");
    if (!artist) continue;

    const href = albumLink.getAttribute("href") ?? "";
    let absoluteUrl: string | null = null;
    try {
      absoluteUrl = normalizeRymReleaseUrl(new URL(href, parsedPage.origin).toString());
    } catch {}

    const rowText = row.textContent ?? "";
    const yearMatch =
      row.querySelector(".rel_date")?.textContent?.match(/\b(?:19|20)\d{2}\b/) ??
      rowText.match(/\(((?:19|20)\d{2})\)/);
    const releaseYear = yearMatch?.[1]
      ? Number(yearMatch[1])
      : yearMatch?.[0]
        ? Number(yearMatch[0])
        : null;
    const releaseType = inferReleaseType(rowText, absoluteUrl);
    const idMatch =
      albumLink.getAttribute("title")?.match(/\[Album(\d+)\]/i)?.[1] ??
      row.querySelector("[data-album-id]")?.getAttribute("data-album-id") ??
      null;
    const scoreHalfStars = parseRowRating(row);
    const dedupeKey = absoluteUrl ?? normalizeAlbumKey(artist, title);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    entries.push({
      artist,
      title,
      rymUrl: absoluteUrl,
      rymReleaseId: idMatch && /^\d+$/.test(idMatch) ? idMatch : null,
      releaseYear,
      releaseType,
      alreadyInDiary,
      scoreHalfStars,
    });
  }

  return entries;
}

export function findNextListPageUrl(doc: Document, currentUrl: string): string | null {
  const base = new URL(currentUrl);
  const links = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(
      'a.navlinknext, a[rel="next"], .navspan a, .pagination a, .page_links a, #nav_bottom a, #nav_top a',
    ),
  );
  for (const link of links) {
    const href = link.getAttribute("href");
    if (!href) continue;
    const label = (
      link.getAttribute("aria-label") ??
      link.getAttribute("title") ??
      link.textContent ??
      ""
    ).trim();
    const isNext =
      link.classList.contains("navlinknext") ||
      link.rel === "next" ||
      /^(?:next(?:\s*page)?\s*[>»›]?|[>»›]+)$/i.test(label);
    if (!isNext) continue;
    try {
      const resolved = new URL(href, base.toString());
      if (resolved.origin === "https://rateyourmusic.com" && resolved.href !== base.href) {
        return resolved.href;
      }
    } catch {}
  }
  return null;
}
