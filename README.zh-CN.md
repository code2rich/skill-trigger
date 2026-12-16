# skill-trigger — Agent Skill 规范检查、Token 审计与触发评测

skill-trigger 是一款零依赖的 Node.js 命令行工具，按 Agent Skills 规范检查 `SKILL.md` 文件，估算渐进式披露各阶段的 Token 预算，检测多个 Skill 之间的触发冲突，并为 Claude Code、Cursor、Codex 和 Antigravity 评测 Skill 路由准确率。

[![skill-trigger](https://img.shields.io/badge/skill--trigger-Local%20routing%3A%20100%25-0969da)](https://github.com/fonecc/skill-trigger) · [示例 Skill](./test/fixtures/skills) · [12 条评测用例](./test/fixtures/skills/evals/trigger-cases.json) · [English](./README.md)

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

`init` 为每个 Skill 生成两条正样本和两条负样本，写入 `skills/evals/trigger-cases.json`。把模板换成真实请求，再运行第一条命令。只有 `init --force` 会覆盖已有用例。

**分享成绩。** 将以下锚点放入 README。最后一条命令只更新锚点之间的内容。工具优先查找 `skills/README.md`，再查找项目根目录的 README。没有锚点时只输出可粘贴的片段。

```html
<!-- skill-trigger:start -->
<!-- skill-trigger:end -->
```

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

- **本地路由：** BM25 对名称和描述打分，支持中英混排。降低零散匹配的权重，忽略明确标为范围外的任务。用 `Not for ...` 或“不适用于”排除任务。`--threshold` 设置最低匹配分。描述的 Jaccard 相似度超过 0.45 即告警，无需评测用例。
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

| Token 等级 | A | B | C | D |
| --- | ---: | ---: | ---: | ---: |
| 常驻：名称和描述 | ≤120 | ≤200 | ≤300 | >300 |
| 触发后加载：正文 | ≤2,500 | ≤4,500 | ≤7,000 | >7,000 |
| 效率得分 | 100% | 75% | 50% | 25% |

两项取较差等级。按需加载的 `references/` 不扣分。规范检查、预算估算和路由指标独立展示。没有用例时显示未评测；本地及 LLM 路由指标不代表原生 Skill 触发效果。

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
