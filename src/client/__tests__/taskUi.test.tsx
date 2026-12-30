import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { TaskPage } from '../pages/TaskPage'
import { PlanList } from '../components/PlanList'

describe('task creation UI', () => {
  it('shows the task composer controls and plan guidance', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TaskPage />
      </MemoryRouter>
    )

    expect(html).toContain('Task composer')
    expect(html).toContain('Task description')
    expect(html).toContain('Generate plan')
    expect(html).toContain('Create task')
    expect(html).toContain('Run task')
    expect(html).toContain('No plan yet. Enter a task in the Task composer above and click Generate plan.')
  })

  it('shows the plan empty state before a plan is generated', () => {
    const html = renderToStaticMarkup(<PlanList steps={[]} />)
    expect(html).toContain('No plan yet. Enter a task in the Task composer above and click Generate plan.')
  })
})
