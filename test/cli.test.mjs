import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('prints English help, version and option errors', t => {
  const root = project(t);
  const help = run(root, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /--mode local\|llm/);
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
  assert.match(terminal.stdout, /Skills: 2 .*Estimated tokens:/);
  assert.doesNotMatch(terminal.stdout, /\p{Script=Han}/u);
  const result = run(root, 'check', '--format', 'json');
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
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

test('init creates runnable cases without overwriting them and README updates are idempotent', t => {
  const root = project(t);
  const dir = join(root, 'workspace');
  addSkill(dir, 'pdf-reader', 'Extract text from PDF files when the user asks to read a scanned document.');
  const created = run(root, 'init', 'workspace');
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /Created .*trigger-cases\.json with 2 cases\./);
  const file = join(dir, 'evals', 'trigger-cases.json');
  const template = readFileSync(file, 'utf8');
  assert.doesNotMatch(template, /\p{Script=Han}/u);
  assert.deepEqual(JSON.parse(template).cases, [
    { id: 'case-1', prompt: 'Use pdf-reader.', expectedSkill: 'pdf-reader', type: 'positive' },
    { id: 'case-2', prompt: 'What is 17 + 25?', expectedSkill: null, type: 'negative' },
  ]);
  assert.notEqual(run(root, 'init', 'workspace').status, 0);
  assert.equal(readFileSync(file, 'utf8'), template);

  const readme = join(dir, 'README.md');
  writeFileSync(readme, '# PDF\r\n');
  const args = ['workspace', '--format', 'json', '--badge', '--update-readme', 'README.md'];
  const checked = run(root, ...args);
  assert.equal(checked.status, 0, checked.stderr);
  const { evaluation, badge } = JSON.parse(checked.stdout);
  assert.equal(evaluation.passed, 2);
  assert.equal(evaluation.accuracy, 1);
  assert.match(badge, /!\[skill-trigger\].*100%25/);
  assert.equal(run(root, ...args).status, 0);
  assert.equal(readFileSync(readme, 'utf8'), `# PDF\r\n\r\n${badge}\r\n`);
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
  assert.match(report.stdout, /Trigger accuracy \(local\): 1\/1/);
  assert.doesNotMatch(report.stdout, /\p{Script=Han}/u);
  assert.equal(run(root, ...args, '--strict').status, 1);

  cases.push({ id: 'negative', prompt: 'weekly reports', expectedSkill: null, type: 'negative' });
  writeFileSync(file, JSON.stringify({ cases }));
  const failed = run(root, ...args, '--format', 'json');
  assert.equal(failed.status, 1);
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

test('reports overlap, fallback score and init hint without an evaluation file', t => {
  const root = project(t);
  const description = 'Audit database schema migrations for compatibility and data loss. Not for API changes.';
  addSkill(root, 'audit', description);
  addSkill(root, 'check', description);
  const result = run(root, '--format', 'json');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.overlaps, [{ skills: ['audit', 'check'], similarity: 1 }]);
  assert.equal(report.score, 100);
  assert.equal(report.grade, 'A+');
  assert.match(report.hint, /skill-trigger init/);
  assert.equal(run(root, '--strict').status, 1);
});

test('honors --threshold and exits cleanly with an export hint when the selected key is missing', t => {
  const root = project(t);
  addSkill(root, 'review', 'Review code changes when the user requests feedback on a pull request.');
  assert.equal(run(root, 'init').status, 0);
  const blocked = run(root, '--threshold', '9999', '--format', 'json');
  assert.equal(blocked.status, 1);
  const { evaluation } = JSON.parse(blocked.stdout);
  assert.equal(evaluation.threshold, 9999);
  assert.equal(evaluation.collisions[0].actualSkill, 'NONE');
  assert.equal(run(root, '--threshold', 'NaN').status, 2);
  const missing = spawnSync(process.execPath, [bin, '--mode', 'llm', '--provider', 'gemini'], {
    cwd: root, encoding: 'utf8', env: { GEMINI_API_KEY: '' },
  });
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.trim().split('\n').length, 1);
  assert.match(missing.stderr, /export GEMINI_API_KEY=/);
});

test('validates LLM configuration even when there are no cases to send', t => {
  const root = project(t);
  const runLlm = (env, ...args) => spawnSync(process.execPath, [bin, '--mode', 'llm', ...args], {
    cwd: root, encoding: 'utf8', env,
  });
  const missing = runLlm({});
  assert.equal(missing.status, 2);
  assert.match(missing.stderr.trim(), /^skill-trigger: .*export OPENAI_API_KEY=.*$/);
  const env = { OPENAI_API_KEY: 'test' };
  const empty = runLlm(env, '--cmd', '');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /requires --cmd/);
  const configured = runLlm(env);
  assert.equal(configured.status, 0);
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
  assert.match(badge, /skill--trigger-100%25-brightgreen/);
  const terminal = run(root, ...args);
  assert.ok(terminal.stdout.includes(name));
  assert.match(terminal.stdout, /Positive cases triggered: 1\/1/);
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
  const terminal = spawnSync(process.execPath, [bin], {
    cwd: root, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '1', NO_COLOR: '' },
  });
  assert.equal(terminal.status, 0, terminal.stderr);
  assert.match(terminal.stdout, /Token grade: \x1b\[31mD \(context bloat\)\x1b\[0m/);
  assert.match(terminal.stdout, /Always-on: \d+ .*Body: 7001 .*References \(on demand\): 1/);
  const markdown = run(root, '--format', 'markdown');
  assert.match(markdown.stdout, /\*\*D \(context bloat\)\*\*/);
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
    assert.doesNotMatch(options.body, /private|shouldTrigger|expectedSkill/);
    const text = JSON.stringify({ selectedSkill: 'a', confidence: 0.9, reason: 'Matches the drawing skill.' });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
  });
  const result = await evaluate(skills, [
    { id: 'a1', prompt: 'Draw', expectedSkill: 'a', type: 'positive' },
    { id: 'a2', prompt: 'Draw', expectedSkill: 'a', type: 'positive' },
  ], { mode: 'llm', env: { ANTHROPIC_API_KEY: 'test' } });
  assert.equal(result.passed, 2);
  assert.equal(request.mock.callCount(), 1);
});
