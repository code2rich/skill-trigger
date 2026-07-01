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
description: "Review code changes: check error handling and test coverage."
metadata:
  author: Engineering
---
# Code review

Read the [checklist](docs/checklist.md) before reviewing the diff.
```

- Use a unique `name` matching the directory name. The checker accepts 1-64 characters: lowercase `a-z`, digits and Han characters, with single hyphens between words.
- Keep `description` within 1-1024 characters. Quote the entire value if it contains an ASCII colon followed by a space (`: `), or use a literal (`|`) or folded (`>`) block. An unquoted `: ` produces `UNQUOTED_COLON` with the original line number.
- UTF-8 Chinese descriptions, metadata, Markdown bodies and relative link paths are preserved. A fullwidth colon (U+FF1A) in a value is ordinary text. Generated reports and diagnostics use English.
- Token estimates count four ASCII characters per token and one token per non-ASCII code point. The JSON report includes each skill's frontmatter, body, line count, relative links and diagnostics.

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

- `local` matches words in skill names and descriptions. It uses `Intl.Segmenter` to handle Chinese queries without spaces.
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
