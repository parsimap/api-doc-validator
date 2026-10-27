// S2: documentation and API agree exactly.
import { widgetsWorld, widgetsOperation, postmanCollection } from '../lib/fixtures.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

const cases = [
  {
    id: 'S2-truthful',
    title: 'docs match a strict API: every probe passes',
    spec: ['README#overall-execution-result', 'README#generic-probes', 'README#readiness-gates'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0, 'src/cli.ts: only thrown errors set exit code 1');
      const [op] = await operationOutputs(result);
      v.equal('one operation discovered', op?.operationId, 'operation:get:/api/widgets');
      if (!op) return;
      v.atLeast('probes were planned', op.plan.counts.planned, 5, 'README#generic-probes');
      for (const execution of op.report.executions) {
        v.equal(`${execution.id}: overall result`, execution.result.overall, 'pass', 'README#overall-execution-result');
        v.equal(`${execution.id}: expectation`, execution.result.expectation, 'confirmed', 'README#rich-execution-state');
      }
      v.equal('no findings', op.report.findings ?? [], [], 'README#three-validation-layers');
      if (!('findings' in op.report)) v.observe('report.json omits the findings section when empty', Object.keys(op.report));
      v.equal('inventory validationResult', op.inventory.validationResult, 'pass');
      const runtimeGate = op.readiness?.gates?.find((gate) => gate.id === 'runtime-validation');
      v.equal('runtime-validation gate passes', runtimeGate?.outcome, 'pass', 'README#readiness-gates');
      v.equal('response extraction complete', op.inventory.responseExtractionCompleteness, 'complete', 'README#conservative-documentation-completeness');
      v.observe('readiness outcome', { readiness: op.inventory.readiness, gates: op.readiness?.gates?.map((gate) => `${gate.id}=${gate.outcome}`) });
    },
  },
];

// Can a perfect documentation/API pair reach candidate-ready at all? Remove every optional
// gap: Postman supplied and agreeing, no JSON example (so nothing unrepresentable is derived).
export const candidateReady = {
  id: 'S2-candidate-ready-reachable',
  title: 'complete docs + agreeing Postman + strict API reaches candidate-ready',
  spec: ['README#readiness-gates', 'README#reconciliation-policies (projections only claim what they contain)'],
  async setup(w, ctx) {
    const op = { ...widgetsOperation(), responseExample: undefined };
    const config = widgetsWorld(w, ctx, { op });
    return {
      config: { ...config, postmanCollection: ctx.file('collection.json') },
      envFile: { API_KEY: ctx.secret },
      files: { 'collection.json': postmanCollection([{ url: `${w.api.origin}/api/widgets`, query: { key: '{{apiKey}}', color: 'red', limit: '2' } }]) },
    };
  },
  async verify(result, v) {
    const [op] = await operationOutputs(result);
    v.equal('every execution passes', [...new Set(op?.report?.executions?.map((execution) => execution.result?.overall))], ['pass']);
    v.equal('operation readiness', op?.readiness?.outcome, 'candidate-ready', 'README#readiness-gates');
    v.observe('gates', op?.readiness?.gates?.map((gate) => `${gate.id}=${gate.outcome}: ${gate.summary}`));
    v.observe('pending decisions', op?.report?.decisions);
  },
};

export default [...cases, candidateReady];
