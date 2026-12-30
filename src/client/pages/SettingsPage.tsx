import { useEffect, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { Moon, Sun, Server } from 'lucide-react'
import { motion } from 'motion/react'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { checkHealth } from '../lib/api'

type Context = {
  theme: 'light' | 'dark'
  setTheme: (theme: 'light' | 'dark') => void
}

export function SettingsPage() {
  const { theme, setTheme } = useOutletContext<Context>()
  const [health, setHealth] = useState('loading')

  useEffect(() => {
    checkHealth().then(setHealth).catch(() => setHealth('unavailable'))
  }, [])

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-4">
      <Card>
        <h3 className="text-sm font-semibold">Appearance</h3>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-medium">Theme</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Current theme: {theme}</p>
          </div>
          <Button type="button" variant="secondary" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            Toggle theme
          </Button>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <div className="flex items-start gap-3">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Server className="size-4" />
            </span>
            <div>
              <h3 className="text-sm font-semibold">Backend health</h3>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-1.5 rounded-full bg-primary" />
                {health}
              </p>
            </div>
          </div>
        </Card>

        <Card>
          <h3 className="text-sm font-semibold">Configuration</h3>
          <p className="mt-1.5 text-xs text-muted-foreground">
            API token and model settings are provided through environment variables.
          </p>
        </Card>
      </div>
    </motion.div>
  )
}