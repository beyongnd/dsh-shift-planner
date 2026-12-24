import assert from 'node:assert/strict'
import test from 'node:test'
import { buildProblem, formatClock, formatDayNumber, parseClock, parseDate, parseDays, weekdayLabel, weekIndexOf } from '../lib/model.js'

test('parseDate accepts real calendar dates only', () => {
  assert.deepEqual(parseDate('2026-12-28'), { year: 2026, month: 12, day: 28, dn: 20815, dow: 1 })
  assert.equal(parseDate('2027-01-01').dow, 5)
  assert.equal(parseDate('2027-01-02').dow, 6)
  assert.equal(parseDate('2026-02-29'), null)
  assert.equal(parseDate('2026-13-01'), null)
  assert.equal(parseDate('2026/01/01'), null)
  assert.equal(parseDate(20260101), null)
  assert.equal(formatDayNumber(20815), '2026-12-28')
  assert.equal(weekdayLabel(0), '日')
  assert.equal(weekdayLabel(3, 'en'), 'Wed')
})

test('parseClock handles midnight-crossing end times', () => {
  assert.equal(parseClock('08:05'), 485)
  assert.equal(parseClock('9:00'), 540)
  assert.equal(parseClock('24:00'), 1440)
  assert.equal(parseClock('26:00'), null)
  assert.equal(parseClock('26:00', 48), 1560)
  assert.equal(parseClock('26:30', 48), 1590)
  assert.equal(parseClock('25:60', 48), null)
  assert.equal(parseClock('48:30', 48), 2910)
  assert.equal(parseClock('49:00', 48), null)
  assert.equal(parseClock('08:60'), null)
  assert.equal(parseClock(480), null)
  assert.equal(formatClock(480), '08:00')
  assert.equal(formatClock(1560), '26:00')
})

test('parseDays accepts numbers, English and Chinese names', () => {
  assert.deepEqual(parseDays([1, 3, 5]), [1, 3, 5])
  assert.deepEqual(parseDays(['sat', 'sun', '周日']), [0, 6])
  assert.deepEqual(parseDays(['星期三']), [3])
  assert.equal(parseDays([7]), null)
  assert.equal(parseDays('mon'), null)
  assert.equal(weekIndexOf(parseDate('2026-12-28').dn, 'mon'), weekIndexOf(parseDate('2027-01-03').dn, 'mon'))
  assert.notEqual(weekIndexOf(parseDate('2026-12-28').dn, 'mon'), weekIndexOf(parseDate('2027-01-04').dn, 'mon'))
})

const base = {
  from: '2026-12-28', to: '2027-01-03',
  staff: [{ id: 'a' }, { id: 'b' }],
  shifts: [{ id: '早', start: '08:00', end: '14:00' }, { id: '晚', start: '14:00', end: '20:00' }],
}

test('buildProblem reports every malformed field instead of throwing', () => {
  const cases = [
    [null, ['排班需求必须是一个 JSON 对象']],
    [{ ...base, from: undefined, to: undefined, dates: [] }, ['dates 不能为空']],
    [{ ...base, to: '2026-12-20' }, ['to 不能早于 from']],
    [{ ...base, from: '2026-01-01', to: '2026-06-30' }, ['一次最多排 92 天（当前 181 天）']],
    [{ ...base, staff: [] }, ['需要 staff：至少 1 名人员']],
    [{ ...base, staff: [{ id: 'a' }, { id: 'a' }] }, ['staff[1]：id「a」重复']],
    [{ ...base, staff: [{ id: 'a', maxHoursPerWeek: 500 }] }, ['staff[0]：maxHoursPerWeek 必须是 0–168 之间的数字']],
    [{ ...base, staff: [{ id: 'a', availability: [{ from: '08:00' }] }] }, ['staff[0]：availability[0] 需要 from 和 to（HH:mm）']],
    [{ ...base, staff: [{ id: 'a', timeOff: ['明天'] }] }, ['staff[0]：timeOff 含无法识别的日期「明天」']],
    [{ ...base, staff: [{ id: 'a', prefer: [{}] }] }, ['staff[0]：prefer[0] 至少要有 days 或 shiftId']],
    [{ ...base, shifts: [] }, ['需要 shifts：至少 1 个班次']],
    [{ ...base, shifts: [{ id: 'x', start: '08:00', end: '08:00' }] }, ['shifts[0]：start 和 end 不能相同']],
    [{ ...base, shifts: [{ id: 'x', start: '24:00', end: '10:00' }] }, ['shifts[0]：start 不能是 24:00']],
    [{ ...base, shifts: [{ id: 'x', start: '08:00', end: '10:00', dates: ['x'] }] }, ['shifts[0]：dates 含无法识别的日期「x」']],
    [{ ...base, rules: { weekStart: 'monday' } }, ['rules.weekStart 必须是 mon 或 sun']],
    [{ ...base, rules: { fairness: -1 } }, ['rules.fairness 必须是 0–10 之间的数字']],
    [{ ...base, holidays: '2027-01-01' }, ['holidays 必须是数组']],
    [{ ...base, pinned: [{ date: '2026-12-28', shiftId: '早', staffId: 'zz' }] }, ['pinned[0] 找不到对应的班次槽位或人员（date=2026-12-28，shiftId=早，staffId=zz）']],
    [{ ...base, shifts: [{ id: 'x', start: '08:00', end: '10:00', days: ['mon'] }], from: '2026-12-29', to: '2026-12-30' }, ['排班范围内没有任何班次：检查 shifts 的 days / dates 与日期范围是否重叠']],
  ]
  for (const [input, expected] of cases) {
    const built = buildProblem(input)
    assert.equal(built.ok, false, JSON.stringify(input))
    assert.deepEqual(built.errors, expected)
  }
})

test('buildProblem creates one slot per open day and shift with the right headcount', () => {
  const built = buildProblem({
    from: '2026-12-28', to: '2027-01-04',
    staff: [{ id: 'a' }],
    shifts: [
      { id: '白', start: '09:00', end: '17:00', headcount: 2, weekendHeadcount: 3, holidayHeadcount: 4 },
      { id: '周末', start: '10:00', end: '12:00', days: ['sat', 'sun'], exceptDates: ['2027-01-03'] },
      { id: '跨年', start: '22:00', end: '26:00', dates: ['2026-12-31'] },
    ],
    holidays: ['2027-01-01'], closed: ['2027-01-04'],
  })
  assert.equal(built.ok, true, built.errors?.join(';'))
  const { problem } = built
  assert.equal(problem.dates.length, 8)
  assert.equal(problem.slots.length, 7 + 1 + 1, '白 on 7 open days, 周末 once (01-02 only), 跨年 once')
  assert.equal(problem.slots.filter(slot => slot.shift.id === '白').reduce((sum, slot) => sum + slot.need, 0), 2 * 4 + 4 + 3 * 2, '4 weekday days at 2, holiday at 4, two weekend days at 3')
  assert.equal(problem.slots.some(slot => slot.date.date === '2027-01-04'), false, 'closed day has no slots')
  assert.equal(problem.shifts.find(shift => shift.id === '跨年').minutes, 240)
  assert.deepEqual(problem.weeks.map(week => week.days), [7, 1])
  assert.equal(problem.eligibleCount[0], 1)
})

test('eligibility respects skill, availability and time off', () => {
  const built = buildProblem({
    from: '2027-01-04', to: '2027-01-05',
    staff: [
      { id: 'any' },
      { id: 'cashier', skills: ['cashier'] },
      { id: ' mornings', availability: [{ from: '08:00', to: '12:00' }] },
      { id: 'off', timeOff: [{ from: '2027-01-05', to: '2027-01-06' }] },
      { id: 'night', availability: [{ from: '18:00', to: '26:00' }] },
    ],
    shifts: [
      { id: '收银', start: '08:00', end: '14:00', skill: 'cashier' },
      { id: '夜', start: '20:00', end: '02:00' },
    ],
  })
  assert.equal(built.ok, true, built.errors?.join(';'))
  const { problem } = built
  const eligibleFor = (date, shiftId) => {
    const slot = problem.slots.find(item => item.date.date === date && item.shift.id === shiftId)
    return problem.staff.filter(person => problem.eligible[slot.index * problem.staff.length + person.index] === 1).map(person => person.id)
  }
  assert.deepEqual(eligibleFor('2027-01-04', '收银'), ['cashier'])
  assert.deepEqual(eligibleFor('2027-01-04', '夜'), ['any', 'cashier', 'off', 'night'], 'the overnight shift needs a window that runs past midnight')
  assert.deepEqual(eligibleFor('2027-01-05', '夜'), ['any', 'cashier', 'night'])
})

test('a pinned person who cannot work that shift is kept but warned', () => {
  const built = buildProblem({
    ...base,
    staff: [{ id: 'a' }, { id: 'b', timeOff: ['2026-12-29'] }],
    pinned: [{ date: '2026-12-29', shiftId: '早', staffId: 'b' }],
  })
  assert.equal(built.ok, true)
  assert.deepEqual(built.warnings, ['b 被固定安排在 2026-12-29「早」，但不满足该班次的技能/可用时间/请假限制'])
  assert.deepEqual(built.problem.pinned[2], [1])
})
