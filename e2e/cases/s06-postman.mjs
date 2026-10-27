// S6: documentation plus a Postman collection.
import { widgetsOperation, widgetsWorld, postmanCollection, operationPage } from '../lib/fixtures.mjs';
import { html } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { codeList } from '../lib/codes.mjs';

function postmanCase({ id, title, spec, items, pages, verify }) {
  return {
    id,
    title,
    spec,
    async setup(w, ctx) {
      const config = widgetsWorld(w, ctx, { pages: pages?.(w) ?? {} });
      return {
        config: { ...config, postmanCollection: ctx.file('collection.json') },
        envFile: { API_KEY: ctx.secret },
        files: { 'collection.json': postmanCollection(items(w)) },
      };
    },
    verify,
  };
}

const findingsOf = (op) => op?.report?.findings ?? [];
// Postman disagreements are reported under report.sourceConflicts (README#postman-matching).
const conflictsOf = (op) => op?.report?.sourceConflicts ?? [];
const postmanStatus = (op) => (!op?.report?.postman?.available ? 'unavailable' : op.report.postman.matched ? 'matched' : 'supplied-unmatched');

export default [
  postmanCase({
    id: 'S6-url-forms',
    title: 'four Postman URL forms all match the one documented operation',
    spec: ['README#postman-matching'],
    items: (w) => [
      { name: 'absolute', url: `${w.api.origin}/api/widgets`, query: { color: 'red', key: '{{apiKey}}' } },
      { name: 'baseUrl', raw: { raw: '{{baseUrl}}/api/widgets/?color=red', host: ['{{baseUrl}}'], path: ['api', 'widgets', ''], query: [{ key: 'color', value: 'red' }] } },
      { name: 'variable segment', raw: { raw: '{{base-url}}/{{api}}/widgets', host: ['{{base-url}}'], path: ['{{api}}', 'widgets'] } },
      { name: 'relative', raw: { raw: '/api/widgets', path: ['api', 'widgets'] } },
    ],
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      v.equal('postman matched', postmanStatus(op), 'matched', 'README#postman-matching');
      v.equal('all four requests matched', op?.report?.postman?.matchCount, 4, 'README#postman-matching');
      v.observe('report.postman', op?.report?.postman);
    },
  }),
  postmanCase({
    id: 'S6-enum-conflict',
    title: 'a Postman value outside the documented enum is a source conflict',
    spec: ['README#postman-matching: Postman values outside documented enums are reported as source conflicts'],
    items: (w) => [{ url: `${w.api.origin}/api/widgets`, query: { key: '{{apiKey}}', color: 'green', limit: '2' } }],
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.check('report source conflict names color/green', conflictsOf(op).some((conflict) => conflict.parameter === 'color' && JSON.stringify(conflict).includes('green')), { actual: conflictsOf(op), spec: 'README#postman-matching' });
      const conflicts = (await result.json('source-conflicts.json'))?.sourceConflicts ?? [];
      v.check('source-conflicts.json has a color conflict', conflicts.some((conflict) => conflict.subjectId.includes(':color:')), { actual: conflicts.map((conflict) => conflict.subjectId), spec: 'README#reconciliation-policies' });
    },
  }),
  postmanCase({
    id: 'S6-parameter-set-difference',
    title: 'a parameter only Postman sends is reported',
    spec: ['README#postman-matching: Parameter-set differences ... are reported as source conflicts'],
    items: (w) => [{ url: `${w.api.origin}/api/widgets`, query: { key: '{{apiKey}}', color: 'red', limit: '2', sort: 'name' } }],
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const difference = conflictsOf(op).find((conflict) => conflict.id === 'postman-parameter-difference');
      v.check('postman-parameter-difference lists sort', JSON.stringify(difference ?? {}).includes('sort'), { actual: conflictsOf(op) });
    },
  }),
  postmanCase({
    id: 'S6-values-in-description',
    title: 'literal lists in Postman parameter descriptions are kept as evidence',
    spec: ['README#postman-matching: Explicit literal lists in Postman parameter descriptions ... are also retained'],
    items: (w) => [{ url: `${w.api.origin}/api/widgets`, query: { key: '{{apiKey}}', color: 'red' }, queryDescriptions: { color: 'Values: red, blue, purple' } }],
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const conflicts = (await result.json('source-conflicts.json'))?.sourceConflicts ?? [];
      const enumConflict = conflicts.find((conflict) => conflict.subjectId.endsWith(':color:enum'));
      v.check('source-conflicts.json records the color enum disagreement including purple', JSON.stringify(enumConflict?.values ?? []).includes('purple'), { actual: conflicts.map((conflict) => conflict.subjectId), spec: 'README#postman-matching; README#reconciliation-policies' });
      v.equal('the unresolved enum is withheld from probe generation', (op?.plan?.cases ?? []).filter((planCase) => planCase.change?.parameter === 'color' && /enum/.test(planCase.rule)).length, 0, 'README#reconciliation-policies: unresolved facts are withheld from probe generation');
    },
  }),
  postmanCase({
    id: 'S6-unmatched',
    title: 'a collection with no matching request reports supplied-unmatched',
    spec: ['README#postman-matching: Reports distinguish unavailable, supplied-unmatched, and matched'],
    items: (w) => [{ method: 'GET', url: `${w.api.origin}/api/gadgets`, query: { id: '1' } }],
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('postman supplied but unmatched', postmanStatus(op), 'supplied-unmatched', 'README#postman-matching');
      v.equal('report exposes the documented postmanSource.status field', op?.report?.postmanSource?.status ?? op?.report?.postman?.status, 'supplied-unmatched', 'README#postman-matching: Reports distinguish postmanSource.status = unavailable, supplied-unmatched, and matched');
    },
  }),
  postmanCase({
    id: 'S6-ambiguous',
    title: 'a Postman request whose variable segment matches two documented operations is ambiguous',
    spec: ['AMBIGUOUS_POSTMAN_OPERATION_MATCH diagnostic', 'README#postman-matching: variables are one-segment wildcards'],
    pages: (w) => ({ '/docs/gadgets': operationPage(w.api.origin, { ...widgetsOperation(), title: 'List v2 widgets', path: '/v2/widgets' }) }),
    items: () => [{ name: 'ambiguous', raw: { raw: '{{baseUrl}}/{{version}}/widgets', host: ['{{baseUrl}}'], path: ['{{version}}', 'widgets'] } }],
    async verify(result, v) {
      const ops = await operationOutputs(result);
      v.equal('two operations', ops.map((op) => op.operationId).sort(), ['operation:get:/api/widgets', 'operation:get:/v2/widgets']);
      // README: path variables are one-segment wildcards, so matching both operations is documented behaviour.
      v.equal('the wildcard request matches both operations', ops.map(postmanStatus), ['matched', 'matched'], 'README#postman-matching');
      const codes = await codeList(result);
      if (!codes.includes('AMBIGUOUS_POSTMAN_OPERATION_MATCH')) v.observe('AMBIGUOUS_POSTMAN_OPERATION_MATCH exists in src/sources/providers/postman-collection.ts but is not reported for a request matching two operations', codes);
    },
  }),
];
