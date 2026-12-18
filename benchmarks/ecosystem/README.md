# Cross-ecosystem regression probes

These are **tests of skill-trigger**, not rankings of skill authors or measurements of native Codex, Claude Code or Gemini CLI activation. The input files are real, pinned public skills. The main test requests and labels are model-written, not user traffic. No skill instructions, upstream test runners or model APIs are executed.

## Reproduce

Run from the project root with Node 20+ and Git. [`sources.json`](sources.json) fixes all ten GitHub commits and the eleven roots to scan. For existing clean checkouts use `$root/<owner>` (e.g. `$root/openai/skills/.curated`). Otherwise the following optional download step populates a fresh temporary directory. Each repository has its own checkout outside this project.

```sh
root=$(mktemp -d)
GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1 node --input-type=module - "$root" <<'NODE'
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const sources = JSON.parse(readFileSync('benchmarks/ecosystem/sources.json', 'utf8'));
for (const [repo, { commit }] of Object.entries(sources)) {
  const dir = join(process.argv[2], repo.split('/')[0]);
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'credential.helper=',
    '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'inherit' });
  git('init', '--quiet');
  git('fetch', '--quiet', '--no-tags', '--depth=1', `https://github.com/${repo}.git`, commit);
  git('checkout', '--quiet', '--detach', 'FETCH_HEAD');
}
NODE
```

The benchmark itself runs offline. It rejects dirty or mismatched checkouts. `--json` includes individual decisions and explanations for failures. `--psych` additionally requires Ruby with JSON and Psych; it is an independent data-reading control, not a CLI dependency or a parser fix.

```sh
node benchmarks/ecosystem/run.mjs "$root"
node benchmarks/ecosystem/run.mjs "$root" --psych --json > "$root/results.json"
```

## Snapshot

Local implementation with conditional exclusion parsing and `--explain`, Node v26.15.0, ICU 78.3, Psych 3.1.0. Token counts are offline estimates. The case mix and size differ by root. The two right columns count correct **local primary selections or NONE** on the same requests per row, not application success.

| Source and scope | Files | Eligible alone | Files with errors | Budget D | Alone | Merged |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| OpenAI `.curated` | 39 | 39 | 0 | 2 | 38/56 | 37/56 |
| OpenAI `.system` | 5 | 5 | 0 | 0 | 8/14 | 9/14 |
| Anthropic | 19 | 19 | 1 | 3 | 22/38 | 23/38 |
| Google Gemini | 5 | 5 | 0 | 4 | 25/28 | 25/28 |
| Vercel | 9 | 5 | 4 | 0 | 13/16 | 13/16 |
| Superpowers | 15 | 15 | 0 | 0 | 17/32 | 15/32 |
| Matt Pocock (including in-progress) | 39 | 39 | 0 | 0 | 18/34 | 18/34 |
| Remotion | 14 | 14 | 0 | 0 | 18/28 | 17/28 |
| Microsoft Azure (`skills/` only) | 35 | 35 | 0 | 2 | 29/40 | 29/40 |
| Hugging Face (`skills/` only) | 18 | 18 | 0 | 3 | 28/34 | 28/34 |
| Google Workspace | 95 | 95 | 0 | 0 | separate control | — |
| **Totals** | **293** | **289** | **5** | **14** | **216/320** | **214/320** |

### Eligibility before routing

- The parser fix removed 208 `INVALID_FIELD` errors across the individual roots: 199 indented list items in 95 Workspace files and nine lines of two multiline plain `description` values in Vercel. The five remaining errors are four Vercel names not matching their parent directories and `claude-api` at 1,068 characters against a 1,024 limit. This length error does not exclude the skill from routing. Budget D is not a lint error; all 14 had estimated bodies over 7,000 tokens.
- `--psych` reads each original header with `Psych.safe_load`. The two parsers now agree on all 293 names and descriptions. All 95 Workspace files have `metadata.openclaw.requires.bins` arrays. Parsing success is not proof of full Agent Skills compliance.
- Workspace eligibility went from 0/95 to 95/95. Vercel stayed at 5/9 because the two recovered descriptions also had directory mismatches. Restoring Workspace expanded the merged catalog from 188 to 283; the same 320 requests went from 217 to 214 correct (one gain, four losses). This matches the independent parser control. Individual-root decisions and scores did not change.
- The 40 **additional** Workspace positives in [`probes.json`](probes.json) are no longer blocked. Both the production and independently parsed Workspace catalogs matched 17/40 (17/20 English, 0/20 Chinese), missed 14 and selected another skill for nine.

### Paired requests

[`pairs.json`](pairs.json) contains 120 `[primarySkill, English, Chinese]` rows covering 115 distinct targets. [`negatives.json`](negatives.json) adds 30 pairs with a topical or ambiguous mention and ten unrelated pairs, all labeled `NONE`. Translations can retain product names or use localized vocabulary. The 320 prompts are distinct after normalization but **not 320 independent intents**. The runner requires each labeled target to be eligible both alone and merged. It does not quietly backfill missing skills. The separate `/name` smoke checks passed 289/289 alone and 283/283 merged and are not in those 320.

| Result | Separate roots | Merged |
| --- | ---: | ---: |
| Correct positive, English | 110/120 | 110/120 |
| Correct positive, Chinese | 53/120 | 51/120 |
| Positive returned NONE | 63 | 63 |
| Positive selected another skill | 14 | 16 |
| False triggers on mentions | 26/60 | 23/60 |
| False triggers on unrelated prompts | 1/20 | 4/20 |

All 32 Chinese positives without ASCII letters were unmatched in both settings and flagged `LANGUAGE_MISMATCH`. None of the independently read names or descriptions contained Han characters. This probes lexical overlap, not the ability of a multilingual client to understand a request. Of 63 misses in separate roots, only 15 had the target ranked first with a positive score below the cutoff (`firstBelow`). Lowering the cutoff alone cannot recover the others.

Merging changed 21 selections: seven gained a correct answer, nine lost one, five changed but still missed the primary label. An alternative such as `tdd` instead of `test-driven-development` can be reasonable. Catalog composition also changes term weights and the automatic cutoff. Two gains on the PDF acronym negatives coincide with both `pdf` entries being removed, not improved intent detection.

## Collision and upstream probes (not in the 320)

The union is linted again without aliases or first-provider wins. Six entries were blocked in three duplicate groups: `openai-docs` in both OpenAI distributions, `pdf` in OpenAI curated and Anthropic, and `skill-creator` in OpenAI system and Anthropic. For the English invoice PDF probe, both relevant roots picked `pdf` separately, but the merged catalog selected `writing-guidelines`. Neither PDF skill was eligible. This is a catalog conflict rather than a ranking loss by a PDF candidate.

With all Workspace descriptions available, 16 pairs in that root exceeded the static similarity cutoff. The union added another pair: OpenAI `vercel-deploy` and Vercel `deploy-to-vercel` with identical descriptions. Both English deployment probes tied on score and the alphabetical tie-break picked `deploy-to-vercel`. The five pairs of shared requests in `probes.json` are reported without forcing a single correct provider.

The runner also reads upstream data directly at the pinned commits:

- OpenAI `skills/.curated/notion-*/evaluations/*.json`: only the eight original `query` strings, without preceding context. Use the parent skill as primary, checking the first `skills` entry; two fixtures also mention `task-manager`. The router matched the primary label 5/8 alone and 4/8 merged. A request to save a conversation about deploying an application to the team wiki selected `render-deploy` in both. These are workflow fixtures, **not official single-select trigger labels**.
- Superpowers `tests/explicit-skill-requests/prompts/`: the four file/target mappings in `run-all.sh`, read as text. Both catalogs selected 4/4. These requests explicitly name a skill.

## Parameter check

Only one factor changes at a time. Each replay asserts the original top score and cutoff select the same skill as the evaluator. Name removal subtracts only the implicit full-name reward after applying the exclusion multiplier; it retains name terms, phrase rewards and explicit invocation rewards. No variant changes production behavior.

| Scope and variant | Correct /320 | Missed | Wrong | False triggers | Gained | Lost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Separate, default | 216 | 63 | 14 | 27 | — | — |
| Cutoff × 5/6 | 215 | 61 | 14 | 30 | 2 | 3 |
| Cutoff × 7/6 | 213 | 68 | 14 | 25 | 2 | 5 |
| No implicit name reward | 225 | 71 | 8 | 16 | 14 | 5 |
| No reward for name-only matches | 223 | 71 | 10 | 16 | 12 | 5 |
| Merged, default | 214 | 63 | 16 | 27 | — | — |
| Cutoff × 5/6 | 207 | 57 | 20 | 36 | 2 | 9 |
| Cutoff × 7/6 | 216 | 63 | 16 | 25 | 2 | 0 |
| No implicit name reward | 223 | 70 | 9 | 18 | 12 | 3 |
| No reward for name-only matches | 221 | 70 | 11 | 18 | 10 | 3 |

Lowering the cutoff reduced the total correct in both settings. Raising it gained two correct decisions in the merged catalog but lost three net across separate roots. Removing the reward for every implicit full-name match (`noImplicitName`) gained nine net in each setting. Removing it only when no other terms matched (`noNameOnly`) gained seven net in each, but did not prevent any of the extra misses.

### Name probes (not in the 320)

These 30 model-written requests in [`probes.json`](probes.json) run against the indicated individual roots. Counts are correct selections, including `NONE` for ordinary mentions. `--json` includes all three decisions per prompt in `nameProbes`.

| Scenario | Default | `noImplicitName` | `noNameOnly` |
| --- | ---: | ---: | ---: |
| Ordinary mention | 0/6 | 3/6 | 3/6 |
| Explicit invocation | 6/6 | 6/6 | 6/6 |
| Name with a requested action | 6/6 | 5/6 | 5/6 |
| Name as background | 5/6 | 5/6 | 5/6 |
| Terms shared by multiple skills | 6/6 | 6/6 | 6/6 |

Both variants stopped false triggers on questions about Figma pronunciation, PR and TDD, but not PDF, Linear or Sentry. They also missed a legitimate request, `用 TDD 实现这个日期解析器。` (implement a date parser using TDD). For a request to transcribe a recording about Figma, the selection changed from `figma` to `NONE`, not `transcribe`.

**Keep the defaults.** A name can be the only matching term in a valid cross-language request. Use `NAME_ONLY_MATCH` to investigate failures, not as a veto. These tests are regression data, not an untouched holdout for changing the default.
