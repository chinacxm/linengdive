# linengdive

对标 **ChatGPT Skydive** 与 **Freefall** 的 **Antigravity 双脑混合桌面实时操控软件**（macOS 首发，Swift 6 + TypeScript + MCP App）。

> 完整图文使用说明见 [HELP.md](./HELP.md)，或启动 `linengdive.app` 后点击菜单栏 `LD → 使用帮助手册…`（`http://127.0.0.1:38420/help`）。

## 架构总览

- **`native/`（Swift 6 原生伴生层）**：
  - `AXTreeExtractor`：`AXUIElement` 语义树提取（L1 毫秒级定位）。
  - `ScreenCaptureService`：`ScreenCaptureKit` 截屏 + **窗口/应用级物理黑名单排除**（1Password / Keychain / Bitwarden 默认屏蔽）+ 快速帧差分哈希。
  - `InputController`：`CGEvent` 合成键鼠输入（带专属 Magic Tag，中文自动剪贴板注入）+ 只读 `CGEventTap` 物理鼠标位移/双击 `Esc` 急停熔断。
  - `AudioPipeline`：`AVAudioEngine` 16kHz PCM 采音 + 本地能量 VAD（静默不推流、不空转烧费）。
  - `OverlayWindowController`：全屏透明点击穿透批注层（高亮框、步骤徽章、箭头、虚拟光标）。
  - `FloatingHUDController`：顶部居中 `.nonactivatingPanel` 悬浮胶囊（状态灯、费用、展开输入框、Stop 按钮）。
  - `IPCServer`：Unix Domain Socket JSON-RPC 2.0 双向服务（`/tmp/gravity-dive.sock`）。
  - `GravityDivePoC`：Phase 0 权限与 AX 提取延迟基准工具。
- **`brain/`（TypeScript 快脑编排层）**：
  - `HybridRouter`：`L0_DIRECT`（交回 Antigravity Shell/Code/Skill）→ `L1_AX_SEMANTIC`（语义树优先）→ `L2_VISUAL_CU`（自绘应用/稀疏 AX 按需视觉兜底）。
  - `SafetyGuard`：敏感 App 黑名单、日预算熔断、`ax_only` 纯隐私模式、中英文高危动词确认门禁。
  - `CostTracker`：按层级统计 Token 与预估费用。
  - `FrameDiffDetector`：帧哈希差分防空转。
  - `GeminiClient`：BYOK Google Gemini REST（L1/L2）与 Live API（`BidiGenerateContent` + Context Window Compression + Session Resumption）适配器。
  - `SkillRecorder`：动作录制编译为参数化 Skill JSON 与 `SKILL.md`。
  - `TraceStore`：本地 JSONL 审计轨迹。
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

# 4. 启动桌面 HUD + Overlay + IPC 服务
./native/.build/debug/GravityDiveApp

# 5. （可选）安装为 Antigravity Global Plugin
# 提醒：安装前请先审阅 scripts/install-plugin.sh 与 plugin/hooks.json
bash scripts/install-plugin.sh
```

## 环境变量

- `GEMINI_API_KEY`：BYOK Google AI Studio API Key（用于 L1 LLM 回退、L2 视觉精定位与 Live 语音）。
- `GRAVITY_DIVE_SOCKET`：IPC Unix Socket 路径（默认 `/tmp/gravity-dive.sock`）。
- `GRAVITY_DIVE_DATA_DIR`：本地配置、轨迹与 Skill 存储目录（默认 `~/.gravity-dive`）。

## macOS 系统权限

首次运行 `GravityDiveApp` 或 `GravityDivePoC` 需在「系统设置 → 隐私与安全性」中按需勾选：
1. **辅助功能（Accessibility）**：用于 `AXUIElement` 语义树读取、`CGEvent` 键鼠合成与 `CGEventTap` 物理急停。
2. **屏幕录制（Screen Recording）**：用于 `ScreenCaptureKit` 按需抓帧与敏感窗口排除。
3. **麦克风（Microphone）**：用于 Live 语音交互。
