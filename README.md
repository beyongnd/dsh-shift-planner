# dsh-shift-planner

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

DeepSeek Harness（DSH）的**自动排班**插件。把人员、技能、可用时间、请假、班次需求和休息规则交给它，得到一份尽量公平、并且满足全部硬约束的排班表；排不下的地方会逐条说明原因，并可直接导出 Excel、CSV、日历、打印页和 Markdown。

适用于门店排班、值班表、护士/医生排班、客服轮班、餐厅后厨等「按班次给人排班」的场景。纯算法、零依赖、不联网。

## 安装

```bash
# 直接从 GitHub 安装（profile 按你的环境填 web / headless / tui 等）
dsh plugin --profile web add github:beyongnd/dsh-shift-planner

# 或使用 Release 里的安装包（v0.1.0）
dsh plugin --profile web add https://github.com/beyongnd/dsh-shift-planner/releases/download/v0.1.0/dsh-shift-planner-0.1.0.tgz

# 本地目录安装
dsh plugin --profile web add <本目录的绝对路径>

# 发布到 npm 之后（目前尚未发布）
dsh plugin --profile web add dsh-shift-planner
```

> 仓库：<https://github.com/beyongnd/dsh-shift-planner>（MIT，社区插件，与 DeepSeek 官方无关）  
> DSH Desktop 的 `desktop` profile 由桌面应用管理，请在应用内「插件 → 添加」填写包名或本地目录。

要求 DSH `>=0.3.0-alpha.1 <0.4.0-0`，Node `>=22.19`。

## 快速开始

装好后直接在对话里描述需求：

> 帮我排一下 1 月 4 日到 1 月 10 日的班。班次有早班 08:00–14:00、晚班 14:00–20:00，各需要 1 人。员工有张三、李四、王五，每人每周最多 24 小时。王五周末才有空，李四尽量排早班，张三周五请假。

DSH 会把它整理成结构化需求并调用 `roster_solve`，返回排班表、每人的工时统计和冲突说明。接着可以说：

- 「导出 Excel」→ 生成 `.xlsx`（按日、按人、人员统计、冲突与规则四张表）
- 「导出成日历文件」→ `.ics`，可导入手机日历，每个班次一个事件
- 「打印一份」→ `.html`，浏览器打开即可打印
- 「赵六也加进来，周三多排一个人」→ 在上一次的需求上修改后重新排

也可以用 `/roster` 查看最近一次的排班表，`/roster export xlsx` 导出，`/roster list` 列出已保存的方案。

## 需求怎么写

| 字段 | 说明 |
|---|---|
| `from` / `to` 或 `dates` | 排班日期范围，或不连续的日期列表（一次最多 92 天） |
| `staff[]` | 人员：`id`（必填）、`name`、`skills`、`availability`（可上班的时间段）、`timeOff`（请假）、`maxHoursPerWeek`、`maxShiftsPerWeek`、`minHoursPerWeek`、`targetHours`、`minRestHours`、`maxConsecutiveDays`、`maxWeekends`、`prefer` / `avoid` |
| `shifts[]` | 班次：`id`、`start`、`end`（必填）、`headcount`、`weekendHeadcount`、`holidayHeadcount`、`skill`、`days`、`dates`、`exceptDates` |
| `rules` | 全局规则：`minRestHours`（默认 11）、`oneShiftPerDay`（默认 true）、`maxConsecutiveDays`（默认 6）、`weekStart`、`fairness`、`preferenceWeight`、`balanceWeekends` |
| `holidays` / `closed` | 节假日（按 `holidayHeadcount` 排人）、放假或停业日期（当天不排班） |
| `pinned[]` | 已经定好、不允许改动的班次：`date`、`shiftId`、`staffId` |

完整示例见 [`examples/`](examples)。

### 硬约束（必须满足）

岗位人数 · 技能 · 可用时间 · 请假 · 两班之间的休息时间（含跨零点的夜班）· 每人每天最多一个班次 · 每周工时与班次上限 · 连续工作天数 · 周末上班天数上限 · 固定安排

### 软约束（尽量满足）

工时均衡（可按 `targetHours` 给每个人不同的目标）· 周末班次均衡 · `prefer` / `avoid` · 每周最少工时

需求本身无法满足时（例如人手不够），插件不会报错了事，而是排出剩余可排的部分，并列出每个空缺的原因，例如：

> 2027-01-04（周一）晚班 缺 1 人（需求 2 人）；可排人员受限：张三（当天已有班次）、李四（本周工时已达上限）

## 导出格式

| 格式 | 内容 |
|---|---|
| `xlsx` | 四张表：按日排班、按人排班（每人一行、每天一列）、人员统计、冲突与规则；带表头样式、冻结首行、周末底色 |
| `csv` | 按日明细，带 UTF-8 BOM，Excel 直接打开不乱码 |
| `ics` | 每人每个班次一个日历事件，夜班自动跨到次日 |
| `html` | 自包含的排班页，按班次着色，可直接打印（A4 横向） |
| `md` | 人员 × 日期的排班表、每日明细、冲突清单 |

## 工具与命令

| 名称 | 类型 | 作用 |
|---|---|---|
| `roster_solve` | 工具 | 求解排班需求；可在同一次调用里用 `exportFormats` 直接导出 |
| `roster_export` | 工具 | 把已保存的方案导出为 `xlsx` / `csv` / `ics` / `html` / `md` |
| `/roster` | 命令 | 查看最近排班表、`list` 列出方案、`export <格式> [路径]` 导出 |

求解参数：`effort`（`fast` / `balanced` / `thorough`）、`seed`（同一需求与种子得到相同的排班表）。

## 配置

在 profile 的 `cordis.patch.yml` 中覆盖：

```yaml
- id: dsh-shift-planner
  config:
    defaultEffort: balanced   # 默认搜索强度：fast / balanced / thorough
    exportDir: ''             # 导出文件的默认目录，留空为 DSH 进程的当前工作目录
```

不配置也能加载。已保存的方案位于 `$DSH_HOME/dsh-shift-planner/plans.json`（保留最近 12 份）。

## 已知限制

- 排班是启发式搜索，不保证全局最优；复杂排班可用 `effort: thorough` 或换个 `seed` 对比。
- 时间一律按 naive 的本地日历时间处理，不做时区换算。
- `.ics` 使用本地浮动时间，不含时区信息。
- 只支持「按班次排班」；按小时弹性排班、按任务派工不在范围内。

## 开发

```bash
npm test          # node:test 单元测试
npm run scan      # 发布前检查（清单、纯 JS、敏感信息扫描）
npm run check     # 两者都跑
```

验证记录见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。

## License

[MIT](LICENSE)
