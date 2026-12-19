import { isUtf8 } from 'node:buffer';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const punctuation = /[\p{P}\p{S}]/u;

export function estimateTokens(text) {
  if (typeof text !== 'string' || !text.trim()) return 0;
  let chars = 0;
  let words = 0;
  let inWord = false;
  let weighted = 0;
  for (const char of text) {
    if (cjk.test(char)) weighted += 1.5;
    else if (punctuation.test(char)) weighted++;
    else {
      chars++;
      const isWord = !/\s/u.test(char);
      if (isWord && !inWord) words++;
      inWord = isWord;
      continue;
    }
    inWord = false;
  }
  // Short words still cost a token. Round only after combining scripts.
  return Math.ceil(Math.max(words, chars / 4) + weighted);
}

export function gradeTokens(alwaysOnTokens, bodyTokens) {
  if (alwaysOnTokens <= 120 && bodyTokens <= 2500) return 'A';
  if (alwaysOnTokens <= 200 && bodyTokens <= 4500) return 'B';
  if (alwaysOnTokens <= 300 && bodyTokens <= 7000) return 'C';
  return 'D';
}

function countReferences(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += countReferences(path);
    else if (entry.isFile()) {
      const contents = readFileSync(path);
      if (!contents.includes(0) && isUtf8(contents)) total += estimateTokens(contents.toString('utf8'));
    }
  }
  return total;
}

export function auditTokens({ frontmatter, body, filePath }) {
  const alwaysOnTokens = estimateTokens(frontmatter.name) + estimateTokens(frontmatter.description);
  const bodyTokens = estimateTokens(body);
  const references = join(dirname(filePath), 'references');
  const referenceTokens = lstatSync(references, { throwIfNoEntry: false })?.isDirectory()
    ? countReferences(references) : 0;
  return { alwaysOnTokens, bodyTokens, referenceTokens, grade: gradeTokens(alwaysOnTokens, bodyTokens) };
}

const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const negativeAction = /(?:do not|don['’]t|never) (?:use|trigger|activate)(?: (?:this|the) skill)?/u;
const condition = String.raw`\b(?:${negativeAction.source}|skip(?: only)?|not(?: applicable)?|avoid using) (?:when(?:ever)?|if|unless)\b`;
const exclusion = String.raw`\b(?:${negativeAction.source}(?: for)?|not (?:for|intended for|suitable for|applicable to)|avoid using|does not apply to|exclud(?:es?|ing))\b`;
const zhCondition = /以下(?:情况|场景)(?:下)?不(?:触发|适用)|当[^，,]*?时[，,]?\s*不(?:要|应)?(?:触发|使用|激活)|不(?:应|要)在[^，,]*?(?:使用|触发|激活)/u;
const zhExclusion = /不(?:适用于?|用于|支持)|(?:不[要应]|请?勿)(?:使?用于?|触发|激活)|排除/u;
// Match the earliest boundary; at the same position 'do not trigger when' beats 'do not trigger'.
const boundary = new RegExp(`(?<conditional>${condition}|${zhCondition.source})|${exclusion}|${zhExclusion.source}`, 'iu');
const trigger = /\b(?:when(?:ever)?|if|for|trigger(?:s|ed|ing)?|use(?: this skill)? to)\b[\s:]+\S/i;
const action = /\b(?:use|(?:analy[sz]e|build|check|convert|create|debug|detect|draft|extract|fix|format|generate|parse|run|summarize|test|update|validate|write)s?|[a-z]{3,}ing)\b/i;
const directTask = /\b(?:audit(?:s|ing)?|review(?:s|ing)?|migrat(?:e|es|ing))\s+[\p{L}\p{N}]/iu;
// Chinese trigger phrases and task verbs do not require word boundaries.
const chineseIntent = /\u{5f53}.+\u{65f6}|\u{7528}\u{4e8e}|\u{89e6}\u{53d1}|\u{5ba1}[\u{67e5}\u{8ba1}]|\u{8fc1}\u{79fb}/u;

// A mention cannot establish that a condition holds. Only explicit lists are keyword vetoes.
export function splitTriggerText(description) {
  const positive = [];
  const exclusions = [];
  const conditions = [];
  // Keep alternatives such as "SKIP when ...; OR ..." inside the same condition.
  const sentences = description.split(/\.(?=\s|$)|[!?。！？]|[;\n；](?!\s*(?:or\b|或))/iu);
  for (const part of sentences) {
    const sentence = part.trim().replace(/\s+/gu, ' ');
    const match = boundary.exec(sentence);
    const prefix = match ? sentence.slice(0, match.index).trim() : sentence;
    if (prefix) positive.push(prefix);
    if (!match) continue;
    if (match.groups.conditional) {
      conditions.push(sentence.slice(match.index));
    } else {
      const excluded = sentence.slice(match.index + match[0].length).replace(/^[:：\s]+/u, '');
      exclusions.push(...excluded.split(/\b(?:or|and)\b|[,/，、]/iu).map(s => s.trim()).filter(Boolean));
    }
  }
  return { positive: positive.join(' '), exclusions, conditions };
}

function hasTriggerIntent(positive) {
  return directTask.test(positive) || chineseIntent.test(positive) || (trigger.test(positive) && action.test(positive));
}

function linkExists(dir, href) {
  try {
    return existsSync(join(dir, decodeURIComponent(href)));
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return existsSync(join(dir, href));
  }
}

export const boundaryAdvisory = 'description-negative-boundary';
export const isBoundaryAdvisory = finding => finding.ruleId === boundaryAdvisory;

export function lintSkill(skill, { multiSkill = false, duplicate = false } = {}) {
  const findings = [];
  function report(ruleId, severity, message, line) {
    const finding = { ruleId, severity, message };
    if (line !== undefined) finding.line = line;
    findings.push(finding);
  }

  const { frontmatter, dirName, body, locations } = skill;
  const { name, description } = frontmatter;
  const nameLine = locations?.fields.name;
  const descriptionLine = locations?.fields.description;
  for (const { code, message, line } of skill.errors) {
    report('frontmatter-valid', 'error', `${code}: ${message}`, line);
  }
  if (!skill.errors.length) {
    for (const key of ['name', 'description']) {
      if (typeof frontmatter[key] !== 'string' || !frontmatter[key].trim()) {
        report('frontmatter-valid', 'error', `Expected a non-empty "${key}" string in frontmatter.`, locations?.fields[key] ?? 1);
      }
    }
  }
  if (typeof name === 'string' && name.trim()) {
    if (name.length > 64 || !validName.test(name)) {
      report('name-format', 'error', 'Use 1-64 lowercase letters (a-z) or digits with single hyphens between words.', nameLine);
    } else if (name !== dirName) {
      report('name-format', 'error', `Expected name "${dirName}" to match the parent directory.`, nameLine);
    }
    if (duplicate) report('duplicate-name', 'error', `Duplicate skill name "${name}".`, nameLine);
  }

  if (typeof description === 'string' && description.trim()) {
    const { positive, exclusions, conditions } = splitTriggerText(description);
    const length = [...description.trim()].length;
    if (length > 1024) {
      report('description-length', 'error', `Expected 1-1024 characters in description, found ${length}.`, descriptionLine);
    } else if (length < 60) {
      report('description-length', 'warn', `Description has ${length} characters. Aim for at least 60.`, descriptionLine);
    }
    if (!hasTriggerIntent(positive)) {
      report('description-trigger-clarity', 'warn', 'Describe the task and when to trigger it. Try "Use when the user asks to ...".', descriptionLine);
    }
    if (multiSkill && !exclusions.length && !conditions.length) {
      report(boundaryAdvisory, 'warn', 'No explicit exclusion wording detected in the description. Consider clarifying where skills overlap.', descriptionLine);
    }
  }

  for (const href of skill.markdownLinks) {
    if (!linkExists(dirname(skill.filePath), href)) {
      report('broken-relative-links', 'error', `Relative target not found: ${href}`, locations?.links.get(href));
    }
  }
  const lines = body.split('\n').length - Number(body.endsWith('\n') || !body);
  if (lines >= 500) {
    report('body-length', 'warn',
      `Body has ${lines} lines (recommended: under 500). Move details to references/ for progressive disclosure.`,
      locations && locations.body + 499);
  }
  return findings;
}

export function lintSkills(discovered) {
  const counts = new Map();
  for (const { frontmatter: { name } } of discovered) counts.set(name, (counts.get(name) ?? 0) + 1);
  return discovered.map(skill => {
    const findings = lintSkill(skill, {
      multiSkill: discovered.length > 1,
      duplicate: counts.get(skill.frontmatter.name) > 1,
    });
    const tokens = auditTokens(skill);
    const { source, locations, ...details } = skill;
    return {
      ...details,
      ...tokens,
      estimatedTokens: tokens.alwaysOnTokens + tokens.bodyTokens,
      errors: findings.filter(f => f.severity === 'error'),
      warnings: findings.filter(f => f.severity === 'warn'),
    };
  });
}
