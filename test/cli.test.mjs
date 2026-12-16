import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../src/evaluator.mjs';

const bin = fileURLToPath(new URL('../bin/skill-trigger.mjs', import.meta.url));

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'skill-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function addSkill(root, name, description) {
  const dir = join(root, 'skills', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n# Instructions\n`);
}

function runWithEnv(cwd, env, ...args) {
  try {
    const stdout = execFileSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    return { status: 0, stdout };
  } catch (error) {
    if (!Number.isInteger(error.status)) throw error;
    return error;
  }
}

const run = (cwd, ...args) => runWithEnv(cwd, { ...process.env, NO_COLOR: '1' }, ...args);
const startMarker = '<!-- skill-trigger:start -->';
const endMarker = '<!-- skill-trigger:end -->';
const badge = '[![skill-trigger](https://img.shields.io/badge/skill--trigger-Local%20routing%3A%20100%25-0969da)](https://github.com/fonecc/skill-trigger)';
const review = 'Review code changes when a pull request needs feedback on tests or error handling. Not for release notes.';

test('keeps the short executable and uses the public scoped package for npx', t => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, '@fonecc/skill-trigger');
  assert.deepEqual(pkg.bin, { 'skill-trigger': './bin/skill-trigger.mjs' });
  assert.equal(pkg.publishConfig.access, 'public');
  const root = project(t);
  assert.ok(run(root, '--help').stdout.includes(`npx ${pkg.name} ./skills`));
  assert.ok(run(root).stdout.includes(`npx ${pkg.name} init`));
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.ok(text.includes(`npm install -g ${pkg.name}`), file);
    assert.ok(text.includes(`npx ${pkg.name} ./skills`), file);
    assert.doesNotMatch(text, /\bnpx\s+skill-trigger\b/, file);
  }
});

test('prints English help, version and option errors', t => {
  const root = project(t);
  const help = run(root, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /--mode local\|llm/);
  assert.match(help.stdout, /--min-accuracy <0-100>.*default: 85/);
  assert.match(help.stdout, /--force/);
  assert.doesNotMatch(help.stdout, /\p{Script=Han}/u);
  assert.equal(run(root, '--version').stdout.trim(), JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  for (const option of ['--mode', '--format']) {
    const bad = run(root, option, 'unknown');
    assert.equal(bad.status, 2);
    assert.ok(bad.stderr.includes(`${option} must be`));
  }
});

test('check reports line numbers, audits remaining skills and skips missing default cases', t => {
  const root = project(t);
  addSkill(root, 'broken', 'Use for: diagrams');
  addSkill(root, 'review', 'Review pull requests when a contributor asks for feedback on a patch. Not for releases.');
  const terminal = run(root);
  assert.equal(terminal.status, 1);
  assert.match(terminal.stdout, /Error: .*SKILL\.md:3 .*UNQUOTED_COLON.*Quote the entire value/);
  assert.match(terminal.stdout, /Skills: 2 .*Routing: not evaluated .*Mode: local .*\d+ ms/);
  assert.match(terminal.stdout, /broken\s+\| error/);
  assert.match(terminal.stdout, /review\s+\| pass/);
  assert.doesNotMatch(terminal.stdout, /\p{Script=Han}/u);
  const result = run(root, 'check', '--format', 'json');
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.mode, 'local');
  assert.ok(Number.isInteger(report.durationMs) && report.durationMs >= 0);
  assert.equal(report.skills.length, 2);
  assert.equal(report.skills[0].errors[0].ruleId, 'frontmatter-valid');
  assert.equal(report.skills[0].errors[0].severity, 'error');
  assert.equal(report.skills[1].name, 'review');
  assert.ok(report.skills[1].estimatedTokens > 0);
  assert.equal(report.skills[1].grade, 'A');
  assert.equal(report.skills[1].referenceTokens, 0);
  assert.equal(report.totalAlwaysOnTokens, report.skills.reduce((n, s) => n + s.alwaysOnTokens, 0));
  assert.equal(report.totalEstimatedTokens, report.skills.reduce((n, s) => n + s.estimatedTokens, 0));
  assert.equal(report.evaluation, null);
});

test('init creates two positive and two negative templates per skill and protects edits without --force', t => {
  const root = project(t);
  const dir = join(root, 'workspace');
  addSkill(dir, 'code-review', review);
  addSkill(dir, 'pdf-reader', 'Extract text from PDF files when a user asks to read a scanned document. Not for spreadsheets.');
  const created = run(root, 'init', 'workspace');
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /Created .*trigger-cases\.json with 8 cases\./);
  const file = join(dir, 'evals', 'trigger-cases.json');
  const template = readFileSync(file, 'utf8');
  const { cases } = JSON.parse(template);
  assert.equal(new Set(cases.map(c => c.id)).size, 8);
  assert.deepEqual(cases.map(c => c.expectedSkill), ['code-review', 'code-review', null, null, 'pdf-reader', 'pdf-reader', null, null]);
  for (const c of cases) assert.equal(c.type, c.expectedSkill ? 'positive' : 'negative');
  assert.match(cases[0].prompt, /code-review/);
  assert.match(cases[1].prompt, /pull.*request/);
  assert.match(cases[3].prompt, /release notes/);
  assert.match(cases[5].prompt, /extract.*text/i);
  assert.doesNotMatch(cases[5].prompt, /spreadsheets/);
  assert.match(cases[7].prompt, /spreadsheets/);
  const report = JSON.parse(run(root, 'check', 'workspace', '--format', 'json').stdout);
  assert.equal(report.evaluation.passed, 8);

  writeFileSync(file, 'edited');
  const refused = run(root, 'init', 'workspace');
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /already exists.*--force/);
  assert.equal(readFileSync(file, 'utf8'), 'edited');
  const forced = run(root, 'init', 'workspace', '--force', '--format', 'json');
  assert.equal(JSON.parse(forced.stdout).caseCount, 8);
  assert.equal(readFileSync(file, 'utf8'), template);
  assert.equal(run(root, 'check', '--force').status, 2);
});

test('init preserves mixed-language keywords and respects a custom case path', t => {
  const root = project(t);
  const task = '\u{68c0}\u{67e5}';
  const excluded = '\u{53d1}\u{5e03}\u{516c}\u{544a}';
  addSkill(root, 'request-inspector', `${task} API requests. \u{4e0d}\u{9002}\u{7528}\u{4e8e}${excluded}\u{3002}`);
  const file = join('suite', 'custom.json');
  const result = run(root, 'init', '--eval', file, '--format', 'json');
  assert.equal(JSON.parse(result.stdout).caseCount, 4);
  const { cases } = JSON.parse(readFileSync(join(root, file), 'utf8'));
  assert.ok(cases[1].prompt.includes(task));
  assert.ok(!cases[1].prompt.includes(excluded));
  assert.ok(cases[3].prompt.includes(excluded));
});

test('terminal and Markdown reports show the scorecard and the same copyable badge', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  assert.equal(run(root, 'init').status, 0);
  const report = run(root);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /Skills: 1 .*Local routing.*Mode: local .*\d+ ms/);
  assert.match(report.stdout, /Skill\s+\| Lint \| Est. Always-On \| Est. Body \| Budget Grade \| Recall \|\s+FPR/);
  assert.match(report.stdout, /code-review \| pass .*\| A\s+\| 100\.0% \| 0\.0%/);
  assert.doesNotMatch(report.stdout, /\x1b|Diagnostics|Collision matrix/);
  assert.equal(report.stdout.trimEnd().split('\n').at(-1), `README badge: ${badge}`);
  assert.equal(run(root, '--badge').stdout.trimEnd().split('\n').at(-1), badge);
  const json = runWithEnv(root, { FORCE_COLOR: '1' }, '--format', 'json', '--badge');
  assert.equal(JSON.parse(json.stdout).badge, badge);
  const md = runWithEnv(root, { FORCE_COLOR: '1' }, 'check', '--format', 'markdown');
  assert.equal(md.status, 0, md.stderr);
  assert.ok(md.stdout.includes(badge));
  assert.doesNotMatch(md.stdout, /\x1b|Diagnostics/);
  assert.match(md.stdout, /\| Skill \| Lint \| Est. Always-On \| Est. Body \| Budget Grade \| Recall \| FPR \|/);
  assert.ok(md.stdout.trimEnd().endsWith('<sub>Benchmarked with [skill-trigger](https://github.com/fonecc/skill-trigger) \u{00b7} Mode: local \u{00b7} 4 cases</sub>'));
});

test('reproduces both README scorecards from the sample skills and prompts', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const args = ['test/fixtures/skills', '--strict'];
  const terminal = run(root, ...args);
  assert.equal(terminal.status, 0, terminal.stderr || terminal.stdout);
  assert.match(terminal.stdout, /Skills: 3/);
  assert.match(terminal.stdout, /Accuracy: 12\/12/);
  const markdown = run(root, ...args, '--format', 'markdown', '--badge');
  assert.equal(markdown.status, 0, markdown.stderr);
  const [heading, ...card] = markdown.stdout.trimEnd().split('\n\n');
  const generatedBadge = heading.replace(/^## skill-trigger /, '');
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const [intro] = readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n').split('\n## ', 1);
    assert.match(intro, /^# skill-trigger \u{2014} .+\n/u);
    assert.ok(intro.includes(generatedBadge), `${file} badge is out of date`);
    assert.ok(intro.includes(card.join('\n\n')), `${file} scorecard is out of date`);
  }
});

test('wraps long names without losing text or displacing metrics in an 80-column terminal', t => {
  const root = project(t);
  const name = 'notes-for-a-postgresql-upgrade-in-an-application-monorepo';
  addSkill(root, name, 'Generate an outline for migrating an application to a new version of PostgreSQL.');
  const result = runWithEnv(root, { COLUMNS: '80', NO_COLOR: '1' });
  assert.equal(result.status, 0, result.stderr);
  const table = result.stdout.split('\n\n')[1].split('\n');
  assert.ok(table.every(line => line.length <= 80));
  assert.match(table[2], /pass\s+\d+\s+\d+\s+A\s+-\s+-/);
  assert.equal(table.slice(2).map(line => line.split(/\s+/)[0]).join(''), name);
});

test('fits a full routing summary in 80 columns and wraps slugs at word boundaries', t => {
  const root = project(t);
  const name = 'enterprise-api-contract-review';
  addSkill(root, name, review);
  const dir = join(root, 'skills', name);
  mkdirSync(join(dir, 'references'));
  writeFileSync(join(dir, 'references', 'guide.md'), 'x'.repeat(40000));
  const cases = Array.from({ length: 12 }, () => ({ prompt: `/${name}`, expectedSkill: name }));
  writeFileSync(join(root, 'cases.json'), JSON.stringify(cases));
  const result = runWithEnv(root, { COLUMNS: '80', NO_COLOR: '1' }, '--eval', 'cases.json');
  assert.equal(result.status, 0, result.stderr);
  const [summary, table] = result.stdout.split('\n\n');
  assert.match(summary, /Accuracy: 12\/12 \(100.0%\).*FPR: 0.0%/);
  assert.match(summary, /Est. references \(on demand\): 10000\s+Cutoff:/);
  assert.ok(`${summary}\n${table}`.split('\n').every(line => line.length <= 80));
  assert.match(table, /enterprise-api-\s+pass.*100\.0%\s+0\.0%\ncontract-review$/);
});

test('updates only the marked README block and preserves CRLF, BOM and surrounding text', t => {
  const root = project(t);
  const dir = join(root, 'workspace');
  addSkill(dir, 'code-review', review);
  assert.equal(run(root, 'init', 'workspace').status, 0);
  const readme = join(dir, 'README.md');
  const original = `\u{feff}# Project\r\n\r\n${startMarker}\r\nold result\r\n${endMarker}\r\n\r\nKeep me.`;
  writeFileSync(readme, original);
  const args = ['workspace', '--update-readme', 'README.md', '--format', 'json'];
  const checked = run(root, ...args);
  assert.equal(checked.status, 0, checked.stderr);
  const report = JSON.parse(checked.stdout);
  assert.equal(report.readme.status, 'updated');
  assert.equal(report.badge, badge);
  const card = run(root, 'workspace', '--format', 'markdown').stdout.trimEnd().replaceAll('\n', '\r\n');
  const expected = original.replace('old result', card);
  assert.equal(readFileSync(readme, 'utf8'), expected);
  assert.equal(JSON.parse(run(root, ...args).stdout).readme.status, 'unchanged');
  assert.equal(readFileSync(readme, 'utf8'), expected);
});

test('updating a README from the project root prefers the scanned directory and falls back to its parent', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  const projectReadme = join(root, 'README.md');
  const skillsReadme = join(root, 'skills', 'README.md');
  const original = `# Project\n\n${startMarker}\n${endMarker}\n`;
  const args = ['./skills', '--update-readme', 'README.md', '--format', 'json'];
  writeFileSync(projectReadme, original);
  const result = run(root, ...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).readme.status, 'updated');
  assert.match(readFileSync(projectReadme, 'utf8'), /Benchmarked with/);

  writeFileSync(projectReadme, original);
  writeFileSync(skillsReadme, original);
  assert.equal(run(root, ...args).status, 0);
  assert.match(readFileSync(skillsReadme, 'utf8'), /Benchmarked with/);
  assert.equal(readFileSync(projectReadme, 'utf8'), original);

  writeFileSync(skillsReadme, '# No markers');
  const unmarked = run(root, ...args);
  assert.equal(JSON.parse(unmarked.stdout).readme.status, 'missing-anchors');
  assert.equal(readFileSync(projectReadme, 'utf8'), original);
});

test('never edits an unmarked or ambiguous README and returns an actionable snippet in JSON', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  const file = join(root, 'README.md');
  const args = ['--update-readme', 'README.md'];
  for (const text of ['# Project', startMarker, `${endMarker}\nTitle\n${startMarker}`,
    `${startMarker}${endMarker}${startMarker}${endMarker}`, `~~~html\n${startMarker}\n${endMarker}\n~~~`,
    '\u{feff}```html\r\n' + `${startMarker}\r\n${endMarker}\r\n` + '```\r\n']) {
    writeFileSync(file, text);
    const checked = run(root, ...args, '--format', 'json');
    assert.equal(checked.status, 0, checked.stderr);
    const { readme } = JSON.parse(checked.stdout);
    assert.equal(readme.status, 'missing-anchors');
    assert.match(readme.message, /README unchanged.*Paste/);
    assert.ok(readme.snippet.startsWith(startMarker) && readme.snippet.endsWith(endMarker));
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  const result = run(root, ...args);
  assert.match(result.stdout, /README unchanged/);
  assert.ok(result.stdout.includes(startMarker) && result.stdout.includes(endMarker));
});

test('reads expectedSkills and counts a negative for one skill as a positive for another', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  addSkill(root, 'release-notes', 'Draft release notes when a new version ships. Not for code reviews.');
  const cases = [
    { id: 'review', skill: 'code-review', prompt: 'Review code changes.', shouldActivate: true, expectedSkills: ['code-review'] },
    { id: 'other', skill: 'code-review', prompt: 'Draft release notes.', shouldActivate: false, expectedSkills: ['release-notes'] },
    { id: 'quiet', skill: 'release-notes', prompt: 'Book a train.', shouldActivate: false, expectedSkills: [] },
  ];
  mkdirSync(join(root, 'evals'));
  writeFileSync(join(root, 'evals', 'trigger-cases.json'), JSON.stringify(cases));
  const result = run(root, '--strict', '--format', 'json');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { evaluation } = JSON.parse(result.stdout);
  assert.deepEqual(evaluation.cases.map(c => [c.id, c.expectedSkill, c.type]), [
    ['review', 'code-review', 'positive'], ['other', 'release-notes', 'positive'], ['quiet', 'NONE', 'negative'],
  ]);
  assert.deepEqual([evaluation.tp, evaluation.tn, evaluation.fp, evaluation.fn], [2, 1, 0, 0]);
});

test('custom cases expose static overlap and distinguish it from failed selections', t => {
  const root = project(t);
  addSkill(root, 'report', 'Create weekly reports when users ask for a progress summary. Not for invoices.');
  addSkill(root, 'digest', 'Create weekly reports when users ask for a progress digest. Not for invoices.');
  const cases = [{ id: 'weekly', prompt: 'weekly reports', expectedSkill: 'report', type: 'positive' }];
  const file = join(root, 'custom.json');
  writeFileSync(file, JSON.stringify({ cases }));
  const args = ['check', '--eval', 'custom.json', '--mode', 'local'];
  const report = run(root, ...args, '--format', 'markdown');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /## skill-trigger/);
  assert.match(report.stdout, /Description overlap warning: digest and report/);
  assert.doesNotMatch(report.stdout, /Collision matrix/);
  assert.match(report.stdout, /Accuracy: 1\/1 \(100\.0%\)/);
  assert.doesNotMatch(report.stdout, /\p{Script=Han}/u);
  assert.equal(run(root, ...args, '--strict').status, 1);

  cases.push({ id: 'negative', prompt: 'weekly reports', expectedSkill: null, type: 'negative' });
  writeFileSync(file, JSON.stringify({ cases }));
  const failed = run(root, ...args, '--format', 'json');
  assert.equal(failed.status, 0, failed.stderr);
  const { evaluation } = JSON.parse(failed.stdout);
  assert.equal(evaluation.accuracy, 0.5);
  assert.deepEqual(evaluation.positive, { total: 1, passed: 1, accuracy: 1 });
  assert.deepEqual(evaluation.negative, { total: 1, passed: 0, accuracy: 0 });
  assert.equal(evaluation.collisions.length, 1);
  const matrix = run(root, ...args, '--format', 'markdown');
  assert.match(matrix.stdout, /### Collision matrix/);
  assert.match(matrix.stdout, /\| negative \| NONE \| report \| weekly reports \|/);
  assert.match(matrix.stdout, /\| Skill \| TP \| FP \| FN \| Precision \| Recall \|/);
  assert.match(matrix.stdout, /FPR: 100\.0%/);
  assert.equal(run(root, '--eval', 'missing.json').status, 2);
});

test('reports overlap, unevaluated routing and init hint without an evaluation file', t => {
  const root = project(t);
  const description = 'Audit database schema migrations for compatibility and data loss. Not for API changes.';
  addSkill(root, 'audit', description);
  addSkill(root, 'check', description);
  const result = run(root, '--format', 'json');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.overlaps, [{ skills: ['audit', 'check'], similarity: 1 }]);
  assert.equal(report.evaluation, null);
  assert.match(run(root).stdout, /Routing: not evaluated/);
  assert.equal(report.score, undefined);
  assert.equal(report.grade, undefined);
  assert.match(report.hint, /skill-trigger init/);
  assert.equal(run(root, '--strict').status, 1);
});

test('summarizes missing boundary wording without blocking strict mode', t => {
  const root = project(t);
  addSkill(root, 'review', review);
  addSkill(root, 'menu', 'Draft a weekly meal menu when families request seasonal recipes.');
  const terminal = run(root, '--strict');
  assert.equal(terminal.status, 0, terminal.stdout);
  assert.match(terminal.stdout, /Advisory: no explicit exclusion wording detected in 1\/2/);
  assert.doesNotMatch(terminal.stdout, /\[description-negative-boundary\]/);
  const json = JSON.parse(run(root, '--strict', '--format', 'json').stdout);
  assert.ok(json.skills.find(s => s.name === 'menu').warnings.some(f => f.ruleId === 'description-negative-boundary'));
});

test('strict mode fails on lint warnings even without cases, not on a clean untested skill', t => {
  const root = project(t);
  addSkill(root, 'review', 'Review changes when a pull request needs feedback.');
  assert.equal(run(root).status, 0);
  const warned = run(root, '--strict', '--min-accuracy', '0', '--format', 'json');
  assert.equal(warned.status, 1);
  assert.equal(JSON.parse(warned.stdout).skills[0].warnings[0].ruleId, 'description-length');
  addSkill(root, 'review', review);
  assert.equal(run(root, '--strict', '--min-accuracy', '100').status, 0);
});

test('applies the accuracy floor only in strict mode and accepts an exact boundary', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  const file = join(root, 'cases.json');
  const args = ['check', '--eval', 'cases.json', '--format', 'json'];
  const cases = Array.from({ length: 20 }, (_, i) => ({
    prompt: i < 17 ? 'Use code-review.' : 'Book a hotel.', expectedSkill: 'code-review',
  }));
  writeFileSync(file, JSON.stringify(cases));
  const boundary = run(root, ...args, '--strict');
  assert.equal(boundary.status, 0, boundary.stderr);
  assert.equal(JSON.parse(boundary.stdout).evaluation.accuracy, 0.85);
  assert.equal(run(root, ...args, '--strict', '--min-accuracy', '85.1').status, 1);
  cases[0].prompt = 'Book a hotel.';
  writeFileSync(file, JSON.stringify(cases));
  const loose = run(root, ...args, '--min-accuracy', '100');
  assert.equal(loose.status, 0);
  assert.equal(JSON.parse(loose.stdout).ok, true);
  const strict = run(root, ...args, '--strict');
  assert.equal(strict.status, 1);
  const report = JSON.parse(strict.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.evaluation.accuracy, 0.8);
  assert.equal(report.minAccuracy, 85);
  assert.equal(run(root, ...args, '--strict', '--min-accuracy', '80').status, 0);
  assert.match(run(root, '--eval', 'cases.json', '--strict').stdout, /below the required 85%/);
  for (const value of ['-1', '101', 'NaN', 'Infinity', '']) {
    const invalid = run(root, `--min-accuracy=${value}`);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /--min-accuracy/);
  }
});

test('badge labels local routing accuracy', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  const cases = Array.from({ length: 20 }, (_, i) => ({
    prompt: i < 3 ? 'Use code-review.' : 'Make lunch.', expectedSkill: i < 4 ? 'code-review' : null,
  }));
  writeFileSync(join(root, 'cases.json'), JSON.stringify(cases));
  const result = run(root, '--eval', 'cases.json', '--badge', '--format', 'json');
  const report = JSON.parse(result.stdout);
  assert.equal(report.evaluation.accuracy, 0.95);
  assert.equal(report.badge, '[![skill-trigger](https://img.shields.io/badge/skill--trigger-Local%20routing%3A%2095%25-0969da)](https://github.com/fonecc/skill-trigger)');
});

test('diagnoses all three routing failures without publishing prompts in a README', t => {
  const root = project(t);
  addSkill(root, 'code-review', review);
  addSkill(root, 'pdf-reader', 'Extract text from PDF files when users read scanned documents. Not for patch reviews.');
  const prompt = 'Private | request\n</details>';
  writeFileSync(join(root, 'cases.json'), JSON.stringify([
    { id: 'miss', prompt, expectedSkill: 'code-review' },
    { id: 'extra', prompt: 'Use pdf-reader.', expectedSkill: null },
    { id: 'wrong', prompt: 'Use code-review.', expectedSkill: 'pdf-reader' },
  ]));
  const args = ['--eval', 'cases.json'];
  const terminal = run(root, ...args);
  assert.equal(terminal.status, 0);
  assert.match(terminal.stdout, /Collision matrix \(3\)/);
  assert.match(terminal.stdout, /miss .*Expected: code-review .*Actual: NONE/);
  assert.match(terminal.stdout, /Fix: .*keywords.*code-review/);
  assert.match(terminal.stdout, /Fix: .*Not for .*pdf-reader/);
  assert.match(terminal.stdout, /Fix: .*pdf-reader.*exclude it from code-review/);
  assert.match(terminal.stdout, /code-review\s+\| pass .*\|\s+0\.0% \|\s+50\.0%/);
  assert.match(terminal.stdout, /pdf-reader\s+\| pass .*\|\s+0\.0% \|\s+50\.0%/);
  const md = run(root, ...args, '--format', 'markdown');
  assert.ok(md.stdout.includes('Private \\| request &lt;/details&gt;'));
  const file = join(root, 'README.md');
  writeFileSync(file, `${startMarker}\n${endMarker}`);
  const strict = run(root, ...args, '--strict', '--update-readme', 'README.md', '--format', 'json');
  assert.equal(strict.status, 1);
  const json = JSON.parse(strict.stdout);
  assert.equal(json.evaluation.collisions[0].prompt, prompt);
  assert.equal(json.readme.status, 'updated');
  const updated = readFileSync(file, 'utf8');
  assert.match(updated, /Local%20routing%3A%200%25-0969da/);
  assert.doesNotMatch(updated, /Private|Collision matrix|SKILL\.md|\d+ ms/);
});

test('honors --threshold and exits cleanly with an export hint when the selected key is missing', t => {
  const root = project(t);
  addSkill(root, 'review', 'Review code changes when the user requests feedback on a pull request.');
  assert.equal(run(root, 'init').status, 0);
  const blocked = run(root, '--threshold', '9999', '--strict', '--format', 'json');
  assert.equal(blocked.status, 1);
  const { evaluation } = JSON.parse(blocked.stdout);
  assert.equal(evaluation.threshold, 9999);
  assert.equal(evaluation.collisions[0].actualSkill, 'NONE');
  assert.equal(run(root, '--threshold', 'NaN').status, 2);
  const missing = runWithEnv(root, { GEMINI_API_KEY: '' }, '--mode', 'llm', '--provider', 'gemini');
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.trim().split('\n').length, 1);
  assert.match(missing.stderr, /export GEMINI_API_KEY=/);
});

test('validates LLM configuration even when there are no cases to send', t => {
  const root = project(t);
  const runLlm = (env, ...args) => runWithEnv(root, env, '--mode', 'llm', ...args);
  const missing = runLlm({});
  assert.equal(missing.status, 2);
  assert.match(missing.stderr.trim(), /^skill-trigger: .*export OPENAI_API_KEY=.*$/);
  const env = { OPENAI_API_KEY: 'test' };
  const empty = runLlm(env, '--cmd', '');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /requires --cmd/);
  const configured = runLlm(env);
  assert.equal(configured.status, 0);
  assert.match(configured.stdout, /Mode: llm:gpt-4o-mini/);
  assert.match(configured.stdout, /skill-trigger init/);
});

test('routes mixed Chinese and English queries by description, not by skill name', t => {
  const root = project(t);
  const name = 'request-inspector';
  const inspect = '\u{68c0}\u{67e5}';
  const errorHandling = '\u{9519}\u{8bef}\u{5904}\u{7406}';
  const query = `\u{8bf7}${inspect}API${errorHandling}\u{3002}`;
  const description = `Use when developers ask to ${inspect} api ${errorHandling} for incoming HTTP requests.`;
  addSkill(root, name, description);
  const cases = [
    { skill: name, query, shouldTrigger: true },
    { skill: name, query: 'Write an API tutorial.', shouldTrigger: false },
  ];
  writeFileSync(join(root, 'cases.json'), JSON.stringify({ cases }));
  const args = ['check', '--strict', '--eval', 'cases.json', '--badge'];
  const result = run(root, ...args, '--format', 'json');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { skills, evaluation, badge } = JSON.parse(result.stdout);
  assert.equal(skills[0].name, name);
  assert.equal(skills[0].dirName, name);
  assert.equal(skills[0].frontmatter.description, description);
  assert.equal(evaluation.cases[0].selectedSkill, name);
  assert.equal(evaluation.cases[1].selectedSkill, 'NONE');
  assert.equal(evaluation.cases[0].prompt, query);
  assert.match(badge, /skill--trigger-Local%20routing%3A%20100%25-0969da/);
  const terminal = run(root, ...args);
  assert.ok(terminal.stdout.includes(name));
  assert.match(terminal.stdout, /Accuracy: 2\/2 \(100\.0%\)/);
});

test('local routing ignores excluded tasks in English and Chinese descriptions', async () => {
  const release = '\u{53d1}\u{5e03}\u{516c}\u{544a}';
  const notFor = '\u{4e0d}\u{9002}\u{7528}\u{4e8e}';
  const description = `Not for release announcements. Review code changes when a patch needs feedback. ${notFor}${release}\u{3002}`;
  const skill = { name: 'inspector', frontmatter: { description }, errors: [] };
  const result = await evaluate([skill], [
    { skill: skill.name, query: 'Draft release announcements.', shouldTrigger: false },
    { skill: skill.name, query: release, shouldTrigger: false },
    { skill: skill.name, query: 'Review code changes.', shouldTrigger: true },
  ], { mode: 'local' });
  assert.equal(result.passed, 3);
});

test('shows the three token budgets and highlights grade D only in formatted reports', t => {
  const root = project(t);
  const dir = join(root, 'skills', 'review');
  mkdirSync(join(dir, 'references'), { recursive: true });
  writeFileSync(join(dir, 'references', 'notes.md'), 'abcd');
  const description = 'Review the code when a maintainer requests feedback on a patch.';
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: review\ndescription: ${description}\n---\n${'a'.repeat(28004)}`);
  const terminal = runWithEnv(root, { FORCE_COLOR: '1' });
  assert.equal(terminal.status, 0, terminal.stderr);
  assert.match(terminal.stdout, /\x1b\[31mD\x1b\[0m/);
  assert.match(terminal.stdout, /Est. always-on: \d+ .*Est. body: 7001 .*Est. references \(on demand\): 1/);
  const plain = runWithEnv(root, { FORCE_COLOR: '1', NO_COLOR: '1' });
  assert.doesNotMatch(plain.stdout, /\x1b/);
  assert.match(plain.stdout, /Budget D \(estimated\).*references\//);
  const [header, row] = plain.stdout.split('\n').filter(line => /^(?:Skill |review )/.test(line));
  const positions = text => [...text.matchAll(/\|/g)].map(match => match.index);
  assert.deepEqual(positions(row), positions(header));
  const markdown = run(root, '--format', 'markdown');
  assert.match(markdown.stdout, /Budget D \(estimated\)/);
  assert.doesNotMatch(markdown.stdout, /\x1b/);
  const json = run(root, '--format', 'json');
  assert.equal(JSON.parse(json.stdout).skills[0].grade, 'D');
});

test('LLM mode sends only the catalog and prompt once per distinct prompt', async t => {
  const catalog = [{ name: 'a', description: 'Draw' }, { name: 'b', description: 'Write' }];
  const skills = catalog.map(frontmatter => ({ name: frontmatter.name, frontmatter, body: 'private', errors: [] }));
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    const payload = JSON.parse(options.body);
    assert.match(payload.model, /^claude-haiku-/);
    assert.deepEqual(JSON.parse(payload.messages[0].content), { catalog, prompt: 'Draw' });
    assert.doesNotMatch(options.body, /private|shouldTrigger|shouldActivate|expectedSkill/);
    const text = JSON.stringify({ selectedSkill: 'a', confidence: 0.9, reason: 'Matches the drawing skill.' });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
  });
  const result = await evaluate(skills, [
    { id: 'a1', prompt: 'Draw', expectedSkill: 'a', type: 'positive' },
    { id: 'a2', prompt: 'Draw', skill: 'b', shouldActivate: false, expectedSkills: ['a'] },
  ], { mode: 'llm', env: { ANTHROPIC_API_KEY: 'test' } });
  assert.equal(result.passed, 2);
  assert.equal(request.mock.callCount(), 1);
});
