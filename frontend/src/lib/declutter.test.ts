import { describe, expect, it } from "vitest";
import { choose, overlaps, type Box } from "./declutter";

const box = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });
const frame = box(0, 0, 500, 300);

describe("map label placement", () => {
  it("detects overlap with a small margin", () => {
    expect(overlaps(box(0, 0, 10, 10), box(10.5, 0, 10, 10))).toBe(true);
    expect(overlaps(box(0, 0, 10, 10), box(12, 0, 10, 10))).toBe(false);
  });

  it("takes the first free position, in order", () => {
    const below = box(100, 120, 80, 14);
    const right = box(120, 100, 80, 14);
    const left = box(0, 100, 80, 14);
    const tag = box(110, 118, 30, 14); // a road tag sits where the label would go below the marker
    expect(choose([["below", below], ["right", right], ["left", left]], [], frame)).toBe("below");
    expect(choose([["below", below], ["right", right], ["left", left]], [tag], frame)).toBe("right");
    expect(choose([["below", below], ["right", right], ["left", left]], [tag, box(190, 100, 20, 14)], frame)).toBe("left");
  });

  it("never places a label outside the map, and hides it when nothing fits", () => {
    const offRight = box(460, 100, 80, 14);
    expect(choose([["right", offRight]], [], frame)).toBe("none");
    const blocked = box(100, 120, 80, 14);
    expect(choose([["below", blocked]], [box(90, 110, 120, 40)], frame)).toBe("none");
  });
});
