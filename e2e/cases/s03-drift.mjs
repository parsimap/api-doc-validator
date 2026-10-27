// S3: the API has drifted from the documentation.
import { widgetsOperation, widgetsWorld, strictEndpoint, widgetsBody } from '../lib/fixtures.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

const params = widgetsOperation().params.filter((param) => param.name !== 'key');

function driftWorld(w, ctx, { body, op = widgetsOperation(), lenient = false }) {
  return widgetsWorld(w, ctx, {
    op,
    endpoint: strictEndpoint({
      params: lenient ? params.map(({ allowed, ...rest }) => rest) : params,
      credential: (url) => url.searchParams.get('key') === ctx.secret,
      body,
    }),
  });
}

const findingsOf = (op) => op?.report?.findings ?? [];
const undocumented = (op) => findingsOf(op).filter((finding) => finding.category === 'undocumented-output');

function addedFieldCase({ id, title, op, expectFinding, spec }) {
  return {
    id,
    title,
    spec,
    async setup(w, ctx) {
      return { config: driftWorld(w, ctx, { op, body: (url) => ({ ...widgetsBody(url), extra: 'surprise' }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      v.equal('documented response extraction completeness', op?.report?.sourceCompleteness?.responses?.status, expectFinding ? 'complete' : 'partial');
      const paths = undocumented(op).map((finding) => finding.details?.path ?? finding.id);
      if (expectFinding) v.check('an undocumented-output finding names `extra`', paths.some((path) => String(path).includes('extra')), { expected: 'finding for extra', actual: paths, spec });
      else v.equal('no undocumented-output finding', paths, [], spec);
      v.observe('pending decisions', op?.report?.decisions?.map((decision) => decision.question ?? decision));
    },
  };
}

export default [
  {
    id: 'S3-type-change',
    title: 'a documented integer returned as a string is reported',
    spec: ['README#three-validation-layers', 'response-interface finding'],
    async setup(w, ctx) {
      return { config: driftWorld(w, ctx, { body: (url) => ({ ...widgetsBody(url), items: widgetsBody(url).items.map((item) => ({ ...item, id: String(item.id) })) }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const typeFindings = findingsOf(op).filter((finding) => finding.category === 'response-interface');
      v.check('response-interface finding at items[].id', typeFindings.some((finding) => finding.details?.path === 'items[].id'), { actual: typeFindings, spec: 'README#three-validation-layers' });
    },
  },
  {
    id: 'S3-removed-field',
    title: 'a documented field the API never returns is recorded somewhere reviewable',
    spec: ['README#output: responseObservations contains deviations', 'README#three-validation-layers (basic documented response checks)'],
    async setup(w, ctx) {
      return { config: driftWorld(w, ctx, { body: (url) => ({ ...widgetsBody(url), items: widgetsBody(url).items.map(({ name, ...item }) => item) }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const inFindings = findingsOf(op).filter((finding) => JSON.stringify(finding).includes('items[].name'));
      const inObservations = JSON.stringify(op?.openapiInput?.responseObservations ?? []).includes('items[].name');
      const basic = [...new Set(op?.report?.executions?.map((execution) => execution.result?.basicContract))];
      v.check('the missing documented field items[].name is reported (finding, response observation, or basic-contract result)', inFindings.length > 0 || inObservations || !basic.every((value) => value === 'confirmed' || value === 'not-applicable'), {
        actual: { findings: findingsOf(op).map((finding) => finding.id), responseObservations: op?.openapiInput?.responseObservations, basicContract: basic },
        spec: 'README#output (responseObservations: deviations)',
      });
      v.observe('overall results', op?.report?.executions?.map((execution) => `${execution.id}=${execution.result?.overall}`));
    },
  },
  addedFieldCase({
    id: 'S3-added-field-complete-docs',
    title: 'an undocumented field is reported when response docs are complete (no example)',
    op: { ...widgetsOperation(), responseExample: undefined },
    expectFinding: true,
    spec: 'README#conservative-documentation-completeness: undocumented-output suppressed only if extraction is incomplete',
  }),
  addedFieldCase({
    id: 'S3-added-field-complete-docs-with-example',
    title: 'an undocumented field is reported when response docs are complete and a response example is also published',
    op: widgetsOperation(),
    expectFinding: true,
    spec: 'README#conservative-documentation-completeness: undocumented-output suppressed only if extraction is incomplete',
  }),
  addedFieldCase({
    id: 'S3-added-field-partial-docs',
    title: 'no undocumented-output finding when response docs are partial',
    op: { ...widgetsOperation(), responseExample: undefined, responseFields: [{ path: '$.status', type: 'string' }, { path: 'name', type: 'string' }] },
    expectFinding: false,
    spec: 'README#conservative-documentation-completeness',
  }),
  {
    id: 'S3-invalid-enum-accepted',
    title: 'an API that accepts a value outside the documented enum contradicts the expectation',
    spec: ['README#generic-probes: deterministic invalid enum value → expected rejected'],
    async setup(w, ctx) {
      return { config: driftWorld(w, ctx, { body: widgetsBody, lenient: true }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const invalid = op?.report?.executions?.filter((execution) => execution.rule === 'invalid-enum' || execution.id.startsWith('invalid-enum')) ?? [];
      v.atLeast('an invalid-enum probe ran', invalid.length, 1);
      for (const execution of invalid) {
        v.equal(`${execution.id}: expectation`, execution.result?.expectation, 'contradicted', 'README#rich-execution-state');
        v.equal(`${execution.id}: overall`, execution.result?.overall, 'fail', 'README#overall-execution-result');
      }
      v.check('an enum-validation finding is reported', findingsOf(op).some((finding) => finding.category === 'enum-validation'), { actual: findingsOf(op).map((finding) => finding.category) });
    },
  },
  {
    id: 'S3-structural-diff',
    title: 'accepted probes are compared to the baseline and array-length changes are recorded',
    spec: ['README#structural-comparison', 'README#three-validation-layers (structural observations)'],
    async setup(w, ctx) {
      // Blue widgets come in threes, so the documented enum probe color=blue changes the array length.
      const body = (url) => (url.searchParams.get('color') === 'blue' ? { status: 'OK', items: [1, 2, 3].map((id) => ({ id, name: 'b' + id })) } : widgetsBody(url));
      return { config: driftWorld(w, ctx, { body }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const changed = (op?.report?.executions ?? []).filter((execution) => JSON.stringify(execution.structuralChanges ?? {}).includes('items'));
      v.atLeast('the color=blue probe records an array-length change at items', changed.length, 1, 'README#structural-comparison');
      v.observe('structural changes', op?.report?.executions?.map((execution) => ({ id: execution.id, structuralChanges: execution.structuralChanges })));
    },
  },
  {
    id: 'S3-table-bounds',
    title: 'Minimum/Maximum parameter-table columns become bounds and boundary probes',
    spec: ['README#generic-probes: documented minimum/maximum values → expected accepted', 'README#site-profiles-and-html-settings: tableColumns min/max', 'docs/phase-1-3-test-contract-matrix.md P1-04: unsupported input is visible rather than silently discarded'],
    async setup(w, ctx) {
      return { config: driftWorld(w, ctx, { body: widgetsBody }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const limit = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'limit');
      v.equal('planning contract limit minimum', limit?.minimum ?? limit?.min, 1, 'README#site-profiles-and-html-settings (tableColumns min/max)');
      v.equal('planning contract limit maximum', limit?.maximum ?? limit?.max, 5, 'README#site-profiles-and-html-settings (tableColumns min/max)');
      const rules = (op?.plan?.cases ?? []).filter((planCase) => planCase.change?.parameter === 'limit').map((planCase) => planCase.rule);
      v.includes('a documented-boundary probe for limit is planned', rules, 'documented-boundary', 'README#generic-probes');
      v.observe('limit as extracted', limit);
    },
  },
];
