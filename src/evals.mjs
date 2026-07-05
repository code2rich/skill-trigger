import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function initEvals(file, skills) {
  const names = [...new Set(skills.map(skill => skill.name))];
  const cases = names.flatMap((name, i) => [
    { id: `case-${2 * i + 1}`, prompt: `Use ${name}.`, expectedSkill: name, type: 'positive' },
    { id: `case-${2 * i + 2}`, prompt: `What is ${17 + i} + 25?`, expectedSkill: null, type: 'negative' },
  ]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ cases }, null, 2) + '\n', { flag: 'wx' });
  return { file, caseCount: cases.length };
}

function caseList(data) {
  const cases = Array.isArray(data) ? data : data?.cases;
  if (!Array.isArray(cases)) throw new Error('Expected an array of cases or an object with a cases array.');
  return cases;
}

export function readCases(file, optional) {
  try {
    return caseList(JSON.parse(readFileSync(file, 'utf8').replace(/^\u{feff}/u, '')));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return [];
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

export function normalizeCases(data, names) {
  const ids = new Set();
  return caseList(data).map((sample, index) => {
    const path = `cases[${index}]`;
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw new Error(`${path} must be an object.`);
    const { id = `case-${index + 1}` } = sample;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new Error(`${path}.id must be a unique, non-empty string.`);
    ids.add(id);

    let { prompt, expectedSkill } = sample;
    if (prompt === undefined && expectedSkill === undefined && typeof sample.shouldTrigger === 'boolean') {
      if (!names.has(sample.skill)) throw new Error(`${path}.skill must name a known skill.`);
      prompt = sample.query;
      expectedSkill = sample.shouldTrigger ? sample.skill : null;
    }
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error(`${path}.prompt must be a non-empty string.`);
    if (expectedSkill === null) expectedSkill = 'NONE';
    if (expectedSkill !== 'NONE' && !names.has(expectedSkill)) {
      throw new Error(`${path}.expectedSkill must be a known skill, null or "NONE".`);
    }
    const type = expectedSkill === 'NONE' ? 'negative' : 'positive';
    if (sample.type !== undefined && sample.type !== type) {
      throw new Error(`${path}.type must be "${type}" for expectedSkill "${expectedSkill}".`);
    }
    return { id, prompt, expectedSkill, type };
  });
}
