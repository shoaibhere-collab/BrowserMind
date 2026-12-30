import { CheckCircle2, ShieldAlert } from 'lucide-react'
import { motion } from 'motion/react'
import { Badge } from './ui/badge'
import { getPlanStepRisk, type PlanStep } from '@/lib/api'

export function PlanList({ steps }: { steps: PlanStep[] }) {
  if (steps.length === 0) {
    return <p className="text-xs text-muted-foreground">No plan yet. Enter a task in the Task composer above and click Generate plan.</p>
  }

  return (
    <ol className="space-y-2">
      {steps.map((step, index) => {
        const risk = getPlanStepRisk(step)
        return (
          <motion.li
            key={index}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut', delay: index * 0.025 }}
            className="rounded-lg border border-border bg-background/40 p-3"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="flex size-5 items-center justify-center rounded-md bg-primary/15 text-[10px] font-semibold text-primary">
                {index + 1}
              </span>
              <span className="text-xs font-medium">{String(step.action ?? 'step')}</span>
              <Badge variant={risk === 'high' ? 'destructive' : risk === 'medium' ? 'outline' : 'secondary'}>
                {risk} risk
              </Badge>
              {step.requiresApproval ? (
                <Badge variant="outline" className="gap-1">
                  <ShieldAlert className="size-3" />
                  approval
                </Badge>
              ) : (
                <Badge variant="secondary" className="gap-1">
                  <CheckCircle2 className="size-3" />
                  no approval
                </Badge>
              )}
            </div>
            {step.target ? (
              <p className="mt-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground/80">Target:</span> {String(step.target)}
              </p>
            ) : null}
            {step.value ? (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground/80">Value:</span> {String(step.value)}
              </p>
            ) : null}
          </motion.li>
        )
      })}
    </ol>
  )
}