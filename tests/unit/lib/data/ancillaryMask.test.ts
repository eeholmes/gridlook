import { describe, expect, it } from "vitest";

import {
  applyFlagMaskInPlace,
  buildFlagSelection,
  getAncillaryVariableNames,
  getMaskedFlagValues,
} from "@/lib/data/ancillaryMask.ts";

const KEY = {
  flagValues: "flag_values",
  flagMeanings: "flag_meanings",
  ancillary: "ancillary_variables",
} as const;

const wetFlag = { [KEY.flagValues]: [0, 1], [KEY.flagMeanings]: "dry wet" };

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

describe("getAncillaryVariableNames", () => {
  it("splits the attribute on whitespace", () => {
    expect(
      getAncillaryVariableNames({ [KEY.ancillary]: "wet_nodes  other" })
    ).toEqual(["wet_nodes", "other"]);
  });

  it("returns nothing when the attribute is absent", () => {
    expect(getAncillaryVariableNames({})).toEqual([]);
    expect(getAncillaryVariableNames(undefined)).toEqual([]);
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
