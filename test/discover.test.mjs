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

test('keeps nested block lists, quoted items and sibling mappings in Workspace-style metadata', () => {
  const { frontmatter, errors, locations, body } = parseFrontmatter(`---
name: calendar-agenda
description: "Google Calendar: Show upcoming events."
metadata:
  version: 0.22.5
  openclaw:
    requires:
      bins: # command line tools
        - gws
      skills:
        - gws-calendar # service
        # another dependency
        - 'partner: events'
        - "a # literal"
    cliHelp: "gws calendar +agenda --help"
license: MIT
---
# Agenda`);
  assert.deepEqual(errors, []);
  assert.deepEqual(frontmatter.metadata, {
    version: '0.22.5', openclaw: {
      requires: { bins: ['gws'], skills: ['gws-calendar', 'partner: events', 'a # literal'] },
      cliHelp: 'gws calendar +agenda --help',
    },
  });
  assert.equal(frontmatter.license, 'MIT');
  assert.deepEqual(locations.fields, { name: 2, description: 3, metadata: 4, license: 16 });
  assert.equal(locations.body, 18);
  assert.equal(body, '# Agenda');
});

test('folds indented plain descriptions, including inline starts and blank paragraphs, without eating the next field', () => {
  for (const first of ['description: React patterns', 'description: # task\n  React patterns']) {
    const text = `---\nname: components\n${first}\n    for scalable libraries.\n  Use for https://docs.test:443/#intro\n\n  Check React 19. # note\nlicense: MIT\n---\nBody`;
    const { errors, frontmatter, body, locations } = parseFrontmatter('\u{feff}' + text.replaceAll('\n', '\r\n'));
    assert.deepEqual(errors, []);
    assert.equal(frontmatter.description, 'React patterns for scalable libraries. Use for https://docs.test:443/#intro\nCheck React 19.');
    assert.equal(locations.fields.description, 3);
    assert.equal(locations.fields.license, text.split('\n').indexOf('license: MIT') + 1);
    assert.equal(frontmatter.license, 'MIT');
    assert.equal(body, 'Body');
  }
});

test('distinguishes lists of mappings, indentless lists and inline scalar lists from prose', () => {
  const { frontmatter, errors } = parseFrontmatter(`---
metadata:
  tools:
  - name: docs
    flags: [read, 'with, comma', "a: #b", https://example.org/#here] # options
  - name: chat
    flags: []
  examples:
    - Generate reports
      for the whole team
    - |-
      Keep: literal
  note:
    "a: b" # label
description: -1 is a number
---`);
  assert.deepEqual(errors, []);
  assert.deepEqual(frontmatter.metadata, {
    tools: [{ name: 'docs', flags: ['read', 'with, comma', 'a: #b', 'https://example.org/#here'] }, { name: 'chat', flags: [] }],
    examples: ['Generate reports for the whole team', 'Keep: literal'], note: 'a: b',
  });
  assert.equal(frontmatter.description, '-1 is a number');
});

test('reports malformed lists and continuations at their original lines and recovers at a sibling', () => {
  for (const [snippet, code, line] of [
    ['  bins:\n    - ok\n    bad: value', 'INVALID_FIELD', 5],
    ['  bins:\n    - "unfinished', 'INVALID_QUOTE', 4],
    ['  bins:\n    - name: a\n      name: b', 'DUPLICATE_KEY', 5],
    ['  bins:\n    - __proto__: forbidden', 'INVALID_FIELD', 4],
    ['  bins:\n    - ok\n   sibling: value', 'INVALID_INDENT', 5],
    ['  bins: [first, , second]', 'INVALID_LIST', 3],
    ['  bins: [first, second', 'INVALID_LIST', 3],
    ['  note: first\n    more words: invalid', 'UNQUOTED_COLON', 4],
    ['  note: first # end\n    not a continuation', 'INVALID_INDENT', 4],
    ['  note: text\n  \twrong indent', 'INVALID_INDENT', 4],
  ]) {
    const { errors, frontmatter } = parseFrontmatter(`---\nmetadata:\n${snippet}\nlicense: MIT\n---`);
    assert.deepEqual(errors.map(e => [e.code, e.line]), [[code, line]], snippet);
    assert.equal(frontmatter.license, 'MIT');
  }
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

test('handles empty files, empty frontmatter, CR line endings and delimiter whitespace', () => {
  for (const empty of ['', '   \n\t\n', '\n---\nname: a\n---']) {
    const res = parseFrontmatter(empty);
    assert.equal(res.errors[0].code, 'MISSING_FRONTMATTER');
    assert.equal(res.errors[0].line, 1);
  }
  const emptyFm = parseFrontmatter('---   \t\n---\t \n');
  assert.deepEqual(emptyFm.errors, []);
  assert.deepEqual(emptyFm.frontmatter, {});
  assert.equal(emptyFm.body, '');
  assert.equal(emptyFm.locations.body, 3);

  const cr = parseFrontmatter('---\rname: cr-skill\rdescription: Standalone CR endings\r---\r# Body');
  assert.deepEqual(cr.errors, []);
  assert.equal(cr.frontmatter.name, 'cr-skill');
  assert.equal(cr.frontmatter.description, 'Standalone CR endings');
  assert.equal(cr.body, '# Body');
  assert.equal(cr.lineCount, 5);
});

test('handles block scalar chomping indicators and empty values before closing delimiter', () => {
  const { errors, frontmatter } = parseFrontmatter(`---
name: blocks
litPlus: |+
  line1


foldPlus: >+
  line1
  line2


emptyBlock: |
emptyKey:
---`);
  assert.deepEqual(errors, []);
  assert.equal(frontmatter.litPlus, 'line1\n\n\n');
  assert.equal(frontmatter.foldPlus, 'line1 line2\n\n\n');
  assert.equal(frontmatter.emptyBlock, '');
  assert.equal(frontmatter.emptyKey, '');
});

test('validates quoted scalar and inline list edge cases and rejects top-level __proto__', () => {
  const valid = parseFrontmatter(`---
emptyDouble: ""
emptySingle: ''
singleQuote: ''''
unicode: "Hello \\u4e16\\u754c"
trailingComma: [alpha, beta,]
---`);
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(valid.frontmatter, {
    emptyDouble: '',
    emptySingle: '',
    singleQuote: "'",
    unicode: 'Hello 世界',
    trailingComma: ['alpha', 'beta'],
  });

  for (const [line, code] of [
    ['name: "abc"extra', 'INVALID_QUOTE'],
    ['name: "abc"#nospace', 'INVALID_QUOTE'],
    ['name: [,]', 'INVALID_LIST'],
    ['name: [a, b] extra', 'INVALID_LIST'],
    ['__proto__: polluted', 'INVALID_FIELD'],
    ['description: trailing colon:', 'UNQUOTED_COLON'],
  ]) {
    const { errors } = parseFrontmatter(`---\n${line}\n---`);
    assert.deepEqual(errors.map(e => [e.code, e.line]), [[code, 2]], line);
  }
});

test('does not treat inline triple-backtick code at column 0 as a fenced code block', () => {
  const links = extractMarkdownLinks([
    '```code``` and [Broken](missing.md)',
    '~~~md',
    '```',
    '[Ignored](inside-tilde.md)',
    '~~~',
    '[After](after.md)',
  ].join('\n'));
  assert.deepEqual(links, ['missing.md', 'after.md']);
});
