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

例如，把以下内容保存为 `skills/代码审查/SKILL.md`：

```markdown
---
name: 代码审查
description: 审查代码改动：检查错误处理和测试覆盖。
metadata:
  作者: 开发团队
---
# 代码审查

审查变更前，先阅读[检查清单](docs/检查清单.md)。
```

- `name` 应唯一，并与所在目录同名。可使用小写英文字母、数字和汉字，词组之间可用单个连字符分隔，总长度为 1 到 64 个字符。
- `description` 长度为 1 到 1024 个字符。字段名后使用英文冒号和空格。值里的中文全角冒号 `：` 可以直接使用；如果含英文冒号加空格 `: `，请用引号包住整个值，例如 `description: "用途: 审查代码"`，或使用 `|`、`>` 多行块。未加引号时会报告 `UNQUOTED_COLON` 和原文件行号。
- 支持 UTF-8 中文描述、元数据、正文和本地相对链接。命令行提示及诊断信息使用英文，用户输入的中文内容按原文保留。
- 估算规则为每 4 个 ASCII 字符计 1 个 Token，非 ASCII 字符按每个 Unicode 码点计 1 个 Token。JSON 报告还包含每个 Skill 的前置元数据、正文、行数、相对链接和诊断信息。

## 评测触发与路由

评测文件可以是包含 `cases` 数组的对象，也可以直接使用样本数组。

```json
{
  "cases": [
    { "skill": "代码审查", "query": "请审查这次代码改动。", "shouldTrigger": true },
    { "skill": "代码审查", "query": "帮我起草一份发布公告。", "shouldTrigger": false }
  ]
}
```

每条样本判断指定 Skill 是否应被选中。报告提供总准确率、正样本命中数和负样本正确拒绝数。同一查询命中多个 Skill 时，报告会列出发生**路由冲突**的查询和 Skill 名称。

- `local`：基于名称和描述中的词匹配，使用 `Intl.Segmenter` 处理没有空格分隔的中文查询。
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
