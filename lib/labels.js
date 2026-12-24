/**
 * UI strings for dsh-shift-planner (Chinese by default, English when asked).
 * @module dsh-shift-planner/labels
 */
const ZH = {
  weekdayPrefix: '周',
  saturday: '周六', sunday: '周日', monday: '周一', tuesday: '周二', wednesday: '周三', thursday: '周四', friday: '周五',
  week: '第 {n} 周',
  shift: '班',
  rest: '休',
  closed: '休',
  sheetDay: '按日排班', sheetStaff: '按人排班', sheetStats: '人员统计', sheetIssues: '冲突与规则',
  date: '日期', weekday: '星期', shift: '班次', time: '时间', need: '需求人数', filled: '已排', staff: '人员', missing: '缺口',
  name: '人员', totalHours: '合计工时', totalShifts: '班次合计', weekends: '周末班次', holidays: '节假日班次', prefer: '偏好命中', avoid: '违反回避',
  hours: '工时', shifts: '班次', target: '目标工时', note: '备注',
  coverage: '覆盖率', hard: '硬约束冲突', soft: '软约束代价', elapsed: '求解用时', seed: '随机种子', effort: '搜索强度',
  none: '无',
  summary: '排班概要', rules: '生效规则', violations: '冲突清单', warnings: '提示',
  rosterTitle: '排班表',
  ruleMinRest: '两班之间最少休息', ruleOneShift: '每人每天最多一个班次', ruleConsecutive: '最多连续工作天数', ruleWeekStart: '一周从周几开始',
  ruleFairness: '工时均衡权重', rulePreference: '偏好权重', ruleWeekend: '均衡周末班次',
  hoursUnit: '小时', daysUnit: '天', yes: '是', no: '否', people: '人', times: '次',
}

const EN = {
  weekdayPrefix: '',
  saturday: 'Sat', sunday: 'Sun', monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri',
  week: 'Week {n}',
  shift: '', rest: 'off',
  closed: 'closed',
  sheetDay: 'By day', sheetStaff: 'By person', sheetStats: 'Staff stats', sheetIssues: 'Conflicts & rules',
  date: 'Date', weekday: 'Day', shift: 'Shift', time: 'Time', need: 'Needed', filled: 'Assigned', staff: 'Staff', missing: 'Open',
  name: 'Person', totalHours: 'Total hours', totalShifts: 'Shifts', weekends: 'Weekend shifts', holidays: 'Holiday shifts', prefer: 'Preference hits', avoid: 'Avoid violations',
  hours: 'Hours', shifts: 'Shifts', target: 'Target hours', note: 'Note',
  coverage: 'Coverage', hard: 'Hard conflicts', soft: 'Soft cost', elapsed: 'Solve time', seed: 'Seed', effort: 'Effort',
  none: 'none',
  summary: 'Summary', rules: 'Active rules', violations: 'Conflicts', warnings: 'Notes',
  rosterTitle: 'Shift roster',
  ruleMinRest: 'Minimum rest between shifts', ruleOneShift: 'At most one shift per person per day', ruleConsecutive: 'Maximum consecutive working days', ruleWeekStart: 'Week starts on',
  ruleFairness: 'Fairness weight', rulePreference: 'Preference weight', ruleWeekend: 'Balance weekends',
  hoursUnit: 'h', daysUnit: 'days', yes: 'yes', no: 'no', people: '', times: '',
}

const WEEKDAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** Translation function for a locale: `t('zh')('week', { n: 2 })`. */
export function translator(locale) {
  const table = locale === 'en' ? EN : ZH
  return (key, params = {}) => {
    const template = table[key] ?? key
    return template.replace(/\{(\w+)\}/g, (_match, name) => String(params[name] ?? ''))
  }
}

/** "周一" / "Mon" for a 0–6 day-of-week. */
export function dayName(dow, t) {
  return t(WEEKDAY_KEYS[dow])
}
