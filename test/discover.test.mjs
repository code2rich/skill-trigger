import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discoverSkills, extractMarkdownLinks, parseFrontmatter } from '../src/discover.mjs';

function fixtures(t, documents) {
  const root = mkdtempSync(join(tmpdir(), 'skill-discover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [dir, text] of Object.entries(documents)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'SKILL.md'), text);
  }
  return root;
}

test('preserves the skill body and file details and extracts only relative links from prose', t => {
  const body = [
    '# Audit',
    '[Script](./scripts/run.js) [Docs](docs/how.md#usage "How")',
    '![Image](<../shared/demo image.png>) [Duplicate](./scripts/run.js)',
    '[URL](https://example.com) [Email](mailto:me@example.com) [Root](/data) [Anchor](#audit)',
    '[External](//example.com/x) `[Example](example.md)`',
    '```md',
    '[Snippet](snippet.md)',
    '```',
    '',
  ].join('\n');
  const root = fixtures(t, { 'skills/audit': `---\nname: audit\ndescription: See [guide](other.md)\n---\n${body}` });
  const [skill] = discoverSkills(root);
  assert.equal(skill.name, 'audit');
  assert.equal(skill.dirName, 'audit');
  assert.equal(skill.filePath, join(root, 'skills/audit/SKILL.md'));
  assert.equal(skill.frontmatter.description, 'See [guide](other.md)');
  assert.equal(skill.body, body);
  assert.equal(skill.lineCount, 12);
  assert.deepEqual(skill.markdownLinks, ['./scripts/run.js', 'docs/how.md', '../shared/demo image.png']);
  assert.deepEqual(skill.errors, []);
});

test('filters and deduplicates both reference links and inline links', () => {
  const links = extractMarkdownLinks(`See the [guide][guide] and [website][site].
[guide]: <docs/quick start.md#intro> "Guide"
[site]: https://example.com
[Local](<docs/quick start.md>) [Script](./scripts/demo(v1).js?run)`);
  assert.deepEqual(links, ['docs/quick start.md', './scripts/demo(v1).js']);
});

test('parses nested metadata, escaped quotes, colons and hashes without losing sibling fields', () => {
  const result = parseFrontmatter(`---
name: 'report'
metadata:
  # author info
  author: 'O''Neil' # owner: author
  version: "1.0"
  docs:
    url: https://example.com:8080/a#help
  note: |-
    a: b
    c
license: MIT
description: "Generate report: \\"Weekly\\" #1" # ignored: yes
---`);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.frontmatter, {
    name: 'report',
    metadata: { author: "O'Neil", version: '1.0', docs: { url: 'https://example.com:8080/a#help' }, note: 'a: b\nc' },
    license: 'MIT',
    description: 'Generate report: "Weekly" #1',
  });
});

test('reports the original line of an unquoted colon in description and preserves the body', t => {
  const bad = '\u{feff}---\r\nname: broken\r\n# note\r\n\r\ndescription: Use for: debugging\r\n---\r\n# Help';
  const [skill] = discoverSkills(fixtures(t, { broken: bad }));
  assert.equal(skill.name, 'broken');
  assert.equal(skill.body, '# Help');
  assert.equal(skill.errors.length, 1);
  assert.equal(skill.errors[0].code, 'UNQUOTED_COLON');
  assert.equal(skill.errors[0].line, 5);
  assert.match(skill.errors[0].message, /description.*: /);
});

test('accepts quoted colons, URLs, times and inline comments', () => {
  for (const value of ['"Use for: debugging"', "'Use for: debugging'", 'https://docs.test:443', 'Run at 12:30 # time: UTC']) {
    const { errors } = parseFrontmatter(`---\ndescription: ${value}\n---`);
    assert.deepEqual(errors, [], value);
  }
});

test('preserves literal blocks, folds paragraphs and ignores indented delimiters', () => {
  const { errors, frontmatter, body } = parseFrontmatter(`---
name: write
description: >
  Use for: text
  and prose.

  Keep paragraphs.
metadata:
  example: |
    first: line
    ---
    # literal
  note: >-
    one
    two
---
Body`);
  assert.deepEqual(errors, []);
  assert.equal(frontmatter.description, 'Use for: text and prose.\nKeep paragraphs.\n');
  assert.equal(frontmatter.metadata.example, 'first: line\n---\n# literal\n');
  assert.equal(frontmatter.metadata.note, 'one two');
  assert.equal(body, 'Body');
});

test('falls back to the directory name and preserves body links when frontmatter is missing', t => {
  const text = '# Help\n---\n[Example](../example.md)';
  const [skill] = discoverSkills(fixtures(t, { bare: text }));
  assert.equal(skill.name, 'bare');
  assert.deepEqual(skill.frontmatter, {});
  assert.equal(skill.errors[0].code, 'MISSING_FRONTMATTER');
  assert.equal(skill.errors[0].line, 1);
  assert.equal(skill.body, text);
  assert.deepEqual(skill.markdownLinks, ['../example.md']);
});

test('reports unclosed frontmatter, duplicate keys, invalid quotes and inconsistent indentation', () => {
  assert.equal(parseFrontmatter('---\nname: partial').errors[0].code, 'UNCLOSED_FRONTMATTER');
  const { errors } = parseFrontmatter('---\nname: a\nname: b\ndescription: "oops\n  wrong: indent\n---');
  assert.deepEqual(errors.map(({ code, line }) => [code, line]), [
    ['DUPLICATE_KEY', 3], ['INVALID_QUOTE', 4], ['INVALID_INDENT', 5],
  ]);
});

test('preserves Chinese values, metadata and link paths and distinguishes fullwidth and ASCII colons', t => {
  const report = '\u{62a5}\u{544a}';
  const author = '\u{4f5c}\u{8005}';
  const team = '\u{56e2}\u{961f}';
  const description = `${team}\u{ff1a} ${report}`;
  const body = `# ${report}\n[${team}](docs/${report}.md)`;
  const source = `---\nname: report\ndescription: ${description}\nmetadata:\n  ${author}: ${team}\n---\n${body}`;
  const [skill] = discoverSkills(fixtures(t, { report: source }));
  assert.deepEqual(skill.errors, []);
  assert.equal(skill.frontmatter.description, description);
  assert.equal(skill.frontmatter.metadata[author], team);
  assert.equal(skill.body, body);
  assert.deepEqual(skill.markdownLinks, [`docs/${report}.md`]);

  const { errors } = parseFrontmatter(source.replace('\u{ff1a}', ':'));
  assert.equal(errors[0].code, 'UNQUOTED_COLON');
  assert.equal(errors[0].line, 3);
  assert.match(errors[0].message, /description contains an unquoted/);
});

test('discovers nested and hidden skill directories while skipping build output, fixtures and symlink loops', t => {
  const dirs = ['skills/lint', '.claude/skills/plan', '.agents/skills/test', 'pkg/deep/tool', 'test/real', 'fixtures/demo'];
  const ignored = ['node_modules/pkg', '.git/cache', 'lib/dist/demo', 'test/fixtures/demo', 'pkg/test/fixtures/example'];
  const docs = Object.fromEntries([...dirs, ...ignored].map(dir => [dir, `---\nname: ${dir.split('/').at(-1)}\ndescription: Run\n---`]));
  const root = fixtures(t, docs);
  symlinkSync(root, join(root, 'skills/loop'), 'junction');
  const found = discoverSkills(root);
  assert.deepEqual(found.map(s => s.filePath), dirs.map(dir => join(root, dir, 'SKILL.md')).sort());
  assert.deepEqual(discoverSkills(join(root, 'skills/lint')).map(s => s.name), ['lint']);
});
