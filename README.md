# BrowserMind

**Live Demo:** https://browsermind-frontend.vercel.app

BrowserMind is a TypeScript web application that turns a browser task into a validated step plan, runs it with Playwright, and requires approval for risky actions.

## Project Overview

BrowserMind combines AI planning, strict validation, task lifecycle management, browser automation, approval gates, artifact capture, and local or database-backed storage. The human reviews the plan before execution and can approve, edit, or reject risky actions.

## Key Features

- Generate browser task plans with Gemini.
- Validate plan actions, fields, risk levels, and approval flags.
- Run tasks with Playwright.
- Pause for approval on high-risk or explicitly marked actions.
- Edit an approved value before execution.
- Cancel a task or reject an approval.
- Track progress, timeline, and results.
- Capture screenshots for normal and failed steps.
- Replan once after a failed step using page state.
- Enforce step, action, duration, and retry limits.
- Mask secret-like values in previews and stored task text.
- Store task history in JSON or PostgreSQL.
- Store artifacts on local disk or S3-compatible storage.

## Architecture

```text
React frontend (Vite)
  -> Express API
  -> Task lifecycle, planner, validator, executor
  -> Playwright browser service
  -> JSON, PostgreSQL, and artifact storage
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for component responsibilities and data flow.

## Tech Stack

- React 18.3.1
- Vite 6.0.5
- Tailwind CSS 3.4.17
- Express 4.21.2
- TypeScript 5.7.2
- Playwright 1.66.1
- Vitest 2.1.8
- `@google/genai` 3.12.0
- PostgreSQL driver `pg` 8.23.1
- AWS SDK for S3-compatible storage 3.1197.0

## Deployment

Deployed URLs:

- Frontend: https://browsermind-frontend.vercel.app
- Worker: https://browsermind-worker.browsermind.workers.dev

Worker routes: planning (`/api/plan`, `/api/plan/consent`, `/api/plan/consent/preview`), task and artifact APIs, and per-task WebSocket streams. The frontend calls the Vercel proxy for API calls; direct Worker calls require an `Authorization: Bearer <token>` header.

## Verified Workflows

- Natural-language task planning with Gemini, consent approval, task creation and run.
- Navigation, read, click, type, wait, and screenshot steps in a live task.
- Approval flow: task pauses at `waiting_approval`, approval decision resumes execution.
- Cancellation, task snapshots, artifact capture and artifact retrieval.
- Browser Run 429 handling with safe backoff and retry attempts.
- WebSocket progress with reconnect and task snapshot recovery of missed events.
- Frontend UI display of artifacts after refresh.

## Security, Authentication and Approval Architecture

- All task, run, approval, stream, and artifact routes enforce owner-scoped access and origin checks.
- Plan consents use stateless signed HMAC tokens so they survive across Worker isolates.
- Gemini data sharing requires explicit consent.
- Steps with `requiresApproval: true` or high risk pause execution at `waiting_approval`.
- Approval requests must match step index, action, and target; stale or mismatched requests are rejected.
- URL validation blocks private hosts, localhost, metadata endpoints, credentials, and non-HTTP protocols.
- Secret-like values are masked in previews and stored task text.

## How It Works

1. The user enters a task.
2. The frontend may request a plan from `/api/ai/plan`.
3. The backend builds a consent preview before sending data to Gemini.
4. Gemini returns JSON.
5. `taskPlanValidator` validates the plan.
6. The frontend creates and runs the task.
7. `TaskManager` enforces limits and approval gates.
8. The executor runs Playwright actions.
9. Results and artifacts are persisted.

## Installation

```bash
npm install
cp .env.example .env
```

On Windows, use `copy .env.example .env`.

## Environment Variables

See `.env.example`. Important values:

- `PORT`: backend port. Default `3000`.
- `NODE_ENV`: `development` or `production`.
- `AUTH_TOKEN`: optional local API protection.
- `GEMINI_API_KEY`: Gemini API key.
- `GEMINI_MODEL`: Gemini model. Default `gemini-3.5-flash-lite`.
- `GEMINI_TIMEOUT_MS`: Gemini timeout. Default `60000`, maximum `120000`.
- `STORAGE_PROVIDER`: `local` or S3-compatible provider.
- `DB_PROVIDER`: `json` or `postgres`.
- `DATABASE_URL` or `POSTGRES_URL`: PostgreSQL connection string.
- `DATA_DIR` or `BROWSER_DATA_DIR`: local data directory.
- `STORAGE_LOCAL_DIR`: local artifact directory.
- `BROWSER_NAVIGATION_TIMEOUT_MS`: navigation timeout. Default `30000`.
- `BROWSER_ACTION_TIMEOUT_MS`: action timeout. Default `10000`.
- `BROWSERMIND_TEST_MODE=1`: allows `data:` URLs. Intended for tests.
- `BROWSERMIND_ALLOW_LOCALHOST=1`: allows localhost navigation. Use only for local testing.

## Run Commands

Development:

```bash
npm run dev:server
npm run dev:client
```

Open `http://localhost:5173`.

Typecheck:

```bash
npm run typecheck
```

Tests:

```bash
npm test
```

Production build and run:

```bash
npm run build
npm start
```

Open `http://localhost:3000`. The backend serves `dist/client`.

Health check:

```bash
curl http://127.0.0.1:3000/api/health
```

## Approval Flow

1. A step can require approval.
2. Execution pauses at `waiting_approval`.
3. The approval panel shows action, target, risk, and value.
4. A user can edit the value.
5. Approval continues execution with the edited value.
6. Rejection stops the task.

## Security Considerations

- Webpage content is treated as untrusted data.
- Prompt context is JSON-stringified, not delimiter-escaped.
- Backend logic enforces gates, limits, and approval rules.
- Gemini requests require explicit consent.
- Secret-like values are masked in previews and stored task text.
- URL validation blocks private hosts, localhost, metadata endpoints, credentials, and non-HTTP protocols.
- High-risk steps require approval.

## Capability Status

- Verified: plan generation, validation, navigation, read, click, type, wait, screenshot, approval approve/edit, cancellation, task snapshots, artifact capture and retrieval, WebSocket progress with reconnect, and browser Run 429 backoff.
- Implemented in source: plan generation, validation, Playwright execution, approval editing, cancellation, screenshots, replanning, limits, masking, JSON storage, PostgreSQL code path, and S3-compatible storage code path.
- Automated tests: core task lifecycle, approval, replanning, security, browser, JSON storage, client UI, task stream events, and worker tests.
- Unverified: live PostgreSQL, live S3-compatible storage, and live Gemini consent flow.
- Partially verified: click and type steps on arbitrary sites; locators must match actual page elements.

## Implemented Features

- Plan generation and validation.
- Playwright execution for navigate, read, click, type, wait, and screenshot.
- Approval review with value editing.
- Failed-step screenshots.
- Replanning with a limit of one attempt in the task route.
- JSON and PostgreSQL task history.
- Local and S3-compatible artifact storage.

## Unverified Capabilities

- Live PostgreSQL storage.
- Cloud AI consent in a live browser session.
- S3-compatible storage with real credentials.

## Limitations

- The default Gemini model name may not be available in all environments.
- Replanning depends on validated AI output.
- The run route waits in a short polling loop while execution continues.
- The browser service is a process-wide singleton, so concurrent tasks can interfere with each other and closing one task's browser can affect others.
- The browser service is a process-wide singleton.
- `taskLifecycle.ts` is large and handles many responsibilities.

## Demo Walkthrough

See [docs/DEMO_WALKTHROUGH.md](docs/DEMO_WALKTHROUGH.md) for safe local demo steps.

## Screenshots

Dashboard:
![Dashboard](docs/screenshots/01-dashboard.png)

Generated plan:
![Generated plan](docs/screenshots/02-plan.png)

Created task:
![Created task](docs/screenshots/03-created.png)

Running or completed task:
![Running or completed task](docs/screenshots/04-running-or-done.png)

Failed step detail:
![Failed step detail](docs/screenshots/05-failed-detail.png)

Approval pending:
![Approval pending](docs/screenshots/07-approval-pending.png)

Approval value edited:
![Approval value edited](docs/screenshots/08-approval-edited.png)

Approval approved:
![Approval approved](docs/screenshots/09-approval-approved.png)

Approval cancelled:
![Approval cancelled](docs/screenshots/11-approval-cancelled.png)