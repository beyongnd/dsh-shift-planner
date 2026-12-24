import assert from 'node:assert/strict'
import test from 'node:test'
import { buildProblem } from '../lib/model.js'
import { buildResult } from '../lib/report.js'
import { createSolver } from '../lib/solver.js'

const solve = (input, options = {}) => {
  const built = buildProblem(input)
  assert.equal(built.ok, true, built.errors?.join(';'))
  const problem = built.problem
  const solution = createSolver(problem).solve({ effort: 'thorough', ...options })
  return { problem, solution, result: buildResult(problem, solution, { planId: 'plan-1', createdAt: '2026-12-24T00:00:00.000Z', effort: 'thorough', seed: options.seed ?? 1, warnings: built.warnings }) }
}

/** Independent re-check of the hard rules straight from the plan. */
function hardErrors(result) {
  const errors = []
  for (const day of result.days) {
    for (const slot of day.slots) {
      if (slot.missing > 0) errors.push(`open seat ${day.date} ${slot.shiftId}`)
      if (slot.staff.length !== slot.need) errors.push(`seat count ${day.date} ${slot.shiftId}`)
      if (new Set(slot.staff.map(person => person.id)).size !== slot.staff.length) errors.push(`duplicate person ${day.date} ${slot.shiftId}`)
    }
  }
  return errors
}

const week = {
  from: '2027-01-04', to: '2027-01-10',
  staff: [{ id: 'a', maxHoursPerWeek: 24 }, { id: 'b', maxHoursPerWeek: 24 }, { id: 'c', maxHoursPerWeek: 24 }],
  shifts: [{ id: '白', start: '09:00', end: '17:00', headcount: 1 }],
}

test('a feasible week is fully covered with no hard violations', () => {
  const { result } = solve(week)
  assert.deepEqual(hardErrors(result), [])
  assert.equal(result.summary.coveragePct, 100)
  assert.equal(result.violations.filter(item => item.severity === 'error').length, 0)
  // 7 shifts × 8h over three people capped at 24h: two full weeks and one 8h week.
  const hours = result.staff.map(person => person.hours).sort((x, y) => x - y)
  assert.deepEqual(hours, [16, 16, 24])
  assert.equal(result.staff.reduce((sum, person) => sum + person.hours, 0), 56)
})

test('hours are spread evenly when nobody has a cap', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-10',
    staff: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    shifts: [{ id: '白', start: '09:00', end: '17:00', headcount: 2 }],
  })
  const hours = result.staff.map(person => person.hours).sort((x, y) => x - y)
  assert.ok(hours[3] - hours[0] <= 8, `spread ${hours}`)
  assert.equal(result.staff.reduce((sum, person) => sum + person.hours, 0), 112)
})

test('the same seed reproduces the same roster', () => {
  const first = solve(week, { seed: 7 }).result
  const again = solve(week, { seed: 7 }).result
  const grid = plan => plan.days.map(day => day.slots.map(slot => slot.staff.map(person => person.id).join('+')).join(',')).join(';')
  assert.equal(grid(again), grid(first))
})

test('skill, availability, time off and pins are honored', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-10',
    staff: [
      { id: 'lead', skills: ['lead'] },
      { id: 'cook' },
      { id: 'weekend', availability: [{ days: ['sat', 'sun'], from: '08:00', to: '22:00' }] },
      { id: 'away', timeOff: ['2027-01-05', '2027-01-06'] },
    ],
    shifts: [{ id: '早', start: '08:00', end: '14:00', headcount: 1, skill: 'lead' }, { id: '晚', start: '14:00', end: '20:00', headcount: 1 }],
    pinned: [{ date: '2027-01-04', shiftId: '晚', staffId: 'cook' }],
  })
  assert.deepEqual(hardErrors(result), [])
  const assigned = (date, shiftId) => result.days.find(day => day.date === date).slots.find(slot => slot.shiftId === shiftId).staff.map(person => person.id)
  for (const day of result.days) for (const slot of day.slots) {
    if (slot.shiftId === '早') assert.deepEqual(slot.staff.map(person => person.id), ['lead'])
    if (slot.staff.some(person => person.id === 'weekend')) assert.ok(['2027-01-09', '2027-01-10'].includes(day.date))
    if (slot.staff.some(person => person.id === 'away')) assert.ok(!['2027-01-05', '2027-01-06'].includes(day.date))
  }
  assert.deepEqual(assigned('2027-01-04', '晚'), ['cook'])
})

test('rest hours, one shift per day and overnight shifts are hard rules', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-06',
    staff: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    shifts: [{ id: '夜', start: '20:00', end: '26:00', headcount: 1 }, { id: '早', start: '06:00', end: '12:00', headcount: 1 }],
    rules: { minRestHours: 11 },
  })
  assert.deepEqual(hardErrors(result), [])
  for (const person of result.staff) {
    const list = result.days.flatMap(day => day.slots.filter(slot => slot.staff.some(member => member.id === person.id)).map(slot => ({ day: day.date, id: slot.shiftId })))
    assert.equal(list.length, 2, 'six shifts over three people, one a day')
    for (let index = 1; index < list.length; index += 1) {
      assert.notEqual(list[index].day, list[index - 1].day, 'one shift per day')
      const nextDay = new Date(Date.UTC(2027, 0, 4) + (Number(list[index].day.slice(8)) - 4) * 86400000)
      assert.ok(!(list[index - 1].id === '夜' && list[index].id === '早' && nextDay.getUTCDate() === Number(list[index - 1].day.slice(8)) + 1), `a night shift ending at 02:00 cannot be followed by a 06:00 shift the next morning (${person.id})`)
    }
  }
})

test('an over-constrained request reports open seats with the blocking rule', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-04',
    staff: [{ id: 'a' }, { id: 'b' }],
    shifts: [{ id: '早', start: '08:00', end: '14:00', headcount: 2 }, { id: '晚', start: '14:00', end: '20:00', headcount: 2 }],
  })
  assert.equal(result.summary.positions, 4)
  assert.equal(result.summary.filled, 2, 'each person can take only one shift a day')
  const uncovered = result.violations.filter(item => item.type === 'uncovered')
  assert.equal(uncovered.length, 1)
  assert.equal(uncovered[0].detail.missing, 2)
  assert.match(uncovered[0].message, /^2027-01-04（周一）(早|晚) 缺 2 人（需求 2 人）；可排人员受限：a（当天已有班次）、b（当天已有班次）$/)
})

test('a shift nobody is qualified for is explained as a skill shortage', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-04',
    staff: [{ id: 'a' }],
    shifts: [{ id: '门诊', start: '08:00', end: '14:00', headcount: 2, skill: 'nurse' }],
  })
  const [violation] = result.violations
  assert.equal(violation.type, 'uncovered')
  assert.equal(violation.message, '2027-01-04（周一）门诊 缺 2 人（需求 2 人）：没有符合技能、可用时间和请假要求的人员')
  assert.equal(result.summary.capacityHours, 0, 'capacity is unknown without weekly caps')
})

test('weekly caps show up as named violations when they cannot be met', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-10',
    staff: [{ id: 'a', maxHoursPerWeek: 8 }],
    shifts: [{ id: '白', start: '09:00', end: '17:00', headcount: 2 }],
  })
  assert.equal(result.summary.requiredHours, 112)
  assert.equal(result.summary.capacityHours, 8)
  assert.ok(result.violations.some(item => item.type === 'uncovered'))
  for (const violation of result.violations.filter(item => item.type !== 'uncovered')) assert.equal(violation.severity, 'error')
})

test('preferences and target hours are followed when a feasible roster allows it', () => {
  const { result } = solve({
    from: '2027-01-04', to: '2027-01-10',
    staff: [{ id: 'a' }, { id: 'b', prefer: [{ shiftId: '早' }] }, { id: 'c', targetHours: 8 }, { id: 'd', avoid: [{ shiftId: '晚' }] }],
    shifts: [{ id: '早', start: '08:00', end: '14:00', headcount: 1 }, { id: '晚', start: '14:00', end: '20:00', headcount: 1 }],
  })
  assert.deepEqual(hardErrors(result), [])
  const by = id => result.staff.find(person => person.id === id)
  assert.equal(by('b').preferHits, by('b').shifts, 'b only gets morning shifts')
  assert.equal(by('d').avoidHits, 0, 'd never gets the evening shift')
  assert.equal(by('c').hours, 12, 'c asked for 8h a week: two shifts is the closest reachable')
  assert.ok(by('a').hours > by('c').hours)
})

test('the effort budget bounds the search and reports why it stopped', () => {
  const built = buildProblem(week)
  const solver = createSolver(built.problem)
  const bounded = solver.solve({ effort: 'thorough', iterations: 10, patience: 100000 })
  assert.equal(bounded.iterations, 10)
  assert.equal(bounded.stoppedBy, 'iterations')
  const timed = solver.solve({ effort: 'thorough', deadlineMs: 0, now: (() => { let t = 0; return () => { t += 1; return t } })() })
  assert.equal(timed.stoppedBy, 'time')
  assert.ok(timed.iterations < 40)
  const converged = solver.solve({ effort: 'fast' })
  assert.equal(converged.stoppedBy, 'converged')
  assert.equal(converged.hard, 0)
})
