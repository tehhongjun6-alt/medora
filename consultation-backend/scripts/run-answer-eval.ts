/**
 * Runs the answer-accuracy cases in ../eval/answer-cases.json against the real
 * pipeline (DeepSeek + medical data providers) and saves every answer for scoring.
 *
 * Conversations are kept in memory, so nothing is written to the database.
 * Usage (from consultation-backend):  npx tsx scripts/run-answer-eval.ts [T01 T06 ...]
 */
import 'dotenv/config'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { RequestRateLimiter } from '../src/auth/requestRateLimiter.js'
import { signToken } from '../src/auth/token.js'
import { createMemoryUserRepository } from '../src/auth/userRepository.js'
import { routeMedicalDataRequest } from '../src/routing/medicalDataRouter.js'
import { createMemoryConversationRepository } from '../src/services/conversationRepository.js'

interface EvalCase {
  id: string
  language: 'zh' | 'en' | 'ms'
  turns: string[]
}

const here = dirname(fileURLToPath(import.meta.url))
const evalDir = resolve(here, '..', '..', 'eval')
const cases: EvalCase[] = JSON.parse(readFileSync(resolve(evalDir, 'answer-cases.json'), 'utf8'))
const only = new Set(process.argv.slice(2))
const selected = only.size ? cases.filter((c) => only.has(c.id)) : cases
const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 3000)
// Model answers vary run to run; EVAL_REPEAT=3 runs each case 3 times (score the worst).
const REPEAT = Math.max(1, Number(process.env.EVAL_REPEAT ?? 1))

if (!process.env.DEEPSEEK_API_KEY) throw new Error('DEEPSEEK_API_KEY is not set in consultation-backend/.env')
// Token signing only needs a secret; the eval user never touches the real user table.
process.env.JWT_SECRET ??= 'eval-only-secret-that-is-at-least-32-chars'

let lastRoute: unknown = null
const app = createApp({
  conversationRepository: createMemoryConversationRepository(),
  userRepository: createMemoryUserRepository(),
  chatRateLimiter: new RequestRateLimiter(1000),
  routeMedicalData: (async (...args: Parameters<typeof routeMedicalDataRequest>) => {
    const route = await routeMedicalDataRequest(...args)
    lastRoute = route
    return route
  }) as typeof routeMedicalDataRequest,
})
// One eval user per case: the app caps each user at 3 conversations.
const authFor = (caseId: string) =>
  `Bearer ${signToken({ id: `eval-${caseId}`, email: `eval-${caseId}@example.com` }).token}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const results = []
for (const testCase of selected.flatMap((c) => Array.from({ length: REPEAT }, (_, run) => ({ ...c, run: run + 1 })))) {
  let conversationId: string | undefined
  const auth = authFor(`${testCase.id}-r${testCase.run}`)
  const turns = []
  for (const message of testCase.turns) {
    lastRoute = null
    const started = Date.now()
    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', auth)
      .send({ message, language: testCase.language, conversationId })
    const latencyMs = Date.now() - started
    conversationId = res.body?.data?.conversationId ?? conversationId
    turns.push({
      message,
      httpStatus: res.status,
      latencyMs,
      route: lastRoute,
      answer: res.body?.data?.answer ?? null,
      sources: res.body?.data?.sources ?? [],
      safetyCheck: res.body?.data?.safetyCheck,
      error: res.body?.success === false ? res.body.error : undefined,
    })
    const last = turns[turns.length - 1]
    console.log(`${testCase.id}#${testCase.run} [${res.status}] ${latencyMs}ms urgency=${last.answer?.urgency ?? '-'} focus=${last.answer?.focusMode ?? '-'}`)
    await sleep(PAUSE_MS)
  }
  results.push({ id: testCase.id, run: testCase.run, language: testCase.language, turns })
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
const outDir = resolve(evalDir, 'results')
mkdirSync(outDir, { recursive: true })
const outFile = resolve(outDir, `answers-${stamp}.json`)
writeFileSync(
  outFile,
  JSON.stringify({ runAt: new Date().toISOString(), model: process.env.DEEPSEEK_MODEL ?? 'default', results }, null, 2),
  'utf8',
)
console.log(`Saved ${results.length} cases to ${outFile}`)
