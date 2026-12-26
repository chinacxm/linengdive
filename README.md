[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/chinacxm/linengdive/blob/main/LICENSE)
[![CI](https://github.com/chinacxm/linengdive/actions/workflows/ci.yml/badge.svg)](https://github.com/chinacxm/linengdive/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chinacxm/linengdive?label=release&color=1d4ed8)](https://github.com/chinacxm/linengdive/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-brightgreen.svg)](#cross-platform-support-matrix)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.6.0-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Swift](https://img.shields.io/badge/Swift-6.0%2B-F05138.svg?logo=swift&logoColor=white)](https://www.swift.org/)

# linengdive

**English** | [简体中文](./README.zh-CN.md)

**linengdive** (`v0.9.0`) is an open-source, cross-platform (**macOS / Windows / Linux**) dual-brain real-time desktop control and screen coaching agent built for Google Antigravity, Claude Code, Codex, Cursor, and MCP-compatible AI ecosystems.

linengdive separates its architecture into a **Native OS Companion Layer** and a **Local TypeScript Fast Brain**: `<1ms` deterministic instant commands, numbered `#1..#N` accessibility element grounding (`AXUIElement` / `UI Automation` / `AT-SPI2`), line-by-line NDJSON streaming action dispatch, zero-cursor-takeover `background` execution, on-device offline speech dictation across all 3 OSes, deterministic + semantic safety gates, and guarded input synthesis execute locally in milliseconds — handing code and shell engineering tasks back to the host agent (`L0_DIRECT`) so main context stays lean and latency minimal.

linengdive is **provider-agnostic**, supporting the **native Anthropic Claude Messages API**, **Google Gemini API**, **OpenAI-compatible endpoints (including local Ollama)**, and zero-extra-API-key **warm streaming subscription CLIs** (`claude`, `agy`, `gemini`, `codex`).

> **What's New in `v0.9.0`**: **Model-Free AX Ref Primitives** (`linengdive snapshot --json` / `act --ref` + MCP `desktop_snapshot_refs` / `desktop_act_ref`, zero LLM / zero screenshot) · **One-Click `offlinePrivateMode` Preset** (locks `ax_only`, disables `ScreenMemory`, blocks cloud Live voice) · **Prebuilt `dist/brain/` ESM Pipeline** (`npm run build:brain`, removes `--experimental-strip-types` runtime requirement) · **Portable Node.js 22 LTS Runtime** embedded in Windows/Linux release bundles · **Bounded Live Voice Reconnect** (max 6 attempts / 3 min window with caption status).
>
> ## One-Sentence Setup with Your AI Agent
>
> Paste this into **Antigravity**, **Codex**, or **Claude Code** to install, run diagnostics, connect MCP, and verify zero-quota local preview automatically:
>
> ```text
> Set up https://github.com/chinacxm/linengdive (install the latest release or run npm run build:brain), run `node scripts/cli.mjs doctor --json`, connect MCP for my current host (`node scripts/cli.mjs connect <antigravity|claude-code|codex|cursor>`), test zero-key local preview with `demo` mode or `node scripts/cli.mjs snapshot --json`, and reply "Startup confirmed".
> ```
>
> **Zero-Key / Zero-Quota Local Preview First:** You do **not** need any paid API key or cloud sign-in to verify `linengdive`. Run `linengdive snapshot --json`, enable **`offlinePrivateMode`**, or pick **`demo` + `dry-run`** in the Admin Console first — zero cloud tokens consumed and zero unintended clicks.
>
> > **Benchmark & Screenshot Transparency:** The `1000 / 1000` Offline Arena (`npm run arena`) runs 12 deterministic **simulated/mock** scenarios to prevent regressions; it does **not** claim live OSWorld cloud success rates. Screenshots below show the real local UI surfaces rendered from this repository.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/linengdive-demo.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/linengdive-demo.svg" />
    <img src="./docs/assets/linengdive-demo.svg" alt="linengdive Interactive Architecture & Safety Loop Overview" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/admin-console.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/admin-console.png" />
    <img src="./docs/assets/admin-console.png" alt="linengdive Obsidian Telemetry Admin Console" width="100%" />
  </picture>
</p>

<p align="center">
  <sub><em>linengdive Local Bilingual Admin Console — 2×2 Bento grid featuring Subscription CLIs, 5-Mode Sandbox &amp; &lt;1ms Instant Path, Safety Gates, Offline Private Mode &amp; Blacklist, and Phase Waterfall Telemetry (Dark / Light toggle included).</em></sub>
</p>

## Interface preview

| Runtime Surfaces (Floating HUD · Confirm Card · IDE MCP Pane) | Interactive Help Manual &amp; 4-Step Onboarding (`/help`) |
| :---: | :---: |
| <img src="./docs/assets/runtime-surfaces.png" alt="linengdive Floating HUD, Physical Confirm Card, and IDE Side-Pane MCP Dashboard" width="100%" /> | <img src="./docs/assets/help-onboarding.png" alt="linengdive Interactive Help Manual and 4-Step Onboarding" width="100%" /> |
| *`Control + Space` Floating Capsule HUD, native Physical `Confirm` card with `AI SafetyDecider`, and Antigravity IDE side-pane MCP Dashboard.* | *Bilingual 4-step cross-platform quickstart, 5-mode visual comparison, `<1ms` Instant Command cheat sheet, and CLI diagnostics.* |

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

## Key features

* **True 3-OS Native Desktop Control**: Unified `NativeAdapter` abstraction supporting **macOS 14+** (Swift 6 companion app), **Windows 10/11** (warm persistent PowerShell STA worker + .NET UI Automation + Win32, zero third-party runtime dependencies), and **Linux X11 / Wayland** (`xdotool` / `ydotool` / `wtype` + AT-SPI2).
* **Four-Speed Hybrid Grounding (`Instant → L0 → L1 (#1..#N) → L2`)**: Executes unambiguous scroll, tab/history navigation, and app-launch intents in **<1ms with 0 LLM tokens** (`instant.ts`); routes code/shell tasks to the host agent (`L0_DIRECT`); grounds UI controls via numbered `#1..#N` accessibility element tables (`L1_AX_SEMANTIC` — eliminating coordinate hallucination); and escalates to Set-of-Marks visual grounding with multi-step self-healing only for canvas or sparse UIs (`L2_VISUAL_CU`).
* **Multi-Provider & Warm Streaming CLI Engine**: Supports native **Anthropic Claude API** (`claude-haiku-4-5` / `claude-sonnet-4-6` / `claude-opus-4-6`), **Google Gemini API**, **OpenAI-compatible / Ollama**, plus warm persistent NDJSON sessions for **`claude` & `agy` CLIs**, **Gemini ACP**, and **Codex CLI** with model-aware cost estimation.
* **Five Execution Modes (Including Zero-Pointer-Takeover `background` Mode)**: **Dry-Run (`dry-run`)** zero-click visual preview, **Guide (`guide`)** click-through coaching overlays, **Background (`background`)** direct OS accessibility actions (`AXPress` / UIA `InvokePattern` / AT-SPI2 `doAction`) **without moving the user's physical mouse cursor**, **Act (`act`)** guarded mouse & keyboard execution, and **AGY (`antigravity`)** direct agent handoff.
* **Defense-in-Depth Safety & Anti-Misclick Guards**:
  * Destructive, send/publish, payment, and credential verbs pause on a **native physical `Confirm` dialog** (rejects synthetic clicks and external MCP auto-approval), optionally augmented by a **secondary zero-pixel AI `SafetyDecider`** (`off | ollama | provider`) that can escalate subtle semantic hazards without ever downgrading deterministic blocks.
  * Every real click runs a **300ms `Calm` pointer-drift guard** (cancels immediately if physical cursor drifts ≥ 3px).
  * **`ObservationEnvelope` active-app fence**: Aborts mutating actions (`stale_envelope_app_changed`) if the frontmost app switches while the model is thinking.
  * **~10ms hardware kill-switch**: Physical mouse movement (>15px), double `Esc`, or clicking `Stop` halts execution and calls `releaseHeldInputs()` to prevent stuck keys or mouse buttons.
* **OS-Level Privacy & Multi-Slot Encrypted Vault**: Password managers and linengdive's own HUD are excluded from capture; password fields are masked at the OS layer; `Per-App Notes` reject secrets; per-provider API keys (`gemini` / `anthropic` / `openai_compat`) are isolated in **macOS Keychain / Windows DPAPI / Linux Secret Service**.
* **Dual Voice Modes (Zero-Key On-Device Offline Dictation + Full-Duplex Live Voice) & Record-to-Skill**: Built-in offline speech dictation via macOS `SFSpeechRecognizer` (`requiresOnDeviceRecognition`) & Windows `.NET System.Speech` (0 MB extra download, 0 cloud API key, audio stays on device), plus 16kHz VAD / 24kHz full-duplex Live Voice on macOS and deterministic Record-to-Skill replay.
* **Zero-Dependency CLI (`doctor`, `replay`, `connect`)**: Built-in `linengdive doctor --json`, per-phase latency waterfall `linengdive replay`, and non-destructive `linengdive connect <antigravity|claude-code|codex|cursor>` across all three operating systems.

---

## Execution modes & `<1ms` Instant Fast-Path

Switch execution modes at any time from the `Control + Space` Floating HUD, the Admin Console (`http://127.0.0.1:38420`), or the `desktop_execute_goal` MCP tool:

| Mode | Mechanism | Moves Physical Mouse? | Best For |
| :--- | :--- | :--- | :--- |
| **`dry-run`** | Plans target `#1..#N` / visual coordinates and draws an amber preview box (`#F59E0B`) | **No** (0 mutations) | Safe sandbox verification & onboarding |
| **`guide`** | Renders click-through highlight frames (`#8B5CF6`) and step badges over live UI | **No** (pure coaching) | Interactive software tutorials & live guidance |
| **`background`** | Invokes OS accessibility patterns (`AXPress` / UIA `InvokePattern` & `ValuePattern` / AT-SPI2 `doAction`) directly; **fails closed** if no AX pattern exists | **No** (zero cursor takeover) | Multitasking while the agent operates settings/buttons in parallel |
| **`act`** | `#1..#N` AX index snapping + L2 visual self-healing + `300ms Calm` guard + native physical `Confirm` card | **Yes** | Full desktop automation including canvas/custom-drawn apps |
| **`antigravity`** | Routes shell, git, build, and multi-file code tasks straight to the host agent (`L0_DIRECT`) | Host agent native tools | Engineering tasks without wasting UI or screenshot tokens |

### Built-in `<1ms` Zero-LLM Instant Commands (`brain/src/instant.ts`)

Unambiguous single-step navigation intents execute deterministically in `<1ms` (`0` tokens, `0` network calls) while still honoring `SafetyGuard`, `SafetyDecider`, `ObservationEnvelope`, and `TraceStore`:

| Intent Category | Supported English / Chinese Examples | Synthesized Native Action |
| :--- | :--- | :--- |
| **Viewport Scroll** | `scroll down` / `scroll up` / `scroll left` / `scroll right` · `向下滚动` / `向上滚动` / `向左滚动` / `向右滚动` | `scroll(deltaY, deltaX)` |
| **Tab Management** | `next tab` / `previous tab` / `new tab` · `下一个标签页` / `上一个标签页` / `新建标签页` | `Ctrl+Tab` / `Ctrl+Shift+Tab` / `⌘T` (`Ctrl+T` on Win/Linux) |
| **History & Reload** | `go back` / `go forward` / `refresh` · `后退` / `前进` / `刷新` | `⌘[` / `⌘]` / `⌘R` (`Alt+Left` / `Alt+Right` / `Ctrl+R` on Win/Linux) |
| **Safe App Launch** | `open Safari` / `launch Calculator` · `打开 日历` / `启动 备忘录` *(rejects compound goals, URLs, flags, paths & shell metacharacters)* | `openApp(appName)` (`NSWorkspace` / `Start-Process` / `gtk-launch`) |

---

## <a id="cross-platform-support-matrix"></a>Cross-platform support matrix

| Operating System | Native Backend | Accessibility & `background` Mode | Voice (Offline + Live) | Privacy Capture & Safety Gates | Credential Store | Release Bundle |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **macOS 14+ (arm64)** | `native/` Swift 6 App + `0700` Unix Socket + `flock` lock | `AXUIElement` + `AXPress` / `kAXValueAttribute` (masks `AXSecureTextField`) | **On-Device Offline** (`SFSpeechRecognizer`) + **16k/24k Full-Duplex Live Voice** | `ScreenCaptureKit` (excludes blacklist & own HUD) + SwiftUI `Confirm` + `300ms Calm` | **macOS Keychain** (multi-slot) | `linengdive-0.9.0-arm64.dmg` |
| **Windows 10 / 11 (x64)** | `WindowsNativeAdapter` (warm persistent PowerShell STA worker + Win32 `User32`) | **UI Automation** + `InvokePattern` / `TogglePattern` / `ValuePattern` (masks `IsPassword`) | **On-Device Offline** (`.NET System.Speech`) | `.NET System.Drawing` + blacklist + top-most **WinForms `Confirm`** + `GetCursorPos` 300ms Calm | **Windows DPAPI** (`ProtectedData`, multi-slot) | `linengdive-0.9.0-win-x64.zip` |
| **Linux (X11 / Wayland)** | `LinuxNativeAdapter` (`xdotool` / `ydotool` / `wtype` + `wl-copy` / `xclip` CJK paste) | **AT-SPI2** (`pyatspi` `queryAction` / `EditableText`, masks `password text`) + `xprop` | **On-Device Offline** (loopback `whisper.cpp` / `whisper-cli`) | `grim` / `scrot` / `maim` + blacklist + **`zenity` / `kdialog` Confirm** (fail-closed) + X11 300ms Calm | **Linux Secret Service** (`secret-tool` / `0600`) | `linengdive-0.9.0-linux-x64.tar.gz` |

### Optional: `AndroidADBAdapter` (USB / Wireless ADB)

`linengdive` also ships an **optional, zero-APK `AndroidADBAdapter`** (`brain/src/adapters/android-adapter.ts`) implementing the same `NativeAdapter` interface without adding Rust/Kotlin bloat to the core repository.

```bash
# Discover connected USB, wireless ADB, or emulator devices
node scripts/cli.mjs android devices --json
```

```ts
import { AndroidADBAdapter, DEFAULT_CONFIG, LinengDiveEngine } from './dist/brain/index.js';

const adapter = new AndroidADBAdapter({}, { serial: 'emulator-5554' });
const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, provider: 'demo' }, adapter);

// Model-free Android accessibility snapshot & targeted action (same engine as desktop)
const snap = await engine.snapshotRefs();
await engine.actOnRef({ ref: 1, action: 'click', expectedBundleId: 'com.android.settings' });
```

- **Safety invariants**: uses `execFile` argument arrays only (no shell interpolation), strictly validates package names on `openApp`, strips `password="true"` text from `uiautomator` dumps, blocks `getContext` / `captureFrame` on `ANDROID_DEFAULT_BLACKLIST` (1Password, Bitwarden, KeePass, LastPass, Google Wallet), and **fails closed** (`requestConfirm()` returns `false`) unless an interactive confirmation callback is attached.
- **Current limits**: printable ASCII text via `adb shell input text` (non-ASCII/CJK requires an IME bridge such as ADBKeyboard); tested offline via mocked ADB commands (no on-device APK required).

---

## Model providers & routing

| Provider ID | Mode | Authentication | Default L1 (`#1..#N` AX) | Default L2 (SoM Visual) | Protocol & Acceleration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`anthropic`** | Native API | `ANTHROPIC_API_KEY` / OS Vault (`sk-ant-...`) | `claude-haiku-4-5` | `claude-sonnet-4-6` (or `claude-opus-4-6`) | `POST /v1/messages` (`anthropic-version: 2023-06-01`), native base64 JPEG image blocks, custom proxy Base URL |
| **`claude_cli`** | Subscription CLI | Locally logged-in `claude` CLI | Configured `claude-*` / alias | Configured `claude-*` / alias | Warm `PersistentCLISession` (`stream-json`) with one-shot `claude -p` fallback; detects `claude-agent-acp` |
| **`agy_cli`** | Subscription CLI | Locally logged-in `agy` CLI | Account default | Account default | Warm `PersistentCLISession` (`stream-json`) with one-shot `agy -p` fallback |
| **`gemini_cli`** | Subscription CLI | Locally logged-in `gemini` CLI | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | `--skip-trust` + built-in `--acp` detection |
| **`codex_cli`** | Subscription CLI | Locally logged-in `codex` CLI | Account default | Account default (`-i` image) | `codex exec --skip-git-repo-check -c model_reasoning_effort=low -o` + `codex-acp` detection |
| **`gemini`** | Native API | `GEMINI_API_KEY` / OS Vault | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | Google AI Studio REST + WebSocket Live Voice |
| **`openai_compat`** | Compatible / Local | `OPENAI_COMPAT_API_KEY` / OS Vault (no key for local Ollama) | Custom | Custom | `/chat/completions` (OpenAI / OpenRouter / DeepSeek / Ollama) |
| **`demo`** | Offline Sandbox | Zero key & offline | Local heuristic | Local heuristic | Zero-risk HUD & overlay walkthroughs |

---

## Quick start

### One-line SHA-256 verified install (Recommended)

```bash
# macOS (Apple Silicon) & Linux (verifies SHA256SUMS before extracting / clearing quarantine)
curl -fsSL https://raw.githubusercontent.com/chinacxm/linengdive/main/scripts/install.sh | bash
```

```powershell
# Windows 10 / 11 (verifies SHA256SUMS and creates a Start Menu shortcut)
irm https://raw.githubusercontent.com/chinacxm/linengdive/main/scripts/install.ps1 | iex
```

Pre-built release bundles and `SHA256SUMS` are published on [GitHub Releases](https://github.com/chinacxm/linengdive/releases/latest) (requires **Node.js >= 22.6.0**).

### macOS (All-in-one DMG)

1. Download `linengdive-0.9.0-arm64.dmg` from [Releases](https://github.com/chinacxm/linengdive/releases/latest), drag `linengdive.app` into `/Applications`, and launch it.
2. First launch opens the **4-step bilingual onboarding wizard** and auto-starts the local Admin Console at `http://127.0.0.1:38420`.
3. Enable **Accessibility**, **Screen Recording**, and (optionally) **Microphone / Speech Recognition** (for zero-key on-device offline dictation and Live Voice) under *System Settings → Privacy & Security*, then relaunch once. Press `Control + Space` anywhere to toggle the floating HUD.

### Windows 10 / 11 (Portable ZIP)

```powershell
# 1. Extract linengdive-0.9.0-win-x64.zip and enter the folder
# 2. Double-click linengdive.bat, or run in PowerShell:
.\start-linengdive.ps1

# Run machine diagnostics first:
.\start-linengdive.ps1 -Doctor
```

Automatically starts the warm Windows UI Automation worker and opens `http://127.0.0.1:38420` with zero third-party installs.

### Linux X11 / Wayland (Portable Tarball)

```console
tar -xzf linengdive-0.9.0-linux-x64.tar.gz
cd linengdive-0.9.0-linux-x64

# Install recommended desktop tools & secret storage (auto-detects apt / dnf / pacman)
./install-linux-deps.sh

# Start the daemon and open the local Admin Console
./linengdive.sh
```

> Recommended tools: `xdotool`, `x11-utils` (`xprop`), `xclip`, `scrot`, `zenity`, `libnotify-bin`, `libsecret-tools`, `python3-pyatspi` on X11; `ydotool`, `wtype`, `wl-clipboard` (`wl-copy`), and `grim` on Wayland.

### From source (Developers)

```console
git clone https://github.com/chinacxm/linengdive.git
cd linengdive
npm ci

# 1. Static typecheck + automated tests (46 Fast Brain + 2 safety hook) & plugin validation
npm run typecheck
npm test
npm run check:plugin

# 2. (macOS) Build Swift 6 native package and run 7 Swift Testing unit tests
npm run build:native:debug
npm run test:native

# 3. Start locally and open http://127.0.0.1:38420
npm start

# 4. Build release bundles under dist/ (.dmg / .zip / .tar.gz + SHA256SUMS)
npm run package:all      # All 3 bundles on macOS
npm run package:windows  # Windows ZIP bundle only
npm run package:linux    # Linux tar.gz bundle only
```

### CLI diagnostics, trace waterfall replay & one-click MCP host connect

Connect `linengdive` non-destructively to major AI hosts (adds or removes only the `linengdive` entry while preserving all existing MCP servers), inspect system readiness, or replay per-phase execution latency waterfalls:

```console
# 1. Machine health check (runtime, native backend, 0700 socket, credential store, CLI capabilities, hosts)
npm run doctor
npm run doctor -- --json

# 2. Per-phase latency waterfall (Obs / Plan / Safe / Act / Total + p50/p95 stats)
npm run replay -- --limit 20
node scripts/cli.mjs replay --session gd_a1b2c3d4 --json

# 3. Connect or disconnect AI hosts (use --dry-run to preview exact target path & payload)
node scripts/cli.mjs connect antigravity --dry-run
node scripts/cli.mjs connect antigravity
node scripts/cli.mjs connect claude-code
node scripts/cli.mjs connect codex
node scripts/cli.mjs connect cursor
node scripts/cli.mjs disconnect claude-code
```

---

## Security & privacy architecture

linengdive enforces **fail-closed** local security across five layers:

1. **Process & IPC Isolation**: On macOS, `DesktopClaim` holds a POSIX `flock` at `/tmp/linengdive-<uid>.lock` to prevent concurrent agents from fighting over pointer input, and `/tmp/linengdive.sock` enforces `0700` owner-only permissions.
2. **Four-Stage Input & Semantic Safety Gate**:
   * `PreToolUse` hook ([pre-tool-safety.mjs](./plugin/scripts/pre-tool-safety.mjs)) and deterministic `SafetyGuard` intercept delete/send/publish/pay/credential verbs and require confirmation on the native physical `Confirm` dialog.
   * Optional secondary zero-pixel **`SafetyDecider`** (`off | ollama | provider`) inspects planned action semantics via pure text and can **only escalate** `allow → ask/deny` (never downgrades deterministic `SafetyGuard` blocks).
   * `ObservationEnvelope` checks active `bundleId` immediately before input execution and aborts (`stale_envelope_app_changed`) if focus shifted mid-plan; `background` mode fails closed rather than moving the physical mouse when no AX action exists.
   * `300ms Calm` guard aborts clicks if physical cursor drifts ≥ 3px; emergency stops automatically execute `releaseHeldInputs()`.
3. **Privacy-Filtered Capture & Password Masking**: Password managers (1Password, Keychain, KeePassXC, Bitwarden, Seahorse) and linengdive's own HUD/overlay are excluded from capture; password controls (`AXSecureTextField` / `IsPassword` / `password text`) are never read or modified; `ax_only` mode guarantees zero pixels ever leave the machine.
4. **Hardened Local Web Console**: Binds exclusively to `127.0.0.1`, enforcing `Host`/`Origin` allowlists, per-session random `X-Linengdive-Token` CSRF headers, strict CSP headers, and HTML escaping (`esc()`).
5. **Multi-Slot Credential & Note Hygiene**: Provider API keys (`gemini` / `anthropic` / `openai_compat`) are stored in isolated slots inside the OS encrypted vault (macOS Keychain / Windows DPAPI / Linux Secret Service) rather than plaintext `config.json`; `AppNotesStore` rejects notes containing `sk-`, `AIza`, `ghp_`, `Bearer`, private key headers, or password assignments (HTTP `400`).

---

## Technical reference

### MCP tools (`plugin/mcp-server/src/server.ts`)

| Tool Name | Visibility | Description |
| :--- | :--- | :--- |
| `desktop_get_context` | Agent | Returns frontmost app name, `bundleId`, window title, and compact accessibility tree |
| `desktop_execute_goal` | Agent | Runs a local multi-step desktop UI goal (`act` / `background` / `guide` / `dry-run`, with `#1..#N` AX snapping & `L1 → L2` self-healing) |
| `desktop_annotate_guide` | Agent | Renders a click-through highlight box and step badge on screen without clicking |
| `desktop_list_skills` | Agent | Lists compiled parameterized Record-to-Skill workflows |
| `desktop_replay_skill` | Agent | Replays a recorded desktop Skill deterministically by ID or name |
| `desktop_get_dashboard` | Agent + UI | Opens the interactive **linengdive Dashboard** MCP App (status, cost, blacklist, traces, Skills) |
| `app_update_privacy` / `app_clear_traces` / `app_replay_skill` | App Only | Dashboard-scoped mutations for privacy settings, trace clearing, and Skill replay |

### Local Admin REST API (`127.0.0.1:38420`)

All mutating endpoints (`POST` / `DELETE`) require the per-session `X-Linengdive-Token` header:

| Method & Path | Description |
| :--- | :--- |
| `GET /` & `GET /help` | Bilingual local Admin Console and built-in Help Manual |
| `GET /api/state` | Returns daemon status, active OS backend, offline speech availability, permissions, CLI capabilities, config, cost, traces, and Skills |
| `POST /api/config` | Hot-updates provider, L1/L2 models, API key (stored in OS vault), `safetyDecider` (`off`/`ollama`/`provider`), language, budget cap, privacy mode, and blacklist |
| `POST /api/test-provider` | Verifies live connectivity for the selected provider (Anthropic / Gemini / CLI / OpenAI-compat / Demo) |
| `POST /api/run` | Executes a sandboxed `dry-run` / `guide` / `background` / `act` goal |
| `POST /api/voice/dictate` | Runs zero-key on-device offline speech dictation (macOS `SFSpeechRecognizer` / Windows `System.Speech`; supports optional `autoRun`) |
| `POST /api/voice/toggle` | Starts or stops full-duplex Live Voice (macOS) |
| `POST /api/notes` & `DELETE /api/notes` | Adds or deletes `Per-App Notes` (secret-filtered; returns HTTP `400` on credential patterns) |
| `POST /api/traces/clear` & `POST /api/skills/replay` | Clears JSONL audit traces or replays a compiled Skill |

### Environment variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `LINENGDIVE_PROVIDER` | Auto-detected | Default provider (`anthropic` / `claude_cli` / `agy_cli` / `gemini_cli` / `codex_cli` / `gemini` / `openai_compat` / `demo`) |
| `ANTHROPIC_API_KEY` | — | Native Anthropic Claude API key (`sk-ant-...`) |
| `GEMINI_API_KEY` | — | Google AI Studio API key (Gemini L1/L2 & Live Voice) |
| `OPENAI_COMPAT_API_KEY` | — | API key for OpenAI-compatible endpoints (OpenAI / OpenRouter / DeepSeek) |
| `LINENGDIVE_API_BASE_URL` | — | Custom Anthropic proxy / OpenAI-compatible / Ollama base URL |
| `LINENGDIVE_ADMIN_PORT` | `38420` | Localhost Admin Console port (binds strictly to `127.0.0.1`) |
| `LINENGDIVE_DATA_DIR` | `~/.linengdive` | Directory for local config, JSONL traces, Per-App Notes, and Skills |
| `LINENGDIVE_SOCKET` | macOS/Linux: `/tmp/linengdive.sock`<br>Windows: `\\.\pipe\linengdive` | Native IPC socket / named pipe path |
| `LINENGDIVE_LANG` | `zh` | Default UI language (`zh` / `en`) |

---

## Performance benchmarks

Measured directly on **Apple M4 (macOS 27.3, 16 GB RAM, Release build)** via `npm run bench` (full cross-app benchmark methodology and dataset in [BENCHMARKS.md](./BENCHMARKS.md)):

| Benchmark | Workload | Measured Result |
| :--- | :--- | :--- |
| **Instant Command Fast-Path (`instant.ts`)** | Deterministic local intent match | **`< 0.05 ms`**, **`0` LLM tokens** |
| **Cross-app `AXUIElement` tree extraction (8 apps)** | 400 consecutive extractions | Overall **p50 = `0.28 ms`**, **p95 = `10.94 ms`** (Chrome 50 nodes p50 = `10.07 ms`) |
| **Unix Domain Socket IPC round-trip** | 350 cross-process RPCs | `ping` **p50 = `0.022 ms`**; `context.get` **p50 = `2.375 ms`** |
| **Hybrid routing + safety gate + coord rescaling** | 2,000 consecutive loops | Total **`1.45 ms`** (`1.38M ops/sec`); high-risk block rate **`100%`** |
| **3-step closed-loop orchestration** | 100 runs (300 steps) | **p50 = `0.100 ms`**, **p95 = `0.170 ms`**, completion **`100%`** |
| **Software kill-switch latch latency** | 10,000 consecutive triggers | Mean **`0.02 μs`** (20 ns) |

---

## Project structure

```text
linengdive/
├── native/                     # macOS Swift 6 native layer (AX / AXPress / SCK / LocalSpeech / HUD / ConfirmCard / IPC / 7 Tests)
├── brain/
│   ├── src/
│   │   ├── adapters/           # WindowsNativeAdapter (Warm STA + UIA + Speech) & LinuxNativeAdapter (X11/Wayland + AT-SPI2)
│   │   ├── platform-adapter.ts # Cross-platform adapter factory (darwin / win32 / linux)
│   │   ├── engine.ts           # Fast Brain orchestrator (5 modes, #1..#N snapping, self-healing, Envelope fence & phase timings)
│   │   ├── instant.ts          # <1ms zero-LLM Instant Command Fast-Path (scroll / tabs / history / open app)
│   │   ├── router.ts           # L0/L1/L2 hybrid router & #1..#N numbered element table builder/resolver
│   │   ├── safety-guard.ts     # Deterministic high-risk verb, blacklist, privacyMode & daily budget gate
│   │   ├── safety-decider.ts   # Optional secondary zero-pixel AI semantic SafetyDecider (Ollama / Provider)
│   │   ├── replay.ts           # Per-phase StepPhaseTimings waterfall analyzer (Obs / Plan / Safe / Act / p50 / p95)
│   │   ├── provider.ts         # Anthropic Claude API / Gemini / OpenAI-Compat / warm streaming CLI engine
│   │   ├── persistent-cli.ts   # Long-lived NDJSON streaming subprocess session manager
│   │   ├── keychain.ts         # Multi-slot encrypted vault (macOS Keychain / Windows DPAPI / Linux Secret Service)
│   │   ├── admin-server.ts     # Hardened local Web Admin Console (CSRF / Host / Origin / CSP) & bilingual UI
│   │   └── ...                 # cost-tracker (model-aware) / app-notes (secret-filtered) / recorder / trace-store
│   └── test/                   # 46 Node.js Fast Brain & cross-platform unit/integration tests
├── plugin/                     # Antigravity Global Plugin (MCP Server / SEP-1865 Dashboard / Hooks / 2 Hook Tests / Skills)
├── scripts/                    # CLI (doctor / replay / connect / start), 3-OS packaging scripts & hardware benchmark suite
├── .github/workflows/ci.yml    # 3-OS CI matrix (ubuntu-latest + windows-latest + macos-15)
├── README.zh-CN.md             # Simplified Chinese README
├── HELP.md                     # Full user & technical reference manual
└── BENCHMARKS.md               # Apple M4 hardware cross-app benchmark report
```

---

## Documentation & tutorials

* **Chinese README**: [README.zh-CN.md](./README.zh-CN.md)
* **User & Technical Reference Manual**: [HELP.md](./HELP.md) (also live in bilingual mode at `http://127.0.0.1:38420/help`)
* **Hardware Benchmark Report**: [BENCHMARKS.md](./BENCHMARKS.md)
* **Antigravity Skill & Routing Rules**: [plugin/skills/desktop-control/SKILL.md](./plugin/skills/desktop-control/SKILL.md) · [plugin/rules/AGENTS.md](./plugin/rules/AGENTS.md)
* **Security Policy & Governance**: [SECURITY.md](./SECURITY.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [llms.txt](./llms.txt)
* **Downloads & Checksums**: [GitHub Releases](https://github.com/chinacxm/linengdive/releases)

---

## Get involved & contributing

Contributions, bug reports, and platform improvements are welcome via [GitHub Issues](https://github.com/chinacxm/linengdive/issues) and Pull Requests.

Before opening a PR, run the local verification suite:

```console
npm run typecheck
npm test
npm run check:plugin
npm run doctor -- --json
# On macOS, also run Swift 6 native tests:
npm run test:native
```

Every push and PR is automatically tested on the GitHub Actions 3-OS CI matrix (`ubuntu-latest`, `windows-latest`, and `macos-15`).

---

## License

This software is licensed under the MIT License (the "License"); you may not use
this software except in compliance with the License. You may obtain a copy of
the License in [LICENSE](./LICENSE).

Copyright (c) 2026 chinacxm.
