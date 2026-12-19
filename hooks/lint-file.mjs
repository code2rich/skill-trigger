import { lstatSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { readSkill } from '../src/discover.mjs';
import { lintSkill } from '../src/lint-tokens.mjs';

const target = process.argv[2];
const file = target && resolve(target);
if (file && basename(file) === 'SKILL.md' && lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
  const findings = lintSkill(readSkill(file));
  if (findings.length) {
    const { line, ruleId, message } = findings[0];
    const detail = message.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200);
    console.log(`skill-trigger: SKILL.md:${line ?? 1} [${ruleId}] ${detail} (${findings.length} finding(s))`);
  }
}
