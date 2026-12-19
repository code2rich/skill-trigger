import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate } from '../src/evaluator.mjs';
import { normalizeCases } from '../src/evals.mjs';
import { createLocalRouter, descriptionOverlaps, tokenize } from '../src/router-local.mjs';
import { createLLMRouter } from '../src/router-llm.mjs';

const catalog = [
  { name: 'lint', description: 'Check source files for formatting errors and style violations.' },
  { name: 'notes', description: 'Draft release announcements from the changelog.' },
];
const decision = { selectedSkill: 'lint', confidence: 0.9, reason: 'The prompt requests a style check.' };
const openai = { OPENAI_API_KEY: 'mock-key' };
const completion = text => Response.json({ choices: [{ finish_reason: 'stop', message: { content: text } }] });

test('accepts both case file formats, null, NONE and legacy starter files', async () => {
  const cases = [
    { id: 'p', prompt: 'Check source files for style violations.', expectedSkill: 'lint', type: 'positive' },
    { id: 'n1', prompt: 'Plan a holiday.', expectedSkill: null, type: 'negative' },
    { id: 'n2', prompt: 'Compute 17 + 25.', expectedSkill: 'NONE', type: 'negative' },
  ];
  const array = await evaluate(catalog, cases);
  assert.deepEqual(array, await evaluate(catalog, { cases }));
  assert.equal(array.accuracy, 1);
  assert.deepEqual(array.cases.map(c => c.selectedSkill), ['lint', 'NONE', 'NONE']);
  const legacy = await evaluate(catalog, [{ skill: 'lint', query: 'Use lint.', shouldTrigger: true }]);
  assert.equal(legacy.passed, 1);
  assert.equal(await evaluate(catalog, []), null);
});

test('scores exact empty and singleton target sets without using the answer as the decision', async () => {
  const result = await evaluate(catalog, { cases: [
    { prompt: 'Use lint.', expectedSkills: [] },
    { prompt: 'Use lint.', expectedSkills: ['notes'] },
    { prompt: 'Use lint.', expectedSkills: ['lint'] },
  ] });
  assert.deepEqual(result.cases.map(c => c.selectedSkill), ['lint', 'lint', 'lint']);
  assert.deepEqual([result.tp, result.fp, result.fn, result.tn], [1, 2, 1, 0]);
});

test('rejects ambiguous or inconsistent target sets before routing', async () => {
  const sample = { prompt: 'Use lint.', skill: 'lint', shouldActivate: true, expectedSkills: ['lint'] };
  for (const [fields, field] of [
    [{ expectedSkills: 'lint' }, 'expectedSkills'], [{ expectedSkills: null }, 'expectedSkills'],
    [{ expectedSkills: [null] }, 'expectedSkills'], [{ expectedSkills: ['unknown'] }, 'expectedSkills'],
    [{ expectedSkills: ['lint', 'notes'] }, 'expectedSkills'], [{ expectedSkill: null }, 'expectedSkill'],
    [{ skill: 'unknown' }, 'skill'], [{ shouldActivate: 'true' }, 'shouldActivate'],
    [{ shouldActivate: false }, 'shouldActivate'], [{ expectedSkills: [] }, 'shouldActivate'],
  ]) {
    await assert.rejects(evaluate(catalog, [{ ...sample, ...fields }], { mode: 'llm', env: {} }),
      error => error.message.startsWith(`cases[0].${field} `));
  }
});

test('rejects malformed cases before starting any requests', async () => {
  const sample = { id: 'valid', prompt: 'Run lint.', expectedSkill: 'lint' };
  for (const bad of [null, {}, { ...sample, id: 'valid' }, { ...sample, id: 'bad', type: 'negative' },
    { prompt: ' ', expectedSkill: null }, { prompt: 'x', expectedSkill: 'unknown' }, { prompt: 'x' }]) {
    await assert.rejects(evaluate(catalog, [sample, bad], { mode: 'llm', env: {} }), /cases\[1\]/);
  }
  assert.throws(() => normalizeCases({ cases: {} }, new Set()), /cases array/);
});

test('normalizes camelCase, acronyms, kebab-case, inflections and stopwords', () => {
  assert.deepEqual(tokenize('Please use parseHTTPResponse'), tokenize('parse-http-response'));
  assert.deepEqual(tokenize('APIs, IDs and URLs'), tokenize('API ID URL'));
  assert.deepEqual(tokenize('reviewing codeChanges'), tokenize('review code-changes'));
  assert.deepEqual(tokenize('migrations'), tokenize('migrating'));
  assert.deepEqual(tokenize('the and for this skill'), []);
  assert.notDeepEqual(tokenize('MySQL'), tokenize('PostgreSQL'));
});

test('BM25 rewards adjacent phrases and resolves ties independently of catalog order', () => {
  const one = { name: 'alpha', description: 'Weekly project reports and estimates' };
  const two = { name: 'beta', description: 'Weekly reports and project estimates' };
  const { route } = createLocalRouter([one, two]);
  assert.equal(route('weeklyReports').selectedSkill, 'beta');
  for (const skills of [[one, two], [two, one]]) {
    assert.equal(createLocalRouter(skills, { threshold: 0 }).route('weekly').selectedSkill, 'alpha');
  }
  assert.equal(createLocalRouter([one], { threshold: 0 }).route('ocean').selectedSkill, 'NONE');
});

test('the cutoff is calibrated per catalog, inclusive and configurable', () => {
  const local = createLocalRouter(catalog);
  assert.ok(local.threshold > 0);
  assert.notEqual(local.threshold, createLocalRouter(catalog.slice(0, 1)).threshold);
  const { score } = local.route('Use lint');
  assert.equal(createLocalRouter(catalog, { threshold: score }).route('Use lint').selectedSkill, 'lint');
  assert.equal(createLocalRouter(catalog, { threshold: score + 0.01 }).route('Use lint').selectedSkill, 'NONE');
  assert.throws(() => createLocalRouter(catalog, { threshold: -1 }), /threshold/);
});

test('exclusions lower partial scores and veto full matches without suppressing other products', () => {
  for (const boundary of ['Do not use for', 'Not for', 'Exclude']) {
    const skill = { name: 'schema-upgrade', description: 'Migrate PostgreSQL database schemas.' };
    const plain = createLocalRouter([skill]);
    const guarded = createLocalRouter([{ ...skill, description: `${skill.description} ${boundary} MySQL migrations.` }]);
    const prompt = 'Migrate PostgreSQL database schemas.';
    assert.equal(guarded.route(prompt).selectedSkill, skill.name);
    assert.ok(guarded.route(prompt).score < plain.route(prompt).score);
    assert.equal(guarded.route('Use schemaUpgrade for MySQL migrations').selectedSkill, 'NONE');
  }
});

test('out-of-scope and completed work cannot win a route or veto the requested task', () => {
  const { route } = createLocalRouter([
    { name: 'invoice-export', description: 'Export invoices to a spreadsheet. Not for payroll.' },
    { name: 'payroll', description: 'Review payroll calculations and tax rates.' },
  ]);
  assert.equal(route('Export invoices. The payroll integration is out of scope.').selectedSkill, 'invoice-export');
  assert.equal(route('Fix the login page. Payroll calculations and tax rates are settled.').selectedSkill, 'NONE');
  assert.equal(route('Review payroll calculations. Invoice export is already complete.').selectedSkill, 'payroll');
  assert.equal(route('Check whether invoice export is complete.').selectedSkill, 'invoice-export');
  assert.equal(route('Export invoices, but payroll is out of scope.').selectedSkill, 'invoice-export');
  assert.equal(route('Review payroll charges that are out of scope.').selectedSkill, 'payroll');
  assert.equal(route('Invoice export is not out of scope.').selectedSkill, 'invoice-export');
  assert.equal(route('Export invoices for payroll.').selectedSkill, 'payroll');
  const done = 'payroll\u{5df2}\u{7ecf}\u{5b8c}\u{6210}\u{3002}';
  assert.equal(route(`Export invoices. ${done}`).selectedSkill, 'invoice-export');
  assert.equal(route(`payroll\u{662f}\u{5426}\u{5df2}\u{5b8c}\u{6210}\u{3002}`).selectedSkill, 'payroll');
});

test('discounts isolated description terms in long prompts without requiring the skill name', () => {
  const { route } = createLocalRouter([
    { name: 'ledger', description: 'Reconcile monthly invoices with supplier records.' },
  ]);
  assert.equal(route('Reconcile monthly invoices with supplier records.').selectedSkill, 'ledger');
  assert.equal(route('Monthly invoices').selectedSkill, 'ledger');
  assert.equal(route('Reconcile disputed invoices today.').selectedSkill, 'ledger');
  assert.equal(route('Adjust the button spacing and contrast on the monthly invoices page. Improve keyboard focus and accessibility for mobile device users.').selectedSkill, 'NONE');
  assert.equal(route('Convert a file of supplier names and invoices into a small chart for the annual board meeting.').selectedSkill, 'NONE');
  assert.equal(route('/ledger ' + 'Account 9182 has two duplicate payments and an open balance.').selectedSkill, 'ledger');
});

test('Chinese exclusion clauses veto even an explicit skill name', () => {
  const release = '\u{53d1}\u{5e03}\u{516c}\u{544a}';
  const boundaries = ['\u{4e0d}\u{9002}\u{7528}\u{4e8e}', '\u{4e0d}\u{8981}\u{7528}\u{4e8e}', '\u{8bf7}\u{52ff}\u{7528}\u{4e8e}'];
  for (const boundary of boundaries) {
    const description = `Review code changes. ${boundary}${release}\u{3002}`;
    const { route } = createLocalRouter([{ name: 'code-review', description }], { threshold: 0 });
    assert.equal(route('/code-review patch').selectedSkill, 'code-review');
    assert.equal(route(`/code-review ${release}`).selectedSkill, 'NONE');
  }
});

test('recognizes explicit invocations without routing ordinary stopwords', () => {
  const { route } = createLocalRouter([
    { name: 'trigger', description: 'Inspect database events.' },
    { name: 'a', description: 'Convert audio files.' },
  ]);
  assert.equal(route('Use trigger.').selectedSkill, 'trigger');
  assert.equal(route('Use a.').selectedSkill, 'a');
  assert.equal(route('Use a calculator.').selectedSkill, 'NONE');
  assert.equal(route('What can trigger a storm?').selectedSkill, 'NONE');
});

test('static overlap uses only positive description terms and a strict Jaccard cutoff', () => {
  const words = Array.from({ length: 20 }, (_, i) => `word${i}`);
  const a = { name: 'alpha', description: words.slice(0, 14).join(' ') };
  const b = { name: 'beta', description: words.slice(5).join(' ') };
  assert.deepEqual(descriptionOverlaps([a, b]), []);
  b.description = words.slice(4).join(' ');
  assert.deepEqual(descriptionOverlaps([a, b]), [{ skills: ['alpha', 'beta'], similarity: 0.5 }]);
  b.description = `Other content. Not for ${a.description}`;
  assert.deepEqual(descriptionOverlaps([a, b]), []);
});

test('counts a wrong winner as both a false positive and a miss, not two failed cases', async () => {
  const result = await evaluate(catalog, [
    { id: 'ok-lint', prompt: 'Use lint', expectedSkill: 'lint' },
    { id: 'ok-notes', prompt: 'Use notes', expectedSkill: 'notes' },
    { id: 'wrong', prompt: 'Use notes', expectedSkill: 'lint' },
    { id: 'miss', prompt: 'Book a hotel', expectedSkill: 'notes' },
    { id: 'extra', prompt: 'Use notes', expectedSkill: null },
    { id: 'quiet', prompt: 'Book a hotel', expectedSkill: null },
    { id: 'quiet-2', prompt: 'Draw a tree', expectedSkill: 'NONE' },
  ]);
  assert.deepEqual([result.tp, result.fp, result.fn, result.tn], [2, 2, 2, 2]);
  assert.equal(result.accuracy, 4 / 7);
  assert.equal(result.precision, 0.5);
  assert.equal(result.recall, 0.5);
  assert.equal(result.f1, 0.5);
  assert.equal(result.fpr, 1 / 3);
  assert.deepEqual(result.perSkill, [
    { name: 'lint', tp: 1, fp: 0, fn: 1, precision: 1, recall: 0.5, fpr: 0 },
    { name: 'notes', tp: 1, fp: 2, fn: 1, precision: 1 / 3, recall: 0.5, fpr: 2 / 5 },
  ]);
  assert.deepEqual(result.collisions.map(c => [c.id, c.expectedSkill, c.actualSkill]), [
    ['wrong', 'lint', 'notes'], ['miss', 'notes', 'NONE'], ['extra', 'NONE', 'notes'],
  ]);
});

test('explain keeps decisions label-blind and only retains top two plus the expected match', async () => {
  const skills = ['zeta', 'gamma', 'beta', 'alpha'].map(name => ({ name, description: 'Review quarterly revenue statements.' }));
  const cases = ['alpha', 'zeta', null].map(expectedSkill => ({ prompt: 'Review quarterly revenue statements.', expectedSkill }));
  const plain = await evaluate(skills, cases);
  const result = await evaluate(skills, cases, { explain: true });
  assert.deepEqual(result.cases, plain.cases);
  assert.deepEqual(result.collisions.map(({ explanation, ...c }) => c), plain.collisions);
  const [wrong, extra] = result.collisions.map(c => c.explanation);
  assert.equal(wrong.code, 'WRONG_SKILL');
  assert.equal(wrong.expectedRank, 4);
  assert.equal(wrong.topGap, 0);
  assert.deepEqual(wrong.signals, ['AMBIGUOUS_MATCH']);
  assert.deepEqual(extra.signals, ['AMBIGUOUS_MATCH']);
  assert.deepEqual(wrong.candidates.map(c => [c.rank, c.name]), [[1, 'alpha'], [2, 'beta'], [4, 'zeta']]);
  assert.ok(wrong.candidates[0].phraseBonus > 0);
  assert.match(wrong.suggestion, /tie/);
  assert.equal(extra.code, 'FALSE_TRIGGER');
  assert.equal(extra.expectedRank, null);
  assert.equal(extra.candidates.length, 2);
  assert.equal(result.cases[0].score, wrong.candidates[0].score);
});

test('explain distinguishes absence, cutoff and actual exclusion loss for the expected skill', async () => {
  const skills = [{ name: 'report', description: 'Generate invoices. Not for payroll migrations.' }];
  const result = await evaluate(skills, [
    { prompt: 'Blue skies', expectedSkill: 'report' },
    { prompt: '/report payroll migrations', expectedSkill: 'report' },
    { prompt: 'Generate invoices for payroll', expectedSkill: null },
  ], { explain: true, threshold: 0 });
  const [missing, veto, partial] = result.collisions.map(c => c.explanation);
  assert.equal(missing.code, 'NO_MATCH');
  assert.equal(missing.expectedRank, null);
  assert.deepEqual(missing.candidates, []);
  assert.equal(veto.code, 'EXCLUDED');
  const [blocked] = veto.candidates;
  assert.equal(blocked.score, 0);
  assert.equal(blocked.penalty, 1);
  assert.equal(blocked.exclusion, 'payroll migrations');
  assert.ok(blocked.nameBonus > 0 && blocked.invocationBonus > 0);
  const [soft] = partial.candidates;
  assert.deepEqual(soft.matchedTerms, ['generate', 'invoices']);
  assert.equal(soft.penalty, 0.25);
  assert.equal(soft.score, soft.scoreBeforeExclusion * 0.75);
  const cases = [{ prompt: 'Generate invoices for payroll', expectedSkill: 'report' }];
  for (const [threshold, code] of [[soft.scoreBeforeExclusion, 'EXCLUDED'], [999, 'BELOW_THRESHOLD']]) {
    const run = await evaluate(skills, cases, { threshold, explain: true });
    assert.equal(run.collisions[0].explanation.code, code);
    assert.equal(run.collisions[0].explanation.threshold, threshold);
  }
});

test('explain distinguishes a blocked target from an eligible one even when another skill wins', async () => {
  const skills = [
    { name: 'pdf', description: 'Read invoices.', errors: [{ ruleId: 'duplicate-name' }] },
    { name: 'pdf', description: 'Write PDFs.', errors: [{ ruleId: 'duplicate-name' }] },
    { name: 'invoice', description: 'Prepare invoices.', errors: [{ ruleId: 'name-format' }] },
    { name: 'broken', description: 'Read bills.', errors: [{ ruleId: 'frontmatter-valid' }] },
    { name: 'ledger', errors: [{ ruleId: 'frontmatter-valid' }] },
    { name: 'ledger', description: 'Calculate payments.', errors: [{ ruleId: 'broken-relative-links' }] },
  ];
  const cases = [
    { prompt: '/ledger', expectedSkill: 'pdf' }, { prompt: 'Bills', expectedSkill: 'invoice' },
    { prompt: '查看账单', expectedSkill: 'broken' }, { prompt: 'Cloudless skies', expectedSkill: 'ledger' },
    { prompt: '/ledger', expectedSkill: 'ledger' },
  ];
  const plain = await evaluate(skills, cases);
  const result = await evaluate(skills, cases, { explain: true });
  assert.deepEqual(result.cases, plain.cases);
  assert.equal(result.total, 5);
  assert.equal(result.passed, 1);
  assert.deepEqual(result.collisions.map(c => c.blockedBy), ['duplicate-name', 'name-format', 'frontmatter-valid', undefined]);
  const [duplicate, mismatch, broken, missed] = result.collisions.map(c => c.explanation);
  assert.equal(duplicate.code, 'WRONG_SKILL');
  assert.deepEqual(duplicate.signals, ['NOT_IN_CATALOG', 'DUPLICATE_NAME']);
  assert.equal(duplicate.expectedRank, null);
  assert.deepEqual(duplicate.candidates.map(c => c.name), ['ledger']);
  assert.match(duplicate.suggestion, /unique name/);
  assert.deepEqual(mismatch.signals, ['NOT_IN_CATALOG']);
  assert.match(mismatch.suggestion, /name-format/);
  assert.deepEqual(broken.signals, ['NOT_IN_CATALOG']);
  assert.deepEqual(missed.signals, []);
  assert.equal(missed.code, 'NO_MATCH');
});

test('script mismatch is conservative and uses only the positive description of an unranked target', async () => {
  const skills = [
    { name: 'transcribe', description: 'Transcribe meeting recordings. 不适用于翻译。' },
    { name: 'ledger', description: '核算每月账单。' },
    { name: 'mixed', description: 'Compare API 数据。' },
  ];
  const rows = [
    ['把会议录音转成文字。', 'transcribe'], ['Calculate monthly bills', 'ledger'],
    ['把 WAV 录音转成文字', 'transcribe'], ['A recipe', 'mixed'], ['123', 'transcribe'],
    ['A recipe', 'transcribe'], ['Transcribe', 'transcribe'],
  ];
  const result = await evaluate(skills, rows.map(([prompt, expectedSkill]) => ({ prompt, expectedSkill })),
    { explain: true, threshold: 999 });
  const failures = result.collisions.map(c => c.explanation);
  assert.deepEqual(failures.map(e => e.signals), [['LANGUAGE_MISMATCH'], ['LANGUAGE_MISMATCH'], [], [], [], [], []]);
  assert.match(failures[0].suggestion, /does not translate/);
  assert.equal(failures[6].code, 'BELOW_THRESHOLD');
});

test('name-only signal requires an implicit full name with no additional matched terms', async () => {
  const skills = [{ name: 'pdf', description: 'Read and create PDF invoices.' }];
  const prompts = ['What do the initials PDF mean?', '/pdf', 'Run pdf.', 'Create a PDF invoice'];
  const data = prompts.map(prompt => ({ prompt, expectedSkill: null }));
  const result = await evaluate(skills, data, { explain: true });
  assert.deepEqual(result.cases, (await evaluate(skills, data)).cases);
  assert.deepEqual(result.collisions.map(c => c.explanation.signals), [['NAME_ONLY_MATCH'], [], [], []]);
  assert.match(result.collisions[0].explanation.suggestion, /mere mention/);
  assert.match(result.collisions[1].explanation.suggestion, /explicitly invokes/);
});

test('near ties require two viable positive scores and never change the winner', async () => {
  const text = 'Export invoices for customers during monthly accounting and tax reconciliation.';
  const skills = [{ name: 'alpha', description: text }, { name: 'beta', description: `${text} Financial.` }];
  const cases = [{ prompt: 'Export invoices', expectedSkill: 'beta' }];
  const result = await evaluate(skills, cases, { explain: true });
  const [{ actualSkill, explanation }] = result.collisions;
  assert.equal(actualSkill, 'alpha');
  assert.ok(explanation.topGap > 0);
  assert.deepEqual(explanation.signals, ['AMBIGUOUS_MATCH']);
  const high = await evaluate(skills, cases, { explain: true, threshold: explanation.candidates[0].score });
  assert.deepEqual(high.collisions[0].explanation.signals, []);
  const vetoed = skills.map(s => ({ ...s, description: `${s.description} Not for payroll.` }));
  const blocked = await evaluate(vetoed, [{ prompt: 'Export invoices payroll', expectedSkill: 'beta' }], { explain: true, threshold: 0 });
  assert.equal(blocked.collisions[0].explanation.code, 'EXCLUDED');
  assert.deepEqual(blocked.collisions[0].explanation.signals, []);
});

test('handles zero denominators in routing metrics', async () => {
  const miss = await evaluate(catalog, [{ prompt: 'Fly a kite', expectedSkill: 'notes' }]);
  assert.deepEqual([miss.precision, miss.recall, miss.f1, miss.fpr], [0, 0, 0, 0]);
});

test('conditional negatives do not pollute routing or overlap and are not blanket vetoes', () => {
  const sheets = {
    name: 'sheets',
    description: 'Create spreadsheets. Do NOT trigger when the primary deliverable is a Word document, HTML report, or database pipeline.',
  };
  const router = createLocalRouter([sheets], { threshold: 0 });
  assert.equal(router.route('Write a Word document or HTML report.').selectedSkill, 'NONE');
  assert.equal(router.route('Create spreadsheets from an HTML report.').selectedSkill, 'sheets');
  assert.deepEqual(descriptionOverlaps([sheets, {
    name: 'reports', description: 'The primary deliverable is a Word document, HTML report, or database pipeline.',
  }]), []);
  const explicit = createLocalRouter([{ ...sheets, description: 'Create spreadsheets. Do not trigger for payroll.' }]);
  assert.equal(explicit.route('/sheets for payroll').selectedSkill, 'NONE');
});

test('conditional skip prose is not a positive keyword or a mention-based veto', () => {
  const router = createLocalRouter([{
    name: 'claude-api',
    description: 'Reference for Claude API integration. SKIP only when another provider is being worked on (overrides all triggers): OpenAI/GPT/Gemini.',
  }]);
  assert.equal(router.route('Build with OpenAI GPT').selectedSkill, 'NONE');
  assert.equal(router.route('Build with Claude API').selectedSkill, 'claude-api');
  assert.equal(router.route('Build with Claude API and compare with OpenAI GPT').selectedSkill, 'claude-api');
});

test('OpenAI uses the configured base URL, default model and only the public catalog', async () => {
  const skills = catalog.map(s => ({ ...s, body: 'private notes', metadata: { key: 'private' } }));
  const router = createLLMRouter(skills, {
    env: { ...openai, OPENAI_BASE_URL: 'http://localhost:11434/v1/' },
    fetch: async (url, request) => {
      assert.equal(url, 'http://localhost:11434/v1/chat/completions');
      assert.equal(request.headers.Authorization, 'Bearer mock-key');
      const { model, messages } = JSON.parse(request.body);
      assert.equal(model, 'gpt-4o-mini');
      assert.match(messages[0].content, /selectedSkill.*confidence.*reason/);
      assert.deepEqual(JSON.parse(messages[1].content), { catalog, prompt: 'Check style.' });
      return completion(JSON.stringify(decision));
    },
  });
  assert.equal(router.provider, 'openai');
  assert.deepEqual(await router.route('Check style.'), decision);
});

test('explicit Gemini and model choices take precedence over detected keys', async () => {
  const none = { ...decision, selectedSkill: 'NONE', reason: 'No matching skill.' };
  const router = createLLMRouter(catalog, {
    provider: 'gemini', model: 'test-flash', env: { ...openai, GEMINI_API_KEY: 'gemini-key' },
    fetch: async (url, { headers, body }) => {
      assert.match(url, /models\/test-flash:generateContent$/);
      assert.doesNotMatch(url, /gemini-key/);
      assert.equal(headers['x-goog-api-key'], 'gemini-key');
      const data = JSON.parse(body);
      assert.equal(data.generationConfig.responseMimeType, 'application/json');
      assert.deepEqual(JSON.parse(data.contents[0].parts[0].text).catalog, catalog);
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(none) }] } }] });
    },
  });
  assert.deepEqual(await router.route('Plan a meal.'), none);
});

test('rejects missing keys, failed HTTP requests and incomplete or invalid router decisions', async () => {
  assert.throws(() => createLLMRouter(catalog, { env: {} }), /export OPENAI_API_KEY/);
  assert.throws(() => createLLMRouter(catalog, { provider: 'anthropic', env: openai }), /export ANTHROPIC_API_KEY/);
  assert.throws(() => createLLMRouter(catalog, { provider: 'cli' }), /--cmd/);
  for (const [reply, message] of [
    [new Response('private error', { status: 429 }), /HTTP 429/],
    [Response.json({ choices: [] }), /no router decision/],
    [Response.json({ choices: [{ finish_reason: 'length' }] }), /stopped/],
    [completion('not JSON'), /JSON object/],
    [completion(JSON.stringify({ ...decision, selectedSkill: 'unknown' })), /unknown skill/],
    [completion(JSON.stringify({ ...decision, confidence: 1.1 })), /confidence/],
    [completion(JSON.stringify({ ...decision, confidence: '0.9' })), /confidence/],
    [completion(JSON.stringify({ ...decision, reason: '' })), /reason/],
  ]) {
    const router = createLLMRouter(catalog, { env: openai, fetch: async () => reply });
    await assert.rejects(router.route('Check style.'), message);
  }
});

test('per-prompt timeout aborts a stalled request instead of counting a false negative', async () => {
  let signal;
  const options = {
    mode: 'llm', env: openai, timeout: 20,
    fetch: (_url, request) => {
      signal = request.signal;
      return new Promise(() => {});
    },
  };
  await assert.rejects(evaluate(catalog, [{ id: 'slow', prompt: 'x', expectedSkill: 'lint' }], options), /Case slow: Router timed out/);
  assert.equal(signal.aborted, true);
});

test('limits concurrent requests, reuses decisions and preserves case order', async () => {
  const cases = Array.from({ length: 9 }, (_, i) => ({ prompt: `Prompt ${i % 8}`, expectedSkill: 'lint' }));
  for (const concurrency of [undefined, 2]) {
    let active = 0, peak = 0, count = 0;
    const result = await evaluate(catalog, cases, {
      mode: 'llm', env: openai, concurrency,
      fetch: async (_url, { body }) => {
        count++;
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        const { prompt } = JSON.parse(JSON.parse(body).messages[1].content);
        return completion(JSON.stringify({ ...decision, reason: prompt }));
      },
    });
    assert.equal(count, 8);
    assert.equal(peak, concurrency ?? 3);
    assert.deepEqual(result.cases.map(c => c.reason), cases.map(c => c.prompt));
  }
});

test('CLI provider passes prompt data on stdin and parses the subprocess decision', async t => {
  const root = mkdtempSync(join(tmpdir(), 'skill-cli-provider-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, 'test router.mjs');
  writeFileSync(script, `
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    const data = JSON.parse(input.trimEnd().split('\\n').at(-1));
    if (process.argv[2] !== '-p' || process.argv.length !== 3) process.exit(1);
    console.log(JSON.stringify({ selectedSkill: data.catalog[0].name, confidence: 1, reason: data.prompt }));
  `);
  const prompt = 'Write $HOME | literal text';
  const router = createLLMRouter(catalog, { provider: 'cli', cmd: `"${process.execPath}" "${script}" -p` });
  assert.deepEqual(await router.route(prompt), { selectedSkill: 'lint', confidence: 1, reason: prompt });
});

test('descriptionOverlaps handles empty catalogs, empty/stopword/exclusion-only descriptions and identical skills', () => {
  assert.deepEqual(descriptionOverlaps([]), []);
  assert.deepEqual(descriptionOverlaps([{ name: 'only', description: 'Review code.' }]), []);
  assert.deepEqual(descriptionOverlaps([
    { name: 'empty-a', description: '' },
    { name: 'empty-b', description: '   ' },
    { name: 'stops', description: 'the and or for this skill' },
    { name: 'excl-only', description: 'Not for billing or payroll.' },
  ]), []);
  assert.deepEqual(descriptionOverlaps([
    { name: 'a', description: 'Reviewing pullRequests for APIs' },
    { name: 'b', description: 'review pull-request for api' },
  ]), [{ skills: ['a', 'b'], similarity: 1 }]);
});

test('descriptionOverlaps detects Chinese/CJK overlap and respects the strict 0.45 Jaccard boundary across many skills', () => {
  const cjkOverlap = descriptionOverlaps([
    { name: 'db-schema', description: '审核数据库迁移脚本与表结构变更' },
    { name: 'db-index', description: '审核数据库迁移脚本与索引变更' },
    { name: 'weather', description: '查询城市实时天气预报与空气质量' },
  ]);
  assert.equal(cjkOverlap.length, 1);
  assert.deepEqual(cjkOverlap[0].skills, ['db-schema', 'db-index']);
  assert.ok(cjkOverlap[0].similarity > 0.45);

  // Exact 9/20 = 0.45 is excluded; 10/21 > 0.45 is included.
  const terms = Array.from({ length: 30 }, (_, i) => `term${i}`);
  const exact45 = descriptionOverlaps([
    { name: 'a', description: terms.slice(0, 14).join(' ') },
    { name: 'b', description: [...terms.slice(0, 9), ...terms.slice(14, 20)].join(' ') },
  ]);
  assert.deepEqual(exact45, []);

  // Many distinct skills with one colliding pair.
  const many = Array.from({ length: 24 }, (_, i) => ({
    name: `skill-${String(i).padStart(2, '0')}`,
    description: `Handle unique domain${i} workflow${i} artifact${i} pipeline${i}.`,
  }));
  many.push({ name: 'skill-dup', description: many[5].description });
  const hits = descriptionOverlaps(many);
  assert.deepEqual(hits, [{ skills: ['skill-05', 'skill-dup'], similarity: 1 }]);
});

test('createLocalRouter handles empty catalogs, punctuation/stopword prompts, case-insensitive invocations and invalid thresholds', () => {
  assert.equal(createLocalRouter([]).route('review code').selectedSkill, 'NONE');
  const router = createLocalRouter([
    { name: 'code-review', description: 'Inspect pull requests for bugs and missing tests.' },
  ]);
  for (const prompt of ['', '   ', '!!! ??? ...', 'the and or for this skill']) {
    const res = router.route(prompt);
    assert.equal(res.selectedSkill, 'NONE', prompt);
    assert.equal(res.score, 0, prompt);
  }
  assert.equal(router.route('/CODE-REVIEW').selectedSkill, 'code-review');
  assert.equal(router.route('USE code-review!').selectedSkill, 'code-review');
  for (const bad of [-0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createLocalRouter(catalog, { threshold: bad }), /threshold/);
  }
});
