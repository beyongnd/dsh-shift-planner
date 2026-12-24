/**
 * Roster search for dsh-shift-planner.
 *
 * The roster is found in two stages, both on the same cost function:
 *
 *   1. Greedy construction: fill the hardest slots first (fewest eligible
 *      people per open seat), always taking the placement that lowers cost.
 *   2. Local search: repeatedly pick a slot, try every eligible person in every
 *      open or replaceable seat, keep the best move, and accept equal-cost
 *      moves half the time so the search can walk across plateaus (that is how
 *      a chain of swaps frees someone for an uncovered shift). When progress
 *      stalls and seats are still uncovered, the search restarts from a fresh
 *      greedy build with a new seed.
 *
 * Cost = hard violations × 1e6 + soft cost, so hard constraints always win:
 *   hard: uncovered seats, double booking, two shifts in one day (optional),
 *         too little rest, weekly hours / shift caps, too many consecutive
 *         days, too many weekends.
 *   soft: unbalanced hours (relative to each person's share of the total,
 *         weighted by `targetHours` / `maxHoursPerWeek`),
 *         unbalanced weekends, unmet weekly minimum hours, preference hits.
 *
 * The search is deterministic for a given seed unless the time cap is hit.
 * @module dsh-shift-planner/solver
 */
import { EFFORTS } from './model.js'

const HARD_SCALE = 1e6
const TEMPERATURE = 0.15

/** Small seeded PRNG (mulberry32) so a roster can be reproduced from its seed. */
export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Build a solver bound to one problem.
 * @param {ReturnType<import('./model.js').buildProblem>['problem']} problem
 */
export function createSolver(problem) {
  const { staff, slots, shifts, rules } = problem
  const staffCount = staff.length
  const slotCount = slots.length
  const shiftCount = shifts.length

  const base = new Int32Array(slotCount)
  const need = new Int32Array(slotCount)
  const filled = new Int32Array(slotCount)
  const slotDate = new Int32Array(slotCount)
  const slotWeek = new Int32Array(slotCount)
  const slotShift = new Int32Array(slotCount)
  const slotStart = new Int32Array(slotCount)
  const slotEnd = new Int32Array(slotCount)
  const slotWeekend = new Uint8Array(slotCount)
  const slotHours = new Float64Array(slotCount)
  let positions = 0
  for (const slot of slots) {
    const index = slot.index
    base[index] = positions
    need[index] = slot.need
    slotDate[index] = slot.date.dn
    slotWeek[index] = slot.date.week - problem.minWeek
    slotShift[index] = slot.shift.index
    slotStart[index] = slot.date.dn * 1440 + slot.shift.start
    slotEnd[index] = slotStart[index] + slot.shift.minutes
    slotWeekend[index] = slot.date.weekend ? 1 : 0
    slotHours[index] = slot.shift.minutes / 60
    positions += slot.need
  }

  const assign = new Int16Array(positions).fill(-1)
  const pinnedPos = new Uint8Array(positions)
  const staffSlots = Array.from({ length: staffCount }, () => new Set())
  const pinSlots = Array.from({ length: staffCount }, () => new Set())
  const eligible = Array.from({ length: slotCount }, (_, index) => {
    const out = []
    for (let member = 0; member < staffCount; member += 1) if (problem.eligible[index * staffCount + member] === 1) out.push(member)
    return out
  })
  for (const slot of slots) {
    problem.pinned[slot.index].forEach((member, offset) => {
      pinnedPos[base[slot.index] + offset] = 1
      pinSlots[member].add(slot.index)
    })
  }

  const weekCount = problem.weeks.length
  const hours = new Float64Array(staffCount)
  const weekHours = new Float64Array(weekCount)
  const weekShifts = new Int32Array(weekCount)
  const minRestMinutes = staff.map(member => member.minRestHours * 60)
  // Two shifts further apart than this can never overlap or break rest.
  const restBound = Math.max(1440, ...minRestMinutes) + 1440
  // Fairness targets: `targetHours` is an absolute weekly wish (scaled to the
  // days of each week that fall inside the period); everyone without one shares
  // what is left, weighted by `maxHoursPerWeek`.
  const spanWeeks = problem.weeks.reduce((sum, week) => sum + week.days, 0) / 7
  const fixedTarget = staff.map(member => (member.targetHours === null ? null : member.targetHours * spanWeeks))
  const openWeight = staff.map(member => member.maxHoursPerWeek ?? 1)
  const openWeightTotal = staff.reduce((sum, member, index) => sum + (fixedTarget[index] === null ? openWeight[index] : 0), 0)
  const openSlots = []

  function conflicts(a, b) {
    return slotDate[a] === slotDate[b] && (rules.oneShiftPerDay || (slotStart[a] < slotEnd[b] && slotStart[b] < slotEnd[a]))
  }

  /** Remove every assignment; put pinned people back. */
  function reset() {
    assign.fill(-1)
    filled.fill(0)
    for (const set of staffSlots) set.clear()
    for (const slot of slots) {
      problem.pinned[slot.index].forEach((member, offset) => {
        assign[base[slot.index] + offset] = member
        staffSlots[member].add(slot.index)
        filled[slot.index] += 1
      })
    }
  }

  /**
   * Put `member` into seat `pos` of slot `s`, replacing whoever sat there and
   * moving `member` out of any slot it now conflicts with.
   * @returns {object} a change record for `undo`
   */
  function place(s, member, pos) {
    const seat = base[s] + pos
    const out = assign[seat]
    const displaced = []
    if (out >= 0) staffSlots[out].delete(s)
    assign[seat] = member
    if (out < 0) filled[s] += 1
    staffSlots[member].add(s)
    for (const other of [...staffSlots[member]]) {
      if (other === s || !conflicts(s, other)) continue
      for (let p = 0; p < need[other]; p += 1) {
        if (assign[base[other] + p] === member) {
          assign[base[other] + p] = -1
          staffSlots[member].delete(other)
          filled[other] -= 1
          displaced.push({ s: other, p })
          break
        }
      }
    }
    return { s, member, pos, out, displaced }
  }

  function undo(change) {
    const seat = base[change.s] + change.pos
    assign[seat] = change.out
    staffSlots[change.member].delete(change.s)
    if (change.out < 0) filled[change.s] -= 1
    for (const item of change.displaced) {
      assign[base[item.s] + item.p] = change.member
      staffSlots[change.member].add(item.s)
      filled[item.s] += 1
    }
    if (change.out >= 0) staffSlots[change.out].add(change.s)
  }

  /** Full cost of the current assignment. */
  function evaluate() {
    let hard = 0
    let soft = 0
    for (let s = 0; s < slotCount; s += 1) hard += need[s] - filled[s]

    let total = 0
    for (let member = 0; member < staffCount; member += 1) {
      let sum = 0
      for (const s of staffSlots[member]) sum += slotHours[s]
      hours[member] = sum
      total += sum
    }
    // Fairness: relative deviation from each person's share of the total hours.
    const evenShare = total / staffCount
    const fixedTotal = fixedTarget.reduce((sum, value) => sum + (value ?? 0), 0)
    const remainder = Math.max(0, total - fixedTotal)
    let fair = 0
    for (let member = 0; member < staffCount; member += 1) {
      let target
      if (openWeightTotal === 0) target = fixedTotal > 0 ? (total * fixedTarget[member]) / fixedTotal : evenShare
      else target = fixedTarget[member] ?? (remainder * openWeight[member]) / openWeightTotal
      const relative = (hours[member] - target) / Math.max(target, evenShare, 1)
      fair += relative * relative
    }

    let preferenceTotal = 0
    let weekendSum = 0
    let weekendSquares = 0
    for (let member = 0; member < staffCount; member += 1) {
      const person = staff[member]
      const list = staffSlots[member]
      if (list.size === 0) {
        if (person.minHoursPerWeek !== null) soft += 2 * weekCount
        continue
      }
      const sorted = [...list].sort((a, b) => slotStart[a] - slotStart[b])
      const rest = minRestMinutes[member]
      let preference = 0
      weekHours.fill(0)
      weekShifts.fill(0)
      for (let k = 0; k < sorted.length; k += 1) {
        const s = sorted[k]
        weekHours[slotWeek[s]] += slotHours[s]
        weekShifts[slotWeek[s]] += 1
        preference += problem.preference[member * shiftCount + slotShift[s]]
        for (let j = k - 1; j >= 0; j -= 1) {
          const previous = sorted[j]
          if (slotStart[s] - slotStart[previous] > restBound) break
          if (slotStart[s] < slotEnd[previous]) hard += 1
          else if (rules.oneShiftPerDay && slotDate[s] === slotDate[previous]) hard += 1
          else if (slotStart[s] - slotEnd[previous] < rest) hard += 1
        }
      }
      for (let week = 0; week < weekCount; week += 1) {
        if (weekShifts[week] === 0) continue
        if (person.maxHoursPerWeek !== null && weekHours[week] > person.maxHoursPerWeek + 1e-9) hard += 1
        if (person.maxShiftsPerWeek !== null && weekShifts[week] > person.maxShiftsPerWeek) hard += 1
        if (person.minHoursPerWeek !== null && weekHours[week] < person.minHoursPerWeek - 1e-9) {
          soft += 2 * ((person.minHoursPerWeek - weekHours[week]) / person.minHoursPerWeek) ** 2
        }
      }
      let run = 1
      let weekends = slotWeekend[sorted[0]]
      let lastDate = slotDate[sorted[0]]
      for (let k = 1; k < sorted.length; k += 1) {
        const date = slotDate[sorted[k]]
        if (date === lastDate) continue
        if (date === lastDate + 1) run += 1
        else {
          if (run > person.maxConsecutiveDays) hard += run - person.maxConsecutiveDays
          run = 1
        }
        weekends += slotWeekend[sorted[k]]
        lastDate = date
      }
      if (run > person.maxConsecutiveDays) hard += run - person.maxConsecutiveDays
      if (person.maxWeekends !== null && weekends > person.maxWeekends) hard += weekends - person.maxWeekends
      weekendSum += weekends
      weekendSquares += weekends * weekends
      preferenceTotal += preference
    }

    soft += (rules.fairness * fair) / staffCount
    if (rules.balanceWeekends && staffCount > 1) soft += (0.5 * (weekendSquares - (weekendSum * weekendSum) / staffCount)) / staffCount
    soft -= rules.preferenceWeight * preferenceTotal
    return { hard, soft, score: hard * HARD_SCALE + soft }
  }

  /** Pinned people are never moved out of the slot they are pinned to. */
  function hasConflictWithPin(s, member) {
    for (const other of pinSlots[member]) if (other !== s && conflicts(s, other)) return true
    return false
  }

  /** Greedy construction in hardest-first order; returns the resulting score. */
  function greedy(rng) {
    reset()
    const order = slots
      .map(slot => ({ index: slot.index, key: (slot.need - problem.pinned[slot.index].length) / Math.max(1, problem.eligibleCount[slot.index]) + rng() * 0.01 }))
      .sort((a, b) => a.key - b.key)
      .map(item => item.index)
    let current = evaluate().score
    for (const s of order) {
      for (let pos = 0; pos < need[s]; pos += 1) {
        if (pinnedPos[base[s] + pos] === 1 || assign[base[s] + pos] >= 0) continue
        const seated = new Set()
        for (let p = 0; p < need[s]; p += 1) if (assign[base[s] + p] >= 0) seated.add(assign[base[s] + p])
        let best = null
        for (const member of eligible[s]) {
          if (seated.has(member) || hasConflictWithPin(s, member)) continue
          const change = place(s, member, pos)
          const score = evaluate().score
          undo(change)
          if (best === null || score < best.score) best = { member, score }
        }
        if (best === null || best.score >= current - 1e-9) continue
        place(s, best.member, pos)
        current = best.score
      }
    }
    return current
  }

  function snapshot() {
    return Int16Array.from(assign)
  }

  function restore(saved) {
    reset()
    for (const slot of slots) {
      for (let pos = 0; pos < need[slot.index]; pos += 1) {
        const member = saved[base[slot.index] + pos]
        if (member >= 0 && pinnedPos[base[slot.index] + pos] === 0) {
          assign[base[slot.index] + pos] = member
          staffSlots[member].add(slot.index)
          filled[slot.index] += 1
        }
      }
    }
  }

  /** One local-search pass over the greedy build; returns why it stopped. */
  function refine(rng, budget, deadline, now, progress) {
    let current = evaluate()
    let sinceImprove = 0
    let reason = 'iterations'
    while (progress.iterations < budget.iterations) {
      if ((progress.iterations & 31) === 0 && now() >= deadline) { reason = 'time'; break }
      progress.iterations += 1
      sinceImprove += 1

      // Pick a slot: mostly an uncovered one while any remain.
      let s = -1
      if (rng() < 0.7) {
        openSlots.length = 0
        for (let candidate = 0; candidate < slotCount; candidate += 1) if (filled[candidate] < need[candidate]) openSlots.push(candidate)
        if (openSlots.length > 0) s = openSlots[Math.floor(rng() * openSlots.length)]
      }
      if (s < 0) s = Math.floor(rng() * slotCount)

      const start = base[s]
      let emptyPos = -1
      const replaceable = []
      const seated = new Set()
      for (let pos = 0; pos < need[s]; pos += 1) {
        const value = assign[start + pos]
        if (value < 0) { if (emptyPos < 0) emptyPos = pos } else { seated.add(value); if (pinnedPos[start + pos] === 0) replaceable.push(pos) }
      }
      const positionsToTry = emptyPos >= 0 ? [emptyPos] : replaceable
      if (positionsToTry.length === 0) continue

      let best = null
      for (const member of eligible[s]) {
        if (seated.has(member) || hasConflictWithPin(s, member)) continue
        for (const pos of positionsToTry) {
          const change = place(s, member, pos)
          const score = evaluate().score
          undo(change)
          if (best === null || score < best.score) best = { member, pos, score }
        }
      }
      if (best === null) continue

      const delta = best.score - current.score
      const accept = delta < -1e-9 || (Math.abs(delta) <= 1e-9 && rng() < 0.5) || (delta > 0 && delta < 1 && rng() < Math.exp(-delta / TEMPERATURE))
      if (!accept) continue

      place(s, best.member, best.pos)
      current = evaluate()
      if (current.score < progress.bestScore - 1e-9) {
        progress.bestScore = current.score
        progress.bestState = snapshot()
        progress.bestEval = current
        sinceImprove = 0
      }
      if (sinceImprove >= budget.patience) { reason = 'stalled'; break }
    }
    return reason
  }

  /**
   * Run the search and return the best assignment found.
   * @param {{ effort?: string, seed?: number, now?: () => number, deadlineMs?: number, iterations?: number, patience?: number }} options
   */
  function solve(options = {}) {
    const budget = { ...(EFFORTS[options.effort] ?? EFFORTS.balanced) }
    if (Number.isInteger(options.iterations) && options.iterations > 0) budget.iterations = options.iterations
    if (Number.isInteger(options.patience) && options.patience > 0) budget.patience = options.patience
    const seed = Number.isFinite(options.seed) ? Math.trunc(options.seed) : 1
    const now = options.now ?? (() => Date.now())
    const startedAt = now()
    const deadline = startedAt + (Number.isFinite(options.deadlineMs) ? options.deadlineMs : budget.timeMs)
    const progress = { iterations: 0, bestScore: Infinity, bestState: null, bestEval: null }
    let restarts = 0
    let stoppedBy = 'iterations'
    let converged = false

    // One attempt = a fresh greedy build plus a local search pass.
    const runAttempt = (attempt) => {
      const rng = mulberry32(seed + attempt * 7919)
      greedy(rng)
      const initial = evaluate()
      if (initial.score < progress.bestScore - 1e-9) {
        progress.bestScore = initial.score
        progress.bestState = snapshot()
        progress.bestEval = initial
      }
      if (attempt > 0) restarts += 1
      return refine(rng, budget, deadline, now, progress)
    }

    for (let attempt = 0; attempt <= budget.restarts; attempt += 1) {
      stoppedBy = runAttempt(attempt)
      if (stoppedBy !== 'stalled') break
      // Nothing has improved for a whole patience window.
      if (progress.bestEval !== null && progress.bestEval.hard === 0) { converged = true; break }
    }
    // Small rosters are cheap, so even after a feasible plan is found a few
    // more starts are tried for a better soft score.
    if (converged && slotCount <= 80) {
      for (let attempt = budget.restarts + 1; attempt <= budget.restarts + 3; attempt += 1) {
        if (runAttempt(attempt) === 'time') { converged = false; stoppedBy = 'time'; break }
      }
    }

    if (progress.bestState !== null) restore(progress.bestState)
    const final = evaluate()
    return {
      assign,
      filled,
      base,
      need,
      staffSlots,
      hard: final.hard,
      soft: final.soft,
      score: final.score,
      iterations: progress.iterations,
      restarts,
      stoppedBy: converged ? 'converged' : stoppedBy,
      elapsedMs: Math.max(0, now() - startedAt),
    }
  }

  return { solve, evaluate }
}
