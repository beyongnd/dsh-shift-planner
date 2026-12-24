import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EXPORT_FORMATS, defaultFileName, exportPlan } from '../lib/export.js'
import { buildResult, renderText, violationMessage } from '../lib/report.js'
import { buildProblem } from '../lib/model.js'
import { createSolver } from '../lib/solver.js'
import { crc32 } from '../lib/xlsx.js'

function plan(input, options = {}) {
  const built = buildProblem(input)
  const solution = createSolver(built.problem).solve({ effort: 'fast', ...options })
  return { plan: buildResultFor(built.problem, solution), problem: built.problem }
}

function buildResultFor(problem, solution) {
  return buildResult(problem, solution, { planId: 'plan-0001-aaaa', createdAt: '2026-12-24T01:02:03.000Z', effort: 'fast', seed: 1, warnings: ['提示甲被固定在不满足条件的班次'] })
}

const sample = {
  from: '2026-12-31', to: '2027-01-03',
  staff: [{ id: 'a', name: '张三' }, { id: 'b', name: '李四', avoid: [{ shiftId: '夜' }] }],
  shifts: [{ id: '白', start: '09:00', end: '17:00', headcount: 1 }, { id: '夜', start: '20:00', end: '26:00', headcount: 1, days: ['thu'] }],
  holidays: ['2027-01-01'], closed: ['2027-01-02'],
}

/** Minimal ZIP reader: central directory names, sizes and CRC check of each entry. */
function readZip(buffer) {
  const end = buffer.length - 22
  assert.equal(buffer.readUInt32LE(end), 0x06054b50)
  const count = buffer.readUInt16LE(end + 10)
  let offset = buffer.readUInt32LE(end + 16)
  const entries = []
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50)
    const method = buffer.readUInt16LE(offset + 10)
    const crc = buffer.readUInt32LE(offset + 16)
    const size = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const local = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
    const data = buffer.subarray(dataStart, dataStart + size)
    entries.push({ name, method, crc, size, data })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

test('crc32 matches the reference value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
})

test('xlsx is a valid store-only zip with four styled sheets', () => {
  const { plan: result } = plan(sample)
  const data = exportPlan(result, 'xlsx')
  assert.equal(data.ok, true)
  const entries = readZip(data.data)
  assert.deepEqual(entries.map(entry => entry.name), ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml', 'xl/worksheets/sheet4.xml'])
  for (const entry of entries) {
    assert.equal(entry.method, 0)
    assert.equal(crc32(entry.data), entry.crc, entry.name)
  }
  const byName = Object.fromEntries(entries.map(entry => [entry.name, entry.data.toString('utf8')]))
  assert.match(byName['xl/workbook.xml'], /name="按日排班"/)
  assert.match(byName['xl/workbook.xml'], /name="冲突与规则"/)
  assert.match(byName['xl/worksheets/sheet1.xml'], /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">日期<\/t><\/is><\/c>/)
  assert.match(byName['xl/worksheets/sheet1.xml'], /ySplit="1"/, 'header row is frozen')
  assert.match(byName['xl/worksheets/sheet2.xml'], /张三/)
  assert.match(byName['xl/worksheets/sheet3.xml'], /李四/)
  assert.match(byName['xl/worksheets/sheet4.xml'], /提示甲被固定在不满足条件的班次/)
  assert.doesNotMatch(byName['xl/styles.xml'], /\[|undefined/)
})

test('csv has a BOM and one row per shift', () => {
  const { plan: result } = plan(sample)
  const csv = exportPlan(result, 'csv').data
  assert.ok(csv.startsWith('\uFEFF日期,星期,班次,时间,需求人数,已排,人员,缺口\r\n'))
  const lines = csv.trim().split('\r\n')
  assert.equal(lines.length - 1, 3 + 1, '白 on 12-31, 01-01 and 01-03 (01-02 closed) plus 夜 on 12-31')
})

test('ics writes one event per assignment and ends overnight shifts the next day', () => {
  const { plan: result } = plan(sample)
  const ics = exportPlan(result, 'ics').data
  const events = ics.split('BEGIN:VEVENT').length - 1
  assert.equal(events, result.days.reduce((sum, day) => sum + day.slots.reduce((total, slot) => total + slot.staff.length, 0), 0))
  assert.match(ics, /DTSTART:20261231T200000\r\nDTEND:20270101T020000/)
  assert.match(ics, /DTSTAMP:20261224T010203Z/)
  assert.match(ics, /UID:plan-0001-aaaa-2026-12-31-夜-a\r\n/)
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line)
})

test('long ics lines are folded on UTF-8 boundaries', () => {
  const { plan: result } = plan({
    from: '2027-01-04', to: '2027-01-04',
    staff: [{ id: 'a', name: '名字很长很长很长很长很长很长很长很长很长很长的员工一号' }],
    shifts: [{ id: '班次名称也很长很长很长', start: '09:00', end: '17:00' }],
  })
  const ics = exportPlan(result, 'ics').data
  assert.match(ics, /SUMMARY:名字很长很长很长很长很长很长很长很长很长很长\r\n 的员工一号 · 班次名称也很长很长很长\r\n/)
})

test('html is a self-contained page with the staff matrix and conflict list', () => {
  const { plan: result } = plan(sample)
  const html = exportPlan(result, 'html').data
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /<h1>排班表<\/h1>/)
  assert.match(html, /<td><span class="shift" style="background:#dbe9ff">白<\/span><\/td>/)
  assert.match(html, /张三/)
  assert.doesNotMatch(html, /<script/i)
  assert.match(html, /提示甲被固定在不满足条件的班次/)
  assert.equal((html.match(/<table/g) ?? []).length, 4)
})

test('markdown and text views render the grid for the model', () => {
  const { plan: result } = plan(sample)
  const md = exportPlan(result, 'md').data
  assert.match(md, /^## 排班表 2026-12-31 ~ 2027-01-03\n覆盖率 \d+\/\d+/)
  assert.match(md, /### 2027-01-01 周五 · 节假日/)
  const text = renderText(result)
  assert.match(text, /\| 人员 \| 12-31 \| 01-01 \| 01-02 \| 01-03 \|/)
  assert.match(text, /张三 \| 夜 \| 休 \| — \| 白 \|/)
})

test('every format can be rendered in English too', () => {
  const { plan: result } = plan(sample)
  assert.match(exportPlan(result, 'csv', 'en').data, /Date,Day,Shift,Time,Needed,Assigned,Staff,Open/)
  assert.match(exportPlan(result, 'xlsx', 'en').data.toString('latin1'), /By day/)
  assert.match(exportPlan(result, 'md', 'en').data, /## Roster 2026-12-31/)
  assert.equal(defaultFileName(result, 'xlsx', 'en'), 'roster_2026-12-31_2027-01-03.xlsx')
})

test('unsupported formats and violation messages in both languages', () => {
  const { plan: result } = plan(sample)
  assert.deepEqual(exportPlan(result, 'docx'), { ok: false, error: '不支持的导出格式：docx（可选 xlsx / csv / ics / html / md）' })
  assert.equal(exportPlan(result, 'docx').ok, false)
  assert.deepEqual(EXPORT_FORMATS, ['xlsx', 'csv', 'ics', 'html', 'md'])
  const violation = { type: 'rest', staffId: 'a', name: '张三', detail: { prevDate: '2027-01-01', prevShift: '夜', date: '2027-01-02', shiftId: '白', gap: 4, required: 11 } }
  assert.equal(violationMessage(violation), '张三：2027-01-01 夜 结束后到 2027-01-02 白 仅休息 4 小时（要求 11 小时）')
  assert.equal(violationMessage(violation, 'en'), '张三: only 4h off between 2027-01-01 夜 and 2027-01-02 白 (minimum 11h)')
})

test('plan exports round-trip through JSON for later re-export', () => {
  const { plan: result } = plan(sample)
  const restored = JSON.parse(JSON.stringify(result))
  assert.deepEqual(exportPlan(restored, 'csv').data, exportPlan(result, 'csv').data)
  assert.ok(fs.existsSync(os.tmpdir()))
})
