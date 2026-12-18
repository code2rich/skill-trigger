import { normalizeCases } from './evals.mjs';
import { splitTriggerText } from './lint-tokens.mjs';
import { createLocalRouter } from './router-local.mjs';
import { createLLMRouter } from './router-llm.mjs';

// Each file counts once, even when the linter reports several errors on it.
const blockers = ['duplicate-name', 'name-format', 'frontmatter-valid'];

export function prepareCatalog(skills) {
  const catalog = [];
  const names = new Set();
  const blockedByName = new Map();
  const blocked = Object.fromEntries(blockers.map(id => [id, 0]));
  for (const { name, frontmatter, description: fallback, errors } of skills) {
    names.add(name);
    const description = frontmatter?.description ?? fallback;
    const rule = blockers.find(id => errors?.some(e => e.ruleId === id))
      ?? (typeof description !== 'string' || !description.trim() ? 'frontmatter-valid' : null);
    if (rule) {
      blocked[rule]++;
      const previous = blockedByName.get(name);
      if (!previous || blockers.indexOf(rule) < blockers.indexOf(previous)) blockedByName.set(name, rule);
    } else {
      catalog.push({ name, description });
    }
  }
  // A missing frontmatter name falls back to a folder name that may also be a valid skill.
  for (const { name } of catalog) blockedByName.delete(name);
  return { catalog, names, blockedByName, discovery: { discovered: skills.length, eligible: catalog.length, blocked } };
}

export function routingCatalog(skills) {
  return prepareCatalog(skills).catalog;
}

async function routePrompts(samples, route, concurrency) {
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
  return decisions;
}

function scriptOf(text) {
  const letters = text.normalize('NFKC').replace(/[^\p{L}]/gu, '');
  if (/^\p{Script=Han}+$/u.test(letters)) return 'Han';
  if (/^\p{Script=Latin}+$/u.test(letters)) return 'Latin';
  return null;
}

// Grade after routing: the same prompt may have different labels in different cases.
function explainFailure({ expectedSkill, actualSkill, prompt, blockedBy }, ranked, threshold, descriptions) {
  const index = ranked.findIndex(c => c.name === expectedSkill);
  const expected = ranked[index];
  const candidates = [];
  for (const i of index > 1 ? [0, 1, index] : [0, 1]) {
    if (ranked[i]) candidates.push({ rank: i + 1, ...ranked[i] });
  }
  const [top, second] = ranked;
  const topGap = second ? top.score - second.score : null;
  const selected = actualSkill !== 'NONE';
  const suppressed = expected && (expected.penalty === 1 ||
    (expected.scoreBeforeExclusion >= threshold && expected.score < threshold));
  let code;
  if (expectedSkill === 'NONE') code = 'FALSE_TRIGGER';
  else if (selected) code = 'WRONG_SKILL';
  else if (!expected) code = 'NO_MATCH';
  else code = suppressed ? 'EXCLUDED' : 'BELOW_THRESHOLD';

  // Signals can coexist. Neither a script difference nor a near tie changes the decision.
  const signals = [];
  if (blockedBy) {
    signals.push('NOT_IN_CATALOG');
    if (blockedBy === 'duplicate-name') signals.push('DUPLICATE_NAME');
  } else if (!expected && descriptions.has(expectedSkill)) {
    const request = scriptOf(prompt);
    const target = scriptOf(splitTriggerText(descriptions.get(expectedSkill)).positive);
    if (request && target && request !== target) signals.push('LANGUAGE_MISMATCH');
  }
  if (selected && second?.score > 0 && second.score >= threshold && topGap <= top.score * 0.05) {
    signals.push('AMBIGUOUS_MATCH');
  }
  if (selected && top.nameOnly) signals.push('NAME_ONLY_MATCH');

  let suggestion;
  if (blockedBy === 'duplicate-name') {
    suggestion = `Multiple files declare ${expectedSkill}. Scan one distribution at a time or give each skill a unique name and matching folder.`;
  } else if (blockedBy) {
    suggestion = `Resolve the ${blockedBy} error for ${expectedSkill} before tuning its trigger wording.`;
  } else if (signals.includes('LANGUAGE_MISMATCH')) {
    suggestion = `No positive terms matched ${expectedSkill}. The prompt and description use different scripts. Local routing does not translate; add task terms in the prompt's language or compare with LLM routing.`;
  } else if (code === 'FALSE_TRIGGER' && top.invocationBonus) {
    suggestion = `The prompt explicitly invokes ${actualSkill}. Check that this is meant to be a negative case.`;
  } else if (signals.includes('AMBIGUOUS_MATCH')) {
    const cause = topGap === 0 ? `A score tie favored ${actualSkill} by name.` : `${actualSkill} and ${second.name} scored within 5% of each other.`;
    suggestion = `${cause} Compare their task descriptions and clarify which skill should be primary.`;
  } else if (signals.includes('NAME_ONLY_MATCH')) {
    suggestion = `Only name terms matched ${actualSkill}. Compare a mere mention with an explicit invocation and check for distinctive task words.`;
  } else if (code === 'FALSE_TRIGGER') {
    suggestion = `Check which terms in ${actualSkill} also match this unrelated task.`;
  } else if (!expected) {
    suggestion = `No positive terms matched ${expectedSkill}. Check the task words in its name and description.`;
  } else if (suppressed) {
    suggestion = `Review the matched exclusion in ${expectedSkill}; narrow it if it also covers valid requests.`;
  } else if (!selected) {
    suggestion = `Check the matched terms and coverage of ${expectedSkill} before lowering the cutoff.`;
  } else {
    suggestion = `Compare the matches for ${expectedSkill} and ${actualSkill}. Clarify which is the primary task.`;
  }
  return { code, signals, threshold, topGap, expectedRank: expected ? index + 1 : null, candidates, suggestion };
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

export function evaluate(skills, data, options) {
  return evaluateCatalog(prepareCatalog(skills), data, options);
}

export async function evaluateCatalog({ names, catalog, blockedByName }, data, options = {}) {
  const { mode = 'local', concurrency = 3 } = options;
  const samples = normalizeCases(data, names);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer.');
  if (options.explain && mode !== 'local') throw new Error('--explain requires --mode local.');
  const llm = mode === 'llm' ? createLLMRouter(catalog, options) : null;
  if (!samples.length) return null;
  const { route, ...settings } = llm ?? createLocalRouter(catalog, options);
  const decisions = await routePrompts(samples, route, concurrency);
  const cases = samples.map(sample => {
    const { candidates, ...decision } = decisions.get(sample.prompt);
    return { ...sample, ...decision, passed: decision.selectedSkill === sample.expectedSkill };
  });
  const summary = summarize(cases, names);
  const descriptions = options.explain ? new Map(catalog.map(s => [s.name, s.description])) : null;
  for (const failure of summary.collisions) {
    const { expectedSkill } = failure;
    if (expectedSkill !== 'NONE' && blockedByName.has(expectedSkill)) {
      failure.blockedBy = blockedByName.get(expectedSkill);
    }
    if (descriptions) {
      const { candidates } = decisions.get(failure.prompt);
      failure.explanation = explainFailure(failure, candidates, settings.threshold, descriptions);
    }
  }
  return { mode, ...settings, ...summary, cases };
}
