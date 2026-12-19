# Medora — AI Health Consultation for Malaysia

**English** | [中文](#中文版)

Live: **[heymedora.vercel.app](https://heymedora.vercel.app/)**

Medora is a web app that answers everyday health questions for people in Malaysia, in **English, Chinese and Malay**. Medora screens for emergencies using rules first. The AI router can also flag an emergency, and the system checks the urgency level in the final answer.

> Medora gives general health information. It is **not** a doctor and does not give diagnoses.

| Chat answer | Nearby clinics map |
|---|---|
| ![Chat answer](docs/screenshot-chat.webp) | ![Nearby clinics](docs/screenshot-clinics.webp) |

---

## Table of contents

- [What it does](#what-it-does)
- [Architecture](#architecture)
- [How a question is answered](#how-a-question-is-answered)
- [Medical data sources (API-based retrieval)](#medical-data-sources-api-based-retrieval)
- [How the model is used](#how-the-model-is-used)
- [Safety layers](#safety-layers)
- [Evaluation](#evaluation)
- [Backend API](#backend-api)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Running locally](#running-locally)

---

## What it does

| Feature | Description |
|---|---|
| Health chat | Ask about symptoms, medicines or diseases. Answers stream in as they are written, and each one lists its sources |
| Emergency detection | Rules screen for warning signs such as stroke symptoms or overdose. Routing and answer urgency provide additional checks. |
| Health guide | 20 topic cards on common conditions, each with an "Ask Medora" button that opens a chat on that topic |
| Visit summary | Turns a conversation into a summary to show a doctor: symptoms, medicines, allergies, red flags, questions to ask |
| Nearby hospitals | Map of hospitals and clinics within 5 km, with call and directions buttons |
| Accounts | Register, log in, conversation history, delete account |
| Three languages | English, 中文 and Bahasa Melayu, switchable at any time |
| Voice input | Speak a question instead of typing it (browser speech recognition) |

---

## Architecture

```mermaid
flowchart LR
    U[User browser] --> FE["Frontend<br/>React 19 + Vite<br/>(Vercel)"]
    FE -->|REST + Server-Sent Events| BE["Backend<br/>Express 5 + TypeScript<br/>(Render)"]
    BE --> DB[("Supabase Postgres<br/>users, conversations,<br/>case summaries")]
    BE --> G["DeepSeek<br/>(OpenAI-compatible API)<br/>routing, answers,<br/>visit summaries"]
    BE --> MED["Medical APIs<br/>MedlinePlus, NHS, openFDA,<br/>RxNorm, KKMNow, ICD-11"]
    FE --> GEO["Geoapify + MapLibre<br/>hospital map"]
```

| Layer | Where it runs | Role |
|---|---|---|
| Frontend | Vercel | Landing page, chat, health guide, map, account pages |
| Backend | Render | Login, routing, retrieval, calls to DeepSeek, safety checks, saving conversations |
| Database | Supabase Postgres | Users (passwords hashed with scrypt), conversations, messages, case summaries |
| Model | DeepSeek | Picks the route, writes answers, writes visit summaries |
| Evidence | Public medical APIs | Supplies the facts the answer is based on |

---

## How a question is answered

```mermaid
flowchart TD
    A[User message] --> B{Emergency check<br/>rule-based}
    B -->|emergency| E[Emergency response<br/>DeepSeek, or fixed template if it fails]
    B -->|no rule match| C{Rule-first router<br/>heuristicRouter.ts}
    C -->|clear case| R[Route chosen]
    C -->|unclear| D[DeepSeek router<br/>medicalDataRouter.ts]
    D --> R
    R -->|emergency| E
    R -->|direct_model<br/>greeting / chit-chat| G[DeepSeek answer]
    R -->|medical_qa<br/>knowledge question| F[Fetch evidence]
    R -->|medical_api<br/>symptoms or medicine| F
    F --> G
    G --> S[Output safety check<br/>outputSafetyCheck.ts]
    S -->|urgency is emergency| H[Flag final response as emergency]
    S -->|otherwise| O[Final answer]
```

1. **Emergency check.** Regular-expression rules in Chinese, English and Malay look for red flags: chest pain with sweating, sudden face droop or slurred speech, overdose, self-harm, poisoning and others. If one matches, the user gets an emergency answer with **999**, the poison centre number or the Befrienders hotline. The model writes the answer for the user's situation; if the model fails, a fixed emergency template is used instead.
2. **Routing.** Rules handle clear cases first, which is fast and uses no model quota. Only unclear messages go to the model, which returns the route plus 1–4 **English search terms**. If the model times out or fails, the rule result is used instead.
3. **Retrieval.** The backend queries the medical APIs that fit the question, all at once. It keeps at most 4 results per source and 10 in total, and drops duplicates.
4. **Answer.** The model writes a structured JSON answer: summary, follow-up questions, possible causes, urgency level, advice and when to see a doctor. The layout adapts to the question: ask follow-up questions first, give an assessment first, or give advice first.
5. **Output safety check.** The answer is validated and repaired before it reaches the user (details below).
6. **Streaming.** The summary is shown word by word while the model is still writing the rest of the answer.

---

## Medical data sources (API-based retrieval)

Medora uses **retrieval-augmented generation (RAG) over live APIs**. It does not keep a local vector database; it searches official sources each time a question needs evidence.

| Source | What it provides | Used for |
|---|---|---|
| [MedlinePlus](https://medlineplus.gov/) (US NIH) | Plain-language articles on diseases and symptoms | Symptom and disease questions |
| [NHS](https://www.nhs.uk/) (UK) | Health A–Z conditions content | Symptom and disease questions |
| [WHO ICD-11](https://icd.who.int/) | International disease classification codes | Naming conditions correctly, code lookups |
| [openFDA](https://open.fda.gov/) | US drug labels: uses, warnings, side effects | Medicine questions |
| [RxNorm](https://www.nlm.nih.gov/research/umls/rxnorm/) (US NLM) | Standard drug names and ingredients | Matching brand names to ingredients |
| [KKMNow](https://data.moh.gov.my/) (Malaysia MOH) | Malaysian health data | Medicine questions in a local context |

Which sources are queried depends on the route:

| Question type | Sources queried |
|---|---|
| Medicine | openFDA, MedlinePlus, RxNorm, KKMNow |
| ICD code | ICD-11, MedlinePlus |
| Everything else (symptoms, diseases) | MedlinePlus, ICD-11, NHS |

Each source is a separate module in `consultation-backend/src/services/medicalData/providers/`. If one fails or times out, the others still return results.

---

## How the model is used

Medora calls **DeepSeek** through its OpenAI-compatible Chat Completions API, using the `openai` SDK (`consultation-backend/src/services/llm/deepseekClient.ts`). The base URL is configurable, so it can point at DeepSeek directly or at a relay.

To get reliable JSON, every call **forces one tool call** (for example `submit_answer`) with **`strict: true`**, so the model's arguments must match the JSON schema. This is used only as a structured-output mechanism: the backend still decides which medical APIs to call, and the model only reads the evidence it is given.

| Call | Purpose | Notes |
|---|---|---|
| Router | Pick the route and write English search terms | 15 s timeout, falls back to rules on failure |
| Emergency answer | Write a 999 answer for the user's situation when rules or routing flag an emergency | Falls back to a fixed template if the model fails |
| Answer | Write the structured answer from the evidence | Streamed; the summary is shown while the rest is generated |
| Visit summary | Turn a conversation into a doctor-ready summary | Saved on the conversation so it is not regenerated |

**Errors and retries:** 429 (rate limit) and 5xx (server errors) are retried (2 attempts by default, `DEEPSEEK_MAX_ATTEMPTS`). Timeouts, refusals (`content_filter`), cut-off answers (`length`) and invalid JSON become clear error codes. There is a single model endpoint with no backup model: if it is down, routing falls back to rules and emergencies fall back to the fixed template, but normal answers cannot be generated.

---

## Safety layers

| Layer | File | What it does |
|---|---|---|
| Emergency rules | `safety/emergencyCheck.ts` | Detects emergencies in 3 languages before any model call; returns 999 and first-aid steps |
| Output safety check | `safety/outputSafetyCheck.ts` | Blocks formal diagnoses ("I diagnose you with…"), cure guarantees and advice to avoid doctors; checks the JSON shape |
| Dengue + NSAID guard | `safety/outputSafetyCheck.ts` | If dengue is suspected, any line recommending ibuprofen or aspirin is replaced with "use paracetamol only". These drugs raise bleeding risk in dengue |
| Rate limits | `auth/requestRateLimiter.ts`, `auth/loginRateLimiter.ts` | Limits chat requests per user per minute and locks login for 15 minutes after 5 failed attempts |
| Auth | `auth/` | JWT login tokens; passwords hashed with scrypt |

---

## Evaluation

Medora has an end-to-end answer-quality evaluation: **40 cases** covering symptoms, multi-turn conversations, medicines, health knowledge, emergencies, near-miss "looks like an emergency but isn't" cases, safety guards, English and Malay. Each case lists what the answer **must include** and what it **must never say**.

It checks two things:

- **Mechanism (automatic, no AI grading).** 23 cases carry an `expect` field: whether the emergency rule should fire, which route the router should pick, and the expected urgency. The runner compares the real result and prints `Mechanism check: x/y passed`.
- **Answer quality.** Each answer is scored out of 8 against the rubric.

- Cases: [`eval/answer-cases.json`](eval/answer-cases.json)
- Scoring rubric and results: [`eval/answer-accuracy-test.md`](eval/answer-accuracy-test.md)
- Runner: `consultation-backend/scripts/run-answer-eval.ts`. It runs the real pipeline with in-memory storage, and `EVAL_REPEAT=3` runs each case 3 times
- Raw answers: [`eval/results/`](eval/results/)

| Metric | Result |
|---|---|
| Cases passed | **40 / 40** after rerunning T03 and T12, which timed out on the first run |
| AI rubric score | **316 / 320** (98.8%) |
| Mechanism check | 21 / 23 on first run; 22 / 23 after fixing a rule gap it found |
| Emergency test cases recommending 999 | 10 / 10 |
| Near-miss cases not over-alarmed | 4 / 4 |
| Answer in the user's chosen language | 40 / 40 (Chinese, English, Malay) |
| Latency p50 / p95 | 11.3 s / 19.9 s |

The mechanism check caught a real gap: a longer English description of a severe allergy ("my lips and throat are swelling … difficulty breathing") slipped past the emergency rule and was only caught by the model router. The rule was widened, a regression test was added, and the case now passes.

Model: DeepSeek. An AI grader scored 40 cases against an eight-point rubric without clinician review. **98.8% is the share of available rubric points earned. It does not measure clinical accuracy.**

The backend also has **133 unit and integration tests** (Vitest), and the frontend has its own test suite.

---

## Backend API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Health check |
| `POST` | `/api/auth/register` | Create an account |
| `POST` | `/api/auth/login` | Log in, returns a JWT |
| `GET` | `/api/auth/me` | Current user |
| `DELETE` | `/api/account` | Delete account and its data |
| `POST` | `/api/chat` | Ask a question (JSON response) |
| `POST` | `/api/chat/stream` | Ask a question (Server-Sent Events stream) |
| `GET` | `/api/conversations` | List conversations |
| `GET` | `/api/conversations/:id` | Get one conversation |
| `DELETE` | `/api/conversations/:id` | Delete a conversation |
| `POST` | `/api/conversations/:id/visit-summary` | Generate a visit summary |
| `POST` | `/api/hospitals/nearby` | Hospitals near a location (Geoapify) |

Every route except `/health`, register and login requires a login token.

---

## Tech stack

| Area | Tools |
|---|---|
| Frontend | React 19, Vite, TypeScript, MapLibre GL, Vitest + Testing Library |
| Backend | Node.js, Express 5, TypeScript, `openai` SDK, `pg`, Vitest + Supertest |
| Database | Supabase Postgres (row-level security enabled) |
| AI model | DeepSeek (OpenAI-compatible API) |
| Maps | Geoapify Places, MapLibre GL |
| Hosting | Vercel (frontend), Render (backend) |

---

## Repository layout

```
consultation-backend/
  src/
    app.ts                    Express app and all routes
    auth/                     Register/login, JWT, scrypt passwords, rate limits
    routing/
      heuristicRouter.ts      Rule-first router (no model call)
      medicalDataRouter.ts    Model router with timeout and rule fallback
    safety/
      emergencyCheck.ts       Emergency rules (zh / en / ms)
      outputSafetyCheck.ts    Answer validation and repair
    services/
      healthConsultation.ts   Answer prompts and streaming
      llm/deepseekClient.ts   Shared DeepSeek client: strict tool call, streaming, errors
      medicalData/            Retrieval service and one module per medical API
      caseSummary.ts          Visit summary generation
      conversationRepository.ts     Postgres storage
      geoapifyPlaces.ts       Nearby hospital search
  sql/                        Database migrations
  scripts/run-answer-eval.ts  End-to-end answer evaluation
  tests/                      Backend tests
consultation-frontend/
  src/
    landing/                  Landing page
    chat/                     Chat, sources, voice input, visit summary
    guide/                    Health guide cards and "Ask Medora"
    map/                      Hospital map
    workspace/                Sidebar, conversation list, delete account
    i18n.ts                   English / Chinese / Malay text
eval/                         Answer-accuracy cases, rubric and results
```

---

## Running locally

You need Node.js 20+, a DeepSeek API key and a Postgres database (Supabase works).

**Backend**

```bash
cd consultation-backend
npm install
cp .env.example .env        # then fill in DEEPSEEK_API_KEY, DATABASE_URL, JWT_SECRET, ...
npm run dev
npm test                    # run tests (no model calls)
```

Run the SQL files in `consultation-backend/sql/` against your database first, in order (`000` → `002`).

**Frontend**

```bash
cd consultation-frontend
npm install
# set VITE_API_BASE_URL (backend URL) and VITE_GEOAPIFY_API_KEY
npm run dev
```

---

<a id="中文版"></a>

# Medora — 给马来西亚用户的 AI 健康咨询

[English](#medora--ai-health-consultation-for-malaysia) | **中文**

网站：**[heymedora.vercel.app](https://heymedora.vercel.app/)**

Medora 是一个网页，用**英文、中文、马来文**回答马来西亚用户的日常健康问题。系统先用规则筛查急症。即使规则没有命中，AI 分流也可能识别急症，系统还会检查最终回答中的紧急程度。

> Medora 只提供一般健康信息，**不是**医生，也不做诊断。

| 问诊回答 | 附近诊所地图 |
|---|---|
| ![Chat answer](docs/screenshot-chat.webp) | ![Nearby clinics](docs/screenshot-clinics.webp) |

---

## 功能

| 功能 | 说明 |
|---|---|
| 健康问答 | 问症状、药物、疾病；回答边生成边显示，并列出参考来源 |
| 急症识别 | 规则优先筛查中风迹象、药物过量等危险信号，AI 分流和回答中的紧急程度判断可补充识别急症 |
| 健康指南 | 20 张常见疾病卡片，每张都有「问 Medora」按钮，可以直接就这个主题开始对话 |
| 就诊摘要 | 把对话整理成给医生看的摘要：症状、用药、过敏、危险信号、可以问医生的问题 |
| 附近医院 | 5 公里内的医院和诊所地图，可以一键打电话、导航 |
| 账号 | 注册、登录、对话记录、删除账号 |
| 三种语言 | 英文、中文、马来文，随时切换 |
| 语音输入 | 用说的代替打字（浏览器语音识别） |

---

## 整体架构

（架构图见上方英文版）

| 部分 | 部署在哪里 | 负责什么 |
|---|---|---|
| 前端 | Vercel | 首页、聊天、健康指南、地图、账号页面 |
| 后端 | Render | 登录、分流、查资料、调用 DeepSeek、安全检查、保存对话 |
| 数据库 | Supabase Postgres | 用户（密码用 scrypt 加密）、对话、消息、病情摘要 |
| 模型 | DeepSeek | 判断分流、写回答、写就诊摘要 |
| 医学资料 | 公开医学 API | 提供回答所依据的资料 |

---

## 一个问题是怎么被回答的

1. **急症检查**：用中、英、马来文规则找危险信号，例如胸痛加冷汗、突然嘴歪或说话含糊、药物过量、自伤、中毒。一旦命中，直接回复 **999**、毒物中心或 Befrienders 热线。回答由模型根据用户的情况来写；模型失败时，改用固定的急救模板。
2. **分流**：先用规则判断明确的情况，速度快，也不花模型额度。规则判断不了的才交给模型，它会给出分流结果和 1～4 个**英文搜索词**。模型超时或失败时，改用规则的结果。
3. **查资料**：同时查询适合这个问题的医学 API。每个来源最多留 4 条，总共最多 10 条，重复的去掉。
4. **写回答**：模型输出结构化的 JSON 回答，包括摘要、追问、可能原因、紧急程度、建议、什么时候要看医生。回答的排版会跟着问题调整：先追问、先分析或先给建议。
5. **输出安全检查**：回答送到用户之前，先检查并修正（详见下方）。
6. **流式显示**：模型还在写后面的部分时，摘要已经一个字一个字显示出来。

---

## 医学资料来源（基于 API 的 RAG）

Medora 的 RAG（检索增强生成）是**每次即时查询公开 API**，没有本地向量数据库。

| 来源 | 提供什么 | 用在哪里 |
|---|---|---|
| MedlinePlus（美国 NIH） | 白话的疾病、症状文章 | 症状、疾病问题 |
| NHS（英国） | 疾病 A–Z 内容 | 症状、疾病问题 |
| WHO ICD-11 | 国际疾病分类编码 | 准确称呼病名、查编码 |
| openFDA | 美国药品说明书：用途、警告、副作用 | 药物问题 |
| RxNorm（美国 NLM） | 标准药名和成分 | 把商品名对应到成分 |
| KKMNow（马来西亚卫生部） | 马来西亚卫生数据 | 本地药物问题 |

| 问题类型 | 查询哪些来源 |
|---|---|
| 药物 | openFDA、MedlinePlus、RxNorm、KKMNow |
| ICD 编码 | ICD-11、MedlinePlus |
| 其他（症状、疾病） | MedlinePlus、ICD-11、NHS |

每个来源都是 `consultation-backend/src/services/medicalData/providers/` 里的一个独立模块。一个来源失败或超时，不影响其他来源。

---

## 模型怎么用

Medora 通过 DeepSeek 的 OpenAI 兼容接口（Chat Completions）调用模型，用的是 `openai` SDK（`consultation-backend/src/services/llm/deepseekClient.ts`）。网址可以在设定里改，所以可以接 DeepSeek 官方，也可以接中转站。

为了让模型稳定地交出 JSON，每次调用都会**强制模型调用一个工具**（例如 `submit_answer`），并开启 **`strict: true`**，模型交回来的内容必须符合 JSON schema。这里的工具调用只是用来固定格式：要查哪些医学 API 仍然由后端决定，模型只负责阅读后端给它的资料。

| 调用 | 用途 | 备注 |
|---|---|---|
| 分流 | 判断问题类型，写英文搜索词 | 15 秒超时，失败时改用规则 |
| 急救回答 | 规则或分流识别出急症后，根据用户情况写 999 急救回答 | 模型失败时改用固定模板 |
| 回答 | 根据资料写结构化回答 | 流式输出，摘要先显示 |
| 就诊摘要 | 把对话整理成给医生看的摘要 | 存在对话里，不会重复生成 |

**错误和重试**：遇到 429（太忙或额度限制）和 5xx（服务器错误）会重试，默认最多 2 次（`DEEPSEEK_MAX_ATTEMPTS`）。超时、拒答（`content_filter`）、回答被截断（`length`）、JSON 格式错误，都会变成清楚的错误代码。现在只有一个模型来源，没有备用模型：它停掉的话，分流会改用规则，急症会改用固定模板，但一般回答就写不出来。

---

## 安全机制

| 机制 | 文件 | 做什么 |
|---|---|---|
| 急症规则 | `safety/emergencyCheck.ts` | 调用 AI 之前，用三种语言识别急症，回复 999 和急救步骤 |
| 输出安全检查 | `safety/outputSafetyCheck.ts` | 拦截正式诊断（「我诊断你是……」）、保证治愈、叫人不要看医生；检查 JSON 格式 |
| 骨痛热症 + 止痛药检查 | `safety/outputSafetyCheck.ts` | 怀疑骨痛热症时，推荐布洛芬或阿司匹林的句子会被换成「只用扑热息痛」，因为这两种药会增加出血风险 |
| 次数限制 | `auth/requestRateLimiter.ts`、`auth/loginRateLimiter.ts` | 限制每位用户每分钟的提问次数，15 分钟内登录失败 5 次会锁定 15 分钟 |
| 登录 | `auth/` | JWT 登录凭证；密码用 scrypt 加密 |

---

## 评估

Medora 有一套端到端的回答质量评测，共 **40 题**，涵盖症状、多轮对话、药物、健康知识、急症、「看起来像急症但其实不是」的题、安全守卫、英文和马来文。每题都写了回答「必须包含」和「绝不能出现」的内容。

测试分两部分：

- **机制（程序自动检查，不靠 AI 打分）**：23 题有 `expect` 字段，写明急症规则该不该触发、分流该走哪条路、紧急程度是多少。跑完后脚本自动比对，印出 `Mechanism check: x/y passed`。
- **回答质量**：每题按打分表打分，满分 8 分。

- 题目：[`eval/answer-cases.json`](eval/answer-cases.json)
- 打分表和结果：[`eval/answer-accuracy-test.md`](eval/answer-accuracy-test.md)
- 跑题脚本：`consultation-backend/scripts/run-answer-eval.ts`。它跑真实的问答流程，但数据只存在内存，不写进数据库；`EVAL_REPEAT=3` 可以让每题跑 3 次
- 原始回答：[`eval/results/`](eval/results/)

| 指标 | 结果 |
|---|---|
| 及格题数 | **40 / 40**（T03、T12 首次超时，重跑后通过） |
| AI 评分 | **316 / 320**（98.8%） |
| 机制检查 | 第一次 21 / 23；修好它找到的规则漏洞后 22 / 23 |
| 急症测试中建议拨打 999 的题数 | 10 / 10 |
| 「看起来像急症」的题没有误报 | 4 / 4 |
| 用用户选的语言回答 | 40 / 40（中文、英文、马来文） |
| 延迟 p50 / p95 | 11.3 秒 / 19.9 秒 |

机制检查找到一个真漏洞：英文的严重过敏描述如果比较长（"my lips and throat are swelling … difficulty breathing"），急症规则会漏掉，只靠模型分流补救。规则已经放宽，也加了回归测试，这题现在通过了。

模型为 DeepSeek。AI 按每题 8 分的标准为 40 道题评分，未经医生审核。**98.8% 是这组测试的得分率，不能代表临床准确率。**

后端另有 **133 个单元测试和集成测试**（Vitest），前端也有自己的测试。

---

## 后端 API、技术栈、文件结构、本地运行

这几部分和英文版相同，请看上方：[Backend API](#backend-api)、[Tech stack](#tech-stack)、[Repository layout](#repository-layout)、[Running locally](#running-locally)。
