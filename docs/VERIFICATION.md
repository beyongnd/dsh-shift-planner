# 验证记录

本文件如实记录 `dsh-shift-planner` 0.1.0 做过哪些验证、没有做哪些验证。验证日期：2026-12-24。

## 环境

| 项目 | 取值 |
|---|---|
| DSH | 0.3.0-rc.4（`@deepseek-ai/dsh`、`@deepseek-ai/dsh-tools` 同版本） |
| Node | 22.x |
| 安装方式 | 隔离的 `DSH_HOME`，分别安装到 `web` 与 `headless` 两个 profile |
| 操作系统 | Windows |

隔离环境只影响“把插件装进宿主”这一类检查；宿主本身是真实的 DSH 发行包，没有使用替身。

## 已验证

### 1. 单元测试（32 项，全部通过）

`node --test "test/*.test.js"`

| 文件 | 覆盖内容 |
|---|---|
| `test/model.test.js` | 日期与时间解析（含跨零点）、星期写法、需求校验逐项报错、岗位与人数生成、技能与可用时间过滤、固定安排冲突提示 |
| `test/solver.test.js` | 可行周排满且无硬约束；工时均衡；同种子结果可复现；技能、休息时长、周上限、连续天数、周末上限各自生效；过度约束时给出空缺原因；技能缺口说明；偏好与目标工时；搜索预算与停止原因 |
| `test/export.test.js` | xlsx 为合法 ZIP 且含四张带样式的表； csv 带 BOM；ics 每个班次一个事件、跨零点班次次日结束、长行按 UTF-8 边界折行；html 自包含；markdown 与文本视图；英文表头；导出结果可经 JSON 往返后再次导出 |
| `test/plugin.test.js` | 配置默认值与非法值；两个工具与 `/roster` 命令的注册；非法请求返回可读错误；方案存储保留最近 12 份并在文件损坏后恢复 |

### 2. 真实 `@deepseek-ai/dsh-tools` 校验（16 项，全部通过）

`node scripts/verify/real-tools.mjs --store <含 @deepseek-ai+dsh-tools@… 的 pnpm store 目录>`

- 两个工具的参数 schema 与输出 schema 都在 DSH 支持的 JSON Schema 子集内。
- 求解成功、求解失败、导出成功、导出失败四种输出都能通过输出 schema 校验。
- 完整请求参数 0 处违规；非法 effort、缺少导出格式、不支持的格式、人员列表类型错误、未知字段、缺日期的请假对象、越界星期，均在执行前被拒绝。

这一步发现了开发中的一个真实问题：最初 `timeOff` 与 `days` 用 `type` 数组表示联合类型，真实 `dsh-tools` 不接受，现已改为 `oneOf`。

### 3. 真实宿主加载

- `web` profile 安装后，通过宿主的 `pluginManager/listPlugins` 接口查询，插件状态为 `enabled: true`、`fiberPhase: "active"`，无错误信息。
- `headless` profile 安装后可正常启动。

### 4. 真实 agent 回合（模型由本地替身服务代替）

在 `headless` profile 中，用配置覆盖层把模型路由到本地的 OpenAI 兼容替身服务（`scripts/verify/mock-llm.mjs`、`scripts/verify/mock-patch.yml`），跑通一次完整回合：

| 步骤 | 观察到的结果 |
|---|---|
| 模型收到的工具列表 | 包含 `roster_solve` 与 `roster_export`，与 DSH 内置工具并列 |
| 调用 `roster_solve`（3 人、3 天、早晚两班、王五 1 月 5 日请假） | 排班完成，6/6 个岗位排满，0 处冲突；王五 1 月 5 日为休息；同时写出 xlsx |
| 模型看到的工具结果 | 是渲染后的排班表文本（人员 × 日期矩阵与工时表），不是原始 JSON |
| 调用 `roster_export`（csv） | 导出成功，返回文件路径与字节数 |
| 回合结束 | 状态 `completed`，进程退出码 0 |

导出的文件另行回读确认：

- xlsx：用 openpyxl 打开，含“按日排班、按人排班、人员统计、冲突与规则”四张表，表头冻结在第二行，内容与 csv 一致。
- csv：带 BOM，6 行班次记录，缺口列全为 0。

复现命令（在隔离的 `DSH_HOME` 下，先启动替身服务，并设置环境变量 `MOCK_LLM_API_KEY` 为任意非空值）：

```sh
node scripts/verify/mock-llm.mjs
dsh --profile headless --patch scripts/verify/mock-patch.yml --approval-policy never --json "帮我排一周的班"
```

当前工作目录下会生成 `mock-log.jsonl`（替身服务收到的每个请求）和 `round-out/`（导出文件）。

### 5. 发布检查与打包

- `node scripts/scan.mjs`：清单、补丁文件、lib 为纯 JavaScript、多语言文件齐全；发布文件经 8 条规则扫描无密钥、无个人主目录路径、无邮箱。退出码 0。
- `npm pack` 可生成压缩包。

## 未验证

以下事项没有做过验证，使用前请知悉：

1. **真实大模型没有参与。** 回合中的“模型”是按脚本返回固定工具调用的本地服务。它证明了宿主接受工具定义、把工具下发给模型、执行调用并把结果送回模型这一整条链路，但没有检验真实模型是否能读懂工具描述、把用户的自然语言需求正确整理成 `problem` 参数、或在有冲突时向用户复述说明。这部分效果依赖所用的模型。
2. **只在隔离环境安装过。** 没有在日常使用的 DSH 用户目录中安装，也没有在 DSH 的图形界面里查看过插件卡片与名称显示。
3. **没有用 Excel 或 WPS 人工打开过 xlsx。** 只做了 openpyxl 回读与 ZIP 结构检查。
4. **ics 没有导入过真实的日历客户端。** 只做了文本层面的断言。
5. **html 打印页没有做过视觉检查。** 只断言了页面包含排班矩阵与冲突列表。
6. **没有做大规模压力测试。** 已验证的最大示例是两周病区（34 个岗位）。更大规模（例如数十人、一个月）的求解时间与排满率没有测量。
7. **只在 Windows 上运行过。**
