/**
 * dsh-shift-planner — automatic staff scheduling for DeepSeek Harness.
 *
 * A function plugin registering:
 * - `roster_solve` tool: turns staff (skills, availability, time off, weekly
 *   caps, preferences), shift demand (per shift / weekend / holiday headcount)
 *   and rest rules into a fair roster; reports every conflict it could not
 *   avoid and why; can write exports in the same call.
 * - `roster_export` tool: xlsx / csv / ics / html / markdown from a saved plan.
 * - `/roster` slash command: view and export the latest roster.
 *
 * Only stable host surfaces are used: `ctx.tools.register()` with plain
 * JSON-Schema tool definitions and `ctx.commands.register()`.
 * @module dsh-shift-planner
 */
import path from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { createRosterCommand } from './command.js'
import { createService } from './service.js'
import { createStore, resolveDataDir } from './store.js'
import { createTools } from './tool.js'

export const name = 'dsh-shift-planner'
export const inject = ['tools']
export const VERSION = '0.1.0'

const EFFORT_VALUES = ['fast', 'balanced', 'thorough']

/** Defaults mirror the Schemastery schema below. */
export const DEFAULT_CONFIG = Object.freeze({
  defaultEffort: 'balanced',
  exportDir: '',
})

/** Plugin configuration; every field has a working default. */
export const Config = Schema.object({
  defaultEffort: Schema.union(EFFORT_VALUES).default('balanced')
    .description({
      zh: '默认搜索强度：fast 最快、balanced 均衡、thorough 更慢但排得更均衡。模型调用时可用 effort 参数覆盖。',
      en: 'Default search effort: fast, balanced (recommended) or thorough. The tool call can override it with the effort argument.',
    }),
  exportDir: Schema.string().default('')
    .description({
      zh: '导出文件（xlsx / csv / ics / html / md）的默认目录。留空表示 DSH 进程的当前工作目录。',
      en: 'Default folder for exported files (xlsx / csv / ics / html / md). Empty means the current working directory of the DSH process.',
    }),
})

/** Normalize a raw config object into complete, validated values. */
export function resolveConfig(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  return {
    defaultEffort: EFFORT_VALUES.includes(source.defaultEffort) ? source.defaultEffort : DEFAULT_CONFIG.defaultEffort,
    exportDir: typeof source.exportDir === 'string' ? source.exportDir.trim() : '',
  }
}

/**
 * Register the plugin on the host context.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config raw config (already validated by the host in production)
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  const dataDir = resolveDataDir('')
  const store = createStore({ file: path.join(dataDir, 'plans.json') })
  const service = createService({ store, defaultEffort: cfg.defaultEffort, defaultDir: cfg.exportDir === '' ? process.cwd() : path.resolve(cfg.exportDir) })

  // 1. Model-facing tools.
  for (const tool of createTools({ service })) ctx.tools.register(tool)

  // 2. Slash command (optional registry: a minimal profile without `commands`
  //    still keeps both tools working).
  ctx.inject(['commands'], (commandCtx) => {
    const commands = commandCtx.commands
    if (!commands || typeof commands.register !== 'function') return
    commands.register(createRosterCommand({ service }))
  })

  ctx.logger?.info?.(`[dsh-shift-planner] loaded: tools roster_solve, roster_export; command /roster (plans at ${dataDir}, defaultEffort=${cfg.defaultEffort}${store.saveError ? `, plan store unreadable: ${store.saveError}` : ''})`)
}
