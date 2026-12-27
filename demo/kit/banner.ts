export const BANNER_TEXT = "Demo · runs entirely in your browser · data stays on this device";

export interface BannerOptions {
  onReset: () => void;
  doc?: Document;
  appName?: string;
  tagline?: string;
  accent?: string;
  tone?: "dark" | "light";
  showcaseUrl?: string;
  repoUrl?: string;
  tips?: readonly string[];
  position?: "top" | "floating";
}

const STYLE = `
[data-demo-banner], [data-demo-banner] * {
  all: revert;
  box-sizing: border-box;
  color: inherit;
  font: inherit;
  letter-spacing: normal;
  text-transform: none;
  text-align: left;
}
[data-demo-banner] {
  --dk-surface: #11151e;
  --dk-ink: #f5f7fb;
  --dk-muted: #b6bfce;
  --dk-edge: #ffffff24;
  --dk-wash: #ffffff0d;
  --dk-shadow: 0 8px 32px #0002, 0 2px 6px #0001;
  --dk-mono: ui-monospace, "SFMono-Regular", Consolas, monospace;
  color-scheme: dark;
  color: var(--dk-ink);
  font: 500 12px/1.45 system-ui, sans-serif;
  position: relative;
  z-index: 2147483640;
  display: flex;
  flex: none;
  align-items: center;
  gap: 16px;
  width: 100%;
  padding: 6px clamp(12px, 2vw, 32px);
  background: var(--dk-surface);
  background: color-mix(in srgb, var(--dk-surface) 94%, transparent);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
  border-bottom: 1px solid var(--dk-edge);
}
[data-demo-banner][data-dk-tone="light"] {
  --dk-surface: #fffefa;
  --dk-ink: #24252a;
  --dk-muted: #555961;
  --dk-edge: #19160e24;
  --dk-wash: #19160e0a;
  color-scheme: light;
}
[data-demo-banner][data-dk-position="floating"], [data-demo-banner][data-dk-collapsed="true"] {
  position: fixed;
  inset: auto 12px max(12px, env(safe-area-inset-bottom)) 12px;
  margin: auto;
  width: fit-content;
  max-width: calc(100% - 24px);
  padding: 6px 8px 6px 14px;
  border: 1px solid var(--dk-edge);
  border-radius: 16px;
  box-shadow: var(--dk-shadow);
}
[data-demo-banner] :is(button, a) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--dk-muted);
  font-weight: 600;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  transition: background .16s, color .16s, border-color .16s;
}
[data-demo-banner] [data-dk-showcase] { margin-left: -8px; }
[data-demo-banner] :is(.dk-main, .dk-brand, .dk-status, .dk-actions) {
  display: flex;
  align-items: center;
  gap: 10px;
}
[data-demo-banner] .dk-main { flex: 1 1 auto; min-width: 0; gap: 16px; }
[data-demo-banner] .dk-brand {
  min-width: 0;
  padding-left: 18px;
  border-left: 1px solid var(--dk-edge);
}
[data-demo-banner] .dk-brand > * {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-demo-banner] .dk-name { flex-shrink: 0; max-width: 100%; font-weight: 700; font-size: 13px; letter-spacing: -.02em; }
[data-demo-banner] .dk-tagline, [data-demo-banner] .dk-detail { color: var(--dk-muted); font-weight: 400; }
[data-demo-banner] .dk-status { margin: 0 auto; white-space: nowrap; gap: 0; }
[data-demo-banner] .dk-badge, [data-demo-banner][data-dk-collapsed="true"] [data-dk-toggle] {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 650 11px/1 var(--dk-mono);
  letter-spacing: .07em;
  text-transform: uppercase;
}
[data-demo-banner] .dk-badge::before, [data-demo-banner][data-dk-collapsed="true"] [data-dk-toggle]::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dk-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--dk-accent) 15%, transparent);
  animation: dk-pulse 3.2s ease-in-out infinite;
}
@keyframes dk-pulse { 50% { box-shadow: 0 0 0 2px transparent; } }
[data-demo-banner] .dk-detail { white-space: pre; }
[data-demo-banner] .dk-actions { gap: 5px; margin-left: auto; border-radius: inherit; }
[data-demo-banner] [data-demo-reset] { border-color: var(--dk-edge); color: var(--dk-ink); }
[data-demo-banner] [data-demo-reset]::before { content: "↺"; font: 17px/1 system-ui; }
[data-demo-banner] [data-dk-try] {
  color: var(--dk-ink);
  background: color-mix(in srgb, var(--dk-accent) 14%, transparent);
  border-color: color-mix(in srgb, var(--dk-accent) 32%, transparent);
}
[data-demo-banner] [data-dk-try]::after {
  content: "";
  width: 5px;
  height: 5px;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-1px) rotate(45deg);
}
[data-demo-banner] [data-dk-try][aria-expanded="true"]::after { transform: translateY(1px) rotate(225deg); }
[data-demo-banner] [data-dk-toggle] { width: 32px; font: 18px/1 system-ui; }
[data-demo-banner] :is(button, a):hover, [data-demo-banner] [data-dk-try][aria-expanded="true"] {
  background: var(--dk-wash);
  background: color-mix(in srgb, var(--dk-accent) 20%, var(--dk-surface));
  color: var(--dk-ink);
}
[data-demo-banner] :is(button, a):focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dk-accent) 60%, var(--dk-ink));
  outline-offset: 1px;
}
[data-demo-banner] [data-dk-tips] {
  position: absolute;
  top: calc(100% + 8px);
  right: 12px;
  width: min(320px, 100% - 24px);
  max-height: min(60vh, 100dvh - 120px);
  overflow: auto;
  overscroll-behavior: contain;
  margin: 0;
  padding: 6px 16px 6px 38px;
  border: 1px solid var(--dk-edge);
  border-radius: 14px;
  background: var(--dk-surface);
  box-shadow: var(--dk-shadow);
  font: 500 13px/1.55 system-ui, sans-serif;
  overflow-wrap: anywhere;
  list-style: decimal-leading-zero;
}
[data-demo-banner][data-dk-position="floating"] [data-dk-tips] { top: auto; bottom: calc(100% + 8px); }
[data-demo-banner] li { padding: 10px 0 10px 5px; }
[data-demo-banner] li + li { border-top: 1px solid var(--dk-edge); }
[data-demo-banner] li::marker {
  font: 600 11px var(--dk-mono);
  color: color-mix(in srgb, var(--dk-accent) 60%, var(--dk-ink));
}
[data-demo-banner][data-dk-collapsed="true"] { left: auto; padding: 0; border-radius: 99px; }
[data-demo-banner][data-dk-collapsed="true"] [data-dk-toggle] {
  width: auto;
  padding: 0 13px;
  color: var(--dk-ink);
  border-radius: inherit;
}
[data-demo-banner] [hidden],
[data-demo-banner][data-dk-collapsed="true"] .dk-main,
[data-demo-banner][data-dk-collapsed="true"] .dk-actions > :not([data-dk-toggle]) { display: none; }
@media (max-width: 1050px) {
  [data-demo-banner]:has(.dk-brand, [data-dk-try], [data-dk-source]) .dk-detail { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
}
@media (max-width: 720px) {
  [data-demo-banner] { gap: 6px; padding: 5px 10px; flex-wrap: wrap; }
  [data-demo-banner] :is(button, a) { padding: 0 7px; }
  [data-demo-banner] .dk-main { gap: 10px; max-width: 100%; }
  [data-demo-banner] .dk-brand { padding-left: 10px; }
  [data-demo-banner] .dk-detail { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
  [data-demo-banner] .dk-name + .dk-tagline { display: none; }
  [data-demo-banner] .dk-brand + .dk-status { margin: 0 6px 0 auto; }
  [data-demo-banner] [data-demo-reset]::before { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  [data-demo-banner] :is(button, a) { transition: none; }
  [data-demo-banner] .dk-badge::before, [data-demo-banner][data-dk-collapsed="true"] [data-dk-toggle]::before { animation: none; }
}
`;

function installStyle(doc: Document): void {
  if (!doc.head?.append || doc.querySelector?.("[data-demo-banner-style]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-demo-banner-style", "");
  style.textContent = STYLE;
  doc.head.append(style);
}

export function mountDemoBanner({
  onReset,
  doc = document,
  appName,
  tagline,
  accent = "#38bdf8",
  tone = "dark",
  showcaseUrl = "https://showcase.orkhyd.com",
  repoUrl,
  tips,
  position = "top",
}: BannerOptions): HTMLElement {
  installStyle(doc);
  const root = doc.createElement("div");
  root.setAttribute("data-demo-banner", "");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Demo notice");
  root.setAttribute("data-dk-tone", tone);
  root.setAttribute("data-dk-position", position);
  root.style?.setProperty?.("--dk-accent", accent);

  function span(name: string, text = "") {
    const node = doc.createElement("span");
    node.setAttribute("class", `dk-${name}`);
    node.textContent = text;
    return node;
  }

  function link(name: string, label: string, url: string) {
    const anchor = doc.createElement("a");
    anchor.setAttribute(`data-dk-${name}`, "");
    anchor.setAttribute("href", url);
    anchor.setAttribute("rel", "noopener noreferrer");
    anchor.textContent = label;
    return anchor;
  }

  function button(attribute: string, label: string) {
    const control = doc.createElement("button");
    control.setAttribute(attribute, "");
    control.setAttribute("type", "button");
    control.textContent = label;
    return control;
  }

  const main = span("main");
  main.append(link("showcase", "← Showcase", showcaseUrl));
  if (appName || tagline) {
    const brand = span("brand");
    if (appName) brand.append(span("name", appName));
    if (tagline) brand.append(span("tagline", tagline));
    main.append(brand);
  }
  const status = span("status");
  status.setAttribute("title", BANNER_TEXT);
  const badge = span("badge", "Demo");
  status.append(badge, span("detail", BANNER_TEXT.slice(badge.textContent.length)));
  main.append(status);
  const actions = doc.createElement("div");
  actions.setAttribute("class", "dk-actions");
  root.append(main, actions);
  if (repoUrl) {
    const source = link("source", "Source ↗", repoUrl);
    source.setAttribute("target", "_blank");
    actions.append(source);
  }

  let closeTips: (() => void) | undefined;
  if (tips?.length) {
    const trigger = button("data-dk-try", "Try this");
    const panel = doc.createElement("ol");
    panel.setAttribute("data-dk-tips", "");
    panel.setAttribute("aria-label", "Things to try");
    for (const tip of tips) {
      const item = doc.createElement("li");
      item.textContent = tip;
      panel.append(item);
    }
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!trigger.contains(target) && !panel.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    function setOpen(open: boolean) {
      panel.hidden = !open;
      trigger.setAttribute("aria-expanded", String(open));
      if (open) {
        doc.addEventListener?.("click", outside, true);
        doc.addEventListener?.("keydown", onKeyDown, true);
      } else {
        doc.removeEventListener?.("click", outside, true);
        doc.removeEventListener?.("keydown", onKeyDown, true);
      }
    }
    closeTips = () => setOpen(false);
    closeTips();
    trigger.addEventListener("click", () => setOpen(panel.hidden === true));
    actions.append(trigger, panel);
  }
  const reset = button("data-demo-reset", "Reset");
  reset.setAttribute("aria-label", "Reset");
  reset.addEventListener("click", () => onReset());
  actions.append(reset);

  const toggle = button("data-dk-toggle", "−");
  function setCollapsed(collapsed: boolean) {
    root.setAttribute("data-dk-collapsed", String(collapsed));
    toggle.setAttribute("aria-expanded", String(!collapsed));
    const label = collapsed ? "Show demo banner" : "Collapse demo banner";
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("title", label);
    toggle.textContent = collapsed ? "Demo" : "−";
  }
  setCollapsed(false);
  toggle.addEventListener("click", () => {
    closeTips?.();
    setCollapsed(root.getAttribute("data-dk-collapsed") !== "true");
  });
  actions.append(toggle);
  doc.body.prepend(root);
  return root;
}
