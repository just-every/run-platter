import type { VectorHandoffView } from '../handoff/jobs'
import { escape, panel } from './shared'

export function vectorHandoffPanel(handoff?: VectorHandoffView) {
 if (!handoff) return ''
 const link = handoff.project_url && /^https?:\/\//.test(handoff.project_url)
  ? `<p><a href="${escape(handoff.project_url)}" rel="noreferrer">Open Vector project</a></p>`
  : ''
 if (handoff.status === 'complete') return panel('Vector delivery handoff', link + `<p>Tasks created: ${escape(handoff.tasks_created)}</p>`)
 if (handoff.status === 'failed') return panel('Vector delivery handoff', link +
  `<p>Handoff failed. ${escape(handoff.failure)} Check Vector before creating any missing work.</p>`)
 if (handoff.status === 'restored') return panel('Vector delivery handoff', link +
  '<p>Handoff stopped when this agreement was restored. Check Vector for any work already created.</p>')
 return panel('Vector delivery handoff', link + '<p>Waiting for the scheduled handoff to finish.</p>')
}
