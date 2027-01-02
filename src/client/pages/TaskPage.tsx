import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Send, Play, Square, FileText, ArrowUpRight } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { StatusBadge } from '../components/StatusBadge'
import { PlanList } from '../components/PlanList'
import { ProgressLog, type TimelineEvent } from '../components/ProgressLog'
import { ResultSummary } from '../components/ResultSummary'
import { ApprovalPanel } from '../components/ApprovalPanel'
import {
  applyTaskStreamEvent,
  subscribeToTaskEvents
} from '../lib/taskEvents'
import {
  generatePlan,
  approveConsent,
  ConsentRequiredError,
  type ConsentPreviewEntry,
  createTask,
  getTask,
  runTask,
  cancelTask,
  approveTaskStep,
  rejectTaskStep,
  createTaskStreamTicket,
  type PlanStep,
  type TaskRecord,
  type TaskStatus,
  getApiBaseUrl
} from '../lib/api'

function StatCard({ label, value, hint }: { label: string; value: string | number; hint: string }) {
  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <span className="size-1.5 rounded-full bg-primary/70" />
      </div>
      <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
    </Card>
  )
}

export function TaskPage() {
  const [taskText, setTaskText] = useState('')
  const [steps, setSteps] = useState<PlanStep[]>([])
  const [planModel, setPlanModel] = useState<string | null>(null)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [task, setTask] = useState<TaskRecord | null>(null)
  const [events, setEvents] = useState<TimelineEvent[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [streamConnected, setStreamConnected] = useState(false)
  const [consentPreview, setConsentPreview] = useState<ConsentPreviewEntry[] | null>(null)
  const [consentTask, setConsentTask] = useState('')
  const [consentBusy, setConsentBusy] = useState(false)
  const eventSequence = useRef(0)

  function addLog(message: string, status?: TaskStatus) {
    const id = `${Date.now()}-${eventSequence.current}`
    eventSequence.current += 1
    setEvents((current) => [...current, { id, timestamp: Date.now(), message, status }])
  }

  useEffect(() => {
    if (!taskId) {
      setStreamConnected(false)
      return
    }

    setStreamConnected(false)
    const stop = subscribeToTaskEvents(
      taskId,
      {
        onEvent(event) {
        setTask((current) =>
          applyTaskStreamEvent(current, event, {
            taskId,
            task: taskText.trim()
          })
        )
        if (event.type === 'status') {
          addLog(`Live status: ${event.status}.`, event.status)
        } else if (event.type === 'step' && event.step) {
          addLog(
            `Step ${event.step.index + 1} ${event.step.status}: ${event.step.action} ${event.step.target}.`.trim(),
            event.status
          )
        } else if (event.type === 'approval_required' && event.approval) {
          addLog(
            `Approval required for step ${event.approval.stepIndex + 1}: ${event.approval.action} ${event.approval.target}.`,
            event.status
          )
        } else if (event.type === 'error' && event.error) {
          addLog(`Live error: ${event.error}`, event.status)
        }
      },
        onState(state) {
          setStreamConnected(state === 'open')
          setStreamConnected(state === 'open')
          setStreamConnected(state === 'open')
        }
      },
      {
        getTicket: async () => (await createTaskStreamTicket(taskId)).ticket,
        location: (() => {
          const base = getApiBaseUrl()
          if (!base) {
            return undefined
          }
          try {
            const parsed = new URL(base)
            return { protocol: parsed.protocol, host: parsed.host }
          } catch {
            return undefined
          }
        })()
      }
    )

    return stop
  }, [taskId])

  useEffect(() => {
    if (!taskId || streamConnected) {
      return
    }

    let cancelled = false
    async function pollTask() {
      try {
        const current = await getTask(taskId as string)
        if (cancelled) {
          return
        }
        setTask((previous) => {
          if (!previous) {
            return current
          }
          const terminal = (status: TaskStatus) =>
            status === 'done' || status === 'failed' || status === 'cancelled'
          if (terminal(previous.status) && !terminal(current.status)) {
            return previous
          }
          if (
            !terminal(current.status) &&
            current.currentStepIndex < previous.currentStepIndex
          ) {
            return previous
          }
          if (current.actionCount < previous.actionCount) {
            return previous
          }
          return current
        })
      } catch {
        // Keep the last known state while the stream reconnects.
      }
    }

    const timer = setInterval(() => {
      void pollTask()
    }, 2000)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [taskId, streamConnected])

  async function handlePlan() {
    if (taskText.trim().length === 0) {
      setError('Task must not be empty.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      addLog('Generating plan...')
      const result = await generatePlan(taskText.trim())
      setSteps(result.steps)
      setPlanModel(result.model ?? null)
      addLog(`Plan ready: ${result.steps.length} steps.`)
      setConsentPreview(null)
    } catch (caught) {
      if (caught instanceof ConsentRequiredError) {
        setConsentTask(taskText.trim())
        setConsentPreview(caught.preview)
        addLog('Data sharing consent required before planning.', 'failed')
        return
      }
      const message = caught instanceof Error ? caught.message : 'Plan failed.'
      setError(message)
      addLog(`Plan failed: ${message}`, 'failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleApproveConsent() {
    if (!consentTask) {
      return
    }
    setConsentBusy(true)
    setError(null)
    try {
      const consent = await approveConsent(consentTask)
      const result = await generatePlan(consentTask, consent.consentId)
      setSteps(result.steps)
      setPlanModel(result.model ?? null)
      setConsentPreview(null)
      addLog(`Plan ready: ${result.steps.length} steps.`)

      addLog('Creating task...', 'running')
      const created = await createTask(consentTask, result.steps)
      setTaskId(created.taskId)
      setTask({
        taskId: created.taskId,
        task: consentTask,
        status: created.status,
        currentStepIndex: -1,
        actionCount: 0,
        error: null,
        pendingApproval: null,
        startedAt: null,
        finishedAt: null,
        results: []
      })
      addLog(`Task created: ${created.taskId}.`, created.status)

      addLog('Running task...', 'running')
      const runResult = await runTask(created.taskId, result.steps)
      setTask(runResult)
      if (runResult.status === 'waiting_approval') {
        addLog(`Waiting for approval on step ${runResult.currentStepIndex + 1}.`, 'waiting_approval')
      } else {
        addLog(`Task finished: ${runResult.status}.`, runResult.status)
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Consent approval failed.'
      setError(message)
      addLog(`Consent approval failed: ${message}`, 'failed')
    } finally {
      setConsentBusy(false)
    }
  }

  function handleRejectConsent() {
    setConsentPreview(null)
    addLog('Data sharing rejected.', 'failed')
  }

  async function handleCreate() {
    if (taskText.trim().length === 0) {
      setError('Task must not be empty.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      addLog('Creating task...')
      const created = await createTask(taskText.trim(), steps)
      setTaskId(created.taskId)
      setTask({
        taskId: created.taskId,
        task: taskText.trim(),
        status: created.status,
        currentStepIndex: -1,
        actionCount: 0,
        error: null,
        pendingApproval: null,
        startedAt: null,
        finishedAt: null,
        results: []
      })
      addLog(`Task created: ${created.taskId}.`, created.status)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Task creation failed.'
      setError(message)
      addLog(`Task creation failed: ${message}`)
    } finally {
      setBusy(false)
    }
  }

  async function handleRun() {
    if (!taskId) {
      setError('Create a task first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      addLog('Running task...', 'running')
      const result = await runTask(taskId, steps)
      setTask(result)
      if (result.status === 'waiting_approval') {
        addLog(`Waiting for approval on step ${result.currentStepIndex + 1}.`, 'waiting_approval')
      } else {
        addLog(`Task finished: ${result.status}.`, result.status)
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Task run failed.'
      setError(message)
      addLog(`Task run failed: ${message}`, 'failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel() {
    if (!taskId) {
      return
    }
    try {
      const status = await cancelTask(taskId)
      const updated = await getTask(taskId)
      setTask(updated)
      addLog('Cancellation requested.', status)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Cancel failed.'
      setError(message)
    }
  }

  async function waitForTaskAfterDecision(id: string) {
    for (let attempt = 0; attempt < 2400; attempt += 1) {
      const current = await getTask(id)
      setTask(current)

      if (current.status === 'waiting_approval' && current.pendingApproval) {
        addLog(`Waiting for approval on step ${current.currentStepIndex + 1}.`, 'waiting_approval')
        return
      }

      if (current.status !== 'running' && current.status !== 'waiting_approval') {
        addLog(`Task finished: ${current.status}.`, current.status)
        return
      }

      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    setError('Task is still running. Open task details for its current state.')
  }

  async function handleApprovalDecision(approvalId: string, decision: 'approve' | 'reject', value?: string) {
    if (!taskId || !task?.pendingApproval) {
      setError('No pending approval to review.')
      return
    }
    const pending = task.pendingApproval
    if (pending.approvalId !== approvalId) {
      setError('This approval request is stale. Refresh the task.')
      return
    }

    setApprovalBusy(true)
    setError(null)
    try {
      const identity = {
        stepIndex: pending.stepIndex,
        action: pending.action,
        target: pending.target
      }
      if (decision === 'approve') {
        await approveTaskStep(taskId, approvalId, identity, value)
        addLog(`Approved step ${pending.stepIndex + 1}: ${pending.action}.`, 'running')
      } else {
        await rejectTaskStep(taskId, approvalId, identity)
        addLog(`Rejected step ${pending.stepIndex + 1}: ${pending.action}.`, 'failed')
      }
      setTask((current) => (current ? { ...current, pendingApproval: null } : current))
      await waitForTaskAfterDecision(taskId)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Approval request failed.'
      setError(message)
      addLog(`Approval request failed: ${message}`, 'failed')
    } finally {
      setApprovalBusy(false)
    }
  }

  const pendingApproval = task?.pendingApproval ?? null
  const approvalRequests = pendingApproval
    ? [
        {
          id: pendingApproval.approvalId,
          stepIndex: pendingApproval.stepIndex,
          action: pendingApproval.action,
          target: pendingApproval.target,
          value: pendingApproval.value || undefined,
          risk: pendingApproval.riskLevel,
          requiresApproval: true
        }
      ]
    : []
  const approvalCount = steps.filter((step) => step.requiresApproval === true).length

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Plan steps"
          value={steps.length > 0 ? steps.length : '—'}
          hint={planModel ? `Model: ${planModel}` : 'No generated plan'}
        />
        <StatCard
          label="Approval needed"
          value={approvalCount > 0 ? approvalCount : '—'}
          hint={steps.length > 0 ? 'Review required steps' : 'Generate a plan first'}
        />
        <StatCard
          label="Actions run"
          value={task ? task.actionCount : '—'}
          hint={task ? `Step ${task.currentStepIndex + 1}` : 'No task yet'}
        />
      </div>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Task composer</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">Enter a natural-language browser task.</p>
          </div>
          <span className="rounded-lg border border-border px-2 py-1 text-[10px] text-muted-foreground">
            Ctrl + Enter to plan
          </span>
        </div>

        <label className="mt-3 block text-xs font-medium text-muted-foreground" htmlFor="task">
          Task description
        </label>
        <textarea
          id="task"
          value={taskText}
          onChange={(event) => setTaskText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void handlePlan()
            }
          }}
          className="mt-1.5 min-h-28 w-full resize-y rounded-lg border border-border bg-background/60 p-3 text-sm outline-none transition-[border-color,box-shadow] duration-150 ease-out placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/15"
          placeholder="Open example.com and report the title"
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby="task-help"
        />
        <p id="task-help" className="mt-1.5 text-[11px] text-muted-foreground">
          Generate a plan to inspect every step. Then create and run the task, or approve data sharing consent to run automatically.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button type="button" onClick={handlePlan} disabled={busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            Generate plan
          </Button>
          <Button type="button" variant="secondary" onClick={handleCreate} disabled={busy}>
            <FileText className="size-3.5" />
            Create task
          </Button>
          <Button type="button" variant="outline" onClick={handleRun} disabled={busy || !taskId}>
            <Play className="size-3.5" />
            Run task
          </Button>
          <Button type="button" variant="outline" onClick={handleCancel} disabled={!taskId}>
            <Square className="size-3.5" />
            Cancel
          </Button>
          {taskId ? (
            <Link
              to={`/tasks/${taskId}`}
              className="ml-auto inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-medium text-primary transition-colors duration-150 hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              View details
              <ArrowUpRight className="size-3.5" />
            </Link>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
            {error}
          </p>
        ) : null}
        {/rate limit|429/i.test(error ?? '') ? (
          <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-600">
            Browser service is rate-limited. Wait a moment, then retry the task.
          </p>
        ) : null}
      </Card>

      {consentPreview ? (
        <Card>
          <h3 className="text-sm font-semibold">Data sharing consent</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Review the data before it is sent to Gemini.
          </p>
          <div className="mt-3 space-y-2">
            {consentPreview.map((entry) => (
              <div key={`${entry.source}-${entry.label}`} className="rounded-lg border border-border bg-background/40 p-3 text-xs">
                <p className="font-medium">
                  {entry.label} ({entry.characters} characters)
                </p>
                <pre className="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">
                  {entry.content}
                </pre>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" onClick={handleApproveConsent} disabled={consentBusy}>
              {consentBusy ? 'Approving...' : 'Approve'}
            </Button>
            <Button type="button" variant="outline" onClick={handleRejectConsent} disabled={consentBusy}>
              Reject
            </Button>
          </div>
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Plan</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">Steps returned by the planning API.</p>
            </div>
            {planModel ? <span className="text-[11px] text-muted-foreground">{planModel}</span> : null}
          </div>
          {busy && steps.length === 0 ? (
            <p className="text-xs text-muted-foreground">Generating plan...</p>
          ) : (
            <PlanList steps={steps} />
          )}
        </Card>

        <Card>
          <h3 className="text-sm font-semibold">Task status</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Current execution state.</p>
          {task ? (
            <div className="mt-3 space-y-3 text-xs">
              <StatusBadge status={task.status} />
              <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
                <p className="text-muted-foreground">
                  Task ID: <span className="font-medium text-foreground">{task.taskId}</span>
                </p>
                <p className="text-muted-foreground">
                  Current step: <span className="font-medium tabular-nums text-foreground">{task.currentStepIndex + 1}</span>
                </p>
                <p className="text-muted-foreground">
                  Actions: <span className="font-medium tabular-nums text-foreground">{task.actionCount}</span>
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-muted-foreground">No task yet. Create a task to see its status.</p>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <ApprovalPanel
            requests={approvalRequests}
            loading={busy || approvalBusy}
            error={error}
            integrationAvailable={Boolean(taskId)}
            onApprove={(approvalId, value) => handleApprovalDecision(approvalId, 'approve', value)}
            onReject={(approvalId) => handleApprovalDecision(approvalId, 'reject')}
          />
        </div>
        <Card>
          <h3 className="text-sm font-semibold">Execution progress</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Steps, current state and activity for this task.</p>
          <div className="mt-3 max-h-80 overflow-auto pr-1">
            <ProgressLog task={task} steps={steps} events={events} loading={busy} error={error} />
          </div>
        </Card>
      </div>

      <ResultSummary task={task} />
    </div>
  )
}