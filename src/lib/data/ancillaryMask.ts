import type * as zarr from "zarrita";

import type { TDataSource, TSources } from "@/lib/types/GlobeTypes.ts";

// CF status flags: a data variable lists flag variables in `ancillary_variables`, and a flag
// variable describes its values with `flag_values` / `flag_meanings`. Wetting-and-drying models
// (FVCOM, for one) write numbers at dry and land nodes, so those meanings hide the value.
const MASKING_MEANINGS = new Set(["dry", "land"]);

export type TFlagMask = {
  flagVariable: string;
  maskedValues: number[];
};

function toList(value: unknown): unknown[] {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return Array.from(value as ArrayLike<unknown>);
  }
  return [];
}

/** Flag values whose meaning says the data at that location is not valid. */
export function getMaskedFlagValues(attrs?: zarr.Attributes): number[] {
  const meanings = attrs?.flag_meanings;
  if (typeof meanings !== "string") {
    return [];
  }
  const values = toList(attrs?.flag_values).map(Number);
  return meanings
    .split(/\s+/)
    .map((meaning, i) => (MASKING_MEANINGS.has(meaning) ? values[i] : NaN))
    .filter((value) => Number.isFinite(value));
}

/** The first `ancillary_variables` entry that is a status flag with a dry/land meaning. */
export function findFlagMask(
  attrs: zarr.Attributes | undefined,
  datasources: TSources
): TFlagMask | undefined {
  const names =
    typeof attrs?.ancillary_variables === "string"
      ? attrs.ancillary_variables.split(/\s+/).filter(Boolean)
      : [];
  for (const flagVariable of names) {
    const source = datasources.levels[0]?.datasources[flagVariable] as
      TDataSource | undefined;
    const maskedValues = getMaskedFlagValues(source?.attrs);
    if (maskedValues.length > 0) {
      return { flagVariable, maskedValues };
    }
  }
  return undefined;
}

/**
 * Selection of the flag variable that matches the data selection: each flag dimension takes the
 * index chosen for the same-named data dimension. `undefined` when a flag dimension has no
 * counterpart in the data, so the two cannot be aligned.
 */
export function buildFlagSelection(
  dataDimensionNames: string[],
  dataSelection: (number | zarr.Slice | null)[],
  flagDimensionNames: string[]
): (number | zarr.Slice | null)[] | undefined {
  const selection: (number | zarr.Slice | null)[] = [];
  for (const name of flagDimensionNames) {
    const i = dataDimensionNames.indexOf(name);
    if (i < 0) {
      return undefined;
    }
    selection.push(dataSelection[i]);
  }
  return selection;
}

/** Sets data to NaN wherever the flag holds a masked value. False when the lengths differ. */
export function applyFlagMaskInPlace(
  data: Float32Array<ArrayBufferLike>,
  flags: ArrayLike<unknown>,
  maskedValues: number[]
): boolean {
  if (flags.length !== data.length) {
    return false;
  }
  for (let i = 0; i < data.length; i++) {
    if (maskedValues.includes(Number(flags[i]))) {
      data[i] = NaN;
    }
  }
  return true;
}
