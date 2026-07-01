#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { check } from '../src/check.mjs';
import { discoverSkills } from '../src/discover.mjs';
import { initEvals, readCases } from '../src/evals.mjs';
import { badgeFor, formatReport, updateReadme } from '../src/report.mjs';

const help = `skill-trigger - Check SKILL.md files and evaluate skill routing

Usage:
  skill-trigger [dir] [options]        Run check (default)
  skill-trigger check [dir] [options]  Validate skills, estimate tokens and run available evaluations
  skill-trigger init [dir] [options]   Create positive and negative cases without overwriting a file

Options:
  --eval <path>                     Evaluation file (default: evals/trigger-cases.json)
  --mode local|llm                  Match names and descriptions locally (default) or use an LLM
  --format terminal|markdown|json    Report format (default: terminal)
  --badge                           Print a Markdown badge
  --update-readme <path>            Insert or update the badge in a README
  --strict                          Also fail on warnings, routing collisions or no skills
  -h, --help                        Show this help
  -v, --version                     Print the version

The default directory is the current directory. Relative paths resolve from [dir].
Example: {"cases":[{"skill":"review","query":"Review this code","shouldTrigger":true}]}
LLM mode requires ANTHROPIC_API_KEY and ANTHROPIC_MODEL. It sends only skill names,
descriptions and the query for each routing decision.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      eval: { type: 'string' },
      mode: { type: 'string', default: 'local' },
      format: { type: 'string', default: 'terminal' },
      badge: { type: 'boolean' },
      'update-readme': { type: 'string' },
      strict: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) return console.log(help);
  if (values.version) {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return console.log(pkg.version);
  }
  const command = ['check', 'init'].includes(positionals[0]) ? positionals.shift() : 'check';
  if (positionals.length > 1) throw new Error('Usage: skill-trigger [check|init] [dir] [options]');
  if (!['local', 'llm'].includes(values.mode)) throw new Error('--mode must be local or llm.');
  if (!['terminal', 'markdown', 'json'].includes(values.format)) throw new Error('--format must be terminal, markdown or json.');
  if (values.eval === '' || values['update-readme'] === '') throw new Error('File paths cannot be empty.');

  const root = resolve(positionals[0] ?? '.');
  const file = resolve(root, values.eval ?? 'evals/trigger-cases.json');
  const skills = discoverSkills(root);
  if (command === 'init') {
    const result = initEvals(file, skills);
    return console.log(values.format === 'json' ? JSON.stringify(result) : `Created ${file} with ${result.caseCount} cases.`);
  }

  const report = await check(skills, readCases(file, values.eval === undefined), values);
  const readme = values['update-readme'];
  if (values.badge || readme) report.badge = badgeFor(report);
  if (readme) updateReadme(resolve(root, readme), report.badge);
  console.log(formatReport(report, root, values.format));
  if (!report.ok) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`skill-trigger: ${error.message}`);
  process.exitCode = 2;
}
