import type { Bindings } from '../auth.server'
import { operationPattern } from './discovery-operations'
import { deliveryScopes } from './agent-registry'
import { installationZone } from './installation-zone'
import { dispatchMail } from './mail'
import { isRefused, refusalNext, refusalReason } from './mail-outcome'
import { agentAuthority, hash, need, needKnown, type Actor, type Refusal } from './model'
import { scope } from './permissions'
import { askedReminders, type ReminderRequest } from './agent-reminders'
import { reminderOutlook } from './reminder-outlook'

export type Delivery = {
 revision: number
 digest: string
 mailId: ReturnType<typeof crypto.randomUUID>
 /** Reminder emails the same yes covers. */
 reminders?: ReminderRequest
 writes: (at:number)=>D1PreparedStatement[]
}

type Submission = { id:string; revision:number; version:number; digest:string; operationKey:string; reminders?:ReminderRequest }

export const businessLookup = 'Use platter.deliveries.lookup on the original connection with the send’s idempotency_key as originalKey.'

function nextAction(submission:string, event:string|null, refused:string|null, business:boolean) {
 if (event && ['bounced','rejected','complained','failed'].includes(event))
  return 'Stop. Ask the sender to review the delivery event and recipient.'
 if (refused) return refused + ' Do not retry this delivery.'
 const lookup = business ? businessLookup : 'Use inspect_delivery with the original credential and operationKey.'
 if (submission==='pending') return business
  ? 'Queued only. Repeating the write can return this saved result without sending. ' + lookup + ' Reconcile with staff. Do not resend.'
  : 'Queued only. An identical submission with the same operation key and credential can resume untouched mail after fresh checks.'
 if (submission==='local') return 'Local capture only. No transport submission.'
 if (submission==='withheld' || submission==='rejected') return 'Held or rejected. Ask staff to review access, invitation and mail settings. Do not retry delivery.'
 if (submission!=='accepted' && !event) return 'Outcome unknown. ' + lookup + ' Reconcile with staff. Do not resend.'
 return 'Check client response separately. Provider evidence does not establish reading, agreement or payment.'
}

/** What happened to the offer email, in one sentence a person can act on. The provider taking it is not delivery. */
function whatHappened(submission:string, event:string|null, at:number|null, zone:string) {
 const when = at ? ` on ${new Date(at).toLocaleString('en-GB',{day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:zone})} (${zone})` : ''
 if (event==='delivered') return `The client’s mail server took the offer email. The mail provider had it${when}.`
 if (event && ['bounced','rejected','complained','failed'].includes(event)) return `The mail provider took the offer email${when}, and then reported it as ${event}.`
 if (submission==='accepted' || event) return `Sent: the mail provider took the offer email${when}. Whether it arrived is not known yet.`
 if (submission==='pending') return 'Not sent yet: the offer email is queued.'
 if (submission==='local') return 'Not sent: this installation keeps its mail to itself.'
 if (submission==='withheld' || submission==='rejected') return 'Not sent: the offer email was held back or refused.'
 return 'Not known: nobody can say yet whether the offer email left.'
}

/** The send is on record, but its receipt is no longer this agent's to read, as when the offer moved to another seller while it left. */
const unreadable:[string,Refusal,number] = ['This offer email may have been sent, and its receipt is no longer yours to read.',{code:'send_not_readable',uncertain:true,
 next:'Do not send this offer again. Tell the owner: they look at the proposal page and at the mail service’s own log.'},404]

export async function deliveryOperation(env: Bindings, actor: Actor, input: Record<string,any>, send?: (delivery:Delivery)=>Promise<void>) {
 const db = env.DB
 need(actor.role==='agent' && actor.keyId && deliveryScopes.every(s=>actor.scopes?.includes(s)), 'Proposal read and delivery grants required',403)
 const { id,revision,version,digest,operationKey,reminders } = input as Submission
 need(typeof operationKey==='string' && new RegExp(operationPattern).test(operationKey),'Use an opaque operation key of 1–128 letters, digits, hyphens or underscores')
 if (send) need(Object.keys(input).length===(reminders?6:5) && id && revision && version && /^[0-9a-f]{64}$/.test(digest),'Send only the exact inspected offer and operation key')
 else need(Object.keys(input).length===1,'Look up only the operation key')
 const identity = [actor.id,actor.keyId,await hash(operationKey)]
 const visible = scope(actor,'view')
 async function lookup() {
  const grant = agentAuthority(actor)
  // A hidden operation still occupies its key. Only the originating credential
  // with live visibility may learn its receipt, even after a competing commit.
  const row = await db.prepare(`SELECT d.proposal_id AS id,d.revision,d.version,d.digest,d.mail_id AS mailId,d.queued_at AS queuedAt,
    p.status,p.revision AS currentRevision,m.recipient,m.status AS submission,m.held_reason,
    EXISTS(SELECT 1 FROM p_door_keys k WHERE k.key_id=d.key_id) AS business,
    (SELECT occurred_at FROM p_mail_attributions t WHERE t.mail_id=m.id AND t.outcome='accepted') AS takenAt,
    s.status AS event,s.occurred_at AS eventAt,
    EXISTS(SELECT 1 FROM p_acceptances a WHERE a.proposal_id=p.id AND a.revision=d.revision) AS accepted,
    EXISTS(SELECT 1 FROM p_outcome_records o WHERE o.proposal_id=p.id AND o.revision=d.revision AND o.kind='declined') AS declined,
    EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=d.revision) AS withdrawn,
    (SELECT json_extract(c.settings,'$.asked') FROM p_delivery_changes c WHERE c.proposal_id=d.proposal_id AND c.revision=d.revision
     AND c.action='reminder.configure' AND c.occurred_at=d.queued_at AND json_extract(c.settings,'$.agentKey')=d.key_id ORDER BY c.sequence LIMIT 1) AS asked
    FROM p_agent_deliveries d
    JOIN p_revisions r ON r.proposal_id=d.proposal_id AND r.revision=d.revision
    LEFT JOIN p_proposals p ON p.id=d.proposal_id AND p.sales_owner_id=d.owner_id AND json_extract(r.snapshot,'$.client_id')=p.client_id
     AND (${visible.sql}) AND (${grant.sql})
     AND NOT EXISTS(SELECT 1 FROM p_proposal_filing pf JOIN p_proposal_folders f ON f.id=pf.folder_id
      WHERE pf.proposal_id=p.id AND f.owner_id IS NOT NULL AND f.owner_id<>d.owner_id)
    JOIN p_mail m ON m.id=d.mail_id AND m.proposal_id=d.proposal_id AND m.proposal_revision=d.revision
    LEFT JOIN p_delivery_events e ON e.mail_id=m.id
    LEFT JOIN rer_mail_event_states s ON s.provider=e.provider AND s.tenant_id=? AND s.event_namespace='platter-mail-v1'
     AND s.provider_message_id=e.provider_message_id AND s.recipient=e.recipient
    WHERE d.owner_id=? AND d.key_id=? AND d.operation_hash=?
    ORDER BY s.terminal DESC,s.occurred_at DESC LIMIT 1`)
   .bind(...visible.values,...grant.values,env.AUTH_ORIGIN,...identity).first<any>()
  if (!row) return
  needKnown(row.status,...unreadable)
  need(!send || row.id===id && row.revision===revision && row.version===version && row.digest===digest
    && (row.asked??null)===(reminders?JSON.stringify(askedReminders(reminders)):null),
   'Operation key already used for different input. Look up its original receipt.',409)
  const submission = row.held_reason==='sender_not_authorized' ? 'withheld' :
   isRefused(row.held_reason) ? 'rejected' : row.submission
  return {
   id:row.id,revision:row.revision,version:row.version,digest:row.digest,mailId:row.mailId,queuedAt:row.queuedAt,
   recipient:row.recipient, sentVersion:row.version+1, currentRevision:row.currentRevision,
   submission, happened:whatHappened(submission,row.event,row.takenAt,await installationZone(db)), takenAt:row.takenAt, reason:refusalReason(row.held_reason), deliveryEvent:row.event, eventAt:row.eventAt,
   clientResponse:row.accepted?'accepted':row.declined?'declined':'none_recorded',
   // Whether later reminders go is its own fact. Sending the offer never implies them.
   ...(row.currentRevision===row.revision?{reminders:await reminderOutlook(env,row.id,actor)}:{}),
   withdrawn:Boolean(row.withdrawn), revenue:'not_assessed', next:nextAction(submission,row.event,refusalNext(row.held_reason),Boolean(row.business)),
  }
 }

 const existing = await lookup()
 if (!send || existing && existing.submission!=='pending') {
  need(existing,'No accessible receipt yet. Reconcile with staff or retry only the identical call with the same credential and key.',404)
  return existing
 }
 const mailId = existing?.mailId ?? crypto.randomUUID()
 if (!existing) {
  try {
   await send({revision,digest,mailId,reminders,writes:at=>[
    db.prepare('INSERT INTO p_agent_deliveries(owner_id,key_id,operation_hash,proposal_id,revision,version,digest,mail_id,queued_at) VALUES(?,?,?,?,?,?,?,?,?)')
     .bind(...identity,id,revision,version,digest,mailId,at),
    db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,'agent','proposal.send',?,?)")
     .bind(crypto.randomUUID(),'agent:'+actor.keyId,id,at),
    db.prepare('UPDATE p_expiry SET warning_hold=?,warning_agent=? WHERE proposal_id=?').bind(actor.toldOfWarning?0:1,JSON.stringify({agentKey:actor.keyId,standing:actor.standing}),id),
   ]})
  } catch (error) {
   const winner = await lookup()
   if (winner) return winner
   throw error
  }
 }
 // Native dispatch claims only pending rows. A lost response, rejection or
 // interrupted submission must never rotate the invitation or replay the POST.
 await dispatchMail(env,id,mailId)
 const receipt = await lookup()
 needKnown(receipt,...unreadable)
 return receipt
}
