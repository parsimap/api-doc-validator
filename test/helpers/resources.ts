import assert from 'node:assert/strict';

const DEFAULT_ALLOW_LIST = new Set(['PipeWrap', 'TTYWrap', 'Immediate']);

function resourceCounts(allowList: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const type of process.getActiveResourcesInfo()) {
    if (allowList.has(type)) continue;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return counts;
}

function retainedResources(
  before: Map<string, number>,
  after: Map<string, number>,
): Record<string, number> {
  return Object.fromEntries(
    [...after.entries()]
      .map(([type, count]) => [type, count - (before.get(type) ?? 0)] as const)
      .filter(([, count]) => count > 0),
  );
}

/**
 * Compares process resource types against a per-test baseline after the action performs explicit
 * cleanup. A short bounded poll accommodates platforms that publish socket closure asynchronously.
 */
export async function assertNoResourceLeaks(
  action: () => Promise<void>,
  options: { deadlineMs?: number; pollMs?: number; allowList?: string[] } = {},
): Promise<void> {
  const allowList = new Set([
    ...DEFAULT_ALLOW_LIST,
    ...(options.allowList ?? []),
  ]);
  const before = resourceCounts(allowList);
  await action();
  const deadline = Date.now() + (options.deadlineMs ?? 1_000);
  let retained: Record<string, number>;
  do {
    retained = retainedResources(before, resourceCounts(allowList));
    if (!Object.keys(retained).length) return;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 10));
  } while (Date.now() < deadline);
  assert.deepEqual(
    retained,
    {},
    `retained active resources: ${JSON.stringify(retained)}`,
  );
}
