import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const LINK_LIFETIME_MS = 10 * 60 * 1000;
export const SESSION_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

export class PageAccess {
  private readonly codes = new Map<string, number>();
  readonly origin: string;

  constructor(
    private readonly secret: string,
    private readonly publicUrl: string,
    private readonly now: () => number = Date.now,
  ) {
    this.origin = new URL(publicUrl).origin;
  }

  createLink(): string {
    for (const [code, expiresAt] of this.codes) {
      if (expiresAt <= this.now()) {
        this.codes.delete(code);
      }
    }
    const code = randomBytes(24).toString("base64url");
    this.codes.set(code, this.now() + LINK_LIFETIME_MS);
    return `${this.publicUrl}/new#${code}`;
  }

  redeem(code: string): string | null {
    const expiresAt = this.codes.get(code) ?? 0;
    this.codes.delete(code);
    if (expiresAt <= this.now()) {
      return null;
    }
    const until = String(this.now() + SESSION_LIFETIME_MS);
    return `${until}.${this.sign(until)}`;
  }

  isValid(session: string | undefined): boolean {
    const [until = "", signature = ""] = (session ?? "").split(".");
    const given = Buffer.from(signature);
    const wanted = Buffer.from(this.sign(until));
    return (
      given.length === wanted.length && timingSafeEqual(given, wanted) && Number(until) > this.now()
    );
  }

  private sign(until: string): string {
    return createHmac("sha256", this.secret).update(`new-page:${until}`).digest("base64url");
  }
}
