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
  if (evaluation) {
    const { mode, total, passed, accuracy, positive, negative, cases, collisions } = evaluation;
    lines.push(`${bullet}Trigger accuracy (${mode}): ${passed}/${total} (${(accuracy * 100).toFixed(1)}%)`);
    if (positive.total) lines.push(`  ${bullet}Positive cases triggered: ${positive.passed}/${positive.total}`);
    if (negative.total) lines.push(`  ${bullet}Negative cases correctly rejected: ${negative.passed}/${negative.total}`);
    for (const sample of cases.filter(c => !c.passed)) {
      lines.push(`  ${bullet}${sample.shouldTrigger ? 'False negative' : 'False positive'} for ${sample.skill}: ${sample.query}`);
    }
    for (const { query, matches } of collisions) {
      lines.push(`  ${bullet}Routing collision: ${query} (${matches.join(', ')})`);
    }
  }
  if (badge) lines.push('', badge);
  return lines.join('\n');
}
