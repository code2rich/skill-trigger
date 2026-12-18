# Local routing calibration

These tests measure the offline, single-select router, **not native Skill activation**. The calibration requests and primary-skill labels below are synthetic, model-written examples, not user traffic or Anthropic labels. Some multi-step tasks could reasonably use more than one skill. Treat these cases as regression probes, not a population accuracy estimate.

See the separate [cross-ecosystem benchmark](ecosystem/README.md) for 10 pinned skill repositories, paired English/Chinese requests, upstream examples, and an independent YAML parsing control.

## Reproduce

Run from this checkout. The benchmark reads the other repository as data. Omit the skills directory on `compare-local.mjs` to run just the mixed catalog without a download.

```sh
upstream=$(mktemp -d)
git clone https://github.com/anthropics/skills.git "$upstream"
git -C "$upstream" checkout c82f95bc9d46711013adb11f692bcd915f559ce0
node benchmarks/compare-local.mjs "$upstream/skills"
node benchmarks/compare-local.mjs "$upstream/skills" --holdout
node bin/skill-trigger.mjs "$upstream/skills" --eval "$PWD/benchmarks/official-routing-validation.json" --explain
```

The CLI exits 1 on this upstream snapshot because `claude-api` exceeds the description length limit. That lint error is independent of routing accuracy.

## One change at a time

The mixed catalog combines the three project fixtures with seven example skills in `mixed-routing-cases.json`. The official catalog has 19 skills. The original 24 prompts and the 16 deliberately challenging prompts are **both development data** because they have already informed the experiments. The other 60 development cases cover common names, coding, design, data, English and Chinese. The two `*-holdout.json` files are separate (30 mixed and 20 official-catalog prompts). After this comparison they are regression data; use fresh requests for another selection round.

`compare-local.mjs` replays the real local scores, checks that the unmodified decision is identical, then changes just one factor. It never uses the expected answer to rank candidates. The two directional probes recognize only a few explicit source/target phrasings; they never add aliases or new candidates. None of these variants is a CLI option.

| Development variant | Mixed /60 | Official catalog /40 | Corrected | Regressed |
| --- | ---: | ---: | ---: | ---: |
| Current defaults | 38 | 26 | — | — |
| Halve a full veto if the exclusion occurs only in the source | 43 | 27 | 6 | 0 |
| Remove the full-name bonus except for explicit calls | 46 | 25 | 9 | 2 |
| Add half a cutoff for a target-only term before exclusions | 39 | 26 | 1 | 0 |
| Cutoff × 5/6 | 38 | 26 | 0 | 0 |
| Cutoff × 7/6 | 36 | 26 | 1 | 3 |

Only the source-veto change improved both development catalogs without breaking a passing case. On the 50 held-out prompts it improved 29/50 to 33/50: misses 11 → 7, wrong skill 3 → 3, false triggers 7 → 7. All four wins came from the mixed set (14 → 18); the official catalog stayed at 15/20 with **no changed decisions**. This is too little independent evidence to relax explicit exclusions by default. Keep the scoring parameters and the production veto unchanged.

## Cutoff and source removal probes

```sh
node benchmarks/calibrate-local.mjs "$upstream/skills"
node benchmarks/calibrate-local.mjs "$upstream/skills" benchmarks/official-routing-validation.json
node benchmarks/calibrate-local.mjs "$upstream/skills" benchmarks/official-routing-validation.json --source-filter
```

The six-cutoff sweep uses the production evaluator. With conditional negative wording removed from the positive index, the default gets 20/24 on the original suite and 6/16 on the challenge suite. `--source-filter` is a previous benchmark-only experiment that strips one English input clause before a creation verb. It gets 21/24 and 7/16, but on the challenge set turns one more positive into a miss. This filter is not used in the ranking comparisons above or in the shipped router.
