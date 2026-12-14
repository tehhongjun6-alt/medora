import { describe, expect, it, vi } from 'vitest'
import { createMedicalDataRouter } from '../src/routing/medicalDataRouter.js'
import type { DeepseekClient, StructuredCallInput } from '../src/services/llm/deepseekClient.js'
import { ModelServiceError } from '../src/services/llm/modelServiceError.js'

function fakeClient(callStructured: (input: StructuredCallInput) => Promise<unknown>): DeepseekClient {
  return { model: 'fake', callStructured: vi.fn(callStructured) }
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key))
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key))
  }
  return false
}

describe('medical data router (DeepSeek)', () => {
  it('sends a strict-mode-safe schema and uses the model route', async () => {
    const client = fakeClient(async () => ({
      route: 'medical_api',
      category: 'symptom',
      reason: '症状问诊',
      englishQueries: ['fever', 'headache', 'cough', 'sore throat', 'rash'],
      emergencyCategory: 'none',
      emergencyReason: '',
    }))
    const route = createMedicalDataRouter({ client, ruleFirst: false })

    const result = await route('我发烧头痛')

    const sent = vi.mocked(client.callStructured).mock.calls[0][0]
    // DeepSeek strict 模式不支持 maxItems
    expect(hasKey(sent.schema, 'maxItems')).toBe(false)
    expect(result.route).toBe('medical_api')
    // 多出来的词条仍然截到 4 个
    expect(result.searchQueries).toEqual(['fever', 'headache', 'cough', 'sore throat'])
  })

  it('falls back to the rule result when the model call fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const client = fakeClient(async () => {
      throw new ModelServiceError('TIMEOUT', '模型请求超时。')
    })
    const route = createMedicalDataRouter({ client, ruleFirst: false })

    const result = await route('你好')

    expect(result.route).toBe('direct_model')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
