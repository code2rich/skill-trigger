import { lstatSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { readSkill } from '../src/discover.mjs';
import { lintSkill } from '../src/lint-tokens.mjs';

const file = resolve(process.argv[2]);
if (basename(file) === 'SKILL.md' && lstatSync(file).isFile()) {
  const findings = lintSkill(readSkill(file));
  if (findings.length) {
    const { line, ruleId, message } = findings[0];
    const detail = message.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200);
    console.log(`skill-trigger: SKILL.md:${line ?? 1} [${ruleId}] ${detail} (${findings.length} finding(s))`);
  }
}
