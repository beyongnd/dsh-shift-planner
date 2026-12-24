/**
 * Result assembly for dsh-shift-planner.
 *
 * Turns a solver solution into the JSON "plan" that the tools return, the
 * exports render and the plan store persists, and explains every remaining
 * conflict in words: which seat is open, and for each person who could have
 * taken it, which rule stood in the way.
 * @module dsh-shift-planner/report
 */
import { dayName, translator } from './labels.js'
import { formatClock, formatDayNumber, weekdayLabel } from './model.js'

const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六']

function round1(value) {
  return Math.round(value * 10) / 10
}

function shiftLabel(slot) {
  return `${slot.date.date}（${weekdayLabel(slot.date.dow)}）${slot.shift.id}`
}

function shortDate(date) {
  return date.slice(5)
}

/** Why `member` cannot take `slot` given the rest of the plan (checked one rule at a time). */
function blockers(problem, state, slot, member) {
  const person = problem.staff[member]
  const list = [...state.staffSlots[member]]
  const reasons = []
  let overlaps = false
  let sameDay = false
  for (const other of list) {
    const otherSlot = problem.slots[other]
    if (otherSlot.date.dn === slot.date.dn && otherSlot.shift.id === slot.shift.id) continue
    if (slot.date.dn === otherSlot.date.dn) {
      const overlap = slot.shift.start < otherSlot.shift.end && otherSlot.shift.start < slot.shift.end
      if (overlap) { overlaps = true; sameDay = true } else if (problem.rules.oneShiftPerDay) sameDay = true
    } else {
      // A shift ending after midnight can run into a shift on the next day.
      const first = slot.date.dn < otherSlot.date.dn ? slot : otherSlot
      const second = first === slot ? otherSlot : slot
      if (first.shift.end - 1440 > second.shift.start) overlaps = true
    }
  }
  if (overlaps) reasons.push('overlap')
  else if (sameDay) reasons.push('same-day')
  else {
    const start = slot.date.dn * 1440 + slot.shift.start
    const end = start + slot.shift.minutes
    for (const other of list) {
      const otherSlot = problem.slots[other]
      const otherStart = otherSlot.date.dn * 1440 + otherSlot.shift.start
      const otherEnd = otherStart + otherSlot.shift.minutes
      const gap = otherStart >= end ? otherStart - end : start - otherEnd
      if (gap < person.minRestHours * 60) { reasons.push('rest'); break }
    }
  }
  const week = slot.date.week
  let weekHours = 0
  let weekShifts = 0
  let weekends = 0
  const dates = new Set()
  for (const other of list) {
    const otherSlot = problem.slots[other]
    if (otherSlot.date.week === week) { weekHours += otherSlot.shift.minutes / 60; weekShifts += 1 }
    if (otherSlot.date.weekend) dates.add(otherSlot.date.dn)
  }
  weekends = dates.size
  if (person.maxHoursPerWeek !== null && weekHours + slot.shift.minutes / 60 > person.maxHoursPerWeek + 1e-9) reasons.push('hours')
  if (person.maxShiftsPerWeek !== null && weekShifts + 1 > person.maxShiftsPerWeek) reasons.push('shifts')
  if (person.maxWeekends !== null && slot.date.weekend && weekends + 1 > person.maxWeekends) reasons.push('weekends')
  const working = new Set(list.map(other => problem.slots[other].date.dn))
  working.add(slot.date.dn)
  let run = 1
  for (let dn = slot.date.dn - 1; working.has(dn); dn -= 1) run += 1
  for (let dn = slot.date.dn + 1; working.has(dn); dn += 1) run += 1
  if (run > person.maxConsecutiveDays) reasons.push('consecutive')
  return reasons.length === 0 ? ['other'] : reasons
}

const REASON_TEXT = {
  zh: { 'same-day': '当天已有班次', overlap: '时间重叠', rest: '休息时间不足', hours: '本周工时已达上限', shifts: '本周班次数已达上限', weekends: '周末班次已达上限', consecutive: '连续工作天数将超限', other: '受其他规则限制' },
  en: { 'same-day': 'already has a shift that day', overlap: 'overlapping shift', rest: 'not enough rest', hours: 'weekly hours cap reached', shifts: 'weekly shift cap reached', weekends: 'weekend cap reached', consecutive: 'consecutive-day cap', other: 'blocked by other rules' },
}

/** Human text for one violation. */
export function violationMessage(violation, locale = 'zh') {
  const reason = (code) => (REASON_TEXT[locale] ?? REASON_TEXT.zh)[code] ?? code
  const d = violation.detail ?? {}
  const who = violation.name ?? violation.staffId ?? ''
  switch (violation.type) {
    case 'uncovered': {
      const head = locale === 'en'
        ? `${d.date} ${d.shiftId}: ${d.missing} of ${d.need} seats open`
        : `${d.date}（${dayName(d.dow ?? 0, translator(locale))}）${d.shiftId} 缺 ${d.missing} 人（需求 ${d.need} 人）`
      if (d.eligible === 0) return `${head}：没有符合技能、可用时间和请假要求的人员`
      if (d.eligible < d.need) {
        return `${head}：符合技能、可用时间和请假要求的只有 ${d.eligible} 人${d.skill ? `（需要技能「${d.skill}」）` : ''}`
      }
      const parts = (d.blocked ?? []).map(item => `${item.name}（${item.reasons.map(reason).join('、')}）`)
      return parts.length === 0 ? head : `${head}；可排人员受限：${parts.join('、')}`
    }
    case 'overlap':
      return locale === 'en'
        ? `${who}: ${d.date} shifts overlap (${d.shifts})`
        : `${who}：${d.date} 的班次时间重叠（${d.shifts}）`
    case 'same-day':
      return locale === 'en' ? `${who}: ${d.count} shifts on ${d.date}` : `${who}：${d.date} 一天排了 ${d.count} 个班次`
    case 'rest':
      return locale === 'en'
        ? `${who}: only ${d.gap}h off between ${d.prevDate} ${d.prevShift} and ${d.date} ${d.shiftId} (minimum ${d.required}h)`
        : `${who}：${d.prevDate} ${d.prevShift} 结束后到 ${d.date} ${d.shiftId} 仅休息 ${d.gap} 小时（要求 ${d.required} 小时）`
    case 'max-hours':
      return locale === 'en' ? `${who}: week ${d.week} has ${d.hours}h, above the ${d.limit}h cap` : `${who}：第 ${d.week} 周工时 ${d.hours} 小时，超过每周 ${d.limit} 小时上限`
    case 'max-shifts':
      return locale === 'en' ? `${who}: week ${d.week} has ${d.count} shifts, above the cap of ${d.limit}` : `${who}：第 ${d.week} 周排了 ${d.count} 个班次，超过每周 ${d.limit} 班上限`
    case 'max-consecutive':
      return locale === 'en' ? `${who}: works ${d.days} days in a row from ${d.from} to ${d.to} (maximum ${d.limit})` : `${who}：${d.from} 至 ${d.to} 连续工作 ${d.days} 天，超过 ${d.limit} 天上限`
    case 'max-weekends':
      return locale === 'en' ? `${who}: ${d.count} weekend days, above the cap of ${d.limit}` : `${who}：本期周末上班 ${d.count} 天，超过 ${d.limit} 天上限`
    case 'min-hours':
      return locale === 'en' ? `${who}: week ${d.week} has only ${d.hours}h (hoped for ${d.target}h)` : `${who}：第 ${d.week} 周仅 ${d.hours} 小时，低于期望的 ${d.target} 小时`
    default:
      return violation.message ?? violation.type
  }
}

/**
 * Build the plan object.
 * @param {object} problem normalized problem from `buildProblem`
 * @param {ReturnType<ReturnType<import('./solver.js').createSolver>['solve']>} solution
 * @param {{ planId: string, createdAt: string, effort: string, seed: number, warnings?: string[], request?: object }} meta
 */
export function buildResult(problem, solution, meta) {
  const { staff, slots, weeks } = problem
  const seated = slots.map(() => [])
  for (const slot of slots) {
    for (let pos = 0; pos < solution.need[slot.index]; pos += 1) {
      const member = solution.assign[solution.base[slot.index] + pos]
      if (member >= 0) seated[slot.index].push(member)
    }
  }

  const violations = []
  const staffReport = staff.map((person, member) => {
    const list = [...solution.staffSlots[member]].sort((a, b) => slots[a].date.dn - slots[b].date.dn || slots[a].shift.start - slots[b].shift.start)
    const perWeek = weeks.map(week => ({ hours: 0, shifts: 0 }))
    let preferHits = 0
    let avoidHits = 0
    let holidays = 0
    const weekendDates = new Set()
    let hours = 0
    for (const s of list) {
      const slot = slots[s]
      hours += slot.shift.minutes / 60
      perWeek[slot.date.week - problem.minWeek].hours += slot.shift.minutes / 60
      perWeek[slot.date.week - problem.minWeek].shifts += 1
      const preference = problem.preference[member * problem.shifts.length + slot.shift.index]
      if (preference === 1) preferHits += 1
      if (preference === -1) avoidHits += 1
      if (slot.date.holiday) holidays += 1
      if (slot.date.weekend) weekendDates.add(slot.date.dn)
    }

    // hard / soft rule check, reported per rule
    for (let k = 0; k < list.length; k += 1) {
      const slot = slots[list[k]]
      for (let j = 0; j < k; j += 1) {
        const previous = slots[list[j]]
        if (slot.date.dn === previous.date.dn && slot.shift.id === previous.shift.id) continue
        const start = slot.date.dn * 1440 + slot.shift.start
        const end = start + slot.shift.minutes
        const previousStart = previous.date.dn * 1440 + previous.shift.start
        const previousEnd = previousStart + previous.shift.minutes
        if (start < previousEnd && previousStart < end) {
          if (start >= previousStart) violations.push({ type: 'overlap', severity: 'error', staffId: person.id, date: slot.date.date, shiftId: slot.shift.id, detail: { date: slot.date.date, shifts: `${previous.shift.id}、${slot.shift.id}` } })
        } else if (problem.rules.oneShiftPerDay && slot.date.dn === previous.date.dn) {
          const count = list.filter(other => slots[other].date.dn === slot.date.dn).length
          violations.push({ type: 'same-day', severity: 'error', staffId: person.id, date: slot.date.date, shiftId: slot.shift.id, detail: { date: slot.date.date, count } })
          break
        } else {
          const gap = (start >= previousEnd ? start - previousEnd : previousStart - end) / 60
          if (gap < person.minRestHours) {
            const later = start >= previousEnd ? slot : previous
            const earlier = start >= previousEnd ? previous : slot
            violations.push({ type: 'rest', severity: 'error', staffId: person.id, date: later.date.date, shiftId: later.shift.id, detail: { date: later.date.date, shiftId: later.shift.id, prevDate: earlier.date.date, prevShift: earlier.shift.id, gap: round1(gap), required: person.minRestHours } })
          }
        }
      }
    }
    weeks.forEach((week, index) => {
      const entry = perWeek[index]
      if (entry.shifts === 0) return
      if (person.maxHoursPerWeek !== null && entry.hours > person.maxHoursPerWeek + 1e-9) violations.push({ type: 'max-hours', severity: 'error', staffId: person.id, detail: { week: index + 1, hours: round1(entry.hours), limit: person.maxHoursPerWeek } })
      if (person.maxShiftsPerWeek !== null && entry.shifts > person.maxShiftsPerWeek) violations.push({ type: 'max-shifts', severity: 'error', staffId: person.id, detail: { week: index + 1, count: entry.shifts, limit: person.maxShiftsPerWeek } })
      if (person.minHoursPerWeek !== null && entry.hours < person.minHoursPerWeek - 1e-9) violations.push({ type: 'min-hours', severity: 'warn', staffId: person.id, detail: { week: index + 1, hours: round1(entry.hours), target: person.minHoursPerWeek } })
    })
    if (perWeek.every(entry => entry.shifts === 0) && person.minHoursPerWeek !== null) {
      violations.push({ type: 'min-hours', severity: 'warn', staffId: person.id, detail: { week: 0, hours: 0, target: person.minHoursPerWeek } })
    }
    const working = [...new Set(list.map(s => slots[s].date.dn))].sort((a, b) => a - b)
    let runStart = working[0]
    for (let index = 1; index <= working.length; index += 1) {
      if (index < working.length && working[index] === working[index - 1] + 1) continue
      const days = working[index - 1] - runStart + 1
      if (days > person.maxConsecutiveDays) violations.push({ type: 'max-consecutive', severity: 'error', staffId: person.id, detail: { from: formatDayNumber(runStart), to: formatDayNumber(working[index - 1]), days, limit: person.maxConsecutiveDays } })
      runStart = working[index]
    }
    const weekendDays = weekendDates.size
    if (person.maxWeekends !== null && weekendDays > person.maxWeekends) violations.push({ type: 'max-weekends', severity: 'error', staffId: person.id, detail: { count: weekendDays, limit: person.maxWeekends } })

    return {
      id: person.id,
      name: person.name,
      hours: round1(hours),
      shifts: list.length,
      weekends: weekendDays,
      holidays,
      preferHits,
      avoidHits,
      weeks: perWeek.map((entry, index) => ({ week: index + 1, from: weeks[index].from, to: weeks[index].to, hours: round1(entry.hours), shifts: entry.shifts })),
      note: [
        person.maxHoursPerWeek === null ? '' : `每周≤${person.maxHoursPerWeek}h`,
        person.maxShiftsPerWeek === null ? '' : `每周≤${person.maxShiftsPerWeek}班`,
        person.targetHours === null ? '' : `目标${person.targetHours}h/周`,
      ].filter(Boolean).join('，'),
    }
  })

  // open seats and why nobody could take them
  let open = 0
  const state = { staffSlots: solution.staffSlots }
  for (const slot of slots) {
    const missing = slot.need - seated[slot.index].length
    if (missing <= 0) continue
    open += missing
    const eligible = staff.filter(person => problem.eligible[slot.index * staff.length + person.index] === 1)
    const blocked = eligible
      .filter(person => !seated[slot.index].includes(person.index))
      .map(person => ({ name: person.name, reasons: blockers(problem, state, slot, person.index) }))
    violations.push({
      type: 'uncovered', severity: 'error', date: slot.date.date, shiftId: slot.shift.id,
      detail: { date: slot.date.date, dow: slot.date.dow, shiftId: slot.shift.id, need: slot.need, missing, eligible: eligible.length, skill: slot.shift.skill, blocked },
    })
  }
  const names = new Map(staff.map(person => [person.id, person.name]))
  for (const violation of violations) {
    if (violation.staffId !== undefined) violation.name = names.get(violation.staffId)
    violation.message = violationMessage(violation, 'zh')
  }

  const days = problem.dates.map(date => ({
    date: date.date,
    dow: date.dow,
    weekday: weekdayLabel(date.dow),
    weekend: date.weekend,
    holiday: date.holiday,
    closed: !slots.some(slot => slot.date.dn === date.dn),
    slots: slots.filter(slot => slot.date.dn === date.dn).map(slot => ({
      shiftId: slot.shift.id,
      start: formatClock(slot.shift.start),
      end: formatClock(slot.shift.clockEnd),
      need: slot.need,
      staff: seated[slot.index].map(member => ({ id: staff[member].id, name: staff[member].name })),
      missing: slot.need - seated[slot.index].length,
    })),
  }))

  const positions = problem.positions
  const filled = positions - open
  const requiredHours = round1(slots.reduce((sum, slot) => sum + (slot.shift.minutes * slot.need) / 60, 0))
  const spanWeeks = weeks.reduce((sum, week) => sum + week.days, 0) / 7
  // 0 when at least one person has no weekly hours cap (capacity cannot be estimated).
  const capacityHours = staff.every(person => person.maxHoursPerWeek !== null)
    ? round1(staff.reduce((sum, person) => sum + person.maxHoursPerWeek, 0) * spanWeeks)
    : 0

  const daysList = problem.dates
  return {
    planId: meta.planId,
    createdAt: meta.createdAt,
    from: daysList[0].date,
    to: daysList[daysList.length - 1].date,
    days,
    shifts: problem.shifts.map(shift => ({ id: shift.id, start: formatClock(shift.start), end: formatClock(shift.clockEnd), hours: round1(shift.minutes / 60), skill: shift.skill })),
    staff: staffReport,
    violations,
    warnings: meta.warnings ?? [],
    rules: {
      minRestHours: problem.rules.minRestHours,
      oneShiftPerDay: problem.rules.oneShiftPerDay,
      maxConsecutiveDays: problem.rules.maxConsecutiveDays,
      weekStart: problem.rules.weekStart,
      fairness: problem.rules.fairness,
      preferenceWeight: problem.rules.preferenceWeight,
      balanceWeekends: problem.rules.balanceWeekends,
    },
    summary: {
      days: daysList.length,
      slots: slots.length,
      positions,
      filled,
      open,
      coveragePct: positions === 0 ? 100 : Math.round((filled / positions) * 1000) / 10,
      requiredHours,
      capacityHours,
      holidays: problem.holidaysInput,
      closed: problem.closedInput,
    },
    solver: {
      effort: meta.effort,
      seed: meta.seed,
      iterations: solution.iterations,
      restarts: solution.restarts,
      stoppedBy: solution.stoppedBy,
      elapsedMs: solution.elapsedMs,
      hard: solution.hard,
      soft: round1(solution.soft * 100) / 100,
    },
  }
}

function shortCell(day, staffId, result) {
  for (const slot of day.slots) {
    if (slot.staff.some(person => person.id === staffId)) return slot.shiftId
  }
  return ''
}

/** Compact text view for the model and the slash command. */
export function renderText(result, locale = 'zh') {
  const lines = []
  const staffIds = result.staff.map(person => person.id)
  lines.push(`## ${locale === 'en' ? 'Roster' : '排班表'} ${result.from} ~ ${result.to}`)
  lines.push(`${locale === 'en' ? 'Coverage' : '覆盖率'} ${result.summary.filled}/${result.summary.positions} (${result.summary.coveragePct}%) · ${locale === 'en' ? 'conflicts' : '冲突'} ${result.violations.filter(v => v.severity === 'error').length} · planId ${result.planId}`)
  lines.push('')
  const header = ['人员', ...result.days.map(day => shortDate(day.date))]
  lines.push(`| ${header.join(' | ')} |`)
  lines.push(`|${header.map(() => '---').join('|')}|`)
  for (const person of result.staff) {
    const cells = result.days.map(day => shortCell(day, person.id, result) || (day.closed ? '—' : '休'))
    lines.push(`| ${person.name} | ${cells.join(' | ')} |`)
  }
  lines.push('')
  const weekCount = result.staff[0]?.weeks.length ?? 0
  lines.push(`| 人员 | 工时 | 班次 | 周末 |${Array.from({ length: weekCount }, (_, index) => ` 第${index + 1}周 `).join('|')}|`)
  lines.push('|---|---|---|---|' + Array.from({ length: weekCount }, () => '---').join('|') + '|')
  for (const person of result.staff) {
    lines.push(`| ${person.name} | ${person.hours} | ${person.shifts} | ${person.weekends} |${person.weeks.map(week => ` ${week.hours} `).join('|')}|`)
  }
  if (result.violations.length > 0) {
    lines.push('')
    lines.push(locale === 'en' ? 'Conflicts:' : '冲突：')
    for (const violation of result.violations.slice(0, 40)) lines.push(`- ${violationMessage(violation, locale)}`)
  }
  return lines.join('\n')
}
