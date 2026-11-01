import { add } from './cases-inputs.mjs';
import { ORIGINS, SOURCE, htmlDocument } from './harness.mjs';

const operationCount = 200;
add({
  id: 'IA-083-html-200-operations',
  name: 'A 200-operation documentation site completes within the scheduled budget',
  group: 'IA-083',
  source: SOURCE.safety,
  deadline: 15 * 60_000,
  traffic: { docs: operationCount + 1, api: operationCount },
  prepare: async (context) => {
    context.handlers.docs = (event, url) => {
      if (url.pathname === '/docs/')
        return {
          body: `<html><main>${Array.from({ length: operationCount }, (_, index) => `<a href="/docs/r${index}">Operation ${index}</a>`).join('')}</main></html>`,
        };
      const match = /^\/docs\/r(\d+)$/.exec(url.pathname);
      if (!match) return { status: 404, body: 'missing' };
      const index = Number(match[1]);
      return {
        body: htmlDocument({
          pathname: `/api/r${index}/widgets`,
          example: `${ORIGINS.api}/api/r${index}/widgets`,
        }),
      };
    };
    context.handlers.api = () => ({ body: { ok: true } });
    return {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs/`,
          maxPages: operationCount + 1,
        },
      ],
      request: {
        timeoutMs: 8000,
        retries: 0,
        concurrency: 4,
        minIntervalMsPerHost: 0,
        maxResponseBytes: 8192,
      },
    };
  },
  verify: (context) => {
    context.assert.equal(
      '200 operations discovered',
      context.artifacts['inventory.json']?.operations?.length,
      operationCount,
      SOURCE.output,
    );
    context.assert.equal(
      '200 operation reports emitted',
      context.reports?.length,
      operationCount,
      SOURCE.output,
    );
    context.assert.truth(
      'scale run completes inside its declared deadline',
      context.result.duration < 15 * 60_000,
      SOURCE.safety,
    );
    context.assert.observation(
      'scale measurements',
      {
        durationMs: context.result.duration,
        documentationRequests: context.traffic.filter(
          (event) => event.destination === 'docs',
        ).length,
        apiRequests: context.traffic.filter(
          (event) => event.destination === 'api',
        ).length,
      },
      SOURCE.safety,
    );
  },
});
