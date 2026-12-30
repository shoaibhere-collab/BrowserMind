import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Loader2,
  ShieldAlert,
  XCircle
} from 'lucide-react'
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'
import { StatusBadge } from './StatusBadge'
import type { PlanStep, TaskRecord, TaskStatus } from '@/lib/api'

export type TimelineEvent = {
  id: string
  timestamp: number
  message: string
  status?: TaskStatus
}

export type ProgressLogProps = {
  task: TaskRecord | null
  steps: PlanStep[]
  events: TimelineEvent[]
  loading?: boolean
  error?: string | null
}

type StepState =
  | 'completed'
  | 'current'
  | 'pending'
  | 'waiting_approval'
  | 'failed'
  | 'cancelled'

function getStepState(task: TaskRecord | null, index: number): StepState {
  if (!task) {
    return 'pending'
  }
  if (task.status === 'done') {
    return 'completed'
  }
  if (index < task.currentStepIndex) {
    return 'completed'
  }
  if (index === task.currentStepIndex) {
    switch (task.status) {
      case 'running':
        return 'current'
      case 'waiting_approval':
        return 'waiting_approval'
      case 'failed':
        return 'failed'
      case 'cancelled':
        return 'cancelled'
      default:
        return 'pending'
    }
  }
  return 'pending'
}

function StepIcon({ state }: { state: StepState }) {
  const iconClass = 'mt-0.5 size-3.5 shrink-0'
  switch (state) {
    case 'completed':
      return <CheckCircle2 className={cn(iconClass, 'text-primary')} />
    case 'current':
      return <Loader2 className={cn(iconClass, 'text-blue-500 motion-safe:animate-spin dark:text-blue-400')} />
    case 'waiting_approval':
      return <ShieldAlert className={cn(iconClass, 'text-amber-500')} />
    case 'failed':
      return <XCircle className={cn(iconClass, 'text-red-500')} />
    case 'cancelled':
      return <AlertCircle className={cn(iconClass, 'text-slate-500 dark:text-slate-400')} />
    default:
      return <Circle className={cn(iconClass, 'text-muted-foreground/60')} />
  }
}

function stepLabel(state: StepState): string {
  switch (state) {
    case 'completed':
      return 'Completed'
    case 'current':
      return 'Current'
    case 'waiting_approval':
      return 'Waiting approval'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    default:
      return 'Pending'
  }
}

function stepStyles(state: StepState): string {
  switch (state) {
    case 'completed':
      return 'border-border bg-background/40'
    case 'current':
      return 'border-primary/40 bg-primary/5'
    case 'waiting_approval':
      return 'border-amber-500/30 bg-amber-500/5'
    case 'failed':
      return 'border-red-500/30 bg-red-500/5'
    case 'cancelled':
      return 'border-border bg-background/30 opacity-80'
    default:
      return 'border-border bg-background/20'
  }
}

function stepLabelStyles(state: StepState): string {
  switch (state) {
    case 'completed':
      return 'text-primary'
    case 'current':
      return 'text-blue-500 dark:text-blue-400'
    case 'waiting_approval':
      return 'text-amber-500'
    case 'failed':
      return 'text-red-500'
    case 'cancelled':
      return 'text-slate-500 dark:text-slate-400'
    default:
      return 'text-muted-foreground'
  }
}

function eventDotClass(status?: TaskStatus): string {
  switch (status) {
    case 'done':
      return 'bg-primary'
    case 'running':
      return 'bg-blue-500'
    case 'waiting_approval':
      return 'bg-amber-500'
    case 'failed':
      return 'bg-red-500'
    case 'cancelled':
      return 'bg-slate-400'
    default:
      return 'bg-primary/60'
  }
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString()
}

function currentStepText(task: TaskRecord | null, steps: PlanStep[]): string {
  if (!task) {
    return 'No task yet.'
  }
  if (task.status === 'idle') {
    return 'Task created. Run it to start.'
  }
  if (task.status === 'done') {
    return 'All planned steps completed.'
  }

  const index = task.currentStepIndex
  const step = index >= 0 && index < steps.length ? steps[index] : null
  if (!step) {
    if (task.status === 'failed') {
      return 'Task failed before a step started.'
    }
    if (task.status === 'cancelled') {
      return 'Task cancelled before a step started.'
    }
    return 'No active step.'
  }

  const action = String(step.action ?? 'step')
  if (task.status === 'waiting_approval') {
    return `Waiting for approval on step ${index + 1}: ${action}.`
  }
  if (task.status === 'failed') {
    return `Failed at step ${index + 1}: ${action}.`
  }
  if (task.status === 'cancelled') {
    return `Cancelled at step ${index + 1}: ${action}.`
  }
  return `Current step ${index + 1}: ${action}.`
}

export function ProgressLog({ task, steps, events, loading = false, error = null }: ProgressLogProps) {
  const hasContent = Boolean(task || steps.length > 0 || events.length > 0)
  const displayError = error ?? task?.error ?? null

  if (loading && !hasContent) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-background/40 p-3 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 motion-safe:animate-spin" />
        Loading execution progress...
      </div>
    )
  }

  if (displayError && !hasContent) {
    return (
      <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
        {displayError}
      </p>
    )
  }

  if (!hasContent) {
    return (
      <p className="text-xs text-muted-foreground">
        No execution yet. Generate a plan and create a task to see progress.
      </p>
    )
  }

  const totalSteps = steps.length
  const completedSteps = task
    ? task.status === 'done'
      ? totalSteps
      : Math.max(0, Math.min(task.currentStepIndex, totalSteps))
    : 0
  const lastEvent = events.length > 0 ? events[events.length - 1] : null

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 className="size-3 motion-safe:animate-spin" />
          Updating progress...
        </div>
      ) : null}

      {displayError ? (
        <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
          {displayError}
        </p>
      ) : null}

      <div>
        <div className="flex items-center justify-between gap-2">
          <StatusBadge status={task?.status ?? 'idle'} />
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {completedSteps}/{totalSteps} completed
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{currentStepText(task, steps)}</p>
      </div>

      {steps.length > 0 ? (
        <div>
          <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Steps</p>
          <ol className="space-y-2">
            {steps.map((step, index) => {
              const state = getStepState(task, index)
              return (
                <motion.li
                  key={index}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: 'easeOut', delay: index * 0.025 }}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors duration-150',
                    stepStyles(state)
                  )}
                >
                  <StepIcon state={state} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-xs font-medium">
                        <span className="text-muted-foreground">Step {index + 1}</span> · {String(step.action ?? 'step')}
                      </p>
                      <span className={cn('shrink-0 text-[10px] font-medium', stepLabelStyles(state))}>
                        {stepLabel(state)}
                      </span>
                    </div>
                    {step.target ? (
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{String(step.target)}</p>
                    ) : null}
                  </div>
                </motion.li>
              )
            })}
          </ol>
        </div>
      ) : task ? (
        <p className="text-xs text-muted-foreground">No steps in this task.</p>
      ) : null}

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Activity</p>
          {lastEvent ? (
            <span className="text-[10px] tabular-nums text-muted-foreground">
              Last update {formatTime(lastEvent.timestamp)}
            </span>
          ) : null}
        </div>
        {events.length === 0 ? (
          <p className="text-xs text-muted-foreground">No activity yet.</p>
        ) : (
          <ol className="relative ml-1 space-y-2.5 border-l border-border pl-3.5">
            {events.map((event) => (
              <motion.li
                key={event.id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="relative text-xs text-foreground/85"
              >
                <span
                  className={cn(
                    'absolute -left-[18px] top-1 size-1.5 rounded-full',
                    eventDotClass(event.status)
                  )}
                />
                <div className="flex items-start justify-between gap-2">
                  <span>{event.message}</span>
                  <time
                    dateTime={new Date(event.timestamp).toISOString()}
                    className="shrink-0 text-[10px] tabular-nums text-muted-foreground"
                  >
                    {formatTime(event.timestamp)}
                  </time>
                </div>
              </motion.li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}