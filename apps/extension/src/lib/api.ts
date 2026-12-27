import type {
  AddListenAlbumPayload,
  AddListenAlbumResponse,
  DiaryAppendGroup,
  HealthResponse,
  ImportChartPayload,
  ImportChartResponse,
  ImportKnownAlbumsPayload,
  ImportKnownAlbumsResponse,
  ImportRelistenResponse,
  MarkDiaryAppendedPayload,
  MarkRymSyncedPayload,
  PendingAlbumItem,
  QueueCountsResponse,
  RateAlbumPayload,
  RymSyncItem,
  SkipAlbumPayload,
  StatsSummary,
  StatusResponse,
} from "@records-recap/shared";
import type { Settings } from "./settings";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchFn = (input, init) => globalThis.fetch(input, init);

export class ApiClient {
  constructor(
    private readonly settings: Pick<Settings, "serverUrl" | "apiToken">,
    private readonly fetcher: FetchFn = defaultFetch,
  ) {}

  private async request<T>(path: string, payload?: unknown, timeoutMs = 15000): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.settings.apiToken) headers.Authorization = `Bearer ${this.settings.apiToken}`;
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    const invokeFetch = this.fetcher;
    try {
      response = await invokeFetch(`${this.settings.serverUrl.replace(/\/+$/, "")}${path}`, {
        method: payload === undefined ? "GET" : "POST",
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
        credentials: "omit",
      });
    } catch (error) {
      const reason =
        error instanceof Error && error.name === "TimeoutError"
          ? "request timed out"
          : error instanceof Error && error.name
            ? error.name
            : "network error";
      throw new ApiError(
        `Server unreachable (${reason}). Check the server URL and network connection.`,
      );
    }
    if (!response.ok) {
      let detail: string | null = null;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error.trim().length > 0) {
          detail = body.error.trim();
        }
      } catch {}
      throw new ApiError(
        response.status === 401
          ? "Unauthorized. Check the API token in Settings."
          : (detail ?? `Server request failed (${response.status}). Try again.`),
        response.status,
      );
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError("Server returned invalid JSON.", response.status);
    }
  }

  health() {
    return this.request<HealthResponse>("/api/health");
  }
  status() {
    return this.request<StatusResponse>("/api/status");
  }
  counts() {
    return this.request<QueueCountsResponse>("/api/counts");
  }
  pending() {
    return this.request<{ items: PendingAlbumItem[] }>("/api/pending");
  }
  relisten() {
    return this.request<{ items: PendingAlbumItem[] }>("/api/relisten");
  }
  addListen(payload: AddListenAlbumPayload) {
    return this.request<AddListenAlbumResponse>("/api/relisten", payload);
  }
  removeRelisten(id: number) {
    return this.request<{ ok: true }>(`/api/relisten/${id}/remove`, {});
  }
  importRelistenList(payload: ImportKnownAlbumsPayload) {
    return this.request<ImportRelistenResponse>("/api/import/relisten-list", payload, 60000);
  }
  importRelisten(text: string) {
    return this.request<ImportRelistenResponse>("/api/import/relisten", { text }, 60000);
  }
  rate(id: number, payload: RateAlbumPayload) {
    return this.request<{ item: RymSyncItem }>(`/api/albums/${id}/rate`, payload);
  }
  skip(id: number, payload: SkipAlbumPayload) {
    return this.request<{ ok: true }>(`/api/albums/${id}/skip`, payload);
  }
  syncQueue() {
    return this.request<{ items: RymSyncItem[] }>("/api/rym/sync-queue");
  }
  markSynced(id: number, payload: MarkRymSyncedPayload) {
    return this.request<{ ok: true; queuedForDiary: boolean }>(
      `/api/albums/${id}/rym-synced`,
      payload,
    );
  }
  diaryQueue() {
    return this.request<{ groups: DiaryAppendGroup[]; lastAppendedDateLabel: string | null }>(
      "/api/rym/diary-queue",
    );
  }
  markAppended(id: number, payload: MarkDiaryAppendedPayload) {
    return this.request<{ ok: true }>(`/api/listens/${id}/diary-appended`, payload);
  }
  importKnownAlbums(payload: ImportKnownAlbumsPayload) {
    return this.request<ImportKnownAlbumsResponse>("/api/import/known-albums", payload, 60000);
  }
  importChart(payload: ImportChartPayload) {
    return this.request<ImportChartResponse>("/api/import/rym-chart", payload, 60000);
  }
  getAlbum(artist: string, title: string) {
    return this.request<{ state: string }>("/api/library", { artist, title });
  }
  importRymCsv(csv: string) {
    return this.request<{ imported: number; skipped: number }>(
      "/api/import/rym-csv",
      { csv },
      60000,
    );
  }
  poll() {
    return this.request<{ scrobblesFetched: number; completedAlbums: number; notified: number }>(
      "/api/poll",
      {},
      60000,
    );
  }
  stats() {
    return this.request<StatsSummary>("/api/stats");
  }
}
