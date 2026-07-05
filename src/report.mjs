import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';

export function badgeFor({ ok, skills, evaluation }) {
  let label = ok ? 'pass' : 'fail';
  if (!skills.length) label = 'no_skills';
  else if (evaluation && !skills.some(s => s.errors.length)) label = `${Math.round(evaluation.accuracy * 100)}%`;
  const color = !skills.length ? 'lightgrey' : ok ? 'brightgreen' : 'red';
  return `![skill-trigger](https://img.shields.io/badge/skill--trigger-${encodeURIComponent(label)}-${color})`;
}

export function updateReadme(file, badge) {
  const text = readFileSync(file, 'utf8');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const existing = /^!\[skill-trigger\]\(https:\/\/img\.shields\.io\/badge\/skill--trigger-[^)\r\n]+\)/m;
  const updated = existing.test(text) ? text.replace(existing, badge) : `${text}${newline}${badge}${newline}`;
  if (updated !== text) writeFileSync(file, updated);
}

function formatGrade(grade, markdown) {
  if (grade !== 'D') return grade;
  const alert = 'D (context bloat)';
  if (markdown) return `**${alert}** :red_circle:`;
  const color = process.env.FORCE_COLOR === '1' || (process.stdout.isTTY && process.env.FORCE_COLOR !== '0');
  return color && !process.env.NO_COLOR ? `\x1b[31m${alert}\x1b[0m` : alert;
}

function table(headers, rows, markdown) {
  const cells = [headers, ...rows].map(row => row.map(value => String(value).replace(/\s+/g, ' ')));
  if (markdown) {
    cells.splice(1, 0, headers.map(() => '---'));
    return cells.map(row => `| ${row.map(value => value.replaceAll('|', '\\|')).join(' | ')} |`);
  }
  const widths = headers.map((_, i) => cells.reduce((max, row) => Math.max(max, row[i].length), 0));
  return cells.map(row => row.map((value, i) => value.padEnd(widths[i])).join('  ').trimEnd());
}

const percent = n => `${(100 * n).toFixed(1)}%`;

function formatEvaluation(evaluation, markdown) {
  const { mode, total, passed, accuracy, precision, recall, f1, fpr, positive, negative, perSkill, collisions } = evaluation;
  const router = mode === 'local' ? `Local threshold: ${evaluation.threshold.toFixed(3)}`
    : `Provider: ${evaluation.provider}${evaluation.model ? ` (${evaluation.model})` : ''}`;
  const lines = [
    '', router,
    `Trigger accuracy (${mode}): ${passed}/${total} (${percent(accuracy)})`,
    `Precision: ${percent(precision)} | Recall: ${percent(recall)} | F1: ${percent(f1)} | FPR: ${percent(fpr)}`,
  ];
  if (positive.total) lines.push(`Positive cases triggered: ${positive.passed}/${positive.total}`);
  if (negative.total) lines.push(`Negative cases correctly rejected: ${negative.passed}/${negative.total}`);
  if (markdown) {
    for (let i = 1; i < lines.length; i++) lines[i] = `- ${lines[i]}`;
  }
  lines.push('', ...table(
    ['Skill', 'TP', 'FP', 'FN', 'Precision', 'Recall'],
    perSkill.map(s => [s.name, s.tp, s.fp, s.fn, percent(s.precision), percent(s.recall)]), markdown,
  ));
  if (collisions.length) {
    lines.push('', `${markdown ? '### ' : ''}Collision matrix`, '', ...table(
      ['Case', 'Expected', 'Actual', 'Prompt'],
      collisions.map(c => [c.id, c.expectedSkill, c.actualSkill, c.prompt]), markdown,
    ));
  }
  return lines;
}

export function formatReport(report, root, format) {
  if (format === 'json') return JSON.stringify(report, null, 2);
  const { skills, totalEstimatedTokens, totalAlwaysOnTokens, evaluation, badge } = report;
  const markdown = format === 'markdown';
  const lines = markdown ? ['## skill-trigger', ''] : [];
  const bullet = markdown ? '- ' : '';
  lines.push(`${bullet}Skills: ${skills.length} | Estimated tokens: ${totalEstimatedTokens} (always-on + bodies) | Always-on total: ${totalAlwaysOnTokens}`);
  if (!skills.length) lines.push(`${bullet}No SKILL.md files found.`);
  for (const skill of skills) {
    const path = relative(root, skill.filePath);
    lines.push(`${bullet}${skill.name} (${path}) | Token grade: ${formatGrade(skill.grade, markdown)}`);
    lines.push(`  ${bullet}Always-on: ${skill.alwaysOnTokens} | Body: ${skill.bodyTokens} | References (on demand): ${skill.referenceTokens}`);
    for (const { ruleId, severity, line, message } of [...skill.errors, ...skill.warnings]) {
      const location = line ? `${path}:${line}` : path;
      lines.push(`  ${bullet}${severity === 'error' ? 'Error' : 'Warning'}: ${location} [${ruleId}] ${message}`);
    }
  }
  for (const { skills: pair, similarity } of report.overlaps) {
    lines.push(`${bullet}Description overlap warning: ${pair.join(' and ')} may compete for prompts (${percent(similarity)} Jaccard).`);
  }
  if (evaluation) lines.push(...formatEvaluation(evaluation, markdown));
  else lines.push(`${bullet}${report.hint}`);
  lines.push('', `${bullet}Overall score: ${report.score}/100 (${report.grade})`);
  if (badge) lines.push('', badge);
  return lines.join('\n');
}
