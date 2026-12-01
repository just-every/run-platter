import type { IgnitionProposal, IgnitionReport } from '../movein/ignition-export'
import { documentMoveinPage } from './document-movein'
import { importStatus } from './import-journal'
import { escape, field, form, hidden, panel, type Feedback } from './shared'

const command = (name: string, id: string, body: string) =>
  form('document-import.' + name, '/app/import', hidden('id', id) + body)

function proposalsList(proposals: IgnitionProposal[]) {
  return '<ul class="records">' + proposals.map(proposal => {
    const facts = [
      ['Reference', proposal.reference], ['Status in Ignition', proposal.status], ['Client', proposal.clientName],
      ['Created', proposal.createdAt], ['Last sent', proposal.lastSentAt], ['Accepted', proposal.acceptedAt],
      ['Effective start', proposal.effectiveStartDate], ['Renewal', proposal.renewalDate], ['Minimum value', proposal.minimumValue],
    ]
    return '<li><article><h3>' + escape(proposal.title) + '</h3><dl>' + facts
      .filter(([, value]) => value)
      .map(([label, value]) => '<dt>' + label + '</dt><dd>' + escape(value) + '</dd>').join('')
      + '</dl><details><summary>Source fields</summary><dl>'
      + Object.entries(proposal.sourceFields).map(([label, value]) =>
        '<dt>' + escape(label) + '</dt><dd>' + escape(value || '—') + '</dd>').join('')
      + '</dl></details></article></li>'
  }).join('') + '</ul>'
}

function reviewSummary(report: IgnitionReport) {
  return '<p>' + escape(report.retainedProposals) + ' of ' + escape(report.totalRows) + ' rows selected for proposal history.</p>'
    + (report.originalWithheld ? '<p>The original CSV is unavailable here because it contains Ignition client proposal links. Keep your copy in Ignition or secure storage.</p>' : '')
    + (report.diagnostics.length ? '<ul>' + report.diagnostics.map(issue =>
      '<li>Line ' + escape(issue.location?.row) + ' · ' + escape(issue.message) + '</li>').join('') + '</ul>' : '')
}

function ignitionJob(move: any, result?: any) {
  const apply = (fingerprint: string) => command('apply', move.id,
    hidden('fingerprint', fingerprint) + '<button>Apply reviewed Ignition proposals</button>')
  let body = '<p>' + escape(move.job_id ? importStatus(move.state) : 'Collecting Ignition CSV') + '</p>'
  if (!move.fingerprint) {
    body += '<form data-document-upload data-movein="' + escape(move.id) + '"><label>Ignition Proposals CSV'
      + '<input type="file" name="files" required accept=".csv"></label><button>Upload or resume files</button>'
      + '<p role="status" data-upload-status></p></form>'
    body += (move.uploads ?? []).map((file: any) => '<p>' + escape(file.filename) + ' · '
      + (file.complete ? 'Ready' : escape(file.received) + ' of ' + escape(file.size) + ' bytes saved') + '</p>').join('')
    if (move.uploads?.some((file: any) => file.complete)) {
      body += command('preview', move.id, '<button>Preview Ignition proposals</button>')
    }
  } else if (!move.job_id) {
    body += apply(move.fingerprint)
  } else if (['queued', 'applying', 'failed'].includes(move.state)) {
    body += command('continue', move.id, '<button>Continue Ignition move-in</button>')
  }
  if (move.job_id) body += command('journal', move.id, '<button>Open Ignition journal</button>')
  if (['completed', 'undoing'].includes(move.state)) {
    body += command('undo', move.id, '<button>' + (move.state === 'undoing' ? 'Continue Ignition undo' : 'Undo Ignition move-in') + '</button>')
  }
  if (result?.report) body += reviewSummary(result.report)
  if (result?.kind === 'Ignition proposals' && result.canApply) {
    body += proposalsList(result.documents) + apply(result.fingerprint)
  }
  for (const file of result?.originals ?? []) {
    if (file.original.status !== 'retained') continue
    body += '<p><a href="/api/platter/imported-original?id=' + encodeURIComponent(move.id) + '&amp;name=' + encodeURIComponent(file.name)
      + '">Download ' + escape(file.name.split('/').at(-1)) + '</a></p>'
  }
  return panel(move.label, body)
}

export function documentImportsPage(state: any, feedback?: Feedback) {
  const moves = state.documentMoveins ?? []
  const documents = state.importedDocuments ?? []
  const result = feedback?.result?.documentMovein ? feedback.result : undefined
  const otherSources = documentMoveinPage({
    ...state,
    documentMoveins: moves.filter((move: any) => move.source_kind !== 'ignition'),
    importedDocuments: documents.filter((proposal: any) => proposal.provider !== 'ignition'),
  }, feedback)
  const start = panel('Move in Ignition proposals', '<p>In Ignition, choose Proposals → Export → Proposals and upload the emailed CSV. '
    + 'Use one report per move-in, up to 2 MB and 1,000 rows. Proposal history is read-only. Client proposal links are omitted.</p>'
    + form('document-import.create', '/app/import', hidden('sourceKind', 'ignition')
      + field('Ignition move-in name', 'label', '', 'required maxlength="150"') + '<button>Start Ignition move-in</button>'))
  const ignitionMoves = moves.filter((move: any) => move.source_kind === 'ignition')
    .map((move: any) => ignitionJob(move, result?.id === move.id ? result : undefined)).join('')
  const proposals = documents.filter((proposal: any) => proposal.provider === 'ignition')
  return otherSources + start + ignitionMoves + (proposals.length ? panel('Retained Ignition proposals', proposalsList(proposals)) : '')
}
