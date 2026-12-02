import { canonicalJson, sha256, type Json } from '../../modules/import-kit/src/d1/index.ts'
import { commit, need, type Actor } from '../model'
import { businessDestination } from './business-model'
import { normalizeBusinessRecord } from './business-normalize'
import { businessTargets } from './business-targets'
import { documentOwner } from './document-import'

type Row = Record<string, Json>
type Kind = 'contacts' | 'members'
type Finding = { entity: Kind; id: string; row: number; reason: string }
type Output = { entity: Kind; id: string; targetId: string; status: string }
const roleMap = { Member: 'sales', Manager: 'manager', Admin: 'admin', Owner: 'owner' } as const
const contactFields = { first_name: 'first_name', last_name: 'last_name', email: 'email', company_name: 'company',
 title: 'job_title', phone: 'phone', street_address: 'street_address', city: 'city', state: 'state', country: 'country', postal_code: 'postal_code' } as const

function field(row: Row, key: string) { return typeof row[key] === 'string' ? row[key] : '' }
function parse(raw: unknown, kind: Kind) {
 need(typeof raw === 'string' && new TextEncoder().encode(raw).length <= 500_000, `Supply the original ${kind} JSON response (up to 500,000 bytes)`, 413)
 let data: { results?: unknown; next?: unknown }
 try { data = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { need(false, `The ${kind} response is not valid JSON`) }
 need(Array.isArray(data?.results) && data.results.length <= 500 && !data.next &&
  data.results.every(row => row && typeof row === 'object' && !Array.isArray(row)),
 `Supply one complete PandaDoc ${kind} response with up to 500 rows and no next page`)
 return { raw, rows: data.results as Row[] }
}
function repeated(rows: Row[], key: (r: Row) => string) {
 const seen = new Set<string>(), duplicates = new Set<string>()
 for (const row of rows) { const id = key(row); if (seen.has(id)) duplicates.add(id); seen.add(id) }
 return duplicates
}
const validId = (id: string) => /^[\w-]{1,150}$/.test(id)
const mailbox = (row: Row) => field(row, 'email').trim().toLowerCase()
const validEmail = (value: string) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const targetId = (kind: Kind, id: string) => `pandadoc-${kind}-${sha256(id).slice(0, 40)}`
const guard = (db: D1Database, condition: string, ...params: string[]) =>
 db.prepare(`INSERT INTO p_guard(ok) SELECT (${condition})`).bind(...params)

export async function pandaDocPeople(db: D1Database, actor: Actor, apply: boolean, input: Record<string, unknown>) {
 await documentOwner(db, actor)
 need(input.contacts !== undefined || input.members !== undefined, 'Supply a contacts or members response')
 const contacts = input.contacts === undefined ? {raw:'', rows:[]} : parse(input.contacts, 'contacts')
 const members = input.members === undefined ? {raw:'', rows:[]} : parse(input.members, 'members')
 const sourceHash = sha256(canonicalJson({ contacts: sha256(contacts.raw), members: sha256(members.raw) }))
 const prior = await db.prepare(`SELECT fingerprint, receipt_json FROM p_pandadoc_people_moves
  WHERE owner_id=? AND json_extract(receipt_json,'$.sourceHash')=?`).bind(actor.id, sourceHash)
  .first<{ fingerprint: string; receipt_json: string }>()
 if (prior) {
  if (apply) need(input.fingerprint === prior.fingerprint, 'Apply the reviewed people fingerprint', 409)
  return { ...JSON.parse(prior.receipt_json), alreadyApplied: true }
 }
 const outputs: Output[] = [], findings: Finding[] = [], writes: D1PreparedStatement[] = []
 const operators = (await db.prepare('SELECT id,email,role,status,version FROM oa_operators').all<{
  id: string; email: string; role: string; status: string; version: number
 }>()).results
 const invitations = new Set((await db.prepare("SELECT email FROM p_member_invitations WHERE status='pending'").all<{ email: string }>()).results.map(r => r.email))
 const accountByEmail = new Map(operators.map(r => [r.email.toLowerCase(), r]))
 const accountsById = new Set(operators.map(r => r.id))
 const nativeContacts = (await db.prepare("SELECT id,lower(json_extract(data_json,'$.email')) AS email FROM p_contacts").all<{ id: string; email: string | null }>()).results
 const contactIds = new Set(nativeContacts.map(r => r.id)), contactEmails = new Set(nativeContacts.map(r => r.email))
 const duplicateContacts = repeated(contacts.rows, r => field(r, 'id'))
 const duplicateContactEmails = repeated(contacts.rows, mailbox)
 const duplicateMemberships = repeated(members.rows, r => field(r, 'membership_id'))
 const duplicateUsers = repeated(members.rows, r => field(r, 'user_id'))
 const duplicateMembers = repeated(members.rows, mailbox)

 for (const [index, row] of contacts.rows.entries()) {
  const id = field(row, 'id'), address = mailbox(row), nativeId = targetId('contacts', id)
  let reason = !validId(id) ? 'invalid_contact_id' : duplicateContacts.has(id) ? 'duplicate_contact_id'
   : address && duplicateContactEmails.has(address) ? 'duplicate_contact_email' : contactIds.has(nativeId) ? 'existing_contact_id'
   : address && contactEmails.has(address) ? 'existing_contact_email' : ''
  const fields = Object.fromEntries(Object.entries(contactFields).map(([target, source]) => [target, field(row, source)]))
  const value = normalizeBusinessRecord('contacts', 'pandadoc-api', fields, {}, nativeId, (severity, code) => {
   if (severity === 'error' && !reason) reason = code
  })
  if (reason) { findings.push({ entity: 'contacts', id, row: index + 1, reason }); continue }
  value.source_fields = row
  value.version = 1
  writes.push(guard(db, "NOT EXISTS(SELECT 1 FROM p_contacts WHERE id=? OR (?!='' AND lower(json_extract(data_json,'$.email'))=?))",
   nativeId, address, address))
  writes.push(...businessTargets.write({ destination: businessDestination, targetKind: 'contacts', targetId: nativeId,
   value, revision: sha256(canonicalJson(value)) }).map(statement => db.prepare(statement.sql).bind(...(statement.params ?? []))))
  outputs.push({ entity: 'contacts', id, targetId: nativeId, status: 'retained-contact' })
 }

 for (const [index, row] of members.rows.entries()) {
  const id = field(row, 'membership_id'), address = mailbox(row), nativeId = targetId('members', id)
  const sourceRole = field(row, 'role'), role = Object.hasOwn(roleMap, sourceRole) ? roleMap[sourceRole as keyof typeof roleMap] : undefined
  // The published example uses email_verified. The schema also lists emails_verified.
  const verified = (row.email_verified ?? row.emails_verified) === true && row.email_verified !== false && row.emails_verified !== false
  const active = row.is_active === true, existing = accountByEmail.get(address), created = Date.parse(field(row, 'date_created'))
  const boundOwner = role === 'owner' && existing?.id === actor.id && active && verified
  const reason = !validId(id) ? 'invalid_membership_id' : duplicateMemberships.has(id) ? 'duplicate_membership_id'
   : !validId(field(row, 'user_id')) ? 'invalid_user_id' : duplicateUsers.has(field(row, 'user_id')) ? 'duplicate_user_id'
   : !validEmail(address) ? 'invalid_member_email' : duplicateMembers.has(address) ? 'duplicate_member_email'
   : typeof row.is_active !== 'boolean' ? 'missing_member_status' : !role ? 'unsupported_workspace_role'
   : field(row, 'user_license') !== 'Full' ? 'unsupported_member_license'
   : active && !verified ? 'unverified_active_member' : role === 'owner' && !boundOwner ? 'owner_identity_mismatch'
   : !boundOwner && (existing || accountsById.has(nativeId) || invitations.has(address)) ? 'existing_operator_or_invitation'
   : !Number.isFinite(created) ? 'invalid_member_creation_date' : ''
  if (reason) { findings.push({ entity: 'members', id, row: index + 1, reason }); continue }
  if (boundOwner) {
   writes.push(guard(db, "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role='owner' AND status='active')", actor.id, existing.email))
   outputs.push({ entity: 'members', id, targetId: actor.id, status: 'existing-owner' })
   continue
  }
  const name = [field(row, 'first_name'), field(row, 'last_name')].join(' ').trim() || address
  writes.push(guard(db, "NOT EXISTS(SELECT 1 FROM oa_operators WHERE id=? OR lower(email)=?) AND NOT EXISTS(SELECT 1 FROM p_member_invitations WHERE email=? AND status='pending')",
   nativeId, address, address))
  writes.push(
   db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'member',?,?)")
    .bind(nativeId, address, name, active ? 'active' : 'inactive', created),
   db.prepare('INSERT INTO p_members(operator_id,role) VALUES(?,?)').bind(nativeId, role))
  outputs.push({ entity: 'members', id, targetId: nativeId, status: active ? 'active' : 'inactive' })
 }

 const counts = Object.fromEntries((['contacts','members'] as const).map(entity => {
  const input = entity === 'contacts' ? contacts.rows.length : members.rows.length
  const carried = outputs.filter(row => row.entity === entity).length
  return [entity, { in: input, carried, reportedNotCarried: input - carried }]
 }))
 const fingerprint = sha256(canonicalJson({ version: 1, owner: actor.id, sourceHash, outputs, findings }))
 const receipt = { fingerprint, sourceHash, counts, outputs, findings }
 if (!apply) return { ...receipt, alreadyApplied: false }
 need(input.fingerprint === fingerprint, 'The people export or destination changed. Review it again.', 409)
 // One transaction binds the source, every native account, and the receipt.
 // Activation creates no session, invitation, verification message or provider action.
 await commit(db, actor, [
  db.prepare('INSERT INTO p_pandadoc_people_moves VALUES(?,?,?,?,?,?)')
   .bind(fingerprint, actor.id, contacts.raw, members.raw, JSON.stringify(receipt), Date.now()), ...writes
 ], true)
 return { ...receipt, alreadyApplied: false }
}
