// S10: documentation the validator cannot read — diagnose with `inspect`, then rescue with a contract file.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { widgetsWorld, widgetsOperation, operationPage } from '../lib/fixtures.mjs';
import { html } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { codeList } from '../lib/codes.mjs';
import { listFiles, RUNS_ROOT } from '../lib/harness.mjs';

const require = createRequire(import.meta.url);
const INSPECT = 'README#inspect-a-documentation-source';
const MYSTERY = '<main><h1>Widget finder</h1><p>Ask our service for widgets of a colour. Results come back quickly.</p></main>';

function mysteryWorld(w, ctx, extraPage = MYSTERY) {
  const config = widgetsWorld(w, ctx, { pages: { '/docs/mystery': extraPage } });
  const { docsRoot, ...rest } = config;
  return { docsRoot, rest };
}

const contract = (w, { documentationUrl = `${w.docs.origin}/docs/mystery` } = {}) => ({
  schemaVersion: '1.0.0',
  operations: [{
    ...(documentationUrl ? { documentationUrl } : {}),
    service: 'Find widgets',
    endpoint: { method: 'GET', path: '/api/widgets' },
    parameters: [
      { name: 'key', location: 'query', type: 'string', required: true },
      { name: 'color', location: 'query', type: 'string', required: true, enum: ['red', 'blue'] },
    ],
    requestExamples: [{ url: `${w.api.origin}/api/widgets?key=YOUR_API_KEY&color=red` }],
    responseFields: [{ path: 'status', type: 'string', required: true }, { path: 'items', type: 'array', required: true }],
    completeness: { parameters: 'complete' },
  }],
});

export default [
  {
    id: 'S10a-inspect',
    title: 'inspect explains an unreadable page, is read-only, and writes a valid report',
    spec: [INSPECT],
    checks: { traffic: false },
    async setup(w, ctx) {
      const { docsRoot, rest } = mysteryWorld(w, ctx);
      return {
        command: 'inspect',
        config: { ...rest, sources: [{ id: 'docs', kind: 'documentation/html', location: docsRoot }] },
        envFile: { API_KEY: ctx.secret },
        args: ['--page', '/docs/mystery', '--report', ctx.file('inspection.json')],
        extraLeakSources: [ctx.file('inspection.json')],
      };
    },
    async verify(result, v, ctx) {
      v.equal('exit code', result.code, 0);
      v.equal('no API requests', result.logs.api.length, 0, `${INSPECT}: never sends runtime API requests`);
      v.equal('no validation package written', result.exists('manifest.json'), false, `${INSPECT}: never writes a validation package`);
      v.match('stdout names the page', result.stdout, /\/docs\/mystery/, INSPECT);
      v.match('stdout gives suggested actions', result.stdout, /Suggested actions/i, INSPECT);
      const report = JSON.parse(await fs.readFile(ctx.file('inspection.json'), 'utf8').catch(() => 'null'));
      if (!v.check('--report file written', Boolean(report), { spec: INSPECT })) return;
      const schemaFile = (await listFiles(RUNS_ROOT)).find((file) => file.endsWith(`${path.sep}inspection-report.schema.json`));
      if (schemaFile) {
        const Ajv2020 = require('ajv/dist/2020.js');
        const ajv = new Ajv2020({ allErrors: true, strict: false });
        require('ajv-formats')(ajv);
        const validate = ajv.compile(JSON.parse(await fs.readFile(schemaFile, 'utf8')));
        v.check('inspection report validates against the published schema', validate(report), { actual: validate.errors?.slice(0, 5), spec: 'schemas/inspection-report.schema.json' });
      } else v.observe('inspection-report schema not found in earlier runs; schema validation skipped', null);
      const text = JSON.stringify(report);
      v.match('a catalogued corrective action is listed', text, /NO_ENDPOINT_IDENTITY|INSUFFICIENT_ENDPOINT_EVIDENCE|PARAMETERS_UNAVAILABLE/, `${INSPECT}: every known extraction failure class has a catalogued corrective action`);
    },
  },
  {
    id: 'S10b-contract-rescue',
    title: 'a manual contract naming the unreadable page rescues it in a validation run',
    spec: ['README#explicit-contract-files: rescue the page named by documentationUrl'],
    async setup(w, ctx) {
      const { docsRoot, rest } = mysteryWorld(w, ctx);
      w.docs.route('GET /docs/', ({ response }) => html(response, '<main><a href="/docs/mystery">Finder</a></main>'));
      return {
        config: { ...rest, sources: [{ id: 'docs', kind: 'documentation/html', location: docsRoot, pages: ['/docs/mystery'] }, { id: 'contract', kind: 'manual/contract', location: './contract.json' }] },
        envFile: { API_KEY: ctx.secret },
        files: { 'contract.json': contract(w) },
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.includes('MANUAL_CONTRACT_RESCUED_PAGE reported', await codeList(result), 'MANUAL_CONTRACT_RESCUED_PAGE', 'README#explicit-contract-files');
      const [op] = await operationOutputs(result);
      v.equal('the rescued operation is planned', op?.operationId, 'operation:get:/api/widgets');
      v.atLeast('and executed', result.logs.api.length, 1);
      v.equal('documentation URL kept', op?.inventory?.documentationUrl?.endsWith('/docs/mystery'), true, 'README#explicit-contract-files');
    },
  },
  {
    id: 'S10c-save-fixtures',
    title: '--save-fixtures writes sanitized, redacted copies',
    spec: [`${INSPECT}: Scripts, frames, forms, and event handlers are removed and the files pass through the shared redaction boundary`],
    checks: { traffic: false },
    async setup(w, ctx) {
      const page = `<main><h1>Widgets</h1>
        <script>window.secret = "${ctx.secret}";</script>
        <iframe src="https://example.test/embed"></iframe>
        <form action="/login"><input name="password"></form>
        <button onclick="steal()">Try it</button>
        <p>Example key: ${ctx.secret}</p>
        ${operationPage(w.api.origin, widgetsOperation()).replace('<main>', '').replace('</main>', '')}</main>`;
      const { docsRoot, rest } = mysteryWorld(w, ctx, page);
      return {
        command: 'inspect',
        config: { ...rest, sources: [{ id: 'docs', kind: 'documentation/html', location: docsRoot }] },
        envFile: { API_KEY: ctx.secret },
        args: ['--page', '/docs/mystery', '--save-fixtures', ctx.file('fixtures')],
        extraLeakSources: [ctx.file('fixtures')],
      };
    },
    async verify(result, v, ctx) {
      v.equal('exit code', result.code, 0);
      const files = await listFiles(ctx.file('fixtures'));
      if (!v.atLeast('fixture files written', files.length, 1, INSPECT)) return;
      const content = (await Promise.all(files.map((file) => fs.readFile(file, 'utf8')))).join('\n');
      v.check('no <script>', !/<script/i.test(content), { spec: INSPECT });
      v.check('no <iframe>', !/<iframe/i.test(content), { spec: INSPECT });
      v.check('no <form>', !/<form/i.test(content), { spec: INSPECT });
      v.check('no on* event handlers', !/\son[a-z]+\s*=/i.test(content), { spec: INSPECT });
      v.match('documentation content is kept', content, /List widgets|Widgets/, INSPECT);
    },
  },
  {
    id: 'S10d-standalone-contract',
    title: 'a contract operation with no page stands alone and is validated',
    spec: ['README#explicit-contract-files: or stand alone when no page is associated'],
    async setup(w, ctx) {
      const { rest } = mysteryWorld(w, ctx);
      return {
        config: { ...rest, sources: [{ id: 'contract', kind: 'manual/contract', location: './contract.json' }] },
        envFile: { API_KEY: ctx.secret },
        files: { 'contract.json': contract(w, { documentationUrl: null }) },
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.includes('MANUAL_CONTRACT_STANDALONE reported', await codeList(result), 'MANUAL_CONTRACT_STANDALONE', 'README#explicit-contract-files');
      const [op] = await operationOutputs(result);
      v.equal('operation planned', op?.operationId, 'operation:get:/api/widgets');
      v.atLeast('and executed', result.logs.api.length, 1);
    },
  },
];
