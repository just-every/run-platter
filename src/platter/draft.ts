import type { AttachmentRef } from './attachments'
import type { SectionConditions } from './conditional'
import { documentOf, type ProposalDocument } from './documents/blocks'
import { snapshot, type Actor } from './model'
import type { Recipient } from './recipients'

type Draft = {
 id:string; client_id:string; title:string; scope:string; terms:string; deposit_bps:number; options:unknown[]; currency:string;
 attachments:AttachmentRef[]; recipient_plan:Recipient[]; section_conditions:SectionConditions|string;
 document:ProposalDocument; payment_terms:unknown; client_locale?:string;
}

export function newDraftWrites(db:D1Database,a:Actor,row:Draft,at:number){
 const {id,client_id,title,scope,terms,deposit_bps,options,currency,attachments,recipient_plan,section_conditions,payment_terms}=row
 return [
  db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,terms,version,revision,status,deposit_bps,options,
   prepared_by,created_at,currency,sales_owner_id,sales_owner_name,attachments,recipient_plan,section_conditions,document,payment_terms)
   VALUES(?,?,?,?,?,1,1,'draft',?,?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(id,client_id,title,scope,terms,deposit_bps,JSON.stringify(options),a.email,at,currency,a.id,a.email,
    JSON.stringify(attachments),JSON.stringify(recipient_plan),typeof section_conditions==='string'?section_conditions:JSON.stringify(section_conditions),
    JSON.stringify(documentOf(row)),payment_terms?JSON.stringify(payment_terms):null),
  db.prepare('INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,1,?,?,?,?)')
   .bind(id,JSON.stringify(snapshot({...row,revision:1})),a.email,at,currency),
 ]
}
