import { Buffer } from 'node:buffer'
import type { Bindings } from '../auth.server'
import { firstRunOwner } from './first-run'
import { proposalFields } from './commands'
import { workspaceCurrency } from './currency-setting'
import { email, need, snapshot, text } from './model'

const proposalId = 'abbdca71-3263-54d2-be47-3ac11e99ebad'
const preparer = 'Installer'

function proposalAnswer(value: string) {
 try {
  const input = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  need(Array.isArray(input.packages) && input.packages.length, 'Provide at least one package')
  const client = { name: text(input.client?.name, 'a client name'), email: email(input.client?.email) }
  const fields = proposalFields({
   clientId: proposalId,
   title: input.title,
   scope: input.scope,
   packages: input.packages,
   pricingTables: input.pricingTables,
   depositPercent: input.depositPercent,
  })
  return { client, fields }
 } catch {
  throw new Error('Invalid FIRST_PROPOSAL. Use a JSON object with a named client and email, title, scope, priced packages and a deposit percentage.')
 }
}

export async function applyFirstProposal({ DB: db, FIRST_PROPOSAL }: Bindings) {
 if (!FIRST_PROPOSAL || await db.prepare('SELECT 1 FROM p_proposals WHERE id=?').bind(proposalId).first()) return
 const owner = await firstRunOwner(db)
 if (!owner) return
 const { client, fields } = proposalAnswer(FIRST_PROPOSAL)
 const currency = await workspaceCurrency(db), at = Date.now()
 // The client may already exist. A stable proposal ID and a single batch make
 // simultaneous first starts safe without ever updating a client or draft.
 const clientIdSql = 'SELECT id FROM p_clients WHERE email=?'
 const row = { ...fields, id: proposalId, currency, revision: 1 }
 await db.batch([
  db.prepare('INSERT OR IGNORE INTO p_clients(id,name,email) VALUES(?,?,?)').bind(proposalId, client.name, client.email),
  db.prepare(`INSERT OR IGNORE INTO p_proposals
   (id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,sales_owner_id,sales_owner_name,document)
   VALUES (?,(${clientIdSql}),?,?,1,1,'draft',?,?,?,?,?,?,?,?)`)
   .bind(proposalId, client.email, fields.title, fields.scope, fields.deposit_bps, JSON.stringify(fields.options), preparer, at, currency, owner.id, owner.email, JSON.stringify(fields.document)),
  db.prepare(`INSERT OR IGNORE INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
   SELECT ?,1,json_set(?,'$.client_id',id),?,?,? FROM p_clients WHERE email=?`)
   .bind(proposalId, JSON.stringify(snapshot(row)), preparer, at, currency, client.email),
 ])
}
