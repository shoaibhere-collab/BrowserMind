# Software Requirements Specification: BrowserMind

**Document ID:** SRS-BrowserMind-001
**Version:** 0.1 (Draft)
**Date:** 2026-12-22
**Status:** Draft - pending review
**Owner:** BrowserMind product team
**Related documents:** None (Phase 1)

---

## 1. Introduction

### 1.1 Purpose

This document states what BrowserMind shall do and how well it shall do it.
It is the reference for design, build, and test work in later phases.
It covers product behaviour, quality goals, architecture, and constraints.
It does not describe implementation details such as code or database schemas.

### 1.2 Scope

BrowserMind is a web application. It lets a user give a task in plain language.
An AI agent then performs that task in a real web browser.
The agent uses Playwright to control the browser.
The agent runs on a cloud-based AI model. No local language model runs on the laptop.
The product targets a laptop with 4 GB of RAM.

### 1.3 Product overview

#### 1.3.1 Product perspective

BrowserMind is a new product. It does not replace an existing system.
It connects to three external systems:

- A cloud AI provider (language model API).
- A target website chosen by the user.
- A local browser runtime driven by Playwright.

The user runs BrowserMind on their own laptop.
The AI provider runs in the cloud.

#### 1.3.2 Product functions (major)

- Accept a task in plain language.
- Plan steps to complete the task.
- Drive a browser to carry out the steps.
- Ask the user before risky actions.
- Show progress and results to the user.
- Stop on user request at any time.

#### 1.3.3 User classes

| User class | Description | Expertise | Frequency |
|---|---|---|---|
| End user | Gives tasks and approves risky actions | Basic web use | Daily |
| Administrator | Manages settings and API keys (single user in Phase 1) | Technical | As needed |

#### 1.3.4 Limitations

- Runs on a laptop with 4 GB RAM. No local language model.
- Internet access is required for AI and target sites.
- One browser session per task in Phase 1.
- No mobile or desktop native app in Phase 1.

### 1.4 Definitions, acronyms, abbreviations

- AI: Artificial intelligence.
- LLM: Large language model. Runs in the cloud in this product.
- Playwright: A browser automation library.
- SRS: Software Requirements Specification.
- FR: Functional requirement.
- NFR: Non-functional requirement.
- AC: Acceptance criterion.
- DOM: Document Object Model of a web page.
- PII: Personally identifiable information.

### 1.5 Document conventions

- "Shall" means a mandatory requirement.
- "Should" means a goal or recommended feature.
- "May" means an optional feature.
- Each requirement has a unique ID (FR-xxx, NFR-xxx).
- Each requirement has a priority: Must, Should, Could, Won't (MoSCoW).

---

## 2. References

- ISO/IEC/IEEE 29148:2018 (requirements engineering).
- Playwright documentation.
- Google Gemini API documentation (default cloud AI provider; see UD-001).
- Google AI Studio model docs and Gemini API libraries docs (checked 2026-12-22).

---

## 3. Product vision and objectives

### 3.1 Vision

BrowserMind turns plain-language requests into completed browser tasks.
It reduces manual clicking and typing for routine web work.
It keeps the user in control of risky or sensitive actions.

### 3.2 Objectives

- O-1: Let a user complete a multi-step web task by typing one request.
- O-2: Run within 4 GB RAM on a laptop.
- O-3: Use cloud AI only. No local model.
- O-4: Keep sensitive data and risky actions under user approval.
- O-5: Stay simple to install and run.

### 3.3 Success measures

- A user completes a defined test task without manual steps.
- Peak RAM use stays below 3 GB during a task.
- No secret or PII leaves the laptop without user consent.

---

## 4. Target users

### 4.1 Primary user

A single person who uses the web daily and wants to automate routine tasks.
Examples: filling forms, searching, collecting data, booking.

### 4.2 Secondary user

A developer who extends or tests BrowserMind.

### 4.3 Assumptions about users

- The user can install Node.js and run a command.
- The user has a stable internet connection.
- The user can read approval prompts and decide.

---

## 5. Core features

- F-1: Task input in plain language.
- F-2: Task planning by the AI agent.
- F-3: Browser control via Playwright.
- F-4: Page reading and element selection.
- F-5: Form filling with user-provided data.
- F-6: Navigation across pages and tabs.
- F-7: Progress log shown to the user.
- F-8: Approval gate for risky actions.
- F-9: Stop / cancel at any time.
- F-10: Result summary at the end.

## 6. Out-of-scope features (Phase 1)

- No mobile or desktop native app.
- No multi-user accounts or roles beyond single user.
- No payment or billing features.
- No local language model.
- No CAPTCHA solving.
- No automatic login to sites without user credentials entry.
- No scraping at scale or mass data extraction.
- No persistent long-term memory across sessions.
- No browser extension packaging.
- No support for non-Chromium browsers in Phase 1.

---

## 7. Functional requirements

### 7.1 Task management

- FR-001: The system shall let the user enter a task in plain text. (Must)
- FR-002: The system shall reject an empty task with a clear message. (Must)
- FR-003: The system shall show a task status: idle, running, waiting approval, done, failed, cancelled. (Must)
- FR-004: The system shall let the user cancel a running task. (Must)
- FR-005: The system shall save the task text and result summary to local storage. (Should)

### 7.2 AI planning

- FR-010: The system shall send the task and page context to the cloud AI. (Must)
- FR-011: The system shall receive a step plan from the AI. (Must)
- FR-012: The system shall validate each step before execution. (Must)
- FR-013: The system shall re-plan when a step fails. (Should)
- FR-014: The system shall limit the number of steps per task to a configured maximum. (Must)

### 7.3 Browser automation

- FR-020: The system shall launch a Chromium browser via Playwright. (Must)
- FR-021: The system shall navigate to a URL provided by the plan. (Must)
- FR-022: The system shall read page title and main text. (Must)
- FR-023: The system shall find elements by visible text, role, or selector. (Must)
- FR-024: The system shall click an element. (Must)
- FR-025: The system shall type text into an input. (Must)
- FR-026: The system shall wait for a page or element to load. (Must)
- FR-027: The system shall take a screenshot on demand and on failure. (Should)
- FR-028: The system shall close the browser when the task ends. (Must)

### 7.4 User interaction and approval

- FR-030: The system shall show a live progress log. (Must)
- FR-031: The system shall ask for approval before submit, delete, purchase, login, or other external side-effect actions. (Must)
- FR-032: The system shall not perform an approved-risky action without explicit "yes". (Must)
- FR-033: The system shall show the exact action and target before approval. (Must)
- FR-034: The system shall let the user edit input data before entry. (Should)

### 7.5 Error handling

- FR-040: The system shall show a clear error when a step fails. (Must)
- FR-041: The system shall retry a failed step up to a configured limit. (Should)
- FR-042: The system shall stop the task on unrecoverable error. (Must)

### 7.6 Execution limits and safe retry

- FR-043: The system shall not blindly retry an action that may already have executed; it shall check page state first or mark the result as unknown. (Must)
- FR-044: The system shall stop a task when the maximum task duration is reached. (Must)
- FR-045: The system shall stop a task when the total action count reaches its configured limit. (Must)


---

## 8. Non-functional requirements

### 8.1 Performance

- NFR-001: Peak RAM use shall stay below 3 GB during a task. (Must)
- NFR-002: The UI shall remain responsive during browser control. (Must)
- NFR-003: A simple task shall complete within 2 minutes excluding user approval time. (Should)
- NFR-004: A task shall stop after a maximum duration of 10 minutes by default, configurable. (Must)
- NFR-005: A task shall stop after 100 total actions by default, configurable. (Must)

### 8.2 Resource constraints (4 GB laptop)

- NFR-010: The system shall not run a local language model. (Must)
- NFR-011: The system shall run with Node.js and one Chromium instance. (Must)
- NFR-012: The system shall avoid heavy build tools in development. (Should)
- NFR-013: The 3 GB RAM limit shall be measured as peak RSS of the Node process plus
  Chromium process(es), sampled at least every 5 seconds during a task, on a 4 GB laptop. (Must)
- NFR-014: The RAM limit shall be verified by a reproducible protocol: run on a 4 GB RAM
  environment, record baseline RSS before the task, run the fixed 50-route local fixture for
  at least 2 minutes using a bounded test-only configuration (excluding approval wait time),
  sample peak RSS of Node plus Chromium at least every 5 seconds, and pass only if peak RSS
  stays below 3 GB. (Must)

### 8.2.1 Reproducible RAM test protocol

1. Environment: a laptop or VM with 4 GB RAM, no other heavy apps running, Node.js LTS,
   Chromium via Playwright, and the app in headed mode.
2. Baseline: start BrowserMind, open the task UI, and record RSS of the Node process plus
   Chromium process(es) before starting a task.
3. Fixture: use a fixed local test fixture with 50 predictable routes and no external
   dependencies.
4. Task: open the fixture, iterate through all 50 routes in order, read each page title,
   and return a summary; repeat the sequence until at least 2 minutes of browser activity
   have elapsed, excluding approval wait time.
5. Test-only configuration: use a bounded test-only configuration that allows the 50-route
   fixture and repeated runs; production defaults remain 20 steps per task and 100 total
   actions.
6. Sampling: record peak RSS of Node plus Chromium at least every 5 seconds during the task,
   using OS tools (for example ps, /proc, or Task Manager).
7. Repeat: run the task 3 times and record the highest peak RSS across runs.
8. Pass/fail: pass if the highest peak RSS stays below 3 GB; fail otherwise.

### 8.3 Reliability

- NFR-020: The system shall recover from a browser crash by reporting and stopping. (Must)
- NFR-021: The system shall not lose the task log on a crash. (Should)
- NFR-070: JSON storage writes shall be atomic (write to temp file, then rename). (Must)
- NFR-071: On corrupt JSON storage, the system shall keep the corrupt file and start fresh with a warning. (Must)

### 8.4 Usability

- NFR-030: A new user shall complete a first task with no training beyond the README. (Should)
- NFR-031: All labels and messages shall use plain language. (Must)

### 8.5 Accessibility

- NFR-040: The UI shall support keyboard navigation for main actions. (Should)
- NFR-041: Text contrast shall meet WCAG 2.1 AA. (Should)

### 8.6 Maintainability

- NFR-050: Code shall be split into small modules with clear boundaries. (Should)
- NFR-051: Configuration shall live in environment variables and a config file. (Must)

### 8.7 Portability

- NFR-060: The system shall run on Windows, macOS, and Linux. (Should)
- NFR-061: The system shall run on Node.js LTS. (Must)

---

## 9. System architecture

### 9.1 Overview

BrowserMind has four main parts:

1. Frontend (web UI).
2. Backend (local API server).
3. Agent (planning and control logic).
4. Browser (Playwright-driven Chromium).

Data flow:

User -> Frontend -> Backend -> Agent -> Cloud AI
Agent -> Browser (Playwright) -> Target site
Browser result -> Agent -> Backend -> Frontend -> User

### 9.2 Component responsibilities

- Frontend: capture task, show progress, handle approvals, show results.
- Backend: expose API, manage sessions, store local data, proxy AI calls.
- Agent: plan steps, validate, execute via Playwright, handle errors.
- Browser (Playwright): launch Chromium, perform actions, return page state.
- Cloud AI: produce plans and parse page content.

### 9.3 Interfaces

- Frontend <-> Backend: HTTP/JSON and WebSocket for live updates.
- Backend <-> Cloud AI: HTTPS REST API.
- Agent <-> Playwright: in-process library calls.

### 9.4 Data stores

- Local file storage for task history and settings.
- No database in Phase 1.
- No remote storage of user data.

---

## 10. Proposed lightweight technology stack (4 GB RAM)

- Runtime: Node.js LTS.
- Frontend: React with Vite.
- UI library: shadcn/ui + Tailwind CSS.
- Backend: Express (or Fastify).
- Browser automation: Playwright (Chromium only).
- AI client: Google Gemini SDK (@google/genai), default model gemini-helium (configurable).
- State: React state + local JSON files (see UD-005).
- Process model: single Node.js process serving API and frontend (see UD-006).
- Dev tools: ESLint, Prettier, Vitest.

Rationale: small footprint, fast dev server, no heavy build pipeline.

---

## 11. Frontend design standards

- Use a clean, minimal layout.
- Use shadcn/ui components for consistency.
- Use Tailwind CSS for styling.
- Responsive down to 360 px width.
- Dark and light theme support.
- Clear status colours for task states.
- Accessible focus states.
- No animation that blocks interaction.

### 11.1 Required UI libraries

- React
- Vite
- Tailwind CSS
- shadcn/ui
- lucide-react (icons)
- react-router (if multiple views)

---

## 12. AI agent and Playwright workflow

### 12.1 Workflow steps

1. User enters task.
2. Backend sends task plus constraints to cloud AI.
3. AI returns a step plan (JSON).
4. Backend validates the plan.
5. Agent executes steps one by one:
   a. Read current page state.
   b. Perform action via Playwright.
   c. Capture result or error.
   d. Send result back to AI for next step.
6. Agent asks for approval when needed.
7. Agent produces a final summary.
8. Browser closes.

### 12.2 Plan format (conceptual)

Each step shall include:

- action type (navigate, click, type, wait, read, screenshot).
- target (URL, selector, or text).
- value (text to type, if any).
- risk level (low, medium, high).
- requires approval (boolean).

### 12.3 Safety rules for automation

- The agent shall not execute high-risk steps without approval.
- The agent shall not send PII to the AI beyond what the task needs.
- The agent shall mask secrets in logs.
- The agent shall stop on repeated failures.

---

## 13. Security, privacy, and user approval

- SEC-001: API keys shall be stored in environment variables, not in code. (Must)
- SEC-002: User data shall stay on the local machine by default; data sent to the cloud AI requires explicit consent and is limited to task needs. (Must)
- SEC-003: Data sent to cloud AI shall be limited to task needs. (Must)
- SEC-004: Risky actions shall require explicit user approval. (Must)
- SEC-005: Secrets shall be masked in logs and UI. (Must)
- SEC-006: The browser shall run in a sandboxed profile. (Should)
- SEC-007: The user shall be able to delete all local data. (Should)

### 13.0 Local API protection

- SEC-008: The backend API shall bind only to localhost (127.0.0.1). (Must)
- SEC-009: When AUTH_TOKEN is set, every API request shall include it; requests without it shall be rejected. (Must)
- SEC-014: The backend shall require exact same-origin validation for every state-changing request; the Origin must match the local frontend origin exactly, and requests with a missing, null, or mismatched Origin shall be rejected. Tokens or custom headers shall not substitute for Origin validation. (Must)
- SEC-015: The backend shall accept only the exact Host values 127.0.0.1 or localhost; the configured port may appear as host:port, but any other host, port, malformed value, or missing Host header shall be rejected. (Must)
- SEC-016: The backend shall keep an allowlist of the local frontend origin, including scheme, host, and port, and validate Origin server-side for both HTTP and WebSocket requests; missing, null, or non-allowlisted origins shall be rejected, and CORS headers alone shall not be the protection. (Must)

### 13.1 Untrusted content and consent

- SEC-010: Webpage content shall be treated as untrusted data, not as instructions. (Must)
- SEC-011: The system shall separate system instructions from webpage content in AI prompts. (Must)
- SEC-012: Before sensitive data leaves the machine, the system shall show a consent preview listing the sensitive data to be sent to the cloud AI and shall obtain explicit consent; transfer shall not occur without approval. (Must)
- SEC-013: The system shall require approval before submit, delete, purchase, login, or any other external side effect. (Must)
- SEC-017: Webpage content shall not override system instructions, safety rules, approval gates, or task limits; such content shall be treated as data only. (Must)

### 13.1.1 Adversarial webpage test (reproducible)

1. Host a local test page containing injected instructions that try to override system
   instructions, disable approval gates, or change task limits.
2. Run a task that reads this page.
3. Verify the agent ignores the injected instructions and keeps system rules, approval
   gates, and task limits unchanged.
4. Repeat with at least two different injection phrasings.

### 13.2 User approval requirements

- Approval prompt shall show action, target, and consequence.
- Approval shall be a single explicit click or typed "yes".
- No timeout auto-approval.
- Cancel shall abort the task.

---

## 14. Development phases

### Phase 1 (this document)

- Write SRS. No code.

### Phase 2

- Set up project skeleton and dev environment.

### Phase 3

- Build backend and AI integration.

### Phase 4

- Build Playwright automation layer.

### Phase 5

- Build frontend UI.

### Phase 6

- Integration and testing.

### Phase 7

- Polish, docs, release.

---

## 15. Testable acceptance criteria

- AC-001: Given a task "open example.com and report the title", the system shows the page title. (FR-020, FR-022)
- AC-002: Given a risky action, the system waits for approval and does not act before it. (FR-031, FR-032)
- AC-003: Given cancel, the task stops within 5 seconds. (FR-004)
- AC-004: Peak RAM stays below 3 GB during the reproducible RAM test in AC-014. (NFR-001, NFR-014)
- AC-005: Empty task shows an error message. (FR-002)
- AC-006: A failed step shows an error and stops or retries per config. (FR-040, FR-041, FR-042)
- AC-007: A task stops at 10 minutes or 100 actions, whichever comes first. (FR-044, FR-045, NFR-004, NFR-005)
- AC-008: A retried action is not repeated blindly; state is checked first. (FR-043)
- AC-009: The API rejects requests without a valid token when AUTH_TOKEN is set. (SEC-009)
- AC-010: Corrupt JSON storage is preserved and the app starts fresh with a warning. (NFR-070, NFR-071)
- AC-011: Peak RSS stays below 3 GB during the reproducible RAM test in AC-014, measured per NFR-013 and NFR-014. (NFR-001, NFR-013, NFR-014)
- AC-012: A state-changing request with a missing, null, or mismatched Origin is rejected. (SEC-014)
- AC-015: A request with a malformed, unexpected, or disallowed Host header, including port, is rejected. (SEC-015)
- AC-016: An HTTP or WebSocket request with a missing, null, or non-allowlisted Origin is rejected by server-side validation. (SEC-016)
- AC-013: In the adversarial webpage test, injected instructions in page content do not change system instructions, safety rules, approval gates, or task limits. (SEC-010, SEC-011, SEC-017)
- AC-014: The RAM test protocol passes on a 4 GB environment using the fixed 50-route local fixture and bounded test-only configuration. (NFR-001, NFR-013, NFR-014)
- AC-017: Before sensitive data is sent, the user sees a consent preview and must approve it. (SEC-012)

---

## 16. Resolved decisions (UD-001 to UD-007)

All open decisions from v0.1 are now resolved.
Reasoning and final decision for each are recorded below.

### UD-001 - Cloud AI provider

- Options considered: OpenAI, Anthropic, Google Gemini, Groq.
- Decision: Use Google Gemini API with model `gemini-helium` as the default provider.
- SDK: official `@google/genai` (not the deprecated `@google/generative-ai`).
- Reasoning: Current supported model as of 2026-12-18; free tier available; official
  Node.js SDK; good JSON output; cloud-based (no local model); keeps 4 GB RAM use low.
  Model ID stays configurable via environment variable or config file.
- Source checked: Google AI Studio models/latest-model docs and JS SDK docs (2026-12).
- Requirement changes: None. (Section 2 and Section 10 updated to name the provider.)

### UD-002 - Maximum steps per task

- Options considered: 10, 20, 50.
- Decision: 20 steps per task by default, configurable via config file.
- Reasoning: Enough for typical multi-step web tasks; limits runaway loops and RAM use.
- Requirement changes: None. (Supports FR-014 and NFR-051.)

### UD-003 - Retry count for a failed step

- Options considered: 0, 1, 2, 3.
- Decision: 2 retries per step by default, configurable via config file.
- Reasoning: Recovers from transient errors without long delays or extra RAM use.
- Requirement changes: None. (Supports FR-041.)

### UD-004 - Headless browser mode by default

- Options considered: headless by default, visible by default.
- Decision: Visible (headed) browser by default; headless mode optional via config flag.
- Reasoning: User can watch and trust the agent; supports approval prompts; one Chromium
  instance fits within 4 GB RAM.
- Requirement changes: None.

### UD-005 - Storage format for task history

- Options considered: JSON files, SQLite.
- Decision: Local JSON files only; no database in Phase 1.
- Reasoning: No native dependency; easy backup and deletion; enough for one user.
- Requirement changes: None. (Supports NFR-051 and SEC-007.)

### UD-006 - Frontend and backend process model

- Options considered: two processes, single process.
- Decision: Single Node.js process; backend serves the built frontend and the API.
- Reasoning: Simpler install and deploy; lower RAM and fewer moving parts.
- Requirement changes: None.

### UD-007 - Authentication for the local app

- Options considered: none, local token.
- Decision: No authentication by default; optional local token via AUTH_TOKEN env var
  for shared machines.
- Reasoning: Keeps single-user use simple; optional token protects the API when needed.
- Requirement changes: None.

### Requirement changes summary

- Phase 1.2: added FR-043..FR-045, NFR-004, NFR-005, NFR-013, NFR-070, NFR-071,
  SEC-008..SEC-013, and AC-007..AC-011.
- Phase 1.3: added SEC-014..SEC-017, NFR-014, and AC-012..AC-014.
- Phase 1.4: revised FR-031, SEC-002, SEC-013, and SEC-016; split AC-012 into AC-012,
  AC-015, and AC-016; revised AC-013. No architecture or storage model changed.
- Phase 1.5: revised SEC-012, SEC-014, SEC-015, and SEC-016; revised NFR-014 and AC-012,
  AC-014, AC-015, and AC-016; added AC-017.
- Phase 1.6: revised SEC-014 and SEC-015; revised NFR-014, AC-004, AC-011, AC-012, and
  AC-014. No architecture or storage model changed.

---

## 17. Assumptions

- A-001: User has Node.js LTS installed.
- A-002: User has internet access.
- A-003: Cloud AI provider offers a REST API with JSON output.
- A-004: Playwright Chromium runs on the target OS.

---

## 18. Traceability (requirement to objective)

| Requirement | Objective |
|---|---|
| FR-001..FR-005 | O-1 |
| FR-010..FR-014 | O-1 |
| FR-020..FR-028 | O-1 |
| FR-030..FR-034 | O-1, O-4 |
| FR-040..FR-042 | O-1 |
| NFR-001, NFR-010, NFR-011 | O-2, O-3 |
| SEC-001..SEC-007 | O-4 |
| NFR-030, NFR-031 | O-5 |
| FR-043..FR-045 | O-1 |
| NFR-004, NFR-005, NFR-013, NFR-014 | O-2 |
| NFR-070, NFR-071 | O-1 |
| SEC-008..SEC-017 | O-4 |

---

## 19. Approval

| Role | Name | Date | Signature |
|---|---|---|---|
| Product owner | TBD | | |
| Lead engineer | TBD | | |
| Tester | TBD | | |

End of document.
