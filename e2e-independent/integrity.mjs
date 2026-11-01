import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function pointerValue(object, pointer) {
  if (pointer === '') return object;
  if (!pointer?.startsWith('/')) return undefined;
  return pointer
    .slice(1)
    .split('/')
    .reduce(
      (value, key) => value?.[key.replaceAll('~1', '/').replaceAll('~0', '~')],
      object,
    );
}
export function graphIssues(artifacts, allFiles = Object.keys(artifacts)) {
  const fileSet = new Set(allFiles);
  const issues = [];
  const inventory = artifacts['inventory.json']?.operations ?? [];
  const sources = artifacts['sources.json']?.sources ?? [];
  const sourceIds = new Set(sources.map((s) => s.id));
  const ledger = artifacts['evidence-ledger.json']?.evidence ?? [];
  const evidenceIds = new Set(ledger.map((e) => e.id));
  const groups =
    artifacts['claim-groups.json']?.claimGroups ??
    artifacts['claim-groups.json']?.groups ??
    [];
  const groupIds = new Set(groups.map((g) => g.id));
  const operationIds = new Set(inventory.map((o) => o.operationId));
  const push = (kind, detail) => issues.push({ kind, detail });
  const resolveArtifact = (ref, base = '') => {
    if (typeof ref !== 'string') return;
    const normalized = ref.replaceAll('\\', '/');
    const resolved =
      normalized.startsWith('endpoints/') || normalized.startsWith('schemas/')
        ? normalized
        : path.posix.normalize(path.posix.join(base, normalized));
    if (resolved.startsWith('../') || path.posix.isAbsolute(resolved))
      push('escaping-artifact', ref);
    else if (!fileSet.has(resolved)) push('missing-artifact', resolved);
  };
  for (const source of sources)
    for (const edge of source.lineage ?? [])
      if (!sourceIds.has(edge.sourceId)) push('source-lineage', edge.sourceId);
  for (const item of ledger) {
    if (!sourceIds.has(item.source?.sourceId)) push('evidence-source', item.id);
    for (const id of item.derivation?.inputEvidenceIds ?? [])
      if (!evidenceIds.has(id)) push('derivation-input', id);
    if (item.modality === 'derived' && !item.derivation?.ruleId)
      push('derivation-rule', item.id);
  }
  for (const operation of inventory) {
    for (const ref of Object.values(operation.artifacts ?? {}))
      resolveArtifact(ref);
    for (const id of operation.contributingSourceIds ?? [])
      if (!sourceIds.has(id)) push('inventory-source', id);
  }
  const index = artifacts['index.json']?.endpoints ?? [];
  if (
    !isDeepStrictEqual(
      inventory.map((o) => [o.slug, o.method, o.path]).sort(),
      index.map((o) => [o.slug, o.method, o.path]).sort(),
    )
  )
    push('compatibility-operations', 'index/inventory disagree');
  const manifest = artifacts['manifest.json'];
  if (manifest && manifest.statistics?.operations !== inventory.length)
    push('operation-count', manifest.statistics?.operations);
  function artifactRefs(value) {
    if (typeof value === 'string') resolveArtifact(value);
    else if (Array.isArray(value))
      for (const entry of value) {
        if (entry?.artifact) resolveArtifact(entry.artifact);
      }
    else if (value && typeof value === 'object')
      for (const entry of Object.values(value)) artifactRefs(entry);
  }
  artifactRefs(manifest?.artifacts);
  function walk(value, file) {
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      if (
        ['evidenceIds', 'sourceEvidenceIds', 'inputEvidenceIds'].includes(k) &&
        Array.isArray(v)
      )
        for (const id of v)
          if (!evidenceIds.has(id)) push('dangling-evidence', `${file}:${id}`);
      if (k === 'claimGroupId' && groupIds.size && !groupIds.has(v))
        push('dangling-claim-group', `${file}:${v}`);
      if (
        ![
          'value',
          'example',
          'examples',
          'default',
          'enum',
          'schema',
          'sample',
          'json',
          'body',
        ].includes(k)
      )
        walk(v, file);
    }
  }
  for (const [file, value] of Object.entries(artifacts)) {
    if (file.startsWith('schemas/')) continue;
    walk(value, file);
    if (file.endsWith('/source-map.json')) {
      if (!operationIds.has(value.operationId))
        push('source-map-operation', value.operationId);
      for (const fact of value.facts ?? []) {
        resolveArtifact(fact.artifact);
        if (pointerValue(artifacts[fact.artifact], fact.pointer) === undefined)
          push('source-map-pointer', `${fact.artifact}${fact.pointer}`);
      }
      for (const contractRef of value.contracts ?? []) {
        const projection = artifacts[contractRef.artifact];
        function checkMapped(node, pointer) {
          if (
            !node ||
            typeof node !== 'object' ||
            pointer.includes('/reconciliationBasis')
          )
            return;
          if (
            !Array.isArray(node) &&
            Array.isArray(node.evidenceIds) &&
            node.evidenceIds.length
          ) {
            const mapped = (value.facts ?? []).find(
              (f) =>
                f.artifact === contractRef.artifact && f.pointer === pointer,
            );
            if (!mapped)
              push(
                'source-map-missing-fact',
                `${contractRef.artifact}${pointer}`,
              );
            else if (
              !node.evidenceIds.every((id) => mapped.evidenceIds.includes(id))
            )
              push(
                'source-map-incomplete-evidence',
                `${contractRef.artifact}${pointer}`,
              );
          }
          for (const [k, v] of Object.entries(node))
            if (k !== 'evidenceIds')
              checkMapped(
                v,
                `${pointer}/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`,
              );
        }
        checkMapped(projection?.contract, '/contract');
      }
      for (const item of value.evidence ?? []) {
        const original = ledger.find((e) => e.id === item.evidenceId);
        if (
          !original ||
          original.source.sourceId !== item.sourceId ||
          original.modality !== item.modality
        )
          push('source-map-evidence', item.evidenceId);
      }
    }
    if (file.endsWith('/report.json')) {
      const base = path.posix.dirname(file);
      for (const execution of value.executions ?? [])
        resolveArtifact(execution.evidenceRef, base);
      const item = inventory.find((o) => o.slug === base.split('/').at(-1));
      if (
        item &&
        item.validationResult === 'pass' &&
        (value.executions ?? []).some((e) => e.result?.overall !== 'pass')
      )
        push('false-inventory-pass', file);
    }
  }
  return issues;
}

export function schemaIssues(validate, value) {
  return validate(value) ? [] : validate.errors;
}
// README: every projected operation, parameter, body, response and security requirement has provenance.
export function candidateProvenanceIssues(candidate, provenance) {
  const entries = provenance?.entries ?? [];
  const issues = [];
  const escape = (key) => key.replaceAll('~', '~0').replaceAll('/', '~1');
  const requireEntry = (pointer) => {
    if (!entries.some((e) => e.pointer === pointer))
      issues.push({ kind: 'missing-candidate-provenance', pointer });
  };
  for (const entry of entries)
    if (pointerValue(candidate, entry.pointer) === undefined)
      issues.push({
        kind: 'invalid-candidate-pointer',
        pointer: entry.pointer,
      });
  for (const [route, item] of Object.entries(candidate.paths ?? {}))
    for (const method of [
      'get',
      'put',
      'post',
      'delete',
      'options',
      'head',
      'patch',
      'trace',
    ]) {
      const operation = item[method];
      if (!operation) continue;
      const base = `/paths/${escape(route)}/${method}`;
      requireEntry(base);
      for (const [index] of (operation.parameters ?? []).entries())
        requireEntry(`${base}/parameters/${index}`);
      if (operation.requestBody) requireEntry(`${base}/requestBody`);
      for (const status of Object.keys(operation.responses ?? {}))
        requireEntry(`${base}/responses/${escape(status)}`);
      if (operation.security) requireEntry(`${base}/security`);
    }
  return issues;
}
export function trafficIssues(actual, expected) {
  const normalize = (list) =>
    list
      .map((x) => (typeof x === 'string' ? x : `${x.method} ${x.path}`))
      .sort();
  return isDeepStrictEqual(normalize(actual), normalize(expected))
    ? []
    : [
        {
          kind: 'request-mismatch',
          actual: normalize(actual),
          expected: normalize(expected),
        },
      ];
}
