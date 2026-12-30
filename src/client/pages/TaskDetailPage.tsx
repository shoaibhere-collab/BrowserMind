import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { RefreshCw, ArrowLeft } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { StatusBadge } from '../components/StatusBadge'
import { ResultSummary } from '../components/ResultSummary'
import { ArtifactsPanel } from '../components/ArtifactsPanel'
import { getTask, type TaskRecord } from '../lib/api'

export function TaskDetailPage() {
  const { id } = useParams()
  const [task, setTask] = useState<TaskRecord | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function load() {
    if (!id) {
      return
    }
    setLoading(true)
    setError(null)
    try {
      setTask(await getTask(id))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Failed to load task.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [id])

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-4">
      <Card>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Task information</h3>
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <ArrowLeft className="size-3.5" />
              Back to task
            </Link>
            <Button type="button" variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="size-3.5" />
              Refresh
            </Button>
          </div>
        </div>
        {loading ? <p className="text-xs text-muted-foreground">Loading...</p> : null}
        {error ? <p className="text-xs text-red-500">{error}</p> : null}
        <AnimatePresence mode="wait">
          {task ? (
            <motion.div
              key={task.taskId}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="space-y-3 text-xs"
            >
              <StatusBadge status={task.status} />
              <div className="grid gap-3 rounded-lg border border-border bg-background/40 p-3 sm:grid-cols-2">
                <div>
                  <p className="text-[11px] text-muted-foreground">Task ID</p>
                  <p className="mt-1 font-medium">{task.taskId}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Task</p>
                  <p className="mt-1 font-medium">{task.task}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Current step</p>
                  <p className="mt-1 font-medium tabular-nums">{task.currentStepIndex + 1}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Actions</p>
                  <p className="mt-1 font-medium tabular-nums">{task.actionCount}</p>
                </div>
              </div>
              {task.error ? <p className="text-red-500">{task.error}</p> : null}

              <div className="mt-4">
                <ResultSummary task={task} />
              </div>

              <div className="mt-4">
                <ArtifactsPanel taskId={task.taskId} artifacts={Array.isArray(task.artifacts) ? task.artifacts : []} />
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </Card>
    </motion.div>
  )
}