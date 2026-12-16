# Local routing calibration

Scan the description-based local router, not native Skill activation. The hand-labeled smoke set includes 12 positive cases (including competing document formats) and 12 expected no-trigger cases. It is not representative traffic or a held-out evaluation.

```sh
git clone https://github.com/anthropics/skills.git /tmp/official-skills
git -C /tmp/official-skills checkout c82f95bc9d46711013adb11f692bcd915f559ce0
node benchmarks/calibrate-local.mjs /tmp/official-skills/skills
```

The default got 19/24 correct: 9/12 positive cases correct, 2/12 false triggers, two misses and one wrong Skill. Lower cutoffs recovered one positive while adding a false trigger; higher cutoffs did not improve this result. The default stays unchanged. The PDF → editable PowerPoint misroute is a ranking problem, not something a cutoff can turn into a correct selection. Use an independent, larger set of real requests before changing defaults.
