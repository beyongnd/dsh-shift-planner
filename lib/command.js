/**
 * `/roster` slash command: view and export the latest roster without the model.
 *
 *   /roster                      show the latest plan (or help when there is none)
 *   /roster list                 saved plans
 *   /roster export <format> [path]
 *                                 xlsx | csv | ics | html | md
 *
 * Creating a roster needs the model (it turns the request into structured
 * input), so the command points there for that.
 * @module dsh-shift-planner/command
 */
import { renderText } from './report.js'

export const COMMAND_NAME = 'roster'

const USAGE = [
  '用法:',
  '  /roster                         查看最近一次排班表',
  '  /roster list                    已保存的排班方案',
  '  /roster export <格式> [路径]     导出 xlsx / csv / ics / html / md',
  '  /roster help                    本说明',
  '',
  '排新的班表请直接在对话里描述需求,例如「帮我排下周一到周日的班,早班晚班各 1 人」。',
].join('\n')

/**
 * @param {{ service: ReturnType<import('./service.js').createService> }} deps
 */
export function createRosterCommand(deps) {
  const service = deps.service
  return {
    name: COMMAND_NAME,
    description: '自动排班:查看最近排班表、导出 xlsx/csv/ics/html/md',
    input: { hint: '[list | export <格式> [路径] | help]' },
    handler(invocation) {
      const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
      const tokens = raw.split(/\s+/).filter(Boolean)
      const first = (tokens[0] ?? '').toLowerCase()

      if (first === 'help') return { kind: 'success', text: USAGE }
      if (first === 'list') {
        const plans = service.listPlans()
        if (plans.length === 0) return { kind: 'success', text: `还没有排班方案。\n${USAGE}` }
        return { kind: 'success', text: ['已保存的排班方案（新→旧）:', ...[...plans].reverse().map(item => `- ${item.from} ~ ${item.to} · ${item.createdAt} · id ${item.planId.slice(0, 8)}`)].join('\n') }
      }
      if (first === 'export') {
        const format = (tokens[1] ?? '').toLowerCase()
        const target = tokens.slice(2).join(' ')
        const written = service.exportById({ format, path: target })
        return { kind: written.ok ? 'success' : 'error', text: written.ok ? `已导出到 ${written.path}（${written.bytes} 字节）` : `${written.error}\n${USAGE}` }
      }
      if (first !== '') return { kind: 'error', text: `无法识别「${tokens[0]}」。\n${USAGE}` }

      const entry = service.latestPlan()
      if (entry === null) return { kind: 'success', text: `还没有排班方案。\n${USAGE}` }
      return { kind: 'success', text: renderText(entry.result) }
    },
  }
}
