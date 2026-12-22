import { HALF_STAR_SCORES, type HalfStarScore, isHalfStarScore } from "@records-recap/shared";
import { SCORE_WORDS } from "../../src/lib/queue";
import { box, el } from "./dom";

export function scoreText(score: HalfStarScore): string {
  return (score / 2).toFixed(1);
}

export function ratingBar(
  start: HalfStarScore | null,
  onChange: (score: HalfStarScore) => void,
): HTMLElement {
  let score = start;
  const number = el("b");
  const word = el("span");
  const slider = el("div", "", "ten");
  slider.tabIndex = 0;
  slider.dataset.focus = "rating";
  slider.setAttribute("role", "slider");
  slider.setAttribute("aria-label", "Rating in stars");
  slider.setAttribute("aria-valuemin", "0.5");
  slider.setAttribute("aria-valuemax", "5");
  const segments = HALF_STAR_SCORES.map((value) => {
    const segment = el("span", value % 2 ? "" : String(value / 2));
    slider.append(segment);
    return segment;
  });

  const paint = () => {
    number.textContent = score ? scoreText(score) : "–";
    number.classList.toggle("unset", score === null);
    word.textContent = score ? SCORE_WORDS[score] : "Tap or slide to rate";
    segments.forEach((segment, index) => {
      segment.classList.toggle("on", score !== null && index < score);
    });
    slider.setAttribute("aria-valuenow", score ? String(score / 2) : "0.5");
    slider.setAttribute(
      "aria-valuetext",
      score ? `${scoreText(score)} stars, ${SCORE_WORDS[score]}` : "Not rated yet",
    );
  };
  const set = (value: number) => {
    const next = Math.min(10, Math.max(1, value));
    if (!isHalfStarScore(next) || next === score) return;
    score = next;
    paint();
    onChange(next);
  };
  const fromPointer = (event: PointerEvent) => {
    const bounds = slider.getBoundingClientRect();
    set(Math.ceil(((event.clientX - bounds.left) / bounds.width) * 10));
  };

  slider.onpointerdown = (event) => {
    if (event.button !== 0) return;
    slider.setPointerCapture(event.pointerId);
    fromPointer(event);
  };
  slider.onpointermove = (event) => {
    if (slider.hasPointerCapture(event.pointerId)) fromPointer(event);
  };
  slider.onkeydown = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const current = score ?? 0;
    const moves: Record<string, number> = {
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      Home: 1,
      End: 10,
      "0": 10,
    };
    const target = /^[1-9]$/.test(event.key) ? Number(event.key) : moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    set(target);
  };
  paint();
  return box("div", "rate", box("div", "num", number, word), slider);
}
