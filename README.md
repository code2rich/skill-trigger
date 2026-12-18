# skill-trigger — Agent Skill Linter, Token Auditor & Trigger Evaluator

skill-trigger is a zero-dependency Node.js CLI that validates SKILL.md files against the Agent Skills specification, estimates progressive-disclosure token budgets, detects multi-skill trigger collisions, and benchmarks routing accuracy for Claude Code, Cursor, Codex, and Antigravity.

![Terminal output from npx @fonecc/skill-trigger ./skills --explain showing one WRONG_SKILL collision in five local cases](./assets/skill-trigger-explain.png)

**Why did “Convert speech to text.” trigger `speech`?** The local router missed one of [five test cases](./benchmarks/speech-routing-cases.json). Both [OpenAI skills](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated) matched “speech” and “text” on this prompt. `--explain` shows the 1.386-point name bonus that pushed `speech` above the cutoff.

**Sample project results**

[![skill-trigger](https://img.shields.io/badge/skill--trigger-Local%20routing%3A%20100%25-0969da)](https://github.com/fonecc/skill-trigger) · [Sample skills](./test/fixtures/skills) · [12 test prompts](./test/fixtures/skills/evals/trigger-cases.json) · [Simplified Chinese](./README.zh-CN.md)

Routing eligible: 3/3

**Local routing** · Accuracy: 12/12 (100.0%) · Precision: 100.0% · Recall: 100.0% · F1: 100.0% · FPR: 0.0%

| Skill | Lint | Est. Always-On | Est. Body | Budget Grade | Recall | FPR |
| --- | --- | ---: | ---: | :---: | ---: | ---: |
| code-review | pass | 42 | 56 | A | 100.0% | 0.0% |
| release-notes | pass | 39 | 53 | A | 100.0% | 0.0% |
| test-plan | pass | 43 | 53 | A | 100.0% | 0.0% |

<sub>Benchmarked with [skill-trigger](https://github.com/fonecc/skill-trigger) · Mode: local · 12 cases</sub>

## Quick Start (30 seconds)

Node.js 20+. Only the optional OpenAI command needs `OPENAI_API_KEY`.

```sh
npx @fonecc/skill-trigger ./skills
npx @fonecc/skill-trigger init ./skills
npx @fonecc/skill-trigger ./skills --mode llm --provider openai
npx @fonecc/skill-trigger ./skills --update-readme README.md
```

Prefer a global install? Run `npm install -g @fonecc/skill-trigger`, then `skill-trigger ./skills`.

`init` writes two positive and two negative prompts per skill to `skills/evals/trigger-cases.json`. Replace the templates with real requests. Only `init --force` overwrites cases.

**Check the catalog first.** `Routing eligible: X/Y` counts the files that can participate in routing out of all discovered skills, even without eval cases. JSON exposes `discovery.discovered`, `discovery.eligible` and `discovery.blocked`. Each blocked file counts once, in priority order `duplicate-name`, `name-format`, `frontmatter-valid`. All its lint findings remain in `skills[].errors`. Duplicates are all excluded; scan independent distributions separately. Other lint errors (e.g. description too long) do not automatically remove a candidate.

**Explain a failed local case:** `npx @fonecc/skill-trigger ./skills --explain`

Each case tests one **primary skill** or `NONE`, not a sequence of agent actions. For a cross-format request, decide which skill you expect to be primary. `--explain` shows the two highest-scoring candidates and the expected skill even if it ranked lower or didn't match. Check the matching words, name and phrase bonuses, coverage discount, exclusion penalty and cutoff before changing a description. This explains the local simulation, not a client's internal routing.

Failures are classified as `FALSE_TRIGGER` (expected none), `WRONG_SKILL` (another skill selected), or, if nothing was selected, `NO_MATCH`, `BELOW_THRESHOLD` or `EXCLUDED`. Terminal and Markdown reports include suggestions. JSON puts the details in `evaluation.collisions[].explanation`; `penalty` is the fraction deducted and `expectedRank` is null for an unranked target or `NONE`. Reports written to a README never include the explanations. The flag requires a local check, not `init` or `--mode llm`.

`evaluation.collisions[].blockedBy` identifies a known but ineligible target, even if another skill won. It still counts as a failed case; an unknown label is a case-file error. `--explain` keeps the failure code and adds `explanation.signals` for diagnostics that can coexist:

- `NOT_IN_CATALOG` (also `DUPLICATE_NAME` for a name conflict): resolve eligibility before editing the trigger wording.
- `LANGUAGE_MISMATCH`: no positive match for the target, and one side uses only Han letters while the other uses only Latin letters. This is a script hint, not language detection. Local matching does not translate.
- `AMBIGUOUS_MATCH`: both leading scores are positive and clear the cutoff, and the gap is at most 5% of the winner's score. Exact ties are resolved by skill name.
- `NAME_ONLY_MATCH`: the complete normalized name matched without an explicit invocation, and no additional task terms matched.

Signals never change ranking, accuracy, or exit status.

**Share the result.** Put these markers in your README. The last command updates only the block between them. It checks `skills/README.md` first, then the project README. No markers? It prints a block to paste instead.

```html
<!-- skill-trigger:start -->
<!-- skill-trigger:end -->
```

## Optional Claude Code plugin

From the repository checkout, run `claude --plugin-dir "$PWD"` with a Claude Code build that supports function hooks (validated on 2.1.330) and Node.js 20+ on PATH. Successful Claude Code `Edit` and `Write` calls on `SKILL.md` run the bundled single-file linter and show a brief notification if it finds an issue. Clean edits stay quiet. The hook starts a local Node.js process and reads the edited file and checks its relative link targets. It does not install packages, call a model, or block edits. Shell and external editor changes are not watched. For cross-skill checks, token budgets and routing use the CLI.

## Why `skill-trigger`?

Test whether your AI Agent Skills actually trigger, don't collide, and don't bloat context — zero dependencies, 1-second local check + README badge.

| | Static linter | Full agent sandbox | `skill-trigger` |
| --- | --- | --- | --- |
| What runs? | File checks | Agent, tools and tasks | ~1 s local routing simulation or LLM routing |
| Wrong skill? | Not tested | Inspect execution traces | Collision matrix: expected vs. actual, with fixes |
| Context cost? | File size | Session usage | Always-on, body and on-demand tokens |
| Setup | Rule config | Runtime, credentials, sandbox | Node.js only, zero dependencies |

<details><summary>Cases, routers and reports</summary>

Each prompt selects one skill or none. Use a JSON array or wrap it in `{"cases": [...]}`. `null` and `"NONE"` mean no skill should fire.

```json
[
  { "prompt": "Check the error handling in this patch.", "expectedSkill": "code-review" },
  { "prompt": "How do I run the tests locally?", "expectedSkill": null }
]
```

`expectedSkills` also accepts `[]` for no match or `["code-review"]` for a single target. `shouldActivate` refers only to the named `skill`: `false` can still mean another skill should fire.

- **Local:** BM25 ranks names and descriptions, including mixed English and Chinese. It discounts incidental matches and ignores work marked out of scope. Lists like `Not for ...` or `Do not trigger for ...` penalize matches; a full match vetoes a candidate. Conditions like `Do not trigger when ...` and `Skip if ...` are neither positive keywords nor keyword vetoes. The local router does not evaluate those conditions. `--threshold` sets the minimum score. Description overlap above 0.45 Jaccard warns even without cases.
- **LLM:** Set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY`, or use `--mode llm --provider cli --cmd "claude -p"`. Only names, descriptions and the prompt go to the router. Override with `--model` or use `OPENAI_BASE_URL` for compatible APIs.
- **Output:** `--format json` for CI, `--format markdown --badge` for a report, `NO_COLOR=1` for plain text. README updates omit prompts and diagnostics.
- **Reproduce the example:** `node bin/skill-trigger.mjs test/fixtures/skills --format markdown --badge` from this checkout.

</details>

## Rules & Scoring

| Rule | Check |
| --- | --- |
| `frontmatter-valid` | Valid frontmatter with nonempty `name` and `description`. Quote values containing `: `. |
| `name-format` | Match the parent folder. Use 1-64 lowercase ASCII letters or digits with single hyphens. |
| `description-length` | 1–1,024 characters. Warn below 60. |
| `description-trigger-clarity` | Warn if the task or trigger is unclear. |
| `description-negative-boundary` | Summary advisory when no explicit exclusion wording is detected; does not fail strict mode. |
| `broken-relative-links` | Local links and images must resolve. |
| `body-length` | Warn at 500 lines or more. |
| `duplicate-name` | Each skill name must be unique. |

Frontmatter uses a zero-dependency YAML subset, not a general YAML loader. It supports nested mappings, block lists (including mapping items), single-line lists of scalars, quoted strings, plain text folded across indented lines, and `|`/`>` blocks. `name` and `description` still require strings. Quote values containing `: ` or use a block for prose.

| Token grade | A | B | C | D |
| --- | ---: | ---: | ---: | ---: |
| Always-on: name + description | ≤120 | ≤200 | ≤300 | >300 |
| Body: loaded on trigger | ≤2,500 | ≤4,500 | ≤7,000 | >7,000 |

The worse of the two grades determines the estimated budget grade, not skill quality. On-demand `references/` do not count toward it. Lint, budget estimates, and routing metrics are reported separately. Routing is not evaluated without cases. Local and LLM router metrics do not measure native Skill activation.

JSON reports no longer have a project-level `score` or `grade`; use `skills[].grade` for the estimated budget and `evaluation` for routing metrics.

**Exit codes:** `0` pass · `1` lint errors · `2` usage, configuration or runtime errors. `--strict` also returns `1` for warnings (except the exclusion-wording advisory), no skills or accuracy below `--min-accuracy` (default 85%). No cases means no accuracy gate.

## FAQ

### How do I test whether my SKILL.md actually triggers in Claude Code or Cursor?

Run `npx @fonecc/skill-trigger init ./skills`, add prompts that should and shouldn't trigger the skill to `skills/evals/trigger-cases.json`, then run `npx @fonecc/skill-trigger ./skills`. To verify actual activation, replay the same prompts in Claude Code or Cursor and check which skill loads.

### How do I detect trigger collisions between multiple agent skills?

Scan all skills together with `npx @fonecc/skill-trigger ./skills`. Overlap warnings flag similar descriptions even without test cases. For failed cases, the collision matrix shows the expected and selected skills side by side.

### Does skill-trigger require an LLM API key?

No. The default `--mode local` runs offline without an API key and typically finishes in about one second for a small suite. Use `--mode llm` for optional model-based routing.

## GitHub Actions

Add this step to a PR job after checkout:

```yaml
- name: Check skill triggers
  env: { npm_config_yes: 'true' }
  run: npx @fonecc/skill-trigger ./skills
```

Or save this workflow as `.github/workflows/skills.yml`:

```yaml
on: pull_request
jobs:
  skills:
    runs-on: ubuntu-latest
    steps: [{ uses: actions/checkout@v4 }, { run: npx @fonecc/skill-trigger ./skills }]
```

[MIT](./LICENSE) · `npm test` · `npx @fonecc/skill-trigger --help`
