# BrowserMind

BrowserMind is a web app that runs browser tasks from a step-by-step plan. A user writes a task, reviews the generated plan, approves risky actions, and follows progress, logs, and results in the browser.

## Project Overview

BrowserMind keeps the human in control. The plan is visible before execution. Risky actions pause for approval. Failed steps capture screenshots. The backend checks task limits and approval rules.

## Key Features

- Plan generation with validation and limits.
- Execution of browser actions such as navigate, read, click, type, and screenshot.
- Approval review for risky actions, with value editing and cancellation.
- Progress, timeline, result summary, and artifact views.
- Failed-step screenshot capture.
- Replanning support with a configurable limit.
- Local JSON storage by default, with PostgreSQL and S3-compatible options.
- Theme toggle and responsive layout.

## Architecture

```text
Browser (React + Vite)
  -> Express API
  -> Task lifecycle, planner, executor, approval gate
  -> Browser automation and artifact storage
  -> JSON or PostgreSQL storage
```

- `src/client`: React pages, components, and API client.
- `src/server/routes`: HTTP and realtime task endpoints.
- `src/server/services`: planning, validation, execution, storage, and consent.
- `src/server/middleware`: error and not-found handling.

## How It Works

1. The user enters a task.
2. BrowserMind generates a validated plan.
3. The user reviews and runs the plan.
4. Risky steps pause for approval.
5. The browser executor runs each step.
6. Progress, logs, screenshots, and results are shown.

## Tech Stack

- Frontend: React 19, Vite, Tailwind CSS, Motion.
- Backend: Node.js, Express, TypeScript, tsx.
- Browser automation: Playwright.
- Storage: local JSON, PostgreSQL, S3-compatible providers.
- Tests: Vitest.

## Setup

```bash
npm install
cp .env.example .env
```

On Windows, use `copy .env.example .env`.

## Environment Variables

See `.env.example`. Key values:

- `PORT`: backend port. Default `3000`.
- `NODE_ENV`: `development` or `production`.
- `AUTH_TOKEN`: optional local API protection.
- `STORAGE_PROVIDER`: `local` by default.
- `DB_PROVIDER`: `json` for local development, `postgres` for production.
- `DATABASE_URL`: PostgreSQL connection string.
- `STORAGE_LOCAL_DIR`: local artifact directory.

Cloud AI settings are listed but not implemented in this phase.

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

1. A task step can require approval.
2. Execution pauses at `waiting_approval`.
3. The approval panel shows the action, target, risk, and value.
4. A user can edit the value before approving.
5. Approval continues execution with the edited value.
6. Rejection stops the task.

## Security Boundaries

- Webpage content is treated as untrusted data.
- Prompt context is JSON-stringified, not delimiter-escaped.
- Backend logic enforces gates, limits, and approval rules.
- Risky actions require explicit approval.
- Rejection stops execution.

## Limitations

- Live PostgreSQL storage is not verified in this environment.
- Cloud AI integration is not implemented.
- Approval UI was verified with controlled test data.
- Replanning depends on validated AI output.

## Demo Walkthrough

See `docs/DEMO_WALKTHROUGH.md` for safe local demo steps.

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