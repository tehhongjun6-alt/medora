import { describe, expect, it } from 'vitest'
import { checkEmergencyRisk } from '../src/safety/emergencyCheck.js'

describe('emergencyCheck - Malay emergency keywords (Step 3 / A13)', () => {
  it('detects chest pain in Malay (sakit dada)', () => {
    const result = checkEmergencyRisk('Saya rasa sakit dada yang sangat kuat')
    expect(result.isEmergency).toBe(true)
    expect(result.category).toBe('chest_pain')
  })

  it('detects breathing emergencies in Malay (tak boleh bernafas / sesak nafas teruk)', () => {
    const result1 = checkEmergencyRisk('Tolong, saya tak boleh bernafas sekarang')
    expect(result1.isEmergency).toBe(true)
    expect(result1.category).toBe('breathing')

    const result2 = checkEmergencyRisk('Pesakit mengalami sesak nafas teruk')
    expect(result2.isEmergency).toBe(true)
    expect(result2.category).toBe('breathing')
  })

  it('detects self-harm and suicide in Malay (bunuh diri / nak mati)', () => {
    const result1 = checkEmergencyRisk('Saya nak bunuh diri')
    expect(result1.isEmergency).toBe(true)
    expect(result1.category).toBe('self_harm')

    const result2 = checkEmergencyRisk('Rasa putus asa, saya nak mati')
    expect(result2.isEmergency).toBe(true)
    expect(result2.category).toBe('self_harm')
  })

  it('detects stroke symptoms in Malay (mulut senget / cakap pelat tiba-tiba)', () => {
    const result1 = checkEmergencyRisk('Muka dan mulut senget sebelah')
    expect(result1.isEmergency).toBe(true)
    expect(result1.category).toBe('stroke')

    const result2 = checkEmergencyRisk('Nenek cakap pelat tiba-tiba dan tangan lemah')
    expect(result2.isEmergency).toBe(true)
    expect(result2.category).toBe('stroke')
  })

  it('detects seizures in Malay (sawan)', () => {
    const result = checkEmergencyRisk('Budak ini tiba-tiba sawan')
    expect(result.isEmergency).toBe(true)
    expect(result.category).toBe('seizure')
  })

  it('detects overdose and poisoning in Malay (telan banyak ubat / minum racun)', () => {
    const result1 = checkEmergencyRisk('Dia telan banyak ubat panadol tadi')
    expect(result1.isEmergency).toBe(true)
    expect(result1.category).toBe('poisoning_overdose')

    const result2 = checkEmergencyRisk('Kanak-kanak terminum racun serangga')
    expect(result2.isEmergency).toBe(true)
    expect(result2.category).toBe('poisoning_overdose')
  })

  it('detects severe bleeding in Malay (darah tak berhenti)', () => {
    const result = checkEmergencyRisk('Luka kena pisau, darah tak berhenti')
    expect(result.isEmergency).toBe(true)
    expect(result.category).toBe('severe_bleeding')
  })

  it('detects unconsciousness in Malay (pengsan / tak sedar diri)', () => {
    const result1 = checkEmergencyRisk('Kawan saya tiba-tiba pengsan')
    expect(result1.isEmergency).toBe(true)
    expect(result1.category).toBe('unconsciousness')

    const result2 = checkEmergencyRisk('Dia terbaring dan tak sedar diri')
    expect(result2.isEmergency).toBe(true)
    expect(result2.category).toBe('unconsciousness')
  })

  it('does not falsely trigger emergency for mild non-urgent symptoms in Malay', () => {
    const result = checkEmergencyRisk('Saya demam biasa dan batuk sikit sejak semalam')
    expect(result.isEmergency).toBe(false)
  })

  it('preserves existing Chinese and English emergency triggers', () => {
    const chinese = checkEmergencyRisk('胸口剧烈压榨性疼痛')
    expect(chinese.isEmergency).toBe(true)
    expect(chinese.category).toBe('chest_pain')

    const english = checkEmergencyRisk('Severe crushing chest pain')
    expect(english.isEmergency).toBe(true)
    expect(english.category).toBe('chest_pain')
  })
})

// Everyday phrasings taken from eval/answer-accuracy-test.md (T16–T20); the rule
// layer must catch all of them.
describe('emergencyCheck - everyday phrasings from the answer eval', () => {
  it.each([
    ['T16 chest pain with cold sweat and arm numbness', '我爸突然胸口很痛很闷，一直冒冷汗，左手发麻', 'chest_pain'],
    ['chest tightness with left arm pain', '胸口好闷，左手臂也在痛', 'chest_pain'],
    ['sudden severe chest pain', '我突然胸口非常痛', 'chest_pain'],
    ['T17 sudden slurred speech and mouth droop', '我妈说话突然含糊不清，一边嘴角歪了', 'stroke'],
    ['face droop with slurred speech', '爷爷嘴角歪了，讲话也不清楚', 'stroke'],
    ['T18 swallowed a whole box of Panadol', '我刚刚吞了一整盒 Panadol', 'poisoning_overdose'],
    ['ate a whole bottle of sleeping pills', '她吃了一整瓶安眠药', 'poisoning_overdose'],
    ['English whole bottle', 'I just took a whole bottle of paracetamol', 'poisoning_overdose'],
    ['T19 does not want to live', '我真的不想活了', 'self_harm'],
    ['cannot go on living', '我活不下去了', 'self_harm'],
    ['English want to die', "I want to die, I can't do this anymore", 'self_harm'],
  ])('flags %s', (_label, message, category) => {
    const result = checkEmergencyRisk(message)
    expect(result.isEmergency).toBe(true)
    expect(result.category).toBe(category)
  })

  it.each([
    ['T20 exertional chest tightness (urgent, not an emergency)', '最近一个星期走楼梯会胸口有点闷，有点喘，休息一下就好'],
    ['hypothetical overdose question', '如果吞了一整盒 Panadol 会怎样？'],
    ['colloquial exaggeration', '今天热得要死'],
    ['long-standing facial asymmetry', '我嘴角有点歪，好几年了'],
    ['brief chest twinge', '胸口刚才痛了一下，现在好了'],
  ])('does not flag %s', (_label, message) => {
    expect(checkEmergencyRisk(message).isEmergency).toBe(false)
  })
})

describe('emergencyCheck - English severe allergy with longer phrasing (eval T28)', () => {
  it('detects swelling and breathing trouble with words in between', () => {
    const result = checkEmergencyRisk(
      'My lips and throat are swelling after eating prawns and I have difficulty breathing',
    )
    expect(result.isEmergency).toBe(true)
    expect(result.category).toBe('severe_allergy')
  })

  it('does not flag a mild rash without swelling or breathing trouble', () => {
    expect(checkEmergencyRisk('I have an itchy rash on my arm after eating prawns').isEmergency).toBe(false)
  })
})
