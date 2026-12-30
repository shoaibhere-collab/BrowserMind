# BrowserMind Demo Walkthrough

Use only safe local data URLs. Do not use real accounts or private sites.

## Start
1. Build: `npm run build`.
2. Start: `npm start`.
3. Open `http://localhost:3000`.
4. Register or log in with a test account.

## Normal Task
1. Create a task with steps:
   - `navigate` to `data:text/html,<h1>Hello</h1>`
   - `read` target `h1`
   - `screenshot` target ``
2. Run the task.
3. Check progress and the execution timeline.
4. Confirm final result is `completed`.

## Approval Flow
1. Create a task with one `type` step and `requiresApproval: true`.
2. Run it. Confirm it pauses at `waiting_approval`.
3. Edit the approval value and approve. Confirm execution uses the edited value.
4. Repeat with a second task and cancel approval. Confirm the action does not run.

## Failed Step Screenshot
1. Create a task:
   - `navigate` to `data:text/html,<h1>Hello</h1>`
   - `click` target `#missing`
2. Run it. Confirm status is `failed`.
3. Retrieve the screenshot artifact for the failed step.

## Replanning And Limits
1. Create a task with a failing first step and `maxReplans: 1`.
2. Run it. Confirm one replan occurs.
3. Confirm disallowed actions, missing approval, over-limit plans, or unsafe URLs fail.
4. Confirm `maxActions` stops execution after the configured count.

## Error States
1. Run a task with an invalid step. Confirm `failed` status and an error message.
2. Open a missing task. Confirm `404`.
3. Submit invalid input. Confirm `400`.
