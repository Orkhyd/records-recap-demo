import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import {
  type AddListenAlbumPayload,
  type ChartAlbumEntry,
  type HealthResponse,
  type ImportChartPayload,
  isChartKey,
  isHalfStarScore,
  type KnownAlbumEntry,
  type MarkDiaryAppendedPayload,
  type MarkRymSyncedPayload,
  normalizeRymReleaseUrl,
  normalizeTextToken,
  type RateAlbumPayload,
  type ReleaseType,
  type SkipAlbumPayload,
  type StatusResponse,
  stripEditionNoise,
  TOP_CHART_SIZE,
} from "@records-recap/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import type { Repository } from "../db/repository.ts";
import { errorMessage, isHttpUrl } from "../http.ts";
import type { LibraryAcquirer } from "../library/acquirer.ts";
import type { Discover } from "../library/discover.ts";
import type { PollResult } from "../poller.ts";
import { importRelisten } from "../relisten/importer.ts";
import { CsvImportError, importRymCsv } from "../rym/csv-importer.ts";
import { type PageAccess, SESSION_LIFETIME_MS } from "./page-access.ts";

export interface AppDeps {
  repo: Repository;
  apiToken: string | null;
  diaryTargetYear: number;
  telegramEnabled: boolean;
  poller: { pollOnce(): Promise<PollResult> } | null;
  allowedOrigins?: readonly string[];
  extensionXpiPath?: string | null;
  library?: Pick<LibraryAcquirer, "request" | "list"> | null;
  discover?: Discover | null;
  pageAccess?: PageAccess | null;
}

export const MIN_API_TOKEN_LENGTH = 32;
export const IMPORT_BODY_LIMIT = 5 * 1024 * 1024;
export const BODY_LIMIT = 64 * 1024;

const PAGE_COOKIE = "rr_page";
const PAGE_ROUTES = new Set([
  "GET /api/discover",
  "POST /api/discover/hide",
  "POST /api/library",
  "POST /api/relisten",
]);
const PAGE_FILES: Record<string, { file: string; type: string }> = {
  "/new": { file: "index.html", type: "text/html; charset=utf-8" },
  "/new/page.js": { file: "page.js", type: "text/javascript; charset=utf-8" },
  "/new/page.css": { file: "page.css", type: "text/css; charset=utf-8" },
  "/new/latin.woff2": { file: "schibsted-grotesk-latin.woff2", type: "font/woff2" },
  "/new/latin-ext.woff2": { file: "schibsted-grotesk-latin-ext.woff2", type: "font/woff2" },
};
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "img-src https:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function apiTokenProblem(
  apiToken: string | null,
  nodeEnv: string | undefined,
): string | null {
  if (nodeEnv !== "production") {
    return null;
  }
  if (apiToken === null) {
    return "API_TOKEN must be set in production";
  }
  if (apiToken.length < MIN_API_TOKEN_LENGTH) {
    return `API_TOKEN must be at least ${MIN_API_TOKEN_LENGTH} characters in production`;
  }
  return null;
}

const RELEASE_TYPES: readonly ReleaseType[] = ["album", "ep", "mixtape", "other"];

function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseId(raw: string | undefined): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRateBody(body: unknown): RateAlbumPayload | null {
  if (!isRecord(body) || !isHalfStarScore(body.scoreHalfStars)) {
    return null;
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
    return null;
  }
  return { scoreHalfStars: body.scoreHalfStars, note: body.note as string | null | undefined };
}

function parseSyncedBody(body: unknown): MarkRymSyncedPayload | null {
  if (!isRecord(body) || typeof body.rymUrl !== "string") {
    return null;
  }
  const rymUrl = normalizeRymReleaseUrl(body.rymUrl);
  if (!rymUrl) {
    return null;
  }
  const { rymReleaseId, releaseYear, releaseType, queueDiaryAppend } = body;
  if (rymReleaseId !== undefined && rymReleaseId !== null && typeof rymReleaseId !== "string") {
    return null;
  }
  if (
    releaseYear !== undefined &&
    releaseYear !== null &&
    !(typeof releaseYear === "number" && Number.isInteger(releaseYear))
  ) {
    return null;
  }
  if (
    releaseType !== undefined &&
    !(typeof releaseType === "string" && RELEASE_TYPES.includes(releaseType as ReleaseType))
  ) {
    return null;
  }
  if (queueDiaryAppend !== undefined && typeof queueDiaryAppend !== "boolean") {
    return null;
  }
  return {
    rymUrl,
    rymReleaseId: rymReleaseId as string | null | undefined,
    releaseYear: releaseYear as number | null | undefined,
    releaseType: releaseType as ReleaseType | undefined,
    queueDiaryAppend: queueDiaryAppend as boolean | undefined,
  };
}

export function isAllowedOrigin(origin: string, allowed: readonly string[] = []): boolean {
  if (allowed.length > 0) {
    return allowed.includes(origin);
  }
  return (
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("moz-extension://") ||
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)
  );
}

function parseKnownAlbumsBody(body: unknown): KnownAlbumEntry[] | null {
  if (!isRecord(body) || !Array.isArray(body.albums)) {
    return null;
  }
  const entries: KnownAlbumEntry[] = [];
  for (const raw of body.albums) {
    if (!isRecord(raw) || typeof raw.artist !== "string" || typeof raw.title !== "string") {
      return null;
    }
    const artist = raw.artist.trim();
    const title = raw.title.trim();
    if (!artist || !title) {
      continue;
    }
    const rymUrl =
      typeof raw.rymUrl === "string" && raw.rymUrl.trim()
        ? normalizeRymReleaseUrl(raw.rymUrl)
        : null;
    const rymReleaseId =
      typeof raw.rymReleaseId === "string" && /^\d+$/.test(raw.rymReleaseId.trim())
        ? raw.rymReleaseId.trim()
        : null;
    const releaseYear =
      typeof raw.releaseYear === "number" && Number.isInteger(raw.releaseYear)
        ? raw.releaseYear
        : null;
    const releaseType =
      typeof raw.releaseType === "string" && RELEASE_TYPES.includes(raw.releaseType as ReleaseType)
        ? (raw.releaseType as ReleaseType)
        : undefined;
    const scoreHalfStars = isHalfStarScore(raw.scoreHalfStars) ? raw.scoreHalfStars : null;
    entries.push({
      artist,
      title,
      rymUrl,
      rymReleaseId,
      releaseYear,
      releaseType,
      alreadyInDiary: raw.alreadyInDiary === true,
      scoreHalfStars,
    });
  }
  return entries;
}

function parseChartBody(body: unknown): ImportChartPayload | null {
  if (!isRecord(body) || !Array.isArray(body.albums) || !isChartKey(body.chart)) {
    return null;
  }
  const entries: ChartAlbumEntry[] = [];
  const known = parseKnownAlbumsBody(body);
  if (!known || known.length !== body.albums.length || known.length === 0) {
    return null;
  }
  for (const [index, album] of known.entries()) {
    const raw = body.albums[index];
    const position = raw.position;
    if (
      !album.rymUrl ||
      !Number.isInteger(position) ||
      position < 1 ||
      position > TOP_CHART_SIZE ||
      entries.some((entry) => entry.position === position || entry.rymUrl === album.rymUrl)
    ) {
      return null;
    }
    const isSpotify =
      typeof raw.spotifyUrl === "string" &&
      /^https:\/\/open\.spotify\.com\/album\/[A-Za-z0-9]+$/.test(raw.spotifyUrl);
    entries.push({
      position,
      artist: album.artist,
      title: album.title,
      rymUrl: album.rymUrl,
      rymReleaseId: album.rymReleaseId ?? null,
      releaseYear: album.releaseYear ?? null,
      releaseType: album.releaseType ?? "album",
      coverUrl: typeof raw.coverUrl === "string" && isHttpUrl(raw.coverUrl) ? raw.coverUrl : null,
      spotifyUrl: isSpotify ? raw.spotifyUrl : null,
      rated: raw.rated === true,
    });
  }
  return { chart: body.chart, albums: entries };
}

function parseAddListenBody(body: unknown): AddListenAlbumPayload | null {
  if (!isRecord(body) || typeof body.artist !== "string" || typeof body.title !== "string") {
    return null;
  }
  const artist = body.artist.trim();
  const title = body.title.trim();
  if (!normalizeTextToken(artist) || !normalizeTextToken(stripEditionNoise(title))) {
    return null;
  }
  let rymUrl: string | null = null;
  if (body.rymUrl !== undefined && body.rymUrl !== null && body.rymUrl !== "") {
    if (typeof body.rymUrl !== "string") {
      return null;
    }
    rymUrl = normalizeRymReleaseUrl(body.rymUrl);
    if (!rymUrl) {
      return null;
    }
  }
  let rymReleaseId: string | null = null;
  if (body.rymReleaseId !== undefined && body.rymReleaseId !== null && body.rymReleaseId !== "") {
    if (typeof body.rymReleaseId !== "string" || !/^\d+$/.test(body.rymReleaseId.trim())) {
      return null;
    }
    rymReleaseId = body.rymReleaseId.trim();
  }
  let releaseYear: number | null = null;
  if (body.releaseYear !== undefined && body.releaseYear !== null) {
    if (typeof body.releaseYear !== "number" || !Number.isInteger(body.releaseYear)) {
      return null;
    }
    releaseYear = body.releaseYear;
  }
  let releaseType: ReleaseType | undefined;
  if (body.releaseType !== undefined) {
    if (
      typeof body.releaseType !== "string" ||
      !RELEASE_TYPES.includes(body.releaseType as ReleaseType)
    ) {
      return null;
    }
    releaseType = body.releaseType as ReleaseType;
  }
  return { artist, title, rymUrl, rymReleaseId, releaseYear, releaseType };
}

export function createApp(deps: AppDeps): Hono {
  const { repo } = deps;
  const app = new Hono();

  const allowed = deps.allowedOrigins ?? [];

  app.use("*", async (c, next) => {
    if (
      c.req.header("Access-Control-Request-Private-Network") === "true" &&
      isAllowedOrigin(c.req.header("Origin") ?? "", allowed)
    ) {
      c.header("Access-Control-Allow-Private-Network", "true");
    }
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-store");
  });

  app.use(
    "/api/import/*",
    bodyLimit({
      maxSize: IMPORT_BODY_LIMIT,
      onError: (c) => c.json({ error: "Body too large" }, 413),
    }),
  );
  app.use("*", async (c, next) => {
    if (c.req.path.startsWith("/api/import/")) {
      await next();
      return;
    }
    return bodyLimit({
      maxSize: BODY_LIMIT,
      onError: (c2) => c2.json({ error: "Body too large" }, 413),
    })(c, next);
  });

  app.use(
    "*",
    cors({
      origin: (origin) => (isAllowedOrigin(origin, allowed) ? origin : ""),
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Authorization", "Content-Type"],
    }),
  );

  app.use("/api/*", async (c, next) => {
    if (deps.apiToken === null || c.req.path === "/api/health" || c.req.method === "OPTIONS") {
      await next();
      return;
    }
    const access = deps.pageAccess;
    if (
      access &&
      PAGE_ROUTES.has(`${c.req.method} ${c.req.path}`) &&
      (c.req.method === "GET" || c.req.header("Origin") === access.origin) &&
      access.isValid(getCookie(c, PAGE_COOKIE))
    ) {
      await next();
      return;
    }
    const header = c.req.header("Authorization") ?? "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1] || !tokensMatch(match[1].trim(), deps.apiToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  });

  app.get("/api/health", (c) => {
    const body: HealthResponse = { ok: true };
    return c.json(body);
  });

  for (const [path, { file, type }] of Object.entries(PAGE_FILES)) {
    app.get(path, () => {
      return new Response(Bun.file(join(import.meta.dir, "..", "page", file)), {
        headers: {
          "Content-Type": type,
          "Content-Security-Policy": PAGE_POLICY,
          "Referrer-Policy": "no-referrer",
        },
      });
    });
  }

  app.post("/new/login", async (c) => {
    const body = await c.req.json().catch(() => null);
    const code = isRecord(body) && typeof body.code === "string" ? body.code : "";
    const session = deps.pageAccess?.redeem(code) ?? null;
    if (!session) {
      return c.json({ error: "This link has expired" }, 401);
    }
    setCookie(c, PAGE_COOKIE, session, {
      path: "/api",
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
      maxAge: SESSION_LIFETIME_MS / 1000,
    });
    return c.json({ ok: true });
  });

  app.get("/api/discover", async (c) => {
    if (!deps.discover) {
      return c.json({ error: "New releases are not configured on the server" }, 503);
    }
    return c.json(await deps.discover.list());
  });

  app.post("/api/discover/hide", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (
      !isRecord(body) ||
      typeof body.id !== "string" ||
      !body.id ||
      body.id.length > 500 ||
      typeof body.hidden !== "boolean"
    ) {
      return c.json({ error: "id and hidden are required" }, 400);
    }
    if (!deps.discover) {
      return c.json({ error: "New releases are not configured on the server" }, 503);
    }
    deps.discover.hide(body.id, body.hidden);
    return c.json({ ok: true });
  });

  app.get("/extension/records-recap.xpi", async (c) => {
    const path = deps.extensionXpiPath;
    if (!path) {
      return c.json({ error: "Extension package not available" }, 404);
    }
    const file = Bun.file(path);
    if (!(await file.exists())) {
      return c.json({ error: "Extension package not available" }, 404);
    }
    return new Response(file, {
      headers: {
        "Content-Type": "application/x-xpinstall",
        "Content-Disposition": 'inline; filename="records-recap.xpi"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  app.get("/api/status", (c) => {
    const body: StatusResponse = {
      ok: true,
      lastPolledAt: repo.getState("last_polled_at"),
      telegramEnabled: deps.telegramEnabled,
      counts: repo.getCounts(),
    };
    return c.json(body);
  });

  app.get("/api/counts", (c) => c.json(repo.getCounts()));

  app.get("/api/pending", (c) => c.json({ items: repo.listPending() }));

  app.get("/api/relisten", (c) => c.json({ items: repo.listRelisten() }));

  app.post("/api/relisten", async (c) => {
    const payload = parseAddListenBody(await c.req.json().catch(() => null));
    if (!payload) {
      return c.json({ error: "artist and title are required" }, 400);
    }
    return c.json(repo.addListenAlbum(payload));
  });

  app.post("/api/relisten/:id/remove", (c) => {
    const id = parseId(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "Invalid album id" }, 400);
    }
    if (!repo.getAlbum(id)) {
      return c.json({ error: "Album not found" }, 404);
    }
    if (!repo.removeRelisten(id)) {
      return c.json({ error: "Album is not on the listen list" }, 409);
    }
    return c.json({ ok: true });
  });

  app.post("/api/albums/:id/rate", async (c) => {
    const id = parseId(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "Invalid album id" }, 400);
    }
    const payload = parseRateBody(await c.req.json().catch(() => null));
    if (!payload) {
      return c.json({ error: "scoreHalfStars must be an integer between 1 and 10" }, 400);
    }
    const item = repo.rateAlbum(id, payload.scoreHalfStars, payload.note);
    if (!item) {
      return c.json({ error: "Album not found" }, 404);
    }
    return c.json({ item });
  });

  app.post("/api/albums/:id/skip", async (c) => {
    const id = parseId(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "Invalid album id" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as Partial<SkipAlbumPayload> | null;
    if (body?.mode !== "snooze" && body?.mode !== "ignore") {
      return c.json({ error: "mode must be snooze or ignore" }, 400);
    }
    if (!repo.getAlbum(id)) {
      return c.json({ error: "Album not found" }, 404);
    }
    const ok = body.mode === "snooze" ? repo.snoozeAlbum(id) : repo.ignoreAlbum(id);
    if (!ok) {
      return c.json({ error: "Album is not pending" }, 409);
    }
    return c.json({ ok: true });
  });

  app.get("/api/rym/sync-queue", (c) => c.json({ items: repo.listRymSyncQueue() }));

  app.post("/api/albums/:id/rym-synced", async (c) => {
    const id = parseId(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "Invalid album id" }, 400);
    }
    const payload = parseSyncedBody(await c.req.json().catch(() => null));
    if (!payload) {
      return c.json({ error: "A valid RYM release rymUrl is required" }, 400);
    }
    if (!repo.getAlbum(id)) {
      return c.json({ error: "Album not found" }, 404);
    }
    const result = repo.markSynced(id, payload, deps.diaryTargetYear);
    if (!result) {
      return c.json({ error: "Album has no rating to sync" }, 409);
    }
    return c.json({ ok: true, queuedForDiary: result.queuedForDiary });
  });

  app.get("/api/rym/diary-queue", (c) => c.json(repo.getDiaryQueue()));

  app.post("/api/listens/:id/diary-appended", async (c) => {
    const id = parseId(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "Invalid listen id" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as Partial<MarkDiaryAppendedPayload> | null;
    if (typeof body?.diaryDateLabel !== "string" || body.diaryDateLabel.trim() === "") {
      return c.json({ error: "diaryDateLabel is required" }, 400);
    }
    if (!repo.markDiaryAppended(id, body.diaryDateLabel)) {
      return c.json({ error: "Listen not found or already appended" }, 404);
    }
    return c.json({ ok: true });
  });

  app.get("/api/library", (c) => c.json({ items: deps.library?.list() ?? [] }));

  app.post("/api/library", async (c) => {
    if (!deps.library) {
      return c.json({ error: "Navidrome downloads are not configured on the server" }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const payload = parseAddListenBody(body);
    if (!payload) {
      return c.json({ error: "artist and title are required" }, 400);
    }
    const releaseGroupId = isRecord(body) ? (body.releaseGroupId ?? null) : null;
    if (
      releaseGroupId !== null &&
      !(typeof releaseGroupId === "string" && UUID.test(releaseGroupId))
    ) {
      return c.json({ error: "releaseGroupId must be a MusicBrainz id" }, 400);
    }
    const item = deps.library.request(payload.artist, payload.title, {
      releaseGroupId,
      releaseYear: payload.releaseYear,
    });
    return c.json({ state: item.state });
  });

  app.post("/api/import/rym-csv", async (c) => {
    const contentType = c.req.header("Content-Type") ?? "";
    let csv: string | null = null;
    if (contentType.includes("application/json")) {
      const body = await c.req.json().catch(() => null);
      csv = isRecord(body) && typeof body.csv === "string" ? body.csv : null;
    } else {
      csv = await c.req.text();
    }
    if (!csv?.trim()) {
      return c.json({ error: "CSV body is required" }, 400);
    }
    try {
      return c.json(importRymCsv(repo, csv));
    } catch (error) {
      if (error instanceof CsvImportError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  app.post("/api/import/relisten-list", async (c) => {
    const entries = parseKnownAlbumsBody(await c.req.json().catch(() => null));
    if (!entries) {
      return c.json({ error: "albums array is required" }, 400);
    }
    const hasScores = entries.some((entry) => entry.scoreHalfStars != null);
    if (!hasScores && repo.getStats().syncedCount === 0) {
      return c.json(
        { error: "Import your RYM catalog CSV first so rated albums can be told apart." },
        409,
      );
    }
    return c.json(repo.queueUnratedFromList(entries));
  });

  app.post("/api/import/relisten", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!isRecord(body) || typeof body.text !== "string" || !body.text.trim()) {
      return c.json({ error: "text is required" }, 400);
    }
    const result = importRelisten(repo, body.text);
    if (result.added + result.alreadyQueued + result.alreadyHandled === 0) {
      return c.json(
        { error: "No albums found. Use Artist - Album lines or a CSV with artist and album." },
        400,
      );
    }
    return c.json(result);
  });

  app.post("/api/import/known-albums", async (c) => {
    const entries = parseKnownAlbumsBody(await c.req.json().catch(() => null));
    if (!entries) {
      return c.json({ error: "albums array is required" }, 400);
    }
    return c.json(repo.importKnownAlbums(entries));
  });

  app.post("/api/import/rym-chart", async (c) => {
    const payload = parseChartBody(await c.req.json().catch(() => null));
    if (!payload) {
      return c.json(
        {
          error: `A chart (all-time or a year) with 1 to ${TOP_CHART_SIZE} ranked RYM releases and no duplicates is required`,
        },
        400,
      );
    }
    return c.json(repo.importChart(payload.chart, payload.albums));
  });

  app.post("/api/poll", async (c) => {
    if (!deps.poller) {
      return c.json({ error: "No scrobble source is configured" }, 503);
    }
    try {
      return c.json(await deps.poller.pollOnce());
    } catch (error) {
      console.error(`Poll failed: ${errorMessage(error)}`);
      return c.json({ error: "Poll failed" }, 502);
    }
  });

  app.get("/api/stats", (c) => c.json(repo.getStats()));

  app.get("/api/export", (c) => {
    const format = c.req.query("format") ?? "json";
    if (format === "csv") {
      return c.body(repo.exportCsv(), 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="records-recap.csv"',
      });
    }
    if (format !== "json") {
      return c.json({ error: "format must be json or csv" }, 400);
    }
    return c.json(repo.exportAll());
  });

  app.notFound((c) => c.json({ error: "Not found" }, 404));

  app.onError((error, c) => {
    console.error(`Request failed: ${c.req.method} ${c.req.path}: ${errorMessage(error)}`);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
