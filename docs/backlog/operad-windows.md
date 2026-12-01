# operad-windows：在 Windows 上原生运行

- 状态：open（operad-5b 起草，2026-11-30）；方向是 owner 2026-11-14 定的"先 Mac 后 Windows，Linux 以后再说"；"决定"一节的五条 owner 2026-11-30 已确认；任务切分是草稿
- 依据：`research/2026-11-30-windows-port.md`（审计、外部调研、在真实 Windows 机器上的两轮全量测试）
- 涉及 ADR：0002（D1 到 D4，内核边界；平台能力留在 `platform` 里）、0022（harness 接口）、0036（测试分轻重、lint）；桌面仓库的 ADR 0001（D4、D5、D7、D8）和 0003（D2，只承诺 macOS，做桌面端时要改）
- 涉及：`operad-dev-steps.md`（不内置 git）；`operad-desktop.md`；`operad-sandbox.md`；`operad-harness.md`

## 背景

operad 只在 macOS 和 Linux 上跑过。在 Windows 11 x64 上不改任何代码：安装、类型检查、`operad --version` 通过，5777 个测试用例里 4939 个通过；失败的 218 个文件几乎都指向同一件事：跑一条命令并把它起的所有进程收干净，现在靠 `sh` 脚本、进程组和 `ps`，Windows 上都没有。桌面端的终端、登录和每次 agent 运行都经过 `operad serve`，所以先服务端，后桌面端。

## 决定（owner 2026-11-30）

1. **Git for Windows 是前提，不打包。** shell 行、检查命令、通知钩子都用它带的 `sh` 跑，各系统语法一致。operad 第一次运行时发现没有 Git，就在对话里用一张卡片提议安装 Git for Windows；用户同意后在后台用 winget 或安装包的静默模式装好。安全更新仍由 Git 自己负责。只有 winget 不可用、又没有管理员权限时，才考虑把 PortableGit 解压到 operad 自己的目录、只给 operad 用。
2. **第一个里程碑只到服务端**：`operad serve` 和 CLI 在 Windows 上通过测试，能用一个真实 agent 跑完一个任务。桌面端是第二个里程碑。
3. **只支持 Windows 11，先 x64。** 和 Electrobun 官方支持范围一致。
4. **不用 WSL。**
5. **签名方式到桌面端能出包时再定。** 已知的限制：Azure 的签名服务个人只限美国和加拿大；剩下 OV 证书、SignPath、商店的 MSIX 三条路。

## 任务切分（草稿）

服务端，按顺序：

1. **`.gitattributes` 固定 LF。** 很小，最先做；Windows 默认检出成 CRLF，bash 脚本直接报错。
2. **Windows 的 CI。** GitHub Actions `windows-latest` 跑测试，已知失败的文件列成清单，清单只许变短。仓库现在没有任何 CI，这一条要先定 macOS 和 Linux 是否一起加。
3. **进程层。** `platform` 里跑命令和收尾的那几个函数加 Windows 实现：每个步骤一个 Job Object（`bun:ffi` 调 kernel32），做不出来时用 `taskkill /T /F`。覆盖 `runLine`、harness 的哨兵、Claude worker 的 `spawnWatched`、`killProcessGroup`。最大的一块，大概要拆成两到三个任务。
4. **步骤残留进程的查找。** 用上一条的 Job Object 代替环境变量标记加 `ps`；`step-reap`、`folder-holds`、保留的 worker、终端挂断跟着改。
5. **优雅停止。** `serve stop` 和热重载的监督进程不能再靠 `SIGTERM`（Windows 上是直接结束）。
6. **文件锁。** `flock` 的 Windows 实现（`LockFileEx`），进程启动时间的 Windows 读法，覆盖写入和删除遇到 `EPERM`、`EBUSY` 时重试。
7. **找命令和默认 shell。** `findCommand` 认 `PATHEXT` 和 `\`；agent 从真实的 exe 或脚本入口启动，不走 npm 的 `.cmd`；终端的默认 shell。
8. **`access-match` 认 Windows 路径。** 盘符、`\`、不分大小写、Windows 的禁止目录。涉及 worker 的访问边界，在它之前 Windows 上的 agent 不应以受限权限运行。
9. **零碎。** `HOME`、`~\`、用 `/` 判断绝对路径的几处、符号链接改 junction、记忆整理的只读文件、worktree 的长路径。
10. **测试。** 写死 `/` 的断言、`#!/bin/sh` 的假程序、`scripts/*.sh`。

桌面端（在 `operad-desktop` 仓库，服务端里程碑之后）：登录 `PATH` 和命令包装；窗口按钮、拖拽区、菜单；密钥存储；托盘；快捷键和路径显示；Windows 上的构建和安装包；签名和更新。

## 待定

- CI 用 GitHub Actions 是否可以（会把测试输出放到公开仓库的运行记录里）。
- 测试机：owner 的 Windows 11 x64 机器已用于这次实测；要不要给它的 Windows 一侧开 SSH，或者只用 CI。
- Codex 推荐的沙箱模式要求 Windows 11 24H2，且会在前台命令结束时结束残留子进程；对需要后台进程的任务有什么影响，还没测。
