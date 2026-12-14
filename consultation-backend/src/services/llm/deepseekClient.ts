/**
 * Medora 所有模型调用共用的 DeepSeek 转接头（OpenAI 格式的 /chat/completions）。
 *
 * 做法：强制模型调用一个工具（默认叫 submit_answer），并开启 strict 模式，
 * 这样模型交回来的工具参数一定是符合 JSON schema 的 JSON。
 *
 * 错误统一转成 ModelServiceError：
 * - 没有 key                → NOT_CONFIGURED
 * - 超时                    → TIMEOUT
 * - 429 / 5xx               → 先重试，次数用完后 → API_ERROR
 * - 其他连接或 HTTP 错误     → API_ERROR
 * - finish_reason=content_filter → REFUSED
 * - 空内容、被截断、JSON 格式错 → INVALID_RESPONSE
 */
import OpenAI from 'openai'
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParams,
} from 'openai/resources/chat/completions'
import { ModelServiceError } from './modelServiceError.js'

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://token.quanxiyun.cloud/v1'
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4.1-flash'
const DEFAULT_TIMEOUT_MS = 30000
const DEFAULT_MAX_ATTEMPTS = 2
const DEFAULT_MAX_OUTPUT_TOKENS = 3000

export interface DeepseekMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface StructuredCallInput {
  /** 系统提示 */
  system: string
  /** 对话内容（最后一条通常是 user） */
  messages: DeepseekMessage[]
  /** strict 模式的 JSON schema：每个 object 都要把所有栏位放进 required，并设 additionalProperties:false */
  schema: Record<string, unknown>
  toolName?: string
  toolDescription?: string
  maxOutputTokens?: number
  timeoutMs?: number
  /** 提供时改用流式：每收到一段工具参数，就把目前收到的完整参数文字交出来 */
  onArgumentsDelta?: (argumentsSoFar: string) => void
}

export type CreateCompletion = (
  body: ChatCompletionCreateParams,
  options: { timeout: number; signal: AbortSignal },
) => Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>>

export interface DeepseekClientOptions {
  apiKey?: string
  baseURL?: string
  model?: string
  timeoutMs?: number
  maxAttempts?: number
  maxOutputTokens?: number
  /** 测试用：换成假的模型回应，不会真的连网 */
  createCompletion?: CreateCompletion
}

export interface DeepseekClient {
  readonly model: string
  callStructured(input: StructuredCallInput): Promise<unknown>
}

function readPositiveInt(value: unknown, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback
}

export function isRetriableStatus(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' && (status === 429 || status >= 500)
}

function isTimeoutLike(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' ||
      error.name === 'APIConnectionTimeoutError' ||
      /timed? ?out/i.test(error.message))
  )
}

function isAsyncIterable(value: unknown): value is AsyncIterable<ChatCompletionChunk> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  )
}

interface RawResult {
  argumentsText: string
  contentText: string
  finishReason: string | null | undefined
}

async function readStream(
  stream: AsyncIterable<ChatCompletionChunk>,
  onArgumentsDelta: (argumentsSoFar: string) => void,
): Promise<RawResult> {
  let argumentsText = ''
  let contentText = ''
  let finishReason: string | null | undefined
  for await (const chunk of stream) {
    const choice = chunk.choices?.[0]
    if (!choice) continue
    finishReason = choice.finish_reason ?? finishReason
    const delta = choice.delta
    contentText += delta?.content ?? ''
    const piece = delta?.tool_calls?.[0]?.function?.arguments ?? ''
    if (piece) {
      argumentsText += piece
      onArgumentsDelta(argumentsText)
    }
  }
  return { argumentsText, contentText, finishReason }
}

function readCompletion(completion: ChatCompletion): RawResult {
  const choice = completion.choices?.[0]
  const toolCall = choice?.message?.tool_calls?.[0]
  return {
    argumentsText:
      toolCall && 'function' in toolCall ? (toolCall.function?.arguments ?? '') : '',
    contentText: choice?.message?.content ?? '',
    finishReason: choice?.finish_reason,
  }
}

/** 把模型交回来的原始结果变成 JSON 物件，不合格就丢出对应的错误 */
export function parseStructuredResult(raw: RawResult): unknown {
  if (raw.finishReason === 'content_filter') {
    throw new ModelServiceError('REFUSED', '模型拒绝处理该请求。')
  }
  if (raw.finishReason === 'length') {
    throw new ModelServiceError('INVALID_RESPONSE', '模型回答超过长度上限，被截断。')
  }

  // 正常应在工具参数里；万一中转站把 JSON 放在一般内容里，也接受
  const text = raw.argumentsText.trim() || raw.contentText.trim()
  if (!text) {
    throw new ModelServiceError('INVALID_RESPONSE', '模型没有返回可用内容。')
  }

  try {
    return JSON.parse(text)
  } catch (error) {
    throw new ModelServiceError('INVALID_RESPONSE', '模型没有返回有效 JSON。', {
      cause: error,
    })
  }
}

export function createDeepseekClient(options: DeepseekClientOptions = {}): DeepseekClient {
  const apiKey = options.apiKey ?? process.env.DEEPSEEK_API_KEY
  const baseURL = options.baseURL ?? process.env.DEEPSEEK_BASE_URL ?? DEFAULT_DEEPSEEK_BASE_URL
  const model = options.model ?? process.env.DEEPSEEK_MODEL ?? DEFAULT_DEEPSEEK_MODEL
  const defaultTimeoutMs = readPositiveInt(
    options.timeoutMs ?? process.env.DEEPSEEK_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
  )
  const maxAttempts = readPositiveInt(
    options.maxAttempts ?? process.env.DEEPSEEK_MAX_ATTEMPTS,
    DEFAULT_MAX_ATTEMPTS,
  )
  const defaultMaxOutputTokens = readPositiveInt(
    options.maxOutputTokens ?? process.env.DEEPSEEK_MAX_OUTPUT_TOKENS,
    DEFAULT_MAX_OUTPUT_TOKENS,
  )

  let createCompletion = options.createCompletion
  function getCreateCompletion(): CreateCompletion {
    if (createCompletion) return createCompletion
    // 重试由下面自己控制，所以关掉 SDK 自带的重试
    const sdk = new OpenAI({ apiKey, baseURL, maxRetries: 0 })
    createCompletion = (body, requestOptions) =>
      sdk.chat.completions.create(body, requestOptions) as Promise<
        ChatCompletion | AsyncIterable<ChatCompletionChunk>
      >
    return createCompletion
  }

  async function callStructured(input: StructuredCallInput): Promise<unknown> {
    if (!apiKey && !options.createCompletion) {
      throw new ModelServiceError('NOT_CONFIGURED', 'DEEPSEEK_API_KEY 尚未配置。')
    }

    const toolName = input.toolName ?? 'submit_answer'
    const timeoutMs = input.timeoutMs ?? defaultTimeoutMs
    const stream = Boolean(input.onArgumentsDelta)
    const body: ChatCompletionCreateParams = {
      model,
      stream,
      max_tokens: input.maxOutputTokens ?? defaultMaxOutputTokens,
      messages: [
        { role: 'system', content: input.system },
        ...input.messages.map((message) => ({ role: message.role, content: message.content })),
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: toolName,
            description: input.toolDescription ?? '提交最终结果',
            strict: true,
            parameters: input.schema,
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: toolName } },
    }

    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // 整个调用（包括边收边读的流）共用一个计时器；SDK 的 timeout 只管到收到回应为止
      const signal = AbortSignal.timeout(timeoutMs)
      let raw: RawResult
      try {
        const result = await getCreateCompletion()(body, { timeout: timeoutMs, signal })
        raw =
          stream && isAsyncIterable(result)
            ? await readStream(result, input.onArgumentsDelta!)
            : readCompletion(result as ChatCompletion)
      } catch (error) {
        lastError = error
        if (signal.aborted || isTimeoutLike(error)) {
          throw new ModelServiceError('TIMEOUT', '模型请求超时。', { cause: error })
        }
        if (isRetriableStatus(error) && attempt < maxAttempts) {
          continue
        }
        throw new ModelServiceError('API_ERROR', '无法连接 DeepSeek 服务。', { cause: error })
      }
      return parseStructuredResult(raw)
    }

    throw new ModelServiceError('API_ERROR', '无法连接 DeepSeek 服务。', { cause: lastError })
  }

  return { model, callStructured }
}
