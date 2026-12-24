/**
 * Problem model for dsh-shift-planner.
 *
 * Turns the JSON the agent writes (dates, staff, shifts, rules, pins) into a
 * normalized, validated problem and the flat list of shift slots to fill.
 * Everything here is dependency-free and timezone-free: dates are plain
 * calendar days (UTC arithmetic only), times are minutes past midnight.
 *
 * Input shape (keys marked * are required):
 *   dates: ['YYYY-MM-DD', …]            or  from* / to*: 'YYYY-MM-DD'
 *   staff*: [{ id*, name, skills, availability: [{ days, from, to }],
 *              timeOff, maxHoursPerWeek, maxShiftsPerWeek, minHoursPerWeek,
 *              targetHours, minRestHours, maxConsecutiveDays, maxWeekends,
 *              prefer / avoid: [{ days, shiftId }] }]
 *   shifts*: [{ id*, start*, end*, headcount, skill, days, dates, exceptDates,
 *               weekendHeadcount, holidayHeadcount }]
 *   rules: { minRestHours, oneShiftPerDay, maxConsecutiveDays, weekStart,
 *            fairness, preferenceWeight, balanceWeekends }
 *   holidays / closed: ['YYYY-MM-DD']
 *   pinned: [{ date, shiftId, staffId }]
 * @module dsh-shift-planner/model
 */
export const LIMITS = Object.freeze({ staff: 200, shifts: 40, days: 92, slots: 3000, errors: 30 })

/** Defaults for the optional `rules` block. */
export const DEFAULT_RULES = Object.freeze({
  minRestHours: 11,
  oneShiftPerDay: true,
  maxConsecutiveDays: 6,
  weekStart: 'mon',
  fairness: 1,
  preferenceWeight: 0.3,
  balanceWeekends: true,
})

/** Search budgets per effort level. */
export const EFFORTS = Object.freeze({
  fast: { iterations: 2500, timeMs: 400, restarts: 2, patience: 400 },
  balanced: { iterations: 9000, timeMs: 1500, restarts: 3, patience: 1200 },
  thorough: { iterations: 30000, timeMs: 5000, restarts: 5, patience: 4000 },
})

const DAY_MS = 86400000
const DAY_NAMES = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
  日: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6,
  周日: 0, 周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6,
  星期日: 0, 星期一: 1, 星期二: 2, 星期三: 3, 星期四: 4, 星期五: 5, 星期六: 6,
}

function pad(value) {
  return value < 10 ? `0${value}` : String(value)
}

/** Parse 'YYYY-MM-DD' into calendar fields; returns null for anything else. */
export function parseDate(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const date = new Date(utc)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  const dn = Math.round(utc / DAY_MS)
  return { year, month, day, dn, dow: (dn + 4) % 7 }
}

/** Day number (days since 1970-01-01) back to 'YYYY-MM-DD'. */
export function formatDayNumber(dn) {
  const date = new Date(dn * DAY_MS)
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

/** Parse 'HH:mm' (or 'H:mm') into minutes past midnight; returns null when invalid.  48 lets end times run past midnight (26:00 = 02:00 next day). */
export function parseClock(value, maxHours = 24) {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > maxHours || minutes > 59 || (hours === 24 && minutes !== 0)) return null
  return hours * 60 + minutes
}

/** Minutes past midnight back to 'HH:mm'; values past midnight show as 24:00+. */
export function formatClock(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六']
const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Localized weekday label for a 0–6 day-of-week (Sunday = 0). */
export function weekdayLabel(dow, locale) {
  return locale === 'en' ? WEEKDAY_EN[dow] : WEEKDAY_ZH[dow]
}

/** Parse a day-of-week list (0–6 integers or mon / 周一 style names) into a sorted int array; null when invalid. */
export function parseDays(value) {
  if (!Array.isArray(value)) return null
  const out = new Set()
  for (const item of value) {
    let dow = -1
    if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) dow = item
    else if (typeof item === 'string' && Object.hasOwn(DAY_NAMES, item.trim().toLowerCase())) dow = DAY_NAMES[item.trim().toLowerCase()]
    if (dow < 0) return null
    out.add(dow)
  }
  return [...out].sort((a, b) => a - b)
}

/** Week index relative to the configured week start (Monday by default). */
export function weekIndexOf(dn, weekStart) {
  return Math.floor((dn - (weekStart === 'sun' ? 3 : 4)) / 7)
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Strict numeric field: null when absent, `error` string when present but out of range. */
function optionalNumber(value, min, max, label) {
  if (value === undefined) return { value: null }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return { error: `${label} 必须是 ${min}–${max} 之间的数字` }
  return { value }
}

function expandRange(from, to) {
  const out = []
  for (let dn = from; dn <= to; dn += 1) out.push(dn)
  return out
}

/** Normalize the rules block; unknown keys are ignored, bad values are errors. */
function normalizeRules(raw) {
  const source = isObject(raw) ? raw : {}
  const rules = { ...DEFAULT_RULES }
  const rest = optionalNumber(source.minRestHours, 0, 48, 'rules.minRestHours')
  if (rest.error) return { error: rest.error }
  rules.minRestHours = rest.value ?? rules.minRestHours
  if (source.oneShiftPerDay !== undefined) {
    if (typeof source.oneShiftPerDay !== 'boolean') return { error: 'rules.oneShiftPerDay 必须是布尔值' }
    rules.oneShiftPerDay = source.oneShiftPerDay
  }
  const consecutive = optionalNumber(source.maxConsecutiveDays, 1, 31, 'rules.maxConsecutiveDays')
  if (consecutive.error) return { error: consecutive.error }
  rules.maxConsecutiveDays = consecutive.value === null ? rules.maxConsecutiveDays : Math.floor(consecutive.value)
  if (source.weekStart !== undefined) {
    if (source.weekStart !== 'mon' && source.weekStart !== 'sun') return { error: 'rules.weekStart 必须是 mon 或 sun' }
    rules.weekStart = source.weekStart
  }
  for (const key of ['fairness', 'preferenceWeight']) {
    const field = optionalNumber(source[key], 0, 10, `rules.${key}`)
    if (field.error) return { error: field.error }
    rules[key] = field.value ?? rules[key]
  }
  if (source.balanceWeekends !== undefined) {
    if (typeof source.balanceWeekends !== 'boolean') return { error: 'rules.balanceWeekends 必须是布尔值' }
    rules.balanceWeekends = source.balanceWeekends
  }
  return { rules }
}

/** Normalize the staff list; collects errors into `report` and returns null when any staff member is unusable. */
function normalizeStaff(raw, rules, report) {
  if (!Array.isArray(raw) || raw.length === 0) {
    report.error('需要 staff：至少 1 名人员')
    return null
  }
  if (raw.length > LIMITS.staff) {
    report.error(`人员最多 ${LIMITS.staff} 名（当前 ${raw.length}）`)
    return null
  }
  const seen = new Set()
  let broken = false
  const staff = raw.map((item, index) => {
    const at = `staff[${index}]`
    const fail = (message) => { report.error(`${at}：${message}`); broken = true; return null }
    if (!isObject(item)) return fail('必须是对象')
    const id = asText(item.id)
    if (id === '') return fail('缺少 id')
    if (seen.has(id)) return fail(`id「${id}」重复`)
    seen.add(id)

    const availability = []
    if (item.availability !== undefined) {
      if (!Array.isArray(item.availability)) return fail('availability 必须是数组')
      for (const [position, window] of item.availability.entries()) {
        const label = `availability[${position}]`
        if (!isObject(window)) return fail(`${label} 必须是对象`)
        const from = parseClock(window.from)
        const to = parseClock(window.to, 48)
        if (from === null || to === null) return fail(`${label} 需要 from 和 to（HH:mm）`)
        const days = window.days === undefined ? null : parseDays(window.days)
        if (window.days !== undefined && days === null) return fail(`${label}.days 应为 0–6 或 mon…sun / 周一…周日`)
        availability.push({ days: days === null ? null : new Set(days), from, to })
      }
    }

    const off = new Set()
    if (item.timeOff !== undefined && !Array.isArray(item.timeOff)) return fail('timeOff 必须是数组')
    for (const entry of Array.isArray(item.timeOff) ? item.timeOff : []) {
      if (isObject(entry)) {
        const from = parseDate(entry.from)
        const to = parseDate(entry.to)
        if (from === null || to === null || from.dn > to.dn) return fail('timeOff 区间需要合法的 from（不晚于 to）和 to')
        if (to.dn - from.dn >= 400) return fail('timeOff 区间过长')
        for (const dn of expandRange(from.dn, to.dn)) off.add(dn)
      } else {
        const parsed = parseDate(entry)
        if (parsed === null) return fail(`timeOff 含无法识别的日期「${String(entry)}」`)
        off.add(parsed.dn)
      }
    }

    const preferences = { prefer: [], avoid: [] }
    for (const key of ['prefer', 'avoid']) {
      const list = item[key]
      if (list !== undefined && !Array.isArray(list)) return fail(`${key} 必须是数组`)
      for (const [position, rule] of (Array.isArray(list) ? list : []).entries()) {
        const label = `${key}[${position}]`
        if (!isObject(rule)) return fail(`${label} 必须是对象`)
        if (rule.days === undefined && rule.shiftId === undefined) return fail(`${label} 至少要有 days 或 shiftId`)
        const days = rule.days === undefined ? null : parseDays(rule.days)
        if (rule.days !== undefined && days === null) return fail(`${label}.days 应为 0–6 或 mon…sun / 周一…周日`)
        preferences[key].push({ days: days === null ? null : new Set(days), shiftId: asText(rule.shiftId) || null })
      }
    }

    const numbers = {}
    for (const [key, min, max] of [
      ['maxHoursPerWeek', 0, 168], ['maxShiftsPerWeek', 0, 28], ['minHoursPerWeek', 0, 168],
      ['targetHours', 0, 168], ['minRestHours', 0, 48], ['maxConsecutiveDays', 1, 31], ['maxWeekends', 0, 52],
    ]) {
      const field = optionalNumber(item[key], min, max, key)
      if (field.error) return fail(field.error)
      numbers[key] = field.value
    }

    return {
      index: 0,
      id,
      name: asText(item.name) || id,
      skills: new Set((Array.isArray(item.skills) ? item.skills : []).map(asText).filter(Boolean)),
      availability: availability.length === 0 ? null : availability,
      off,
      prefer: preferences.prefer,
      avoid: preferences.avoid,
      maxHoursPerWeek: numbers.maxHoursPerWeek,
      maxShiftsPerWeek: numbers.maxShiftsPerWeek,
      minHoursPerWeek: numbers.minHoursPerWeek,
      targetHours: numbers.targetHours,
      minRestHours: numbers.minRestHours ?? rules.minRestHours,
      maxConsecutiveDays: numbers.maxConsecutiveDays === null ? rules.maxConsecutiveDays : Math.floor(numbers.maxConsecutiveDays),
      maxWeekends: numbers.maxWeekends,
    }
  })
  if (broken) return null
  staff.forEach((member, index) => { member.index = index })
  return staff
}

/** Normalize the shift definitions. */
function normalizeShifts(raw, report) {
  if (!Array.isArray(raw) || raw.length === 0) {
    report.error('需要 shifts：至少 1 个班次')
    return null
  }
  if (raw.length > LIMITS.shifts) {
    report.error(`班次最多 ${LIMITS.shifts} 个（当前 ${raw.length}）`)
    return null
  }
  const seen = new Set()
  let broken = false
  const shifts = raw.map((item, index) => {
    const at = `shifts[${index}]`
    const fail = (message) => { report.error(`${at}：${message}`); broken = true; return null }
    if (!isObject(item)) return fail('必须是对象')
    const id = asText(item.id)
    if (id === '') return fail('缺少 id')
    if (seen.has(id)) return fail(`id「${id}」重复`)
    seen.add(id)
    const start = parseClock(item.start)
    const end = parseClock(item.end, 48)
    if (start === null || end === null) return fail('需要 start 和 end（HH:mm）')
    if (start === 1440) return fail('start 不能是 24:00')
    if (end === start) return fail('start 和 end 不能相同')
    const numbers = {}
    for (const key of ['headcount', 'weekendHeadcount', 'holidayHeadcount']) {
      const field = optionalNumber(item[key], 0, 200, key)
      if (field.error) return fail(field.error)
      numbers[key] = field.value
    }
    const days = item.days === undefined ? null : parseDays(item.days)
    if (item.days !== undefined && days === null) return fail('days 应为 0–6 或 mon…sun / 周一…周日')
    const dateSet = (list, label) => {
      if (list === undefined) return { value: null }
      if (!Array.isArray(list)) return { error: `${label} 必须是数组` }
      const out = new Set()
      for (const value of list) {
        const parsed = parseDate(value)
        if (parsed === null) return { error: `${label} 含无法识别的日期「${String(value)}」` }
        out.add(parsed.dn)
      }
      return { value: out }
    }
    const only = dateSet(item.dates, 'dates')
    if (only.error) return fail(only.error)
    const except = dateSet(item.exceptDates, 'exceptDates')
    if (except.error) return fail(except.error)
    return {
      index: 0,
      id,
      name: asText(item.name) || id,
      start,
      end: end <= start ? end + 1440 : end,
      clockEnd: end,
      minutes: 0,
      headcount: Math.floor(numbers.headcount ?? 1),
      weekendHeadcount: numbers.weekendHeadcount === null ? null : Math.floor(numbers.weekendHeadcount),
      holidayHeadcount: numbers.holidayHeadcount === null ? null : Math.floor(numbers.holidayHeadcount),
      skill: asText(item.skill),
      days: days === null ? null : new Set(days),
      dates: only.value,
      exceptDates: except.value,
    }
  })
  if (broken) return null
  shifts.forEach((shift, index) => { shift.index = index; shift.minutes = shift.end - shift.start })
  return shifts
}

/** True when one of the staff member's availability windows covers the shift on that weekday. */
function covers(availability, dow, start, end) {
  if (availability === null) return true
  for (const window of availability) {
    if (window.days !== null && !window.days.has(dow)) continue
    const windowEnd = window.to <= window.from ? window.to + 1440 : window.to
    if (window.from <= start && windowEnd >= end) return true
  }
  return false
}

/**
 * Validate and normalize a raw request.
 * @returns {{ ok: true, problem: object, warnings: string[] } | { ok: false, errors: string[] }}
 */
export function buildProblem(input) {
  const errors = []
  const warnings = []
  const report = {
    error: (message) => { if (errors.length < LIMITS.errors) errors.push(message) },
    warning: (message) => { warnings.push(message) },
  }
  if (!isObject(input)) return { ok: false, errors: ['排班需求必须是一个 JSON 对象'] }

  const rulesResult = normalizeRules(input.rules)
  if (rulesResult.error) report.error(rulesResult.error)
  if (errors.length > 0) return { ok: false, errors }

  // --- dates ---
  let days = null
  if (Array.isArray(input.dates)) {
    if (input.dates.length === 0) report.error('dates 不能为空')
    else if (input.dates.length > LIMITS.days) report.error(`一次最多排 ${LIMITS.days} 天（当前 ${input.dates.length}）`)
    else {
      const dns = new Set()
      for (const value of input.dates) {
        const parsed = parseDate(value)
        if (parsed === null) { report.error(`dates 含无法识别的日期「${String(value)}」`); break }
        dns.add(parsed.dn)
      }
      if (errors.length === 0) days = [...dns].sort((a, b) => a - b)
    }
  } else {
    const from = parseDate(input.from)
    const to = parseDate(input.to)
    if (from === null || to === null) report.error('需要用 from / to（YYYY-MM-DD）或 dates 指定排班日期')
    else if (to.dn < from.dn) report.error('to 不能早于 from')
    else if (to.dn - from.dn + 1 > LIMITS.days) report.error(`一次最多排 ${LIMITS.days} 天（当前 ${to.dn - from.dn + 1} 天）`)
    else days = expandRange(from.dn, to.dn)
  }
  if (days === null) return { ok: false, errors }

  const staff = normalizeStaff(input.staff, rulesResult.rules, report)
  const shifts = normalizeShifts(input.shifts, report)
  if (staff === null || shifts === null) return { ok: false, errors }

  // --- holidays / closed ---
  const daySet = (list, label) => {
    const out = new Set()
    if (list === undefined) return out
    if (!Array.isArray(list)) { report.error(`${label} 必须是数组`); return out }
    for (const value of list) {
      const parsed = parseDate(value)
      if (parsed === null) { report.error(`${label} 含无法识别的日期「${String(value)}」`); break }
      out.add(parsed.dn)
    }
    return out
  }
  const holidays = daySet(input.holidays, 'holidays')
  const closed = daySet(input.closed, 'closed')
  if (errors.length > 0) return { ok: false, errors }

  const rules = rulesResult.rules
  const dates = days.map(dn => {
    const dow = (dn + 4) % 7
    const holiday = holidays.has(dn)
    return { dn, date: formatDayNumber(dn), dow, weekend: dow === 0 || dow === 6, holiday, week: weekIndexOf(dn, rules.weekStart) }
  })

  // --- slots: one per (date, shift) that is open that day ---
  const slots = []
  const slotByKey = new Map()
  for (const date of dates) {
    if (closed.has(date.dn)) continue
    for (const shift of shifts) {
      if (shift.days !== null && !shift.days.has(date.dow)) continue
      if (shift.dates !== null && !shift.dates.has(date.dn)) continue
      if (shift.exceptDates !== null && shift.exceptDates.has(date.dn)) continue
      const need = date.holiday && shift.holidayHeadcount !== null
        ? shift.holidayHeadcount
        : date.weekend && shift.weekendHeadcount !== null ? shift.weekendHeadcount : shift.headcount
      if (need === 0) continue
      const slot = { index: slots.length, date, shift, need }
      slots.push(slot)
      slotByKey.set(`${date.date}|${shift.id}`, slot)
    }
  }
  if (slots.length === 0) return { ok: false, errors: ['排班范围内没有任何班次：检查 shifts 的 days / dates 与日期范围是否重叠'] }
  if (slots.length > LIMITS.slots) return { ok: false, errors: [`班次槽位过多（${slots.length}，上限 ${LIMITS.slots}）：请缩小日期范围`] }
  const positions = slots.reduce((sum, slot) => sum + slot.need, 0)
  if (positions > 60000) return { ok: false, errors: [`需要安排的人班次过多（${positions}）：请缩小日期范围或人数需求`] }

  // --- static eligibility: skill, time off, availability ---
  const staffCount = staff.length
  const eligible = new Uint8Array(slots.length * staffCount)
  const eligibleCount = new Int32Array(slots.length)
  for (const slot of slots) {
    for (const member of staff) {
      if (slot.shift.skill !== '' && !member.skills.has(slot.shift.skill)) continue
      if (member.off.has(slot.date.dn)) continue
      if (!covers(member.availability, slot.date.dow, slot.shift.start, slot.shift.end)) continue
      eligible[slot.index * staffCount + member.index] = 1
      eligibleCount[slot.index] += 1
    }
  }

  // --- pinned assignments ---
  const pinned = slots.map(() => [])
  if (input.pinned !== undefined) {
    if (!Array.isArray(input.pinned)) report.error('pinned 必须是数组')
    else {
      for (const [index, pin] of input.pinned.entries()) {
        if (!isObject(pin)) { report.error(`pinned[${index}] 必须是对象`); continue }
        const slot = slotByKey.get(`${asText(pin.date)}|${asText(pin.shiftId)}`)
        const member = staff.find(item => item.id === asText(pin.staffId))
        if (slot === undefined || member === undefined) {
          report.error(`pinned[${index}] 找不到对应的班次槽位或人员（date=${String(pin.date)}，shiftId=${String(pin.shiftId)}，staffId=${String(pin.staffId)}）`)
          continue
        }
        if (pinned[slot.index].includes(member.index)) continue
        if (pinned[slot.index].length >= slot.need) {
          report.error(`pinned[${index}]：${slot.date.date} 的「${slot.shift.id}」需要 ${slot.need} 人，但固定安排已超过这个人数`)
          continue
        }
        pinned[slot.index].push(member.index)
        if (!eligible[slot.index * staffCount + member.index]) {
          report.warning(`${member.name} 被固定安排在 ${slot.date.date}「${slot.shift.id}」，但不满足该班次的技能/可用时间/请假限制`)
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }

  // --- preference lookup: staff index × shift index → +1 prefer, −1 avoid ---
  const preference = new Int8Array(staffCount * shifts.length)
  for (const member of staff) {
    for (const [sign, list] of [[1, member.prefer], [-1, member.avoid]]) {
      for (const rule of list) {
        for (const shift of shifts) {
          if (rule.shiftId !== null && rule.shiftId !== shift.id) continue
          if (rule.days !== null && shift.days !== null && [...shift.days].every(dow => !rule.days.has(dow))) continue
          if (rule.days === null && rule.shiftId === null) continue
          preference[member.index * shifts.length + shift.index] = sign
        }
      }
    }
  }

  const minWeek = Math.min(...dates.map(date => date.week))
  const maxWeek = Math.max(...dates.map(date => date.week))
  const weekCount = maxWeek - minWeek + 1
  const weeks = Array.from({ length: weekCount }, (_, index) => {
    const inRange = dates.filter(date => date.week === minWeek + index)
    return { week: minWeek + index, order: index, days: inRange.length, from: inRange[0].date, to: inRange[inRange.length - 1].date }
  })

  const problem = {
    staff,
    shifts,
    dates,
    slots,
    rules,
    holidays,
    closed,
    eligible,
    eligibleCount,
    pinned,
    preference,
    minWeek,
    weeks,
    positions,
    holidaysInput: [...holidays].sort((a, b) => a - b).map(formatDayNumber),
    closedInput: [...closed].sort((a, b) => a - b).map(formatDayNumber),
  }
  return { ok: true, problem, warnings }
}
