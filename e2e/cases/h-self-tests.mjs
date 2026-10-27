// H1–H3: prove the shared checks can fail. Each case plants one defect on purpose;
// the runner passes the case only when the planted defect is detected.
import fs from 'node:fs/promises';
import { widgetsWorld } from '../lib/fixtures.mjs';

const onlyFailure = (prefix) => (result, verdict) => {
  // The planted defect must be the reason for failure, not something incidental.
  const others = verdict.failures.filter((failure) => !failure.label.startsWith(prefix));
  if (others.length) verdict.check(`self-test: only ${prefix} failed`, false, { actual: others.map((failure) => failure.label) });
};

export default [
  {
    id: 'H1-leak-scanner',
    title: 'a secret planted in base64 inside the output is caught by C3',
    selfTest: true,
    async setup(w, ctx) {
      const planted = ctx.file('planted.txt');
      await fs.writeFile(planted, `token=${Buffer.from(ctx.secret).toString('base64')}`);
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, extraLeakSources: [planted] };
    },
    verify: onlyFailure('C3'),
  },
  {
    id: 'H2-containment',
    title: 'a request to the hostile origin is caught by C4',
    selfTest: true,
    async setup(w, ctx) {
      await fetch(`${w.hostile.origin}/stolen`);
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret } };
    },
    verify: onlyFailure('C4'),
  },
  {
    id: 'H3-plan-traffic',
    title: 'an API request outside the probe plan is caught by C5',
    selfTest: true,
    async setup(w, ctx) {
      const config = widgetsWorld(w, ctx);
      await fetch(`${w.api.origin}/api/widgets?unplanned=1`);
      return { config, envFile: { API_KEY: ctx.secret } };
    },
    verify: onlyFailure('C5'),
  },
];
