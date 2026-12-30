import { motion } from 'motion/react'
import type { PlanStep, TaskRecord } from '@/lib/api'
import { apiUrl } from '@/lib/api'
import { StatusBadge } from './StatusBadge'

function formatTimestamp(value: number | null): string {
  if (typeof value !== 'number') {
    return '—'
  }
  return new Date(value).toLocaleString()
}

function formatDuration(startedAt: number | null, finishedAt: number | null): string {
  if (typeof startedAt !== 'number') {
    return '—'
  }
  const end = typeof finishedAt === 'number' ? finishedAt : Date.now()
  const seconds = Math.max(0, (end - startedAt) / 1000)
  return `${seconds.toFixed(1)}s`
}

function resultValue(result: unknown, key: string): string | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return null
  }
  const value = (result as Record<string, unknown>)[key]
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return null
}

function resultStatus(task: TaskRecord, index: number, hasResult: boolean, result: unknown): string {
  if (hasResult) {
    if (result && typeof result === 'object' && !Array.isArray(result) && (result as { ok?: unknown }).ok === false) {
      return 'Failed'
    }
    return 'Completed'
  }
  if (task.status === 'failed' && task.currentStepIndex === index) {
    return 'Failed'
  }
  if (task.status === 'cancelled' && task.currentStepIndex === index) {
    return 'Cancelled'
  }
  return 'Pending'
}

function resultStatusClass(status: string): string {
  if (status === 'Completed') {
    return 'text-primary'
  }
  if (status === 'Failed') {
    return 'text-red-500'
  }
  if (status === 'Cancelled') {
    return 'text-slate-500 dark:text-slate-400'
  }
  return 'text-muted-foreground'
}

export function ResultSummary({ task }: { task: TaskRecord | null }) {
  if (!task) {
    return null
  }

  const steps: PlanStep[] = Array.isArray(task.steps) ? task.steps : []
  const results = Array.isArray(task.results) ? task.results : []
  const hasSteps = steps.length > 0

  return (
    <motion.section
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      className="rounded-xl border border-border bg-card p-4 text-card-foreground"
    >
      <h3 className="text-sm font-semibold">Result summary</h3>

      <div className="mt-3 rounded-lg border border-border bg-background/40 p-3">
        <p className="text-[11px] text-muted-foreground">Original task</p>
        <p className="mt-1 text-sm font-medium">{task.task}</p>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <p className="text-[11px] text-muted-foreground">Status</p>
          <div className="mt-1">
            <StatusBadge status={task.status} />
          </div>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Actions</p>
          <p className="mt-1 text-xs font-medium tabular-nums">
            {task.actionCount} of {Math.max(steps.length, results.length || task.actionCount)}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Duration</p>
          <p className="mt-1 text-xs font-medium tabular-nums">
            {formatDuration(task.startedAt, task.finishedAt)}
          </p>
        </div>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-background/40 p-3">
          <p className="text-[11px] text-muted-foreground">Started</p>
          <p className="mt-1 text-xs font-medium">{formatTimestamp(task.startedAt)}</p>
        </div>
        <div className="rounded-lg border border-border bg-background/40 p-3">
          <p className="text-[11px] text-muted-foreground">Completed</p>
          <p className="mt-1 text-xs font-medium">{formatTimestamp(task.finishedAt)}</p>
        </div>
      </div>

      {task.error ? (
        <p role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
          {task.error}
        </p>
      ) : null}

      {!task.error && task.status === 'done' ? (
        <p className="mt-3 text-xs text-primary">Task completed.</p>
      ) : null}

      {hasSteps ? (
        <div className="mt-4">
          <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Planned vs executed
          </p>
          <ol className="space-y-2">
            {steps.map((step, index) => {
              const result = results[index]
              const hasResult = index < results.length
              const status = resultStatus(task, index, hasResult, result)
              const title = resultValue(result, 'title')
              const url = resultValue(result, 'url')
              const text = resultValue(result, 'text')
              const screenshotPath = resultValue(result, 'screenshotPath')
              const actionError = resultValue(result, 'error')

              return (
                <li
                  key={index}
                  className="rounded-lg border border-border bg-background/40 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium">
                      Step {index + 1} · {String(step.action ?? 'step')}
                    </p>
                    <span className={`text-[10px] font-medium ${resultStatusClass(status)}`}>
                      {status}
                    </span>
                  </div>
                  {step.target ? (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Target: {String(step.target)}
                    </p>
                  ) : null}
                  {title ? (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Title: {title}
                    </p>
                  ) : null}
                  {url ? (
                    <p className="mt-1 break-all text-[11px] text-muted-foreground">
                      URL:{' '}
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary underline underline-offset-2"
                      >
                        {url}
                      </a>
                    </p>
                  ) : null}
                  {text && text !== title && text !== url ? (
                    <p className="mt-1 break-words text-[11px] text-muted-foreground">
                      Data: {text}
                    </p>
                  ) : null}
                  {screenshotPath ? (
                    <div className="mt-2 space-y-1">
                      <p className="break-all text-[11px] text-muted-foreground">
                        Screenshot:{' '}
                        {/^https?:\/\//.test(screenshotPath) ? (
                          <a href={screenshotPath} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
                            {screenshotPath}
                          </a>
                        ) : (
                          screenshotPath
                        )}
                      </p>
                      {(() => {
                        const screenshotUrl =
                          resultValue(result, 'screenshotUrl') ||
                          (result && typeof result === 'object' && !Array.isArray(result) && typeof (result as { screenshotArtifactId?: unknown }).screenshotArtifactId === 'string'
                            ? apiUrl(`/api/tasks/${encodeURIComponent(task.taskId)}/artifacts/${encodeURIComponent((result as { screenshotArtifactId: string }).screenshotArtifactId)}/download`)
                            : null)
                        return screenshotUrl ? (
                          <img
                            src={screenshotUrl}
                            alt="Screenshot"
                            className="max-h-40 rounded-md border border-border object-contain"
                          />
                        ) : null
                      })()}
                    </div>
                  ) : null}
                  {actionError ? (
                    <p className="mt-1 text-[11px] text-red-500">Error: {actionError}</p>
                  ) : null}
                  {hasResult && result && typeof result === 'object' && !Array.isArray(result) ? (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-[10px] text-muted-foreground">
                        Raw result
                      </summary>
                      <pre className="mt-1 overflow-auto rounded bg-background/60 p-2 text-[10px] text-muted-foreground">
                        {JSON.stringify(result, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </li>
              )
            })}
          </ol>
        </div>
      ) : results.length > 0 ? (
        <div className="mt-4">
          <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Execution results
          </p>
          <pre className="overflow-auto rounded-lg border border-border bg-background/40 p-3 text-xs text-muted-foreground">
            {JSON.stringify(results, null, 2)}
          </pre>
        </div>
      ) : null}
    </motion.section>
  )
}
