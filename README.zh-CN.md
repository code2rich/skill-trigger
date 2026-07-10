# skill-trigger

[English](./README.md)

检查 `SKILL.md` 规范、估算 Token 占用，并判断每条查询应触发哪个 Skill，或不触发任何 Skill。`skill-trigger` 会报告描述重叠、漏触发、误触发和错选。默认离线运行，只需 Node.js 20 或更高版本，无需安装第三方包。

## 快速开始

在本仓库根目录运行以下命令，把 `./my-project` 替换为存放 Skill 的项目目录。

```sh
node bin/skill-trigger.mjs check ./my-project
node bin/skill-trigger.mjs init ./my-project
node bin/skill-trigger.mjs check ./my-project --badge
```

没有评测文件时，`check` 仍会执行规范检查和 Token 估算。`init` 在目标目录下创建 `evals/trigger-cases.json`，为每个 Skill 生成四条模板：一次点名调用、一条基于描述关键词的任务和两条干扰请求。生成负样本时会优先使用描述中的排除条件。请将方括号中的内容替换成真实输入，并确认负样本不会触发其他 Skill。只有显式传入 `init --force` 才会覆盖已有文件。

## 检查内容

工具会递归扫描目标目录，包括 `skills/`、`.claude/skills/` 和 `.agents/skills/`，跳过 `node_modules`、`.git`、`dist`、`test/fixtures` 和符号链接。

例如，把以下内容保存为 `skills/code-review/SKILL.md`：

```markdown
---
name: code-review
description: 当用户请求审查代码改动时，检查 Pull Request 中的错误处理、回归问题和测试覆盖情况，给出带文件路径和行号的修改建议。不适用于撰写发布公告。
metadata:
  author: 开发团队
---
# 代码审查

检查改动涉及的代码路径，指出缺失的测试并附上文件路径和行号。
```

每条诊断包含 `ruleId`、`severity`（`error` 或 `warn`）和 `message`。能定位到原文时，`line` 给出从 1 开始的文件行号。

| 规则 | 检查内容 |
| --- | --- |
| `frontmatter-valid` | YAML 前置元数据必须合法，`name` 和 `description` 必须为非空字符串。 |
| `name-format` | `name` 必须与父目录名一致。长度为 1 到 64 个字符，只能用小写英文字母和数字，词组间可用单个连字符分隔。 |
| `description-length` | 允许 30 到 1024 个字符。其中 30 到 59 个字符会触发警告。 |
| `description-trigger-clarity` | 描述应说明做什么、何时触发。过于笼统的描述会触发警告。 |
| `description-negative-boundary` | 多 Skill 项目应明确说明不适用的场景，避免误触发。 |
| `broken-relative-links` | 相对链接和图片以 Skill 所在目录为基准，目标必须存在。 |
| `body-length` | 正文超过 400 行警告，超过 600 行报错。可将详细资料拆到 `references/`。 |
| `duplicate-name` | 项目内的 Skill 名称不得重复。 |

描述值里可以直接使用中文全角冒号 `：`。如果含英文冒号加空格 `: `，请用引号包住整个值，或使用 `|`、`>` 多行块。解析器支持 UTF-8 中英混排的描述、元数据、正文和路径。命令行与诊断信息使用英文，用户输入的内容按原文保留。

## Token 预算

- `alwaysOnTokens`：每次会话都加载的名称和描述。`totalAlwaysOnTokens` 汇总项目内所有 Skill 的常驻开销。
- `bodyTokens`：Skill 触发后加载的 Markdown 正文。
- `referenceTokens`：该 Skill 的 `references/` 目录及其子目录下所有 UTF-8 文本的开销。按需加载，不影响等级，也不计入 `estimatedTokens`。

普通文本按每 4 个字符约 1 个 Token 估算，每个单词至少 1 个。标点和符号各计 1 个，中日韩文字每个码点计 1.5 个。常驻和正文开销必须**同时达标**，取满足条件的最高等级。

| 等级 | 常驻 Token | 正文 Token |
| --- | ---: | ---: |
| A | 不超过 120 | 不超过 2,500 |
| B | 不超过 200 | 不超过 4,500 |
| C | 不超过 300 | 不超过 7,000 |

任一项超过 C 级上限即为 D 级。工具会醒目提示上下文膨胀，但不会单独导致检查失败。

## 评测触发与路由

将评测用例保存到 `evals/trigger-cases.json`，可以直接使用 JSON 数组，也可以用包含 `cases` 数组的对象。每条 `prompt` 只能有一个期望结果。将 `expectedSkill` 设为目标 Skill 的名称，或用 `null`、`"NONE"` 表示不应触发任何 Skill。

```json
{
  "cases": [
    { "id": "review", "prompt": "请审查这次代码改动。", "expectedSkill": "code-review", "type": "positive" },
    { "id": "release", "prompt": "帮我起草一份发布公告。", "expectedSkill": null, "type": "negative" }
  ]
}
```

`id` 和 `type` 均可省略。`id` 必须是唯一的非空字符串，默认按顺序生成 `case-1`、`case-2` 等编号。`type` 必须与期望结果一致：已知 Skill 对应 `positive`，不触发对应 `negative`。也可以读取旧版 `skill`、`query`、`shouldTrigger` 格式，其中 `false` 现在表示期望 `NONE`。同一查询只路由一次，但每条样本都按原始顺序独立计分。

### 离线路由

默认路由器拆分驼峰式和连字符命名，归一化常见英文词尾，并使用 `Intl.Segmenter` 处理不带空格的中英混排文本。它用 BM25 对名称和描述打分，为名称与相邻短语匹配加分，对 `Do not use for`、`Not for`、`Exclude` 或“不适用于”等排除短语中的词扣分。完整命中排除短语时，该 Skill 不会被选中。

得分最高、为正且达到阈值的 Skill 胜出，否则返回 `NONE`。默认阈值是仅出现于一个 Skill 的词所对应的逆文档频率的 1.5 倍。`--threshold 1.2` 设置的是绝对分值而非概率。调高阈值可以减少误触发。同分时按 Skill 名称排序。

即使没有样本，工具也会检查每对 Skill 的正向描述词汇。如果 Jaccard 相似度超过 0.45，就会发出**描述重叠预警**。预警不计入预测失败次数，但会让 `--strict` 检查失败。

### LLM 路由

```sh
node bin/skill-trigger.mjs ./my-project --mode llm --provider openai
node bin/skill-trigger.mjs ./my-project --mode llm --provider cli --cmd "claude -p"
```

通过环境变量配置密钥。未指定 `--provider` 时，若传入 `--cmd` 则使用 `cli`，否则按下表顺序选择第一个已配置密钥的服务。可通过 `OPENAI_MODEL`、`ANTHROPIC_MODEL` 或 `GEMINI_MODEL` 更改默认模型。命令行参数 `--model` 优先级最高。

| 服务 | 环境变量 | 默认模型 |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `gpt-4o-mini` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-4-5-20251001` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` |

使用 OpenAI 兼容服务时，将 `OPENAI_BASE_URL` 设为 API 根地址，例如 `https://openrouter.ai/api/v1`、`https://api.deepseek.com/v1` 或 `http://localhost:11434/v1`。本地 Ollama 可设置 `OPENAI_API_KEY=ollama`，再用 `--model` 指定已安装的模型。

评测器只发送候选 Skill 的名称、描述和当前查询，不发送正文或预期答案。`cli` 模式通过标准输入传递路由指令和 JSON，不使用 Shell 展开，也不需要 API Key。所有服务都必须返回单个 JSON 对象，例如 `{"selectedSkill":"code-review","confidence":0.93,"reason":"The user requested a patch review."}`。超时或响应无效时，评测会停止并报错，不计为漏触发。

### 指标和等级

准确率按选中的 Skill 是否完全符合预期计算。撞车矩阵列出每条失败用例的查询、期望和实际选择。期望 A 却选中 B 时，A 计一次漏触发，B 计一次误触发。精确率、召回率和 F1 基于所有 Skill 的合计计数。

项目误触发率（FPR）是期望 `NONE` 的样本中触发了任何 Skill 的比例。单个 Skill 的 FPR 则是期望其他 Skill 或 `NONE` 的样本中，误选了该 Skill 的比例。分母为零时指标记为零。表中的短横线表示未运行评测。

有样本时，无规范错误占 30 分，Token 效率占 20 分，触发 F1 占 50 分。无样本时，规范和 Token 效率分别占 60 分、40 分。Token 效率取各 Skill 等级得分的平均值（A：100%，B：75%，C：50%，D：25%）。总分四舍五入后，95 分及以上为 A+，90 分起为 A，80 分起为 B，70 分起为 C，低于 70 分为 F。

## 报告与 README 徽章

终端顶部显示项目分数、路由方式和耗时，下方表格按 Skill 展示规范检查结果、Token 预算、Token 等级、召回率和误触发率。失败用例会列出期望与实际选择，并给出修改建议。设置 `NO_COLOR=1` 可关闭颜色。

```sh
node bin/skill-trigger.mjs ./my-project --badge
node bin/skill-trigger.mjs ./my-project --format markdown
node bin/skill-trigger.mjs ./my-project --update-readme README.md
```

`--badge` 在终端报告末行单独输出可复制的 Markdown 链接。徽章显示四舍五入后的触发准确率和项目等级；没有样本时用项目分数代替百分比。Markdown 报告包含成绩卡，发现问题时还会附上可展开的诊断详情。

如需更新已有 README，请将以下两个锚点单独成行放在代码块之外：

```html
<!-- skill-trigger:start -->
<!-- skill-trigger:end -->
```

`--update-readme` 只把两个锚点之间的内容替换为徽章和成绩卡。写入的内容不含查询原文、文件路径、诊断详情和运行耗时。锚点缺失或存在歧义时，工具不会修改文件，而会输出可直接粘贴的片段。

## CI 检查

```sh
node bin/skill-trigger.mjs ./my-project --strict --min-accuracy 90 --format json
```

即使检查未通过，JSON 输出也只有一个对象。`ok` 与退出状态一致，`evaluation.accuracy` 是 0 到 1 之间的比值。`--badge` 会添加 `badge` 字段，`--update-readme` 会添加 `readme.status`，需要手动粘贴时还会返回 `readme.snippet`。

- `0`：没有规范错误。默认情况下，警告和路由失败只用于诊断。
- `1`：出现规范错误。严格模式下，任何警告、未发现 Skill 或准确率低于门槛（默认 85%）也会导致失败。恰好达到门槛时通过；没有样本时不检查准确率。
- `2`：参数、配置或运行时错误。错误信息写入标准错误流。

## 命令行参考

```text
skill-trigger [check] [dir] [options]
skill-trigger init [dir] [options]
```

`dir` 默认为当前目录。选项中的相对路径均以 `dir` 为基准。

| 参数 | 作用 |
| --- | --- |
| `--eval <path>` | 读取或创建评测文件，默认为 `evals/trigger-cases.json`。 |
| `--force` | 允许 `init` 覆盖已有评测文件。 |
| `--mode local\|llm` | 选择路由方式，默认 `local`。 |
| `--threshold <score>` | 设置非负的离线路由分数阈值，默认自动校准。 |
| `--provider <name>` | 在 LLM 模式下选择 `openai`、`anthropic`、`gemini` 或 `cli`。 |
| `--model <name>` | 覆盖 API 服务的默认模型。 |
| `--cmd <command>` | 通过本机 CLI 路由，例如 `--cmd "claude -p"`。 |
| `--concurrency <count>` | 限制并发请求数，默认 `3`。 |
| `--timeout <ms>` | 设置单次 LLM 请求或 CLI 子进程的超时时间，默认 `30000` 毫秒。 |
| `--format terminal\|markdown\|json` | 选择输出格式，默认 `terminal`。 |
| `--badge` | 单独输出徽章链接，或添加到 JSON。 |
| `--update-readme <file>` | 更新 README 锚点间的徽章和成绩卡。 |
| `--strict` | 出现警告、描述重叠、未发现 Skill 或准确率过低时也返回失败。 |
| `--min-accuracy <0-100>` | 设置严格模式的最低准确率百分比，默认 `85`。 |
| `-h`、`--help` | 显示帮助。 |
| `-v`、`--version` | 显示版本号。 |

执行 `npm test` 运行测试。项目采用 [MIT 许可证](./LICENSE)。
