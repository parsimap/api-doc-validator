// S19: several sources and the runtime observed together for one operation.
// S9:  reconciliation policies and readiness gates / exceptions over those conflicts.
// Every case compares what the sources claim (A, B, …) with what the API returns (Z) and checks
// claim-groups.json, source-conflicts.json, the planning/resolved contracts, source-map.json,
// probe-plan.json, release-readiness.json and, where relevant, the OpenAPI candidate.
import path from 'node:path';
import fs from 'node:fs/promises';
import YAML from 'yaml';
import { widgetsOperation, operationPage, indexPage, strictEndpoint, widgetsBody, ACCEPTANCE, QUIET_REQUESTS, postmanCollection } from '../lib/fixtures.mjs';
import { widgetsSpec } from '../lib/openapi.mjs';
import { html, json } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { codeList } from '../lib/codes.mjs';

const RECON = 'README#reconciliation-policies';
const READY = 'README#readiness-gates';
const OP = 'operation:get:/api/widgets';

/** Docs op without a response example (avoids an unrelated completeness defect) unless asked. */
function docsOp(mutate = (op) => op) {
  return mutate({ ...widgetsOperation(), responseExample: undefined });
}

function setParam(op, name, change) {
  return { ...op, params: op.params.map((param) => (param.name === name ? { ...param, ...change } : param)) };
}

function setSpecParam(spec, name, change) {
  const operation = spec.paths['/api/widgets'].get;
  operation.parameters = operation.parameters.map((param) => (param.name === name ? change(structuredClone(param)) : param));
  return spec;
}

/**
 * Serve docs + API, write the spec file(s), and return a sources config.
 * sources: list of { id, kind, ... } extra entries; specs: { 'name.json': spec }.
 */
function multiWorld(w, ctx, { op = docsOp(), specs = {}, extraSources = [], endpoint, config = {}, files = {}, docs = true }) {
  w.docs.route('GET /docs/', ({ response }) => html(response, indexPage(['/docs/widgets'])));
  w.docs.route('GET /docs/widgets', ({ response }) => html(response, operationPage(w.api.origin, op)));
  const apiParams = widgetsOperation().params.filter((param) => param.name !== 'key');
  w.api.route('GET /api/widgets', endpoint ?? strictEndpoint({ params: apiParams, credential: (url) => url.searchParams.get('key') === ctx.secret, body: widgetsBody }));
  const specFiles = Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, typeof spec === 'function' ? spec(w) : spec]));
  return {
    config: {
      apiBaseUrl: `${w.api.origin}/`,
      request: QUIET_REQUESTS,
      auth: { query: { key: '${API_KEY}' } },
      acceptance: ACCEPTANCE,
      sources: [
        ...(docs ? [{ id: 'docs', kind: 'documentation/html', location: `${w.docs.origin}/docs/`, pages: ['/docs/widgets'] }] : []),
        ...Object.keys(specFiles).map((name) => ({ id: name.replace(/\.json$/, ''), kind: 'openapi/document', location: `./${name}`, revision: name })),
        ...extraSources,
      ],
      ...config,
    },
    envFile: { API_KEY: ctx.secret },
    files: { ...specFiles, ...files },
  };
}

const spec = (w, mutate = (s) => s) => mutate(widgetsSpec({ version: '3.1.0', server: `${w.api.origin}/` }));

async function conflictsFor(result, suffix) {
  const conflicts = (await result.json('source-conflicts.json'))?.sourceConflicts ?? [];
  return conflicts.filter((conflict) => conflict.subjectId === `${OP}#${suffix}`);
}

async function claimGroup(result, suffix) {
  const groups = (await result.json('claim-groups.json'))?.claimGroups ?? [];
  return groups.find((group) => group.subject?.id === `${OP}#${suffix}`);
}

/** S19-attribution: every source-map fact resolves to ledger evidence from a configured source. */
async function checkAttribution(result, v, op) {
  const ledger = (await result.json('evidence-ledger.json'))?.evidence ?? [];
  const byId = new Map(ledger.map((item) => [item.id, item]));
  const sourceMap = op?.sourceMap;
  if (!v.check('S19-attribution: source map present', Boolean(sourceMap))) return;
  const configured = new Map((sourceMap.sources ?? []).map((source) => [source.sourceId, source]));
  const bad = [];
  for (const entry of sourceMap.evidence ?? []) {
    const item = byId.get(entry.evidenceId);
    if (!item) { bad.push(`${entry.evidenceId}: not in ledger`); continue; }
    if (item.source?.sourceId !== entry.sourceId) bad.push(`${entry.evidenceId}: source ${entry.sourceId} ≠ ledger ${item.source?.sourceId}`);
    if ((item.source?.pointer ?? null) !== (entry.pointer ?? null)) bad.push(`${entry.evidenceId}: pointer differs`);
    if (item.modality !== entry.modality) bad.push(`${entry.evidenceId}: modality ${entry.modality} ≠ ${item.modality}`);
    const source = configured.get(entry.sourceId);
    if (!source) bad.push(`${entry.evidenceId}: source ${entry.sourceId} not listed in source-map sources`);
    else if (source.kind !== 'runtime/http' && !source.configuredSourceId) bad.push(`${entry.evidenceId}: no configured source for ${entry.sourceId}`);
  }
  v.equal('S19-attribution: every evidence entry agrees with the ledger and names its configured source', bad.slice(0, 10), [], 'README#output: source-map.json');
}

/** Configured source IDs behind the evidence a fact cites. */
function factSources(op, pointerPattern) {
  const sourceMap = op?.sourceMap;
  const configured = new Map((sourceMap?.sources ?? []).map((source) => [source.sourceId, source.configuredSourceId ?? source.kind]));
  const evidence = new Map((sourceMap?.evidence ?? []).map((entry) => [entry.evidenceId, entry]));
  const facts = (sourceMap?.facts ?? []).filter((fact) => fact.stage === 'planning' && pointerPattern.test(fact.pointer));
  return [...new Set(facts.flatMap((fact) => fact.evidenceIds.map((id) => configured.get(evidence.get(id)?.sourceId))))].sort();
}

const requirednessConflict = (w) => ({
  op: docsOp(),
  specs: { 'spec.json': spec(w, (s) => setSpecParam(s, 'color', (param) => ({ ...param, required: false }))) },
});

export default [
  {
    id: 'S19-all-agree',
    title: 'docs and specification agree; the API matches: no conflicts, facts resolved',
    spec: [RECON, READY],
    async setup(w, ctx) { return multiWorld(w, ctx, { specs: { 'spec.json': spec(w) } }); },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      const conflicts = (await result.json('source-conflicts.json'))?.sourceConflicts ?? [];
      v.equal('no source conflicts', conflicts.map((conflict) => conflict.subjectId), [], RECON);
      const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
      v.equal('color enum resolved', color?.enum, ['red', 'blue'], RECON);
      v.equal('color enum cites both sources', factSources(op, /\/parameters\/\d+$/).filter((id) => id === 'docs' || id === 'spec'), ['docs', 'spec'], 'README#output: source-map.json');
      v.equal('runtime passes', [...new Set(op?.report?.executions?.map((execution) => execution.result?.overall))], ['pass']);
      v.equal('source-conflicts gate passes', op?.readiness?.gates?.find((gate) => gate.id === 'source-conflicts')?.outcome, 'pass', READY);
      v.observe('readiness', op?.readiness?.gates?.map((gate) => `${gate.id}=${gate.outcome}`));
      await checkAttribution(result, v, op);
    },
  },
  {
    id: 'S19-requiredness-conflict',
    title: 'docs say required, specification says optional: conflict recorded, value withheld from probes',
    spec: [RECON, READY],
    async setup(w, ctx) { return multiWorld(w, ctx, requirednessConflict(w)); },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('one conflict on color.required', (await conflictsFor(result, 'parameter:query:color:required')).length, 1, RECON);
      const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
      v.equal('planning leaves color.required unresolved (absent)', color?.required, undefined, RECON);
      const omissions = (op?.plan?.cases ?? []).filter((planCase) => planCase.change?.parameter === 'color' && /omission/.test(planCase.rule));
      v.equal('no omission probe for color is generated', omissions.map((planCase) => planCase.id), [], 'README#reconciliation-policies: unresolved facts are withheld from probe generation');
      v.equal('source-conflicts gate requires review', op?.readiness?.gates?.find((gate) => gate.id === 'source-conflicts')?.outcome, 'review-required', READY);
      await checkAttribution(result, v, op);
    },
  },
  ...['none', 'observed'].map((policy) => ({
    id: `S19-three-way-type-${policy === 'none' ? 'no-policy' : 'observed-policy'}`,
    title: `docs say integer, spec says string, API returns string — ${policy === 'none' ? 'no policy: unresolved' : 'prefer observed at resolved stage'}`,
    spec: [RECON],
    async setup(w, ctx) {
      const stringIds = (url) => ({ ...widgetsBody(url), items: widgetsBody(url).items.map((item) => ({ ...item, id: `w-${item.id}` })) });
      const apiParams = widgetsOperation().params.filter((param) => param.name !== 'key');
      return multiWorld(w, ctx, {
        specs: { 'spec.json': spec(w, (s) => { s.paths['/api/widgets'].get.responses[200].content['application/json'].schema.properties.items.items.properties.id = { type: 'string' }; return s; }) },
        endpoint: strictEndpoint({ params: apiParams, credential: (url) => url.searchParams.get('key') === ctx.secret, body: stringIds }),
        config: policy === 'none' ? {} : { reconciliation: { policies: [{ id: 'observed-types', match: { kind: 'operation-response-field', property: 'type' }, prefer: { modalities: ['observed'] }, stages: ['resolved'] }] } },
      });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const group = await claimGroup(result, 'response-field:items[].id:type');
      const modalities = new Set();
      const ledger = new Map(((await result.json('evidence-ledger.json'))?.evidence ?? []).map((item) => [item.id, item]));
      for (const value of group?.values ?? []) for (const id of value.evidenceIds ?? []) modalities.add(`${ledger.get(id)?.modality}:${JSON.stringify(value.value)}`);
      v.check('the claim group holds declared integer, declared string and observed string', ['declared:"integer"', 'declared:"string"', 'observed:"string"'].every((item) => modalities.has(item)), { actual: [...modalities], spec: RECON });
      v.equal('the conflict stays visible', (await conflictsFor(result, 'response-field:items[].id:type')).length, 1, RECON);
      const field = op?.resolved?.contract?.response?.fields?.find((item) => item.path === 'items[].id');
      if (policy === 'none') {
        v.check('resolved type stays unresolved without a policy', field?.type === undefined, { actual: field, spec: RECON });
      } else {
        v.equal('resolved type selected by the observed policy', field?.type, 'string', RECON);
        const basis = (op?.resolved?.reconciliationBasis ?? []).filter((entry) => entry.ruleId === 'config:observed-types');
        v.atLeast('reconciliationBasis records config:observed-types', basis.length, 1, RECON);
      }
      await checkAttribution(result, v, op);
    },
  })),
  {
    id: 'S19-gap-fill',
    title: 'only the specification lists the enum: planning uses it and cites the specification',
    spec: [RECON, 'README#reconciliation-policies: later snapshots only fill gaps'],
    async setup(w, ctx) {
      return multiWorld(w, ctx, { op: docsOp((op) => setParam(op, 'color', { allowed: undefined })), specs: { 'spec.json': spec(w) } });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
      v.equal('planning color enum comes from the specification', color?.enum, ['red', 'blue'], RECON);
      v.equal('no conflict for an enum only one source states', (await conflictsFor(result, 'parameter:query:color:enum')).length, 0, RECON);
      v.includes('enum probe planned', (op?.plan?.cases ?? []).map((planCase) => planCase.rule), 'documented-enum', 'README#generic-probes');
      const ledger = (await result.json('evidence-ledger.json'))?.evidence ?? [];
      const enumEvidence = (op?.sourceMap?.evidence ?? []).filter((entry) => entry.subjectId === `${OP}#parameter:query:color:enum`);
      const sources = new Map((op?.sourceMap?.sources ?? []).map((source) => [source.sourceId, source.configuredSourceId]));
      v.equal('enum evidence comes from the spec source', [...new Set(enumEvidence.map((entry) => sources.get(entry.sourceId)))], ['spec'], 'README#output: source-map.json');
      v.check('ledger has the enum evidence', ledger.some((item) => item.subject?.id === `${OP}#parameter:query:color:enum`));
      await checkAttribution(result, v, op);
    },
  },
  {
    id: 'S19-same-kind-twice',
    title: 'two specification revisions that disagree keep separate snapshots and neither outranks the other',
    spec: ['README#configured-sources: none outranks another', RECON],
    async setup(w, ctx) {
      return multiWorld(w, ctx, {
        docs: false,
        specs: {
          'spec-a.json': spec(w),
          'spec-b.json': spec(w, (s) => setSpecParam(s, 'color', (param) => ({ ...param, schema: { ...param.schema, enum: ['red', 'blue', 'green'] } }))),
        },
      });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const sources = (await result.json('sources.json'))?.sources ?? [];
      const snapshots = sources.filter((source) => source.kind === 'openapi/document' && source.id.startsWith('source:'));
      v.equal('two specification snapshots', snapshots.length, 2, 'README#configured-sources');
      v.equal('distinct revisions', new Set(snapshots.map((source) => JSON.stringify(source.revision))).size, 2, 'README#configured-sources');
      v.equal('enum conflict recorded', (await conflictsFor(result, 'parameter:query:color:enum')).length, 1, RECON);
      const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
      v.equal('neither revision wins: enum withheld', color?.enum, undefined, RECON);
    },
  },
  {
    id: 'S19-manual-vs-docs',
    title: 'a manual contract that disagrees with the docs does not overwrite them',
    spec: ['README#explicit-contract-files: adding what the page lacks without overwriting its claims'],
    async setup(w, ctx) {
      return multiWorld(w, ctx, {
        extraSources: [{ id: 'manual', kind: 'manual/contract', location: './contract.json' }],
        files: {
          'contract.json': {
            schemaVersion: '1.0.0',
            operations: [{
              documentationUrl: `${w.docs.origin}/docs/widgets`,
              endpoint: { method: 'GET', path: '/api/widgets' },
              parameters: [{ name: 'limit', location: 'query', type: 'integer', required: false, default: 3 }],
            }],
          },
        },
      });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const codes = await codeList(result);
      if (!codes.includes('MANUAL_CONTRACT_FACT_CONFLICT')) v.observe('MANUAL_CONTRACT_FACT_CONFLICT is only emitted when candidates merge; an attached contract reports the disagreement through source-conflicts.json', codes);
      v.equal('limit default conflict recorded', (await conflictsFor(result, 'parameter:query:limit:default')).length, 1, RECON);
      const limit = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'limit');
      v.check('planning does not silently take the manual value', limit?.default !== 3, { actual: limit?.default, spec: 'README#explicit-contract-files' });
      await checkAttribution(result, v, op);
    },
  },
  {
    id: 'S19-observed-vs-declared',
    title: 'docs and spec declare items[].name; the API never returns it',
    spec: ['README#output: responseObservations contains deviations; runtime observations do not silently become requirements'],
    async setup(w, ctx) {
      const apiParams = widgetsOperation().params.filter((param) => param.name !== 'key');
      const noNames = (url) => ({ ...widgetsBody(url), items: widgetsBody(url).items.map(({ name, ...item }) => item) });
      return multiWorld(w, ctx, { specs: { 'spec.json': spec(w) }, endpoint: strictEndpoint({ params: apiParams, credential: (url) => url.searchParams.get('key') === ctx.secret, body: noNames }) });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.check('response observations list the unobserved documented field', JSON.stringify(op?.openapiInput?.responseObservations ?? []).includes('items[].name'), { actual: op?.openapiInput?.responseObservations, spec: 'README#output' });
      v.includes('the resolved contract still declares items[].name', (op?.resolved?.contract?.response?.fields ?? []).map((field) => field.path), 'items[].name', 'README#output: runtime observations do not silently become OpenAPI requirements');
    },
  },
  {
    id: 'S19-candidate-projection',
    title: 'a conflicting fact goes to openapi/unresolved.json, not generated.yaml',
    spec: ['README#output: unresolved.json lists conflicting evidence'],
    async setup(w, ctx) { const plan = multiWorld(w, ctx, requirednessConflict(w)); return { ...plan, args: ['--openapi-output'] }; },
    async verify(result, v) {
      const unresolved = await result.json('openapi/unresolved.json');
      const groups = new Map(((await result.json('claim-groups.json'))?.claimGroups ?? []).map((group) => [group.id, group.subject?.id]));
      const entry = (unresolved?.entries ?? []).find((item) => item.kind === 'conflicting-evidence' && item.claimGroupIds.some((id) => groups.get(id) === `${OP}#parameter:query:color:required`));
      v.check('unresolved.json has a conflicting-evidence entry for color.required', Boolean(entry), { actual: unresolved?.entries?.map((item) => item.kind), spec: 'README#output' });
      v.check('that entry names its subject in subjectIds', (entry?.subjectIds ?? []).includes(`${OP}#parameter:query:color:required`), { actual: entry?.subjectIds, spec: 'schemas/openapi-unresolved.schema.json subjectIds' });
      const raw = await fs.readFile(path.join(result.outDir, 'openapi', 'generated.yaml'), 'utf8').catch(() => '');
      const color = YAML.parse(raw || '{}')?.paths?.['/api/widgets']?.get?.parameters?.find((parameter) => parameter.name === 'color');
      v.check('generated.yaml does not assert a requiredness for color', color === undefined || color.required === undefined || color.in === 'path', { actual: color, spec: 'README#output: contains only selected facts' });
    },
  },
  // ---- S9: policies and readiness over the requiredness conflict ----
  {
    id: 'S9-policy-selects',
    title: 'a policy preferring the specification resolves the conflict, which stays visible',
    spec: [RECON],
    async setup(w, ctx) {
      return multiWorld(w, ctx, { ...requirednessConflict(w), config: { reconciliation: { policies: [{ id: 'spec-requiredness', match: { kind: 'operation-parameter', property: 'required' }, prefer: { sources: ['spec'] } }] } } });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
      v.equal('planning takes the specification value', color?.required, false, RECON);
      v.atLeast('reconciliationBasis records config:spec-requiredness', (op?.planning?.reconciliationBasis ?? []).filter((entry) => entry.ruleId === 'config:spec-requiredness').length, 1, RECON);
      v.equal('the conflict stays in source-conflicts.json', (await conflictsFor(result, 'parameter:query:color:required')).length, 1, RECON);
      v.includes('an optional-omission probe for color now runs', (op?.plan?.cases ?? []).filter((planCase) => planCase.change?.parameter === 'color').map((planCase) => planCase.rule), 'optional-omission', RECON);
    },
  },
  {
    id: 'S9-policy-preferred-disagree',
    title: 'a policy whose preferred sources disagree leaves the subject unresolved',
    spec: [RECON],
    async setup(w, ctx) {
      return multiWorld(w, ctx, { ...requirednessConflict(w), config: { reconciliation: { policies: [{ id: 'both', match: { kind: 'operation-parameter', property: 'required' }, prefer: { sources: ['docs', 'spec'] } }] } } });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('color.required unresolved', op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color')?.required, undefined, RECON);
    },
  },
  {
    id: 'S9-two-policies',
    title: 'two policies matching one subject leave it unresolved',
    spec: [RECON],
    async setup(w, ctx) {
      return multiWorld(w, ctx, {
        ...requirednessConflict(w),
        config: { reconciliation: { policies: [
          { id: 'docs-wins', match: { kind: 'operation-parameter', property: 'required' }, prefer: { sources: ['docs'] } },
          { id: 'spec-wins', match: { kind: 'operation-parameter', property: 'required' }, prefer: { sources: ['spec'] } },
        ] } },
      });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('color.required unresolved', op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color')?.required, undefined, RECON);
    },
  },
  {
    id: 'S9-gate-configured-blocked',
    title: 'source-conflicts configured as blocked blocks the operation',
    spec: [READY],
    async setup(w, ctx) { return multiWorld(w, ctx, { ...requirednessConflict(w), config: { readiness: { gates: { 'source-conflicts': { unmet: 'blocked' } } } } }); },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('gate outcome', op?.readiness?.gates?.find((gate) => gate.id === 'source-conflicts')?.outcome, 'blocked', READY);
      v.equal('operation outcome', op?.readiness?.outcome, 'blocked', READY);
    },
  },
  {
    id: 'S9-exception-used',
    title: 'an approved exception reports the gate as excepted with the outcome it would have had',
    spec: [READY],
    async setup(w, ctx) {
      return multiWorld(w, ctx, { ...requirednessConflict(w), config: { readiness: { exceptions: [{ operation: 'GET /api/widgets', gate: 'source-conflicts', reason: 'Reviewed: docs are authoritative.', approvedBy: 'e2e-review', references: ['https://tracker.example.test/E2E-1'] }] } } });
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const gate = op?.readiness?.gates?.find((item) => item.id === 'source-conflicts');
      v.equal('gate excepted', gate?.outcome, 'excepted', READY);
      v.check('the outcome it would otherwise have had is kept', JSON.stringify(gate ?? {}).includes('review-required'), { actual: gate, spec: READY });
      const readiness = await result.json('release-readiness.json');
      v.equal('no unused exceptions', readiness?.unusedExceptions ?? [], [], READY);
    },
  },
  {
    id: 'S9-exception-unused',
    title: 'an exception that matches nothing is listed and warned about',
    spec: [READY],
    async setup(w, ctx) {
      return multiWorld(w, ctx, { specs: { 'spec.json': spec(w) }, config: { readiness: { exceptions: [{ operation: 'GET /api/nothing', gate: 'source-conflicts', reason: 'stale', approvedBy: 'e2e-review', references: ['https://tracker.example.test/E2E-2'] }] } } });
    },
    async verify(result, v) {
      const readiness = await result.json('release-readiness.json');
      v.equal('unusedExceptions lists it', (readiness?.unusedExceptions ?? []).length, 1, READY);
      const manifest = await result.json('manifest.json');
      v.includes('manifest warns UNUSED_READINESS_EXCEPTIONS', manifest?.warnings?.map((warning) => warning.code), 'UNUSED_READINESS_EXCEPTIONS', READY);
    },
  },
  {
    id: 'S9-runtime-gate-locked',
    title: 'runtime-validation cannot be disabled',
    spec: ['README#readiness-gates: runtime-validation cannot be disabled'],
    checks: { traffic: false },
    async setup(w, ctx) {
      const apiParams = widgetsOperation().params.filter((param) => param.name !== 'key');
      return multiWorld(w, ctx, {
        specs: { 'spec.json': spec(w) },
        endpoint: () => {},
        config: { readiness: { gates: { 'runtime-validation': { enabled: false } } } },
      });
    },
    async verify(result, v) {
      if (result.code !== 0) {
        v.match('rejected as a configuration error naming the gate', result.stderr, /runtime-validation/, 'README#readiness-gates');
        return;
      }
      const readiness = await result.json('release-readiness.json');
      const configured = readiness?.configuration?.gates?.find((gate) => gate.id === 'runtime-validation');
      v.equal('runtime-validation stays enabled', configured?.enabled, true, 'README#readiness-gates');
    },
  },
];
