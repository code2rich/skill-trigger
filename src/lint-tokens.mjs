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
const englishBoundary = /\b(?:(?:do not|don['\u{2019}]t|never) use(?: this skill)?|not (?:for|when|intended for|suitable for|applicable to)|avoid using|does not apply to|exclud(?:es?|ing))\b/u;
// Chinese equivalents of "not applicable", "not for", "unsupported" and "do not use".
const chineseBoundary = /\u{4e0d}(?:\u{9002}\u{7528}\u{4e8e}?|\u{7528}\u{4e8e}|\u{652f}\u{6301})|(?:\u{4e0d}[\u{8981}\u{5e94}]|\u{8bf7}?\u{52ff})\u{4f7f}?\u{7528}\u{4e8e}?/u;
const boundary = new RegExp(`${englishBoundary.source}|${chineseBoundary.source}|\u{6392}\u{9664}`, 'iu');
const conditionalSkip = /\bskip (?:only )?when\s+\S/i;
const trigger = /\b(?:when(?:ever)?|if|for|trigger(?:s|ed|ing)?|use(?: this skill)? to)\b[\s:]+\S/i;
const action = /\b(?:use|(?:analy[sz]e|build|check|convert|create|debug|detect|draft|extract|fix|format|generate|parse|run|summarize|test|update|validate|write)s?|[a-z]{3,}ing)\b/i;
const directTask = /\b(?:audit(?:s|ing)?|review(?:s|ing)?|migrat(?:e|es|ing))\s+[\p{L}\p{N}]/iu;
// Chinese trigger phrases and task verbs do not require word boundaries.
const chineseIntent = /\u{5f53}.+\u{65f6}|\u{7528}\u{4e8e}|\u{89e6}\u{53d1}|\u{5ba1}[\u{67e5}\u{8ba1}]|\u{8fc1}\u{79fb}/u;

// Preserve exclusions for scoring, but never index them as positive keywords.
export function splitTriggerText(description) {
  const positive = [];
  const exclusions = [];
  const sentences = description.split(/\.(?=\s|$)|[!?;\n\u{3002}\u{ff01}\u{ff1f}\u{ff1b}]/u);
  for (const sentence of sentences) {
    const skip = conditionalSkip.exec(sentence);
    const match = boundary.exec(sentence);
    // Conditional prose is not a keyword veto: mentioning an excluded provider
    // does not establish that the user is actually working on that provider.
    if (skip && (!match || skip.index < match.index)) {
      positive.push(sentence.slice(0, skip.index));
      continue;
    }
    if (!match) {
      positive.push(sentence);
      continue;
    }
    positive.push(sentence.slice(0, match.index));
    const excluded = sentence.slice(match.index + match[0].length);
    exclusions.push(...excluded.split(/\b(?:or|and)\b|[,/\u{ff0c}\u{3001}]/iu));
  }
  return { positive: positive.join(' ').trim(), exclusions };
}

function hasTriggerIntent(description) {
  const { positive } = splitTriggerText(description);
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
    const text = description.trim().replace(/\s+/gu, ' ');
    const length = [...description.trim()].length;
    if (length > 1024) {
      report('description-length', 'error', `Expected 1-1024 characters in description, found ${length}.`, descriptionLine);
    } else if (length < 60) {
      report('description-length', 'warn', `Description has ${length} characters. Aim for at least 60.`, descriptionLine);
    }
    if (!hasTriggerIntent(text)) {
      report('description-trigger-clarity', 'warn', 'Describe the task and when to trigger it. Try "Use when the user asks to ...".', descriptionLine);
    }
    if (multiSkill && !boundary.test(text) && !conditionalSkip.test(text)) {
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
