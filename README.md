# linengdive

对标 **ChatGPT Skydive**、**Freefall** 与 **DeskDive** 的 **跨平台 Antigravity 双脑混合桌面实时操控软件**（全面支持 **macOS / Windows 10 & 11 / Linux X11 & Wayland**，当前版本 **v0.5.0**）。

> 完整图文与技术手册见 [HELP.md](./HELP.md)（或 `http://127.0.0.1:38420/help`），macOS 实机跨 App 压测数据见 [BENCHMARKS.md](./BENCHMARKS.md)。

## 跨平台原生适配矩阵（v0.5.0）

| 操作系统 | 原生执行后端 | 无障碍 / 语义树 | 隐私截屏 | 高危物理确认 & 300ms Calm 守卫 | 密钥安全存储 | 发行包 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **macOS 14+** | `native/` Swift 6 App + `0700` Unix Socket + `flock` | `AXUIElement`（屏蔽 `AXSecureTextField`） | `ScreenCaptureKit`（物理剔除黑名单与自身 HUD） | 原生 SwiftUI `Confirm` 浮动卡 + `CGEventTap` 300ms Calm + `releaseHeldInputs` | **macOS Keychain** | `linengdive-0.5.0-arm64.dmg` |
| **Windows 10 / 11** | `WindowsNativeAdapter`（零额外依赖，内置 PowerShell + .NET + Win32 `User32`） | **Windows UI Automation**（屏蔽 `IsPassword`） | `.NET System.Drawing` + 隐私黑名单（`1password.exe` / `keepassxc.exe` / `bitwarden.exe`） | 原生置顶 **WinForms `Confirm` 对话框** + `GetCursorPos` 300ms Calm + 键鼠释放 | **Windows DPAPI** (`ProtectedData`) | `linengdive-0.5.0-win-x64.zip`（含 `linengdive.bat` & `start-linengdive.ps1`） |
| **Linux (X11 / Wayland)** | `LinuxNativeAdapter`（`xdotool` / `ydotool` / `wtype`） | **AT-SPI2** (`pyatspi`，屏蔽 `password text`) + `xprop` | `grim` (Wayland) / `scrot` / `maim` / `import` + 隐私黑名单（`keepassxc` / `1password` / `seahorse`） | 原生 **`zenity` / `kdialog` 确认框** + X11 300ms Calm 指针漂移取消 + `notify-send` | **Linux Secret Service** (`secret-tool` / `0600`) | `linengdive-0.5.0-linux-x64.tar.gz`（含 `linengdive.sh` / `.desktop` / 依赖脚本） |

## 架构总览

- **`native/`（Swift 6 原生伴生层）**：
  - `AXTreeExtractor`：`AXUIElement` 语义树提取（L1 毫秒级定位）。
  - `ScreenCaptureService`：`ScreenCaptureKit` 截屏 + **窗口/应用级物理黑名单排除**（1Password / Keychain / Bitwarden 默认屏蔽）+ **Fail-Closed 自身 HUD/Overlay 剔除** + 快速帧差分哈希。
  - `InputController`：`CGEvent` 合成键鼠输入（带专属 Magic Tag，中文自动剪贴板注入）+ **300ms Calm 点击前指针静止守卫** + 只读 `CGEventTap` 物理鼠标位移/双击 `Esc` 急停熔断（并自动 `releaseHeldInputs` 释放卡键）。
  - `ConfirmCardWindow`：原生系统级浮动确认卡（高危操作仅接受物理人工点击确认，防合成点击与外部 MCP 绕过）。
  - `AudioPipeline`：`AVAudioEngine` 16kHz PCM 采音 + 本地能量 VAD（静默不推流）+ **24kHz PCM 实时播报与瞬间打断**。
  - `OverlayWindowController`：全屏透明点击穿透批注层（高亮框、步骤徽章、箭头、虚拟光标）。
  - `FloatingHUDController`：顶部居中 `.nonactivatingPanel` 悬浮胶囊（自动避让 MacBook 刘海 `safeAreaInsets.top`，演练/指导/执行/AGY 切换、一键麦克风开关、费用、Stop、齿轮直达后台）。
  - `OnboardingWindowController`：4 步中英文首次启动引导向导（权限实时体检 + 会员模式引导）。
  - `IPCServer` & `DesktopClaim`：`0700` 属主独占 Unix Domain Socket JSON-RPC 2.0（`/tmp/linengdive.sock`）+ `flock` 单写者运行锁防多实例抢鼠标。
  - `LinengDiveBench` CLI：Phase 0 权限与 AX 提取延迟基准工具（`npm run poc`）。
- **`brain/`（TypeScript 快脑编排层）**：
  - `HybridRouter`：`L0_DIRECT`（交回 Antigravity Shell/Code/Skill）→ `L1_AX_SEMANTIC`（语义树优先）→ `L2_VISUAL_CU`（自绘应用/稀疏 AX 按需视觉兜底）。
  - `UnifiedModelProvider` & `PersistentCLISession`：支持 **原生 Anthropic Claude API**（`claude-haiku-4-5` / `claude-sonnet-4-6` / `claude-opus-4-6`，含 L1 AX 规划与 L2 Base64 视觉识图及自定义代理 Base URL）、**Codex / Gemini / Antigravity / Claude 会员 CLI 直连（`agy` 与 `claude` 支持 `stream-json` 常驻零冷启会话，`gemini` 支持 ACP）**、Google Gemini API、OpenAI 兼容（OpenRouter/DeepSeek/Ollama）及离线 Demo。
  - `LinengDiveEngine`：内置 **Observation Envelope 坐标围栏**（模型思考期间若前台 App 切换，立即中止执行防误点）+ 高危动作触发原生 `Confirm` 物理确认卡。
  - `AdminServer`：本地双语 Web 后台（`127.0.0.1:38420`）与在线帮助手册（`/help`），内置 `Host`/`Origin` 校验 + 随机 `X-Linengdive-Token` CSRF 防护 + **macOS Keychain 密钥托管**（`keychain.ts`）。
  - `SafetyGuard`、`CostTracker`、`FrameDiffDetector`、`GeminiLiveSession`、`AppNotesStore`（含 API Key/Token/密码正则过滤防泄露）、`SkillRecorder`、`TraceStore`。
- **`plugin/`（Antigravity Global Plugin 包）**：
  - `plugin.json`、`mcp_config.json`、`hooks.json`、`rules/AGENTS.md`、`skills/desktop-control/SKILL.md`、`sidecars/desktop-daemon/sidecar.json`。
  - `scripts/pre-tool-safety.mjs`：`PreToolUse` 确定性高危门禁 Hook。
  - `mcp-server/src/server.ts`：stdio MCP Server（含 `desktop_get_context`、`desktop_execute_goal`、`desktop_annotate_guide`、`desktop_list_skills`、`desktop_replay_skill`、`desktop_get_dashboard`）。
  - `mcp-app/dashboard.html`：SEP-1865 单文件交互式控制台（实时状态、费用、隐私黑名单、审计轨迹、Skill 列表）。

## 快速启动与验证

```bash
# 1. 运行 Phase 0 基准测试（检查 macOS 权限与 AX 提取耗时）
npm run poc

# 2. 编译 Swift 6 原生伴生 App（Debug / Release）
npm run build:native:debug
npm run build:native

# 3. 运行快脑单元测试 + 安全 Hook 测试 + 插件配置校验
npm test
npm run check:plugin

# 4. 跨平台一键启动（自动识别 macOS / Windows / Linux 并打开后台 127.0.0.1:38420）
npm start

# 5. 生成全平台发行包（macOS DMG / Windows ZIP / Linux tar.gz + SHA256SUMS）
npm run package:dmg      # macOS: dist/linengdive-0.5.0-arm64.dmg
npm run package:windows  # Windows: dist/linengdive-0.5.0-win-x64.zip
npm run package:linux    # Linux: dist/linengdive-0.5.0-linux-x64.tar.gz

# 6. 环境体检与一键接入多宿主 MCP（全平台纯 Node 实现，支持 Antigravity / Claude Code / Codex / Cursor）
npm run doctor -- --json
node scripts/cli.mjs connect antigravity --dry-run
node scripts/cli.mjs connect claude-code --dry-run
```

## 环境变量

- `ANTHROPIC_API_KEY`：BYOK 原生 Anthropic Claude API Key（默认 L1=`claude-haiku-4-5`，L2=`claude-sonnet-4-6`，支持自定义 Base URL 代理）。
- `GEMINI_API_KEY`：BYOK Google AI Studio API Key（用于 Gemini L1/L2 规划与 Live 全双工语音）。
- `LINENGDIVE_PROVIDER`：覆盖默认提供方（`anthropic` / `claude_cli` / `codex_cli` / `gemini_cli` / `agy_cli` / `gemini` / `openai_compat` / `demo`）。
- `LINENGDIVE_SOCKET`：IPC Unix Socket 路径（默认 `/tmp/linengdive.sock`，权限 `0700`）。
- `LINENGDIVE_DATA_DIR`：本地配置、轨迹与 Skill 存储目录（默认 `~/.linengdive`）。

## macOS 系统权限

首次运行 `linengdive.app` 需在「系统设置 → 隐私与安全性」中按需勾选：
1. **辅助功能（Accessibility）**：用于 `AXUIElement` 语义树读取、`CGEvent` 键鼠合成与 `CGEventTap` 物理急停。
2. **屏幕录制（Screen Recording）**：用于 `ScreenCaptureKit` 按需抓帧与敏感窗口排除。
3. **麦克风（Microphone）**：用于 Live 语音交互。
