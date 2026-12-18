import { fileURLToPath } from 'node:url';
import { discoverSkills } from '../src/discover.mjs';
import { lintSkills } from '../src/lint-tokens.mjs';
import { evaluate } from '../src/evaluator.mjs';
import { readCases } from '../src/evals.mjs';

const args = process.argv.slice(2);
const sourceFilter = args.includes('--source-filter');
const [skillsDir, casesFile = fileURLToPath(new URL('./official-routing-cases.json', import.meta.url))] = args.filter(arg => arg !== '--source-filter');
if (!skillsDir) throw new Error('Usage: node benchmarks/calibrate-local.mjs <skills-dir> [cases.json] [--source-filter]');
const skills = lintSkills(discoverSkills(skillsDir));
// Benchmark-only: preserve source-bound operations such as extracting or revising.
const sourceClause = /^I have (?:an? |the )?[^;,\n]+? as (?:source material|background|input|reference)[;,]\s*(?=(?:deliver|create|build|draft|produce|make|generate)\b)/i;
const original = readCases(casesFile);
const cases = sourceFilter ? original.map(sample => ({ ...sample, prompt: sample.prompt.replace(sourceClause, '') })) : original;
if (!cases.length) throw new Error('Calibration requires labeled cases.');
const baseline = await evaluate(skills, cases);
const rows = [];
for (const relative of [2 / 3, 5 / 6, 1, 7 / 6, 4 / 3, 5 / 3]) {
  const result = relative === 1 ? baseline : await evaluate(skills, cases, { threshold: baseline.threshold * relative });
  const missed = result.collisions.filter(c => c.expectedSkill !== 'NONE' && c.actualSkill === 'NONE').length;
  rows.push({
    relative: relative.toFixed(3), cutoff: result.threshold.toFixed(3),
    correct: `${result.passed}/${result.total}`,
    recall: `${result.positive.passed}/${result.positive.total}`,
    falseTriggers: `${result.negative.total - result.negative.passed}/${result.negative.total}`,
    missed, wrongSkill: result.positive.total - result.positive.passed - missed,
  });
}
console.table(rows);
console.log('Default cutoff failures:');
console.table(baseline.collisions.map(({ id, expectedSkill, actualSkill, prompt }) => ({ id, expectedSkill, actualSkill, prompt })));
