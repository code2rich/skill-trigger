import { evaluate, routingCatalog, scoreProject } from './evaluator.mjs';
import { lintSkills } from './lint-tokens.mjs';
import { llmSettings } from './router-llm.mjs';
import { descriptionOverlaps } from './router-local.mjs';

export async function check(discovered, cases, options = {}) {
  const { strict = false, minAccuracy = 85 } = options;
  const skills = lintSkills(discovered);
  const totalEstimatedTokens = skills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const totalAlwaysOnTokens = skills.reduce((sum, s) => sum + s.alwaysOnTokens, 0);
  const overlaps = descriptionOverlaps(routingCatalog(skills));
  const evaluation = await evaluate(skills, cases, options);
  const router = evaluation ?? (options.mode === 'llm' ? llmSettings(options) : null);
  const mode = router?.provider ? `llm:${router.model ?? router.provider}` : 'local';
  const errors = skills.some(s => s.errors.length);
  const warnings = !skills.length || skills.some(s => s.warnings.length) || overlaps.length > 0;
  const belowMinimum = evaluation && evaluation.accuracy < minAccuracy / 100;
  return {
    ok: !errors && !(strict && (warnings || belowMinimum)),
    mode, strict, minAccuracy,
    ...scoreProject(skills, evaluation),
    skills, totalEstimatedTokens, totalAlwaysOnTokens, overlaps, evaluation,
    ...(!evaluation && { hint: 'No trigger cases. Run "skill-trigger init" or "npx @fonecc/skill-trigger init".' }),
  };
}
