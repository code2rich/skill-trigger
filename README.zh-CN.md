# skill-trigger — Agent Skill 规范检查、Token 审计与触发评测

skill-trigger 是一款零依赖的 Node.js 命令行工具，按 Agent Skills 规范检查 `SKILL.md` 文件，估算渐进式披露各阶段的 Token 预算，检测多个 Skill 之间的触发冲突，并为 Claude Code、Cursor、Codex 和 Antigravity 评测 Skill 路由准确率。

![运行 npx @fonecc/skill-trigger ./skills --explain 的终端截图，5 条本地用例中出现 1 次 WRONG_SKILL 冲突](./assets/skill-trigger-explain.png)

**“Convert speech to text.” 为什么触发了 `speech`？** 本地路由在 [5 条用例](./benchmarks/speech-routing-cases.json) 中只选错了这一条。[OpenAI 的两个 Skill](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated) 都匹配到了 “speech” 和 “text”。`--explain` 显示，名称匹配给 `speech` 加了 1.386 分，让它超过了触发阈值。

**示例项目评测结果**

[![skill-trigger](https://img.shields.io/badge/skill--trigger-Local%20routing%3A%20100%25-0969da)](https://github.com/fonecc/skill-trigger) · [示例 Skill](./test/fixtures/skills) · [12 条评测用例](./test/fixtures/skills/evals/trigger-cases.json) · [English](./README.md)

Routing eligible: 3/3

**Local routing** · Accuracy: 12/12 (100.0%) · Precision: 100.0% · Recall: 100.0% · F1: 100.0% · FPR: 0.0%

| Skill | Lint | Est. Always-On | Est. Body | Budget Grade | Recall | FPR |
| --- | --- | ---: | ---: | :---: | ---: | ---: |
| code-review | pass | 42 | 56 | A | 100.0% | 0.0% |
| release-notes | pass | 39 | 53 | A | 100.0% | 0.0% |
| test-plan | pass | 43 | 53 | A | 100.0% | 0.0% |

<sub>Benchmarked with [skill-trigger](https://github.com/fonecc/skill-trigger) · Mode: local · 12 cases</sub>

## 30 秒上手

需要 Node.js 20 或更高版本。只有可选的 OpenAI 命令需要 `OPENAI_API_KEY`。

```sh
npx @fonecc/skill-trigger ./skills
npx @fonecc/skill-trigger init ./skills
npx @fonecc/skill-trigger ./skills --mode llm --provider openai
npx @fonecc/skill-trigger ./skills --update-readme README.md
```

如需全局安装，运行 `npm install -g @fonecc/skill-trigger`，然后直接执行 `skill-trigger ./skills`。

`init` 为每个 Skill 生成两条正样本和两条负样本，写入 `skills/evals/trigger-cases.json`。请把模板换成真实请求。只有 `init --force` 会覆盖已有用例。

**先确认哪些 Skill 参与了路由。** 即使没有评测用例，`Routing eligible: X/Y` 也会显示可参与路由的数量和发现的文件总数。JSON 对应 `discovery.eligible`、`discovery.discovered` 和 `discovery.blocked`。同一文件按 `duplicate-name`、`name-format`、`frontmatter-valid` 的优先顺序只统计一次阻断原因，完整错误仍在 `skills[].errors` 中。同名声明会全部被排除，独立发行的目录建议分别扫描。描述超长等其他规范错误不会直接阻止参与路由。

**解释本地路由失败的原因：** `npx @fonecc/skill-trigger ./skills --explain`

每条用例评测一个**主要 Skill** 或 `NONE`，不模拟完整的多步执行。对于跨格式任务，先确定希望哪个 Skill 主导。`--explain` 展示排名前两位的候选，以及期望 Skill 的排名和得分，即使它排在更后面或未匹配。先看命中词、名称和短语奖励、覆盖率折扣、排除惩罚及阈值，再决定是否修改描述。它解释的是本地模拟结果，不是客户端内部的路由决策。

失败分为 `FALSE_TRIGGER`（预期不触发）、`WRONG_SKILL`（选错 Skill），以及未选中任何 Skill 时的 `NO_MATCH`（无匹配）、`BELOW_THRESHOLD`（低于阈值）或 `EXCLUDED`（被排除条件抑制）。终端和 Markdown 附带建议，JSON 详情在 `evaluation.collisions[].explanation` 中，`penalty` 表示实际扣分比例，期望目标未入榜或为 `NONE` 时 `expectedRank` 为 null。写回 README 的卡片不含解释。该选项仅用于本地检查，不支持 `init` 或 `--mode llm`。

若期望 Skill 已发现但不能参与路由，`evaluation.collisions[].blockedBy` 会给出阻断原因，即使实际选中了其他 Skill。该用例仍计为失败；标签指向未发现的名称则属于用例配置错误。`--explain` 保留原有失败代码，并在 `explanation.signals` 中补充可同时出现的诊断提示：

- `NOT_IN_CATALOG`：目标未进入候选目录。同名冲突还会显示 `DUPLICATE_NAME`。先解决阻断问题，再修改触发描述。
- `LANGUAGE_MISMATCH`：目标未匹配，且请求和正向描述一方只使用汉字、另一方只使用拉丁字母。仅提示书写系统差异，不做语言判定或自动翻译。
- `AMBIGUOUS_MATCH`：前两名得分均为正且都达到阈值，分差不超过第一名得分的 5%。完全相同时按名称排序。
- `NAME_ONLY_MATCH`：请求并未显式调用 Skill，但完整命中规范化后的名称，且没有匹配到名称以外的任务词。

这些提示不影响排名、准确率或退出码。

**分享成绩。** 将以下锚点放入 README。最后一条命令只更新锚点之间的内容。工具优先查找 `skills/README.md`，再查找项目根目录的 README。没有锚点时只输出可粘贴的片段。

```html
<!-- skill-trigger:start -->
<!-- skill-trigger:end -->
```

## 可选的 Claude Code 插件

在仓库根目录运行 `claude --plugin-dir "$PWD"`。需要支持函数钩子的 Claude Code（已在 2.1.330 验证），以及 PATH 中的 Node.js 20+。Claude Code 的 `Edit` 或 `Write` 成功修改 `SKILL.md` 后，插件会启动本地 Node.js 进程，检查该文件及其相对链接是否存在，有问题才弹出简短提示。不安装依赖、不调用模型、不阻断编辑，也不监听 shell 或外部编辑器的改动。跨 Skill 检查、Token 预算和路由评测仍使用 CLI。

## 为什么用 `skill-trigger`？

你的 Agent Skill 该触发时能命中吗？会不会抢走其他 Skill 的请求、挤占上下文？零依赖，1 秒本地检查，生成 README 徽章。

| | 静态检查工具 | 完整 Agent 沙箱 | `skill-trigger` |
| --- | --- | --- | --- |
| 检查方式 | 检查文件 | 运行 Agent、工具和任务 | 约 1 秒本地路由模拟，或真实模型路由 |
| 选错 Skill | 不测触发 | 查看执行轨迹 | 撞车矩阵列出期望、实际选择和修复建议 |
| 上下文开销 | 文件大小 | 整次会话用量 | 分开统计常驻、正文、按需加载的 Token |
| 环境要求 | 规则配置 | 运行环境、凭据和沙箱 | 只需 Node.js，零依赖 |

<details><summary>评测用例、路由和报告</summary>

每条请求只能选中一个 Skill，也可以一个都不选。文件支持 JSON 数组或 `{"cases": [...]}` 包装格式。`null` 和 `"NONE"` 均表示不应触发任何 Skill。

```json
[
  { "prompt": "Check the error handling in this patch.", "expectedSkill": "code-review" },
  { "prompt": "How do I run the tests locally?", "expectedSkill": null }
]
```

也支持 `expectedSkills` 数组：`[]` 表示不触发，`["code-review"]` 表示触发指定的一个 Skill。`shouldActivate` 只针对 `skill` 字段指定的对象，设为 `false` 时仍可要求触发另一个 Skill。

- **本地路由：** BM25 对名称和描述打分，支持中英混排。降低零散匹配的权重，忽略明确标为范围外的任务。`Not for ...`、`Do not trigger for ...` 或“不适用于”等显式排除项会扣分，完整命中一项则否决候选。`Do not trigger when ...`、`Skip if ...` 或“当……时不要触发”等条件句不参与正向匹配，也不会按关键词否决；本地路由不判断条件是否成立。`--threshold` 设置最低匹配分。描述的 Jaccard 相似度超过 0.45 即告警，无需评测用例。
- **模型路由：** 设置 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY` 或 `GEMINI_API_KEY`，也可使用 `--mode llm --provider cli --cmd "claude -p"`。只向路由器提供名称、描述和当前查询。`--model` 指定模型，`OPENAI_BASE_URL` 接入兼容服务。
- **输出：** `--format json` 供 CI 读取，`--format markdown --badge` 生成报告，`NO_COLOR=1` 关闭颜色。写回 README 的内容不含查询原文和诊断详情。
- **复现首屏成绩：** 在本仓库运行 `node bin/skill-trigger.mjs test/fixtures/skills --format markdown --badge`。

</details>

## 规则与评分

| 规则 | 检查内容 |
| --- | --- |
| `frontmatter-valid` | 前置元数据合法，`name` 和 `description` 非空。值含英文冒号加空格 `: ` 时需加引号。 |
| `name-format` | 与父目录同名，1–64 个小写英文字母或数字，词间可用单个连字符。 |
| `description-length` | 1–1,024 个字符，1–59 个字符时警告。 |
| `description-trigger-clarity` | 任务或触发条件不清晰时警告。 |
| `description-negative-boundary` | 汇总未检测到显式排除措辞的 Skill；不阻断严格模式。 |
| `broken-relative-links` | 相对链接和图片的目标必须存在。 |
| `body-length` | 正文达到 500 行时提示拆分。 |
| `duplicate-name` | Skill 名称不得重复。 |

前置元数据由零依赖的 YAML 子集解析器读取，不是通用 YAML 加载器。支持嵌套映射、分行列表（包括映射项）、单行标量列表、引号字符串、缩进换行的普通文本和 `|`/`>` 块。`name` 和 `description` 仍须为字符串。值含 `: ` 时可使用引号或块文本。

| Token 等级 | A | B | C | D |
| --- | ---: | ---: | ---: | ---: |
| 常驻：名称和描述 | ≤120 | ≤200 | ≤300 | >300 |
| 触发后加载：正文 | ≤2,500 | ≤4,500 | ≤7,000 | >7,000 |

预算等级取两项中较差的等级，不代表 Skill 质量。按需加载的 `references/` 不计入等级。规范检查、预算估算和路由指标独立展示。没有用例时显示未评测；本地及 LLM 路由指标不代表原生 Skill 触发效果。

JSON 报告不再包含项目级 `score` 和 `grade`；预算等级见 `skills[].grade`，路由指标见 `evaluation`。

**退出码：** `0` 通过 · `1` 规范错误 · `2` 用法、配置或运行时错误。启用 `--strict` 后，出现警告（排除措辞提示除外）、未发现 Skill 或准确率低于 `--min-accuracy`（默认 85%）时也返回 `1`。没有用例时不检查准确率。

## 常见问题

### 如何测试我的 SKILL.md 在 Claude Code 或 Cursor 中是否真的会触发？

运行 `npx @fonecc/skill-trigger init ./skills`，在 `skills/evals/trigger-cases.json` 中填入应触发和不应触发的请求，再运行 `npx @fonecc/skill-trigger ./skills`。要确认客户端的实际行为，请在 Claude Code 或 Cursor 中输入同一组请求，查看加载了哪个 Skill。

### 如何检测多个 Agent Skill 之间的触发冲突？

用 `npx @fonecc/skill-trigger ./skills` 一起扫描所有 Skill。即使没有用例，工具也会标出描述相似的 Skill。若有用例未通过，撞车矩阵会并排列出期望和实际选中的 Skill。

### skill-trigger 需要 LLM API Key 吗？

不需要。默认的 `--mode local` 完全离线，无需 API Key，小型用例集通常约 1 秒跑完。需要用模型评测路由时，再启用 `--mode llm`。

## GitHub Actions

已有 PR 工作流时，在检出代码后添加以下步骤：

```yaml
- name: Check skill triggers
  env: { npm_config_yes: 'true' }
  run: npx @fonecc/skill-trigger ./skills
```

也可将以下完整工作流保存为 `.github/workflows/skills.yml`：

```yaml
on: pull_request
jobs:
  skills:
    runs-on: ubuntu-latest
    steps: [{ uses: actions/checkout@v4 }, { run: npx @fonecc/skill-trigger ./skills }]
```

[MIT 许可证](./LICENSE) · `npm test` · `npx @fonecc/skill-trigger --help`
