/**
 * Plan persistence for dsh-shift-planner.
 *
 * The most recent plans are kept in one JSON file
 * (`<dataDir>/plans.json`) together with the request that produced them, so
 * `roster_export` and `/roster` can re-use a plan and the agent can re-solve a
 * roster after a small change without asking for everything again. Writes go
 * through a temp file plus rename.
 * @module dsh-shift-planner/store
 */
import fs from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const STORE_VERSION = 1
const PLAN_LIMIT = 12

function sanitizePlan(raw) {
  if (raw === null || typeof raw !== 'object' || typeof raw.result !== 'object' || raw.result === null) return null
  if (typeof raw.result.planId !== 'string' || !Array.isArray(raw.result.days)) return null
  return { result: raw.result, request: raw.request !== null && typeof raw.request === 'object' ? raw.request : null }
}

/**
 * @param {{ file: string }} options
 */
export function createStore(options) {
  const file = options.file
  const state = { plans: [] }
  let saveError = ''

  function load() {
    let parsed = null
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') saveError = String(error?.message ?? error)
      return
    }
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.plans)) return
    state.plans = parsed.plans.map(sanitizePlan).filter(Boolean)
  }

  async function save() {
    try {
      await mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, JSON.stringify({ version: STORE_VERSION, plans: state.plans }), 'utf8')
      await rename(tmp, file)
      saveError = ''
    } catch (error) {
      saveError = String(error?.message ?? error)
    }
  }

  load()

  return {
    file,
    get saveError() { return saveError },
    list() {
      return state.plans.map(entry => ({ planId: entry.result.planId, from: entry.result.from, to: entry.result.to, createdAt: entry.result.createdAt }))
    },
    get(planId) {
      const entry = state.plans.find(item => item.result.planId === planId)
      return entry === undefined ? null : JSON.parse(JSON.stringify(entry))
    },
    latest() {
      const entry = state.plans[state.plans.length - 1]
      return entry === undefined ? null : JSON.parse(JSON.stringify(entry))
    },
    /** Add a plan (newest last) and drop the oldest beyond the limit. Returns the persisted entries. */
    async add(result, request) {
      state.plans = state.plans.filter(entry => entry.result.planId !== result.planId)
      state.plans.push({ result, request: request ?? null })
      if (state.plans.length > PLAN_LIMIT) state.plans.splice(0, state.plans.length - PLAN_LIMIT)
      await save()
      return state.plans.length
    },
  }
}

/** Resolve the plugin data directory: explicit config, `$DSH_HOME`, or `~/.dsh`. */
export function resolveDataDir(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured.trim())
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-shift-planner')
}
