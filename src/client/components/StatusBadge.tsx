import { cn } from '@/lib/utils'

const styles: Record<string, string> = {
  idle: 'bg-muted text-muted-foreground',
  running: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  waiting_approval: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  done: 'bg-primary/10 text-primary',
  failed: 'bg-red-500/10 text-red-600 dark:text-red-400',
  cancelled: 'bg-slate-500/10 text-slate-600 dark:text-slate-400'
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium capitalize',
        styles[status] ?? styles.idle
      )}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {status.replace('_', ' ')}
    </span>
  )
}