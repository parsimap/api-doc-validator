import { primitiveType, stableStringify } from './util.js';
import { arrayItemPath, joinPath } from './path-model.js';
import type { OptionalJsonValue, ResponseComparison } from './types.js';

interface SnapshotState {
  types: Map<string, Set<string>>;
  arrayLengths: Map<string, number[]>;
  scalarValues: Map<string, OptionalJsonValue[]>;
}

function collect(
  value: OptionalJsonValue,
  path: string,
  state: SnapshotState,
): void {
  const key = path || '$';
  const type = primitiveType(value);
  if (!state.types.has(key)) state.types.set(key, new Set());
  state.types.get(key).add(type);

  if (Array.isArray(value)) {
    if (!state.arrayLengths.has(key)) state.arrayLengths.set(key, []);
    state.arrayLengths.get(key).push(value.length);
    for (const item of value)
      collect(item, arrayItemPath(key === '$' ? '' : key), state);
    return;
  }

  if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      collect(child, key === '$' ? name : joinPath(key, name), state);
    }
    return;
  }

  if (!state.scalarValues.has(key)) state.scalarValues.set(key, []);
  state.scalarValues.get(key).push(value);
}

export function responseSnapshot(value: OptionalJsonValue) {
  const state: SnapshotState = {
    types: new Map(),
    arrayLengths: new Map(),
    scalarValues: new Map(),
  };
  collect(value, '', state);
  return {
    paths: [...state.types.keys()].sort(),
    types: Object.fromEntries(
      [...state.types.entries()].map(([path, types]) => [
        path,
        [...types].sort(),
      ]),
    ),
    arrayLengths: Object.fromEntries(
      [...state.arrayLengths.entries()].map(([path, values]) => [path, values]),
    ),
    scalarValues: Object.fromEntries(
      [...state.scalarValues.entries()].map(([path, values]) => [path, values]),
    ),
  };
}

function difference(left: string[], right: string[]): string[] {
  const a = new Set(left);
  const b = new Set(right);
  return [...a].filter((x) => !b.has(x)).sort();
}

export function compareResponseJson(
  baseline: OptionalJsonValue,
  probe: OptionalJsonValue,
): ResponseComparison {
  if (baseline === undefined || probe === undefined) {
    return {
      completed: false,
      reason: 'Both baseline and probe must contain parsed JSON.',
    };
  }

  const a = responseSnapshot(baseline);
  const b = responseSnapshot(probe);
  const addedPaths = difference(b.paths, a.paths);
  const removedPaths = difference(a.paths, b.paths);
  const shared = a.paths.filter((p) => b.types[p]);
  const typeChanges = shared
    .filter(
      (path) =>
        stableStringify(a.types[path]) !== stableStringify(b.types[path]),
    )
    .map((path) => ({
      path,
      baselineTypes: a.types[path],
      probeTypes: b.types[path],
    }));

  const arrayLengthChanges = Object.keys(a.arrayLengths)
    .filter(
      (path) =>
        b.arrayLengths[path] &&
        stableStringify(a.arrayLengths[path]) !==
          stableStringify(b.arrayLengths[path]),
    )
    .map((path) => ({
      path,
      baseline: a.arrayLengths[path],
      probe: b.arrayLengths[path],
    }));

  const changedValuePaths = Object.keys(a.scalarValues)
    .filter(
      (path) =>
        b.scalarValues[path] &&
        stableStringify(a.scalarValues[path]) !==
          stableStringify(b.scalarValues[path]),
    )
    .map((path) => ({
      path,
      baseline: a.scalarValues[path],
      probe: b.scalarValues[path],
    }));

  return {
    completed: true,
    sameStructure:
      !addedPaths.length && !removedPaths.length && !typeChanges.length,
    addedPaths,
    removedPaths,
    typeChanges,
    arrayLengthChanges,
    changedValuePaths,
  };
}
