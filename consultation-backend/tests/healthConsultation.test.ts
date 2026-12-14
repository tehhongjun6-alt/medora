import { describe, expect, it, vi } from 'vitest'
import { createHealthConsultation } from '../src/services/healthConsultation.js'
import type { DeepseekClient, StructuredCallInput } from '../src/services/llm/deepseekClient.js'

const answer = {
  advice: ['✅ **多喝水** — 少量多次。'],
  summary: '喉咙痛两天，先观察。',
  focusMode: 'assessment_first',
  followUpQuestions: [],
  possibleCauses: [],
  urgency: 'low',
  seekCareWhen: [],
  disclaimer: '🛡️ 温馨提示：仅供参考。',
}

describe('health consultation (DeepSeek)', () => {
  it('maps history roles, sends a strict-mode-safe schema and streams the summary', async () => {
    const callStructured = vi.fn(async (input: StructuredCallInput) => {
      // summary 不是第一栏也要能边收边显示
      const full = JSON.stringify(answer)
      input.onArgumentsDelta?.(full.slice(0, full.indexOf('先观察')))
      input.onArgumentsDelta?.(full)
      return answer
    })
    const client: DeepseekClient = { model: 'fake', callStructured }
    const generate = createHealthConsultation({ client })
    const summaries: string[] = []

    const result = await generate({
      message: '还是痛',
      history: [
        { role: 'user', content: '我喉咙痛' },
        { role: 'assistant', content: '痛了多久？' },
      ],
      onSummaryDelta: (summary) => summaries.push(summary),
    })

    const sent = callStructured.mock.calls[0][0]
    expect(sent.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(sent.schema)).not.toContain('maxItems')
    expect(summaries).toEqual(['喉咙痛两天，', '喉咙痛两天，先观察。'])
    expect(result.summary).toBe('喉咙痛两天，先观察。')
  })
})
