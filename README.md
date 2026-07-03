# skill-trigger

[Read in Simplified Chinese](./README.zh-CN.md)

Check `SKILL.md` files, estimate their token usage and test which skills match a query. `skill-trigger` reports missed triggers, false positives and queries that match more than one skill. It runs locally by default with Node.js 20 or later and no third-party packages.

## Quick start

Run these commands from the repository root. Replace `./my-project` with the directory containing your skills.

```sh
node bin/skill-trigger.mjs check ./my-project
node bin/skill-trigger.mjs init ./my-project
node bin/skill-trigger.mjs check ./my-project --badge
```

`check` runs without an evaluation file. `init` writes one positive and one negative case per distinct skill name to `evals/trigger-cases.json` under the target directory. It never overwrites an existing file. Replace the starter queries with requests your users would actually make.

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

An evaluation file can contain a `cases` array as shown below, or be an array of cases directly.

```json
{
  "cases": [
    { "skill": "code-review", "query": "Review code changes in this patch.", "shouldTrigger": true },
    { "skill": "code-review", "query": "Draft a release announcement.", "shouldTrigger": false }
  ]
}
```

Each case checks whether the named skill was selected. The report shows overall accuracy and separate results for positive and negative cases. A **routing collision** means that more than one skill matched the same query.

- `local` matches words in skill names and descriptions. It uses `Intl.Segmenter` for mixed Chinese and English queries and skips keywords in exclusions such as "Not for release notes."
- `llm` requires `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`. For each distinct query, it sends the query and candidate names and descriptions to the Anthropic Messages API. It does not send skill bodies or expected answers.

## CLI reference

```text
skill-trigger [check] [dir] [options]
skill-trigger init [dir] [options]
```

`dir` defaults to the current directory. Relative paths passed to options resolve from `dir`.

| Option | Behavior |
| --- | --- |
| `--eval <path>` | Read or create a custom evaluation file. |
| `--mode local\|llm` | Select a router. Defaults to `local`. |
| `--format terminal\|markdown\|json` | Select the output format. Defaults to `terminal`. |
| `--badge` | Include a Markdown badge with the check status or trigger accuracy. |
| `--update-readme <path>` | Insert or replace the badge in an existing README. |
| `--strict` | Also fail on warnings, routing collisions or an empty scan. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Print the version. |

```sh
node bin/skill-trigger.mjs ./my-project --strict --format json
node bin/skill-trigger.mjs ./my-project --update-readme README.md
```

Exit codes: `0` for success, `1` for failed checks or evaluations, `2` for usage, configuration or runtime errors.

Run `npm test` to execute the test suite. [MIT License](./LICENSE).
