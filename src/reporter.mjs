import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { gradeTokens, isBoundaryAdvisory } from './lint-tokens.mjs';

const repository = 'https://github.com/fonecc/skill-trigger';
const columns = ['Skill', 'Lint', 'Est. Always-On', 'Est. Body', 'Budget Grade', 'Recall', 'FPR'];
const startMarker = '<!-- skill-trigger:start -->';
const endMarker = '<!-- skill-trigger:end -->';
const percent = value => `${(value * 100).toFixed(1)}%`;
const oneLine = value => stripVTControlCharacters(String(value)).replace(/[\s\p{Cc}]+/gu, ' ').trim();

function routingLabel(evaluation) {
  return !evaluation ? 'Routing: not evaluated' : evaluation.mode === 'local' ? 'Local routing' : 'LLM routing simulation';
}

export function badgeFor({ evaluation }) {
  const result = evaluation ? `${routingLabel(evaluation)}: ${Math.round(evaluation.accuracy * 100)}%` : routingLabel(evaluation);
  const label = encodeURIComponent(result);
  const image = `https://img.shields.io/badge/skill--trigger-${label}-${evaluation ? '0969da' : '6e7781'}`;
  return `[![skill-trigger](${image})](${repository})`;
}

function skillRows({ skills, evaluation }) {
  const stats = new Map(evaluation?.perSkill.map(row => [row.name, row]));
  return skills.map(skill => {
    const row = stats.get(skill.name);
    const lint = skill.errors.length ? 'error' : skill.warnings.some(f => !isBoundaryAdvisory(f)) ? 'warn' : 'pass';
    return [oneLine(skill.name), lint, String(skill.alwaysOnTokens), String(skill.bodyTokens), skill.grade,
      row ? percent(row.recall) : '-', row ? percent(row.fpr) : '-'];
  });
}

function discoveryParts({ discovery }, showReasons = true) {
  const { eligible, discovered, blocked } = discovery;
  const parts = [`Routing eligible: ${eligible}/${discovered}`];
  if (showReasons) {
    for (const [id, label] of [['frontmatter-valid', 'frontmatter'], ['name-format', 'name format'], ['duplicate-name', 'duplicate name']]) {
      if (blocked[id]) parts.push(`Blocked by ${label}: ${blocked[id]}`);
    }
  }
  return parts;
}

function metrics(evaluation) {
  const { passed, total, accuracy, precision, recall, f1, fpr } = evaluation;
  return [`Accuracy: ${passed}/${total} (${percent(accuracy)})`, `Precision: ${percent(precision)}`,
    `Recall: ${percent(recall)}`, `F1: ${percent(f1)}`, `FPR: ${percent(fpr)}`];
}

function diagnostics(report, root) {
  const issues = [];
  if (!report.skills.length) issues.push('No SKILL.md files found. Check the scan directory.');
  let boundaryCount = 0;
  for (const skill of report.skills) {
    boundaryCount += Number(skill.warnings.some(isBoundaryAdvisory));
    const path = relative(root, skill.filePath);
    for (const { ruleId, severity, line, message } of [...skill.errors, ...skill.warnings.filter(f => !isBoundaryAdvisory(f))]) {
      const location = line ? `${path}:${line}` : path;
      issues.push(`${severity === 'error' ? 'Error' : 'Warning'}: ${location} [${ruleId}] ${message}`);
    }
    if (skill.grade === 'D') {
      const tips = [];
      if (gradeTokens(skill.alwaysOnTokens, 0) === 'D') tips.push('always-on: shorten the description');
      if (gradeTokens(0, skill.bodyTokens) === 'D') tips.push('body: move details to references/');
      issues.push(`${path}: Budget D (estimated). ${tips.join('; ')}.`);
    }
  }
  if (boundaryCount) issues.push(`Advisory: no explicit exclusion wording detected in ${boundaryCount}/${report.skills.length} skill descriptions. Review where overlap or routing failures are observed.`);
  for (const { skills: [a, b], similarity } of report.overlaps) {
    issues.push(`Description overlap warning: ${a} and ${b} (${percent(similarity)} Jaccard). Give each skill a distinct trigger and exclude the other's task.`);
  }
  if (report.strict && report.evaluation && report.evaluation.accuracy < report.minAccuracy / 100) {
    issues.push(`Accuracy is below the required ${report.minAccuracy}%. Review the failed cases below.`);
  }
  return issues.map(oneLine);
}

function suggestion({ expectedSkill, actualSkill, reason, blockedBy }) {
  if (blockedBy) return `${expectedSkill} is not in the routing catalog. Resolve ${blockedBy} first.`;
  if (expectedSkill === 'NONE') return `Add a "Not for ..." clause to ${actualSkill} for this request.`;
  if (actualSkill === 'NONE') {
    return reason.includes('exclusion applied')
      ? `Narrow the exclusion in ${expectedSkill} so it allows this task.`
      : `Add this prompt's task and keywords to the description of ${expectedSkill}.`;
  }
  return `Name this task in ${expectedSkill} and explicitly exclude it from ${actualSkill}.`;
}

function explanationLines({ expectedSkill, blockedBy, explanation }) {
  const { candidates, threshold, expectedRank, topGap, suggestion } = explanation;
  const lines = [`Cutoff: ${threshold.toFixed(3)}` + (topGap === null ? '' : ` | Top two gap: ${topGap.toFixed(3)}`)];
  for (const c of candidates) {
    const label = `#${c.rank} ${c.name}${c.rank === expectedRank ? ' (expected)' : ''}`;
    const parts = [`${label}: ${c.score.toFixed(3)}`, `terms: ${c.matchedTerms.join(', ') || 'none'}`];
    if (c.invocationBonus) parts.push(`invocation +${c.invocationBonus.toFixed(3)}`);
    if (c.nameBonus) parts.push(`name +${c.nameBonus.toFixed(3)}`);
    if (c.phraseBonus) parts.push(`phrase +${c.phraseBonus.toFixed(3)}`);
    if (c.coverage < 1) parts.push(`coverage x${c.coverage.toFixed(2)}`);
    if (c.exclusion) parts.push(`exclusion "${c.exclusion}" -${percent(c.penalty)}`);
    lines.push(parts.join(' | '));
  }
  if (blockedBy) lines.push(`${expectedSkill} (expected): not in routing catalog (${blockedBy})`);
  else if (expectedSkill !== 'NONE' && !expectedRank) lines.push(`${expectedSkill} (expected): unranked`);
  lines.push(`Suggestion: ${suggestion}`);
  return lines;
}

function displayWidth(value) {
  let width = 0;
  for (const char of value) {
    if (/\p{M}/u.test(char)) continue;
    width += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u{ff01}-\u{ff60}]/u.test(char) ? 2 : 1;
  }
  return width;
}

const statusColors = { pass: 32, warn: 33, error: 31, 'A+': 32, A: 32, B: 34, C: 33, D: 31, F: 31 };

function wrapName(name, width) {
  const lines = [];
  let part = '', used = 0;
  for (const char of name) {
    const size = displayWidth(char);
    while (used + size > width) {
      const split = part.lastIndexOf('-') + 1 || part.length;
      lines.push(part.slice(0, split));
      part = part.slice(split);
      used = displayWidth(part);
    }
    part += char;
    used += size;
  }
  return [...lines, part];
}

function summaryLine(parts, available, gap = '  |  ') {
  const width = text => displayWidth(stripVTControlCharacters(text));
  const full = parts.join(gap);
  if (width(full) <= available) return full;
  const compact = gap.trim() ? ' | ' : ' ';
  const lines = [];
  let line = parts[0];
  for (const item of parts.slice(1)) {
    const next = line + compact + item;
    if (width(next) <= available) line = next;
    else {
      lines.push(line);
      line = item;
    }
  }
  return [...lines, line].join('\n');
}

function terminalTable(rows, paint, available) {
  const widths = columns.map((header, i) => rows.reduce((w, row) => Math.max(w, displayWidth(row[i])), header.length));
  const otherColumns = widths.slice(1).reduce((sum, width) => sum + width, 0);
  const compact = available < otherColumns + widths[0] + 3 * (columns.length - 1);
  const gap = compact ? '  ' : ' | ';
  const room = available - otherColumns - gap.length * (columns.length - 1);
  widths[0] = Math.max(columns[0].length, Math.min(widths[0], room));
  const divider = paint(2, gap);
  function line(values, heading = false) {
    return values.map((value, i) => {
      const padding = ' '.repeat(widths[i] - displayWidth(value));
      const cell = heading ? paint(1, value) : i === 1 || i === 4 ? paint(statusColors[value], value) : value;
      return i < 2 || i === 4 ? cell + padding : padding + cell;
    }).join(divider);
  }
  const rule = widths.map(width => '\u{2500}'.repeat(width)).join(compact ? gap : '\u{2500}\u{253c}\u{2500}');
  const lines = [line(columns, true), paint(2, rule)];
  for (const [name, ...cells] of rows) {
    const [first, ...rest] = wrapName(name, widths[0]);
    lines.push(line([first, ...cells]), ...rest);
  }
  return lines;
}

function terminal(report, root) {
  const { NO_COLOR, FORCE_COLOR } = process.env;
  const color = !NO_COLOR && FORCE_COLOR !== '0' && (process.stdout.isTTY || FORCE_COLOR === '1');
  const paint = (code, text) => color ? `\x1b[${code}m${text}\x1b[0m` : text;
  const { skills, evaluation, totalAlwaysOnTokens, totalEstimatedTokens, readme } = report;
  const available = process.stdout.columns || Number(process.env.COLUMNS) || Infinity;
  const lines = [summaryLine([paint('1;36', 'skill-trigger'), `Skills: ${skills.length}`, routingLabel(evaluation),
    `Mode: ${oneLine(report.mode)}`, `${report.durationMs} ms`], available)];
  lines.push(summaryLine(discoveryParts(report), available));
  if (evaluation) lines.push(summaryLine(metrics(evaluation), available, '  '));
  else lines.push(report.hint);
  const references = skills.reduce((sum, s) => sum + s.referenceTokens, 0);
  const budget = [`Est. always-on: ${totalAlwaysOnTokens}`, `Est. body: ${totalEstimatedTokens - totalAlwaysOnTokens}`,
    `Est. references (on demand): ${references}`];
  if (evaluation?.mode === 'local') budget.push(`Cutoff: ${evaluation.threshold.toFixed(3)}`);
  lines.push(summaryLine(budget, available));
  if (skills.length) lines.push('', ...terminalTable(skillRows(report), paint, available));

  const issues = diagnostics(report, root);
  const collisions = evaluation?.collisions ?? [];
  if (issues.length || collisions.length) {
    lines.push('', paint(1, 'Diagnostics'), ...issues.map(issue => `  ${issue}`));
    if (collisions.length) lines.push(`  ${paint(1, 'Collision matrix')} (${collisions.length})`);
    for (const c of collisions) {
      lines.push(`  ${paint(31, oneLine(c.id))}  Expected: ${oneLine(c.expectedSkill)}  |  Actual: ${oneLine(c.actualSkill)}  |  ${oneLine(c.prompt)}`);
      if (c.explanation) {
        const tags = [c.explanation.code, ...c.explanation.signals].map(tag => `[${tag}]`).join(' ');
        lines.push(`    ${tags}`, ...explanationLines(c).map(line => `      ${oneLine(line)}`));
      } else {
        lines.push(`    Fix: ${oneLine(suggestion(c))}`);
      }
    }
  }
  if (readme) lines.push('', readme.message);
  if (readme?.snippet) lines.push(readme.snippet);
  else lines.push('', report.badge ?? `README badge: ${badgeFor(report)}`);
  return lines.join('\n');
}

function escapeMarkdown(value) {
  return oneLine(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\|`*_\[\]]/g, '\\$&');
}

function markdownTable(headers, rows) {
  const line = cells => `| ${cells.join(' | ')} |`;
  const alignment = headers.map(header => {
    if (header === 'Budget Grade') return ':---:';
    return ['Skill', 'Lint', 'Case', 'Expected', 'Actual', 'Prompt'].includes(header) ? '---' : '---:';
  });
  return [line(headers), line(alignment), ...rows.map(row => line(row.map(escapeMarkdown)))].join('\n');
}

function markdownDetails(report, root) {
  const issues = diagnostics(report, root);
  const collisions = report.evaluation?.collisions ?? [];
  if (!issues.length && !collisions.length) return '';
  const parts = ['<details><summary>Diagnostics</summary>'];
  if (issues.length) parts.push(issues.map(issue => `- ${escapeMarkdown(issue)}`).join('\n'));
  if (collisions.length) {
    parts.push('### Collision matrix', markdownTable(['Case', 'Expected', 'Actual', 'Prompt'],
      collisions.map(c => [c.id, c.expectedSkill, c.actualSkill, c.prompt])));
    parts.push(markdownTable(['Skill', 'TP', 'FP', 'FN', 'Precision', 'Recall'],
      report.evaluation.perSkill.map(s => [s.name, s.tp, s.fp, s.fn, percent(s.precision), percent(s.recall)])));
    for (const c of collisions) {
      if (!c.explanation) continue;
      const tags = [c.explanation.code, ...c.explanation.signals].map(tag => `\`${tag}\``).join(' · ');
      parts.push(`**${escapeMarkdown(c.id)}** · ${tags}`,
        explanationLines(c).map(line => `- ${escapeMarkdown(line)}`).join('\n'));
    }
  }
  return [...parts, '</details>'].join('\n\n');
}

function scorecard(report, details = '') {
  const { evaluation, mode } = report;
  const count = evaluation?.total ?? 0;
  const summary = [`**${routingLabel(evaluation)}**`, ...(evaluation ? metrics(evaluation) : [])];
  const separator = ' \u{00b7} ';
  const source = [`Benchmarked with [skill-trigger](${repository})`, `Mode: ${escapeMarkdown(mode)}`,
    `${count} case${count === 1 ? '' : 's'}`];
  return [
    `## skill-trigger ${report.badge ?? badgeFor(report)}`,
    discoveryParts(report, Boolean(details)).join(separator),
    summary.join(separator),
    markdownTable(columns, skillRows(report)),
    details,
    `<sub>${source.join(separator)}</sub>`,
  ].filter(Boolean).join('\n\n');
}

function readmeMarkers(text) {
  const markers = [];
  // A code span can wrap within a paragraph. Only an equal-length run closes it.
  const inline = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!-- skill-trigger:(?:start|end) -->/gsu;
  function scan(start, end) {
    for (const match of text.slice(start, end).matchAll(inline)) {
      if (match[1]) continue;
      match.index += start;
      markers.push(match);
    }
  }

  let fence;
  let start = 0;
  for (const match of text.matchAll(/^([^\r\n]*)(?:\r\n?|\n|$)/gm)) {
    const line = match[1];
    const marker = /^\u{feff}? {0,3}(`{3,}(?=[^`]*$)|~{3,})/u.exec(line)?.[1];
    const next = match.index + match[0].length;
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
    } else if (marker) {
      scan(start, match.index);
      fence = marker;
    } else if (/^\s*$|^ {0,3}(?:#{1,6}(?:\s|$)|(?:=+|-+|([*_-])(?:[ \t]*\1){2,})\s*$)/.test(line)) {
      // Blank lines, headings and thematic breaks end the previous paragraph.
      scan(start, match.index);
      scan(match.index, next);
    } else {
      continue;
    }
    start = next;
  }
  scan(start, text.length);
  return markers;
}

export function updateReadme(file, report) {
  const text = readFileSync(file, 'utf8');
  const markers = readmeMarkers(text);
  // Shared scorecards omit paths, prompts, diagnostic details and run-specific timing.
  const card = scorecard(report);
  if (markers.length !== 2 || markers[0][0] !== startMarker || markers[1][0] !== endMarker) {
    return {
      status: 'missing-anchors',
      message: 'README unchanged. Use exactly one matching pair of markers. Paste this block outside code fences:',
      snippet: `${startMarker}\n${card}\n${endMarker}`,
    };
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const body = newline + card.replaceAll('\n', newline) + newline;
  const updated = text.slice(0, markers[0].index + startMarker.length) + body + text.slice(markers[1].index);
  if (updated === text) return { status: 'unchanged', message: 'README scorecard is up to date.' };
  writeFileSync(file, updated);
  return { status: 'updated', message: 'Updated the README scorecard.' };
}

export function formatReport(report, root, format) {
  if (format === 'json') return JSON.stringify(report, null, 2);
  if (format === 'markdown') {
    if (report.readme?.snippet) return `${report.readme.message}\n\n${report.readme.snippet}`;
    return scorecard(report, markdownDetails(report, root));
  }
  return terminal(report, root);
}
