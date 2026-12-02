import { Buffer } from 'node:buffer'
import { unzipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import { canonicalJson, sha256, type Json, type SourceArtifact, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { extractText, getDocumentProxy } from 'unpdf'
import { parseBusinessCsv } from './business-csv'
import { fail } from './errors'
import { mappedProposifyReport, proposifyOmissions, type DocumentReview } from './proposify-export'

export const documentNamespace = 'platter.exported-documents.v1'
export type UploadedDocument = { filename: string; sha256: string; bytes: Uint8Array }
const activityTitle = 'document name', activityCreated = 'created date (utc+0)'
const normalized = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
type Pdf = { id: string; sha256: string; filename: string; title: string; client: string; date: string; pages: number;
 signatureEvidence: { kind: string; page: number; text: string }[]; sources: string[]; base64: string }
type ReportRow = { id: string; source: string; line: number; title: string; client: string; date: string; fields: Record<string,string>; candidates: string[]; selected: string | null; evidence?: Record<string,string>; requiresChoice?: boolean; pandaDocActivity?: boolean }
export async function documentSource(uploads: UploadedDocument[], choices: Record<string,string>, moveinId: string, review?: DocumentReview, folderOwner?:string) {
 const artifacts: SourceArtifact[] = [], pdfs = new Map<string,Pdf>(), rows: ReportRow[] = [], seenReports = new Set<string>(), unmapped: string[] = review?[...proposifyOmissions]:[]
 let expanded = 0, duplicateDocuments = 0, mappingRequired = false
 const reportColumns: string[] = []
 const excluded: { entity: string; id: string; reason: string }[] = []
 let pdfEntries = 0, activityEntries = 0
 const folders=new Map<string,any>(),folderId=(path:string)=>'pd_folder_'+sha256(moveinId+':'+path).slice(0,40)
 const mailboxes = (text:string) => text.toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) ?? []
 const pdfMailboxes = new Map<string,Set<string>>()
 const pdfTotals = new Map<string,string>()
 const pdfFolders = new Map<string,Set<string>>()
 const workspaces = new Set<string>()
 function retainFolders(path:string) {
  if (!folderOwner || !path) return
  let parent = ''
  for (const name of path.split('/')) {
   const current = parent ? parent+'/'+name : name
   if (!folders.has(current)) folders.set(current,{id:folderId(current),name,version:1,updated_by:folderOwner,updated_at:0,parent_id:parent?folderId(parent):null,owner_id:folderOwner,movein_id:moveinId})
   parent=current
  }
 }
 const artifact = (name: string, bytes: Uint8Array) => {
  artifacts.push({ name, sha256: sha256(bytes), size: bytes.length, original: { status: 'available', base64: Buffer.from(bytes).toString('base64') } })
 }
 const read = async (filename: string, bytes: Uint8Array, source: string) => {
  if (/\.pdf$/i.test(filename)) {
   pdfEntries++
   const hash = sha256(bytes), previous = pdfs.get(hash)
   const path = filename.split('/').slice(0,-1).join('/')
   if (folderOwner && path) {
    const ids = pdfFolders.get(hash) ?? new Set<string>()
    ids.add(folderId(path))
    pdfFolders.set(hash,ids)
   }
   if (previous) { previous.sources.push(source); duplicateDocuments++; excluded.push({entity:'pdfs',id:source,reason:'duplicate_pdf_bytes'}); return }
   let pdf
   try { pdf = await PDFDocument.load(bytes) } catch { fail('invalid_pdf',400,'Upload a readable, unencrypted PDF: '+filename) }
   if (!pdf.getPageCount() || pdf.getPageCount()>100) fail('invalid_pdf',400,'PDFs may contain up to 100 pages')
   // Source evidence only. No certificate is represented as cryptographically validated.
   const signatureEvidence: Pdf['signatureEvidence'] = []
   let text = ''
   const proxy = await getDocumentProxy(new Uint8Array(bytes))
   try {
    const pages = await extractText(proxy,{mergePages:false})
    text = pages.text.join('\n')
    for (const [i,page] of pages.text.entries()) {
     const match = folderOwner
      ? page.trimStart().match(/^(?:certificate of completion|(?:e[- ]?)?signature certificate|signature page)(?=\s*(?:\d+\s*)?(?:\n|$))/i)
      : page.match(/certificate of completion|signature certificate|e.?signature certificate|signature page/i)
     if (match) signatureEvidence.push({kind:/certificate/i.test(match[0])?'certificate':'signature-page',page:i+1,text:match[0]})
    }
   } catch { fail('invalid_pdf',400,'The PDF text could not be read: '+filename) } finally { await proxy.destroy() }

   const title = pdf.getTitle()?.trim() || filename.split('/').at(-1)!.replace(/\.pdf$/i,'')
   if (folderOwner) {
    const recipients=text.split(/\r?\n/).filter(line=>/^\s*Recipients?:/i.test(line)).flatMap(mailboxes)
    pdfMailboxes.set(hash,new Set(recipients))
    const totals=[...text.matchAll(/^(?:Proposal value|Grand total|Total):[ \t]*([+-]?\d+(?:\.\d+)?)[ \t]+([A-Z]{3})[ \t]*$/gmi)]
    if (totals.length===1) pdfTotals.set(hash,totals[0][1]+' '+totals[0][2].toUpperCase())
   }
   const client = text.match(/Client:\s*([^\r\n]+?)(?=\s+(?:Date|Status|Title|Document):|[\r\n]|$)/i)?.[1]?.trim() || pdf.getSubject()?.trim() || ''
   const date = text.match(/Date:\s*(\d{4}-\d{2}-\d{2})/)?.[1] || pdf.getCreationDate()?.toISOString().slice(0,10) || ''
   pdfs.set(hash,{id:hash,sha256:hash,filename,title,client,date,pages:pdf.getPageCount(),signatureEvidence,sources:[source],base64:Buffer.from(bytes).toString('base64')})
   artifact('documents/'+hash+'.pdf',bytes)
  } else if (/\.csv$/i.test(filename)) {
   const reportHash=sha256(bytes), repeated=seenReports.has(reportHash)
   if (repeated && !folderOwner) return
   const parsed = parseBusinessCsv(Buffer.from(bytes).toString('utf8'),',')
   if (folderOwner) {
    activityEntries+=parsed.rows.length
    const headers=parsed.headers.map(normalized)
    const workspace=headers.indexOf('workspace'), url=headers.indexOf('document url'), recipients=headers.indexOf('document recipients')
    for (const [index,row] of parsed.rows.entries()) {
     if (workspace>=0 && row.cells[workspace].trim()) workspaces.add(row.cells[workspace].trim())
     if (workspaces.size>1) fail('mixed_workspace_report',400,'Supply an activity report for one workspace')
     const id=repeated ? source+':'+row.line : reportHash+':'+(index+1)
     if (row.cells[url]) excluded.push({entity:'links',id,reason:'pandadoc_link_cannot_authorize_platter_access'})
     if (row.cells[recipients]) excluded.push({entity:'recipientAccess',id,reason:'activity_report_does_not_export_recipient_credentials'})
    }
   }
   if (repeated) {
    for (const row of parsed.rows) excluded.push({entity:'activityRows',id:source+':'+row.line,reason:'duplicate_report_bytes'})
    return
   }
   seenReports.add(reportHash)
   for (const header of parsed.headers) if (!reportColumns.includes(header)) reportColumns.push(header)
   if (review) {
    if (!mappedProposifyReport(parsed.headers,parsed.rows[0].cells,review)) { mappingRequired=true;unmapped.push(source+': explicitly map every Proposify report column');return }
    for (const [i,row] of parsed.rows.entries()) {
     const evidence=mappedProposifyReport(parsed.headers,row.cells,review)!
     rows.push({id:sha256(bytes)+':'+(i+1),source,line:row.line,title:evidence.title,client:evidence.client,date:evidence.createdDate,evidence,fields:Object.fromEntries(parsed.headers.map((h,i)=>[h,row.cells[i]])),candidates:[],selected:null})
    }
    return
   }
   if (folderOwner && parsed.headers.some(h => normalized(h) === activityCreated)) {
    const title = parsed.headers.findIndex(h => normalized(h) === activityTitle)
    const date = parsed.headers.findIndex(h => normalized(h) === activityCreated)
    if (title < 0) fail('invalid_pandadoc_report',400,'PandaDoc activity CSV needs the Document name column')
    for (const [i,row] of parsed.rows.entries()) rows.push({
     id:sha256(bytes)+':'+(i+1),source,line:row.line,title:row.cells[title],client:'',date:row.cells[date],
     fields:Object.fromEntries(parsed.headers.map((h,j)=>[h,row.cells[j]])),candidates:[],selected:null,pandaDocActivity:true
    })
    return
   }
   const aliases = {title:['title','document name','proposal name','name'],client:['client','client name'],date:['date','created date','created on']}
   const columns = Object.fromEntries(Object.entries(aliases).map(([key,names])=>[key,parsed.headers.findIndex(h=>names.includes(normalized(h)))]))
   if (Object.values(columns).some(i=>i<0)) {
    unmapped.push(source+': report needs Title, Client and Date columns')
    if (folderOwner) for (const row of parsed.rows) excluded.push({entity:'activityRows',id:source+':'+row.line,reason:'unsupported_report_columns'})
    return
   }
   for (const [i,row] of parsed.rows.entries()) rows.push({id:sha256(bytes)+':'+(i+1),source,line:row.line,
    title:row.cells[columns.title],client:row.cells[columns.client],date:row.cells[columns.date],
    fields:Object.fromEntries(parsed.headers.map((h,i)=>[h,row.cells[i]])),candidates:[],selected:null})
  } else { unmapped.push(source); excluded.push({entity:'zipFiles',id:source,reason:'unsupported_export_file_type'}) }
 }
 for (const upload of uploads) {
  artifact('uploads/'+upload.sha256+'/'+upload.filename,upload.bytes)
  if (/\.zip$/i.test(upload.filename)) {
   let files: Record<string,Uint8Array>
   try {
    let entries=0
    const paths = new Set<string>()
    files=unzipSync(upload.bytes,{filter:file=>{
     if (++entries>600 || file.originalSize>5*1024*1024 || (expanded+=file.originalSize)>20*1024*1024) throw Error('Archive too large')
     if (file.name.split('/').some(p=>p==='..') || file.name.startsWith('/') || file.name.includes('\\')) throw Error('Unsafe archive path')
     if (folderOwner && paths.has(file.name)) throw Error('Duplicate archive path: '+file.name)
     paths.add(file.name)
     if (folderOwner) retainFolders(file.name.split('/').slice(0,-1).join('/'))
     return !file.name.endsWith('/')
    }})
   } catch (error) {
    const message = error instanceof Error && error.message.startsWith('Duplicate archive path:') ? ' '+error.message : ''
    fail('invalid_zip',400,'Choose a readable ZIP with distinct paths, at most 600 entries, 5 MiB per file and 20 MiB expanded in total.'+message)
   }
   for (const [name,bytes] of Object.entries(files)) await read(name,bytes,upload.filename+': '+name)
  } else await read(upload.filename,upload.bytes,upload.filename)
 }
 const documents=[...pdfs.values()].sort((a,b)=>a.id.localeCompare(b.id))
 if(review?.templateDocument&&!documents.some(p=>p.id===review.templateDocument&&!p.signatureEvidence.length))fail('invalid_template_source',409,'Identify a separate unsigned template PDF; signed-source originals cannot become templates')
 const activityTitleCounts = new Map<string,number>()
 for (const row of rows.filter(r=>r.pandaDocActivity)) {
  const title=normalized(row.title)
  activityTitleCounts.set(title,(activityTitleCounts.get(title)??0)+1)
 }
 for (const row of rows) {
  row.candidates=documents.filter(p=>p.id!==review?.templateDocument&&normalized(p.title)===normalized(row.title)&&(row.pandaDocActivity||((!p.client||normalized(p.client)===normalized(row.client))&&(!p.date||p.date===row.date)))).map(p=>p.id)
  if (row.pandaDocActivity && row.candidates.length) {
   const fields=Object.fromEntries(Object.entries(row.fields).map(([key,value])=>[normalized(key),value]))
   const addresses = mailboxes(fields['document recipients'] ?? '')
   const amount=fields.total?.trim(), currency=fields['total currency']?.trim().toUpperCase()
   const sameTotal=(!amount && !currency) || pdfTotals.get(row.candidates[0])===amount+' '+currency
   const corroborated = row.candidates.length===1 && addresses.length>0 &&
    pdfMailboxes.get(row.candidates[0])?.size===new Set(addresses).size &&
    addresses.every(address=>pdfMailboxes.get(row.candidates[0])?.has(address))
   if (!corroborated || !sameTotal || (activityTitleCounts.get(normalized(row.title))??0)>1) row.requiresChoice=true
  }
  if(review&&row.candidates.length===0){row.candidates=documents.filter(p=>p.id!==review.templateDocument).map(p=>p.id);row.requiresChoice=true}
  if (Object.hasOwn(choices,row.id) && choices[row.id]!=='unmapped' && !row.candidates.includes(choices[row.id])) fail('invalid_report_choice',409,'Choose a PDF offered for this report row')
  row.selected=choices[row.id]==='unmapped'?null:choices[row.id] || (row.candidates.length===1&&!row.requiresChoice?row.candidates[0]:null)
 }
 if (Object.keys(choices).some(key=>!rows.some(row=>row.id===key))) fail('invalid_report_choice',409,'Preview the current report rows again')
 const selected=rows.filter(r=>r.selected).map(r=>r.selected)
 const conflicts=rows.filter(r=>(r.candidates.length>1||r.requiresChoice)&&!Object.hasOwn(choices,r.id))
 if (new Set(selected).size!==selected.length) fail('duplicate_report_choice',409,'Each PDF can match only one report row; mark extra rows unmapped')
 const folderRows=[...folders.values()].sort((a,b)=>{const depth=(id:string):number=>{const row=[...folders.values()].find(f=>f.id===id);return row?.parent_id?1+depth(row.parent_id):0};return depth(a.id)-depth(b.id)||a.id.localeCompare(b.id)})
 if(review?.templateDocument&&rows.some(r=>normalized(r.title)===normalized(documents.find(p=>p.id===review.templateDocument)!.title)))fail('invalid_template_source',409,'The template must be separate from the report proposals')
 const counts: Record<string,{ in: number; carried: number; reportedNotCarried: number }> = {}
 if (folderOwner) {
  for (const row of rows.filter(row=>!row.selected)) {
   const reason=row.candidates.length ? 'pdf_match_ambiguous_or_held' : row.fields['Removed date (UTC+0)'] ? 'removed_without_pdf' : 'no_matching_pdf'
   excluded.push({entity:'activityRows',id:row.id,reason})
  }
  const add=(entity:string,input:number,carried:number)=>{counts[entity]={in:input,carried,reportedNotCarried:input-carried}}
  add('pdfs',pdfEntries,documents.length)
  add('folders',folderRows.length,folderRows.length)
  add('activityRows',activityEntries,rows.filter(row=>row.selected).length)
  for (const entity of ['zipFiles','links','recipientAccess']) add(entity,excluded.filter(row=>row.entity===entity).length,0)
 }
 const retainedAgreement = (pdf:Pdf) => folderOwner
  ? pdf.signatureEvidence.some(evidence=>evidence.kind==='certificate') : pdf.signatureEvidence.length>0
 const report={...(folderOwner?{counts,findings:excluded}:{}),folders:folderRows.length,provider:review?'proposify':folderOwner?'pandadoc':'generic',reportColumns,mappingRequired,configuration:review??null,templates:review?.templateDocument?[{id:review.templateDocument,label:'rebuild in the editor'}]:[],arrived:documents.filter(retainedAgreement).length,
  held:documents.filter(p=>!retainedAgreement(p)).length+conflicts.length,
  unmapped:unmapped.length+rows.filter(r=>!r.selected&&!conflicts.includes(r)).length,
  duplicateDocuments,unmappedItems:unmapped,rows,
  notes:['Signature pages and certificates are source evidence, not validated signatures.','Open documents are retained read-only for review; reissue and editable conversion are not available here.','Attachments, roles, formulas, omitted images, comments, analytics and audit events beyond the supplied certificate are not reconstructed.',...(folderOwner?['PandaDoc excludes attached and collected files from the bulk ZIP. Historical report links and recipient fields do not grant private access.']:[])]}
 if(folderRows.length)artifact('reviewed-folders.json',Buffer.from(canonicalJson({folders:folderRows})))
 artifact('reviewed-report-choices.json',Buffer.from(canonicalJson({choices,report,review:review??null})))
 const source: SourceBundle={artifacts,diagnostics:conflicts.map(r=>({severity:'error',code:'ambiguous_report',message:'Choose a PDF for report row '+r.line,location:{artifact:r.source,row:r.line}})),
  records:[...(folderRows.length?[{namespace:documentNamespace,kind:'folders',sourceId:moveinId,payload:{value:{folders:folderRows}} as unknown as Json,payloadHash:sha256(canonicalJson({value:{folders:folderRows}})),artifactHash:sha256(canonicalJson({folders:folderRows})),location:{artifact:'reviewed-folders.json'}}]:[]),...documents.map(p=>{
   const {base64,...metadata}=p
   const value={...metadata,moveinId,...(folderOwner?{folderIds:[...(pdfFolders.get(p.id)??[])]}:{}),provider:review?'proposify':'generic',disposition:p.id===review?.templateDocument?'held-template':retainedAgreement(p)?'retained-agreement':'held-open-document',report:rows.find(r=>r.selected===p.id)?.fields??null,...(review||folderOwner?{sourceEvidence:rows.find(r=>r.selected===p.id)?.[review?'evidence':'fields']??null}:{})}
   const payload={value}
   return {namespace:documentNamespace,kind:'documents',sourceId:p.id,payload:payload as unknown as Json,payloadHash:sha256(canonicalJson(payload)),artifactHash:p.sha256,location:{artifact:'documents/'+p.sha256+'.pdf'}}
  })]}
 return {source,documents:documents.map(({base64,...p})=>p),report,canApply:conflicts.length===0&&!mappingRequired}
}
