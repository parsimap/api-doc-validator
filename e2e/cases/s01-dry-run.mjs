// S1: a first-time user does a dry run.
import { widgetsWorld } from '../lib/fixtures.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

export default [
  {
    id: 'S1-dry-run',
    title: '--dry-run fetches docs but sends no API request; every planned case is blocked',
    spec: ['README#dry-run', 'README#output (probe-plan: blocked for dry-run)'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, args: ['--dry-run'] };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.atLeast('documentation was fetched', result.logs.docs.length, 1, 'README#dry-run: performs extraction');
      v.equal('no runtime API requests', result.logs.api.length, 0, 'README#dry-run: without runtime API calls');
      const ops = await operationOutputs(result);
      v.equal('one operation planned', ops.length, 1);
      for (const op of ops) {
        v.atLeast(`${op.operationId}: at least one case planned (non-vacuous)`, op.plan?.counts?.planned, 1);
        v.equal(`${op.operationId}: blocked === planned`, op.plan?.counts?.blocked, op.plan?.counts?.planned, 'README#output (probe-plan)');
        v.equal(`${op.operationId}: executable === 0`, op.plan?.counts?.executable, 0, 'README#output (probe-plan)');
        v.equal(`${op.operationId}: plan mode`, op.plan?.mode, 'dry-run');
        const classifications = [...new Set(op.plan?.cases?.map((planCase) => planCase.safety?.classification))];
        v.equal(`${op.operationId}: every case classified blocked`, classifications, ['blocked'], 'README#output (probe-plan)');
        const codes = [...new Set(op.plan?.cases?.map((planCase) => planCase.safety?.code ?? planCase.safety?.reason))];
        v.equal(`${op.operationId}: every case blocked for dry-run`, codes, ['dry-run'], 'README#output (probe-plan: blocked for dry-run)');
        v.observe(`${op.operationId}: inventory result in dry run`, { validationResult: op.inventory.validationResult, readiness: op.inventory.readiness });
      }
      const manifest = await result.json('manifest.json');
      v.equal('manifest execution mode', manifest?.execution?.mode, 'dry-run');
    },
  },
];
