/**
 * Plan exporters for dsh-shift-planner: xlsx, csv, ics, html and markdown.
 *
 * Every exporter works from the persisted plan object only, so a plan can be
 * re-exported later in another format without re-running the solver.
 * @module dsh-shift-planner/export
 */
import { dayName, translator } from './labels.js'
import { parseDate } from './model.js'
import { renderText, violationMessage } from './report.js'
import { buildXlsx } from './xlsx.js'

export const EXPORT_FORMATS = Object.freeze(['xlsx', 'csv', 'ics', 'html', 'md'])

const MIME = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv; charset=utf-8', ics: 'text/calendar; charset=utf-8', html: 'text/html; charset=utf-8', md: 'text/markdown; charset=utf-8' }
const PALETTE = ['#dbe9ff', '#d9f0e1', '#fde9cf', '#eadcf8', '#d6ecf5', '#f6d9e4', '#e6e3d5', '#cfe8da', '#e3ddf3', '#f3dfd6']

const pad2 = value => (value < 10 ? `0${value}` : String(value))

function shortDate(date) {
  return date.slice(5)
}

/** One row per (day, shift): the long format shared by csv / ics / html. */
function longRows(result, locale) {
  const t = translator(locale)
  return result.days.flatMap(day => day.slots.map(slot => ({
    date: day.date,
    weekday: dayName(day.dow, t),
    weekend: day.weekend,
    holiday: day.holiday,
    shiftId: slot.shiftId,
    start: slot.start,
    end: slot.end,
    need: slot.need,
    staff: slot.staff,
    missing: slot.missing,
  })))
}

/** Rows per person with one cell per day. */
function staffMatrix(result) {
  return result.staff.map(person => ({
    person,
    cells: result.days.map(day => day.slots.filter(slot => slot.staff.some(member => member.id === person.id)).map(slot => slot.shiftId).join('/')),
  }))
}

function rulesRows(result, t) {
  const rules = result.rules
  return [
    [t('ruleMinRest'), `${rules.minRestHours} ${t('hoursUnit')}`],
    [t('ruleOneShift'), rules.oneShiftPerDay ? t('yes') : t('no')],
    [t('ruleConsecutive'), `${rules.maxConsecutiveDays} ${t('daysUnit')}`],
    [t('ruleWeekStart'), rules.weekStart === 'sun' ? t('sunday') : t('monday')],
    [t('ruleFairness'), String(rules.fairness)],
    [t('rulePreference'), String(rules.preferenceWeight)],
    [t('ruleWeekend'), rules.balanceWeekends ? t('yes') : t('no')],
  ]
}

function summaryRows(result, t) {
  const summary = result.summary
  return [
    [t('date'), `${result.from} ~ ${result.to}`],
    [t('coverage'), `${summary.filled}/${summary.positions} (${summary.coveragePct}%)`],
    [t('hard'), String(result.violations.filter(v => v.severity === 'error').length)],
    [t('elapsed'), `${result.solver.elapsedMs} ms`],
    [t('seed'), String(result.solver.seed)],
  ]
}

function toXlsx(result, locale) {
  const t = translator(locale)
  const header = labels => labels.map(label => ({ value: label, style: 1 }))

  const dayRows = [header([t('date'), t('weekday'), t('shift'), t('time'), t('need'), t('filled'), t('staff'), t('missing')])]
  for (const row of longRows(result, locale)) {
    const style = row.holiday ? 6 : row.weekend ? 3 : 0
    dayRows.push([
      { value: row.date, style }, { value: row.weekday, style: style === 0 ? 2 : style }, { value: row.shiftId, style: style === 0 ? 2 : style },
      { value: `${row.start}-${row.end}`, style: style === 0 ? 2 : style }, row.need, row.staff.length,
      { value: row.staff.map(member => member.name).join('、') || t('none') }, { value: row.missing > 0 ? row.missing : 0, style: row.missing > 0 ? 4 : 2 },
    ])
  }

  const matrix = [header([t('name'), ...result.days.map(day => `${shortDate(day.date)} ${dayName(day.dow, t)}`), t('totalHours'), t('totalShifts')])]
  result.days.forEach((day, index) => { if (day.weekend) matrix[0][index + 1] = { ...matrix[0][index + 1], style: 3 }; if (day.holiday) matrix[0][index + 1] = { ...matrix[0][index + 1], style: 6 } })
  for (const { person, cells } of staffMatrix(result)) {
    matrix.push([person.name, ...cells.map((cell, index) => ({ value: cell || (result.days[index].closed ? '—' : ''), style: cell ? 2 : 5 })), person.hours, person.shifts])
  }

  const weekCount = result.staff[0]?.weeks.length ?? 0
  const stats = [header([t('name'), t('totalHours'), t('totalShifts'), t('weekends'), t('holidays'), t('prefer'), t('avoid'), ...Array.from({ length: weekCount }, (_, index) => `${t('week', { n: index + 1 })} (${t('hours')})`), t('note')])]
  for (const person of result.staff) {
    stats.push([person.name, person.hours, person.shifts, person.weekends, person.holidays, person.preferHits, person.avoidHits, ...person.weeks.map(week => week.hours), person.note])
  }

  const issues = []
  for (const [key, value] of summaryRows(result, t)) issues.push([{ value: key, style: 1 }, value])
  issues.push([])
  for (const [key, value] of rulesRows(result, t)) issues.push([{ value: key, style: 1 }, value])
  issues.push([])
  issues.push([{ value: t('violations'), style: 1 }])
  for (const violation of result.violations) issues.push([{ value: violation.severity === 'error' ? '✗' : '!', style: violation.severity === 'error' ? 4 : 3 }, violationMessage(violation, locale)])
  if (result.violations.length === 0) issues.push([t('none')])
  for (const warning of result.warnings) issues.push([{ value: '!', style: 3 }, warning])

  return buildXlsx([
    { name: t('sheetDay'), rows: dayRows, cols: [12, 8, 10, 13, 10, 8, 36, 8], freeze: true },
    { name: t('sheetStaff'), rows: matrix, cols: [12, ...result.days.map(() => 9), 11, 11], freeze: true },
    { name: t('sheetStats'), rows: stats, cols: [12, 11, 11, 11, 11, 11, 11, ...Array.from({ length: weekCount }, () => 13), 40], freeze: true },
    { name: t('sheetIssues'), rows: issues, cols: [22, 90] },
  ])
}

function csvCell(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function toCsv(result, locale) {
  const t = translator(locale)
  const lines = [[t('date'), t('weekday'), t('shift'), t('time'), t('need'), t('filled'), t('staff'), t('missing')].join(',')]
  for (const row of longRows(result, locale)) {
    lines.push([row.date, row.weekday, row.shiftId, `${row.start}-${row.end}`, row.need, row.staff.length, row.staff.map(member => member.name).join('、'), row.missing].map(csvCell).join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

function foldLine(line) {
  const bytes = Buffer.from(line, 'utf8')
  if (bytes.length <= 74) return [line]
  const out = []
  let start = 0
  let first = true
  while (start < bytes.length) {
    // 75 octets per line, minus the leading space every continuation line carries; never split a UTF-8 character.
    let limit = Math.min(first ? 75 : 74, bytes.length - start)
    while (limit > 1 && limit < bytes.length - start && (bytes[start + limit] & 0xc0) === 0x80) limit -= 1
    out.push(`${first ? '' : ' '}${bytes.subarray(start, start + limit).toString('utf8')}`)
    start += limit
    first = false
  }
  return out
}

function icsText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

function toIcs(result) {
  const stamp = `${result.createdAt.replace(/[-:]/g, '').slice(0, 15)}Z`
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//dsh-shift-planner//Shift Roster//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(`${result.shifts.length > 0 ? '排班表' : ''} ${result.from} ~ ${result.to}`)}`]
  for (const row of result.days.flatMap(day => day.slots.map(slot => ({ ...slot, date: day.date })))) {
    const start = parseDate(row.date)
    const startMinutes = Number(row.start.slice(0, 2)) * 60 + Number(row.start.slice(3))
    const endParts = row.end.split(':').map(Number)
    const endMinutes = endParts[0] * 60 + endParts[1]
    // The end time is stored as typed: 26:00 or 02:00 after a 20:00 start both mean the next day.
    const endDay = endMinutes >= 1440 || endMinutes <= startMinutes ? 1 : 0
    const end = new Date(Date.UTC(start.year, start.month - 1, start.day + endDay))
    const stampOf = (date, minutes) => `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(Math.floor((minutes % 1440) / 60))}${pad2(minutes % 60)}00`
    for (const member of row.staff) {
      lines.push('BEGIN:VEVENT')
      lines.push(...foldLine(`UID:${icsText(`${result.planId}-${row.date}-${row.shiftId}-${member.id}`)}`))
      lines.push(`DTSTAMP:${stamp}`)
      lines.push(`DTSTART:${stampOf(new Date(Date.UTC(start.year, start.month - 1, start.day)), startMinutes)}`)
      lines.push(`DTEND:${stampOf(end, endMinutes)}`)
      lines.push(...foldLine(`SUMMARY:${icsText(`${member.name} · ${row.shiftId}`)}`))
      lines.push(...foldLine(`DESCRIPTION:${icsText(`${row.start}-${row.end} ${row.shiftId}；人员：${row.staff.map(item => item.name).join('、')}`)}`))
      lines.push('END:VEVENT')
    }
  }
  lines.push('END:VCALENDAR')
  return `${lines.join('\r\n')}\r\n`
}

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function toHtml(result, locale) {
  const t = translator(locale)
  const colorOf = new Map(result.shifts.map((shift, index) => [shift.id, PALETTE[index % PALETTE.length]]))
  const summary = result.summary
  const cells = []
  cells.push(`<header><h1>${escapeHtml(t('rosterTitle'))}</h1><p class="range">${escapeHtml(result.from)} ~ ${escapeHtml(result.to)}</p>`)
  cells.push(`<ul class="stats"><li>${escapeHtml(t('coverage'))} <b>${summary.filled}/${summary.positions}</b> (${summary.coveragePct}%)</li><li>${escapeHtml(t('hard'))} <b>${result.violations.filter(v => v.severity === 'error').length}</b></li><li>${escapeHtml(t('people'))} <b>${result.staff.length}</b></li></ul></header>`)
  cells.push('<div class="legend">' + result.shifts.map(shift => `<span class="chip"><i style="background:${colorOf.get(shift.id)}"></i>${escapeHtml(shift.id)} ${escapeHtml(`${shift.start}-${shift.end}`)}</span>`).join('') + '</div>')

  cells.push('<h2>' + escapeHtml(t('sheetStaff')) + '</h2><table class="grid"><thead><tr><th>' + escapeHtml(t('name')) + '</th>')
  result.days.forEach(day => cells.push(`<th class="${day.weekend ? 'weekend' : ''} ${day.holiday ? 'holiday' : ''}">${escapeHtml(shortDate(day.date))}<small>${escapeHtml(dayName(day.dow, t))}</small></th>`))
  cells.push(`<th>${escapeHtml(t('totalHours'))}</th><th>${escapeHtml(t('totalShifts'))}</th></tr></thead><tbody>`)
  for (const { person, cells: rowCells } of staffMatrix(result)) {
    cells.push(`<tr><th>${escapeHtml(person.name)}</th>`)
    result.days.forEach((day, index) => {
      const cell = rowCells[index]
      cells.push(`<td class="${day.weekend ? 'weekend' : ''}">${cell.split('/').map(id => `<span class="shift" style="background:${colorOf.get(id)}">${escapeHtml(id)}</span>`).join('') || (day.closed ? '<span class="closed">—</span>' : '')}</td>`)
    })
    cells.push(`<td class="num">${person.hours}</td><td class="num">${person.shifts}</td></tr>`)
  }
  cells.push('</tbody></table>')

  cells.push('<h2>' + escapeHtml(t('sheetDay')) + '</h2><table class="day"><thead><tr>' + [t('date'), t('weekday'), t('shift'), t('time'), t('need'), t('staff')].map(label => `<th>${escapeHtml(label)}</th>`).join('') + '</tr></thead><tbody>')
  for (const row of longRows(result, locale)) {
    cells.push(`<tr class="${row.holiday ? 'holiday' : row.weekend ? 'weekend' : ''}"><td>${escapeHtml(row.date)}</td><td>${escapeHtml(row.weekday)}</td><td><span class="shift" style="background:${colorOf.get(row.shiftId)}">${escapeHtml(row.shiftId)}</span></td><td>${escapeHtml(`${row.start}-${row.end}`)}</td><td class="num">${row.need}</td><td class="${row.missing > 0 ? 'gap' : ''}">${escapeHtml(row.staff.map(member => member.name).join('、') || t('none'))}${row.missing > 0 ? ` <em>${escapeHtml(`缺 ${row.missing}`)}</em>` : ''}</td></tr>`)
  }
  cells.push('</tbody></table>')

  const weekCount = result.staff[0]?.weeks.length ?? 0
  cells.push('<h2>' + escapeHtml(t('sheetStats')) + '</h2><table class="day"><thead><tr>' + [t('name'), t('totalHours'), t('totalShifts'), t('weekends'), t('holidays'), ...Array.from({ length: weekCount }, (_, index) => t('week', { n: index + 1 })), t('note')].map(label => `<th>${escapeHtml(label)}</th>`).join('') + '</tr></thead><tbody>')
  for (const person of result.staff) {
    cells.push(`<tr><td>${escapeHtml(person.name)}</td><td class="num">${person.hours}</td><td class="num">${person.shifts}</td><td class="num">${person.weekends}</td><td class="num">${person.holidays}</td>${person.weeks.map(week => `<td class="num">${week.hours}</td>`).join('')}<td>${escapeHtml(person.note)}</td></tr>`)
  }
  cells.push('</tbody></table>')

  cells.push('<h2>' + escapeHtml(t('violations')) + '</h2>')
  const issues = [...result.violations.map(violation => `<li class="${violation.severity}">${escapeHtml(violationMessage(violation, locale))}</li>`), ...result.warnings.map(warning => `<li class="warn">${escapeHtml(warning)}</li>`)]
  cells.push(issues.length === 0 ? `<p class="ok">${escapeHtml(locale === 'en' ? 'No conflicts: every hard rule is satisfied.' : '没有冲突：所有硬约束均已满足。')}</p>` : `<ul class="issues">${issues.join('')}</ul>`)
  cells.push('<h2>' + escapeHtml(t('rules')) + '</h2><table class="day"><tbody>' + rulesRows(result, t).map(([key, value]) => `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(value)}</td></tr>`).join('') + '</tbody></table>')

  return `<!doctype html>
<html lang="${locale === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${t('rosterTitle')} ${result.from} ~ ${result.to}`)}</title>
<style>
:root{color-scheme:light;--ink:#1f2937;--muted:#6b7280;--line:#e5e7eb;--week:#fff7ea;--holiday:#e9f6ee;--gap:#c62828;font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;padding:32px;color:var(--ink);background:#f6f7f9;font-size:14px;line-height:1.5}
main{max-width:1280px;margin:0 auto;background:#fff;padding:28px 32px;border-radius:12px;box-shadow:0 1px 3px rgba(16,24,40,.08)}
h1{margin:0;font-size:24px}h2{margin:28px 0 10px;font-size:16px}.range{margin:4px 0 0;color:var(--muted)}
.stats{list-style:none;padding:0;margin:14px 0 0;display:flex;gap:18px;flex-wrap:wrap}.stats b{color:#1d4ed8}
.legend{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0 0}.chip{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border:1px solid var(--line);border-radius:999px;font-size:12px}.chip i{width:12px;height:12px;border-radius:3px;display:inline-block}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;white-space:nowrap}thead th{background:#f3f4f6;font-weight:600}
.grid th:first-child{position:sticky;left:0;background:#fff;z-index:1}.grid thead th:first-child{z-index:2}
th small{display:block;font-weight:400;color:var(--muted);font-size:11px}.weekend{background:var(--week)}.holiday{background:var(--holiday)}
td{vertical-align:top}.shift{display:inline-block;padding:1px 8px;border-radius:6px;margin:1px 2px;white-space:nowrap}.num{text-align:right;font-variant-numeric:tabular-nums}.closed{color:#9ca3af}
.gap{color:var(--gap);font-weight:600}.day td:nth-child(n+2){white-space:normal}
.issues{padding-left:18px}.issues .error{color:#b91c1c}.issues .warn{color:#92400e}.ok{color:#15803d}
footer{margin-top:24px;color:var(--muted);font-size:12px}
@media print{body{background:#fff;padding:0;font-size:11px}main{box-shadow:none;padding:0;max-width:none}@page{size:A4 landscape;margin:10mm}h2{break-after:avoid}table{break-inside:auto}tr{break-inside:avoid}}
</style></head>
<body><main>${cells.join('')}<footer>${escapeHtml(t('rosterTitle'))} · dsh-shift-planner · ${escapeHtml(result.planId.slice(0, 8))}</footer></main></body></html>`
}

function toMarkdown(result, locale) {
  const t = translator(locale)
  const lines = [renderText(result, locale), '']
  for (const day of result.days) {
    lines.push(`### ${day.date} ${dayName(day.dow, t)}${day.holiday ? ` · ${locale === 'en' ? 'holiday' : '节假日'}` : ''}`)
    if (day.slots.length === 0) { lines.push('', locale === 'en' ? 'Closed / no shifts.' : '休息，无班次。'); continue }
    lines.push('')
    lines.push(`| ${[t('shift'), t('time'), t('staff'), t('need')].join(' | ')} |`)
    lines.push('|---|---|---|---|')
    for (const slot of day.slots) lines.push(`| ${slot.shiftId} | ${slot.start}-${slot.end} | ${escapeMarkdown(slot.staff.map(member => member.name).join('、')) || t('none')}${slot.missing > 0 ? ` （${locale === 'en' ? `missing ${slot.missing}` : `缺 ${slot.missing} 人`}）` : ''} | ${slot.need} |`)
    lines.push('')
  }
  if (result.warnings.length > 0) lines.push(`${t('warnings')}：`, ...result.warnings.map(warning => `- ${warning}`), '')
  return lines.join('\n')
}

function escapeMarkdown(value) {
  return String(value).replace(/\|/g, '\\|')
}

/**
 * Render a plan in one format.
 * @param {object} result plan from `buildResult`
 * @param {string} format one of EXPORT_FORMATS
 * @param {'zh'|'en'} locale
 * @returns {{ ok: true, data: Buffer|string, mime: string } | { ok: false, error: string }}
 */
export function exportPlan(result, format, locale = 'zh') {
  if (!EXPORT_FORMATS.includes(format)) return { ok: false, error: `不支持的导出格式：${format}（可选 ${EXPORT_FORMATS.join(' / ')}）` }
  const lang = locale === 'en' ? 'en' : 'zh'
  switch (format) {
    case 'xlsx': return { ok: true, data: toXlsx(result, lang), mime: MIME.xlsx }
    case 'csv': return { ok: true, data: toCsv(result, lang), mime: MIME.csv }
    case 'ics': return { ok: true, data: toIcs(result), mime: MIME.ics }
    case 'html': return { ok: true, data: toHtml(result, lang), mime: MIME.html }
    default: return { ok: true, data: toMarkdown(result, lang), mime: MIME.md }
  }
}

/** Default file name for a plan: `排班表_2026-12-28_2027-01-03.xlsx`. */
export function defaultFileName(result, format, locale = 'zh') {
  const base = locale === 'en' ? `roster_${result.from}_${result.to}` : `排班表_${result.from}_${result.to}`
  return `${base}.${format}`
}
