import { normalizeCases } from './evals.mjs';
import { createLocalRouter } from './router-local.mjs';
import { createLLMRouter } from './router-llm.mjs';

export function routingCatalog(skills) {
  return skills
    .filter(skill => !skill.errors?.some(e => ['frontmatter-valid', 'name-format', 'duplicate-name'].includes(e.ruleId)))
    .map(s => ({ name: s.name, description: s.frontmatter?.description ?? s.description }))
    .filter(s => typeof s.description === 'string' && s.description.trim());
}

async function routeCases(samples, route, concurrency) {
  const jobs = new Map();
  for (const { prompt, id } of samples) if (!jobs.has(prompt)) jobs.set(prompt, id);
  const pending = jobs.entries();
  const decisions = new Map();
  let failure;
  async function worker() {
    for (const [prompt, id] of pending) {
      if (failure) break;
      try {
        decisions.set(prompt, await route(prompt));
      } catch (error) {
        failure ??= new Error(`Case ${id}: ${error.message}`, { cause: error });
        break;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs.size, concurrency) }, worker));
  if (failure) throw failure;
  return samples.map(sample => {
    const decision = decisions.get(sample.prompt);
    return { ...sample, ...decision, passed: decision.selectedSkill === sample.expectedSkill };
  });
}

const ratio = (n, d) => d ? n / d : 0;

function rates({ tp, fp, fn }) {
  return { precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn) };
}

function summarize(results, names) {
  const counts = new Map([...names].map(name => [name, { name, tp: 0, fp: 0, fn: 0 }]));
  const collisions = [];
  let tp = 0, fp = 0, fn = 0, tn = 0, negatives = 0;
  for (const { id, prompt, expectedSkill, selectedSkill, passed, reason } of results) {
    if (expectedSkill === 'NONE') negatives++;
    if (passed) {
      if (expectedSkill === 'NONE') tn++;
      else {
        tp++;
        counts.get(expectedSkill).tp++;
      }
      continue;
    }
    // An A -> B misroute misses A and incorrectly selects B, but fails just one case.
    if (expectedSkill !== 'NONE') {
      fn++;
      counts.get(expectedSkill).fn++;
    }
    if (selectedSkill !== 'NONE') {
      fp++;
      counts.get(selectedSkill).fp++;
    }
    collisions.push({ id, prompt, expectedSkill, actualSkill: selectedSkill, reason });
  }
  const total = results.length;
  const positives = total - negatives;
  return {
    total, passed: tp + tn, tp, fp, fn, tn,
    accuracy: (tp + tn) / total,
    ...rates({ tp, fp, fn }),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
    fpr: ratio(negatives - tn, negatives),
    positive: { total: positives, passed: tp, accuracy: positives ? tp / positives : null },
    negative: { total: negatives, passed: tn, accuracy: negatives ? tn / negatives : null },
    // For one skill, every case expecting another skill or NONE is a negative.
    perSkill: [...counts.values()].map(row => ({
      ...row, ...rates(row), fpr: ratio(row.fp, total - row.tp - row.fn),
    })),
    collisions,
  };
}

export async function evaluate(skills, data, options = {}) {
  const { mode = 'local', concurrency = 3 } = options;
  const names = new Set(skills.map(skill => skill.name));
  const samples = normalizeCases(data, names);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer.');
  const catalog = routingCatalog(skills);
  const llm = mode === 'llm' ? createLLMRouter(catalog, options) : null;
  if (!samples.length) return null;
  const { route, ...settings } = llm ?? createLocalRouter(catalog, options);
  const cases = await routeCases(samples, route, concurrency);
  return { mode, ...settings, ...summarize(cases, names), cases };
}

export function scoreProject(skills, evaluation) {
  const efficiency = { A: 1, B: 0.75, C: 0.5, D: 0.25 };
  const lint = skills.every(skill => !skill.errors.length) ? 1 : 0;
  const tokens = ratio(skills.reduce((sum, skill) => sum + efficiency[skill.grade], 0), skills.length);
  const points = evaluation ? 30 * lint + 20 * tokens + 50 * evaluation.f1 : 60 * lint + 40 * tokens;
  const score = skills.length ? Math.round(points) : 0;
  const grade = score >= 95 ? 'A+' : score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : 'F';
  return { score, grade };
}
