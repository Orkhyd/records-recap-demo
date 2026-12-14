import { isHttpUrl } from "../http.ts";

export const HARMONY_BASE_URL = "https://harmony.pulsewidth.org.uk/";

export function buildHarmonyUrl(releaseUrl: string | null): string {
  if (!isHttpUrl(releaseUrl)) {
    return HARMONY_BASE_URL;
  }
  return `${HARMONY_BASE_URL}release?url=${encodeURIComponent(releaseUrl)}&category=preferred`;
}
