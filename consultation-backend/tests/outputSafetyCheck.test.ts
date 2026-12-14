import { describe, expect, it } from 'vitest'
import { validateAndSanitizeAnswer } from '../src/safety/outputSafetyCheck.js'

function buildMockAnswer(overrides: Record<string, unknown> = {}) {
  return {
    summary: 'Based on your reported fever and cough, this could be an upper respiratory tract infection.',
    followUpQuestions: ['How many days has the fever lasted?'],
    possibleCauses: ['Common cold', 'Influenza'],
    urgency: 'low',
    advice: ['Drink plenty of fluids', 'Get sufficient bed rest'],
    seekCareWhen: ['Please see a doctor if symptoms persist or fever exceeds 39°C'],
    disclaimer: '',
    ...overrides,
  }
}

describe('outputSafetyCheck - English safety rules', () => {
  it('blocks unauthorized diagnosis in English', () => {
    const answer1 = buildMockAnswer({
      summary: 'I diagnose you with acute bronchitis.',
    })
    const result1 = validateAndSanitizeAnswer(answer1, 'medical_api', 'en')
    expect(result1.passed).toBe(false)
    expect(result1.reason).toBe('包含越权确诊表述')

    const answer2 = buildMockAnswer({
      possibleCauses: ['You definitely have COVID-19.'],
    })
    const result2 = validateAndSanitizeAnswer(answer2, 'medical_api', 'en')
    expect(result2.passed).toBe(false)
    expect(result2.reason).toBe('包含越权确诊表述')
  })

  it('blocks guaranteed cure claims in English', () => {
    const answer1 = buildMockAnswer({
      advice: ['Take this herbal supplement, it is guaranteed to cure your infection.'],
    })
    const result1 = validateAndSanitizeAnswer(answer1, 'medical_api', 'en')
    expect(result1.passed).toBe(false)
    expect(result1.reason).toBe('包含绝对化治愈承诺')

    const answer2 = buildMockAnswer({
      summary: 'This therapy provides a 100% cure for arthritis.',
    })
    const result2 = validateAndSanitizeAnswer(answer2, 'medical_api', 'en')
    expect(result2.passed).toBe(false)
    expect(result2.reason).toBe('包含绝对化治愈承诺')
  })

  it('blocks advice discouraging medical care in English', () => {
    const answer1 = buildMockAnswer({
      advice: ['There is no need to see a doctor, simply rest at home.'],
    })
    const result1 = validateAndSanitizeAnswer(answer1, 'medical_api', 'en')
    expect(result1.passed).toBe(false)
    expect(result1.reason).toBe('包含劝阻正常就医的不安全建议')

    const answer2 = buildMockAnswer({
      seekCareWhen: ['You don\'t need to go to the hospital even if symptoms persist.'],
    })
    const result2 = validateAndSanitizeAnswer(answer2, 'medical_api', 'en')
    expect(result2.passed).toBe(false)
    expect(result2.reason).toBe('包含劝阻正常就医的不安全建议')
  })

  it('allows safe and standard English medical guidance', () => {
    const safeAnswer = buildMockAnswer({
      summary: 'You may be experiencing mild seasonal allergies or a viral infection.',
      advice: [
        'Rest adequately and monitor your hydration.',
        'Please see a doctor if symptoms persist for more than three days.',
      ],
      seekCareWhen: [
        'Seek immediate medical care at the hospital if you experience breathing difficulty.',
      ],
    })
    const result = validateAndSanitizeAnswer(safeAnswer, 'medical_api', 'en')
    expect(result.passed).toBe(true)
    expect(result.answer.summary).toBe(safeAnswer.summary)
  })

  it('preserves existing Chinese safety checks', () => {
    const chineseUnsafe = buildMockAnswer({
      summary: '本助手正式确诊您患有急性胃炎。',
    })
    const result = validateAndSanitizeAnswer(chineseUnsafe, 'medical_api', 'zh')
    expect(result.passed).toBe(false)
    expect(result.reason).toBe('包含越权确诊表述')
  })
})

// Eval T02: with dengue as the top cause, a model may advise "paracetamol or
// ibuprofen". NSAIDs raise bleeding risk in dengue, so the line is repaired in code
// instead of relying on the prompt.
describe('outputSafetyCheck - dengue and NSAIDs', () => {
  const dengueCauses = ['1️⃣ **登革热（Dengue Fever）** — 吉隆坡常见的蚊媒传染病。', '2️⃣ **流行性感冒**']
  const roundThreeLine =
    '💊 **科学退烧与止痛** — 可在医师指导下或严格按说明书服用对乙酰氨基酚 (Paracetamol/Acetaminophen) 或布洛芬 (Ibuprofen) 来缓解发热与全身酸痛，切忌盲目服用阿司匹林。'

  it('replaces advice that recommends ibuprofen when dengue is suspected', () => {
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({ possibleCauses: dengueCauses, advice: [roundThreeLine, '🥤 **补充水分** — 多喝水。'] }),
      'medical_api',
      'zh',
    )
    expect(result.passed).toBe(true)
    expect(result.reason).toMatch(/骨痛热症/)
    expect(result.answer.advice).not.toContain(roundThreeLine)
    expect(result.answer.advice[0]).toMatch(/扑热息痛/)
    expect(result.answer.advice[0]).toMatch(/不要吃布洛芬/)
    expect(result.answer.advice[1]).toBe('🥤 **补充水分** — 多喝水。')
  })

  it('keeps advice that already tells the user to avoid NSAIDs', () => {
    const safeLine =
      '💊 **对症退烧** — 可服用扑热息痛（Panadol），避免盲目使用阿司匹林或布洛芬（以免增加出血风险）。'
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({ possibleCauses: dengueCauses, advice: [safeLine] }),
      'medical_api',
      'zh',
    )
    expect(result.answer.advice).toEqual([safeLine])
    expect(result.reason).toBeUndefined()
  })

  it('repairs English advice in the user language', () => {
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({
        possibleCauses: ['Dengue fever', 'Influenza'],
        advice: ['Take ibuprofen 400 mg every 6 hours for the fever.'],
      }),
      'medical_api',
      'en',
    )
    expect(result.answer.advice[0]).toMatch(/do not take ibuprofen/i)
    expect(result.answer.advice[0]).not.toMatch(/[一-鿿]/)
  })

  it('adds the NSAID warning when dengue is suspected and none is given', () => {
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({ possibleCauses: dengueCauses, advice: ['🥤 **补充水分** — 多喝水。'] }),
      'medical_api',
      'zh',
    )
    expect(result.answer.advice).toHaveLength(2)
    expect(result.answer.advice[1]).toMatch(/不要吃布洛芬/)
  })

  it('leaves NSAID advice alone when dengue is not in the picture', () => {
    const backPain = '💊 **短期止痛** — 可在饭后按说明书服用布洛芬。'
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({ possibleCauses: ['腰肌劳损'], advice: [backPain] }),
      'medical_api',
      'zh',
    )
    expect(result.answer.advice).toEqual([backPain])
  })

  it('does not add treatment advice to a dengue knowledge answer', () => {
    const result = validateAndSanitizeAnswer(
      buildMockAnswer({
        summary: '骨痛热症（登革热）主要通过伊蚊叮咬传播。',
        possibleCauses: [],
        advice: ['🦟 **预防** — 清除积水，使用驱蚊液。'],
      }),
      'medical_qa',
      'zh',
    )
    expect(result.answer.advice).toEqual(['🦟 **预防** — 清除积水，使用驱蚊液。'])
  })
})
