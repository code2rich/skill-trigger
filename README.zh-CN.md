# skill-trigger

[English](./README.md)

检查 `SKILL.md` 规范、估算 Token 占用，并用真实查询测试 Skill 是否会被触发。`skill-trigger` 会报告漏触发、误触发，以及同一查询同时命中多个 Skill 的路由冲突。默认在本地运行，只需 Node.js 20 或更高版本，无需安装第三方包。

## 快速开始

在本仓库根目录运行以下命令，把 `./my-project` 替换为存放 Skill 的项目目录。

```sh
node bin/skill-trigger.mjs check ./my-project
node bin/skill-trigger.mjs init ./my-project
node bin/skill-trigger.mjs check ./my-project --badge
```

没有评测文件时，`check` 仍会执行规范检查和 Token 估算。`init` 会在目标目录下创建 `evals/trigger-cases.json`，为每个不同的 Skill 名称写入一条正样本和一条负样本，不会覆盖已有文件。建议将模板中的查询换成用户实际会提出的请求。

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

评测文件可以是包含 `cases` 数组的对象，也可以直接使用样本数组。

```json
{
  "cases": [
    { "skill": "code-review", "query": "请审查这次代码改动。", "shouldTrigger": true },
    { "skill": "code-review", "query": "帮我起草一份发布公告。", "shouldTrigger": false }
  ]
}
```

每条样本判断指定 Skill 是否应被选中。报告提供总准确率、正样本命中数和负样本正确拒绝数。同一查询命中多个 Skill 时，报告会列出发生**路由冲突**的查询和 Skill 名称。

- `local`：基于名称和描述中的词匹配，使用 `Intl.Segmenter` 对中英混排查询分词，并排除“不适用于撰写发布公告”这类否定语句中的关键词。
- `llm`：需要环境变量 `ANTHROPIC_API_KEY` 和 `ANTHROPIC_MODEL`。每个不同的查询只请求一次 Anthropic Messages API，提交查询及候选 Skill 的名称和描述，不提交正文或预期答案。

## 命令行参考

```text
skill-trigger [check] [dir] [options]
skill-trigger init [dir] [options]
```

`dir` 默认为当前目录。选项中的相对路径均以 `dir` 为基准。

| 参数 | 作用 |
| --- | --- |
| `--eval <path>` | 读取或创建自定义评测文件。 |
| `--mode local\|llm` | 选择路由方式，默认 `local`。 |
| `--format terminal\|markdown\|json` | 选择输出格式，默认 `terminal`。 |
| `--badge` | 输出可粘贴到 Markdown 的检查状态或触发准确率徽章。 |
| `--update-readme <path>` | 在已有 README 中插入或替换徽章。 |
| `--strict` | 遇到警告、路由冲突或未发现 Skill 时也返回失败。 |
| `-h`、`--help` | 显示帮助。 |
| `-v`、`--version` | 显示版本号。 |

```sh
node bin/skill-trigger.mjs ./my-project --strict --format json
node bin/skill-trigger.mjs ./my-project --update-readme README.md
```

退出码：`0` 表示成功，`1` 表示检查或评测未通过，`2` 表示命令用法、配置或运行时错误。

执行 `npm test` 运行测试。项目采用 [MIT 许可证](./LICENSE)。
