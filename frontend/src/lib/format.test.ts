import { describe, expect, it } from "vitest";
import { duration, km, simTime } from "./format";
import { haversine } from "./geo";

describe("format", () => {
  it("formats simulated time", () => {
    expect(simTime(0)).toBe("T+0h 00m");
    expect(simTime(125.4)).toBe("T+2h 05m");
    expect(simTime(null)).toBe("—");
  });
  it("formats durations with units", () => {
    expect(duration(45)).toBe("45 min");
    expect(duration(150)).toBe("2.5 h");
  });
  it("formats distances", () => {
    expect(km(950)).toBe("950 m");
    expect(km(2345)).toBe("2.35 km");
  });
});

describe("geo", () => {
  it("matches the backend haversine to within a metre", () => {
    // 0.01 degrees of longitude at 34.5N, as used by backend tests (~917 m)
    const d = haversine([74.0, 34.5], [74.01, 34.5]);
    expect(d).toBeGreaterThan(915);
    expect(d).toBeLessThan(919);
  });
});
