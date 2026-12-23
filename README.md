# dsh-subagent-codex-cli

[GitHub 仓库](https://github.com/nzyaltair/dsh-subagent-codex-cli) · [Issues](https://github.com/nzyaltair/dsh-subagent-codex-cli/issues) · [MIT License](./LICENSE)

DeepSeek Harness (DSH) 插件与预设：**DSH 做总控与验收，本地 OpenAI Codex CLI 专职干活**，支持在新会话按钮里分别指定 Codex **主代理**和**派生子智能体**各自的 GPT 模型与思考强度。

## 核心特性

1. **专属预设「Codex CLI 协同工程师」(`codex-cli-subagent`)**
   - DSH 负责聊需求、做规划、读代码和独立看 `git diff` / 测试验收；
   - 凡涉及写代码、改文件、重构与深度排错，自动通过 `codex_subagent` 工具派发给本地 Codex CLI；
   - 纯概念问答与方案探讨直接由 DSH 回答，不白白拉起 Codex 进程。
2. **新会话输入栏「Codex 调参」按钮**
   - 直接出现在 DSH 新会话与对话输入栏左侧，点开即可调整：
     - 主代理 GPT 模型 + 思考强度
     - 允许 / 禁用 Codex 派生子智能体（`--subagents` / `--no-subagents`）
     - 子智能体 GPT 模型 + 思考强度
   - 自动实时读取本机 `~/.codex/models_cache.json`（及 `codex debug models`），按所选模型动态匹配实际支持的思考强度档位（`low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `persistent` 等），并保留手填自定义模型名兜底。
   - **三层作用域**：全局默认（设置页或一键「设为全局默认」）、新会话待生效草稿（建会话瞬间自动绑定）、单会话独立覆盖（多窗口互不串态）。
   - 全程通过 `codex exec` / `codex exec resume` 的命令行参数按次传入，**绝不改写你本机的 `~/.codex/config.toml`**。
3. **安全与工程细节**
   - 自动探测本地 `codex` 可执行文件（含 Windows `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 与用户注册表 `Path`，可通过 `DSH_CODEX_BIN` 覆写）。
   - 同会话自动续接 Codex 线程；若旧线程失效则安全快速失败并清空旧 ID，避免在空白可写上下文中误执行增量指令。
   - 工作目录严格锁定在当前 DSH 会话工作区内（首轮 `exec` 使用 `-s <workspace-write|read-only>` + `approval_policy="never"`），取消或超时时安全清理 Windows 进程树并等待退出。
   - **运行时看门狗与结构化错误分类**：区分 `CODEX_RATE_LIMITED`（提取有效未来重置时间）、`CODEX_CREDITS_EXHAUSTED`、`CODEX_AUTH_FAILED` 与常规执行失败；内置启动无响应（默认 60s）与空闲静默（默认 4 分钟）看门狗及时终止假死进程。
   - **历史防污染与多模态排错**：无续接需求的一次性 `read-only` 任务默认启用 `--ephemeral`（也可显式传 `ephemeral: true`），避免污染本机 Codex 会话历史；支持通过 `images` 参数透传 `-i` 附件本地截图用于 UI 排错。
   - **结构化子智能体可观测性**：实时追踪派生子智能体的模型、思考强度与运行状态，同步显示在按钮运行态、面板状态条及工具汇总输出中。

## 安装与挂载

### 方式一：从 npm 安装

```bash
dsh plugin --profile web add dsh-subagent-codex-cli
```

### 方式二：从 GitHub 安装

```bash
dsh plugin --profile web add github:nzyaltair/dsh-subagent-codex-cli
```

### 方式三：本地开发挂载

将下方的 `<本地仓库路径>` 替换为本地仓库的绝对路径。

在你的 DSH profile（如 `desktop` 或 `web`）目录安装本地路径：

```powershell
# Web profile
dsh plugin --profile web add "<本地仓库路径>"
```

或者在 **DSH 桌面端** (`~/.dsh/profiles/desktop/package.json`) 中像其他本地插件一样挂载：
- `dependencies` 增加：`"dsh-subagent-codex-cli": "link:<本地仓库路径>"`
- `dsh.profile.bundles` 增加：`"dsh-subagent-codex-cli"`
- 在 `~/.dsh/profiles/desktop` 运行 `pnpm install`（或通过桌面端插件管理添加），**完全重启 DSH 桌面端**即可生效。

## 验证与测试

```bash
npm run verify
```

## 环境变量

- `DSH_CODEX_BIN`：可选，手动指定本地 `codex` / `codex.exe` 绝对路径。
- `CODEX_HOME`：可选，覆盖默认 `~/.codex` 目录用于读取 `models_cache.json` 与只读 `config.toml`。
- `DSH_HOME`：可选，覆盖默认 `~/.dsh` 状态目录（默认状态保存在 `~/.dsh/codex-subagent/state.json`）。
