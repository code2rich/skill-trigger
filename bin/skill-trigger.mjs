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
  --mode local|llm                  Use offline BM25 (default) or an LLM router
  --threshold <score>               Minimum local score (default: auto)
  --provider <name>                 openai, anthropic, gemini or cli (default: detect from keys)
  --model <name>                    Override the API provider's model
  --cmd <command>                   Read a routing decision from a CLI, e.g. "claude -p"
  --concurrency <count>             Maximum concurrent requests (default: 3)
  --timeout <ms>                    Per-request timeout in LLM mode (default: 30000)
  --format terminal|markdown|json    Report format (default: terminal)
  --badge                           Print a Markdown badge
  --update-readme <path>            Insert or update the badge in a README
  --strict                          Also fail on lint warnings, description overlaps or no skills
  -h, --help                        Show this help
  -v, --version                     Print the version

The default directory is the current directory. Relative paths resolve from [dir].
Example: {"cases":[{"id":"case-1","prompt":"Review this code","expectedSkill":"review","type":"positive"}]}
Use null or "NONE" for negative cases. LLM mode detects OPENAI_API_KEY,
ANTHROPIC_API_KEY or GEMINI_API_KEY. Only names, descriptions and prompts are sent.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      eval: { type: 'string' },
      mode: { type: 'string', default: 'local' },
      threshold: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      cmd: { type: 'string' },
      concurrency: { type: 'string' },
      timeout: { type: 'string' },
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
  if (values.provider !== undefined && !['openai', 'anthropic', 'gemini', 'cli'].includes(values.provider)) {
    throw new Error('--provider must be openai, anthropic, gemini or cli.');
  }
  if (values.cmd !== undefined && values.provider && values.provider !== 'cli') throw new Error('--cmd requires the cli provider.');
  if (values.mode === 'local' && [values.provider, values.model, values.cmd].some(v => v !== undefined)) {
    throw new Error('--provider, --model and --cmd require --mode llm.');
  }
  if (values.threshold !== undefined) {
    if (values.mode !== 'local') throw new Error('--threshold requires --mode local.');
    const threshold = Number(values.threshold);
    if (!values.threshold.trim() || !Number.isFinite(threshold) || threshold < 0) throw new Error('--threshold must be a non-negative number.');
    values.threshold = threshold;
  }
  for (const key of ['concurrency', 'timeout']) {
    if (values[key] === undefined) continue;
    const n = Number(values[key]);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--${key} must be a positive integer.`);
    values[key] = n;
  }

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
