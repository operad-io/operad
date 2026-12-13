<p align="center"><a href="README.md">English</a> · <b>中文</b></p>

<p align="center">
<img alt="operad" src="docs/assets/logo-light.png#gh-light-mode-only" width="320">
<img alt="operad" src="docs/assets/logo-dark.png#gh-dark-mode-only" width="320">
</p>

<p align="center"><b>编排是流程的编排，不是角色的任命。</b><br>
桌面应用加开源内核，让 agent 走一条经过验证的流程：计划、开发、检查、评审、合并。</p>

<p align="center">
<a href="https://www.npmjs.com/package/@operad-io/cli"><img alt="npm" src="https://img.shields.io/npm/v/@operad-io/cli?label=%40operad-io%2Fcli"></a>
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
<a href="https://operad.io/zh/"><img alt="website: operad.io" src="https://img.shields.io/badge/website-operad.io-5672b3"></a>
<a href="https://x.com/zyinghai"><img alt="X: @zyinghai" src="https://img.shields.io/badge/%40zyinghai-000000?logo=x&logoColor=white"></a>
</p>

<p align="center"><a href="https://github.com/operad-io/operad/releases/download/v0.6.2/operad-0.6.2-arm64.dmg"><b>下载 macOS 版</b></a>（Apple 芯片） · <a href="#安装">安装命令行</a></p>

<p align="center"><img alt="operad 桌面应用：一个计划、它的任务和各自的状态" src="docs/assets/desktop-plan.png" width="820"></p>

---

operad 是一个开源的 ADE（agentic development environment），带 Telegram bot。它让编码 agent（Claude Code、Codex、pi 等）走一条会检查它们工作的流程，把发生过的事记成 history，需要人的时候再来找你。你只会看到三样东西：

- **flow**：一件事要走的路。
- **pending**：所有在等你的事，放在一个列表里，每一项带着它能做的操作。
- **history**：每一步做了什么，为什么。

其余都是插件。

在 operad 里，编排多个 agent 就是编排任务要走的流程，而不是给 agent 分派角色。流程定下一个任务要经过哪些步骤、步骤之间做哪些检查；哪一步由哪个 agent 来做，只是一项可以改的设置。

```text
$ operad pending
4c1e9a02  dev  confirm
  Rotate the http token
  waiting: ready to merge
  actions: dev:merge, dev:reject, dev:rework,
           dev:reverify, dev:cancel

$ operad dev:merge T-0022-token-rotate --yes
```

## 安装

operad 跑在 [Bun](https://bun.com) 上，先装好 Bun。然后：

```sh
bun add -g @operad-io/cli
operad
```

只要 `bun` 在 `PATH` 里，`npm install -g @operad-io/cli` 也行。

聊天和添加文件夹都不需要 `git`，也不需要 remote；只有创建任务时才需要 git，届时 operad 会提议[在这里配置 git](docs/user/chats-and-bots.md#set-up-git-here)。不用先装 agent：`PATH` 里没有 `claude` 也没有 `pi` 时，operad 第一次运行会装一份自己的 pi，这需要联网一次。

agent 需要一个模型。还没登录模型时，`operad doctor` 和 `operad pending` 会指出来，并给出下一条要敲的命令：`operad bot:login default` 填 API key；ChatGPT 套餐用 pi 自己的 `pi auth login openai-codex` 登录。

macOS 版 app 只需下载一次，之后 app 会自己更新：新版本在后台下载，重启前会先问你。

## 快速上手

1. **打开对话。** 运行 `operad`，或打开桌面应用：你就在和助理对话了。如果它要求，先登录一个模型。
2. **给项目配置开发流程。** 在桌面应用里点**添加项目**，选文件夹：[配置开发流程](docs/user/setup-prompt.md)（Setup Dev）立即开始。在终端里，在项目文件夹运行 `operad`，说“给这个文件夹配置开发流程”（Set up the dev flow for this folder）。批准它提出的内容；如果是 git 仓库，它接着会请你提交新的 `.operad/dev.json`。
3. **说你要做什么**，比如“给 myrepo 加一句问候语”。bot 会创建任务。确认后任务开始；做好之后，在 pending 里合并。

更想敲命令？见[从命令行走开发流程](docs/user/dev.md#from-the-command-line)。

## 工作方式

1. **你提需求。** 用 `operad dev plan add` 写下需求，用 `operad dev task add` 拆成任务，再确认计划。
2. **agent 开发。** 每个任务有自己的 git worktree 和一份说明。worker 在里面提交。
3. **跑检查。** 你在 `.operad/dev.json` 里列的命令，会在这次提交上跑一遍。
4. **agent 评审。** reviewer 读改动，写一份报告。有意见就退回返工，次数有上限。
5. **你来合并。** 任务停在 pending 里等你。merge 合进 main；reject 带上你的批注退回去。

谁都能开发，谁都能评审，按仓库来选：

```jsonc
// .operad/dev.json
{
  "workers":  { "claude": { "use": "claude/agent", "args": ["--model", "sonnet"] } },
  "reviewer": { "use": "pi/agent",     "args": ["--thinking", "medium"] }
}
```

## 在哪里用

- **终端。** `operad tui` 列出待办和运行中的东西，在列表旁边打开某一项。见[终端客户端](docs/user/tui.md)。
- **Claude Code。** `operad mcp` 是一个走 stdio 的 MCP server。主 agent 可以读 pending、running 和 history，做 `config.json` 允许的操作，但不会替你做决定：merge 始终归你。见 [MCP](docs/user/mcp.md)。
- **iPhone。** 运行 `operad pair` 扫码。app 里能看到 pending、running 和每个对象的 history，merge 之前会再问你一次。见 [app](docs/user/app.md)。

## 插件

内核只有三个词，其余都是插件：`dev`（计划、任务、评审、合并）、`chat`（和 agent 的长对话）、`bot`（一个目录、一个 agent、一组 skill）、`pool`（每个 agent 共用的额度）。插件是 TypeScript 文件，不用构建就能加载，小到让 agent 当场就能写出来，运行前 `operad plugin check` 会先做类型检查。从 [Writing a plugin](docs/plugins/index.md) 开始。

## 文档

文档目前是英文。

- [User manual](docs/user/index.md)：quickstart、`config.json`、`dev` 插件、access profile、所有命令、排错。
- [Writing a plugin](docs/plugins/index.md)：给插件作者。
- [Architecture decision records](docs/adr/)：在用的决定。
- [docs/backlog/](docs/backlog/)：计划和还没定的问题。
- [CONTRIBUTING.md](CONTRIBUTING.md)：怎么参与；[SECURITY.md](SECURITY.md)：私下报告安全漏洞。

## 状态

operad 还在开发中，会有毛边，也会有变动。

## 包

这些包发布在 `@operad-io` 下。大多数人只需要装 `@operad-io/cli`，其余的随它一起装上，或者从它里面启用。

| 包 | 是什么 |
|---|---|
| [`cli`](packages/cli) | `operad` 命令 |
| [`engine`](packages/engine) | 内核：flow、pending、history，以及插件 API |
| [`dev`](packages/dev) | 仓库上的计划和任务，直到合并 |
| [`shell`](packages/shell) | shell 命令和检查步骤 |
| [`chat`](packages/chat), [`bot`](packages/bot) | 和 agent 的对话；目录、agent 和 skill |
| [`pool`](packages/pool) | 在多次运行之间共用的 worker |
| [`telegram`](packages/telegram) | 在 Telegram 里聊天、处理 pending |
| [`usage`](packages/usage) | 这台机器上每个模型订阅还剩多少 |
| [`tui`](packages/tui), [`mcp`](packages/mcp) | 终端客户端；MCP server |
| [`harness/claude`](packages/harness/claude), [`harness/codex`](packages/harness/codex), [`harness/pi`](packages/harness/pi), [`harness/agy`](packages/harness/agy) | operad 能跑的 agent |
| [`harness/process`](packages/harness/process) | 各 harness 共用的辅助代码 |
| [`access-match`](packages/access-match), [`review-grading`](packages/review-grading) | 工具调用的 access profile；评审分级 |

每个包都有一份简短的 README 指回这里；给开发者的详细笔记在它旁边的 `REFERENCE.md` 里。

## 许可

MIT，见 [LICENSE](LICENSE)。
