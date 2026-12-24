/**
 * Model-facing tools for dsh-shift-planner.
 *
 * - `roster_solve`: turns the staff / shifts / rules JSON into a roster plan
 *   (and optionally writes export files in the same call).
 * - `roster_export`: writes a stored plan as xlsx / csv / ics / html / markdown.
 *
 * Both are plain DSH tool definitions (JSON Schema parameters and output) with
 * a text renderer so the model and the user see the roster grid directly.
 * @module dsh-shift-planner/tool
 */
import { renderText } from './report.js'

const EXPORT_ENUM = ['xlsx', 'csv', 'ics', 'html', 'md']

const DAYS_DESCRIPTION = '星期几（0=周日，1=周一 … 6=周六），可用数字或 mon/tue/wed/thu/fri/sat/sun、周一…周日。'

// DSH accepts only a subset of JSON Schema (type / oneOf / properties / required /
// additionalProperties / items / enum), so unions are written as oneOf.
const DAY_ITEM = {
  oneOf: [
    { type: 'string', description: 'mon / tue / wed / thu / fri / sat / sun，或 周一…周日。' },
    { type: 'integer', enum: [0, 1, 2, 3, 4, 5, 6], description: '0=周日，1=周一 … 6=周六。' },
  ],
}

const TIME_OFF_ITEM = {
  oneOf: [
    { type: 'string', description: '请假日期 YYYY-MM-DD。' },
    { type: 'object', additionalProperties: false, required: ['from', 'to'], description: '连续多天：from（含）到 to（含）。', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } } },
  ],
}

const DAY_RULE = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    days: { type: 'array', items: DAY_ITEM, description: `${DAYS_DESCRIPTION}省略表示每天。` },
    from: { type: 'string', description: '开始时间 HH:mm。' },
    to: { type: 'string', description: '结束时间 HH:mm，可跨零点写成 26:00（次日 02:00）。' },
  },
}

const PREFERENCE_RULE = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    days: { type: 'array', items: DAY_ITEM, description: `${DAYS_DESCRIPTION}` },
    shiftId: { type: 'string', description: '班次 id。' },
  },
}

const STAFF_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', description: '唯一标识（英文/拼音），如 zhangsan。' },
    name: { type: 'string', description: '显示姓名；省略时用 id。' },
    skills: { type: 'array', items: { type: 'string' }, description: '具备的技能；带 skill 的班次只排给具备该技能的人。' },
    availability: { type: 'array', items: DAY_RULE, description: '可上班的时间段；省略表示任何时间都可以。' },
    timeOff: { type: 'array', items: TIME_OFF_ITEM, description: '请假日期；连续多天可用 {from, to}。' },
    maxHoursPerWeek: { type: 'number', description: '每周最多工时（小时）。' },
    maxShiftsPerWeek: { type: 'number', description: '每周最多班次数。' },
    minHoursPerWeek: { type: 'number', description: '期望的每周最少工时（软约束，尽量满足）。' },
    targetHours: { type: 'number', description: '期望的每周工时；填写后排班会以此为目标分配。' },
    minRestHours: { type: 'number', description: '两个班次之间最少休息小时数（覆盖全局规则）。' },
    maxConsecutiveDays: { type: 'number', description: '最多连续工作天数（覆盖全局规则）。' },
    maxWeekends: { type: 'number', description: '本期最多周末上班天数。' },
    prefer: { type: 'array', items: PREFERENCE_RULE, description: '偏好的班次/星期（尽量满足）。' },
    avoid: { type: 'array', items: PREFERENCE_RULE, description: '想避开的班次/星期（尽量满足）。' },
  },
}

const SHIFT_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'start', 'end'],
  properties: {
    id: { type: 'string', description: '班次名称，如 早班、晚班、夜班。' },
    start: { type: 'string', description: '开始时间 HH:mm。' },
    end: { type: 'string', description: '结束时间 HH:mm，跨零点班次写成 26:00 这种形式。' },
    headcount: { type: 'number', description: '每个班次需要人数，默认 1。' },
    weekendHeadcount: { type: 'number', description: '周末需要人数（省略沿用 headcount；0 表示周末不开）。' },
    holidayHeadcount: { type: 'number', description: '节假日需要人数（省略沿用周末/默认人数）。' },
    skill: { type: 'string', description: '该班次要求的技能；省略表示任何人都可以。' },
    days: { type: 'array', items: DAY_ITEM, description: `${DAYS_DESCRIPTION}省略表示每天。` },
    dates: { type: 'array', items: { type: 'string' }, description: '只在这些日期开班（YYYY-MM-DD）。' },
    exceptDates: { type: 'array', items: { type: 'string' }, description: '这些日期不开班。' },
  },
}

const RULES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    minRestHours: { type: 'number', description: '两班之间最少休息小时数，默认 11。' },
    oneShiftPerDay: { type: 'boolean', description: '每人每天最多一个班次，默认 true。' },
    maxConsecutiveDays: { type: 'number', description: '最多连续工作天数，默认 6。' },
    weekStart: { type: 'string', enum: ['mon', 'sun'], description: '一周从周几开始算，默认 mon。' },
    fairness: { type: 'number', description: '工时均衡权重 0–10，默认 1。' },
    preferenceWeight: { type: 'number', description: '偏好权重 0–10，默认 0.3；越大越优先满足 prefer/avoid，越小越优先均衡工时。' },
    balanceWeekends: { type: 'boolean', description: '是否均衡周末班次，默认 true。' },
  },
}

export const SOLVE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['problem'],
  properties: {
    problem: {
      type: 'object',
      additionalProperties: false,
      required: ['staff', 'shifts'],
      description: '排班需求。日期用 from/to 或 dates 指定。',
      properties: {
        from: { type: 'string', description: '排班开始日期 YYYY-MM-DD（与 to 搭配）。' },
        to: { type: 'string', description: '排班结束日期 YYYY-MM-DD（含当天）。' },
        dates: { type: 'array', items: { type: 'string' }, description: '不连续的排班日期列表；与 from/to 二选一。' },
        staff: { type: 'array', items: STAFF_ITEM, description: '人员列表（至少 1 人）。' },
        shifts: { type: 'array', items: SHIFT_ITEM, description: '班次定义（至少 1 个）。' },
        rules: RULES_SCHEMA,
        holidays: { type: 'array', items: { type: 'string' }, description: '节假日日期；当天按 holidayHeadcount 排人。' },
        closed: { type: 'array', items: { type: 'string' }, description: '放假/停业日期，当天不排任何班次。' },
        pinned: {
          type: 'array',
          description: '已经定好、不允许改动的班次。',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['date', 'shiftId', 'staffId'],
            properties: { date: { type: 'string' }, shiftId: { type: 'string' }, staffId: { type: 'string' } },
          },
        },
      },
    },
    effort: { type: 'string', enum: ['fast', 'balanced', 'thorough'], description: '搜索强度：fast 快、balanced 均衡（默认）、thorough 更慢但更好。' },
    seed: { type: 'integer', description: '随机种子；同一需求与种子得到相同的排班表。' },
    exportFormats: { type: 'array', items: { type: 'string', enum: EXPORT_ENUM }, description: '求解后直接导出的格式（可选）。' },
    outputDir: { type: 'string', description: '导出文件的目录，默认当前工作目录。' },
  },
}

const BLOCKED_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'reasons'],
  properties: {
    name: { type: 'string' },
    reasons: { type: 'array', items: { type: 'string' } },
  },
}

const DETAIL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    date: { type: 'string' }, dow: { type: 'integer' }, shiftId: { type: 'string' }, need: { type: 'integer' }, missing: { type: 'integer' },
    eligible: { type: 'integer' }, skill: { type: 'string' }, blocked: { type: 'array', items: BLOCKED_ITEM }, shifts: { type: 'string' },
    count: { type: 'integer' }, prevDate: { type: 'string' }, prevShift: { type: 'string' }, gap: { type: 'number' }, required: { type: 'number' },
    week: { type: 'integer' }, hours: { type: 'number' }, limit: { type: 'number' }, days: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, target: { type: 'number' },
  },
}

const VIOLATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'severity', 'message'],
  properties: {
    type: { type: 'string', enum: ['uncovered', 'overlap', 'same-day', 'rest', 'max-hours', 'max-shifts', 'max-consecutive', 'max-weekends', 'min-hours'] },
    severity: { type: 'string', enum: ['error', 'warn'] },
    message: { type: 'string', description: '可直接读给用户听的说明。' },
    staffId: { type: 'string' },
    name: { type: 'string' },
    date: { type: 'string' },
    shiftId: { type: 'string' },
    detail: DETAIL_SCHEMA,
  },
}

const SLOT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['shiftId', 'start', 'end', 'need', 'staff', 'missing'],
  properties: {
    shiftId: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, need: { type: 'integer' },
    staff: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } },
    missing: { type: 'integer', description: '还没排到人的岗位数；0 表示已排满。' },
  },
}

const DAY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['date', 'dow', 'weekday', 'weekend', 'holiday', 'closed', 'slots'],
  properties: {
    date: { type: 'string' }, dow: { type: 'integer' }, weekday: { type: 'string' }, weekend: { type: 'boolean' }, holiday: { type: 'boolean' },
    closed: { type: 'boolean', description: '当天没有任何班次。' },
    slots: { type: 'array', items: SLOT_SCHEMA },
  },
}

const WEEK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['week', 'from', 'to', 'hours', 'shifts'],
  properties: { week: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, hours: { type: 'number' }, shifts: { type: 'integer' } },
}

const STAFF_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'hours', 'shifts', 'weekends', 'holidays', 'preferHits', 'avoidHits', 'weeks', 'note'],
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, hours: { type: 'number' }, shifts: { type: 'integer' }, weekends: { type: 'integer' },
    holidays: { type: 'integer' }, preferHits: { type: 'integer', description: '安排到偏好的班次数。' }, avoidHits: { type: 'integer', description: '被安排到想避开的班次数。' },
    weeks: { type: 'array', items: WEEK_SCHEMA }, note: { type: 'string', description: '该人员的上限与目标。' },
  },
}

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['planId', 'createdAt', 'from', 'to', 'days', 'shifts', 'staff', 'violations', 'warnings', 'rules', 'summary', 'solver'],
  properties: {
    planId: { type: 'string', description: '方案 id；导出或调整时用它引用。' },
    createdAt: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    days: { type: 'array', items: DAY_SCHEMA, description: '每天的班次与已排人员。' },
    shifts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'start', 'end', 'hours', 'skill'], properties: { id: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, hours: { type: 'number' }, skill: { type: 'string' } } } },
    staff: { type: 'array', items: STAFF_REPORT_SCHEMA, description: '每个人的工时、班次和每周分布。' },
    violations: { type: 'array', items: VIOLATION_SCHEMA, description: '未能满足的要求；error 为硬约束冲突，warn 为提示。' },
    warnings: { type: 'array', items: { type: 'string' } },
    rules: {
      type: 'object', additionalProperties: false,
      required: ['minRestHours', 'oneShiftPerDay', 'maxConsecutiveDays', 'weekStart', 'fairness', 'preferenceWeight', 'balanceWeekends'],
      properties: {
        minRestHours: { type: 'number' }, oneShiftPerDay: { type: 'boolean' }, maxConsecutiveDays: { type: 'number' }, weekStart: { type: 'string' },
        fairness: { type: 'number' }, preferenceWeight: { type: 'number' }, balanceWeekends: { type: 'boolean' },
      },
    },
    summary: {
      type: 'object', additionalProperties: false,
      required: ['days', 'slots', 'positions', 'filled', 'open', 'coveragePct', 'requiredHours', 'capacityHours', 'holidays', 'closed'],
      properties: {
        days: { type: 'integer' }, slots: { type: 'integer' }, positions: { type: 'integer', description: '需要安排的人次总数。' }, filled: { type: 'integer' },
        open: { type: 'integer', description: '空缺人次。' }, coveragePct: { type: 'number' }, requiredHours: { type: 'number' },
        capacityHours: { type: 'number', description: '所有人每周工时上限合计（已按周数折算）；有人没填 maxHoursPerWeek 时为 0，表示无法估算。' },
        holidays: { type: 'array', items: { type: 'string' } }, closed: { type: 'array', items: { type: 'string' } },
      },
    },
    solver: {
      type: 'object', additionalProperties: false,
      required: ['effort', 'seed', 'iterations', 'restarts', 'stoppedBy', 'elapsedMs', 'hard', 'soft'],
      properties: {
        effort: { type: 'string' }, seed: { type: 'integer' }, iterations: { type: 'integer' }, restarts: { type: 'integer' },
        stoppedBy: { type: 'string', enum: ['converged', 'stalled', 'iterations', 'time'] }, elapsedMs: { type: 'integer' },
        hard: { type: 'integer' }, soft: { type: 'number' },
      },
    },
  },
}

const EXPORT_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['format', 'path', 'bytes'],
  properties: { format: { type: 'string' }, path: { type: 'string' }, bytes: { type: 'integer' }, error: { type: 'string' } },
}

export const SOLVE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'message', 'errors', 'exports'],
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string', description: '一句话结论；失败时说明需求哪里有误。' },
    errors: { type: 'array', items: { type: 'string' }, description: '需求校验错误（成功时为空）。' },
    plan: PLAN_SCHEMA,
    exports: { type: 'array', items: EXPORT_ITEM_SCHEMA, description: '已写出的文件。' },
  },
}

export const EXPORT_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['format'],
  properties: {
    format: { type: 'string', enum: EXPORT_ENUM, description: 'xlsx 表格 / csv / ics 日历 / html 打印页 / md。' },
    planId: { type: 'string', description: '要导出的方案 id；省略为最近一次。' },
    path: { type: 'string', description: '文件路径或目录；省略写到当前工作目录，文件名自动生成。' },
    locale: { type: 'string', enum: ['zh', 'en'], description: '表头语言，默认中文。' },
  },
}

export const EXPORT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'planId', 'format', 'path', 'bytes', 'message'],
  properties: {
    ok: { type: 'boolean' }, planId: { type: 'string' }, format: { type: 'string' }, path: { type: 'string' }, bytes: { type: 'integer' }, message: { type: 'string' },
  },
}

const SOLVE_DESCRIPTION = [
  '自动排班：根据人员、技能、可用时间、请假、班次需求和休息规则，算出一份尽量公平且满足所有硬约束的排班表。',
  '何时使用：用户说「帮我排下周的班」「排一张值班表」「店里三个人怎么排班」「护士排班」等需要给人员分配班次的请求。',
  '怎么用：先用自然语言问清缺失的信息（日期范围、班次时间与人数、每人每周工时上限、请假、不能上班的时间），',
  '再把它们整理成 problem：staff 里每个人一个对象（id 必填），shifts 里每个班次一个对象（id/start/end 必填），日期用 from/to。',
  '硬约束（必须满足）：岗位人数、技能、可用时间、请假、休息时间、每周工时/班次上限、连续工作天数、固定安排；',
  '软约束（尽量满足）：工时均衡、targetHours、prefer/avoid、minHoursPerWeek。',
  '返回每天的排班表、每人工时统计，以及无法满足之处的说明（缺几个人、谁因为什么规则排不进去）。',
  '如果有 violations（severity=error），把 message 原文告诉用户，并建议放宽哪条规则；需要表格时传 exportFormats 或调用 roster_export。',
].join('')

const EXPORT_DESCRIPTION = [
  '把最近一次（或指定 planId）的排班表导出成文件。',
  '格式：xlsx（按日、按人、统计、冲突四张表，可直接用 Excel/WPS 打开）、csv、ics（可导入手机日历，每个班次一个事件）、html（可直接打印的排班页）、md。',
  '何时使用：用户说「导出 Excel」「发我一份排班表」「导入日历」「打印出来」。',
].join('')

/**
 * @param {{ service: ReturnType<import('./service.js').createService> }} deps
 */
export function createTools(deps) {
  const service = deps.service

  async function exportById(args) {
    const input = args !== null && typeof args === 'object' ? args : {}
    const written = service.exportById({ planId: input.planId, format: input.format, path: input.path, locale: input.locale })
    if (!written.ok) return { ok: false, planId: typeof input.planId === 'string' ? input.planId : '', format: String(input.format ?? ''), path: '', bytes: 0, message: written.error }
    return { ok: true, planId: written.planId, format: written.format, path: written.path, bytes: written.bytes, message: `已导出到 ${written.path}（${written.bytes} 字节）` }
  }

  return [
    {
      name: 'roster_solve',
      description: SOLVE_DESCRIPTION,
      parameters: SOLVE_PARAMETERS,
      output: {
        schema: SOLVE_OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: value.ok ? renderText(value.plan) : value.message }],
      },
      async execute(args) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const solved = await service.solve(input.problem, { effort: input.effort, seed: input.seed, exportFormats: input.exportFormats, outputDir: input.outputDir })
        if (!solved.ok) return { ok: false, message: solved.error, errors: solved.errors ?? [], exports: [] }
        const failed = solved.exports.filter(item => item.error)
        const message = solved.plan.violations.some(item => item.severity === 'error')
          ? `排班完成，但有 ${solved.plan.violations.filter(item => item.severity === 'error').length} 处硬约束冲突，详见 violations。`
          : `排班完成：${solved.plan.summary.filled}/${solved.plan.summary.positions} 个岗位全部排满，无硬约束冲突。`
        return {
          ok: true,
          message: failed.length > 0 ? `${message} 有 ${failed.length} 个文件导出失败。` : message,
          errors: [],
          plan: solved.plan,
          exports: solved.exports,
        }
      },
    },
    {
      name: 'roster_export',
      description: EXPORT_DESCRIPTION,
      parameters: EXPORT_PARAMETERS,
      output: {
        schema: EXPORT_OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args) {
        return exportById(args)
      },
    },
  ]
}
