#!/usr/bin/env node
// Validate the plugin's tool definitions against the REAL @deepseek-ai/dsh-tools.
// (The unit tests use a stand-in; this check uses the package DSH actually runs.)
//
//   node scripts/verify/real-tools.mjs --store <dir>
//
// `--store` is a pnpm store directory that contains an `@deepseek-ai+dsh-tools@<version>`
// folder (for example `<dsh-cli>/node_modules/.pnpm`). Every check prints ok / FAIL;
// exit code 1 when any check fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..')
const storeArg = process.argv.indexOf('--store')
const store = storeArg > 0 ? path.resolve(process.argv[storeArg + 1]) : ''
if (!store || !fs.existsSync(store)) {
  console.error('usage: node scripts/verify/real-tools.mjs --store <pnpm store dir containing @deepseek-ai+dsh-tools@…>')
  process.exit(2)
}
const toolsDir = fs.readdirSync(store).find(name => name.startsWith('@deepseek-ai+dsh-tools@'))
if (!toolsDir) { console.error(`no @deepseek-ai+dsh-tools@… folder under ${store}`); process.exit(2) }

const toolsPkg = path.join(store, toolsDir, 'node_modules/@deepseek-ai/dsh-tools')
const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(path.join(toolsPkg, 'lib/index.js')).href)
const realVersion = JSON.parse(fs.readFileSync(path.join(toolsPkg, 'package.json'), 'utf8')).version
const { createTools } = await import(pathToFileURL(path.join(ROOT, 'lib/tool.js')).href)
const { createStore } = await import(pathToFileURL(path.join(ROOT, 'lib/store.js')).href)
const { createService } = await import(pathToFileURL(path.join(ROOT, 'lib/service.js')).href)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shift-planner-real-tools-'))
const tools = createTools({ service: createService({ store: createStore({ file: path.join(dir, 'plans.json') }), defaultDir: dir }) })
const results = []
const check = (label, fn) => {
  try { const out = fn(); results.push(`ok   ${label}${out === undefined ? '' : ' -> ' + JSON.stringify(out)}`) } catch (error) { results.push(`FAIL ${label}: ${error?.message ?? error}`) }
}

for (const tool of tools) {
  check(`${tool.name} parameters are in the supported JSON Schema subset`, () => { assertSupportedJsonSchema(tool.parameters); return true })
  check(`${tool.name} output schema is in the supported JSON Schema subset`, () => { assertSupportedJsonSchema(tool.output.schema); return true })
}

const [solve, exp] = tools
const request = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/ward-two-weeks.json'), 'utf8'))
const plan = await solve.execute({ problem: request, effort: 'balanced', exportFormats: ['xlsx', 'csv'], outputDir: dir })
check('solve success output validates against the output schema', () => { const issues = validateJsonSchemaValue(plan, solve.output.schema, ''); if (issues.length) throw new Error(issues.join('; ')); return `${plan.message} exports ${plan.exports.length}` })
const invalid = await solve.execute({ problem: { ...request, to: '2026-12-01' } })
check('solve error output validates against the output schema', () => { const issues = validateJsonSchemaValue(invalid, solve.output.schema, ''); if (issues.length) throw new Error(issues.join('; ')); return invalid.message })
const exported = await exp.execute({ format: 'ics', planId: plan.plan.planId, path: dir })
check('export output validates against the output schema', () => { const issues = validateJsonSchemaValue(exported, exp.output.schema, ''); if (issues.length) throw new Error(issues.join('; ')); return `${exported.ok} ${exported.bytes} bytes` })
const missing = await exp.execute({ format: 'md', planId: 'missing-id' })
check('export error output validates against the output schema', () => { const issues = validateJsonSchemaValue(missing, exp.output.schema, ''); if (issues.length) throw new Error(issues.join('; ')); return missing.message })

const argsIssues = (tool, args) => validateJsonSchemaValue(tool.parameters, args, '')
check('a full request (numeric weekdays, time-off ranges) passes argument validation', () => { const issues = argsIssues(solve, { problem: request, effort: 'balanced' }); if (issues.length) throw new Error(issues.join('; ')); return `${issues.length} violations` })
const rejected = [
  ['an unknown effort', () => argsIssues(solve, { problem: request, effort: 'turbo' })],
  ['export without a format', () => argsIssues(exp, {})],
  ['an unsupported export format', () => argsIssues(exp, { format: 'docx' })],
  ['a malformed staff list', () => argsIssues(solve, { problem: { ...request, staff: 'x' } })],
  ['an unknown top-level key', () => argsIssues(solve, { problem: request, ignore: true })],
  ['a time-off object without dates', () => argsIssues(solve, { problem: { ...request, staff: [{ id: 'x', timeOff: [{ from: '2027-01-01' }] }] } })],
  ['an out-of-range weekday', () => argsIssues(solve, { problem: { ...request, staff: [{ id: 'x', availability: [{ from: '08:00', to: '12:00', days: [7] }] }] } })],
]
for (const [label, fn] of rejected) check(`${label} is rejected before execution`, () => { const issues = fn(); if (issues.length === 0) throw new Error('expected a violation'); return `${issues.length} violation(s)` })

console.log(`real @deepseek-ai/dsh-tools ${realVersion}`)
console.log(results.join('\n'))
if (results.some(line => line.startsWith('FAIL'))) process.exit(1)
fs.rmSync(dir, { recursive: true, force: true })
console.log('real-tools passed: exit 0')
