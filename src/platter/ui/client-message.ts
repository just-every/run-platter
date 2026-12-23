import { messageOutcome, type ClientMessage } from '../client-message'
import { area, date, escape, field, form, hidden, panel, proposalPath } from './shared'

/** Plain messages to the person who signed: those sent, and a form for the next one. */
export function clientMessagePanel(p: any) {
 const messages: ClientMessage[] = p.clientMessages ?? []
 if (!p.acceptance || !p.canSend && !messages.length) return ''
 const write = p.canSend ? form('client.message', proposalPath(p.id), hidden('id', p.id) + hidden('requestId', crypto.randomUUID()) +
  field('Message subject', 'subject', '', 'required maxlength="200"') + area('Message', 'text', '', 'required maxlength="5000"') +
  `<p>This goes to ${escape(p.acceptance.email)}, the address on the signature. The client gets exactly these words. The signed agreement stays as it is.</p><button>Send message</button>`) : ''
 return panel('Write to the client', write + (messages.length ? '<ul class="records">' + messages.map(message =>
  `<li><article><h3>${escape(message.subject)}</h3><p class="preserve">${escape(message.body)}</p><p class="muted">${date(message.created_at)} · ${message.actor_role === 'agent' ? 'Written by an agent' : 'Written by a person'} · to ${escape(message.recipient)}. ${escape(messageOutcome(message))}</p></article></li>`).join('') + '</ul>' : ''))
}
