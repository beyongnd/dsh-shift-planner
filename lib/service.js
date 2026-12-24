/**
 * Service layer for dsh-shift-planner: solve a request into a stored plan and
 * export stored plans to files. The tools and the slash command are thin
 * wrappers around this.
 * @module dsh-shift-planner/service
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { EXPORT_FORMATS, defaultFileName, exportPlan } from './export.js'
import { buildProblem } from './model.js'
import { buildResult } from './report.js'
import { createSolver } from './solver.js'

/**
 * @param {{ store: ReturnType<import('./store.js').createStore>, defaultEffort?: string, defaultDir?: string, now?: () => number }} deps
 */
export function createService(deps) {
  const store = deps.store
  const defaultDir = deps.defaultDir ?? process.cwd()
  const now = deps.now ?? (() => Date.now())

  /**
   * Validate and solve one request.
   * @returns {{ ok: true, plan: object, exports: Array<{ format: string, path: string, bytes: number }> } | { ok: false, error: string, errors?: string[] }}
   */
  async function solve(input, options = {}) {
    const built = buildProblem(input)
    if (!built.ok) return { ok: false, error: `排班需求有误：${built.errors.join('；')}`, errors: built.errors }
    const effort = options.effort ?? deps.defaultEffort ?? 'balanced'
    const solution = createSolver(built.problem).solve({ effort, seed: options.seed, deadlineMs: options.deadlineMs })
    const plan = buildResult(built.problem, solution, {
      planId: crypto.randomUUID(),
      createdAt: new Date(now()).toISOString(),
      effort,
      seed: Number.isFinite(options.seed) ? Math.trunc(options.seed) : 1,
      warnings: built.warnings,
    })
    const planId = plan.planId
    const exports = []
    for (const format of Array.isArray(options.exportFormats) ? options.exportFormats : []) {
      const written = write(plan, format, null, options.outputDir)
      exports.push(written.ok ? { format, path: written.path, bytes: written.bytes } : { format, path: '', bytes: 0, error: written.error })
    }
    await store.add(plan, input)
    return { ok: true, plan, exports }
  }

  /** Write one plan to disk in one format. */
  function write(plan, format, pathOption, dirOption, locale = 'zh') {
    const rendered = exportPlan(plan, format, locale)
    if (!rendered.ok) return rendered
    const target = resolveTarget(pathOption, defaultFileName(plan, format, locale), format, dirOption)
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, rendered.data)
    } catch (error) {
      return { ok: false, error: `无法写入 ${target}：${error?.message ?? error}` }
    }
    return { ok: true, path: target, bytes: rendered.data.length, mime: rendered.mime }
  }

  function resolveTarget(pathOption, fileName, format, dirOption) {
    const base = dirOption && dirOption.trim() !== '' ? path.resolve(dirOption.trim()) : defaultDir
    if (typeof pathOption !== 'string' || pathOption.trim() === '') return path.join(base, fileName)
    const abs = path.resolve(pathOption.trim())
    const ext = path.extname(abs).toLowerCase()
    if (ext === `.${format}`) return abs
    let isDirectory = false
    try { isDirectory = fs.statSync(abs).isDirectory() } catch { /* not there yet: decide by extension below */ }
    if (isDirectory || ext === '') return path.join(abs, fileName)
    return `${abs.slice(0, abs.length - ext.length)}.${format}`
  }

  /** Export a stored plan (latest by default). */
  function exportById(options = {}) {
    const entry = typeof options.planId === 'string' && options.planId.trim() !== '' ? store.get(options.planId.trim()) : store.latest()
    if (entry === null) return { ok: false, error: store.list().length === 0 ? '还没有排班方案：请先调用 roster_solve 生成。' : `找不到方案 ${options.planId}。` }
    const written = write(entry.result, options.format, options.path, options.outputDir, options.locale)
    if (!written.ok) return written
    return { ok: true, planId: entry.result.planId, format: options.format, path: written.path, bytes: written.bytes }
  }

  return { solve, exportById, formats: EXPORT_FORMATS, listPlans: () => store.list(), latestPlan: () => store.latest() }
}
