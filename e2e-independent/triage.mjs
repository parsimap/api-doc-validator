const signature = ({ name, source }) => `${name}\u0000${source ?? ''}`;

export function classifyCaseFailures(results, knownCases) {
  const knownFailing = [];
  const unknownFailures = [];
  const unexpectedFailures = [];
  const missingExpectedFailures = [];
  for (const result of results) {
    const actual = result.assertions.filter((item) => item.status === 'fail');
    const known = knownCases[result.id];
    if (!known) {
      if (actual.length)
        unknownFailures.push({ case: result.id, failures: actual });
      continue;
    }
    const actualBySignature = new Map(
      actual.map((item) => [signature(item), item]),
    );
    const expectedBySignature = new Map(
      known.failures.map((item) => [signature(item), item]),
    );
    const matched = actual.filter((item) =>
      expectedBySignature.has(signature(item)),
    );
    const extra = actual.filter(
      (item) => !expectedBySignature.has(signature(item)),
    );
    const missing = known.failures.filter(
      (item) => !actualBySignature.has(signature(item)),
    );
    if (matched.length)
      knownFailing.push({
        case: result.id,
        issues: known.issues,
        failures: matched,
      });
    if (extra.length)
      unexpectedFailures.push({ case: result.id, failures: extra });
    if (missing.length)
      missingExpectedFailures.push({
        case: result.id,
        issues: known.issues,
        failures: missing,
      });
  }
  return {
    knownFailing,
    unknownFailures,
    unexpectedFailures,
    missingExpectedFailures,
  };
}
