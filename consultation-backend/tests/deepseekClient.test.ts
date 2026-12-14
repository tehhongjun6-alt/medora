import { describe, expect, it, vi } from 'vitest'
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParams,
} from 'openai/resources/chat/completions'
import {
  createDeepseekClient,
  type CreateCompletion,
} from '../src/services/llm/deepseekClient.js'
import { ModelServiceError } from '../src/services/llm/modelServiceError.js'
import { extractPartialSummary } from '../src/services/partialSummary.js'

const schema = {
  type: 'object',
  properties: { summary: { type: 'string' } },
  required: ['summary'],
  additionalProperties: false,
}

const input = {
  system: '系统提示',
  messages: [{ role: 'user' as const, content: '我喉咙痛' }],
  schema,
}

function completion(options: {
  args?: string
  content?: string
  finishReason?: string
}): ChatCompletion {
  return {
    id: 'x',
    object: 'chat.completion',
    created: 0,
    model: 'fake',
    choices: [
      {
        index: 0,
        logprobs: null,
        finish_reason: (options.finishReason ?? 'tool_calls') as 'tool_calls',
        message: {
          role: 'assistant',
          content: options.content ?? null,
          refusal: null,
          tool_calls:
            options.args === undefined
              ? undefined
              : [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'submit_answer', arguments: options.args },
                  },
                ],
        },
      },
    ],
  }
}

function chunk(args: string, finishReason: string | null = null): ChatCompletionChunk {
  return {
    id: 'x',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake',
    choices: [
      {
        index: 0,
        finish_reason: finishReason as 'tool_calls' | null,
        delta: { tool_calls: [{ index: 0, function: { arguments: args } }] },
      },
    ],
  }
}

async function* streamOf(...chunks: ChatCompletionChunk[]) {
  for (const item of chunks) yield item
}

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { status })
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(ModelServiceError)
  expect((error as ModelServiceError).code).toBe(code)
}

describe('deepseekClient', () => {
  it('forces the tool call with strict mode and returns the parsed arguments', async () => {
    const create = vi.fn<CreateCompletion>(async () =>
      completion({ args: '{"summary":"多喝水"}' }),
    )
    const client = createDeepseekClient({ model: 'm', createCompletion: create })

    await expect(client.callStructured(input)).resolves.toEqual({ summary: '多喝水' })

    const body = create.mock.calls[0][0] as ChatCompletionCreateParams
    expect(body.model).toBe('m')
    expect(body.stream).toBe(false)
    expect(body.messages[0]).toEqual({ role: 'system', content: '系统提示' })
    expect(body.messages[1]).toEqual({ role: 'user', content: '我喉咙痛' })
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'submit_answer' } })
    const tool = body.tools?.[0] as { function: { strict?: boolean; parameters?: unknown } }
    expect(tool.function.strict).toBe(true)
    expect(tool.function.parameters).toBe(schema)
  })

  it('streams tool arguments so the summary can be shown early', async () => {
    const create = vi.fn<CreateCompletion>(async () =>
      streamOf(chunk('{"summ'), chunk('ary":"多喝'), chunk('水"}', 'tool_calls')),
    )
    const client = createDeepseekClient({ createCompletion: create })
    const summaries: string[] = []

    const result = await client.callStructured({
      ...input,
      onArgumentsDelta: (soFar) => {
        const summary = extractPartialSummary(soFar)
        if (summary) summaries.push(summary)
      },
    })

    expect(create.mock.calls[0][0].stream).toBe(true)
    expect(result).toEqual({ summary: '多喝水' })
    expect(summaries).toEqual(['多喝', '多喝水'])
  })

  it('retries on 429 / 5xx and then succeeds', async () => {
    const create = vi
      .fn<CreateCompletion>()
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce(completion({ args: '{"summary":"ok"}' }))
    const client = createDeepseekClient({ maxAttempts: 2, createCompletion: create })

    await expect(client.callStructured(input)).resolves.toEqual({ summary: 'ok' })
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('gives up with API_ERROR after the last attempt, and does not retry 400', async () => {
    const busy = vi.fn<CreateCompletion>().mockRejectedValue(httpError(429))
    await expectCode(
      createDeepseekClient({ maxAttempts: 2, createCompletion: busy }).callStructured(input),
      'API_ERROR',
    )
    expect(busy).toHaveBeenCalledTimes(2)

    const badRequest = vi.fn<CreateCompletion>().mockRejectedValue(httpError(400))
    await expectCode(
      createDeepseekClient({ maxAttempts: 2, createCompletion: badRequest }).callStructured(input),
      'API_ERROR',
    )
    expect(badRequest).toHaveBeenCalledTimes(1)
  })

  it('maps timeouts to TIMEOUT', async () => {
    const timeoutError = Object.assign(new Error('Request timed out.'), {
      name: 'APIConnectionTimeoutError',
    })
    const create = vi.fn<CreateCompletion>().mockRejectedValue(timeoutError)
    await expectCode(
      createDeepseekClient({ createCompletion: create }).callStructured(input),
      'TIMEOUT',
    )
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('maps content_filter to REFUSED and length to INVALID_RESPONSE', async () => {
    const filtered = vi.fn<CreateCompletion>(async () =>
      completion({ args: '', finishReason: 'content_filter' }),
    )
    await expectCode(
      createDeepseekClient({ createCompletion: filtered }).callStructured(input),
      'REFUSED',
    )

    const cut = vi.fn<CreateCompletion>(async () =>
      completion({ args: '{"summary":"写到一半', finishReason: 'length' }),
    )
    await expectCode(
      createDeepseekClient({ createCompletion: cut }).callStructured(input),
      'INVALID_RESPONSE',
    )
  })

  it('maps empty output and broken JSON to INVALID_RESPONSE', async () => {
    const empty = vi.fn<CreateCompletion>(async () => completion({}))
    await expectCode(
      createDeepseekClient({ createCompletion: empty }).callStructured(input),
      'INVALID_RESPONSE',
    )

    const broken = vi.fn<CreateCompletion>(async () => completion({ args: '{"summary":' }))
    await expectCode(
      createDeepseekClient({ createCompletion: broken }).callStructured(input),
      'INVALID_RESPONSE',
    )
  })

  it('accepts JSON placed in normal content when no tool call came back', async () => {
    const create = vi.fn<CreateCompletion>(async () =>
      completion({ content: '{"summary":"ok"}', finishReason: 'stop' }),
    )
    await expect(
      createDeepseekClient({ createCompletion: create }).callStructured(input),
    ).resolves.toEqual({ summary: 'ok' })
  })

  it('throws NOT_CONFIGURED when there is no API key', async () => {
    const saved = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    try {
      await expectCode(createDeepseekClient().callStructured(input), 'NOT_CONFIGURED')
    } finally {
      if (saved !== undefined) process.env.DEEPSEEK_API_KEY = saved
    }
  })
})
