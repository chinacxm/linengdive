# linengdive 使用帮助手册

**linengdive v0.9.0** 是一款**全面支持 macOS、Windows 10/11 与 Linux（X11 / Wayland）**的双脑混合桌面实时操控软件：新增 **无模型 AX `ref` 原语（CLI `snapshot`/`act` + MCP `desktop_snapshot_refs`/`desktop_act_ref`）**、**一键 `offlinePrivateMode` 全离线隐私预设** 与 **`npm run build:brain` → `dist/brain/` 预编译构建**；同时保留 `v0.8.1` 三轮安全加固、虚拟 AI 光标、底部毛玻璃字幕条、`OpenAI Realtime` / `Gemini Live` 双协议、跨进程费用账本与 12 项离线 Arena `1000/1000`。

---

## 1. 跨平台快速上手（macOS / Windows / Linux）

### 1.1 macOS（Apple Silicon / macOS 14+）
1. 下载并挂载 `linengdive-0.9.0-arm64.dmg`，将 `linengdive.app` 拖入「应用程序」双击启动（首次自动弹出 4 步引导向导，并拉起本地后台 `http://127.0.0.1:38420`）。
2. 在「系统设置 → 隐私与安全性」勾选 **辅助功能**、**屏幕录制**（以及按需勾选 **麦克风 / 语音识别**），勾选后重启一次生效。

### 1.2 Windows 10 / 11（零第三方依赖 · 常驻热进程加速）
1. 安装 Node.js 22.6+（https://nodejs.org/），解压 `linengdive-0.9.0-win-x64.zip`。
2. 双击 **`linengdive.bat`**（或在终端执行 `.\start-linengdive.ps1` / `npm start`），自动启动 Windows 原生适配器（常驻 PowerShell STA Worker + .NET **UI Automation** + Win32 `User32`）并打开本地后台 `http://127.0.0.1:38420`。
3. 各提供方 API Key 自动按独立槽位使用 **Windows DPAPI (`ProtectedData`)** 绑定当前 Windows 用户加密落盘。

### 1.3 Linux（Ubuntu / Debian / Fedora / Arch，支持 X11 与 Wayland）
1. 安装 Node.js 22.6+，解压 `linengdive-0.9.0-linux-x64.tar.gz`。
2. 首次运行 **`./install-linux-deps.sh`** 安装推荐系统工具（X11：`xdotool x11-utils scrot zenity libnotify-bin libsecret-tools python3-pyatspi`；Wayland 可用 `ydotool wtype grim`）。
3. 运行 **`./linengdive.sh`**（或 `npm start`）启动并自动打开 `http://127.0.0.1:38420`；密钥优先存入 **Linux Secret Service (`secret-tool`)**。

### 1.4 通用第 3 步：选择会员或模型模式
- 点击后台配置中心（`http://127.0.0.1:38420`）：
  - **会员直连（推荐，免 API Key）**：直接选择本机已登录的 **ChatGPT / Codex 会员**、**Google Gemini 会员（ACP）**、**Antigravity 会员（`stream-json` 常驻）** 或 **Claude Pro / Max 会员（`claude` CLI `stream-json` 常驻）**，点击「测试连通性」验证。
  - **原生 Anthropic Claude API**：选择 `Anthropic Claude API`，填入 `sk-ant-...`（自动存入 macOS Keychain / Windows DPAPI / Linux Secret Service，或通过 `ANTHROPIC_API_KEY` 注入），默认 L1=`claude-haiku-4-5`、L2=`claude-sonnet-4-6`（支持自定义代理 Base URL）。
  - **Google Gemini / OpenAI 兼容 / 本地 Ollama**：支持 Google AI Studio Key、OpenAI/OpenRouter/DeepSeek 或本地 Ollama（`http://127.0.0.1:11434/v1`）。
  - **Demo 离线演练**：无 Key 无网也能直接体验。

---

## 2. 五种核心工作模式

在顶部悬浮胶囊（按 `Control + Space` 唤起/隐藏）或后台配置页中切换：

| 模式 | 作用 | 是否移动物理鼠标 |
| :--- | :--- | :--- |
| **演练 (`dry-run`)** | 默认模式。完整规划并在屏幕上画黄色高亮框预览拟点击位置。 | **否（零风险）** |
| **指导 (`guide`)** | 透明点击穿透画布上画框、步骤编号与提示气泡，手把手教你操作陌生软件。 | **否（纯教学）** |
| **后台 (`background`)** | **v0.7.0 新增**：直接通过 OS 无障碍接口（macOS `AXPress` / Windows UIA `InvokePattern` / Linux AT-SPI `doAction`）触发目标控件，**全程不抢夺、不移动物理鼠标**（无 AX 模式时 Fail-Closed 拦截）。 | **否（免抢鼠标）** |
| **执行 (`act`)** | L1 `#1..#N` 无障碍编号表优先，界面未变化时自动升级 L2 视觉自愈；高危操作强制人工确认。 | **是** |
| **AGY (`antigravity`)** | 遇到代码编辑、终端命令、多文件批处理直接唤醒 Antigravity 主智能体原生执行。 | 由 Antigravity 接管 |

---

## 3. 安全急停与隐私保护

- **3 种瞬间急停方式（10ms 级熔断）**：
  1. **物理晃动鼠标**（位移 > 15px 自动识别非合成事件并立即停止，同步打断 AI 语音播报）；
  2. **连按两次 `Esc`**；
  3. 点击顶部悬浮胶囊红色 **Stop** 按钮或菜单栏 **「急停并清空标注」**。
- **高危操作物理确认与防误点**：
  - 涉及删除/发送/发布/支付/密码的操作在 `act` 模式下弹出 **原生桌面 `Confirm` 浮动确认卡**，仅接受用户真实物理鼠标点击确认（合成点击与外部 MCP 调用无法代点）。
  - **300ms Calm 指针静止守卫**：每次真实点击前检测指针静止 300ms（物理移动 ≥ 3px 立即取消点击，礼让人类操作）；急停时自动释放按住的修饰键与鼠标键。
  - **Observation Envelope 坐标围栏**：若模型思考期间前台应用发生切换（`bundleId` 变化），自动中止执行防止点错窗口。
  - **Fail-Closed 自身 HUD 剔除**：`ScreenCaptureKit` 抓屏时强制剔除 `linengdive` 自身悬浮窗与批注层，避免 AI 看到自己的 HUD。
- **物理级隐私、密钥与单写者安全**：
  - `ScreenCaptureKit` 黑名单默认屏蔽 **1Password、钥匙串访问、Bitwarden**，可在后台随时增删其他 `bundleId`。
  - 密码输入框（`AXSecureTextField`）从系统层禁止读取内容；Per-App Notes 自动拦截包含 API Key / Token / 密码的笔记。
  - **macOS Keychain 密钥托管**：在后台配置的 Claude/Gemini/OpenAI API Key 自动写入系统登录钥匙串（`com.linengdive.api-key`），不再明文保存于 `config.json`（文件权限 `0600`）。
  - **本地后台 CSRF + Socket 加固**：`127.0.0.1:38420` 强制校验 `Host`/`Origin` 与随机 `X-Linengdive-Token`；Unix Socket `/tmp/linengdive.sock` 权限收紧为 `0700` 属主独占，并加 `DesktopClaim` `flock` 单写者运行锁防止多实例抢鼠标。
  - 可在后台切换为 **`ax_only` 纯隐私模式**（仅传无障碍文本树，**零屏幕像素出网**）。

---

## 3.5 双模态语音：端侧离线听写 & Live 全双工语音

- **端侧零 Key 离线语音听写（v0.7.0 新增，macOS + Windows）**：点击悬浮胶囊的 **声波图标** 或后台顶部的 **「离线听写」** 按钮，直接调用系统端侧语音引擎（macOS `SFSpeechRecognizer` 离线模式 / Windows `.NET System.Speech`），**0 MB 额外模型下载、无需任何云端 API Key、音频不出本机**。
- **Live 全双工语音（macOS）**：点击悬浮胶囊顶部的 **麦克风图标** 开启实时双向语音对话（需配置 `GEMINI_API_KEY`），底层采用 **16kHz PCM + 本地能量 VAD 采音** 与 **24kHz PCM 扬声器实时播报**，支持随时开口打断。

---

## 4. 快捷键与菜单栏速查

| 操作 | 方式 |
| :--- | :--- |
| 唤起 / 隐藏悬浮胶囊 HUD | `Control + Space`（全局生效） |
| 瞬间急停 | 物理晃动鼠标 / 连按两次 `Esc` / 点击 `Stop` |
| 打开后台配置页面 | 菜单栏 `LD → 打开后台配置页面…`（`⌘,`）或点击 HUD 齿轮图标 |
| 打开本使用帮助手册 | 菜单栏 `LD → 使用帮助手册…`（`⌘?`）或访问 `http://127.0.0.1:38420/help` |
| 重新打开启动引导向导 | 菜单栏 `LD → 启动引导向导…` |

---

## 5. 进阶功能：Per-App Notes 与录制 Skill

- **Per-App Notes（单应用专属记忆）**：在后台「4. Per-App Notes」中为特定应用（如 `Mail`、`Safari`、`Figma`）添加专属规则。仅当该应用处于前台时生效，永不绕过安全确认。
- **录制与复用 Skill**：通过 MCP 工具 `desktop_list_skills` / `desktop_replay_skill` 或后台「已编译 Skill」一键回放常见桌面流程。
- **一键体检、轨迹瀑布回放与多宿主接入（CLI）**：
  - 环境体检：`npm run doctor` 或 `npm run doctor -- --json`（检查 Node、Native 二进制、Socket `0700`、各 CLI 的 `stream-json`/ACP 能力、已接入宿主）。
  - **分阶段耗时瀑布回放（v0.7.0 新增）**：`npm run replay` 或 `node scripts/cli.mjs replay --limit 20`（展示每一步 `Obs / Plan / Safe / Act / Total` 耗时与 p50/p95 统计）。
  - **无模型确定性 AX `ref` 快照与操作（v0.9.0 新增，零 LLM / 零截图）**：
    ```bash
    node scripts/cli.mjs snapshot --json
    node scripts/cli.mjs act --ref 1 --action click --mode background --expect-app com.apple.Safari
    node scripts/cli.mjs act --ref 2 --action type --text "hello" --mode background
    ```
    > 提示：无障碍快照可能包含桌面隐私内容，请勿将 `--json` 输出粘贴至公开日志或 Issue。
  - **一键全离线隐私模式（`offlinePrivateMode`，v0.9.0 新增）**：在后台勾选后立即强制锁定 `privacyMode = ax_only`（零截图）、关闭 `screenMemoryEnabled` 落盘，并阻止云端全双工 Live 语音（`Gemini Live` / `OpenAI Realtime`）外发。
  - **零实验标志预编译（v0.9.0 新增）**：执行 `npm run build:brain` 编译生成纯净 ESM `dist/brain/`，`linengdive start` / `snapshot` / `act` 将自动优先加载，不再依赖 `--experimental-strip-types`。
  - **MCP 新增细粒度原语（v0.9.0）**：`desktop_snapshot_refs`（获取 `#1..#N` JSON 控件表）与 `desktop_act_ref`（按 `ref` 受控执行点击/输入/高亮）。
  - **可选 Android ADB 设备发现**：`node scripts/cli.mjs android devices --json`（免 APK，复用 `AndroidADBAdapter` 与同一套 `snapshotRefs` / `actOnRef` 引擎，默认拦截密码管理与钱包类应用）。
  - 一键接入/断开 MCP 宿主（不覆盖已有配置）：
    ```bash
    node scripts/cli.mjs connect antigravity   # 或 claude-code / codex / cursor（支持 --dry-run 预览）
    node scripts/cli.mjs disconnect claude-code
    ```

---

## 6. 技术手册：模型路由、Claude 配置与本地 IPC 安全协议

### 6.1 支持的模型提供方与默认模型对照表

| Provider ID | 模式 | 鉴权方式 | 默认 L1 (AX 语义) | 默认 L2 (视觉定位) | 通信协议 / 特性 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`anthropic`** | 原生 API | `ANTHROPIC_API_KEY` / Keychain (`sk-ant-...`) | `claude-haiku-4-5` | `claude-sonnet-4-6`（可选 `claude-opus-4-6`） | `POST /v1/messages` (`anthropic-version: 2023-06-01`)，原生 Base64 JPEG 视觉块，支持自定义代理 Base URL |
| **`claude_cli`** | 会员 CLI | 本机已登录 `claude` CLI | 自动复用配置的 `claude-*` / 别名 | 自动复用配置的 `claude-*` / 别名 | `PersistentCLISession` 常驻 `stream-json` 零冷启（失败自动降级单次 `claude -p`），探测 `claude-agent-acp` |
| **`agy_cli`** | 会员 CLI | 本机已登录 `agy` CLI | 账号默认模型 | 账号默认模型 | `PersistentCLISession` 常驻 `stream-json` 零冷启（失败自动降级单次 `agy -p`） |
| **`gemini_cli`** | 会员 CLI | 本机已登录 `gemini` CLI | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | 支持 `--skip-trust` 与内置 `--acp` 探测 |
| **`codex_cli`** | 会员 CLI | 本机已登录 `codex` CLI | 账号默认模型 | 账号默认模型（`-i` 传图） | `codex exec --skip-git-repo-check -c model_reasoning_effort=low -o` + 探测 `codex-acp` |
| **`gemini`** | 原生 API | `GEMINI_API_KEY` / Keychain | `gemini-3.5-flash-lite` | `gemini-3.6-flash` | Google AI Studio REST + WebSocket Live 语音 |
| **`openai_compat`** | 兼容 API / 本地 | Keychain 或本机 Ollama 免 Key | 自定义 | 自定义 | `/chat/completions`（兼容 OpenAI / OpenRouter / DeepSeek / Ollama） |
| **`demo`** | 离线演练 | 无需密钥与网络 | 本地规则 | 本地规则 | 零风险 HUD 与批注演练 |

### 6.2 本地安全与防误点纵深防线

1. **进程隔离与单写者锁**：Native 守护进程通过 `DesktopClaim`（`/tmp/linengdive-<uid>.lock` 上的 POSIX `flock`）确保同一时刻仅有一个实例控制键鼠；Unix Domain Socket `/tmp/linengdive.sock` 绑定后强制执行 `chmod 0700`（属主独占）。
2. **屏幕隐私 Fail-Closed**：`ScreenCaptureKit` 抓屏过滤器同时剔除**自身 PID/BundleId 的 HUD 与批注窗口**（`hudExcluded: true`）以及黑名单应用（1Password / 钥匙串 / Bitwarden）。
3. **输入安全三道门禁**：
   - **高危物理确认**：`SafetyGuard` 命中 `ask` 时通过 `confirm.request` RPC 弹出原生桌面 `Confirm` 浮动卡，校验 `InputController.hadRecentPhysicalClick()`，拒绝合成点击与外部 MCP 自动通过。
   - **Observation Envelope 坐标围栏**：记录观察时刻前台 `bundleId`，若模型规划耗时期间用户切换到其他应用，立即返回 `aborted (stale_envelope_app_changed)` 阻止错窗点击。
   - **300ms Calm 指针静止守卫**：每次 `input.click` 默认执行 `calmMs=300` 物理指针漂移检测（位移 ≥ 3px 立即取消），并在急停时触发 `releaseHeldInputs()` 释放修饰键与鼠标键。
4. **本地后台与笔记安全**：`127.0.0.1:38420` 强制 `Host`/`Origin` 白名单、每次启动随机生成 `X-Linengdive-Token` CSRF 校验、CSP 响应头与前端 `esc()` HTML 转义；API Key 优先写入 macOS 登录钥匙串；`AppNotesStore` 自动拦截 `sk-`、`AIza`、`ghp_`、`Bearer`、私钥块及中英文密码赋值并返回 HTTP `400`。

### 6.3 命令行速查（CLI）

```bash
# 查看本机环境、权限、Socket 0700 权限、各 CLI 能力与已连接宿主（支持机器可读 JSON）
npm run doctor
npm run doctor -- --json

# 一键将 linengdive MCP 接入主流 AI 宿主（无损保留原有 MCP 配置；支持 --dry-run 预览）
node scripts/cli.mjs connect antigravity
node scripts/cli.mjs connect claude-code
node scripts/cli.mjs connect codex
node scripts/cli.mjs connect cursor

# 仅卸载 linengdive 条目，不影响其他配置
node scripts/cli.mjs disconnect claude-code
```

---

## 7. 常见问题排障

- **后台页面 `http://127.0.0.1:38420` 打不开**：查看守护进程日志 `cat /tmp/linengdive-daemon.log`，或点菜单栏 `LD → 打开后台配置页面…` 触发自动拉起。
- **屏幕录制/辅助功能勾选后仍显示红灯**：macOS 修改权限后需彻底退出并重新双击打开 `linengdive.app` 才会生效。
- **Anthropic Claude API 报错 401/404**：确认已填写有效 `sk-ant-...` 密钥（或设置 `ANTHROPIC_API_KEY`）；若使用企业中转代理，请在「自定义 Base URL」填入代理根地址（不含 `/v1/messages`）。
- **会员模式测试超时**：确认在终端直接运行 `claude -p "hi"`、`agy -p "hi"`、`codex exec "hi"` 或 `gemini -p "hi"` 已完成登录认证。
