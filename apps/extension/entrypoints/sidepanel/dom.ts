export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export function box<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string | null)[]
): HTMLElementTagNameMap[K] {
  const node = el(tag, "", className);
  node.append(...children.filter((child): child is Node | string => child !== null));
  return node;
}

export function field(
  labelText: string,
  input: HTMLInputElement | HTMLTextAreaElement,
): HTMLLabelElement {
  return box("label", "field", el("span", labelText), input);
}

export function checkbox(labelText: string, input: HTMLInputElement): HTMLLabelElement {
  input.type = "checkbox";
  return box("label", "check", input, el("span", labelText));
}

export function icon(path: string, size = 14): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(ns, "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

export const TICK = "m2 7.5 3.4 3.4L12 3.5";

const SLEEVES = [
  ["#c9502f", "#f3c9a4"],
  ["#2d6a78", "#bfe3dc"],
  ["#7a5a9e", "#e4cdf0"],
  ["#b98a1f", "#fff0bf"],
  ["#3c6e47", "#cfe9b9"],
  ["#4a5fa5", "#d3dcf7"],
] as const;

function blankSleeve(seed: string): SVGSVGElement {
  let hash = 7;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const [paper, ink] = SLEEVES[hash % SLEEVES.length] ?? SLEEVES[0];
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  const shape = (name: string, attributes: Record<string, string | number>) => {
    const node = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    svg.append(node);
  };
  shape("rect", { width: 100, height: 100, fill: paper });
  const cx = 30 + ((hash >>> 4) % 41);
  const cy = 30 + ((hash >>> 9) % 41);
  for (const radius of [34, 25, 16]) {
    shape("circle", { cx, cy, r: radius, fill: "none", stroke: ink, "stroke-width": 3 });
  }
  shape("circle", { cx, cy, r: 6, fill: ink });
  return svg;
}

const covers = new Map<string, HTMLElement>();

export function cover(
  slot: string,
  album: { title: string; artist: string; coverUrl: string | null },
): HTMLElement {
  const cacheKey = `${slot}|${album.coverUrl ?? ""}|${album.artist}|${album.title}`;
  const known = covers.get(cacheKey);
  if (known) return known;
  const frame = el("span", "", "cover");
  const blank = () => frame.replaceChildren(blankSleeve(`${album.artist}${album.title}`));
  let source: URL | null = null;
  try {
    source = album.coverUrl ? new URL(album.coverUrl, location.href) : null;
  } catch {}
  if (source && (source.protocol === "https:" || source.origin === location.origin)) {
    const img = el("img");
    img.src = source.href;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.onerror = blank;
    frame.append(img);
  } else blank();
  covers.set(cacheKey, frame);
  return frame;
}

function isTextEntry(node: Element | null): node is HTMLInputElement | HTMLTextAreaElement {
  return (
    node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement && ["text", "search", "url", "password"].includes(node.type))
  );
}

export function keepFocus(root: HTMLElement, render: () => void): void {
  const active = document.activeElement;
  const id = active instanceof HTMLElement && root.contains(active) ? active.dataset.focus : null;
  const caret = isTextEntry(active) ? [active.selectionStart, active.selectionEnd] : null;
  render();
  if (!id) return;
  const next = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(id)}"]`);
  next?.focus({ preventScroll: true });
  if (caret && next && isTextEntry(next))
    next.setSelectionRange(caret[0] ?? null, caret[1] ?? null);
}
