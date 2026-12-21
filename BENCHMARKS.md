# linengdive 实机高强度跨 App 压测报告（BENCHMARKS）

所有数据均由 `npm run bench`（[scripts/benchmark.mjs](./scripts/benchmark.mjs) + Release 编译版 `LinengDiveBench`）在真机现场运行采集，可随时复现。

---

## 1. 测试环境

| 项目 | 实测配置 |
| :--- | :--- |
| **测试时间** | `2026-12-20T15:06:52Z` |
| **操作系统** | `macOS 27.3` |
| **处理器** | `Apple M4` |
| **内存** | `16 GB` |
| **Node.js** | `v26.12.1` |
| **Swift 构建** | Release (`swift build --package-path native -c release`) |

---

## 2. 跨 App 实时 `AXUIElement` 语义树高强度压测（8 款真实应用 × 50 轮 = 400 次提取）

总计连续执行 **400 次** OS 级无障碍树遍历（启用 `SecureFieldMask` 密码框保护），整体 **p50 = `0.28 ms`**、**p95 = `10.94 ms`**、**max = `34.64 ms`**：

| 应用名称 | Bundle ID | 轮次 | 平均节点数 | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) | 路由策略行为 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Google Chrome** | `com.google.Chrome` | 50 | 50 | 8.89 | **10.07** | **11.09** | 34.64 | L1 AX 语义直达 |
| **终端 (Terminal)** | `com.apple.Terminal` | 50 | 9 | 7.10 | **9.60** | **13.71** | 16.32 | L1 AX 语义直达 |
| **ego lite** | `com.citrolabs.ego.lite` | 50 | 15 | 2.89 | **3.66** | **10.61** | 17.16 | L1 AX 语义直达 |
| **有道云笔记** | `ynote-desktop` | 50 | 0 | 0.15 | **0.26** | **0.35** | 6.62 | 稀疏/隐藏窗口，0.3ms 极速判定切 L2 |
| **Gemini** | `com.google.GeminiMacOS` | 50 | 0 | 0.16 | **0.21** | **0.36** | 8.71 | 稀疏/隐藏窗口，0.3ms 极速判定切 L2 |
| **DeepSeek Harness** | `com.deepseek.dsh` | 50 | 0 | 0.15 | **0.22** | **0.30** | 6.55 | 稀疏/隐藏窗口，0.3ms 极速判定切 L2 |
| **备忘录 (Notes)** | `com.apple.Notes` | 50 | 0 | 0.17 | **0.23** | **0.31** | 4.29 | 稀疏/隐藏窗口，0.3ms 极速判定切 L2 |
| **地图 (Maps)** | `com.apple.Maps` | 50 | 0 | 0.15 | **0.18** | **0.31** | 5.84 | 稀疏/隐藏窗口，0.3ms 极速判定切 L2 |

- **软件急停锁存延迟（10,000 次连续触发均值）**：**`0.02 μs`**（20 纳秒）。

---

## 3. 原生 Unix Domain Socket IPC 往返压测（350 次真实跨进程调用）

| RPC 方法 | 调用次数 | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) | 对比 Antigravity MCP 单次往返 (~1,100–1,500ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `ping` | 300 | 0.017 | **0.022** | **0.049** | 0.534 | 快 **> 20,000×** |
| `context.get`（含实时 AX 提取） | 50 | 1.829 | **2.375** | **5.927** | 9.560 | 快 **~200–450×** |

---

## 4. 快脑编排、多步闭环与后台并发安全压测

| 压测项 | 规模 | 实测耗时 / 吞吐 | 准确率 / 拦截率 |
| :--- | :--- | :--- | :--- |
| **混合路由 + 安全门禁 + L2 坐标反算 + 帧差分** | 2,000 次连续循环 | 总耗时 **`1.45 ms`**（**`1,378,201 ops/sec`**） | 高危动词拦截 **`1,000 / 1,000 (100%)`** |
| **3 步连续多步闭环 (`LinengDiveEngine.executeGoalLoop`)** | 100 轮（300 步） | **p50 = `0.100 ms`**，**p95 = `0.170 ms`**，max = `1.698 ms` | 完成率 **`100 / 100 (100%)`** |
| **AdminServer 并发安全压测** | 120 并发 HTTP 请求 | **p50 = `30.73 ms`**，**p95 = `33.23 ms`** | 无 Token 拒绝 `401`：**`40/40`**；跨站 Origin 拒绝 `403`：**`40/40`** |

---

## 5. 会员 CLI 冷启动真实耗时观测（坦诚记录与选型建议）

在 `stdio: 'ignore'` 关闭标准输入后，对本机已安装的官方会员 CLI 进行冷启动单次 JSON 规划实测：

| 会员模式 | 冷启动单次耗时 | 实测结论 | 适用场景建议 |
| :--- | :---: | :--- | :--- |
| **Antigravity CLI (`agy -p`)** | **`18.1 s`** | 退出码 `0`，直接返回合法 JSON `{"ok":true}` | 适合免 API 费的**单次复杂规划 / 后台转交** |
| **Codex CLI (`codex exec -o`)** | **`28.9 s`** | 成功生成 `{"ok":true}`（已通过 `-o` 捕获末条消息并规避用户 Stop hook 退出码干扰） | 适合免 API 费的**高难度复杂推理 / 演练规划** |
| **Gemini CLI (`gemini --skip-trust -p`)** | `> 25 s`（冷启动偏慢） | 受本机插件/认证冷启动耗时影响 | 建议需要低延迟时切为 **Gemini API Key 直连**或 **本地 Ollama** |

### 结论与性能最佳实践（含 v0.4.0 架构优化）

1. **本地底座零瓶颈**：AX 语义树提取（`~10 ms`）、Unix Socket IPC（`0.02 ms`）、多步编排与安全校验（`0.10 ms`）加总仅 **~10–15 ms**，远低于人类视觉感知阈值（100 ms）。
2. **v0.4.0 消除 CLI 重复冷启动**：针对上表 `18–29 s` 一次性子进程冷启动瓶颈，`v0.4.0` 为 `agy_cli` 与 `claude_cli` 引入 **`PersistentCLISession` 常驻 NDJSON 流式会话**（3 轮连续规划仅 spawn 1 次子进程），同时新增 **原生 Anthropic Claude Messages API**（`claude-haiku-4-5` / `claude-sonnet-4-6`）与自定义代理直连。
3. **追求极速丝滑点击**：优先使用 **L1 本地精确匹配（~2.5 ms，0 Token）**、**已录制 Skill 确定性回放**、或 **BYOK 直连 Anthropic Claude Haiku 4.5 / Gemini Flash / 本地 Ollama REST**。
4. **追求零额外 API 费用**：在后台切为 **`agy_cli` / `claude_cli` / `codex_cli` 会员模式**，适合做 Dry-Run 演练、屏幕教学与复杂工程任务转交。

---

## 6. 复现命令

```bash
npm run bench
```
