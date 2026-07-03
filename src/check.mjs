import { evaluate } from './evals.mjs';
import { lintSkills } from './lint-tokens.mjs';

export async function check(discovered, cases, { mode, strict }) {
  const skills = lintSkills(discovered);
  const totalEstimatedTokens = skills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const totalAlwaysOnTokens = skills.reduce((sum, s) => sum + s.alwaysOnTokens, 0);
  const evaluation = await evaluate(skills, cases, mode);
  const failed = skills.some(s => s.errors.length) || (evaluation && evaluation.passed !== evaluation.total);
  const warnings = !skills.length || skills.some(s => s.warnings.length) || evaluation?.collisions.length;
  return { ok: !failed && !(strict && warnings), skills, totalEstimatedTokens, totalAlwaysOnTokens, evaluation };
}
