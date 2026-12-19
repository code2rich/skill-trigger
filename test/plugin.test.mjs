import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helper = fileURLToPath(new URL('../hooks/lint-file.mjs', import.meta.url));

test('plugin lints only the requested SKILL.md and stays quiet when it is clean', t => {
  const dir = mkdtempSync(join(tmpdir(), 'skill trigger hook '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lint = file => execFileSync(process.execPath, [helper, file], { encoding: 'utf8' });
  const file = join(dir, 'SKILL.md');
  writeFileSync(file, 'No frontmatter');
  assert.match(lint(file), /^skill-trigger: SKILL\.md:1 \[frontmatter-valid\]/);
  assert.equal(lint(join(dir, 'README.md')), '');
  const clean = fileURLToPath(new URL('./fixtures/skills/code-review/SKILL.md', import.meta.url));
  assert.equal(lint(clean), '');
  assert.equal(lint(join(dir, 'missing', 'SKILL.md')), '');
  assert.equal(execFileSync(process.execPath, [helper], { encoding: 'utf8' }), '');
});
