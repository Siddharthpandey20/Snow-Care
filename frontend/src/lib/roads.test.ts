import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { landmarks, nearestPlace, roadChoices, roadsNear } from "./roads";
import type { Scenario } from "./types";

const mapped = JSON.parse(readFileSync(resolve(__dirname, "../../../backend/src/snowcare/data/scenarios/kupwara-mapped.json"), "utf8")) as Scenario;
const schematic = JSON.parse(readFileSync(resolve(__dirname, "../../../backend/src/snowcare/data/scenarios/kupwara-1m.json"), "utf8")) as Scenario;

describe("road choices for a field worker", () => {
  it("uses only recognisable places as landmarks, never junction numbers", () => {
    const names = landmarks(mapped).map((n) => n.name);
    expect(names.length).toBeGreaterThan(5);
    expect(names.some((n) => /^Junction\b/.test(n))).toBe(false);
  });

  it("labels every unnamed or ambiguous mapped road with its nearest place and groups the large network by place", () => {
    const choices = roadChoices(mapped);
    expect(choices).toHaveLength(mapped.segments.length);
    for (const c of choices) {
      if (/^Unnamed\b/.test(c.name)) expect(c.near).toBeTruthy();
      expect(c.group).toBeTruthy();
    }
    // Grouped in order, so each place's roads are together.
    const groups = choices.map((c) => c.group);
    expect(groups).toEqual([...groups].sort((a, b) => (a ?? "").localeCompare(b ?? "")));
  });

  it("keeps a small named network as a flat list without added places", () => {
    const choices = roadChoices(schematic);
    expect(choices.every((c) => c.group === null)).toBe(true);
    expect(choices.map((c) => c.id)).toEqual(schematic.segments.map((s) => s.id));
  });

  it("finds the roads nearest a position, closest first", () => {
    const seg = mapped.segments[10];
    const at = seg.geometry[Math.floor(seg.geometry.length / 2)];
    const near = roadsNear(at, mapped, 5);
    expect(near[0].segment.id).toBe(seg.id);
    expect(near[0].m).toBeLessThan(1);
    expect(near.map((x) => x.m)).toEqual([...near.map((x) => x.m)].sort((a, b) => a - b));
  });

  it("measures the nearest place in metres", () => {
    const p = nearestPlace(mapped.segments[0], landmarks(mapped));
    expect(p).not.toBeNull();
    expect(p!.m).toBeGreaterThanOrEqual(0);
  });
});
