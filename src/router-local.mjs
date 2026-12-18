import { splitTriggerText } from './lint-tokens.mjs';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set([
  ...'a an the and or of to for on in at by from as into with about without is are be been do does can could should would'.split(' '),
  ...'this that these those it its i me my we our you your they please help use uses using when if then ask asks need needs want wants user users skill trigger'.split(' '),
  // Common Chinese particles, pronouns and request verbs.
  '\u{7684}', '\u{4e86}', '\u{5728}', '\u{548c}', '\u{4e0e}', '\u{5f53}', '\u{65f6}', '\u{4e3a}', '\u{8bf7}', '\u{6211}',
  '\u{4f7f}\u{7528}', '\u{9700}\u{8981}', '\u{8fdb}\u{884c}', '\u{7528}\u{6237}', '\u{7528}\u{4e8e}', '\u{5e2e}\u{6211}',
]);

function stem(word) {
  if (!/^[a-z]{4,}$/.test(word)) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(?:ss|sh|ch|x|z)es$/.test(word)) word = word.slice(0, -2);
  else if (!/(?:ss|us|is)$/.test(word)) word = word.replace(/s$/, '');
  if (/^.{3,}(?:ing|ed)$/.test(word)) {
    word = word.replace(/(?:ing|ed)$/, '').replace(/([bdgmnprt])\1$/, '$1');
  }
  return word.replace(/ation$/, 'at').replace(/(.{2}[^e])e$/, '$1');
}

export function keywords(text) {
  const normalized = text.normalize('NFKC')
    // Keep names such as MySQL distinct from SQL before dropping stopwords.
    .replace(/\b[A-Z][a-z]+[A-Z]{2,}\b/g, name => name.toLowerCase())
    .replace(/\b([A-Z]{2,})s\b/g, '$1')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').toLowerCase();
  const words = /[^\x00-\x7f]/.test(normalized)
    ? Array.from(segmenter.segment(normalized)).filter(p => p.isWordLike).map(p => p.segment)
    : normalized.split(' ');
  return words.filter(word => word && !stop.has(word));
}

export function tokenize(text) {
  return keywords(text).map(stem);
}

// Background statements must neither trigger a skill nor veto a different one.
const background = /\b(?:out of scope|not in scope|outside (?:the )?scope|(?:is|are) (?:already )?(?:done|settled|completed?|finished|resolved))\.?$/i;
const conditional = /\b(?:if|whether|when|once|until|before|after|why|how|that|which|not (?:out of|outside))\b/i;
const completed = /\u{5df2}\u{7ecf}?(?:\u{5b8c}\u{6210}|\u{89e3}\u{51b3})$/u;

function taskText(prompt) {
  return prompt.split(/(?<=[.!?])\s+|[,;\n\u{3002}\u{ff0c}\u{ff1b}]/u)
    .filter(part => {
      const clause = part.trim();
      if (completed.test(clause)) return clause.includes('\u{662f}\u{5426}');
      return !background.test(clause) || conditional.test(clause);
    })
    .join(' ');
}

function bigrams(tokens) {
  return tokens.slice(1).map((term, i) => `${tokens[i]} ${term}`);
}

function intersectionSize(a, b) {
  let count = 0;
  for (const term of a) if (b.has(term)) count++;
  return count;
}

export function descriptionOverlaps(catalog) {
  const sets = catalog.map(s => new Set(tokenize(splitTriggerText(s.description).positive)));
  const overlaps = [];
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const [a, b] = sets[i].size <= sets[j].size ? [sets[i], sets[j]] : [sets[j], sets[i]];
      if (a.size <= b.size * 0.45) continue;
      const shared = intersectionSize(a, b);
      const similarity = shared / (a.size + b.size - shared);
      if (similarity > 0.45) overlaps.push({ skills: [catalog[i].name, catalog[j].name], similarity });
    }
  }
  return overlaps;
}

function indexSkill({ name, description }) {
  const { positive, exclusions } = splitTriggerText(description);
  const title = tokenize(name);
  const terms = tokenize(positive);
  const tf = new Map();
  for (const term of [...title, ...terms]) tf.set(term, (tf.get(term) ?? 0) + 1);
  return {
    name, tf, title: new Set(title), length: title.length + terms.length,
    phrases: new Set([...bigrams(title), ...bigrams(terms)]),
    exclusions: exclusions.map(text => ({ text, terms: new Set(tokenize(text)) })).filter(e => e.terms.size),
  };
}

function byScore(a, b) {
  return b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function createLocalRouter(catalog, { threshold, explain = false } = {}) {
  const docs = catalog.map(indexSkill);
  const df = new Map();
  for (const doc of docs) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / docs.length || 1;
  const idf = n => Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  // Scale bonuses and the cutoff by the IDF of a term unique to one skill.
  const unit = docs.length ? idf(1) : 1;
  const cutoff = threshold ?? 1.5 * unit;
  if (!Number.isFinite(cutoff) || cutoff < 0) throw new Error('--threshold must be a non-negative number.');
  const k1 = 1.2;
  const b = 0.75;
  for (const doc of docs) {
    const norm = k1 * (1 - b + b * doc.length / avgLength);
    for (const [term, count] of doc.tf) {
      doc.tf.set(term, idf(df.get(term)) * count * (k1 + 1) / (count + norm));
    }
  }

  function route(prompt) {
    const words = keywords(taskText(prompt));
    const tokens = words.map(stem);
    const query = new Set(tokens);
    const phrases = new Set(bigrams(tokens));
    const candidates = explain ? [] : null;
    // A literal skill command can name a stopword without making it a keyword in ordinary prose.
    const command = prompt.trim().toLowerCase();
    const invoked = command.startsWith('/') ? command.slice(1).split(/\s/, 1)[0]
      : /^(?:use|run|invoke)\s+([a-z0-9-]+)[.!?]?$/.exec(command)?.[1];
    let best;
    for (const doc of docs) {
      const invocationBonus = doc.name === invoked ? 2 * unit : 0;
      let score = invocationBonus;
      let hits = 0;
      for (const term of query) {
        const weight = doc.tf.get(term);
        if (weight === undefined) continue;
        score += weight;
        hits++;
      }
      if (!score) continue;
      const termScore = score - invocationBonus;
      const phraseUnits = 1.25 * intersectionSize(phrases, doc.phrases);
      const nameHits = intersectionSize(doc.title, query);
      const nameUnits = nameHits && nameHits === doc.title.size ? 2 : 0;
      score += unit * (phraseUnits + nameUnits);
      // Keep full weight when the description covers at least half the query.
      const coverage = nameHits || invocationBonus ? 1 : Math.min(1, 2 * hits / query.size);
      score *= coverage;
      // A complete exclusion vetoes even an exact name match. Partial matches cost less.
      let overlap = 0, exclusion = null;
      for (const { terms, text } of doc.exclusions) {
        const fraction = intersectionSize(terms, query) / terms.size;
        if (fraction > overlap) {
          overlap = fraction;
          exclusion = text;
        }
      }
      const penalty = overlap ** 2;
      const candidate = { name: doc.name, score: score * (1 - penalty), penalty };
      if (!best || byScore(candidate, best) < 0) best = candidate;
      if (candidates) {
        // Show the user's words, not the stemmer's internal keys. Never use labels to score.
        const matchedTerms = [...new Set(words.filter((_, i) => doc.tf.has(tokens[i])))];
        candidates.push({ ...candidate, matchedTerms, termScore, invocationBonus, nameBonus: unit * nameUnits,
          nameOnly: Boolean(nameUnits && !invocationBonus && hits === nameHits),
          phraseBonus: unit * phraseUnits, coverage, scoreBeforeExclusion: score, exclusion });
      }
    }
    const score = best?.score ?? 0;
    const selectedSkill = score > 0 && score >= cutoff ? best.name : 'NONE';
    const reason = best
      ? `Top match: ${best.name} (${score.toFixed(3)} vs. ${cutoff.toFixed(3)} cutoff${best.penalty ? ', exclusion applied' : ''}).`
      : 'No matching terms.';
    const decision = { selectedSkill, score, reason };
    if (candidates) decision.candidates = candidates.sort(byScore);
    return decision;
  }
  return { route, threshold: cutoff };
}
