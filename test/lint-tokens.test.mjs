import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { discoverSkills, readSkill } from '../src/discover.mjs';
import { auditTokens, estimateTokens, gradeTokens, lintSkill, lintSkills, splitTriggerText } from '../src/lint-tokens.mjs';

const validDescription = 'Review incoming patches when a contributor asks for feedback on a code change.';
const han = '\u{4e2d}\u{6587}';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'skill-lint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function skillAt(root, {
  dir = 'review', name = basename(dir), description = validDescription, body = '# Review\n',
  source = `---\nname: ${name}\ndescription: ${description}\n---\n${body}`,
} = {}) {
  const file = join(root, dir, 'SKILL.md');
  put(file, source);
  return readSkill(file);
}

function rule(skill, id, options) {
  return lintSkill(skill, options).filter(finding => finding.ruleId === id);
}

test('a valid standalone skill has no findings', t => {
  const skill = skillAt(project(t));
  assert.deepEqual(lintSkill(skill), []);
  const [result] = lintSkills([skill]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('frontmatter-valid reports parse errors at their source and requires both strings', t => {
  const root = project(t);
  const bad = skillAt(root, { description: 'Review changes: check tests' });
  const findings = lintSkill(bad);
  assert.equal(findings.length, 1);
  assert.deepEqual(Object.keys(findings[0]).sort(), ['line', 'message', 'ruleId', 'severity']);
  assert.equal(findings[0].ruleId, 'frontmatter-valid');
  assert.equal(findings[0].severity, 'error');
  assert.equal(findings[0].line, 3);
  assert.match(findings[0].message, /UNQUOTED_COLON/);
  for (const source of [
    '# Just Markdown', '---\nname: review', `---\ndescription: ${validDescription}\n---`,
    '---\nname: review\n---', '---\nname: review\ndescription: ""\n---',
    '---\nname: review\ndescription:\n  nested: value\n---',
    '---\nname: review\ndescription:\n  - not prose\n---',
    '---\nname: review\ndescription: [not, prose]\n---',
    `---\nname:\n  - review\ndescription: ${validDescription}\n---`,
  ]) {
    const results = rule(skillAt(root, { source }), 'frontmatter-valid');
    assert.equal(results.length, 1, source);
    assert.equal(results[0].severity, 'error');
  }
});

test('name-format accepts lowercase slugs of 1-64 characters and requires an exact directory match', t => {
  const root = project(t);
  for (const dir of ['a', '0', 'review-v2', 'a'.repeat(64)]) {
    assert.deepEqual(lintSkill(skillAt(root, { dir })), [], dir);
  }
  for (const dir of ['a'.repeat(65), 'Capital', 'two_words', 'two--words', '-lead', 'tail-', han]) {
    const [finding] = rule(skillAt(root, { dir }), 'name-format');
    assert.equal(finding.severity, 'error', dir);
    assert.equal(finding.line, 2);
  }
  const [mismatch] = rule(skillAt(root, { name: 'other' }), 'name-format');
  assert.equal(mismatch.severity, 'error');
  assert.match(mismatch.message, /parent directory/);
});

test('description-length uses code points and applies only one severity at each boundary', t => {
  const root = project(t);
  for (const [length, expected] of [[1, 'warn'], [29, 'warn'], [30, 'warn'], [59, 'warn'], [60, null], [1024, null], [1025, 'error']]) {
    const description = '\u{20000}'.repeat(length);
    const findings = rule(skillAt(root, { description }), 'description-length');
    assert.deepEqual(findings.map(f => f.severity), expected ? [expected] : [], String(length));
    if (expected) assert.equal(findings[0].line, 3);
  }
});

test('description-trigger-clarity distinguishes task signals from vague or excluded tasks', t => {
  const root = project(t);
  for (const description of [
    'Use when the user requests a compatibility report for a data export.',
    'Generate a release checklist for maintainers preparing a major release.',
    'Draft release notes from the changelog when a team ships a new version.',
    'Audit package manifests and list dependencies with incompatible licenses.',
    'Migrate project settings from the previous configuration file format.',
    'Review incoming changes and summarize their impact on public interfaces.',
    '\u{7528}\u{4e8e}\u{68c0}\u{67e5} API contracts and return a list of incompatible changes.',
  ]) {
    assert.deepEqual(rule(skillAt(root, { description }), 'description-trigger-clarity'), [], description);
  }
  for (const description of [
    'A comprehensive collection of general utilities and handy tools for developers.',
    'General information about this project. Do not use for code review or migration.',
  ]) {
    const [finding] = rule(skillAt(root, { description }), 'description-trigger-clarity');
    assert.equal(finding.severity, 'warn');
    assert.match(finding.message, /Use when/);
    assert.equal(finding.line, 3);
  }
});

test('description-negative-boundary applies only in multi-skill projects and recognizes exclusions', t => {
  const root = project(t);
  const single = skillAt(root);
  assert.deepEqual(lintSkills([single])[0].warnings, []);
  for (const exclusion of ['Do not use for releases.', 'NOT FOR releases.', 'SKIP only when another provider is being worked on (overrides all triggers): OpenAI/GPT/Gemini.', 'Skip when the task concerns releases.', 'Never use for releases.', '\u{4e0d}\u{9002}\u{7528}\u{4e8e} releases.']) {
    const other = skillAt(root, { dir: 'audit', description: `${validDescription} ${exclusion}` });
    const [first, second] = lintSkills([single, other]);
    assert.deepEqual(first.warnings.map(f => [f.ruleId, f.severity]), [['description-negative-boundary', 'warn']]);
    assert.deepEqual(second.warnings, [], exclusion);
  }
});

test('conditional exclusions are recognized but neither indexed nor split into keyword vetoes', t => {
  const root = project(t);
  for (const condition of [
    'Do NOT trigger when the primary deliverable is a Word document, HTML report, or Python script',
    'Do not activate when the request mentions payroll', 'Never trigger if there is a deadline',
    'Skip if the task involves invoicing', 'Not applicable when exporting a database',
    'SKIP only when another provider is named; OR a dependency check finds another provider',
    'Do not activate if the user asks for a receipt;\nOR the input is a contract',
    'Do not use this skill when updating a legacy project',
    '以下情况不触发：财务报表', '当交付物是报表时，不要触发', '不应在审计场景中使用', '以下情况不适用：付款',
  ]) {
    const description = `Only use when checking imports. ${condition}. Review migrations.`;
    const { positive, exclusions } = splitTriggerText(description);
    assert.equal(positive, 'Only use when checking imports Review migrations', condition);
    assert.deepEqual(exclusions, [], condition);
    const skill = skillAt(root, { description: JSON.stringify(description) });
    assert.deepEqual(skill.errors, []);
    assert.deepEqual(rule(skill, 'description-negative-boundary', { multiSkill: true }), [], condition);
  }
  const positiveOnly = skillAt(root, { description: 'Only use when reviewing changes to the scheduled import pipeline.' });
  assert.equal(rule(positiveOnly, 'description-negative-boundary', { multiSkill: true }).length, 1);
});

test('broken-relative-links resolves URLs relative to the skill and reports each missing path once', t => {
  const root = project(t);
  const dir = join(root, 'review');
  put(join(dir, 'references', 'guide file.md'), '# Guide');
  put(join(dir, 'assets', `${han}.png`), Buffer.from([0, 1]));
  put(join(root, 'shared.md'), 'Shared');
  const body = [
    '[Guide](references/guide%20file.md#intro) [Shared](../shared.md)',
    `![Image](assets/${encodeURIComponent(han)}.png?raw=1)`,
    '[One](http://example.com) [Two](https://example.com) [Mail](mailto:a@example.com) [Top](#top)',
    '[Missing](references/missing.md) [Again](references/missing.md#usage)',
    '[diagram]: assets/diagram.svg',
    '![Diagram][diagram] `[Sample](example.md)`',
  ].join('\n');
  const skill = skillAt(root, { body });
  const errors = rule(skill, 'broken-relative-links');
  assert.deepEqual(errors.map(f => [f.line, f.severity]), [[8, 'error'], [9, 'error']]);
  assert.match(errors[0].message, /references\/missing\.md/);
  assert.match(errors[1].message, /assets\/diagram\.svg/);
  put(join(dir, 'references/missing.md'), 'Added');
  put(join(dir, 'assets/diagram.svg'), '<svg/>');
  assert.deepEqual(lintSkill(skill), []);
});

test('ignores the literal Markdown template but checks real paths in the same quote', t => {
  const root = project(t);
  const skill = skillAt(root, { body: [
    '> You might also find this helpful: [Title](URL) — one-sentence description.',
    '> [Guide](references/missing.md) and [License](LICENSE)',
  ].join('\n') });
  assert.deepEqual(rule(skill, 'broken-relative-links').map(f => f.message), [
    'Relative target not found: references/missing.md', 'Relative target not found: LICENSE',
  ]);
});

test('body-length excludes frontmatter and the trailing newline at the 500-line recommendation', t => {
  const root = project(t);
  for (const [length, severity, line] of [[499], [500, 'warn', 504], [632, 'warn', 504]]) {
    for (const ending of ['', '\n']) {
      const body = Array(length).fill('Step').join('\n') + ending;
      const findings = rule(skillAt(root, { body }), 'body-length');
      assert.deepEqual(findings.map(f => [f.severity, f.line]), severity ? [[severity, line]] : []);
      if (severity) assert.match(findings[0].message, /references\//);
    }
  }
});

test('duplicate-name flags every declaration across agent directories, not a fallback directory name', t => {
  const root = project(t);
  skillAt(root, { dir: 'skills/review' });
  skillAt(root, { dir: '.agents/skills/review' });
  skillAt(root, { dir: '.claude/skills/review', source: 'No frontmatter' });
  skillAt(root, { dir: 'skills/unique' });
  const results = lintSkills(discoverSkills(root));
  const duplicates = results.flatMap(s => s.errors).filter(f => f.ruleId === 'duplicate-name');
  assert.deepEqual(duplicates.map(f => [f.severity, f.line]), [['error', 2], ['error', 2]]);
});

test('estimateTokens counts short words, subwords, punctuation and CJK code points separately', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('   \n'), 0);
  assert.equal(estimateTokens('a b c'), 3);
  assert.equal(estimateTokens('abcd'.repeat(100)), 100);
  assert.equal(estimateTokens('abcd!?'), 3);
  assert.equal(estimateTokens(han.repeat(100)), 300);
  assert.equal(estimateTokens('\u{20000}\u{30ab}\u{3042}\u{d55c}'), 6);
  assert.equal(estimateTokens(`test${han}API!`), 6);
  assert.equal(estimateTokens('abcde\u{4e2d}'), 3);
  assert.equal(estimateTokens(`test${han}API!`.repeat(4)), 24);
});

test('gradeTokens takes the worse tier at every inclusive threshold', () => {
  for (const [alwaysOn, body, expected] of [
    [0, 0, 'A'], [120, 2500, 'A'], [121, 0, 'B'], [0, 2501, 'B'],
    [200, 4500, 'B'], [201, 0, 'C'], [0, 4501, 'C'],
    [300, 7000, 'C'], [301, 0, 'D'], [0, 7001, 'D'],
  ]) {
    assert.equal(gradeTokens(alwaysOn, body), expected, `${alwaysOn}/${body}`);
  }
});

test('auditTokens separates metadata, body and nested references without penalizing on-demand text', t => {
  const root = project(t);
  const skill = skillAt(root, {
    source: `---\nname: review\ndescription: ${validDescription}\nmetadata:\n  note: ${'z'.repeat(9000)}\n---\n${han}`,
  });
  const expected = {
    alwaysOnTokens: estimateTokens('review') + estimateTokens(validDescription),
    bodyTokens: 3,
    referenceTokens: 0,
    grade: 'A',
  };
  assert.deepEqual(auditTokens(skill), expected);
  const dir = dirname(skill.filePath);
  put(join(dir, 'assets/notes.txt'), 'Not part of the references budget');
  put(join(dir, 'references/intro.md'), 'abcd');
  put(join(dir, 'references/deep/details.txt'), han.repeat(4000));
  put(join(dir, 'references/data.bin'), Buffer.from([0, 255, 1]));
  symlinkSync(dir, join(dir, 'references/loop'), 'junction');
  assert.deepEqual(auditTokens(skill), { ...expected, referenceTokens: 12001 });
  const [report] = lintSkills([skill]);
  assert.equal(report.estimatedTokens, expected.alwaysOnTokens + expected.bodyTokens);
});

test('estimateTokens handles non-strings, punctuation, emoji, code blocks and mixed scripts', () => {
  for (const nonString of [null, undefined, 0, 42, {}, ['text']]) {
    assert.equal(estimateTokens(nonString), 0);
  }
  assert.equal(estimateTokens('!@#$%'), 5);
  assert.equal(estimateTokens('🚀🎉'), 2);
  assert.equal(estimateTokens('中'), 2);
  assert.equal(estimateTokens('中文'), 3);
  assert.equal(estimateTokens('中文中'), 5);
  // Indented code block counts whitespace in chars/4 and punctuation separately.
  const code = '```js\n    const x = 1 + 2;\n```';
  assert.ok(estimateTokens(code) >= 12);
});

test('auditTokens tolerates missing frontmatter fields, non-UTF-8 references and non-directory references path', t => {
  const root = project(t);
  const skill = skillAt(root, { source: '---\nname:\n  - bad\n---\n' });
  const dir = dirname(skill.filePath);
  // references as a file instead of a directory must not throw.
  put(join(dir, 'references'), 'not a directory');
  assert.deepEqual(auditTokens(skill), { alwaysOnTokens: 0, bodyTokens: 0, referenceTokens: 0, grade: 'A' });

  const other = skillAt(root, { dir: 'utf8check', body: '' });
  const otherDir = dirname(other.filePath);
  put(join(otherDir, 'references/invalid-utf8.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
  put(join(otherDir, 'references/valid.md'), 'abcd');
  assert.equal(auditTokens(other).referenceTokens, 1);
});

test('splitTriggerText strips leading colons after exclusions and handles smart apostrophes and empty tails', () => {
  assert.deepEqual(splitTriggerText('Review code. Not for: billing, payroll.'), {
    positive: 'Review code',
    exclusions: ['billing', 'payroll'],
    conditions: [],
  });
  assert.deepEqual(splitTriggerText('用于代码审查。不适用于：发布公告、文档翻译。'), {
    positive: '用于代码审查',
    exclusions: ['发布公告', '文档翻译'],
    conditions: [],
  });
  assert.deepEqual(splitTriggerText('Review code. Don\u{2019}t use for billing.'), {
    positive: 'Review code',
    exclusions: ['billing'],
    conditions: [],
  });
  assert.deepEqual(splitTriggerText('Review code. Not for.'), {
    positive: 'Review code',
    exclusions: [],
    conditions: [],
  });
});

test('broken-relative-links falls back safely on malformed percent-encoding', t => {
  const root = project(t);
  const skill = skillAt(root, { body: '[Percent](docs/100%valid.md)' });
  assert.equal(rule(skill, 'broken-relative-links').length, 1);
  put(join(dirname(skill.filePath), 'docs/100%valid.md'), '# ok');
  assert.deepEqual(rule(skill, 'broken-relative-links'), []);
});
