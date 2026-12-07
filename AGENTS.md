# Git 提交约定

每完成一组可独立验证的阶段性更改，运行相应检查并创建一次 Git 提交。提交只包含该阶段的相关改动，提交说明概括实际完成的工作。

# 协作分工与本地 Codex 调度约定

## 角色定位

- **主 Agent（统筹者 / 设计者 / 规划者）**：
  - 将主要精力集中在顶层设计与产品体验：各模块间的协同与接口边界、产品是否符合真实使用习惯、界面是否美观、交互是否顺手易用、方案是否简洁合理。
  - 负责需求拆解、技术路径规划、约束与验收标准制定，将具体代码的编写、细节落地、局部修改与测试补全交给本地 Codex 执行。
  - 在 Codex 完成实现后，负责代码与体验验收、运行验证命令（如 `npm test` / `npm run smoke` 等）并按上述 Git 提交约定整理提交。
- **本地 Codex CLI（代码实现者）**：
  - 承担具体代码编写、细节实现与按规划落地的执行工作。
  - 避免主 Agent 与 Codex 并发修改同一批文件；默认要求 Codex 只改代码、不自行 `git commit`，由主 Agent 验收后统一提交。
- 仅在零星文档/配置微调、极简收尾或本地 Codex 不可用时，主 Agent 才直接修改业务代码；涉及实质性代码实现时，默认优先规划后委派 Codex 落地。

## 模型分级选用原则（禁止大材小用）

每次调用 Codex 必须显式指定 `-m <model>` 与合适的 `model_reasoning_effort`，按任务复杂度选型：

| 任务级别 | 推荐模型 (`-m`) | 推理深度 (`model_reasoning_effort`) | 适用场景 |
|---|---|---|---|
| **简单 / 轻量** | `gpt-6-luna` | `low` / `medium` | 文案调整、样式微调、明确的小修小补、简单脚本、简单单测补充 |
| **常规主力** | `gpt-6.2-sol` | `low` / `medium`（偏复杂时用 `high`） | 日常功能开发、单模块实现、常规 Bug 修复、中等重构与测试编写 |
| **视觉 / 界面检查** | `gpt-6.1-terra` | `low` / `medium` | 结合截图（`-i`）检查 UI 布局、视觉对齐与界面体验 |
| **复杂 / 核心攻坚** | `gpt-6.2-astra` | `medium` / `high`（极难问题用 `xhigh`） | 核心引擎复杂算法、跨多模块高风险重构、棘手并发/虚拟化/序列化根因排查 |

- **硬性约束**：**严禁把简单的改代码、样式微调或常规小改动交给 `gpt-6.2-astra`（或 `gpt-6-astra`）**；能用 `gpt-6-luna` 或 `gpt-6.2-sol` 稳妥解决的任务不要升级到 Astra。

## 下发给 Codex 的指令规范

向 Codex 派活时，提示词应清晰包含：
1. **产品与体验意图**：改动要达成的用户体验效果，而不仅是机械代码要求；
2. **规划路径与边界**：需要修改/新建的具体文件、模块协作接口、不可破坏的既有行为；
3. **验收标准**：需覆盖的边界条件与自检命令；
4. **提交边界**：明确说明不要执行 `git commit`。

## 本地 Codex CLI 调用规范（Windows）

- **可执行文件**：
  - 优先使用 `PATH` 中的 `codex`；若未配置 `PATH`，使用 Microsoft Store 版客户端内置 CLI：
    `C:\Program Files\WindowsApps\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`
  - 若客户端升级导致包版本号变化，可通过 `Get-AppxPackage OpenAI.Codex` 读取 `InstallLocation`，再拼接 `\app\resources\codex.exe`。
- **非交互执行要点**：
  - 使用 `codex.exe exec`，并通过管道将提示词传给 `-`（从 stdin 读取并立即 EOF），避免在非 TTY 环境下阻塞在 `Reading additional input from stdin...`；
  - 固定传入 `-C d:\Timaeus`、`--json`、`-c 'approval_policy="never"'` 以及选定的 `-m` 和 `-c 'model_reasoning_effort="..."'`；
  - 由于需要联网并读取 `C:\Users\29408\.codex` 下的登录态与配置，仅 `codex.exe` 调用在沙盒外执行；其余本地检查与测试命令仍优先在沙盒内运行；
  - 沙盒模式：若本机 Codex 的 elevated Windows sandbox 尚未完成初始化，`-s read-only` / `-s workspace-write` 会卡住，需使用 `-s danger-full-access` 并在提示词中严格限定允许操作的文件范围（若本机后续已完成 `codex sandbox setup --elevated`，则优先使用 `-s read-only` / `-s workspace-write`）；
  - 一次性只读检查可加 `--ephemeral`；需要多轮返工或补充修改时省略 `--ephemeral`，并用 `codex.exe exec resume <thread_id>` 续接上下文。
- **参考调用模板（PowerShell）**：

```powershell
Write-Output "<任务说明、设计路径、边界约束与验收标准>" | & "C:\Program Files\WindowsApps\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\app\resources\codex.exe" exec -C d:\Timaeus -m gpt-6.2-sol -c 'model_reasoning_effort="medium"' -c 'approval_policy="never"' -s danger-full-access --json -
```
