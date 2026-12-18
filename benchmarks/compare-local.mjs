// Offline, one change at a time. Replay scores, never modify the shipped router.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { discoverSkills } from '../src/discover.mjs';
import { routingCatalog } from '../src/evaluator.mjs';
import { normalizeCases, readCases } from '../src/evals.mjs';
import { lintSkills } from '../src/lint-tokens.mjs';
import { createLocalRouter, tokenize } from '../src/router-local.mjs';

const here = path => fileURLToPath(new URL(path, import.meta.url));
const catalogAt = dir => routingCatalog(lintSkills(discoverSkills(dir)));
const args = process.argv.slice(2);
const holdout = args.includes('--holdout');
const [official] = args.filter(arg => arg !== '--holdout');

// Only probe directional prompts. Do not infer aliases, file types or new candidates.
function direction(prompt) {
  const parts = /^(?:turn|convert|transform) (.+?) (?:into|to) (.+)/iu.exec(prompt)
    ?? /^(?:i have|use|using) (.+?) as (?:source(?: material)?|input|reference|background)(?:[,;]| and) (?:create|deliver|draft|build|make|produce|generate) (.+)/iu.exec(prompt)
    ?? /^(?:把|将|用)(.+?)(?:转(?:换)?[成为]|(?:当作|作为)(?:素材|输入|参考|背景)[，,]?(?:做|制作|生成|交付))(.+)/u.exec(prompt);
  if (!parts) return null;
  return { source: new Set(tokenize(parts[1])), target: new Set(tokenize(parts[2])) };
}

// Only the source-veto change improved both development catalogs without regressions.
const variants = [
  { name: 'default' },
  { name: 'half source veto', adjust(c, roles) {
    if (!roles || c.penalty !== 1) return c.score;
    const sourceOnly = tokenize(c.exclusion).every(t => roles.source.has(t) && !roles.target.has(t));
    return sourceOnly ? c.scoreBeforeExclusion * 0.5 : c.score;
  } },
];
if (!holdout) variants.push(
  { name: 'no implicit name bonus', adjust: c => c.invocationBonus ? c.score : c.score - c.nameBonus * (1 - c.penalty) },
  { name: 'target bonus', adjust(c, roles, cutoff) {
    if (!roles) return c.score;
    const targetHit = c.matchedTerms.some(word => tokenize(word).some(t => roles.target.has(t) && !roles.source.has(t)));
    return targetHit ? c.score + 0.5 * cutoff * (1 - c.penalty) : c.score;
  } },
  { name: 'lower cutoff', scale: 5 / 6 },
  { name: 'higher cutoff', scale: 7 / 6 },
);

function compare(label, catalog, data) {
  const cases = normalizeCases(data, new Set(catalog.map(s => s.name)));
  const { route, threshold } = createLocalRouter(catalog, { explain: true });
  const rows = cases.map(({ prompt, expectedSkill }) => ({ ...route(prompt), roles: direction(prompt), expectedSkill }));
  const negatives = rows.filter(r => r.expectedSkill === 'NONE').length;
  console.log(`${label} (${holdout ? 'holdout' : 'development'}): ${catalog.length} skills, ${rows.length - negatives} positive, ${negatives} negative`);
  console.table(variants.map(({ name, adjust, scale = 1 }) => {
    let wins = 0, losses = 0, missed = 0, wrong = 0, falseTriggers = 0, changed = 0;
    for (const { candidates, selectedSkill, expectedSkill, roles } of rows) {
      let best = 'NONE', high = 0;
      for (const c of candidates) {
        const score = adjust ? adjust(c, roles, threshold) : c.score;
        if (score > high || (score === high && c.name < best)) {
          high = score;
          best = c.name;
        }
      }
      const picked = high > 0 && high >= threshold * scale ? best : 'NONE';
      if (name === 'default') assert.equal(picked, selectedSkill, 'Score replay must agree with the router');
      if (picked !== selectedSkill) changed++;
      if (picked === expectedSkill) {
        if (picked !== selectedSkill) wins++;
      } else {
        if (selectedSkill === expectedSkill) losses++;
        if (expectedSkill === 'NONE') falseTriggers++;
        else if (picked === 'NONE') missed++;
        else wrong++;
      }
    }
    const correct = rows.length - missed - wrong - falseTriggers;
    return { name, correct: `${correct}/${rows.length}`, missed, wrong, falseTriggers, changed, wins, losses };
  }));
}

const mixed = JSON.parse(readFileSync(here('mixed-routing-cases.json'), 'utf8'));
compare('Mixed', [...catalogAt(here('../test/fixtures/skills')), ...mixed.catalog],
  holdout ? readCases(here('mixed-routing-holdout.json')) : mixed.cases);
if (official) {
  const files = holdout ? ['holdout'] : ['cases', 'validation'];
  compare('Official catalog', catalogAt(official), files.flatMap(file => readCases(here(`official-routing-${file}.json`))));
}
