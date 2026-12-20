// Screen-space label placement for the HTML map markers.
//
// MapLibre's own collision detection covers symbol layers only; village and facility names are HTML so they stay
// keyboard-focusable. Each label tries a few positions around its marker, in order, and takes the first that
// overlaps no marker, road tag or already-placed label and stays inside the map. A label with no free position is
// hidden; the place keeps its marker, tooltip and accessible name.

export type Placement = "below" | "right" | "left" | "above" | "none";
export const PLACEMENTS: Exclude<Placement, "none">[] = ["below", "right", "left", "above"];

export interface Box { left: number; top: number; right: number; bottom: number }

export function overlaps(a: Box, b: Box, pad = 1): boolean {
  return a.left < b.right + pad && b.left < a.right + pad && a.top < b.bottom + pad && b.top < a.bottom + pad;
}

export function inside(a: Box, frame: Box): boolean {
  return a.left >= frame.left && a.right <= frame.right && a.top >= frame.top && a.bottom <= frame.bottom;
}

/** The first placement whose box is inside the frame and clear of every obstacle; "none" if there is none. */
export function choose(candidates: [Exclude<Placement, "none">, Box][], obstacles: Box[], frame: Box): Placement {
  for (const [place, box] of candidates) {
    if (inside(box, frame) && !obstacles.some((o) => overlaps(box, o))) return place;
  }
  return "none";
}

const toBox = (r: DOMRect): Box => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

/** Place every `.sc-label` inside `root`, most important first (`data-priority`, higher first). */
export function declutter(root: HTMLElement) {
  const frame = toBox(root.getBoundingClientRect());
  const labels = [...root.querySelectorAll<HTMLElement>(".sc-label")];
  labels.sort((a, b) => Number(b.dataset.priority ?? 0) - Number(a.dataset.priority ?? 0));
  // Marker bodies (their own box, which excludes the absolutely positioned label) and road tags.
  const fixed = [...root.querySelectorAll<HTMLElement>(".sc-marker, .sc-tag")].map((el) => ({ el, box: toBox(el.getBoundingClientRect()) }));
  const placed: Box[] = [];
  for (const label of labels) {
    const own = label.parentElement;
    const obstacles = [...fixed.filter((f) => f.el !== own).map((f) => f.box), ...placed];
    const candidates: [Exclude<Placement, "none">, Box][] = PLACEMENTS.map((p) => {
      label.dataset.place = p;
      return [p, toBox(label.getBoundingClientRect())];
    });
    const place = choose(candidates, obstacles, frame);
    label.dataset.place = place;
    if (place !== "none") placed.push(candidates.find(([p]) => p === place)![1]);
  }
}
