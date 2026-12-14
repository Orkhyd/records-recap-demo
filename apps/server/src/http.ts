export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export const OUTBOUND_TIMEOUT_MS = 15_000;

export function timeoutSignal(ms: number = OUTBOUND_TIMEOUT_MS, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function scrubSecrets(text: string): string {
  return text.replace(/bot[^/\s]+/g, "bot***").replace(/api_key=[^&\s]+/g, "api_key=***");
}

export function errorMessage(error: unknown): string {
  return scrubSecrets(error instanceof Error ? error.message : String(error));
}

export function isHttpUrl(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
