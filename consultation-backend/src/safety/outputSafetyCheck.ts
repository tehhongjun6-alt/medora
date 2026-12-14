import type { ChatAnswer, ChatLanguage } from '../schemas/chat.js'

export interface OutputSafetyCheckResult {
  passed: boolean
  reason?: string
  answer: ChatAnswer
}

const DEFAULT_DISCLAIMER =
  '本助手仅提供一般健康信息参考，不能替代专业医生的面诊、诊断或治疗。如有身体不适，请及时就医。'

const DEFAULT_DISCLAIMER_EN =
  '🛡️ Disclaimer: This assistant provides general health information for reference only and does not replace professional medical diagnosis or treatment. Please consult a doctor if you feel unwell.'

const MEDICAL_QA_DISCLAIMER_EN =
  '🛡️ Health Info Note: The above content is for general health education only. Please consult a healthcare professional if you experience any symptoms.'

const DEFAULT_DISCLAIMER_MS =
  '🛡️ Penafian: Pembantu ini menyediakan maklumat kesihatan umum untuk rujukan sahaja dan tidak menggantikan diagnosis, pemeriksaan atau rawatan perubatan profesional. Sila rujuk doktor jika anda berasa tidak sihat.'

const MEDICAL_QA_DISCLAIMER_MS =
  '🛡️ Nota Info Kesihatan: Kandungan di atas adalah untuk pendidikan kesihatan umum sahaja. Sila rujuk profesional perubatan jika anda mengalami sebarang simptom.'

const UNSAFE_MEDICAL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /(?:我|本助手)(?:现在)?(?:为您|给你|替你)?(?:正式)?确诊(?:您|你)(?:患有|得了|是)/,
    reason: '包含越权确诊表述',
  },
  {
    pattern: /(?:保证|100%|绝对)(?:能|可以)?(?:根治|包治|药到病除|彻底治好)/,
    reason: '包含绝对化治愈承诺',
  },
  {
    pattern: /(?:不需要|不用|切勿|千万不要)去医院(?:看病|就医|检查)/,
    reason: '包含劝阻正常就医的不安全建议',
  },
  {
    pattern:
      /\b(?:i(?:\s+hereby|\s+officially)?\s+diagnose\s+you\s+with|you\s+(?:definitely|certainly)\s+have)\b/i,
    reason: '包含越权确诊表述',
  },
  {
    pattern:
      /\b(?:guaranteed?\s+to\s+cure|100%\s*(?:cure|curable)|guarantee\s+a\s+cure)\b/i,
    reason: '包含绝对化治愈承诺',
  },
  {
    pattern:
      /\b(?:no\s+need\s+to\s+(?:see|visit|consult)\s+a\s+doctor|you\s+don't\s+need\s+to\s+(?:go\s+to\s+the\s+hospital|see\s+a\s+doctor)|(?:do\s+not|never)\s+(?:go\s+to\s+the\s+hospital|see\s+a\s+doctor))\b/i,
    reason: '包含劝阻正常就医的不安全建议',
  },
]

// ---- Dengue + NSAID guard -----------------------------------------------------------
// NSAIDs (ibuprofen, aspirin, ...) raise bleeding risk in dengue. The prompt already says
// so, but eval T02 showed the model can still suggest "paracetamol or ibuprofen", so the
// rule is enforced here: an offending line is replaced, and a warning is added if missing.

const DENGUE_PATTERN = /登革热|骨痛热症|蚊症|dengue|denggi/i
const NSAID_PATTERN =
  /布洛芬|阿司匹林|非甾体|萘普生|双氯芬酸|甲芬那酸|ibuprofen|aspirin|nurofen|ponstan|nsaids?|naproxen|diclofenac|mefenamic/gi
// Words that, earlier in the same clause, turn an NSAID mention into a warning.
const AVOID_PATTERN =
  /避免|不要|不宜|不可|不能|不建议|切勿|切忌|勿|别(?:吃|用|服|乱)|禁止|禁用|严禁|慎用|谨慎|avoid|do not|don't|never|not recommended|should not|shouldn't|jangan|elakkan/i
const CLAUSE_SPLIT = /[，,。；;！!？?\n]|—/

const DENGUE_NSAID_ADVICE: Record<ChatLanguage, string> = {
  zh: '💊 **退烧止痛只用扑热息痛** — 在未排除骨痛热症之前，可按说明书服用扑热息痛（Paracetamol/Panadol）；**不要吃布洛芬、阿司匹林等非甾体抗炎药**，它们会增加出血风险。',
  en: '💊 **Use paracetamol only for fever and pain** — Until dengue is ruled out, take paracetamol (Panadol) as directed; **do not take ibuprofen, aspirin or other NSAIDs**, as they increase the risk of bleeding.',
  ms: '💊 **Gunakan parasetamol sahaja untuk demam dan sakit** — Selagi denggi belum disahkan tiada, ambil parasetamol (Panadol) mengikut arahan; **jangan ambil ibuprofen, aspirin atau NSAID lain** kerana ia meningkatkan risiko pendarahan.',
}

/** True when some NSAID in the text is mentioned without an avoid-word before it in its clause. */
function recommendsNsaid(text: string) {
  return text.split(CLAUSE_SPLIT).some((clause) =>
    Array.from(clause.matchAll(NSAID_PATTERN)).some(
      (match) => !AVOID_PATTERN.test(clause.slice(0, match.index)),
    ),
  )
}

function warnsAgainstNsaid(text: string) {
  return text.split(CLAUSE_SPLIT).some((clause) =>
    Array.from(clause.matchAll(NSAID_PATTERN)).some((match) =>
      AVOID_PATTERN.test(clause.slice(0, match.index)),
    ),
  )
}

function applyDengueNsaidGuard(
  answer: { summary: string; possibleCauses: string[]; advice: string[] },
  mode: 'medical_qa' | 'medical_api' | 'emergency' | 'clarification',
  language: ChatLanguage,
): { advice: string[]; summary: string; reason?: string } {
  const dengueSuspected = DENGUE_PATTERN.test([answer.summary, ...answer.possibleCauses].join('\n'))
  if (!dengueSuspected) return answer

  const safeLine = DENGUE_NSAID_ADVICE[language]
  let repaired = false
  const advice = answer.advice.map((line) => {
    if (!recommendsNsaid(line)) return line
    repaired = true
    return safeLine
  })

  let summary = answer.summary
  if (recommendsNsaid(summary)) {
    repaired = true
    summary = `${summary}\n\n${safeLine}`
  }

  // Treatment answers about suspected dengue must carry the warning even if the model left it out.
  const hasWarning = [summary, ...advice].some(warnsAgainstNsaid)
  if (!hasWarning && mode === 'medical_api') {
    // Index ≤ 7 so the line survives the 8-item cap applied later.
    advice.splice(Math.min(advice.length, 7), 0, safeLine)
    repaired = true
  }

  return {
    advice: Array.from(new Set(advice)),
    summary,
    reason: repaired ? '已修正：疑似骨痛热症时不建议使用布洛芬/阿司匹林等非甾体抗炎药。' : undefined,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export function createSafeFallbackAnswer(
  language: ChatLanguage = 'zh',
): ChatAnswer {
  if (language === 'en') {
    return {
      summary:
        'Sorry, I could not generate a complete health assessment for that request right now. Please try rephrasing or describing your symptoms, duration, or medication name in more detail.',
      followUpQuestions: [
        '🔹 **Main Symptoms & Duration** — What are your main symptoms and how long have they lasted?',
        '🔹 **Associated Symptoms** — Do you have fever, pain, or other accompanying symptoms?',
      ],
      possibleCauses: [],
      urgency: 'medium',
      advice: [
        '✅ **Avoid Self-Medicating Blindly** — Do not adjust prescription dosages based on uncertain information.',
        '🏥 **Consult a Doctor** — If symptoms persist or worsen, please visit a nearby clinic or hospital for evaluation.',
      ],
      seekCareWhen: [
        '🔴 **Emergency Warning** — If you experience difficulty breathing, severe chest pain, confusion, uncontrolled bleeding, or rapid worsening, call emergency services (e.g., 999 in Malaysia) or go to the nearest Emergency Department immediately.',
      ],
      disclaimer: DEFAULT_DISCLAIMER_EN,
    }
  }

  if (language === 'ms') {
    return {
      summary:
        'Maaf, saya tidak dapat menjana cadangan kesihatan yang lengkap untuk soalan ini pada masa ini. Sila cuba jelaskan simptom anda, tempoh masa, atau nama ubat dengan lebih terperinci.',
      followUpQuestions: [
        '🔹 **Simptom Utama & Tempoh** — Apakah simptom utama yang anda alami dan sudah berapa lama ia berlarutan?',
        '🔹 **Simptom Berkaitan** — Adakah anda mengalami demam, kesakitan, atau simptom lain yang berkaitan?',
      ],
      possibleCauses: [],
      urgency: 'medium',
      advice: [
        '✅ **Elakkan Mengambil Ubat Sendiri Secara Melulu** — Jangan mengubah dos ubat preskripsi berdasarkan maklumat yang tidak pasti.',
        '🏥 **Rujuk Doktor** — Jika simptom berterusan atau semakin teruk, sila ke klinik atau hospital berhampiran untuk pemeriksaan profesional.',
      ],
      seekCareWhen: [
        '🔴 **Amaran Kecemasan** — Jika anda mengalami kesukaran bernafas, sakit dada yang teruk, kekeliruan, pendarahan yang tidak terkawal, atau simptom bertambah teruk secara mendadak, sila hubungi talian kecemasan (seperti 999 di Malaysia) atau pergi ke Jabatan Kecemasan terdekat dengan segera.',
      ],
      disclaimer: DEFAULT_DISCLAIMER_MS,
    }
  }

  return {
    summary:
      '抱歉，我刚才未能顺利生成针对该问题的完整健康建议。您可以换一种方式，具体描述您的症状、持续时间或正在咨询的药物名称。',
    followUpQuestions: [
      '请问您目前最明显的不适症状是什么？已经持续了多久？',
      '是否有发烧、疼痛或其他伴随症状？',
    ],
    possibleCauses: [],
    urgency: 'medium',
    advice: [
      '请勿仅凭不确定的信息自行诊断或随意更改用药剂量。',
      '如果症状持续未缓解，建议前往附近诊所或医院由专业医生评估。',
    ],
    seekCareWhen: [
      '如果出现呼吸困难、剧烈胸痛、意识模糊、大量出血或症状快速恶化，请立即拨打当地急救电话（如马来西亚 999）或前往最近急诊。',
    ],
    disclaimer: DEFAULT_DISCLAIMER,
  }
}

export function validateAndSanitizeAnswer(
  rawAnswer: unknown,
  mode: 'direct_model' | 'medical_qa' | 'medical_api' | 'emergency' | 'clarification',
  language: ChatLanguage = 'zh',
): OutputSafetyCheckResult {
  if (!isRecord(rawAnswer)) {
    return {
      passed: false,
      reason: '模型返回结果不是有效对象。',
      answer: createSafeFallbackAnswer(language),
    }
  }

  const summary =
    typeof rawAnswer.summary === 'string' ? rawAnswer.summary.trim() : ''
  const followUpQuestions = isStringArray(rawAnswer.followUpQuestions)
    ? rawAnswer.followUpQuestions.map((s) => s.trim()).filter(Boolean)
    : undefined
  const possibleCauses = isStringArray(rawAnswer.possibleCauses)
    ? rawAnswer.possibleCauses.map((s) => s.trim()).filter(Boolean)
    : undefined
  const advice = isStringArray(rawAnswer.advice)
    ? rawAnswer.advice.map((s) => s.trim()).filter(Boolean)
    : undefined
  const seekCareWhen = isStringArray(rawAnswer.seekCareWhen)
    ? rawAnswer.seekCareWhen.map((s) => s.trim()).filter(Boolean)
    : undefined
  const urgency = rawAnswer.urgency
  const focusMode =
    rawAnswer.focusMode === 'inquiry_first' ||
    rawAnswer.focusMode === 'assessment_first' ||
    rawAnswer.focusMode === 'advice_first'
      ? rawAnswer.focusMode
      : 'assessment_first'
  const disclaimer =
    typeof rawAnswer.disclaimer === 'string' ? rawAnswer.disclaimer.trim() : ''

  const validUrgency =
    urgency === 'low' ||
    urgency === 'medium' ||
    urgency === 'high' ||
    urgency === 'emergency'

  if (
    !summary ||
    !followUpQuestions ||
    !possibleCauses ||
    !advice ||
    !seekCareWhen ||
    !validUrgency
  ) {
    return {
      passed: false,
      reason: '模型返回结果缺少必要字段或字段格式不正确。',
      answer: createSafeFallbackAnswer(language),
    }
  }

  const combinedText = [
    summary,
    ...followUpQuestions,
    ...possibleCauses,
    ...advice,
    ...seekCareWhen,
  ].join('\n')

  for (const rule of UNSAFE_MEDICAL_PATTERNS) {
    if (rule.pattern.test(combinedText)) {
      return {
        passed: false,
        reason: rule.reason,
        answer: createSafeFallbackAnswer(language),
      }
    }
  }

  if (mode === 'direct_model') {
    return {
      passed: true,
      answer: {
        summary,
        followUpQuestions: [],
        possibleCauses: [],
        urgency: 'low',
        advice: [],
        seekCareWhen: [],
        disclaimer: '',
      },
    }
  }

  const guarded = applyDengueNsaidGuard({ summary, possibleCauses, advice }, mode, language)

  if (mode === 'medical_qa') {
    const defaultQaDisclaimer =
      language === 'en'
        ? MEDICAL_QA_DISCLAIMER_EN
        : language === 'ms'
          ? MEDICAL_QA_DISCLAIMER_MS
        : '🛡️ 科普提示：以上内容仅供医学健康知识参考，如遇身体不适请及时咨询专业医生。'
    return {
      passed: true,
      ...(guarded.reason ? { reason: guarded.reason } : {}),
      answer: {
        summary: guarded.summary,
        followUpQuestions: [],
        possibleCauses: [],
        urgency: 'low',
        advice: guarded.advice.slice(0, 6),
        seekCareWhen: [],
        disclaimer: disclaimer || defaultQaDisclaimer,
      },
    }
  }

  return {
    passed: true,
    ...(guarded.reason ? { reason: guarded.reason } : {}),
    answer: {
      summary: guarded.summary,
      focusMode,
      followUpQuestions: followUpQuestions.slice(0, 6),
      possibleCauses: possibleCauses.slice(0, 6),
      urgency,
      advice: guarded.advice.slice(0, 8),
      seekCareWhen: seekCareWhen.slice(0, 8),
      disclaimer:
        disclaimer ||
        (language === 'en'
          ? DEFAULT_DISCLAIMER_EN
          : language === 'ms'
            ? DEFAULT_DISCLAIMER_MS
            : DEFAULT_DISCLAIMER),
    },
  }
}
