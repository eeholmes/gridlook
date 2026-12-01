import type * as zarr from "zarrita";

// CF status flags: a data variable lists flag variables in `ancillary_variables`, and a flag
// variable describes its values with `flag_values` / `flag_meanings`. Wetting-and-drying models
// (FVCOM, for one) write numbers at dry and land nodes, so those meanings hide the value.
const MASKING_MEANINGS = new Set(["dry", "land"]);

/** Flag values whose meaning says the data at that location is not valid. */
export function getMaskedFlagValues(attrs?: zarr.Attributes): number[] {
  const meanings = attrs?.flag_meanings;
  if (typeof meanings !== "string") {
    return [];
  }
  const flagValues = attrs?.flag_values;
  const values =
    Array.isArray(flagValues) || ArrayBuffer.isView(flagValues)
      ? Array.from(flagValues as ArrayLike<unknown>, Number)
      : [];
  return meanings
    .split(/\s+/)
    .map((meaning, i) => (MASKING_MEANINGS.has(meaning) ? values[i] : NaN))
    .filter((value) => Number.isFinite(value));
}

/** Names listed in a variable's `ancillary_variables` attribute. */
export function getAncillaryVariableNames(attrs?: zarr.Attributes): string[] {
  return typeof attrs?.ancillary_variables === "string"
    ? attrs.ancillary_variables.split(/\s+/).filter(Boolean)
    : [];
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

/** Sets data to NaN wherever the flag holds a masked value; skipped when the lengths differ. */
export function applyFlagMaskInPlace(
  data: Float32Array<ArrayBufferLike>,
  flags: ArrayLike<unknown>,
  maskedValues: number[]
) {
  if (flags.length !== data.length) {
    return;
  }
  for (let i = 0; i < data.length; i++) {
    if (maskedValues.includes(Number(flags[i]))) {
      data[i] = NaN;
    }
  }
}
