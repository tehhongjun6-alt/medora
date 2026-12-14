import { ModelServiceError } from './llm/modelServiceError.js'
import { createDeepseekClient, type DeepseekClient } from './llm/deepseekClient.js'

export interface CaseSummary {
  chiefComplaint: string // 主要问题
  symptoms: string[] // 症状
  duration: string // 持续多久
  medications: string[] // 用过的药
  allergies: string[] // 过敏
  relevantHistory: string[] // 相关病史
  aiAssessment: string[] // AI 曾给出的可能方向
  redFlags: string[] // 需要注意的危险信号
  questionsForDoctor: string[] // 可以问医生的问题
}

export function isCaseSummary(value: unknown): value is CaseSummary {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  const v = value as Record<string, unknown>

  function isStringArray(arr: unknown): arr is string[] {
    return Array.isArray(arr) && arr.every((item) => typeof item === 'string')
  }

  return (
    typeof v.chiefComplaint === 'string' &&
    isStringArray(v.symptoms) &&
    typeof v.duration === 'string' &&
    isStringArray(v.medications) &&
    isStringArray(v.allergies) &&
    isStringArray(v.relevantHistory) &&
    isStringArray(v.aiAssessment) &&
    isStringArray(v.redFlags) &&
    isStringArray(v.questionsForDoctor)
  )
}

export interface SummarizeCaseInput {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  language: 'zh' | 'en' | 'ms'
  purpose: 'visit' | 'memory'
}

export const caseSummaryJsonSchema = {
  type: 'object',
  properties: {
    chiefComplaint: { type: 'string', description: '主要就诊问题/主诉' },
    symptoms: {
      type: 'array',
      items: { type: 'string' },
      description: '具体症状清单',
    },
    duration: { type: 'string', description: '症状持续时间' },
    medications: {
      type: 'array',
      items: { type: 'string' },
      description: '使用过的药物',
    },
    allergies: {
      type: 'array',
      items: { type: 'string' },
      description: '药物或食物过敏史',
    },
    relevantHistory: {
      type: 'array',
      items: { type: 'string' },
      description: '相关既往病史',
    },
    aiAssessment: {
      type: 'array',
      items: { type: 'string' },
      description: 'AI在对话中曾提及的初步可能方向（注明非确诊）',
    },
    redFlags: {
      type: 'array',
      items: { type: 'string' },
      description: '需要警惕的危险信号',
    },
    questionsForDoctor: {
      type: 'array',
      items: { type: 'string' },
      description: '建议就诊时向医生咨询的问题',
    },
  },
  required: [
    'chiefComplaint',
    'symptoms',
    'duration',
    'medications',
    'allergies',
    'relevantHistory',
    'aiAssessment',
    'redFlags',
    'questionsForDoctor',
  ],
  // DeepSeek strict 模式要求：不准出现规定以外的栏位
  additionalProperties: false,
}

export function createCaseSummarizer(
  options: {
    apiKey?: string
    model?: string
    /** 测试用：换成假的模型 */
    client?: DeepseekClient
  } = {},
) {
  const apiKey = options.apiKey ?? process.env.DEEPSEEK_API_KEY
  let client = options.client

  return async function summarizeCase(
    input: SummarizeCaseInput,
  ): Promise<CaseSummary> {
    if (!apiKey && !client) {
      throw new ModelServiceError('NOT_CONFIGURED', 'DEEPSEEK_API_KEY 尚未配置。')
    }
    client ??= createDeepseekClient({ apiKey, model: options.model })

    const systemPrompt =
      input.language === 'en'
      ? `You are a clinical case summary assistant for Medora AI health consultation.
Your task is to summarize the user-AI consultation dialog into a structured JSON medical case summary.

【STRICT CLINICAL FACTUALITY RULES】:
1. ONLY summarize information EXPLICITLY stated by the user!
   - For any fields not explicitly mentioned by the user (e.g. medications, allergies, relevant history, duration), you MUST provide an empty string "" or an empty list [].
   - Absolutely DO NOT speculate, assume, infer, or hallucinate any unmentioned facts.
2. aiAssessment rule:
   - ONLY summarize the potential directions or preliminary considerations that the AI assistant mentioned in the conversation.
   - Do NOT invent new assessments.
3. Language rule:
   - Output ALL fields 100% in clear, professional English.
4. Purpose (${input.purpose}):
   - ${input.purpose === 'visit' ? 'Concise and professional for doctor consultation reference.' : 'Structured factual record for conversation memory.'}`
        : input.language === 'ms'
          ? `Anda ialah pembantu ringkasan kes klinikal untuk konsultasi kesihatan AI Medora.
Tugas anda adalah untuk meringkaskan dialog konsultasi antara pengguna dan AI menjadi ringkasan kes perubatan berstruktur JSON.

【PERATURAN KETEPATAN FAKTA KLINIKAL YANG KETAT】:
1. HANYA ringkaskan maklumat yang DINYATAKAN SECARA JELAS oleh pengguna!
   - Bagi mana-mana medan yang tidak dinyatakan oleh pengguna (cth. ubat-ubatan, alahan, sejarah perubatan, tempoh), anda MESTI meletakkan rentetan kosong "" atau senarai kosong [].
   - DILARANG sama sekali membuat spekulasi, mengandaikan, atau mereka-reka fakta yang tidak disebut.
2. Peraturan aiAssessment:
   - HANYA ringkaskan arah atau pertimbangan awal yang pernah disebut oleh pembantu AI dalam perbualan.
   - Jangan reka penilaian baharu.
3. Peraturan bahasa:
   - Keluarkan SEMUA medan 100% dalam Bahasa Melayu yang jelas, profesional, dan padat.
4. Tujuan (${input.purpose}):
   - ${input.purpose === 'visit' ? 'Digunakan untuk pesakit menerangkan keadaan kesihatan dengan jelas dan ringkas kepada doktor semasa sesi perundingan perubatan.' : 'Digunakan untuk rekod ingatan fakta perbualan jangka panjang.'}`
      : `你是 Medora AI 健康咨询的临床病历摘要助手。
你的任务是将用户与 AI 的问诊对话整理成结构化的 JSON 医疗病历摘要。

【严格临床事实性规则（不得推测）】：
1. 绝对只能整理【用户明确说过的内容】！
   - 用户在对话中未明确提及的项目（例如用过的药、过敏史、既往病史、持续时间等），必须保持空字符串 "" 或空数组 []。
   - 绝对不得自行推测、推断、假定或编造任何用户未说明的内容！
2. aiAssessment 规则：
   - 只能概括 AI 助手在对话中曾经提及过的初步可能方向。
   - 不得编造 AI 未说过的分析。
3. 语言规则：
   - 必须 100% 使用专业、精炼的简体中文输出所有字段内容。
4. 用途（${input.purpose}）：
   - ${input.purpose === 'visit' ? '用于患者就诊时向医生清晰简明地陈述病情，语言需简练、专业、有条理，去除无关闲聊。' : '用于长期对话的病情记忆沉淀。'}`

    const dialogText = input.messages
      .map((m) => `${m.role === 'user' ? '用户' : 'AI助手'}: ${m.content}`)
      .join('\n\n')

    const userText =
      input.language === 'en'
        ? `Here is the consultation dialog transcript:\n\n${dialogText}\n\nPlease strictly extract the structured medical case summary as instructed.`
        : input.language === 'ms'
          ? `Berikut ialah transkrip dialog perundingan:\n\n${dialogText}\n\nSila ekstrak ringkasan kes perubatan berstruktur mengikut arahan dengan tepat.`
          : `以下是问诊对话记录：\n\n${dialogText}\n\n请严格按要求提取结构化就诊摘要。`

    // 超时、拒答、空内容、JSON 坏掉等错误由转接头转成 ModelServiceError
    const parsed = await client.callStructured({
      system: systemPrompt,
      messages: [{ role: 'user', content: userText }],
      schema: caseSummaryJsonSchema,
      toolName: 'submit_case_summary',
      toolDescription: '提交结构化病情摘要',
      maxOutputTokens: 2000,
    })

    if (!isCaseSummary(parsed)) {
      throw new ModelServiceError(
        'INVALID_RESPONSE',
        '模型返回的 JSON 结构不符合 CaseSummary 规范。',
      )
    }

    return parsed
  }
}
