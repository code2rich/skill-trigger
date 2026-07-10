import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { splitTriggerText } from './lint-tokens.mjs';
import { keywords } from './router-local.mjs';

function templates({ name, frontmatter }) {
  const description = typeof frontmatter.description === 'string' ? frontmatter.description : '';
  const { positive, exclusions } = splitTriggerText(description);
  const title = keywords(name);
  const terms = [...new Set(keywords(positive))];
  const topic = [...new Set([...terms, ...title])].slice(0, 5).join(', ') || name;
  const related = terms.filter(word => !title.includes(word));
  const exclusion = exclusions.map(text => text.trim().replace(/^(?:for|to|when)\s+/i, '')).find(Boolean);
  const term = related[0] ?? title[0] ?? name;
  return [
    { prompt: `/${name} [describe your input]`, expectedSkill: name },
    { prompt: `Help me with [a task involving ${topic}].`, expectedSkill: name },
    { prompt: `What does "${term}" mean in a glossary?`, expectedSkill: null },
    { prompt: exclusion ? `I need help with ${exclusion}.` : `Translate "${related.at(-1) ?? term}" into Spanish.`, expectedSkill: null },
  ];
}

export function initEvals(file, skills, { force = false } = {}) {
  const cases = skills.flatMap(templates).map(({ prompt, expectedSkill }, index) => ({
    id: `case-${index + 1}`, prompt, expectedSkill, type: expectedSkill === null ? 'negative' : 'positive',
  }));
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, JSON.stringify({ cases }, null, 2) + '\n', { flag: force ? 'w' : 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`${file} already exists. Use --force to overwrite it.`);
    throw error;
  }
  return { file, caseCount: cases.length };
}
