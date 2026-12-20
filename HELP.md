# linengdive 使用帮助手册

**linengdive** 是一款面向 macOS 与 Google Antigravity 的双脑混合桌面实时操控软件：对标 ChatGPT Skydive 与 Freefall，支持 **Codex / Gemini / Antigravity / Claude 会员免 Key 直连**、透明屏幕教学标注、安全演练（Dry-Run）、硬件级急停与系统级隐私屏蔽。

---

## 1. 快速上手（3 步启动）

1. **打开软件**：在项目根目录双击 `linengdive.app`。
   - 首次启动会自动弹出 **4 步帮助引导向导**（随时可从菜单栏 `LD → 启动引导向导…` 重新打开）。
   - 同时会在后台自动启动本地配置中心：`http://127.0.0.1:38420`。
2. **授予 macOS 权限**：在引导向导第 2 步或「系统设置 → 隐私与安全性」中勾选 `linengdive.app`：
   - **辅助功能（Accessibility）**：读取界面无障碍树（L1 毫秒级定位）、键鼠操控、物理鼠标急停监听。
   - **屏幕录制（Screen Recording）**：自绘应用 L2 视觉定位与 `ScreenCaptureKit` 敏感应用物理排除。
   - **麦克风（Microphone）**：Live 实时语音对话（静默时不推流）。
3. **选择会员或模型模式**：点击悬浮窗齿轮图标或菜单栏 `LD → 打开后台配置页面…`：
   - **会员直连（推荐，免 API Key）**：直接选择本机已登录的 **ChatGPT / Codex 会员**、**Google Gemini 会员**、**Antigravity 会员** 或 **Claude 会员**，点击「测试连通性」验证。
   - **API Key / 本地模型**：可填入 Google AI Studio Key、OpenAI/OpenRouter/DeepSeek 或本地 Ollama 地址（`http://127.0.0.1:11434/v1`）。
   - **Demo 离线演练**：无 Key 无网也能直接体验悬浮 HUD 与屏幕高亮。

---

## 2. 四种核心工作模式

在顶部悬浮胶囊（按 `Control + Space` 唤起/隐藏）或后台配置页中切换：

| 模式 | 作用 | 是否触发真实点击 |
| :--- | :--- | :--- |
| **演练 (`dry-run`)** | 默认模式。完整规划并在屏幕上画黄色高亮框预览拟点击位置。 | **否（零风险）** |
| **指导 (`guide`)** | 透明点击穿透画布上画框、步骤编号与提示气泡，手把手教你操作陌生软件。 | **否（纯教学）** |
| **执行 (`act`)** | L1 无障碍语义树优先，界面未变化时自动升级 L2 视觉自愈；高危操作强制人工确认。 | **是** |
| **AGY (`antigravity`)** | 遇到代码编辑、终端命令、多文件批处理直接唤醒 Antigravity 主智能体原生执行。 | 由 Antigravity 接管 |

---

## 3. 安全急停与隐私保护

- **3 种瞬间急停方式（10ms 级熔断）**：
  1. **物理晃动鼠标**（位移 > 15px 自动识别非合成事件并立即停止，同步打断 AI 语音播报）；
  2. **连按两次 `Esc`**；
  3. 点击顶部悬浮胶囊红色 **Stop** 按钮或菜单栏 **「急停并清空标注」**。
- **高危操作门禁**：涉及删除（delete/删除）、发送/发布（send/publish/发送）、支付/转账（pay/支付）、密码/密钥（password/密码）的操作，在 `act` 模式下强制拦截确认。
- **物理级隐私与密钥安全（v0.2.0）**：
  - `ScreenCaptureKit` 黑名单默认屏蔽 **1Password、钥匙串访问、Bitwarden**，可在后台随时增删其他 `bundleId`。
  - 密码输入框（`AXSecureTextField`）从系统层禁止读取内容。
  - **macOS Keychain 密钥托管**：在后台配置的 API Key 自动写入系统登录钥匙串（`com.linengdive.api-key`），不再明文保存于 `config.json`（文件权限 `0600`）。
  - **本地后台 CSRF 防护**：`127.0.0.1:38420` 强制校验 `Host`/`Origin` 与每次启动随机生成的 `X-Linengdive-Token`，防止恶意网页跨站触发本地操作。
  - 可在后台切换为 **`ax_only` 纯隐私模式**（仅传无障碍文本树，**零屏幕像素出网**）。

---

## 3.5 Live 实时语音控制（v0.2.0）

- 点击悬浮胶囊顶部的 **麦克风图标** 即可一键开启/关闭实时语音（需配置 `GEMINI_API_KEY`）。
- 底层采用 **16kHz PCM + 本地能量 VAD 采音**（静默不推流、不空转烧费）与 **24kHz PCM 扬声器实时播报**；随时开口打断或触发急停可瞬间清空播报队列。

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
- **接入 Antigravity 插件**：运行 `bash scripts/install-plugin.sh` 即可将 `linengdive` 安装到 `~/.gemini/config/plugins/linengdive`，在 Antigravity 对话内直接调用桌面控制与侧边栏控制台。

---

## 6. 常见问题排障

- **后台页面 `http://127.0.0.1:38420` 打不开**：查看守护进程日志 `cat /tmp/gravity-dive-daemon.log`，或点菜单栏 `LD → 打开后台配置页面…` 触发自动拉起。
- **屏幕录制/辅助功能勾选后仍显示红灯**：macOS 修改权限后需彻底退出并重新双击打开 `linengdive.app` 才会生效。
- **会员模式测试超时**：确认在终端直接运行 `codex exec "hi"` 或 `gemini -p "hi"` 已完成登录认证。
