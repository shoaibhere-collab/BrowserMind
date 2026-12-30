import { Menu, Moon, Sun, Search } from 'lucide-react'
import { motion } from 'motion/react'
import { useLocation } from 'react-router-dom'

function pageTitle(pathname: string): string {
  if (pathname === '/') {
    return 'Task workspace'
  }
  if (pathname === '/settings') {
    return 'Settings'
  }
  if (pathname.startsWith('/tasks/')) {
    return 'Task detail'
  }
  return 'BrowserMind'
}

export function Header({
  onMenu,
  theme,
  onThemeToggle
}: {
  onMenu: () => void
  theme: 'light' | 'dark'
  onThemeToggle: () => void
}) {
  const location = useLocation()

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur md:px-6">
      <button
        type="button"
        className="rounded-lg p-1.5 text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        onClick={onMenu}
        aria-label="Open sidebar"
      >
        <Menu className="size-4" />
      </button>

      <h1 className="text-sm font-medium tracking-tight">{pageTitle(location.pathname)}</h1>

      <div className="ml-auto flex items-center gap-2">
        <div className="relative hidden w-56 md:block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            disabled
            placeholder="Search..."
            aria-label="Search tasks (not available yet)"
            className="h-8 w-full rounded-lg border border-border bg-card pl-8 pr-2.5 text-xs text-muted-foreground outline-none"
          />
        </div>
        <span className="hidden items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground sm:inline-flex">
          <span className="size-1.5 rounded-full bg-primary" />
          Local
        </span>
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={onThemeToggle}
          aria-label="Toggle theme"
          className="flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </motion.button>
      </div>
    </header>
  )
}