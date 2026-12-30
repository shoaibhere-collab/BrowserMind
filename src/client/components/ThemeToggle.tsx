export function ThemeToggle({
  theme,
  onToggle
}: {
  theme: 'light' | 'dark'
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="rounded-lg border border-border px-3 py-2 text-xs transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      {theme === 'dark' ? 'Light mode' : 'Dark mode'}
    </button>
  )
}