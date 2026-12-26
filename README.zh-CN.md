[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/chinacxm/linengdive/blob/main/LICENSE)
[![CI](https://github.com/chinacxm/linengdive/actions/workflows/ci.yml/badge.svg)](https://github.com/chinacxm/linengdive/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chinacxm/linengdive?label=release&color=1d4ed8)](https://github.com/chinacxm/linengdive/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-brightgreen.svg)](#cross-platform-support-matrix)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.6.0-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Swift](https://img.shields.io/badge/Swift-6.0%2B-F05138.svg?logo=swift&logoColor=white)](https://www.swift.org/)

# linengdive

[English](./README.md) | **简体中文**

**linengdive**（`v0.9.0`）是一款开源、跨平台（**macOS / Windows / Linux**）的**双脑混合桌面实时操控与屏幕教学智能体**，面向 Google Antigravity、Claude Code、Codex 与 Cursor 等多宿主 AI 生态设计。

linengdive 采用**原生 OS 伴生层 + 本地 TypeScript 快脑编排层**分离架构：`<1ms` 零大模型极速指令快道、`#1..#N` 无障碍元素编号对齐（`AXUIElement` / `UI Automation` / `AT-SPI2`）、NDJSON 行级流式边生成边执行派发、`background` 后台免抢鼠标操控、三平台端侧离线语音听写、确定性 + 语义双重安全门禁与受控键鼠合成均在本地毫秒级闭环，仅在需要工程代码/终端操作时交回主智能体（`L0_DIRECT`），大幅降低 Token 消耗与响应延迟。

linengdive 保持**模型提供方中立（Provider-Agnostic）**，同时支持 **原生 Anthropic Claude API**、**Google Gemini API**、**OpenAI 兼容接口（含本地 Ollama）**，以及免额外 API 费用的 **Claude / Codex / Gemini / Antigravity 会员 CLI 常驻流式直连**。

> **`v0.9.0` 核心升级**：**无模型 AX `ref` 原语**（`linengdive snapshot --json` / `act --ref` 与 MCP `desktop_snapshot_refs` / `desktop_act_ref`，零 LLM / 零截图）· **一键 `offlinePrivateMode` 离线隐私预设**（强制 `ax_only`、关闭屏幕记忆、阻止云端实时语音外发）· **`dist/brain/` 预编译构建**（`npm run build:brain`，移除 `--experimental-strip-types` 依赖）· **Windows / Linux 发行包内嵌便携 Node.js 22 LTS 运行时** · **全双工语音断网重连上限保护**（最多 6 次 / 3 分钟，字幕条实时提示）。
>
> ## 一句话让 AI 自动安装启动
>
> 直接复制给 **Antigravity**、**Codex** 或 **Claude Code**，自动完成安装、体检、MCP 接入与零额度本地预览验证：
>
> ```text
> 帮我安装并启动 https://github.com/chinacxm/linengdive（下载最新发行包或执行 npm run build:brain），运行 `node scripts/cli.mjs doctor --json`，为当前宿主接入 MCP（`node scripts/cli.mjs connect <antigravity|claude-code|codex|cursor>`），先用 `demo` 模式或 `node scripts/cli.mjs snapshot --json` 验证零 Key 本地预览，完成后回复“启动已确认”。
> ```
>
> **零 Key / 零额度先跑通本地预览**：无需提前登录付费账号或配置云端 API Key，可先用 `linengdive snapshot --json`、**`offlinePrivateMode` 一键离线隐私模式** 或 **`demo` + `dry-run` 演练** 验证整条链路（0 额度消耗、0 误点击风险）。
>
> > **基准与截图透明说明**：`1000 / 1000` 离线 Arena（`npm run arena`）运行的是 12 项确定性**模拟/夹具**回归场景，**不代表真实 OSWorld 云端任务成功率**；下方截图为本仓库真实本地界面渲染图。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/linengdive-demo.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/linengdive-demo.svg" />
    <img src="./docs/assets/linengdive-demo.svg" alt="linengdive 交互式架构与四道安全门禁闭环演示" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/admin-console.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/admin-console.png" />
    <img src="./docs/assets/admin-console.png" alt="linengdive Obsidian Telemetry 本地后台配置中心" width="100%" />
  </picture>
</p>

<p align="center">
  <sub><em>linengdive 本地双语后台配置中心（2×2 Bento 网格：会员订阅矩阵、五模式沙盒与 &lt;1ms 极速快道、安全门禁与一键全离线隐私模式、分阶段耗时瀑布；内置暗色 / 亮色一键切换）。</em></sub>
</p>

## 界面预览 (Interface preview)

| 运行时界面（悬浮 HUD · 物理 Confirm 卡 · IDE 侧边栏 MCP） | 交互式帮助手册与 4 步引导（`/help`） |
| :---: | :---: |
| <img src="./docs/assets/runtime-surfaces.png" alt="linengdive 悬浮胶囊 HUD、原生物理 Confirm 确认卡与 IDE 侧边栏 MCP Dashboard" width="100%" /> | <img src="./docs/assets/help-onboarding.png" alt="linengdive 交互式帮助手册与 4 步快速引导" width="100%" /> |
| *`Control + Space` 悬浮胶囊 HUD、带 `AI SafetyDecider` 的原生物理 `Confirm` 确认卡，以及 Antigravity IDE 侧边栏 MCP 面板。* | *中英文 4 步跨平台引导、五种模式对比、`<1ms` 极速口令速查表与 CLI 诊断命令。* |

```mermaid
flowchart LR
  subgraph Hosts["AI Hosts & User Surfaces"]
    H1["Antigravity / Claude Code / Codex / Cursor (MCP)"]
    H2["Floating HUD + Overlay + Offline Dictation"]
    H3["Local Bilingual Admin Console (127.0.0.1:38420)"]
  end

  subgraph Brain["Fast Brain Orchestrator (TypeScript / Node.js 22+)"]
    B0["Instant Fast-Path (<1ms Zero-LLM)"]
    B1["HybridRouter (L0 Direct -> L1 #1..#N AX -> L2 SoM Visual)"]
    B2["LinengDiveEngine (5 Modes + Self-Healing + Envelope Fence)"]
    B3["SafetyGuard + AI SafetyDecider + CostTracker + Replay"]
    B4["UnifiedModelProvider + PersistentCLISession"]
  end

  subgraph Models["Model Providers"]
    M1["Anthropic Claude API / claude CLI (stream-json)"]
    M2["Gemini API / gemini CLI (ACP) / Live Voice"]
    M3["Codex CLI / AGY CLI (stream-json)"]
    M4["OpenAI-Compatible / Local Ollama / Offline Demo"]
  end

  subgraph Native["Cross-Platform Native Layer"]
    N1["macOS: Swift 6 + AXPress + SFSpeechRecognizer + 0700 Socket"]
    N2["Windows: Warm STA PowerShell + UIA Patterns + System.Speech + DPAPI"]
    N3["Linux: X11/Wayland + AT-SPI2 doAction + xdotool/ydotool + zenity"]
  end

  H1 --> B2
  H2 --> B2
  H3 --> B2
  B2 --> B0
  B2 --> B1
  B2 --> B3
  B2 --> B4
  B4 --> M1
  B4 --> M2
  B4 --> M3
  B4 --> M4
  B2 --> N1
  B2 --> N2
  B2 --> N3
```

---

## 核心特性 (Key features)

* **三系统原生桌面控制**：统一 `NativeAdapter` 抽象层，原生支持 **macOS 14+**（Swift 6 伴生 App）、**Windows 10/11**（常驻热启动 PowerShell STA Worker + .NET UI Automation + Win32，零额外依赖）与 **Linux X11 / Wayland**（`xdotool` / `ydotool` / `wtype` + AT-SPI2）。
* **四速混合路由（`Instant → L0 → L1 (#1..#N) → L2`）**：滚动、标签页/前进后退快捷键与打开应用等高频确定性意图走 **`<1ms` 零大模型极速快道**（`instant.ts`，0 Token）；代码/终端任务直交主智能体（`L0_DIRECT`）；常规桌面 UI 走 `#1..#N` 无障碍编号元素表确定性对齐（`L1_AX_SEMANTIC`，彻底消除大模型坐标幻觉）；仅对自绘/稀疏窗口按需升级 Set-of-Marks 视觉识图与多步自愈（`L2_VISUAL_CU`）。
* **全模型矩阵与零冷启常驻会话**：支持原生 **Anthropic Claude API**（`claude-haiku-4-5` / `claude-sonnet-4-6` / `claude-opus-4-6`）、**Google Gemini API**、**OpenAI 兼容 / Ollama**，以及 **Claude / AGY `stream-json` 常驻子进程**、**Gemini ACP**、**Codex CLI** 会员免 Key 直连，内置分模型精确费率计量。
* **五种核心工作模式（含后台免抢鼠标 `background` 模式）**：内置 **演练（`dry-run` 零点击预览）**、**指导（`guide` 透明穿透高亮教学）**、**后台（`background` 直接通过 `AXPress` / UIA `InvokePattern` / AT-SPI2 `doAction` 操作控件，全程不移动物理鼠标）**、**执行（`act` 真实键鼠操控）** 与 **AGY 转交（`antigravity`）**。
* **纵深安全与防误点体系**：
  * 高危动词（删除/发送/发布/支付/密码）强制弹出**原生桌面物理 `Confirm` 确认卡**（拒绝合成事件与外部 MCP 自动批准），并可选开启**二次纯文本 AI 语义安审器（`SafetyDecider`：`off | ollama | provider`）**（仅可升级拦截，绝不降级放行）。
  * 每次真实点击前执行 **300ms `Calm` 指针静止守卫**（物理位移 ≥ 3px 立即取消）。
  * **`ObservationEnvelope` 坐标围栏**：模型思考期间若前台应用切换，立即中止防止错窗点击。
  * **10ms 级硬件急停**：物理晃动鼠标（>15px）、连按两次 `Esc` 或点击 `Stop` 瞬间熔断，并自动 `releaseHeldInputs()` 释放卡住的修饰键与鼠标键。
* **系统级隐私保护与多槽位凭据隔离**：抓屏物理黑名单默认屏蔽密码管理器与自身 HUD；密码输入框禁止读取或改写；`Per-App Notes` 自动拦截 API Key/Token/密码泄露；各模型提供方密钥（`gemini` / `anthropic` / `openai_compat`）按独立槽位加密存于 **macOS Keychain / Windows DPAPI / Linux Secret Service**。
* **双模态语音（端侧零 Key 离线听写 + Live 全双工语音）与录制 Skill 复放**：原生调用 macOS `SFSpeechRecognizer` 端侧离线引擎与 Windows `.NET System.Speech`（0 MB 额外下载、无需云端 API Key、音频不出本机），同时支持 macOS 16kHz VAD / 24kHz 全双工 Live 语音及参数化 Skill 确定性回放。
* **单命令体检、耗时瀑布回放与多宿主接入**：提供 `linengdive doctor --json` 环境诊断、`linengdive replay` 分阶段耗时瀑布分析与 `linengdive connect <antigravity|claude-code|codex|cursor>` 无损 MCP 接入，零第三方运行时依赖。

---

## 五种执行模式与 `<1ms` 极速指令快道 (Execution modes & Instant Fast-Path)

可在 `Control + Space` 悬浮胶囊 HUD、本地后台（`http://127.0.0.1:38420`）或 MCP 工具 `desktop_execute_goal` 中随时切换工作模式：

| 模式 | 执行机制 | 是否移动物理鼠标 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **`dry-run`（演练）** | 规划 `#1..#N` / 视觉坐标并在屏幕上绘制琥珀色高亮框（`#F59E0B`）预览 | **否**（零变更） | 初次上手、高风险流程零点击预演 |
| **`guide`（指导）** | 在透明点击穿透层绘制高亮框（`#8B5CF6`）与步骤徽章引导用户点击 | **否**（纯教学） | 陌生软件交互式实时引导与教学 |
| **`background`（后台）** | 直接调用系统无障碍动作（`AXPress` / UIA `InvokePattern` & `ValuePattern` / AT-SPI2 `doAction`）；无 AX 模式时 **Fail-Closed 拦截** | **否**（免抢鼠标） | 边写代码/浏览网页边让智能体在后台点按钮、填表 |
| **`act`（执行）** | `#1..#N` 编号坐标吸附 + L2 视觉自愈 + `300ms Calm` 守卫 + 原生物理 `Confirm` 确认卡 | **是** | 含自绘画布（Canvas/WebGL）应用在内的全功能桌面操控 |
| **`antigravity`（主脑）** | 将终端命令、Git、编译与多文件改代码任务直交宿主智能体（`L0_DIRECT`） | 宿主原生工具 | 工程研发任务，避免浪费桌面 UI 或截图 Token |

### 内置 `<1ms` 零大模型极速指令清单 (`brain/src/instant.ts`)

常见单步导航指令无需请求大模型即可在 `<1ms` 本地完成匹配（`0` Token、`0` 网络耗时），且仍完整经过 `SafetyGuard`、`SafetyDecider`、`ObservationEnvelope` 与 `TraceStore` 审计：

| 意图类别 | 支持的中英文口令示例 | 合成原生动作 |
| :--- | :--- | :--- |
| **视口滚动** | `向下滚动` / `向上滚动` / `向左滚动` / `向右滚动` · `scroll down` / `scroll up` / `scroll left` / `scroll right` | `scroll(deltaY, deltaX)` |
| **标签页切换** | `下一个标签页` / `上一个标签页` / `新建标签页` · `next tab` / `previous tab` / `new tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` / `⌘T`（Win/Linux 为 `Ctrl+T`） |
| **历史与刷新** | `后退` / `前进` / `刷新` · `go back` / `go forward` / `refresh` | `⌘[` / `⌘]` / `⌘R`（Win/Linux 为 `Alt+Left` / `Alt+Right` / `Ctrl+R`） |
| **安全启动应用** | `打开 日历` / `启动 备忘录` · `open Safari` / `launch Calculator` *(自动拒绝复合长句、URL、路径、参数标志与 Shell 元字符)* | `openApp(appName)`（`NSWorkspace` / `Start-Process` / `gtk-launch`） |

---

## <a id="cross-platform-support-matrix"></a>跨平台支持矩阵 (Cross-platform support matrix)

| 操作系统 | 原生执行后端 | 无障碍树 & `background` 免抢鼠标 | 语音能力（端侧离线 + Live） | 隐私截屏 & 安全防误点门禁 | 凭据加密存储 | 发行包 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **macOS 14+ (arm64)** | `native/` Swift 6 App + `0700` Unix Socket + `flock` 单写者锁 | `AXUIElement` + `AXPress` / `kAXValueAttribute`（屏蔽 `AXSecureTextField`） | **端侧零 Key 离线听写** (`SFSpeechRecognizer`) + **16k/24k 全双工 Live** | `ScreenCaptureKit`（物理剔除黑名单与自身 HUD）+ SwiftUI `Confirm` + `300ms Calm` | **macOS Keychain**（多槽位） | `linengdive-0.9.0-arm64.dmg` |
| **Windows 10 / 11 (x64)** | `WindowsNativeAdapter`（常驻 PowerShell STA 热进程 + Win32 `User32`） | **UI Automation** + `InvokePattern` / `TogglePattern` / `ValuePattern`（屏蔽 `IsPassword`） | **端侧零 Key 离线听写** (`.NET System.Speech`) | `.NET System.Drawing` + 黑名单 + 置顶 **WinForms `Confirm`** + `GetCursorPos` 300ms Calm | **Windows DPAPI** (`ProtectedData` 多槽位) | `linengdive-0.9.0-win-x64.zip` |
| **Linux (X11 / Wayland)** | `LinuxNativeAdapter`（`xdotool` / `ydotool` / `wtype` + `wl-copy` / `xclip` 中文剪贴板） | **AT-SPI2** (`pyatspi` `queryAction` / `EditableText`，屏蔽 `password text`) + `xprop` | **端侧离线听写**（仅限 loopback `whisper.cpp` / `whisper-cli`） | `grim` / `scrot` / `maim` + 黑名单 + **`zenity` / `kdialog` 确认框**（Fail-Closed）+ X11 300ms Calm | **Linux Secret Service** (`secret-tool` / `0600`) | `linengdive-0.9.0-linux-x64.tar.gz` |

### 可选扩展：`AndroidADBAdapter`（USB / 无线 ADB）

`linengdive` 同时内置一个**独立可选、免装 APK 的 `AndroidADBAdapter`**（`brain/src/adapters/android-adapter.ts`），复用同一套 `NativeAdapter` 接口，无需在主仓库引入 Rust / Kotlin 依赖。

```bash
# 发现已连接的 USB、无线 ADB 或模拟器设备
node scripts/cli.mjs android devices --json
```

```ts
import { AndroidADBAdapter, DEFAULT_CONFIG, LinengDiveEngine } from './dist/brain/index.js';

const adapter = new AndroidADBAdapter({}, { serial: 'emulator-5554' });
const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, provider: 'demo' }, adapter);

// 与桌面端复用同一套无模型 AX ref 快照与受控动作引擎
const snap = await engine.snapshotRefs();
await engine.actOnRef({ ref: 1, action: 'click', expectedBundleId: 'com.android.settings' });
```

- **安全边界**：全程使用 `execFile` 参数数组（无 Shell 字符串拼接），`openApp` 严格校验包名正则，自动剥离 `uiautomator` 中 `password="true"` 节点文本；命中 `ANDROID_DEFAULT_BLACKLIST`（1Password、Bitwarden、KeePass、LastPass、Google Wallet）时阻断 `getContext` / `captureFrame`；未注入交互确认回调时 `requestConfirm()` 默认返回 `false`（Fail-Closed）。
- **当前限制**：`typeText` 经由 `adb shell input text` 仅支持可打印 ASCII（中文/非 ASCII 需接入 ADBKeyboard 等 IME 桥接）；目前通过离线 Mock 命令完成单元测试验证。

---

## 模型提供方与路由 (Model providers & routing)

| Provider ID | 类型 | 鉴权方式 | 默认 L1 (`#1..#N` AX) | 默认 L2 (SoM 视觉) | 协议与加速特性 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`anthropic`** | 原生 API | `ANTHROPIC_API_KEY` / 系统密钥库 (`sk-ant-...`) | `claude-haiku-4-5` | `claude-sonnet-4-6`（支持 `claude-opus-4-6`） | `POST /v1/messages` (`anthropic-version: 2023-06-01`)，原生 Base64 JPEG 视觉块，支持自定义代理 Base URL |
| **`claude_cli`** | 会员 CLI | 本机已登录 `claude` CLI | 自动透传配置的 `claude-*` / 别名 | 自动透传配置的 `claude-*` / 别名 | `PersistentCLISession` 常驻 `stream-json` 零冷启（失败自动回退 `claude -p`），探测 `claude-agent-acp` |
| **`agy_cli`** | 会员 CLI | 本机已登录 `agy` CLI | 账号默认模型 | 账号默认模型 | `PersistentCLISession` 常驻 `stream-json` 零冷启（失败自动回退 `agy -p`） |
| **`gemini_cli`** | 会员 CLI | 本机已登录 `gemini` CLI | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | `--skip-trust` + 内置 `--acp` 探测 |
| **`codex_cli`** | 会员 CLI | 本机已登录 `codex` CLI | 账号默认模型 | 账号默认模型（`-i` 传图） | `codex exec --skip-git-repo-check -c model_reasoning_effort=low -o` + `codex-acp` 探测 |
| **`gemini`** | 原生 API | `GEMINI_API_KEY` / 系统密钥库 | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | Google AI Studio REST + WebSocket Live 全双工语音 |
| **`openai_compat`** | 兼容 API / 本地 | `OPENAI_COMPAT_API_KEY` / 系统密钥库（本机 Ollama 免 Key） | 自定义 | 自定义 | `/chat/completions`（兼容 OpenAI / OpenRouter / DeepSeek / Ollama） |
| **`demo`** | 离线演练 | 无需密钥与网络 | 本地规则 | 本地规则 | 零风险 HUD 与透明批注演练 |

---

## 快速开始 (Quick start)

### 一键 SHA-256 验签安装（推荐）

```bash
# macOS (Apple Silicon) 与 Linux（自动核对 SHA256SUMS 并自动解除 macOS 首次隔离标记）
curl -fsSL https://raw.githubusercontent.com/chinacxm/linengdive/main/scripts/install.sh | bash
```

```powershell
# Windows 10 / 11（自动核对 SHA256SUMS 并创建开始菜单快捷方式）
irm https://raw.githubusercontent.com/chinacxm/linengdive/main/scripts/install.ps1 | iex
```

所有预编译发行包与校验文件均可在 [GitHub Releases](https://github.com/chinacxm/linengdive/releases/latest) 获取（运行前需要 **Node.js >= 22.6.0**）。

### macOS (All-in-one DMG)

1. 从 [Releases](https://github.com/chinacxm/linengdive/releases/latest) 下载 `linengdive-0.9.0-arm64.dmg`，挂载后将 `linengdive.app` 拖入 `/Applications` 并双击启动。
2. 首次启动会自动弹出 **4 步中英文引导向导**，并在后台拉起本地配置中心 `http://127.0.0.1:38420`。
3. 在「系统设置 → 隐私与安全性」按需勾选 **辅助功能（Accessibility）**、**屏幕录制（Screen Recording）**，以及可选的 **麦克风 / 语音识别（Speech Recognition）**（用于端侧零 Key 离线听写与 Live 语音），重启一次生效；任意界面按 `Control + Space` 唤起悬浮胶囊 HUD。

### Windows 10 / 11 (Portable ZIP)

```powershell
# 1. 下载并解压 linengdive-0.9.0-win-x64.zip 后进入目录
# 2. 双击 linengdive.bat，或在 PowerShell 中运行：
.\start-linengdive.ps1

# 或先进行环境体检：
.\start-linengdive.ps1 -Doctor
```

启动后自动拉起常驻 Windows UI Automation 热进程并打开本地后台 `http://127.0.0.1:38420`，无需安装任何第三方依赖。

### Linux X11 / Wayland (Portable Tarball)

```console
tar -xzf linengdive-0.9.0-linux-x64.tar.gz
cd linengdive-0.9.0-linux-x64

# 首次安装推荐的桌面自动化与加密库（apt / dnf / pacman 自动识别）
./install-linux-deps.sh

# 启动守护进程并打开本地后台配置中心
./linengdive.sh
```

> Wayland 会话推荐安装 `ydotool`、`wtype`、`wl-clipboard` (`wl-copy`) 与 `grim`；X11 会话推荐安装 `xdotool`、`x11-utils` (`xprop`)、`xclip`、`scrot`、`zenity`、`libnotify-bin`、`libsecret-tools` 与 `python3-pyatspi`。

### 源码构建与开发 (From source)

```console
git clone https://github.com/chinacxm/linengdive.git
cd linengdive
npm ci

# 1. 静态类型检查 + 全套自动化单测（46 项快脑 + 2 项安全 Hook）与插件清单校验
npm run typecheck
npm test
npm run check:plugin

# 2. （macOS）编译 Swift 6 原生包并运行 7 项 Swift Testing 原生单测
npm run build:native:debug
npm run test:native

# 3. 启动本地快脑并自动打开 http://127.0.0.1:38420
npm start

# 4. 生成三端发行安装包（dist/ 下输出 .dmg / .zip / .tar.gz 及 SHA256SUMS）
npm run package:all      # macOS 上一次生成三端包
npm run package:windows  # 仅生成 Windows ZIP
npm run package:linux    # 仅生成 Linux tar.gz
```

### CLI 环境体检、耗时瀑布回放与多宿主接入

将 `linengdive` 无损接入主流 AI 客户端（仅增删 `linengdive` 条目，完整保留您原有的其他 MCP 服务器配置），或使用 `replay` 回放分阶段耗时瀑布表：

```console
# 1. 环境体检（输出运行时、原生后端、Socket 0700、密钥库、CLI 能力与已连接宿主）
npm run doctor
npm run doctor -- --json

# 2. 分阶段耗时瀑布回放（展示每一步 Obs / Plan / Safe / Act / Total 耗时与 p50/p95 统计）
npm run replay -- --limit 20
node scripts/cli.mjs replay --session gd_a1b2c3d4 --json

# 3. 一键接入或卸载宿主（支持 --dry-run 预览即将写入的配置文件与内容）
node scripts/cli.mjs connect antigravity --dry-run
node scripts/cli.mjs connect antigravity
node scripts/cli.mjs connect claude-code
node scripts/cli.mjs connect codex
node scripts/cli.mjs connect cursor
node scripts/cli.mjs disconnect claude-code
```

---

## 安全与隐私架构 (Security & privacy architecture)

linengdive 默认遵循 **Fail-Closed（故障关闭）** 与最小暴露原则：

1. **进程与 IPC 隔离**：macOS 原生守护进程通过 `DesktopClaim`（`/tmp/linengdive-<uid>.lock` POSIX `flock`）确保单写者独占操控权；Unix Domain Socket 绑定后强制收紧权限为 `0700`（属主独占）。
2. **输入与语义安全四道门禁**：
   * `PreToolUse` Hook（[pre-tool-safety.mjs](./plugin/scripts/pre-tool-safety.mjs)）与本地确定性 `SafetyGuard` 拦截删除/发送/发布/支付/凭据类高危动作，弹出原生桌面物理 `Confirm` 确认卡。
   * 可插拔二次纯文本 AI 语义安审器 **`SafetyDecider`**（`off | ollama | provider`，零屏幕像素）对动作意图做语义审查，**仅允许将 `allow` 升级为 `ask`/`deny`，绝不降级放行确定性高危拦截**。
   * `ObservationEnvelope` 围栏复核前台应用 `bundleId`，思考期间切窗自动 `aborted (stale_envelope_app_changed)`；`background` 模式遇无 AX 动作控件时严格 Fail-Closed，绝不偷移物理鼠标。
   * 点击前执行 `300ms Calm` 指针漂移守卫（位移 ≥ 3px 立即取消并礼让人类操作）；急停自动触发 `releaseHeldInputs()`。
3. **隐私截屏与密码隔离**：抓屏强制剔除密码管理器（1Password / Keychain / KeePassXC / Bitwarden / Seahorse）与自身 HUD/Overlay；密码框（`AXSecureTextField` / `IsPassword` / `password text`）在底层禁止读取或改写；可一键切入 `ax_only` 零像素出网模式。
4. **本地 Web 后台防护**：仅监听 `127.0.0.1`，强制校验 `Host`/`Origin` 白名单、每次启动随机生成 `X-Linengdive-Token` CSRF 头、CSP 响应头与前端严格 HTML 转义（`esc()`）。
5. **多槽位凭据隔离与笔记脱敏**：各模型提供方 API Key（`gemini` / `anthropic` / `openai_compat`）按独立槽位加密写入系统凭据库（macOS Keychain / Windows DPAPI / Linux Secret Service），不以明文落盘；`Per-App Notes` 自动拒绝包含 `sk-`、`AIza`、`ghp_`、`Bearer`、私钥块及中英文密码赋值的笔记（返回 HTTP `400`）。

---

## 技术参考 (Technical reference)

### MCP 工具清单 (`plugin/mcp-server/src/server.ts`)

| Tool Name | 可见性 | 功能说明 |
| :--- | :--- | :--- |
| `desktop_get_context` | Agent | 获取当前前台应用名、`bundleId`、窗口标题及压缩后的无障碍控件树 |
| `desktop_execute_goal` | Agent | 在本地快脑内执行多步桌面 UI 目标（`act` / `background` / `guide` / `dry-run`，支持 `#1..#N` 坐标吸附与 `L1 → L2` 视觉自愈） |
| `desktop_annotate_guide` | Agent | 在屏幕上绘制点击穿透高亮框与步骤徽章（不触发真实点击） |
| `desktop_list_skills` | Agent | 列出本地已编译的参数化桌面 Skill 流程 |
| `desktop_replay_skill` | Agent | 按 ID 或名称确定性回放已录制的桌面 Skill |
| `desktop_get_dashboard` | Agent + UI | 打开交互式 **linengdive Dashboard** MCP App（状态、费用、黑名单、审计轨迹、Skill） |
| `app_update_privacy` / `app_clear_traces` / `app_replay_skill` | App Only | 仅限 MCP App Dashboard 内部调用的隐私更新、轨迹清空与 Skill 回放工具 |

### 本地后台 REST API (`127.0.0.1:38420`)

所有写操作（`POST` / `DELETE`）均要求携带页面注入的随机请求头 `X-Linengdive-Token`：

| Method & Path | 说明 |
| :--- | :--- |
| `GET /` & `GET /help` | 双语本地后台配置中心与内置在线使用帮助手册 |
| `GET /api/state` | 获取守护进程状态、当前 OS 后端、离线语音可用性、权限体检、已装 CLI 能力、配置、费用、审计轨迹与 Skill |
| `POST /api/config` | 热更新模型提供方、L1/L2 模型、API Key（写入系统密钥库）、`safetyDecider`（`off`/`ollama`/`provider`）、语言、预算上限、隐私模式与黑名单 |
| `POST /api/test-provider` | 实测当前 Provider（Anthropic / Gemini / CLI / OpenAI 兼容 / Demo）连通性 |
| `POST /api/run` | 在线运行 `dry-run` / `guide` / `background` / `act` 单目标测试 |
| `POST /api/voice/dictate` | 调用系统端侧零 Key 离线语音听写（macOS `SFSpeechRecognizer` / Windows `System.Speech`，支持可选 `autoRun`） |
| `POST /api/voice/toggle` | 开关 Live 全双工实时语音（macOS） |
| `POST /api/notes` & `DELETE /api/notes` | 增删单应用专属记忆 `Per-App Notes`（含密钥正则拦截） |
| `POST /api/traces/clear` & `POST /api/skills/replay` | 清空审计轨迹 / 确定性回放已编译 Skill |

### 环境变量 (Environment variables)

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `LINENGDIVE_PROVIDER` | 自动探测 | 指定默认提供方（`anthropic` / `claude_cli` / `agy_cli` / `gemini_cli` / `codex_cli` / `gemini` / `openai_compat` / `demo`） |
| `ANTHROPIC_API_KEY` | — | 原生 Anthropic Claude API Key（`sk-ant-...`） |
| `GEMINI_API_KEY` | — | Google AI Studio API Key（Gemini L1/L2 与 Live 语音） |
| `OPENAI_COMPAT_API_KEY` | — | OpenAI 兼容接口（OpenAI / OpenRouter / DeepSeek）API Key |
| `LINENGDIVE_API_BASE_URL` | — | 自定义 Anthropic 代理 / OpenAI 兼容 / 本地 Ollama 地址 |
| `LINENGDIVE_ADMIN_PORT` | `38420` | 本地后台配置中心监听端口（仅绑定 `127.0.0.1`） |
| `LINENGDIVE_DATA_DIR` | `~/.linengdive` | 本地配置、审计轨迹（JSONL）、Per-App Notes 与已录制 Skill 存储目录 |
| `LINENGDIVE_SOCKET` | macOS/Linux: `/tmp/linengdive.sock`<br>Windows: `\\.\pipe\linengdive` | 本地原生 IPC 通道路径 |
| `LINENGDIVE_LANG` | `zh` | 初始界面语言（`zh` / `en`） |

---

## 性能基准测试 (Performance benchmarks)

在 Apple M4（macOS 27.3，16 GB RAM，Release 构建）上通过 `npm run bench` 实测采集的核心延迟指标（完整跨 App 压测数据见 [BENCHMARKS.md](./BENCHMARKS.md)）：

| 压测项 | 规模 | 实测结果 |
| :--- | :--- | :--- |
| **极速指令快道 (`instant.ts`)** | 本地确定性意图匹配 | **`< 0.05 ms`**，**`0` 大模型 Token** |
| **8 款真实应用 `AXUIElement` 语义树提取** | 400 次连续遍历 | 整体 **p50 = `0.28 ms`**，**p95 = `10.94 ms`**（Chrome 50 节点 p50 = `10.07 ms`） |
| **Unix Domain Socket IPC 往返** | 350 次跨进程调用 | `ping` **p50 = `0.022 ms`**；`context.get` **p50 = `2.375 ms`** |
| **混合路由 + 安全门禁 + 坐标反算** | 2,000 次连续循环 | 总耗时 **`1.45 ms`**（`1.38M ops/sec`），高危动词拦截率 **`100%`** |
| **3 步连续多步闭环编排** | 100 轮（300 步） | **p50 = `0.100 ms`**，**p95 = `0.170 ms`**，完成率 **`100%`** |
| **软件急停锁存延迟** | 10,000 次连续触发 | 均值 **`0.02 μs`**（20 纳秒） |

---

## 仓库目录结构 (Project structure)

```text
linengdive/
├── native/                     # macOS Swift 6 原生伴生层（AX / AXPress / SCK / LocalSpeech / HUD / ConfirmCard / IPC / 7 项单测）
├── brain/
│   ├── src/
│   │   ├── adapters/           # WindowsNativeAdapter (常驻 STA + UIA + Speech) & LinuxNativeAdapter (X11/Wayland + AT-SPI2)
│   │   ├── platform-adapter.ts # 跨平台统一适配工厂 (darwin / win32 / linux)
│   │   ├── engine.ts           # 双脑快脑编排（5 模式、#1..#N 坐标吸附、多步自愈、Envelope 围栏与分阶段计时）
│   │   ├── instant.ts          # <1ms 零大模型极速指令快道（滚动 / 标签页 / 历史导航 / 打开应用）
│   │   ├── router.ts           # L0/L1/L2 混合路由器与 #1..#N 无障碍元素编号表构建/解析器
│   │   ├── safety-guard.ts     # 确定性高危动词、黑名单、隐私模式与每日预算熔断门禁
│   │   ├── safety-decider.ts   # 可插拔二次纯文本 AI 语义安审器（Ollama / Provider）
│   │   ├── replay.ts           # 分阶段耗时瀑布分析器（Obs / Plan / Safe / Act / p50 / p95）
│   │   ├── provider.ts         # Anthropic Claude API / Gemini / OpenAI-Compat / 常驻流式 CLI 引擎
│   │   ├── persistent-cli.ts   # NDJSON 常驻流式子进程会话管理器
│   │   ├── keychain.ts         # 多槽位加密凭据库 (macOS Keychain / Windows DPAPI / Linux Secret Service)
│   │   ├── admin-server.ts     # 本地安全 Web 后台 (CSRF / Host / Origin / CSP) 与双语前端
│   │   └── ...                 # cost-tracker (分模型费率) / app-notes (密钥拦截) / recorder / trace-store
│   └── test/                   # 46 项 Node.js 快脑与跨平台自动化单测
├── plugin/                     # Antigravity Global Plugin 包（MCP Server / SEP-1865 Dashboard / Hooks / 2 项 Hook 单测 / Skills）
├── scripts/                    # CLI (doctor / replay / connect / start)、三端打包脚本与实机压测工具
├── .github/workflows/ci.yml    # 3-OS CI 矩阵 (ubuntu-latest + windows-latest + macos-15)
├── README.md                   # English README
├── HELP.md                     # 完整中英文使用与技术参考手册
└── BENCHMARKS.md               # Apple M4 实机高强度跨 App 压测报告
```

---

## 文档与教程 (Documentation & tutorials)

* **英文文档 (English README)**：[README.md](./README.md)
* **完整使用与技术手册**：[HELP.md](./HELP.md)（启动后亦可在浏览器访问 `http://127.0.0.1:38420/help` 实时切换中英文）
* **实机跨 App 性能压测报告**：[BENCHMARKS.md](./BENCHMARKS.md)
* **Antigravity Skill 与路由规范**：[plugin/skills/desktop-control/SKILL.md](./plugin/skills/desktop-control/SKILL.md) · [plugin/rules/AGENTS.md](./plugin/rules/AGENTS.md)
* **安全策略、贡献指南与 AI 索引**：[SECURITY.md](./SECURITY.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [llms.txt](./llms.txt)
* **发行版本与安装包下载**：[GitHub Releases](https://github.com/chinacxm/linengdive/releases)

---

## 参与贡献 (Get involved & contributing)

欢迎通过 [GitHub Issues](https://github.com/chinacxm/linengdive/issues) 反馈缺陷、提交平台适配需求，或直接提交 Pull Request。

提交 PR 前请在本地执行完整校验确保全绿：

```console
npm run typecheck
npm test
npm run check:plugin
npm run doctor -- --json
# macOS 上同步运行 Swift 6 原生测试：
npm run test:native
```

所有 PR 均会自动触发 GitHub Actions 三平台 CI 矩阵（`ubuntu-latest`、`windows-latest`、`macos-15`）。

---

## 开源协议 (License)

本项目基于 MIT 协议开源，详见 [LICENSE](./LICENSE)。

Copyright (c) 2026 chinacxm.
