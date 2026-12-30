# BrowserMind Architecture

## Overview

BrowserMind is a client-server application. The React frontend sends task and approval requests to an Express backend. The backend owns task state, plan validation, approval gates, limits, and Playwright execution.

## Components

### Frontend (`src/client`)

- `pages/TaskPage.tsx`: task creation, plan review, run, approval, progress, and results.
- `pages/TaskDetailPage.tsx`: task detail and artifacts.
- `components/ApprovalPanel.tsx`: approval review, value editing, approve/reject.
- `lib/api.ts`: HTTP client for tasks, plans, approvals, artifacts, and consent.

### Backend (`src/server`)

- `app.ts`: Express app, middleware, routes, static frontend in production.
- `routes/tasks.ts`: task CRUD, run, cancel, approval, and WebSocket ticket endpoints.
- `routes/ai.ts` and `routes/plan.ts`: AI planning and consent endpoints.
- `services/taskLifecycle.ts`: task state machine, limits, approvals, retries, and replanning.
- `services/taskPlanner.ts`: prompt construction and Gemini plan generation.
- `services/taskPlanValidator.ts`: strict plan schema and field validation.
- `services/taskExecutor.ts`: Playwright step execution and artifact capture.
- `services/browser.ts`: Chromium control, navigation, element actions, screenshots, and URL safety.
- `services/jsonStorage.ts`: JSON task and artifact persistence.
- `services/postgresStorage.ts`: PostgreSQL task history when enabled.
- `services/storageProvider.ts`: local or S3-compatible artifact storage.
- `services/aiConsent.ts`: cloud consent review, secret masking, and request preview.

## Data Flow

1. User enters a task in the UI.
2. The UI may request an AI plan through `/api/ai/plan`.
3. The backend builds a consent preview and requires explicit consent before cloud use.
4. Gemini returns a JSON plan.
5. `taskPlanValidator` validates actions, fields, risk levels, and approval flags.
6. The UI creates a task through `/api/tasks`.
7. The UI runs the task through `/api/tasks/:id/run`.
8. `TaskManager.runTask` checks step, action, duration, and cancellation limits.
9. High-risk or approval-required steps pause in `waiting_approval`.
10. The UI approves or rejects through `/api/tasks/:id/approvals/:approvalId`.
11. Approved edits update the pending step value.
12. The executor runs browser actions and captures failure screenshots.
13. Results, artifacts, and task state are persisted.

## AI Planning

- Model provider: `@google/genai`.
- Default model: `gemini-3.5-flash-lite` unless `GEMINI_MODEL` is set.
- Prompt includes locator rules and untrusted page content as JSON.
- Plan output must be JSON with a `steps` array.
- Validation rejects unknown fields, unsupported actions, invalid risk levels, and high-risk steps without approval.

## Security Boundaries

- Webpage content is passed as JSON-stringified untrusted data.
- Backend logic enforces gates, limits, approvals, and validation.
- Gemini requests require explicit user consent.
- Secret-like content is masked in previews and stored task text.
- URL validation blocks private hosts, localhost, metadata endpoints, credentials, and non-HTTP protocols.
- High-risk steps require approval.
- Rejection stops task execution.

## Storage

- Default task history: `data/task-history.json`.
- Default artifacts: `data/artifacts.json` and `data/screenshots`.
- PostgreSQL is used when `DB_PROVIDER=postgres` and `DATABASE_URL` or `POSTGRES_URL` is set.
- Artifact storage can use local disk or S3-compatible providers.

## Capability Status

- Implemented in source: task lifecycle, plan validation, Gemini planning, consent, approvals, Playwright execution, screenshots, replanning, JSON storage, PostgreSQL storage code, and S3-compatible storage code.
- Automated tests: task lifecycle, approval, replanning, security, browser, storage, and client UI tests.
- Manually tested: approval approve, approval edit, and approval cancel in the running app.
- Unverified: live PostgreSQL, live S3-compatible storage, and live Gemini consent flow.

## Concurrency Limitation

The browser service is one process-wide singleton. Concurrent tasks share it. One task closing the browser can affect another task.

## Technical Debt and Risks

- `taskLifecycle.ts` is large and handles many responsibilities.
- Multiple aliases exist for task deletion and storage methods.
- The run route waits in a 10 ms polling loop while task execution continues.
- The browser service is a global singleton.
- Live PostgreSQL storage and cloud AI consent have limited runtime verification.
- The default Gemini model name may not be available in all environments.