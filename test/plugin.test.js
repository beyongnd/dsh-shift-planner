import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DEFAULT_CONFIG, Config, apply, resolveConfig } from '../lib/index.js'
import { createStore, resolveDataDir } from '../lib/store.js'

const request = {
  from: '2027-01-04', to: '2027-01-10',
  staff: [{ id: 'a', name: '张三' }, { id: 'b', name: '李四' }, { id: 'c', name: '王五' }],
  shifts: [{ id: '白', start: '09:00', end: '17:00', headcount: 2 }],
}

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shift-planner-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  const logs = []
  const registered = { tools: [], command: null, commandAvailable: true }
  const ctx = {
    logger: { info: (message) => logs.push(message) },
    tools: { register: (tool) => registered.tools.push(tool) },
    inject(names, callback) {
      if (names[0] !== 'commands' || !registered.commandAvailable) return
      callback({ commands: { register: (command) => { registered.command = command } } })
    },
  }
  return {
    root, ctx, logs, registered,
    restore: () => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous },
  }
}

test('config has working defaults and rejects unknown effort values', () => {
  assert.deepEqual(resolveConfig({}), DEFAULT_CONFIG)
  assert.deepEqual(resolveConfig(null), DEFAULT_CONFIG)
  assert.equal(resolveConfig({ defaultEffort: 'thorough', exportDir: ' C:/tmp ' }).defaultEffort, 'thorough')
  assert.equal(resolveConfig({ defaultEffort: 'turbo' }).defaultEffort, 'balanced')
  assert.equal(resolveConfig({ defaultEffort: 'thorough', exportDir: ' C:/tmp ' }).exportDir, 'C:/tmp')
  assert.deepEqual(Config({}), DEFAULT_CONFIG)
})

test('resolveDataDir prefers config, then $DSH_HOME, then ~/.dsh', () => {
  const previous = process.env.DSH_HOME
  try {
    delete process.env.DSH_HOME
    assert.equal(resolveDataDir(''), path.join(os.homedir(), '.dsh', 'dsh-shift-planner'))
    process.env.DSH_HOME = path.join(os.tmpdir(), 'dsh-home-x')
    assert.equal(resolveDataDir(''), path.join(os.tmpdir(), 'dsh-home-x', 'dsh-shift-planner'))
    assert.equal(resolveDataDir(path.join(os.tmpdir(), 'custom')), path.join(os.tmpdir(), 'custom'))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

test('apply registers both tools, the command and stores plans under the DSH home', async () => {
  const env = workspace()
  try {
    apply(env.ctx, {})
    assert.deepEqual(env.registered.tools.map(tool => tool.name), ['roster_solve', 'roster_export'])
    assert.equal(env.registered.command.name, 'roster')
    assert.match(env.logs[0], /\[dsh-shift-planner\] loaded: tools roster_solve, roster_export; command \/roster/)

    const solve = env.registered.tools[0]
    const out = await solve.execute({ problem: request, exportFormats: ['xlsx', 'nope'], outputDir: path.join(env.root, 'exports') })
    assert.equal(out.ok, true)
    assert.match(out.message, /^排班完成/)
    assert.equal(out.errors.length, 0)
    assert.equal(out.plan.summary.coveragePct, 100)
    assert.equal(out.plan.violations.filter(item => item.severity === 'error').length, 0)
    assert.equal(out.exports[0].format, 'xlsx')
    assert.ok(fs.existsSync(out.exports[0].path))
    assert.equal(out.exports[1].error, '不支持的导出格式：nope（可选 xlsx / csv / ics / html / md）')
    assert.equal(out.exports[1].bytes, 0)
    assert.match(solve.output.render({}, out)[0].text, /^## 排班表 2027-01-04 ~ 2027-01-10/)

    const storeFile = path.join(env.root, 'dsh-shift-planner', 'plans.json')
    assert.ok(fs.existsSync(storeFile))
    const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    assert.equal(saved.plans.length, 1)
    assert.deepEqual(saved.plans[0].request, request)

    const exp = env.registered.tools[1]
    const csv = await exp.execute({ format: 'csv', path: path.join(env.root, 'sheet') })
    assert.equal(csv.ok, true)
    assert.equal(csv.path, path.join(env.root, 'sheet', '排班表_2027-01-04_2027-01-10.csv'))
    const en = await exp.execute({ format: 'html', planId: out.plan.planId, locale: 'en', path: path.join(env.root, 'html') })
    assert.match(fs.readFileSync(en.path, 'utf8'), /<h1>Shift roster<\/h1>/)

    const command = env.registered.command
    assert.match(command.handler({ rawInput: '' }).text, /^## 排班表/)
    assert.match(command.handler({ rawInput: 'list' }).text, /已保存的排班方案/)
    assert.equal(command.handler({ rawInput: 'export md ' + path.join(env.root, 'md') }).kind, 'success')
    assert.ok(fs.existsSync(path.join(env.root, 'md', '排班表_2027-01-04_2027-01-10.md')))
    assert.equal(command.handler({ rawInput: 'export pdf' }).kind, 'error')
    assert.match(command.handler({ rawInput: 'bogus' }).text, /无法识别「bogus」/)
  } finally {
    env.restore()
  }
})

test('invalid requests fail with readable errors and export works without commands', async () => {
  const env = workspace()
  env.registered.commandAvailable = false
  try {
    apply(env.ctx, { defaultEffort: 'fast' })
    const [solve, exp] = env.registered.tools
    assert.equal(env.registered.command, null)
    const failed = await solve.execute({ problem: { ...request, to: '2026-12-01' } })
    assert.equal(failed.ok, false)
    assert.deepEqual(failed.errors, ['to 不能早于 from'])
    assert.match(failed.message, /^排班需求有误：/)
    assert.match(solve.output.render({}, failed)[0].text, /^排班需求有误/)
    const nothing = await exp.execute({ format: 'xlsx' })
    assert.equal(nothing.ok, false)
    assert.match(nothing.message, /还没有排班方案/)
  } finally {
    env.restore()
  }
})

test('the plan store keeps the newest plans and survives a corrupted file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shift-planner-store-'))
  const file = path.join(root, 'plans.json')
  const store = createStore({ file })
  assert.equal(store.latest(), null)
  for (let index = 0; index < 14; index += 1) await store.add({ planId: `p${index}`, from: 'a', to: 'b', createdAt: String(index), days: [] }, { index })
  assert.equal(store.list().length, 12)
  assert.equal(store.latest().result.planId, 'p13')
  assert.equal(store.get('p1'), null)
  assert.equal(store.get('p13').request.index, 13)
  const reloaded = createStore({ file })
  assert.equal(reloaded.list().length, 12)

  fs.writeFileSync(file, '{not json')
  const broken = createStore({ file })
  assert.equal(broken.list().length, 0)
  assert.match(broken.saveError, /JSON/)
  await broken.add({ planId: 'fresh', from: 'a', to: 'b', createdAt: 'x', days: [] }, null)
  assert.equal(broken.saveError, '')
  fs.writeFileSync(file, JSON.stringify({ version: 1, plans: [{ result: { planId: 7 } }, { result: { planId: 'ok', days: [] } }] }))
  assert.equal(createStore({ file }).list().length, 1)
})
