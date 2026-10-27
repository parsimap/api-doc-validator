// Convenience readers for a validation package.

/** Per-operation bundle: inventory entry, plan, report, contracts, readiness entry. */
export async function operationOutputs(result) {
  const inventory = await result.json('inventory.json');
  const readiness = await result.json('release-readiness.json');
  const bundles = [];
  for (const entry of inventory?.operations ?? []) {
    const read = (key) => entry.artifacts?.[key] ? result.json(entry.artifacts[key]) : undefined;
    bundles.push({
      operationId: entry.operationId,
      inventory: entry,
      plan: await read('probePlan'),
      report: await read('report'),
      planning: await read('planningContract'),
      resolved: await read('resolvedContract'),
      sourceMap: await read('sourceMap'),
      responseCatalog: await read('responseCatalog'),
      openapiInput: await read('openapiInput'),
      readiness: readiness?.operations?.find((operation) => operation.operationId === entry.operationId),
    });
  }
  return bundles;
}

export async function operation(result, operationId) {
  return (await operationOutputs(result)).find((bundle) => bundle.operationId === operationId);
}

/** Diagnostic codes anywhere in discovery.json (sources, inputs, operations). */
export async function diagnosticCodes(result, file = 'discovery.json') {
  const document = await result.json(file);
  const codes = [];
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (typeof value.code === 'string') codes.push(value.code);
      Object.values(value).forEach(walk);
    }
  };
  walk(document);
  return codes;
}

export function executionsById(report) {
  return Object.fromEntries((report?.executions ?? []).map((execution) => [execution.id, execution]));
}
