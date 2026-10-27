// S4: application errors returned with HTTP 200, and acceptance classifiers.
// S5: required and optional parameter omission.
import { widgetsOperation, widgetsWorld, strictEndpoint, widgetsBody } from '../lib/fixtures.mjs';
import { json } from '../lib/world.mjs';
import { operationOutputs, executionsById } from '../lib/outputs.mjs';

const params = widgetsOperation().params.filter((param) => param.name !== 'key');

export default [
  {
    id: 'S4-envelope-error',
    title: 'HTTP 200 with status ERROR is a rejection, and the published example is reported as failed',
    spec: ['README#application-status-classification', 'README#overall-execution-result'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx, { endpoint: ({ response }) => json(response, 200, { status: 'ERROR', message: 'backend down' }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const baseline = executionsById(op?.report)['documented-example-1'];
      v.equal('baseline acceptance', baseline?.result?.acceptance, 'rejected', 'README#application-status-classification');
      v.equal('baseline classification', baseline?.result?.classification, 'known-failure', 'README#application-status-classification');
      v.equal('baseline overall', baseline?.result?.overall, 'fail', 'README#overall-execution-result');
      v.check('published-example-failed finding (high)', (op?.report?.findings ?? []).some((finding) => finding.category === 'example-validity' && finding.severity === 'high'), { actual: op?.report?.findings?.map((finding) => `${finding.category}/${finding.severity}`) });
      v.equal('readiness blocked by runtime failure', op?.readiness?.gates?.find((gate) => gate.id === 'runtime-validation')?.outcome, 'blocked', 'README#readiness-gates: runtime-validation blocked for failures');
    },
  },
  {
    id: 'S4-unknown-status',
    title: 'an unknown application-status literal is indeterminate, never pass',
    spec: ['README#application-status-classification: unknown literals produce an indeterminate result', 'README#overall-execution-result: acceptance unknown can no longer produce pass'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx, { endpoint: ({ response, url }) => json(response, 200, { ...widgetsBody(url), status: 'MAINTENANCE' }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const executions = op?.report?.executions ?? [];
      v.atLeast('executions ran', executions.length, 1);
      v.equal('no execution passes', executions.filter((execution) => execution.result?.overall === 'pass').map((execution) => execution.id), [], 'README#overall-execution-result');
      const baseline = executionsById(op?.report)['documented-example-1'];
      v.equal('baseline classification', baseline?.result?.classification, 'unknown-status', 'README#application-status-classification');
      v.equal('baseline overall', baseline?.result?.overall, 'indeterminate', 'README#application-status-classification');
      v.equal('inventory validationResult', op?.inventory?.validationResult, 'indeterminate');
      v.equal('runtime-validation gate requires review', op?.readiness?.gates?.find((gate) => gate.id === 'runtime-validation')?.outcome, 'review-required', 'README#readiness-gates: review-required when indeterminate');
    },
  },
  {
    id: 'S4-no-success-checks-on-rejection',
    title: 'an expected rejection is confirmed without evaluating success-response checks against the error body',
    spec: ['README#application-status-classification: success assertions evaluated only after acceptance'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const omission = executionsById(op?.report)['omit-required-color'];
      v.equal('omit-required-color expectation', omission?.result?.expectation, 'confirmed');
      v.equal('omit-required-color basic contract not applicable', omission?.result?.basicContract, 'not-applicable');
      const citing = (op?.report?.findings ?? []).filter((finding) => (finding.evidence ?? []).includes('omit-required-color'));
      v.equal('no finding cites the error body', citing.map((finding) => finding.id), []);
    },
  },
  {
    id: 'S4-http-status-classifier',
    title: 'acceptance.classifier http-status accepts 2xx and ignores application fields',
    spec: ['README#acceptance-classifiers'],
    async setup(w, ctx) {
      return {
        config: widgetsWorld(w, ctx, {
          endpoint: strictEndpoint({ params, credential: (url) => url.searchParams.get('key') === ctx.secret, body: (url) => ({ ...widgetsBody(url), status: 'ERROR' }), httpErrors: true }),
          config: { acceptance: { classifier: 'http-status' } },
        }),
        envFile: { API_KEY: ctx.secret },
      };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const byId = executionsById(op?.report);
      v.equal('baseline (HTTP 200, status ERROR) accepted', byId['documented-example-1']?.result?.acceptance, 'accepted', 'README#acceptance-classifiers');
      v.equal('required omission (HTTP 400) rejected', byId['omit-required-color']?.result?.acceptance, 'rejected', 'README#acceptance-classifiers');
    },
  },
  {
    id: 'S4-boolean-field-classifier',
    title: 'acceptance.classifier boolean-field reads the configured path',
    spec: ['README#acceptance-classifiers'],
    async setup(w, ctx) {
      return {
        config: widgetsWorld(w, ctx, {
          endpoint: ({ response, url }) => json(response, 200, url.searchParams.get('color') ? { ok: true, items: [] } : { ok: false, error: 'color required' }),
          config: { acceptance: { classifier: 'boolean-field', booleanField: { path: 'ok' } } },
        }),
        envFile: { API_KEY: ctx.secret },
      };
    },
    async verify(result, v) {
      const byId = executionsById((await operationOutputs(result))[0]?.report);
      v.equal('baseline ok:true accepted', byId['documented-example-1']?.result?.acceptance, 'accepted', 'README#acceptance-classifiers');
      v.equal('omission ok:false rejected', byId['omit-required-color']?.result?.acceptance, 'rejected', 'README#acceptance-classifiers');
    },
  },
  {
    id: 'S5-required-accepted',
    title: 'omitting a documented-required parameter that the API accepts is a contradiction with a finding',
    spec: ['README#rich-execution-state', 'README#generic-probes: required parameter omission → expected rejected'],
    async setup(w, ctx) {
      const lenient = params.map((param) => (param.name === 'color' ? { ...param, required: false } : param));
      return { config: widgetsWorld(w, ctx, { endpoint: strictEndpoint({ params: lenient, credential: (url) => url.searchParams.get('key') === ctx.secret, body: widgetsBody }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const omission = executionsById(op?.report)['omit-required-color'];
      v.equal('expectation contradicted', omission?.result?.expectation, 'contradicted', 'README#rich-execution-state');
      v.equal('overall fail', omission?.result?.overall, 'fail');
      v.check('required-optional finding for color', (op?.report?.findings ?? []).some((finding) => finding.category === 'required-optional' && (finding.parameter ?? finding.details?.parameter) === 'color'), { actual: op?.report?.findings?.map((finding) => finding.id) });
    },
  },
  {
    id: 'S5-optional-rejected',
    title: 'omitting a documented-optional parameter that the API requires is a contradiction with a high finding',
    spec: ['README#generic-probes: optional parameter omission → expected accepted'],
    async setup(w, ctx) {
      const strict = params.map((param) => (param.name === 'limit' ? { ...param, required: true } : param));
      return { config: widgetsWorld(w, ctx, { endpoint: strictEndpoint({ params: strict, credential: (url) => url.searchParams.get('key') === ctx.secret, body: widgetsBody }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const omission = executionsById(op?.report)['omit-limit'];
      v.equal('expectation contradicted', omission?.result?.expectation, 'contradicted');
      v.check('high required-optional finding for limit', (op?.report?.findings ?? []).some((finding) => finding.category === 'required-optional' && (finding.parameter ?? finding.details?.parameter) === 'limit' && finding.severity === 'high'), { actual: op?.report?.findings?.map((finding) => `${finding.id}/${finding.severity}`) });
    },
  },
];
