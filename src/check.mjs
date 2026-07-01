import { evaluate } from './evals.mjs';

function estimateTokens(text) {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4) + other;
}

function audit({ source, ...skill }, duplicates) {
  const { name, description } = skill.frontmatter;
  const errors = [...skill.errors];
  const warnings = [];
  if (!errors.length) {
    if (typeof name !== 'string' || [...name].length > 64 || !/^[a-z0-9\p{Script=Han}]+(?:-[a-z0-9\p{Script=Han}]+)*$/u.test(name)) {
      errors.push({
        code: 'INVALID_NAME',
        message: 'Use 1-64 characters for name: lowercase a-z, digits or Han characters, with single hyphens between words.',
      });
    } else if (name !== skill.dirName) {
      warnings.push({ code: 'NAME_MISMATCH', message: `Skill name does not match the directory name "${skill.dirName}".` });
    }
    if (typeof description !== 'string' || !description.trim() || [...description.trim()].length > 1024) {
      errors.push({ code: 'INVALID_DESCRIPTION', message: 'The description must be a string of 1-1024 characters.' });
    }
  }
  if (duplicates.has(skill.name)) {
    errors.push({ code: 'DUPLICATE_NAME', message: `Duplicate skill name: ${skill.name}.` });
  }
  if (!skill.body.trim()) warnings.push({ code: 'EMPTY_BODY', message: 'The skill body is empty.' });
  if (skill.lineCount > 500) warnings.push({ code: 'LONG_SKILL', message: 'SKILL.md exceeds 500 lines.' });
  return { ...skill, estimatedTokens: estimateTokens(source), errors, warnings };
}

export async function check(discovered, cases, { mode, strict }) {
  const seen = new Set();
  const duplicates = new Set();
  for (const { name } of discovered) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const skills = discovered.map(skill => audit(skill, duplicates));
  const totalEstimatedTokens = skills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const evaluation = await evaluate(skills, cases, mode);
  const failed = skills.some(s => s.errors.length) || (evaluation && evaluation.passed !== evaluation.total);
  const warnings = !skills.length || skills.some(s => s.warnings.length) || evaluation?.collisions.length;
  return { ok: !failed && !(strict && warnings), skills, totalEstimatedTokens, evaluation };
}
