import { describe, expect, it } from "vitest";
import { calibrateKm } from "../scripts/lib/calibrate-km.mjs";

describe("spec 0004: booklet km calibration (calibrateKm)", () => {
  it("AC-20: rescales each hop linearly to its booklet km and keeps vertices monotonic", () => {
    const raw = [0, 2.5, 5, 10, 12.5, 15];
    const anchors = [
      { index: 0, km: 0 },
      { index: 2, km: 6 },
      { index: 5, km: 18 },
    ];
    expect(calibrateKm(raw, anchors)).toEqual([0, 3, 6, 12, 15, 18]);
  });

  it("AC-20: keeps a zero-delta ferry hop flat without dropping below or exceeding its endpoints", () => {
    const raw = [0, 5, 10, 10.5, 11, 16];
    const anchors = [
      { index: 0, km: 0 },
      { index: 2, km: 12 },
      { index: 4, km: 12 },
      { index: 5, km: 18 },
    ];
    expect(calibrateKm(raw, anchors)).toEqual([0, 6, 12, 12, 12, 18]);
  });

  it("AC-20: clamps vertices before the first anchor to >= 0 and continues 1:1 after the last anchor", () => {
    const raw = [0, 0.3, 1, 6, 6.4];
    const anchors = [
      { index: 2, km: 0 },
      { index: 3, km: 7 },
    ];
    const out = calibrateKm(raw, anchors);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(0);
    expect(out[2]).toBe(0);
    expect(out[3]).toBe(7);
    expect(out[4]).toBeCloseTo(7.4, 6);
  });

  it("AC-20: rejects fewer than two anchors or out-of-order anchors", () => {
    expect(() => calibrateKm([0, 1], [{ index: 0, km: 0 }])).toThrow(/at least two/);
    expect(() =>
      calibrateKm(
        [0, 1, 2],
        [
          { index: 2, km: 0 },
          { index: 1, km: 5 },
        ],
      ),
    ).toThrow(/precedes/);
    expect(() =>
      calibrateKm(
        [0, 1, 2],
        [
          { index: 0, km: 5 },
          { index: 2, km: 4 },
        ],
      ),
    ).toThrow(/precedes/);
  });
});
