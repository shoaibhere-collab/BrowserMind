import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ApprovalPanel } from '../components/ApprovalPanel'
import { PlanList } from '../components/PlanList'

describe('approval UI', () => {
  it('shows the exact pending action and target with enabled controls', () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        requests={[
          {
            id: 'approval-1',
            stepIndex: 1,
            action: 'click',
            target: 'text:Delete',
            value: '',
            risk: 'high',
            requiresApproval: true
          }
        ]}
        loading={false}
        integrationAvailable
        onApprove={() => undefined}
        onReject={() => undefined}
      />
    )

    expect(html).toContain('Step 2')
    expect(html).toContain('click')
    expect(html).toContain('text:Delete')
    expect(html).toContain('high risk')
    expect(html).toContain('Approve')
    expect(html).toContain('Reject')
    expect(html).not.toContain('Integration gap')
  })

  it('shows an editable value input for approval-gated steps', () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        requests={[
          {
            id: 'approval-1',
            stepIndex: 0,
            action: 'type',
            target: 'role=searchbox',
            value: 'original',
            risk: 'low',
            requiresApproval: true
          }
        ]}
        loading={false}
        integrationAvailable
        onApprove={() => undefined}
        onReject={() => undefined}
      />
    )

    expect(html).toContain('type="text"')
    expect(html).toContain('value="original"')
    expect(html).toContain('Approve')
    expect(html).toContain('Reject')
  })

  it('shows the integration gap alert when approval is unavailable', () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        requests={[
          {
            id: 'approval-1',
            action: 'click',
            target: 'Delete',
            risk: 'high',
            requiresApproval: true
          }
        ]}
        integrationAvailable={false}
      />
    )

    expect(html).toContain('Integration gap')
  })

  it('reads riskLevel from plan steps', () => {
    const html = renderToStaticMarkup(
      <PlanList
        steps={[
          {
            action: 'click',
            target: 'Delete',
            value: '',
            riskLevel: 'high',
            requiresApproval: true
          }
        ]}
      />
    )

    expect(html).toContain('high risk')
    expect(html).not.toContain('low risk')
  })

  it('reads the legacy risk alias from plan steps', () => {
    const html = renderToStaticMarkup(
      <PlanList
        steps={[
          {
            action: 'click',
            target: 'Save',
            value: '',
            risk: 'medium',
            requiresApproval: false
          }
        ]}
      />
    )

    expect(html).toContain('medium risk')
  })
})