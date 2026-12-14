import "wxt/browser";

declare module "wxt/browser" {
  interface WxtRuntime {
    getURL(path: "/icon.png"): string;
  }
}
