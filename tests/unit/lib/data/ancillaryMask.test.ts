import { describe, expect, it } from "vitest";

import {
  applyFlagMaskInPlace,
  buildFlagSelection,
  findFlagMask,
  getMaskedFlagValues,
} from "@/lib/data/ancillaryMask.ts";
import type { TSources } from "@/lib/types/GlobeTypes.ts";

const KEY = {
  flagValues: "flag_values",
  flagMeanings: "flag_meanings",
  ancillary: "ancillary_variables",
  wetNodes: "wet_nodes",
} as const;

const wetFlag = { [KEY.flagValues]: [0, 1], [KEY.flagMeanings]: "dry wet" };

function sourcesWith(attrs: Record<string, unknown>) {
  return {
    levels: [{ datasources: { [KEY.wetNodes]: { attrs } } }],
  } as unknown as TSources;
}

describe("getMaskedFlagValues", () => {
  it("picks the flag values whose meaning is dry or land", () => {
    expect(getMaskedFlagValues(wetFlag)).toEqual([0]);
    expect(
      getMaskedFlagValues({
        [KEY.flagValues]: [0, 1, 2],
        [KEY.flagMeanings]: "wet land dry",
      })
    ).toEqual([1, 2]);
  });

  it("returns nothing without flag_meanings", () => {
    expect(getMaskedFlagValues({ [KEY.flagValues]: [0, 1] })).toEqual([]);
    expect(getMaskedFlagValues(undefined)).toEqual([]);
  });
});

describe("findFlagMask", () => {
  it("finds a status flag named in ancillary_variables", () => {
    expect(
      findFlagMask({ [KEY.ancillary]: KEY.wetNodes }, sourcesWith(wetFlag))
    ).toEqual({ flagVariable: "wet_nodes", maskedValues: [0] });
  });

  it("ignores variables that are missing or not dry/land flags", () => {
    expect(
      findFlagMask({ [KEY.ancillary]: "other" }, sourcesWith(wetFlag))
    ).toBeUndefined();
    expect(
      findFlagMask({ [KEY.ancillary]: KEY.wetNodes }, sourcesWith({}))
    ).toBeUndefined();
    expect(findFlagMask({}, sourcesWith(wetFlag))).toBeUndefined();
  });
});

describe("buildFlagSelection", () => {
  it("matches flag dimensions to the data selection by name", () => {
    expect(
      buildFlagSelection(
        ["time", "step", "siglay", "node"],
        [3, 5, 0, null],
        ["time", "step", "node"]
      )
    ).toEqual([3, 5, null]);
  });

  it("gives up when a flag dimension is not in the data", () => {
    expect(
      buildFlagSelection(["time", "node"], [0, null], ["nele"])
    ).toBeUndefined();
  });
});

describe("applyFlagMaskInPlace", () => {
  it("sets masked locations to NaN", () => {
    const data = new Float32Array([1, 2, 3, 4]);
    expect(applyFlagMaskInPlace(data, Int32Array.of(1, 0, 1, 0), [0])).toBe(
      true
    );
    expect(Array.from(data)).toEqual([1, NaN, 3, NaN]);
  });

  it("leaves data alone when lengths differ", () => {
    const data = new Float32Array([1, 2]);
    expect(applyFlagMaskInPlace(data, Int32Array.of(0), [0])).toBe(false);
    expect(Array.from(data)).toEqual([1, 2]);
  });
});
