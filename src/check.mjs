import { evaluate, routingCatalog, scoreProject } from './evaluator.mjs';
import { lintSkills } from './lint-tokens.mjs';
import { descriptionOverlaps } from './router-local.mjs';

export async function check(discovered, cases, options = {}) {
  const skills = lintSkills(discovered);
  const totalEstimatedTokens = skills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const totalAlwaysOnTokens = skills.reduce((sum, s) => sum + s.alwaysOnTokens, 0);
  const overlaps = descriptionOverlaps(routingCatalog(skills));
  const evaluation = await evaluate(skills, cases, options);
  const failed = skills.some(s => s.errors.length) || evaluation?.collisions.length;
  const warnings = !skills.length || skills.some(s => s.warnings.length) || overlaps.length;
  return {
    ok: !failed && !(options.strict && warnings),
    ...scoreProject(skills, evaluation),
    skills, totalEstimatedTokens, totalAlwaysOnTokens, overlaps, evaluation,
    ...(!evaluation && { hint: 'No trigger cases. Run "skill-trigger init" to create a starter suite.' }),
  };
}
