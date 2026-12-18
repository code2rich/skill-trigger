import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { discoverSkills } from '../../src/discover.mjs';
import { evaluate, routingCatalog } from '../../src/evaluator.mjs';
import { boundaryAdvisory, lintSkills } from '../../src/lint-tokens.mjs';
import { createLocalRouter, descriptionOverlaps } from '../../src/router-local.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: { psych: { type: 'boolean' }, json: { type: 'boolean' } } });
assert.equal(positionals.length, 1, 'Usage: node benchmarks/ecosystem/run.mjs <checkouts> [--psych] [--json]');
const [base] = positionals;
const read = file => readFileSync(file, 'utf8');
const load = file => JSON.parse(read(new URL(file, import.meta.url)));
const sources = load('sources.json');
const pairs = load('pairs.json');
const negatives = load('negatives.json');
const probes = load('probes.json');
const raw = {};
for (const [repo, { commit, sets }] of Object.entries(sources)) {
  const dir = join(base, repo.split('/')[0]);
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), commit, `Wrong revision: ${repo}`);
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', `Dirty checkout: ${repo}`);
  for (const [set, path] of Object.entries(sets)) raw[set] = discoverSkills(join(dir, path));
}

const catalogs = {};
const routers = {};
const inventory = {};
const slashFailures = {};
const all = Object.values(raw).flat();
// Concatenating filtered catalogs would bypass duplicate-name handling.
for (const [set, files] of Object.entries({ ...raw, merged: all })) {
  const skills = lintSkills(files);
  const catalog = routingCatalog(skills);
  catalogs[set] = catalog;
  routers[set] = createLocalRouter(catalog, { explain: true });
  slashFailures[set] = catalog.map(s => s.name).filter(name => routers[set].route(`/${name}`).selectedSkill !== name);
  const errors = skills.flatMap(s => s.errors);
  inventory[set] = {
    files: files.length, eligible: catalog.length, errorFiles: skills.filter(s => s.errors.length).length,
    errors: errors.length, invalidFields: files.flatMap(s => s.errors).filter(e => e.code === 'INVALID_FIELD').length,
    nameErrors: errors.filter(e => e.ruleId === 'name-format').length,
    duplicates: errors.filter(e => e.ruleId === 'duplicate-name').length,
    budgetD: skills.filter(s => s.grade === 'D').length,
    advisory: skills.filter(s => s.warnings.some(w => w.ruleId === boundaryAdvisory)).length,
    overlaps: descriptionOverlaps(catalog).length, slashHits: catalog.length - slashFailures[set].length,
  };
}

function bilingual(set, tasks, controls = []) {
  return [...tasks, ...controls].flatMap(([label, en, zh], index) => {
    const positive = index < tasks.length;
    if (!positive) assert(['mention', 'unrelated'].includes(label));
    return ['en', 'zh'].map(lang => ({
      id: `${set}-${index + 1}-${lang}`, set, lang, group: positive ? 'positive' : label,
      prompt: lang === 'en' ? en : zh, expectedSkill: positive ? label : 'NONE',
    }));
  });
}

async function replay(catalog, samples) {
  // Normalize against eligible names, not discovered names. A blocked target must fail validation.
  const { cases, collisions, threshold } = await evaluate(catalog, samples, { explain: true });
  const failures = new Map(collisions.map(c => [c.id, c.explanation]));
  return cases.map(({ id, selectedSkill, passed, score }, i) => {
    assert.equal(id, samples[i].id);
    return { selectedSkill, passed, score, threshold, explanation: failures.get(id) };
  });
}

async function compare(samples) {
  const merged = await replay(catalogs.merged, samples);
  const single = new Map();
  for (const set of new Set(samples.map(s => s.set))) {
    const subset = samples.filter(s => s.set === set);
    const decisions = await replay(catalogs[set], subset);
    subset.forEach((s, i) => single.set(s.id, decisions[i]));
  }
  return samples.map((s, i) => ({ ...s, single: single.get(s.id), merged: merged[i] }));
}

function stats(decisions) {
  const failures = decisions.filter(d => !d.passed);
  const wrong = failures.filter(d => d.explanation.code === 'WRONG_SKILL').length;
  const falseTriggers = failures.filter(d => d.explanation.code === 'FALSE_TRIGGER').length;
  const missed = failures.filter(d => d.selectedSkill === 'NONE').length;
  assert.equal(failures.length, wrong + missed + falseTriggers);
  const firstBelow = failures.filter(d => d.selectedSkill === 'NONE' && d.score > 0 && d.explanation.expectedRank === 1).length;
  return { total: decisions.length, correct: decisions.length - failures.length, missed, wrong, falseTriggers, firstBelow };
}

function paired(rows) {
  const changed = rows.filter(r => r.single.selectedSkill !== r.merged.selectedSkill);
  return { total: rows.length, single: rows.filter(r => r.single.passed).length, merged: rows.filter(r => r.merged.passed).length,
    changed: changed.length, gained: changed.filter(r => r.merged.passed).length, lost: changed.filter(r => r.single.passed).length };
}

const samples = Object.entries(pairs).flatMap(([set, tasks]) => bilingual(set, tasks, negatives[set]));
assert.deepEqual(Object.keys(pairs).sort(), Object.keys(negatives).sort());
assert.equal(new Set(samples.map(s => s.prompt.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim())).size,
  samples.length, 'Repeated request');
const natural = await compare(samples);
const positive = natural.filter(s => s.group === 'positive');
const groups = {
  all: natural, positive,
  enPositive: positive.filter(s => s.lang === 'en'),
  zhPositive: positive.filter(s => s.lang === 'zh'),
  zhNoAsciiLetters: positive.filter(s => s.lang === 'zh' && !/[a-z]/i.test(s.prompt)),
  mention: natural.filter(s => s.group === 'mention'),
  unrelated: natural.filter(s => s.group === 'unrelated'),
};
// A different winner may be outside the top two retained by the failure reporter.
function variants({ route, threshold }, prompt) {
  const { score, selectedSkill, candidates } = route(prompt);
  const at = scale => score > 0 && score >= threshold * scale ? candidates[0].name : 'NONE';
  assert.equal(at(1), selectedSkill);
  function removeBonus(onlyNameTerms) {
    let best = 'NONE', high = 0;
    for (const c of candidates) {
      const remove = !c.invocationBonus && (!onlyNameTerms || c.nameOnly);
      const value = remove ? c.score - c.nameBonus * (1 - c.penalty) : c.score;
      if (value > high || (value === high && c.name < best)) {
        high = value;
        best = c.name;
      }
    }
    return high > 0 && high >= threshold ? best : 'NONE';
  }
  return { selectedSkill, lower: at(5 / 6), higher: at(7 / 6),
    noImplicitName: removeBonus(false), noNameOnly: removeBonus(true) };
}

const metrics = {};
const sensitivity = {};
for (const scope of ['single', 'merged']) {
  for (const [group, rows] of Object.entries(groups)) metrics[`${scope}:${group}`] = stats(rows.map(s => s[scope]));
  const trials = natural.map(row => {
    const decisions = variants(routers[scope === 'single' ? row.set : 'merged'], row.prompt);
    assert.equal(decisions.selectedSkill, row[scope].selectedSkill);
    return { expected: row.expectedSkill, passed: row[scope].passed, ...decisions };
  });
  for (const variant of ['lower', 'higher', 'noImplicitName', 'noNameOnly']) {
    const failed = trials.filter(t => t[variant] !== t.expected);
    const missed = failed.filter(t => t[variant] === 'NONE').length;
    const falseTriggers = failed.filter(t => t.expected === 'NONE').length;
    sensitivity[`${scope}:${variant}`] = { correct: trials.length - failed.length, missed,
      wrong: failed.length - missed - falseTriggers, falseTriggers,
      gained: trials.filter(t => !t.passed && t[variant] === t.expected).length, lost: failed.filter(t => t.passed).length };
  }
}
const bySet = { all: paired(natural) };
for (const set of Object.keys(pairs)) bySet[set] = paired(natural.filter(r => r.set === set));

// Upstream workflow fixtures are not normalized trigger labels. Use only the query and the parent skill.
const upstreamCases = [];
for (const { name } of catalogs.codex.filter(s => s.name.startsWith('notion-'))) {
  const dir = join(base, 'openai', sources['openai/skills'].sets.codex, name, 'evaluations');
  for (const file of readdirSync(dir).sort().filter(f => f.endsWith('.json'))) {
    const { query, skills } = JSON.parse(read(join(dir, file)));
    assert.equal(`notion-${skills[0]}`, name);
    upstreamCases.push({ id: file, set: 'codex', prompt: query, expectedSkill: name, skills });
  }
}
for (const [id, expectedSkill] of Object.entries({
  'subagent-driven-development-please': 'subagent-driven-development', 'use-systematic-debugging': 'systematic-debugging',
  'please-use-brainstorming': 'brainstorming', 'mid-conversation-execute-plan': 'subagent-driven-development',
})) {
  const prompt = read(join(base, 'obra', 'tests/explicit-skill-requests/prompts', `${id}.txt`)).trim();
  upstreamCases.push({ id, set: 'superpowers', prompt, expectedSkill });
}
const upstream = await compare(upstreamCases);

// No single correct provider for a shared intent. Show decisions rather than grading them.
const shared = probes.shared.flatMap(([targets, en, zh]) => [en, zh].map((prompt, i) => {
  const single = {};
  for (const [set, target] of Object.entries(targets)) {
    assert(catalogs[set].some(s => s.name === target), `Missing probe target ${set}/${target}`);
    single[set] = routers[set].route(prompt).selectedSkill;
  }
  const { selectedSkill, candidates } = routers.merged.route(prompt);
  const eligible = catalogs.merged.filter(s => Object.values(targets).includes(s.name)).map(s => s.name);
  return { lang: i ? 'zh' : 'en', prompt, targets, single, eligible, merged: selectedSkill, top: candidates.slice(0, 2) };
}));

const nameProbes = {};
for (const [group, examples] of Object.entries(probes.names)) {
  const cases = examples.map(([set, target, prompt]) => {
    assert(target === null || catalogs[set].some(s => s.name === target), `Missing probe target ${set}/${target}`);
    const { selectedSkill, noImplicitName, noNameOnly } = variants(routers[set], prompt);
    return { set, prompt, expected: target ?? 'NONE', selectedSkill, noImplicitName, noNameOnly };
  });
  const correct = key => cases.filter(c => c[key] === c.expected).length;
  nameProbes[group] = { total: cases.length, current: correct('selectedSkill'),
    noImplicitName: correct('noImplicitName'), noNameOnly: correct('noNameOnly'), cases };
}

async function workspace(catalog) {
  const tasks = bilingual('workspace', probes.workspace);
  const eligible = tasks.filter(t => catalog.some(s => s.name === t.expectedSkill));
  const decisions = eligible.length ? await replay(catalog, eligible) : [];
  return { blocked: tasks.length - eligible.length, ...stats(decisions),
    cases: eligible.map((s, i) => ({ ...s, ...decisions[i] })) };
}

const control = { production: await workspace(catalogs.workspace) };
if (values.psych) {
  // Only parsing differs in this control. Name checks, duplicate checks and routing still apply.
  const script = String.raw`
    docs = JSON.parse(STDIN.read).map do |source|
      header = source.split(/^---[ \t]*\r?$/, 3).fetch(1)
      doc = Psych.safe_load(header)
      raise 'missing required string' unless %w[name description].all? { |k| doc[k].is_a?(String) && !doc[k].strip.empty? }
      doc
    end
    puts JSON.generate({version: Psych::VERSION, docs: docs})`;
  const { version, docs } = JSON.parse(execFileSync('ruby', ['--disable-gems', '-rjson', '-rpsych', '-e', script], {
    input: JSON.stringify(all.map(s => s.source)), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }));
  assert.equal(docs.length, all.length);
  const ref = new Map(all.map((s, i) => [s, { ...s, frontmatter: docs[i], name: docs[i].name, errors: [] }]));
  const catalogFor = files => routingCatalog(lintSkills(files.map(s => ref.get(s))));
  const workspaceCatalog = catalogFor(raw.workspace);
  const mergedCatalog = catalogFor(all);
  const restored = await replay(mergedCatalog, samples);
  control.restoredMerged = { ...stats(restored),
    gained: restored.filter((d, i) => d.passed && !natural[i].merged.passed).length,
    lost: restored.filter((d, i) => !d.passed && natural[i].merged.passed).length };
  control.yaml = {
    version, parsed: docs.length, eligibleMerged: mergedCatalog.length,
    eligibleVercel: catalogFor(raw.vercel).length, eligibleWorkspace: workspaceCatalog.length,
    workspaceBins: raw.workspace.filter(s => Array.isArray(ref.get(s).frontmatter.metadata?.openclaw?.requires?.bins)).length,
    fieldDifferences: all.filter((s, i) => s.frontmatter.name !== docs[i].name || s.frontmatter.description !== docs[i].description).map(s => s.name),
    directoryMismatch: all.filter((s, i) => docs[i].name !== s.dirName).map(s => s.name),
    withHan: docs.filter(d => /\p{Script=Han}/u.test(`${d.name} ${d.description}`)).length,
  };
  control.independent = await workspace(workspaceCatalog);
}

const runtime = { node: process.version, icu: process.versions.icu };
const overlaps = descriptionOverlaps(catalogs.merged);
if (values.json) {
  console.log(JSON.stringify({ runtime, inventory, slashFailures, overlaps, metrics, bySet, sensitivity, natural, upstream, shared, nameProbes, control }, null, 2));
} else {
  console.log(runtime);
  console.table(inventory);
  console.log('Merged description overlaps:', overlaps);
  console.log('Synthetic paired requests (same primary target in both catalogs)');
  console.table(metrics);
  console.table(bySet);
  console.log('Single-variable comparisons with defaults');
  console.table(sensitivity);
  console.log('Separate name probes (correct by group)');
  console.table(nameProbes, ['total', 'current', 'noImplicitName', 'noNameOnly']);
  console.log('Upstream queries (separate probes)');
  console.table(upstream.map(r => ({ id: r.id, target: r.expectedSkill, single: r.single.selectedSkill, merged: r.merged.selectedSkill })));
  console.log('Shared intents (ungraded)');
  console.table(shared.map(r => ({ lang: r.lang, targets: Object.values(r.targets).join(' / '), single: Object.values(r.single).join(' / '),
    eligible: r.eligible.length, merged: r.merged })));
  if (control.yaml) {
    console.log('Independent YAML parse:', control.yaml);
    console.log('Same paired requests on the independently parsed merged catalog:', control.restoredMerged);
  }
  console.log('Workspace positives (blocked cases are not evaluated)');
  for (const name of ['production', 'independent']) {
    if (!control[name]) continue;
    const { cases, ...counts } = control[name];
    console.log(name, counts);
  }
}
