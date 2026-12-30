import { useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from './ui/alert'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Separator } from './ui/separator'
import { motion } from 'motion/react'

export type ApprovalRequest = {
  id: string
  stepIndex?: number
  action: string
  target: string
  value?: string
  risk: 'low' | 'medium' | 'high'
  requiresApproval: boolean
}

export function ApprovalPanel({
  requests,
  loading = false,
  error = null,
  integrationAvailable = false,
  onApprove,
  onReject
}: {
  requests: ApprovalRequest[]
  loading?: boolean
  error?: string | null
  integrationAvailable?: boolean
  onApprove?: (id: string, value?: string) => void
  onReject?: (id: string) => void
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [submittingId, setSubmittingId] = useState<string | null>(null)
  const [editedValues, setEditedValues] = useState<Record<string, string>>({})

  const approvalRequests = requests.filter((request) => request.requiresApproval)

  async function handleApprove(id: string) {
    if (!integrationAvailable || !onApprove) {
      return
    }
    setSubmittingId(id)
    try {
      await onApprove?.(id, editedValues[id])
    } finally {
      setSubmittingId(null)
      setConfirmingId(null)
    }
  }

  async function handleReject(id: string) {
    if (!integrationAvailable || !onReject) {
      return
    }
    setSubmittingId(id)
    try {
      await onReject(id)
    } finally {
      setSubmittingId(null)
      setConfirmingId(null)
    }
  }

  return (
    <Card>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Approval review</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Review exact actions before any risky step runs.
          </p>
        </div>
        <Badge variant={approvalRequests.length > 0 ? 'outline' : 'secondary'}>
          {approvalRequests.length} pending
        </Badge>
      </div>

      {!integrationAvailable ? (
        <Alert className="mb-3 border-border bg-background/40 p-3">
          <AlertTitle className="text-xs">Integration gap</AlertTitle>
          <AlertDescription className="text-xs">
            Approval actions are not connected to a backend endpoint yet. Review the proposed actions here; controls stay disabled until that support is added.
          </AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <p role="alert" className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
          {error}
        </p>
      ) : null}

      {approvalRequests.length === 0 ? (
        <p className="text-xs text-muted-foreground">No pending approval requests.</p>
      ) : (
        <div className="space-y-3">
          {approvalRequests.map((request, index) => {
            const isSubmitting = submittingId === request.id
            const isConfirming = confirmingId === request.id
            const disabled = loading || isSubmitting || !integrationAvailable

            return (
              <motion.div
                key={request.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: 'easeOut', delay: index * 0.03 }}
                className="rounded-lg border border-border bg-background/40 p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {request.stepIndex !== undefined ? (
                    <span className="text-[11px] font-medium text-muted-foreground">Step {request.stepIndex + 1}</span>
                  ) : null}
                  <span className="font-medium">{request.action}</span>
                  <Badge variant={request.risk === 'high' ? 'destructive' : request.risk === 'medium' ? 'outline' : 'secondary'}>
                    {request.risk} risk
                  </Badge>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground/80">Target:</span> {request.target}
                </p>
                {request.value !== undefined ? (
                  <label className="mt-2 block text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">Value:</span>
                    <input
                      type="text"
                      className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                      value={editedValues[request.id] ?? request.value}
                      onChange={(event) =>
                        setEditedValues((current) => ({
                          ...current,
                          [request.id]: event.target.value
                        }))
                      }
                      disabled={disabled}
                    />
                  </label>
                ) : null}
                <Separator className="my-3" />
                <p className="mb-3 text-[11px] text-muted-foreground">
                  Review the exact action and target before deciding. Rejection stops the task.
                </p>
                {isConfirming ? (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" disabled={disabled} onClick={() => void handleApprove(request.id)}>
                      {isSubmitting ? 'Approving...' : 'Confirm approve'}
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setConfirmingId(null)} disabled={isSubmitting}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" disabled={disabled} onClick={() => setConfirmingId(request.id)}>
                      Approve
                    </Button>
                    <Button type="button" variant="outline" disabled={disabled} onClick={() => void handleReject(request.id)}>
                      {isSubmitting ? 'Rejecting...' : 'Reject'}
                    </Button>
                  </div>
                )}
              </motion.div>
            )
          })}
        </div>
      )}
    </Card>
  )
}