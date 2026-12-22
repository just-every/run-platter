import { refusalReason } from '../mail-outcome'
import { renderingLocale, ui } from '../locales'
import { ownStatement, permissionStatement, rightsStatement } from '../inputs/answer'
import { refused, type InputAnswer, type InputItem, type InputStatus, type InputSummary } from '../inputs/model'
import { acceptedFiles } from '../inputs/upload'
import { closedWithoutMail } from './no-mail'
import { area, date, escape, field, form, hidden, panel, proposalPath } from './shared'

const day = (value: string) => escape(new Date(value + 'T00:00:00Z').toLocaleDateString(
 { en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-BR' }[renderingLocale()], { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }))
const size = (bytes: number) => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB'
const pill = (status: InputStatus, label: string) => `<span class="status input-${status}">${escape(label)}</span>`
const requirement = (item: InputItem) => item.required ? ui('Required item') : ui('Optional item')
const isOpen = (item: InputItem) => item.closedAt === null
/** One request shares one note, so show it above its first item only. */
const newNote = (item: InputItem, previous?: InputItem) => item.note === previous?.note ? '' : item.note

// ---- The firm's side ----

const staffStatus: Record<InputStatus, string> = {
 owed: 'Waiting on buyer', expired: 'Past due', received: 'Arrived, not checked', usable: 'Usable', does_not_fit: 'Does not fit',
 unavailable: 'Buyer does not have it', no_permission: 'No permission to use', withdrawn: 'Withdrawn', replaced: 'Replaced',
}
const kindNames = { file: 'File', fact: 'Fact', permission: 'Permission' }
const mailStatus = (notice: any) => notice.held_reason === 'mail_off' ? 'Held because sending is off' :
 notice.held_reason === 'sender_not_authorized' ? 'Withheld, not sent' : ({
 local: 'Kept in the local outbox', pending: 'Waiting for a mail sender', sending: 'Sending', accepted: 'Accepted by the mail provider', rejected: 'Refused by the mail service, not sent',
} as Record<string, string>)[notice.mail_status] ?? 'Delivery not confirmed'

function staffAnswer(id: string, answer: InputAnswer, usableFile: boolean) {
 const file = answer.file ? usableFile
  ? `<p><a href="/api/platter/inputs/${encodeURIComponent(id)}/${encodeURIComponent(answer.id)}">${escape(answer.file.filename)}</a> · ${size(answer.file.size)}</p>`
  : `<p>${escape(answer.file.filename)} · ${size(answer.file.size)}</p>` : ''
 return `<p class="muted">${escape(answer.email)} · ${date(answer.receivedAt)}${answer.late ? ' · Late' : ''}</p>` +
  (answer.kind === 'unavailable' ? `<p>${answer.proceedWithout ? 'Buyer does not have this and says to go ahead without it.' : 'Buyer does not have this.'}</p>` : '') + file +
  (answer.text ? `<p class="preserve">${escape(answer.text)}</p>` : '') +
  (answer.rights ? `<p>Buyer’s own statement: ${answer.rights.granted ? 'Yes' : 'No'}. “${escape(answer.rights.statement)}”</p>` : '') +
  (answer.check ? `<p>${answer.check.fits ? 'Fits' : 'Does not fit'}, checked by ${escape(answer.check.byName)} · ${date(answer.check.checkedAt)}${answer.check.note ? '<br>' + escape(answer.check.note) : ''}</p>` : '')
}

function staffItem(p: any, item: InputItem, note = '') {
 const path = proposalPath(p.id), ids = hidden('id', p.id) + hidden('itemId', item.id), answers = item.answers, current = answers.at(-1)
 const allowed = (answer: InputAnswer) => !refused(item, answer), canAct = p.canSend && isOpen(item)
 const check = canAct && item.status === 'received' ? form('input.check', path, ids + hidden('answerId', current!.id) +
  field('Note (the buyer reads this if it does not fit)', 'note', '', 'maxlength="1000"') +
  '<div class="actions"><button name="fits" value="yes">Fits the job</button><button class="secondary" name="fits" value="no">Does not fit</button></div>') : ''
 const change = canAct ? '<details class="quiet-disclosure"><summary>Change due date or withdraw</summary>' +
  form('input.replace', path, ids + field('Ask again, due by', 'dueOn', '', 'type="date" required') + '<button class="secondary">Ask again</button>') +
  form('input.withdraw', path, ids + '<button class="secondary">Withdraw this item</button>') + '</details>' : ''
 const earlier = answers.slice(0, -1).reverse()
 return (note ? `<p class="preserve">Note to the buyer: ${escape(note)}</p>` : '') + `<article class="input-item" id="item-${escape(item.id)}"><h3>${escape(item.name)}</h3>
  <p>${pill(item.status, staffStatus[item.status])} ${kindNames[item.kind]} · ${item.required ? 'Required' : 'Optional'} · Due ${day(item.dueOn)}</p>
  ${item.detail ? `<p class="preserve">${escape(item.detail)}</p>` : ''}${current ? staffAnswer(p.id, current, allowed(current)) : ''}${check}
  ${earlier.length ? `<details class="quiet-disclosure"><summary>Earlier answers (${earlier.length})</summary>${earlier.map(answer => staffAnswer(p.id, answer, allowed(answer))).join('')}</details>` : ''}${change}</article>`
}

export function staffInputs(p: any) {
 const inputs = p.inputs as (InputSummary & { items: InputItem[]; notices: any[] }) | undefined
 const askable = p.canSend && ['draft', 'approved', 'sent', 'accepted', 'expired'].includes(p.status)
 if (!inputs || !inputs.items.length && !askable) return ''
 const path = proposalPath(p.id), open = inputs.items.filter(isOpen), closed = inputs.items.filter(item => !isOpen(item))
 const { asked, settled } = inputs.required
 const band = inputs.state === 'waiting' ? `<p class="band caution">${settled} of ${asked} required items settled. Do not price or start work that depends on the rest.</p>`
  : inputs.state === 'ready' ? `<p class="band">${inputs.goingWithout.length ? 'Every required item is settled. The firm does not have: ' + inputs.goingWithout.map(item => escape(item.name)).join(', ') + '.' : 'Every required item is usable.'}</p>`
  : '<p>No required item is open. This does not show that the job has what it needs.</p>'
 const ask = askable ? `<details class="quiet-disclosure"><summary>Ask the buyer for something</summary>` + form('input.request', path, hidden('id', p.id) +
  field('What do you need?', 'itemName', '', 'required maxlength="120" placeholder="Logo as a transparent PNG"') + area('What would make it right for the job?', 'detail', '', 'maxlength="1000" rows="3"') +
  '<label>Kind<select name="kind"><option value="file">A file</option><option value="fact">A fact or answer</option><option value="permission">A permission</option></select></label>' +
  '<label class="choice"><input type="checkbox" name="required" value="yes" checked><span>The job cannot go ahead without it</span></label>' +
  field('Due by', 'dueOn', '', 'type="date" required') + '<p>The buyer sees this on the proposal page once it is sent. No email goes out.</p><button>Ask for this</button>') + '</details>' : ''
 const draft = inputs.notices.find(notice => notice.status === 'draft'), page = ['sent', 'accepted', 'expired'].includes(p.status)
 const message = (value: string) => area('Message to the buyer', 'message', value, 'required maxlength="1000" rows="3"') + '<p>The items still needed and the page link are added below your message.</p><button>Send reminder</button>'
 const reminder = !p.canSend || !page || !inputs.owedByBuyer.length && !draft ? '' : draft
  ? `<h3>Reminder draft</h3><p>Written by ${draft.actor_role === 'agent' ? 'your agent' : 'a teammate'} · ${date(draft.created_at)}. Not sent.${draft.held_reason ? ' ' + escape(refusalReason(draft.held_reason) ?? '') : ''}</p>` + form('input.send-notice', path, hidden('id', p.id) + hidden('noticeId', draft.id) + message(draft.message)) +
   form('input.discard-notice', path, hidden('id', p.id) + hidden('noticeId', draft.id) + '<button class="secondary">Discard draft</button>')
  : '<details class="quiet-disclosure"><summary>Email the buyer a reminder</summary>' + form('input.send-notice', path, hidden('id', p.id) + message('')) + '</details>'
 const sent = inputs.notices.filter(notice => notice.status === 'sent').map(notice => `<p class="muted">Reminder ${date(notice.resolved_at)} · ${mailStatus(notice)}</p>`).join('')
 return panel('Needed from the buyer', (inputs.items.length ? band : '<p>Nothing has been asked for on this proposal.</p>') + open.map((item, i) => staffItem(p, item, newNote(item, open[i - 1]))).join('') + reminder + sent + ask +
  (closed.length ? `<details class="quiet-disclosure"><summary>Withdrawn and replaced (${closed.length})</summary>${closed.map(item => staffItem(p, item)).join('')}</details>` : ''), 'wide inputs')
}

/** Arrivals wait for a person or agent to look at them, so they interrupt the proposal list. */
export function inputsToCheck(proposals: any[]) {
 const rows = proposals.filter(p => p.canSend).flatMap(p => (p.inputs?.owedByFirm ?? []).filter((item: any) => item.status === 'received').map((item: any) => ({ p, item })))
 return rows.length ? panel('Arrived from buyers, not checked', `<ul class="records">${rows.map(({ p, item }) =>
  `<li><a href="${proposalPath(p.id)}#item-${escape(item.itemId)}">${escape(item.name)}</a><span>${escape(p.title)} · ${escape(p.clientName)}</span></li>`).join('')}</ul>`) : ''
}

// ---- The buyer's side ----

type BuyerItem = InputItem & { answeredByAnother: boolean }
type PublicForm = (name: string, body: string) => string
const buyerStatus: Record<InputStatus, string> = {
 owed: 'Needed from you', expired: 'Overdue, you can still send it', received: 'With the firm to check', usable: 'Confirmed by the firm', does_not_fit: 'The firm needs a different one',
 unavailable: 'You do not have this', no_permission: 'Not for the firm to use', withdrawn: 'No longer needed', replaced: 'No longer needed',
}
const yesNo = (legend: string, no: string) => `<fieldset><legend>${escape(ui(legend))}</legend>` +
 `<label class="choice"><input type="radio" name="rights" value="yes" required><span>${ui('Yes')}</span></label>` +
 `<label class="choice"><input type="radio" name="rights" value="no" required><span>${escape(ui(no))}</span></label></fieldset>`

function answerForm(item: BuyerItem, publicForm: PublicForm) {
 const reply = hidden('itemId', item.id) + hidden('reply', 'send')
 if (item.kind === 'permission') return publicForm('input.answer', reply + yesNo(permissionStatement, 'I do not give this permission') +
  area(ui('Anything the firm should know (optional)'), 'text', '', 'maxlength="10000" rows="2"') + ui('<button>Send your decision</button>'))
 if (item.kind === 'fact') return publicForm('input.answer', reply + area(ui('Your answer'), 'text', '', 'required maxlength="10000" rows="3"') + ui('<button>Send your answer</button>'))
 return publicForm('input.answer', reply + `<label>${ui('Choose a file')}<input type="file" name="file" accept="${acceptedFiles}"></label>` +
  `<p class="field-note">${ui('PNG, JPEG, WebP, PDF, TXT or CSV, up to 10 MB.')}</p>` +
  area(ui('Or say where the firm can find it'), 'text', '', 'maxlength="10000" rows="2"') + yesNo(rightsStatement, 'I cannot give that permission') + ui('<button>Send this item</button>'))
  .replace('<form', '<form enctype="multipart/form-data"')
}

function buyerItem(item: BuyerItem, publicForm: PublicForm, note: string) {
 const answer = item.answers.at(-1), needed = ['owed', 'expired', 'does_not_fit', 'no_permission'].includes(item.status)
 const sent = !answer ? item.answeredByAnother ? `<p>${ui('Answered by an earlier contact.')}</p>` : ''
  : `<p class="muted">${ui('You answered')} ${date(answer.receivedAt)}</p>` + (answer.file ? `<p>${escape(answer.file.filename)} · ${size(answer.file.size)}</p>` : '') +
   (answer.text ? `<p class="preserve">${escape(answer.text)}</p>` : '') + (answer.proceedWithout ? `<p>${ui('You asked the firm to go ahead without it.')}</p>` : '') +
   (answer.check && !answer.check.fits ? `<p class="band caution">${escape(answer.check.note)}</p>` : '')
 const revoke = ownStatement(item.answers)?.rights?.granted && !item.answeredByAnother ? publicForm('input.permission', hidden('itemId', item.id) + ui('<button class="secondary">Take back permission to use this</button>')) : ''
 const heading = `<h3>${escape(item.name)}</h3><p>${pill(item.status, ui(buyerStatus[item.status]))}`
 if (!isOpen(item)) return `<article class="input-item">${heading}</p>${sent}${revoke}</article>`
 const answering = answerForm(item, publicForm)
 const without = item.status === 'unavailable' || item.kind === 'permission' ? '' : `<details class="quiet-disclosure"><summary>${ui('I do not have this')}</summary>` + publicForm('input.answer', hidden('itemId', item.id) + hidden('reply', 'unavailable') +
  `<label class="choice"><input type="checkbox" name="proceed" value="yes"><span>${ui('Go ahead without it')}</span></label>` +
  area(ui('Anything the firm should know (optional)'), 'text', '', 'maxlength="10000" rows="2"') + ui('<button class="secondary">Tell the firm</button>')) + '</details>'
 return (note ? `<p class="preserve">${escape(note)}</p>` : '') + `<article class="input-item" id="item-${escape(item.id)}">${heading}</p><p>${requirement(item)} · ${ui('Due by')} ${day(item.dueOn)}</p>` +
  (item.detail ? `<p class="preserve">${escape(item.detail)}</p>` : '') + sent +
  (needed ? answering : `<details class="quiet-disclosure"><summary>${ui('Send something else instead')}</summary>${answering}</details>`) + without + revoke + '</article>'
}

export function clientInputsPanel(view: any, publicForm: PublicForm) {
 const inputs = view.inputs as { items: BuyerItem[]; stopped: boolean } | undefined
 if (!inputs) return ''
 const title = ui('What the firm needs from you')
 if (view.noCode) return panel(title, closedWithoutMail())
 if (!view.verified) return panel(title,`<p>${ui('The firm has asked you for something. Verify below to see it and answer.')}</p>`)
 const waiting = inputs.items.some(item => isOpen(item) && item.stillNeeds[0]?.from === 'buyer')
 // A sent proposal already offers this choice. A signed one has no other place for it.
 const stop = view.status !== 'accepted' || !waiting && !inputs.stopped ? '' : inputs.stopped ? `<p class="muted">${ui('Email reminders are stopped.')}</p>`
  : publicForm('input.stop-emails', ui('<button class="secondary">Stop email reminders</button>'))
 return panel(title, `<p>${ui('Sending an item does not change the price, accept the proposal or start a payment. Do not send passwords or card numbers.')}</p>` +
  inputs.items.map((item, i) => buyerItem(item, publicForm, newNote(item, inputs.items[i - 1]))).join('') + stop, 'inputs')
}
