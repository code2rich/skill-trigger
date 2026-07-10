# skill-trigger

[Read in Simplified Chinese](./README.zh-CN.md)

Check `SKILL.md` files, measure their token footprint and test whether each prompt selects the right skill or none at all. `skill-trigger` flags competing descriptions, missed triggers and false positives. It runs offline by default with Node.js 20 or later and no third-party packages.

## Quick start

Run these commands from the repository root. Replace `./my-project` with the directory containing your skills.

```sh
node bin/skill-trigger.mjs check ./my-project
node bin/skill-trigger.mjs init ./my-project
node bin/skill-trigger.mjs check ./my-project --badge
```

`check` works without a case file. `init` creates `evals/trigger-cases.json` with four prompts per skill: a direct invocation, a task based on description keywords and two distractors. It uses explicit exclusions when available. Replace bracketed text with real inputs and check that no skill should handle each negative prompt. To replace an existing suite, run `init` with `--force`.

## What gets checked

Discovery walks the target directory recursively, including `skills/`, `.claude/skills/` and `.agents/skills/`. It skips `node_modules`, `.git`, `dist`, `test/fixtures` and symbolic links.

For example, save this as `skills/code-review/SKILL.md`:

```markdown
---
name: code-review
description: "Review code changes when a pull request needs feedback on tests or error handling. Not for release notes."
metadata:
  author: Engineering
---
# Code review

Check the changed code paths and report missing tests with file and line numbers.
```

Each finding has a `ruleId`, `severity` (`error` or `warn`), `message` and, when available, a one-based `line` in the original file.

| Rule | Check |
| --- | --- |
| `frontmatter-valid` | Provide valid YAML frontmatter with non-empty `name` and `description` strings. |
| `name-format` | Match the parent directory exactly. Use 1-64 lowercase ASCII letters or digits with single hyphens between words. |
| `description-length` | Use 30-1024 characters. Descriptions of 30-59 characters trigger a warning. |
| `description-trigger-clarity` | Describe what the skill does and when to use it. Vague descriptions trigger a warning. |
| `description-negative-boundary` | In multi-skill projects, state when not to use the skill to avoid overlap. |
| `broken-relative-links` | Relative links and images must exist on disk, resolved from the skill directory. |
| `body-length` | More than 400 body lines triggers a warning; more than 600 is an error. Move details to `references/`. |
| `duplicate-name` | Use a unique skill name across the project. |

Quote a value containing an ASCII colon followed by a space (`: `), or use a literal (`|`) or folded (`>`) block. A fullwidth colon (U+FF1A) in a value is ordinary text. The parser preserves UTF-8 descriptions, metadata, Markdown and paths, including mixed Chinese and English text.

## Token budgets

- `alwaysOnTokens`: the name and description loaded for every session. `totalAlwaysOnTokens` sums this cost across the project.
- `bodyTokens`: the Markdown body loaded when the skill triggers.
- `referenceTokens`: all UTF-8 text files under the skill's `references/` directory, including nested folders. On-demand references do not affect the grade or `estimatedTokens`.

The estimate uses one token per four ordinary characters, with a minimum of one per word. Punctuation and symbols count as one token each, and CJK characters count as 1.5 each. The first grade that fits **both** budgets wins.

| Grade | Always-on tokens | Body tokens |
| --- | ---: | ---: |
| A | Up to 120 | Up to 2,500 |
| B | Up to 200 | Up to 4,500 |
| C | Up to 300 | Up to 7,000 |

Grade D flags context bloat when either limit for C is exceeded. It does not fail the check by itself.

## Evaluate routing

Save cases in `evals/trigger-cases.json` as a JSON array or an object with a `cases` array. Each `prompt` expects one skill name in `expectedSkill`, or `null` or `"NONE"` if no skill should trigger.

```json
{
  "cases": [
    { "id": "review", "prompt": "Review code changes in this patch.", "expectedSkill": "code-review", "type": "positive" },
    { "id": "release", "prompt": "Draft release notes.", "expectedSkill": null, "type": "negative" }
  ]
}
```

`id` and `type` are optional. IDs must be unique, non-empty strings and default to `case-1`, `case-2`, etc. The type must match the expected outcome: `positive` for a known skill and `negative` for no skill. Legacy `skill`, `query`, `shouldTrigger` cases are also accepted: `false` now expects `NONE`. The router makes one decision per distinct prompt and scores every case in file order.

### Local routing

The default router splits camelCase and kebab-case, normalizes common English word endings and uses `Intl.Segmenter` for mixed Chinese and English text. It ranks skill names and descriptions with BM25, boosts name and phrase matches, and penalizes terms in `Do not use for`, `Not for` and `Exclude` clauses. A complete exclusion vetoes the match.

The highest positive score at or above the cutoff wins. The automatic cutoff is 1.5 times the inverse document frequency of a term unique to one skill. Use `--threshold 1.2` to set an absolute score, not a probability. Increase it to reduce false positives. Equal scores break by skill name.

A **description overlap warning** reports pairs whose positive description terms have a Jaccard similarity above 0.45, even without cases. It does not count as a failed prediction. `--strict` treats it as a failure.

### LLM routing

```sh
node bin/skill-trigger.mjs ./my-project --mode llm --provider openai
node bin/skill-trigger.mjs ./my-project --mode llm --provider cli --cmd "claude -p"
```

Set the provider's key in your environment. Without `--provider`, `--cmd` selects `cli`; otherwise the first configured key in the table wins. Use `OPENAI_MODEL`, `ANTHROPIC_MODEL` or `GEMINI_MODEL` to change the default model. `--model` takes precedence.

| Provider | Key | Default model |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `gpt-4o-mini` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-4-5-20251001` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` |

For an OpenAI-compatible endpoint, set `OPENAI_BASE_URL` to its API root, e.g. `https://openrouter.ai/api/v1`, `https://api.deepseek.com/v1` or `http://localhost:11434/v1`. For Ollama, set `OPENAI_API_KEY=ollama` and pass a locally installed model name.

The router sends only candidate names, descriptions and the current prompt, never skill bodies or expected answers. The `cli` provider accepts a command that reads instructions and JSON from stdin without shell expansion. It needs no API key. All providers must return a single JSON object such as `{"selectedSkill":"code-review","confidence":0.93,"reason":"The user requested a patch review."}`. A timeout or invalid response stops the run rather than counting as a missed trigger.

### Metrics and grades

Accuracy measures exact selections. The collision matrix lists each failed case with its prompt, expected skill and actual winner. Selecting B instead of A counts as one miss for A and one false positive for B. Precision, recall and F1 use the pooled skill counts.

Project FPR is the fraction of `NONE` cases that triggered any skill. A skill's FPR is the fraction of cases that selected it when the expected answer was something else (another skill or `NONE`). Rates with a zero denominator are zero. A dash in the table means there were no cases to evaluate.

With cases, the project score gives 30 points for zero lint errors, 20 for token efficiency and 50 for F1. Without cases the weights are 60 and 40 for lint and tokens. Token efficiency averages the per-skill grades (A: 100%, B: 75%, C: 50%, D: 25%). The rounded score determines the project grade: A+ at 95, A at 90, B at 80, C at 70 and F below 70.

## Reports and README badges

The terminal report shows the project score, router and elapsed time, then lint status, token budgets, token grade, recall and FPR for each skill. Failed cases include the expected and actual choices with a suggested fix. Set `NO_COLOR=1` for plain text.

```sh
node bin/skill-trigger.mjs ./my-project --badge
node bin/skill-trigger.mjs ./my-project --format markdown
node bin/skill-trigger.mjs ./my-project --update-readme README.md
```

`--badge` prints a standalone Markdown link on the last line of the terminal report. The badge shows rounded trigger accuracy and the project grade. Without cases it shows points instead of a percentage. Markdown reports include the scorecard and, when needed, expandable diagnostics.

To update an existing README, place these markers on separate lines outside code blocks:

```html
<!-- skill-trigger:start -->
<!-- skill-trigger:end -->
```

`--update-readme` replaces only the text between the markers with the badge and scorecard. The shared block excludes prompts, paths, diagnostics and timing. If the markers are missing or ambiguous, the file stays untouched and the command prints a block to paste.

## CI checks

```sh
node bin/skill-trigger.mjs ./my-project --strict --min-accuracy 90 --format json
```

JSON output is a single object, even when a check fails. `ok` reflects the exit policy; `evaluation.accuracy` is a ratio from 0 to 1. `--badge` adds `badge`, and `--update-readme` adds `readme.status` and, when needed, `readme.snippet`.

- `0`: no lint errors. By default, warnings and misroutes are diagnostic only.
- `1`: a lint error, or in strict mode any warning, an empty scan or accuracy below the minimum (default 85%). The cutoff is inclusive and skipped when there are no cases.
- `2`: invalid arguments, configuration or runtime errors. Errors go to stderr.

## CLI reference

```text
skill-trigger [check] [dir] [options]
skill-trigger init [dir] [options]
```

`dir` defaults to the current directory. Relative paths passed to options resolve from `dir`.

| Option | Behavior |
| --- | --- |
| `--eval <path>` | Read or create a case file. Defaults to `evals/trigger-cases.json`. |
| `--force` | Let `init` overwrite an existing case file. |
| `--mode local\|llm` | Select a router. Defaults to `local`. |
| `--threshold <score>` | Set a non-negative minimum local score. Defaults to automatic calibration. |
| `--provider <name>` | Select `openai`, `anthropic`, `gemini` or `cli` in LLM mode. |
| `--model <name>` | Override the API provider's model. |
| `--cmd <command>` | Run a CLI router, e.g. `--cmd "claude -p"`. |
| `--concurrency <count>` | Limit concurrent requests. Defaults to `3`. |
| `--timeout <ms>` | Limit each LLM request or CLI process to `30000` ms by default. |
| `--format terminal\|markdown\|json` | Select the output format. Defaults to `terminal`. |
| `--badge` | Print a standalone badge or include it in JSON. |
| `--update-readme <file>` | Refresh the badge and scorecard between README markers. |
| `--strict` | Also fail on warnings, description overlaps, no skills or low accuracy. |
| `--min-accuracy <0-100>` | Set the strict accuracy floor in percent. Defaults to `85`. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Print the version. |

Run `npm test` to execute the test suite. [MIT License](./LICENSE).
