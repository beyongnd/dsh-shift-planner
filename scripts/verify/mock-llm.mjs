// Local OpenAI-compatible mock "model" for one real agent round.
// Turn 1: call roster_solve (+ xlsx export). Turn 2: call roster_export (csv).
// Turn 3: final text. Every request is appended to mock-log.jsonl.
import { appendFileSync, mkdirSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const PORT = 13881
const LOG = 'mock-log.jsonl' // written to the current working directory
const OUT_DIR = path.resolve('round-out') // exported files land here; the mock passes this path to both tools
mkdirSync(OUT_DIR, { recursive: true })

const SOLVE_ARGS = {
  problem: {
    from: '2027-01-04',
    to: '2027-01-06',
    staff: [
      { id: 'zhangsan', name: '张三', skills: ['cashier'], maxHoursPerWeek: 24 },
      { id: 'lisi', name: '李四', skills: ['cashier', 'barista'], maxHoursPerWeek: 24 },
      { id: 'wangwu', name: '王五', skills: ['barista'], maxHoursPerWeek: 24, timeOff: ['2027-01-05'] },
    ],
    shifts: [
      { id: '早班', start: '08:00', end: '16:00', headcount: 1 },
      { id: '晚班', start: '16:00', end: '24:00', headcount: 1 },
    ],
  },
  effort: 'fast',
  seed: 7,
  exportFormats: ['xlsx'],
  outputDir: OUT_DIR,
}

function chunk(delta, finish = null) {
  return { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1, model: 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] }
}

function toolCall(id, name, args) {
  return [
    chunk({ role: 'assistant', content: '' }),
    chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }),
    chunk({}, 'tool_calls'),
  ]
}

function text(content) {
  return [chunk({ role: 'assistant', content }), chunk({}, 'stop')]
}

function decide(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const tools = Array.isArray(body.tools) ? body.tools.map(item => item.function?.name).filter(Boolean) : []
  const toolMessages = messages.filter(item => item.role === 'tool')
  const names = toolMessages.map(item => item.name).filter(Boolean)
  const last = messages[messages.length - 1]
  if (tools.includes('roster_solve') && toolMessages.length === 0) return toolCall('call_solve', 'roster_solve', SOLVE_ARGS)
  if (tools.includes('roster_export') && toolMessages.length === 1) return toolCall('call_export', 'roster_export', { format: 'csv', path: OUT_DIR })
  if (toolMessages.length >= 2) {
    // The model is shown the tool's rendered text (output.render), not the raw JSON.
    const ok = toolMessages.length === 2 && toolMessages.every(item => /排班表|已导出到/.test(String(item.content)))
    return text(ok ? 'MOCK_DONE: roster_solve 与 roster_export 都返回了正常结果。' : 'MOCK_DONE: 有工具调用没有返回正常结果。')
  }
  return text('排班助手')
}

const server = http.createServer((request, response) => {
  let raw = ''
  request.on('data', part => { raw += part })
  request.on('end', () => {
    if (!/\/chat\/completions$/.test(request.url ?? '')) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: `mock: unexpected ${request.method} ${request.url}` } }))
      return
    }
    let body = {}
    try { body = JSON.parse(raw) } catch { /* handled below */ }
    const messages = Array.isArray(body.messages) ? body.messages : []
    const last = messages[messages.length - 1]
    appendFileSync(LOG, `${JSON.stringify({
      at: new Date().toISOString(),
      model: body.model,
      stream: body.stream,
      streamOptions: body.stream_options ?? null,
      hasAuthorization: Boolean(request.headers.authorization),
      tools: (body.tools ?? []).map(item => ({ name: item.function?.name, descriptionChars: item.function?.description?.length, parameterKeys: Object.keys(item.function?.parameters?.properties ?? {}) })),
      toolChoice: body.tool_choice ?? null,
      roles: messages.map(item => item.role),
      lastRole: last?.role,
      toolCallArguments: messages.flatMap(item => (Array.isArray(item.tool_calls) ? item.tool_calls : [])).map(item => item.function?.arguments),
      lastToolResult: last?.role === 'tool' ? String(last.content).slice(0, 600) : null,
    })}\n`)
    const chunks = decide(body)
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    for (const item of chunks) response.write(`data: ${JSON.stringify(item)}\n\n`)
    response.write(`data: ${JSON.stringify({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1, model: 'mock-model', choices: [], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } })}\n\n`)
    response.write('data: [DONE]\n\n')
    response.end()
  })
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock llm listening on http://127.0.0.1:${PORT}/v1`))
