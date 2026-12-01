import * as zarr from "zarrita";

import { currentLevel } from "./levels.ts";

import { verticalCoordinateScore } from "@/lib/data/dimensionData.ts";
import { isTimeCoordinate } from "@/lib/data/timeHandling.ts";
import { VALUE_TRANSFORMS } from "@/lib/data/valueTransform.ts";
import {
  castDataVarToFloat32,
  decodeVariableDataAndGetBounds,
  getFillValue,
  getMissingValue,
} from "@/lib/data/variableDecoding.ts";
import {
  getVariableGroup,
  type TStreamlineLevelInfo,
  type TVectorVariablePair,
} from "@/lib/data/vectorField.ts";
import { resolveVectorMagnitude } from "@/lib/data/vectorMagnitude.ts";
import { ZarrDataManager } from "@/lib/data/ZarrDataManager.ts";
import { getGridVariableData } from "@/lib/grids/gridDataWorkerClient.ts";
import type { TSourceLevel, TSources } from "@/lib/types/GlobeTypes.ts";

type TDataVar = zarr.Array<zarr.DataType, zarr.AsyncReadable>;

type TOptions = {
  pair: TVectorVariablePair;
  datasources: TSources;
  getDataVar: (
    varname: string,
    datasources: TSources
  ) => Promise<TDataVar | undefined>;
  currentDimensionNames: string[];
  currentIndices: (number | null | zarr.Slice)[];
  spatialDimensionNames: string[];
  expectedDataLength: number;
  selectedLevelIndex?: number;
};

type TCoordinateInfo = TStreamlineLevelInfo & {
  attrs: zarr.Attributes;
};

type TCoordinateValue = number | bigint | string;

type TCoordinateChunk = {
  data: ArrayLike<TCoordinateValue> | Iterable<TCoordinateValue>;
  shape: number[];
  stride: number[];
};

// Profiles read from a multi-dimensional vertical coordinate, such as FVCOM's
// siglay(siglay, node), to find one without fill values.
const LEVEL_PROBE_COLUMNS = 64;

type TLevelDimension = {
  dimensionIndex: number;
  info: TCoordinateInfo;
};

// Keyed by the level read, since a level switch keeps the same TSources.
const coordinateInfoCache = new WeakMap<
  TSourceLevel,
  Map<string, Promise<TCoordinateInfo>>
>();

function fallbackCoordinateInfo(
  dimensionName: string,
  size: number
): TCoordinateInfo {
  return {
    dimensionName,
    values: Array.from({ length: size }, (_, index) => index),
    attrs: {},
  };
}

/**
 * Level labels from a coordinate read along its level axis: the first
 * profile whose values are all valid, or undefined when there is none.
 */
export function levelCoordinateValues(
  chunk: TCoordinateChunk,
  levelAxis: number,
  size: number,
  isMissing: (value: number) => boolean
): TCoordinateValue[] | undefined {
  if (levelAxis < 0 || chunk.shape[levelAxis] !== size || size === 0) {
    return undefined;
  }
  const data = Array.from(chunk.data as ArrayLike<TCoordinateValue>);
  const levelStride = chunk.stride[levelAxis];
  for (let start = 0; start < data.length; start++) {
    if (Math.floor(start / levelStride) % size !== 0) {
      continue;
    }
    const values = Array.from(
      { length: size },
      (_, index) => data[start + index * levelStride]
    );
    if (
      values.every(
        (value) =>
          typeof value !== "number" ||
          (Number.isFinite(value) && !isMissing(value))
      )
    ) {
      return values;
    }
  }
  return undefined;
}

function coordinateMissingTest(coordinate: TDataVar) {
  const sentinels = [getFillValue(coordinate), getMissingValue(coordinate)]
    .filter(Number.isFinite)
    .map(Math.fround);
  const validMin = Number(coordinate.attrs.valid_min ?? -Infinity);
  const validMax = Number(coordinate.attrs.valid_max ?? Infinity);
  return (value: number) =>
    sentinels.includes(Math.fround(value)) ||
    value < validMin ||
    value > validMax;
}

function coordinateLevelAxis(coordinate: TDataVar, dimensionName: string) {
  if (coordinate.shape.length === 1) {
    return 0;
  }
  const dimensionNames = (coordinate.dimensionNames ??
    coordinate.attrs._ARRAY_DIMENSIONS) as string[] | undefined;
  return dimensionNames?.indexOf(dimensionName) ?? -1;
}

async function readLevelValues(
  coordinate: TDataVar,
  dimensionName: string,
  size: number
) {
  const levelAxis = coordinateLevelAxis(coordinate, dimensionName);
  const selection = coordinate.shape.map((length, axis) =>
    axis === levelAxis
      ? null
      : zarr.slice(0, Math.min(length, LEVEL_PROBE_COLUMNS))
  );
  const chunk = (await ZarrDataManager.getVariableDataFromArray(
    coordinate,
    selection
  )) as TCoordinateChunk;
  return levelCoordinateValues(
    chunk,
    levelAxis,
    size,
    coordinateMissingTest(coordinate)
  );
}

// TODO: Consolidate coordinate loading and caching with dimensionData.ts
// so scalar controls and streamline level selection use the same metadata.
async function loadCoordinateInfo(
  datasources: TSources,
  variable: string,
  dimensionName: string,
  size: number
) {
  const level = currentLevel(datasources);
  let datasetCache = coordinateInfoCache.get(level);
  if (!datasetCache) {
    datasetCache = new Map();
    coordinateInfoCache.set(level, datasetCache);
  }
  const key = `${variable}\u0000${dimensionName}`;
  const cached = datasetCache.get(key);
  if (cached) {
    return cached;
  }
  const pending = (async () => {
    try {
      const source = ZarrDataManager.getDatasetSource(datasources, variable);
      const path = ZarrDataManager.resolveVariablePath(variable, dimensionName);
      const coordinate = await ZarrDataManager.getVariableInfo(
        source,
        path,
        datasources.zarr_format
      );
      const values = await readLevelValues(coordinate, dimensionName, size);
      const attrs = coordinate.attrs;
      if (!values) {
        // Keep the attributes, which identify the axis as vertical, but
        // label levels by index rather than by unusable values.
        return { ...fallbackCoordinateInfo(dimensionName, size), attrs };
      }
      return {
        dimensionName,
        values,
        units: attrs.units as string | undefined,
        longName: (attrs.long_name ?? attrs.standard_name) as
          string | undefined,
        attrs,
      };
    } catch {
      return fallbackCoordinateInfo(dimensionName, size);
    }
  })();
  datasetCache.set(key, pending);
  return pending;
}

async function findLevelDimension(
  options: TOptions,
  dimensionNames: string[],
  shape: number[]
): Promise<TLevelDimension | undefined> {
  const candidates = await Promise.all(
    dimensionNames.map(async (dimensionName, dimensionIndex) => {
      if (
        options.spatialDimensionNames.includes(dimensionName) ||
        isTimeCoordinate(dimensionName, {})
      ) {
        return undefined;
      }
      const info = await loadCoordinateInfo(
        options.datasources,
        options.pair.u,
        dimensionName,
        shape[dimensionIndex]
      );
      return isTimeCoordinate(dimensionName, info.attrs)
        ? undefined
        : { dimensionIndex, info };
    })
  );
  const remaining = candidates.filter(
    (candidate): candidate is TLevelDimension => candidate !== undefined
  );
  // Only recognised vertical axes get an independent Level selector. Other
  // dimensions, including forecast lead time, follow the scalar selection.
  return remaining
    .map((candidate) => ({
      candidate,
      score: verticalCoordinateScore(
        candidate.info.dimensionName,
        candidate.info.attrs
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)[0]?.candidate;
}

function componentSelection(
  dimensionNames: string[],
  currentDimensionNames: string[],
  currentIndices: (number | null | zarr.Slice)[],
  spatialDimensionNames: string[],
  levelDimension?: TLevelDimension,
  selectedLevelIndex = 0
) {
  return dimensionNames.map((dimensionName, dimensionIndex) => {
    if (spatialDimensionNames.includes(dimensionName)) {
      return null;
    }
    if (dimensionIndex === levelDimension?.dimensionIndex) {
      return Math.min(
        Math.max(0, Math.trunc(selectedLevelIndex)),
        levelDimension.info.values.length - 1
      );
    }
    const selectedIndex = currentDimensionNames.indexOf(dimensionName);
    const selectedValue = currentIndices[selectedIndex];
    return typeof selectedValue === "number" ? selectedValue : 0;
  });
}

function componentsAreCompatible(
  uVariable: TDataVar,
  vVariable: TDataVar,
  uDimensions: string[],
  vDimensions: string[]
) {
  return (
    uDimensions.length === vDimensions.length &&
    uDimensions.every((name, index) => name === vDimensions[index]) &&
    uVariable.shape.length === vVariable.shape.length &&
    uVariable.shape.every((size, index) => size === vVariable.shape[index])
  );
}

function loadComponentValues(
  options: TOptions,
  selection: (number | null | zarr.Slice)[]
) {
  const { pair, datasources } = options;
  return Promise.all([
    getGridVariableData({
      source: ZarrDataManager.getDatasetSource(datasources, pair.u),
      variable: pair.u,
      format: datasources.zarr_format,
      selection,
    }),
    getGridVariableData({
      source: ZarrDataManager.getDatasetSource(datasources, pair.v),
      variable: pair.v,
      format: datasources.zarr_format,
      selection,
    }),
  ]);
}

function magnitudeAlreadyExists(
  datasources: TSources,
  pair: TVectorVariablePair,
  standardName: string
) {
  const group = getVariableGroup(pair.u);
  return Object.entries(currentLevel(datasources).datasources).some(
    ([name, source]) =>
      getVariableGroup(name) === group &&
      source.attrs?.standard_name === standardName
  );
}

/** Load and decode two compatible vector components for the current slice. */
// eslint-disable-next-line max-lines-per-function
export async function loadVectorComponents(options: TOptions) {
  const { pair, datasources, getDataVar } = options;
  const [uVariable, vVariable, uDimensions, vDimensions] = await Promise.all([
    getDataVar(pair.u, datasources),
    getDataVar(pair.v, datasources),
    ZarrDataManager.getDimensionNames(datasources, pair.u),
    ZarrDataManager.getDimensionNames(datasources, pair.v),
  ]);
  if (!uVariable || !vVariable) {
    return undefined;
  }
  if (
    !componentsAreCompatible(uVariable, vVariable, uDimensions, vDimensions)
  ) {
    return {
      incompatibility:
        "The selected U and V variables have different dimensions or sizes. Choose matching components.",
    };
  }
  const levelDimension = await findLevelDimension(
    options,
    uDimensions,
    uVariable.shape
  );
  const selection = componentSelection(
    uDimensions,
    options.currentDimensionNames,
    options.currentIndices,
    options.spatialDimensionNames,
    levelDimension,
    options.selectedLevelIndex
  );
  const [uValues, vValues] = await loadComponentValues(options, selection);
  const uData = castDataVarToFloat32(uValues);
  const vData = castDataVarToFloat32(vValues);
  // Streamlines integrate signed components, so they stay linear whatever
  // transform is selected for the scalar field.
  decodeVariableDataAndGetBounds(
    uVariable,
    uData,
    undefined,
    undefined,
    VALUE_TRANSFORMS.LINEAR
  );
  decodeVariableDataAndGetBounds(
    vVariable,
    vData,
    undefined,
    undefined,
    VALUE_TRANSFORMS.LINEAR
  );
  if (
    uData.length !== options.expectedDataLength ||
    vData.length !== options.expectedDataLength
  ) {
    return {
      incompatibility:
        "The selected U and V variables do not match the displayed grid. Choose components on the same grid.",
    };
  }
  const levelInfo = levelDimension
    ? {
        dimensionName: levelDimension.info.dimensionName,
        values: levelDimension.info.values,
        units: levelDimension.info.units,
        longName: levelDimension.info.longName,
      }
    : undefined;
  const resolvedMagnitude = resolveVectorMagnitude(
    uVariable.attrs,
    vVariable.attrs
  );
  const magnitudeExists = resolvedMagnitude?.standardName
    ? magnitudeAlreadyExists(datasources, pair, resolvedMagnitude.standardName)
    : false;
  const canDeriveMagnitude = Boolean(resolvedMagnitude && !magnitudeExists);
  return {
    uData,
    vData,
    levelInfo,
    magnitudeInfo: resolvedMagnitude,
    canDeriveMagnitude,
  };
}
