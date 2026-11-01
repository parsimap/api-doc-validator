// Shared logic for quality ratchets: a measure is a map of keys to counts, and no key may rise above
// its recorded baseline. `--update` lowers the baseline to the current counts and never raises it,
// so a regression cannot be absorbed by updating.
import { readFile, writeFile } from 'node:fs/promises';

/**
 * @param {object} options
 * @param {string} options.label        What is counted, for messages ("Strict-mode errors").
 * @param {string} options.baselinePath JSON file holding `{ [field]: { key: count } }`.
 * @param {string} options.field        Property of the baseline file that holds the counts.
 * @param {Record<string, number>} options.current Counts measured now.
 * @param {boolean} options.update      Lower the baseline to the current counts.
 * @param {string} options.fixHint      How to list the new problems.
 * @param {string} options.updateCommand Command that locks in an improvement.
 * @returns {Promise<boolean>} Whether the measure stayed within its baseline.
 */
export async function checkRatchet({
  label,
  baselinePath,
  field,
  current,
  update,
  fixHint,
  updateCommand,
}) {
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8'))[field];
  const keys = [
    ...new Set([...Object.keys(baseline), ...Object.keys(current)]),
  ].sort();
  const total = (counts) =>
    Object.values(counts).reduce((sum, count) => sum + count, 0);

  const regressions = [];
  const improvements = [];
  for (const key of keys) {
    const allowed = baseline[key] ?? 0;
    const actual = current[key] ?? 0;
    if (actual > allowed)
      regressions.push(
        `  ${key}: ${actual} (baseline ${allowed}, +${actual - allowed})`,
      );
    else if (actual < allowed)
      improvements.push(
        `  ${key}: ${actual} (baseline ${allowed}, -${allowed - actual})`,
      );
  }

  console.log(`${label}: ${total(current)} (baseline ${total(baseline)})`);
  if (improvements.length)
    console.log(`Below baseline:\n${improvements.join('\n')}`);

  if (regressions.length) {
    console.error(
      `${label} rose above the baseline:\n${regressions.join('\n')}`,
    );
    console.error(fixHint);
    return false;
  }

  if (update && improvements.length) {
    const lowered = Object.fromEntries(
      keys
        .map((key) => [key, Math.min(baseline[key] ?? 0, current[key] ?? 0)])
        .filter(([, count]) => count > 0),
    );
    await writeFile(
      baselinePath,
      `${JSON.stringify({ [field]: lowered }, null, 2)}\n`,
    );
    console.log(`Lowered ${baselinePath} to ${total(lowered)}.`);
  } else if (improvements.length) {
    console.log(`Run \`${updateCommand}\` to lock in the improvement.`);
  }
  return true;
}
