import { Link, useLocation } from 'react-router-dom'
import { LayoutDashboard, Settings, X, Moon, Sun, Boxes } from 'lucide-react'
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'

const sections = [
  {
    label: 'Platform',
    items: [{ name: 'Task', to: '/', icon: LayoutDashboard }]
  },
  {
    label: 'System',
    items: [{ name: 'Settings', to: '/settings', icon: Settings }]
  }
]

export function Sidebar({
  open,
  onClose,
  theme,
  onThemeToggle
}: {
  open: boolean
  onClose: () => void
  theme: 'light' | 'dark'
  onThemeToggle: () => void
}) {
  const location = useLocation()

  return (
    <>
      {open ? (
        <motion.button
          type="button"
          aria-label="Close sidebar"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={onClose}
        />
      ) : null}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-56 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-200 lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex h-14 items-center justify-between border-b border-sidebar-border px-4">
          <Link to="/" onClick={onClose} className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar">
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Boxes className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight">BrowserMind</span>
          </Link>
          <button type="button" className="rounded-lg p-1 transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden" onClick={onClose} aria-label="Close sidebar">
            <X className="size-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
          {sections.map((section) => (
            <div key={section.label}>
              <p className="mb-1.5 px-2.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                {section.label}
              </p>
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon
                  const active =
                    item.to === '/'
                      ? location.pathname === '/' || location.pathname.startsWith('/tasks/')
                      : location.pathname === item.to
                  return (
                    <Link
                      key={item.name}
                      to={item.to}
                      onClick={onClose}
                      className={cn(
                        'relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                        active
                          ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                          : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                      )}
                    >
                      {active ? (
                        <span className="absolute -left-2.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary" />
                      ) : null}
                      <Icon className={cn('size-4', active ? 'text-primary' : 'text-muted-foreground')} />
                      {item.name}
                    </Link>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-sidebar-border p-3">
          <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Theme</p>
          <button
            type="button"
            onClick={onThemeToggle}
            className="flex w-full items-center justify-between rounded-lg border border-sidebar-border px-2.5 py-2 text-xs text-sidebar-foreground transition-colors duration-150 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? <Moon className="size-3.5" /> : <Sun className="size-3.5" />}
              {theme === 'dark' ? 'Dark mode' : 'Light mode'}
            </span>
            <span className="size-1.5 rounded-full bg-primary" />
          </button>
          <div className="mt-3 flex items-center gap-2 px-2.5 text-[11px] text-muted-foreground">
            <span className="size-1.5 rounded-full bg-primary" />
            AI browser agent
          </div>
        </div>
      </aside>
    </>
  )
}