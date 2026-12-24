# Move in business records

Bring an existing client list into Platter with a reviewed CSV import. Open
**Import** in your installed app as the owner.

## Move in with an agent

An agent with `movein.read`, `movein.manage` and `clients.write` can move a company from PandaDoc's own export
files, from what [Proposify lets a company take out](#from-proposify), from Qwilr's Pages CSV, or from
[DocuSign's reports, with offers written in Word](#move-in-from-docusign-with-offers-written-in-word). It calls
`platter.movein.status` first, with `from` naming the product, and follows the steps there.

| Upload as | File | What arrives |
| --- | --- | --- |
| `contacts` | The contacts CSV its support team sends | Contacts, companies and one client for each person with an email |
| `catalog` | Catalog CSV | Every row as a record, and the price list in the workspace currency |
| `templates` | One Word file for each template | Your personal templates, with prices linked to the price list |
| `documents` | The full documents report CSV with the bulk PDF ZIPs | Every report row and PDF, read-only |
| `documents` with `from: Qwilr` | Qwilr's Pages CSV, one file | Every page with its status and value, read-only |

**None of these ways in has been tried with a real export.** Each was tried with invented files laid out as the old
product's own help pages describe, so compare before you rely on it:

| From | Tried with | Compare first |
| --- | --- | --- |
| PandaDoc | One invented agency's four files | The dates, the recipient of each open document and the PDF beside each row |
| Proposify | An invented documents table, because Proposify does not publish its columns, with a fee list and PDFs | Which column is which, the stage, the currency and the closing day of each open offer |
| Qwilr | An invented Pages CSV | Which client each live page belongs to |
| DocuSign | Invented envelope and recipient reports with PDFs | The dates, and who has already signed an open envelope |
| Ignition, Better Proposals and other files on the **Import** page | Invented files | The counts, the amounts and a few records of each kind |

Take ten rows, open and signed ones among them, and hold them beside the old product before you apply the preview. Keep
the old account open until everything agrees. If something differs, undo that move-in and go on in the old product.

For each one the agent uploads the file, previews it, looks, and applies that exact preview.
`proof.equal` then says whether the counts and money here equal the files. Undo takes one move-in back
until later work depends on it. After that the same file can be uploaded and imported again.

**What the exports leave out.** Ask the company who asked not to be emailed, who already signed a half-signed
document, and which deposits are due. `platter.clients.stop` records the first. `notes` on a documents preview
keep the rest with the document, through later reports, until its status moves on.
Ask two more things on the first day. Does the company sell in more than one currency? Every new offer here is in
the workspace currency, so an offer in another one stays in the old product. Who else works in the old product? They
need to know who asked not to be emailed, that new offers go from Platter, and not to rename a document there.

**From Qwilr.** Upload the Pages CSV again when a page changes there: only the pages that changed come in, and the
preview shows the status before. The CSV names no buyer until someone accepts, so an open page is matched to a client
by the name in its title. A title without the client's name matches nobody, so read each open page yourself. An
accepted total includes tax, a page value may not, and a retainer's total holds all its months, so do not add them up.
The CSV says nothing about the monthly part of a retainer,
which signed deals still run or what was paid. List each running fee with its end and who collects it, from the
accepted pages and the company's books, and ask about any that is in only one of them, such as a fee paid by card
through QwilrPay. Bill each in one place only: Platter bills none of them. `notes` are for the other products and are
refused here. Page links stop working when the Qwilr account closes. Qwilr's public help does
not say what then happens to card charges that still run: ask Qwilr how they end before the account does. The moved pages are listed under **Import**, not
under **Proposals**, which starts at 0. The owner imports page PDFs there too.

**A lower price or a cancelled job there.** A moved document is a read-only record, so `platter.agreements.change`
cannot act on it. Record the change in the old product. Then upload the report to a new move-in and preview it with a note on
that document. The new note replaces the old one, so say in it anything still to be paid. Lists of open offers and
payments due show the old product's last status and total, not what the buyer owes now.

**Do not email.** People on this list get no offer, revised offer, reminder, request for items or withdrawal notice by
email, from an agent or a person. Codes that a person asks for, answers to their own questions and notices about their
own payment still go. A signed copy is held after a stop recorded in Platter itself: it shows the reason, and a person
downloads it and passes it on. It goes after a stop said to another tool or to the mail service.
They can still get an offer from a person: **Make the client link without email** on the approved proposal freezes the
offer and sends nothing. The person passes the link on, starts **In-person signing**, or prints the PDF and uploads the
signed copy. An agent cannot do this.
Someone the mail service refuses for good joins the same list. The owner sees it on **Clients** and only the owner can
lift it. Lifting it here does not change the mail service's own list. The list goes into an export and comes back
with an import.

**What a past month would have looked like here.** Once the documents report is imported, `platter.movein.compare`
replays the offers in it through this workspace's closing dates, reminder days, quiet hours and
do-not-email list, and adds up the price lines in their PDFs again. Pass `from` and `to` as days in the workspace's time zone, or neither for last calendar month. The answer puts what the old
product recorded beside what Platter would have done. Every offer looked at stands in one line: signed in these days,
signed later, declined, ran out, still open or ended another way. So the lines add up to the first one. It names the worst cases without naming a person, says where the old product did
better, and lists what it cannot show. Its `url` opens **If you had already switched**, where the owner sees every offer.
A total is worked out again only from a retained PDF whose table reads Name, Price, QTY and Subtotal and adds up as
printed. Any other total is counted as not worked out, with the reason: added tax, a price that repeats or another
currency. An offer that ran out in PandaDoc and was opened again there is counted apart. The report shows one sent
day for an offer that was changed and sent again, so Platter may have closed it later than shown. Up to 200 PDFs from 8 move-ins are read at once, newest first.
PandaDoc's export does not hold the reminders it sent, so that side stays empty. Reading it changes nothing, and the
imported agreements stay in PandaDoc.

**Going back.** Start new offers in the old product again. Its repeating fees go on where they are billed now, and a
fee agreed in Platter stays in the books. An offer sent from Platter
stays open, with any reminders a person said yes to, until it is signed, closes or is withdrawn, so a buyer can still
sign it here after the switch. Before the same work goes out from the other product, withdraw it here with
**Withdraw proposal**, so that nobody can sign both. Whoever withdraws it chooses whether the buyer gets a notice.
Offers signed in Platter, with their payments, finish in Platter, so keep it until they are paid. They do
not move to the old product. **Import**, then **All records**, gives the owner clients, prices, proposals, payments
and signed agreements as CSV and PDF files. The agent does not see that download: `READ-ME.txt` in it names each file.

**Taking people elsewhere.** **Clients > Download people CSV** gives the owner every client and imported contact once,
with `Do not email` and the reason beside anyone on that list. Bring that list to the next product before it sends
anything. The full backup from `rer export` can only be put back into Platter.

**While both products run.** Offers already with a buyer finish in the old product, with its links, reminders,
signatures and payments. Every new offer goes from Platter. Platter never sends, reminds or bills an offer it
brought over. The do-not-email list here does not reach the old product: `platter.movein.status` marks each open offer to
somebody on it with `askedNotToBeEmailed`, and a person switches off its reminders there. Looking before a send names any offer the same buyer still has open there, or has already accepted there. Upload the report
again when something changes there: only changed rows come in. Whether the old account ends is the owner's choice. Do not
close it before nothing is open, no payment is due there and every PDF is here.

**What a person does.** The owner chooses the workspace currency before the first price or template, because it
cannot change later. Someone with the login of the old product downloads the files, cancels scheduled documents there and
agrees the day it stops.

**Limits.** 5 MiB for each file, 20 MiB and 32 files for each move-in, and 1,000 rows for each contacts or catalog
file. Use several move-ins for more. An agent sends a whole file in one call. If a person must approve uploads,
it sends parts of up to 1,300,000 bytes, because a call that waits for a person can hold about 1.8 MB.
Catalog images, comments, attachments, collected files, reminder settings and
reading history do not come over. The report's columns and statuses follow PandaDoc's documentation. Dates and the
recipient column are read in the forms its exports are known to use, and anything unreadable is listed, not guessed.

### From Proposify

The path is the same. The agent names `from: Proposify` on the first file of each move-in and sends the files as the
company got them.

| Upload as | What the company has | What arrives |
| --- | --- | --- |
| `contacts` | Its own address book as CSV. Proposify documents no contact download | Contacts, companies and one client for each person with an email |
| `catalog` | The fee list as CSV, laid out as Proposify's fee import | Every fee as a record, and the price list. A fee without a SKU gets one from its name |
| `documents` | The documents table under **Reports** as CSV, with the PDF of each signed and open document | Every row and PDF, read-only |

Proposify does not publish the column names of that table. The first preview lists them and changes nothing. The agent
then says in `columns` which one holds the title, stage, client, amount and each date, in `dateOrder` how days are
written, and in `currency` what the amounts are in. An amount that names another currency itself, such as €4,800.00,
is counted in that one, and the preview lists it. A stage it does not know counts as still with the buyer.

PDFs are downloaded one at a time there, so put them together in ZIP files. Two PDFs with the same file name are told
apart by the client written in them. A won document whose PDF shows no signature
is named in the preview. A document without an id is recognised by its title, client, contact and creation day. One
renamed there looks like a new one: the preview then lists the open offer that is not in this table, and the agent says
in `sameAs` which row it is now. Later tables remember it.

An owner who brings the table in on the **Import** page gets the same reading: every row is kept, with or without its
PDF, and an offer still open there is named before a second one goes to that client. The page does not ask for an email
column, so it knows the client by name.

Templates do not come over, and neither do library sections. Copy their text into templates here. A signed job from
Proposify is a record here: Platter does not follow its payments. Bill it, chase it and note what arrives where you
did before. Whether a fee is optional is
kept in its record, not in the price list. A fee that repeats without saying how often stays a record only: write
Monthly, Quarterly or Annually beside it in the file to price it.

An offer marked lost there by mistake leaves the open ones in the next table. Put it right there or offer the work
again from Platter, never both, and say in a note on the old one which offer replaces it.

**If you leave Proposify for good.** You can also keep it beside Platter, or go back to it. Open offers stay valid there and the client's old link keeps working only while the account
is open. Closing the account deletes its documents. Keep it until no offer is open there, no payment is due there and
every PDF is here.

### Move in from DocuSign, with offers written in Word

DocuSign signs documents. It holds no price list and no amounts, so a move from it has two halves: what DocuSign
knows, and what the company keeps itself. The agent names `from: DocuSign`. A DocuSign report is also recognised by
its columns.

| Upload as | File | What arrives |
| --- | --- | --- |
| `documents` | **Envelope Report** and **Envelope Recipient Report** (CSV) with the ZIPs of completed and open PDFs, all unchanged in one move-in | Every envelope with its status, who has signed, when it runs out and its PDF, read-only |
| `contacts` | People from the address book, as a CSV with the headings `platter.movein.status` lists, separated by commas or semicolons | Contacts, and one client for each email. For two people who share an email, write one row with both names: the preview refuses a second row with that email |
| `catalog` | The current prices from the spreadsheet, as a CSV with the headings listed there | The price list |

First the owner chooses the workspace currency in Settings, because it starts as US dollars and cannot change after
the first price, template or proposal. Until then a price list in another currency comes in without usable prices.

Before exporting the Envelope Report, set its dates to cover the whole time the account was used and add the columns
**Status**, **Recipient Email** and **Expiration Date**. Download the PDFs with their certificate of completion.
A report over 1,000 rows needs more than one export and move-in. The owner can also choose the same files on
**Import**, as other exported documents.

A PDF finds its envelope by the envelope ID written in it, then by name. Dates are read in the workspace's time
zone, because the report names none. If nothing in a file says whether the day or the month comes first, its dates stay
as written and are listed. Amounts stay unknown, never zero. A company that keeps them elsewhere can add the columns
**Total** and **Total currency** to the Envelope Report, or put them in notes.

**What does not come along.** Amounts, deposits, what is still due, and anything DocuSign never saw: offers sent as a
PDF by email, signed on paper, or not sent yet. Put these in notes, also on envelopes that are already signed, or
write the open ones again as new offers. Platter never adds up amounts signed in DocuSign: a sum in a note is not in
any total here, also not in what came in between two days. Keep the company's own list of them until they are paid.

**Envelopes already with a buyer** finish in DocuSign, which voids them on their expiration date. Leave one there when
somebody has already signed it: voiding it makes that person sign again. To offer the same work from Platter, go in
this order: write and approve the new offer, look in DocuSign that nobody has signed, void the envelope there, see it
as Voided, then send the new offer. Upload both reports again when something changes: only that comes in.

**A client who wants no email** gets the offer from a person: **Make the client link without email** on the approved
proposal, or its PDF on paper, whose signed copy the person uploads. An agent can do neither.

**VAT at a reduced rate.** A line that names no rate is at the standard one. A company whose usual work is at the reduced
rate needs `reduced` on every such line.

**The name your clients see.** The top line and browser tab of the client page and the first line of the invitation email
name your company: the `name` in [src/branding.json](ADAPT.md) of your installation or, while that still says Platter, the
company name your Business sent. With neither, the page says Platter and the email names nobody. Look at **Preview client page** before you approve the first offer,
because a change to an offer needs a new approval. **Brand kit** sets the name inside one offer's document.

## Reviewed PandaDoc move-in (`MIG-001`)

Choose **PandaDoc Word or fixed PDF templates** or **PandaDoc Word library sections**
on Import. Word headings become editable blocks, supported tokens become variables,
and quote rows keep their exact source quantities and prices. A unique matching
SKU links a row to its catalog record. Duplicate SKUs and unknown explicit SKUs
stay unmatched; a different item with the same name never substitutes for them.
Heading 1 sections split a library download into independent items. PDF templates
remain fixed pages and require a Word download for editing.

You may upload PandaDoc catalog and support-provided contact CSV files in the
same reviewed content batch. Catalog records are prepared before Word conversion,
so the preview shows links to those exact records. Supply explicit company IDs
for named companies in the contact file. The journal retains every original,
source hash, output reference and unmapped column. Bundle components and custom
columns remain metadata; native priced bundle promotion remains unavailable.
Imported metadata never activates prices or collection. URL images are never
acquired here. Applying without them requires the batch's explicit omission
choice, and their records remain marked as not fetched.

Choose **PandaDoc bulk PDF documents and folders** to preserve an exported folder
hierarchy as private native proposal folders. Completed PDFs retain their exact
certificate pages. Open PDFs remain read-only originals. Under an open original,
**Prepare a new draft** reviews a newly selected client, scope, price and deposit.
Confirm that you will void the old offer before creating the independent fixed-page
draft. Its source link and folder remain recorded. No old recipient, approval,
signature, payment, reminder or sending authority is copied. Ordinary fresh
approval and human sending are required. Editable Word reissue is still omitted.

All these commands require the current importing owner. Repeated source files
create no further outputs. Undo removes unchanged unused outputs and folders;
new drafts, catalog promotions, later edits or other dependencies preserve their
sources. Archives retain the exact originals, output records, folder hierarchy
and journal, with usable undo after a fresh owner sign-in and no restored outbound
authority. Provider enrichment, source roles and fields, automatic open-document
draft creation and full PandaDoc qualification remain unfinished. The qualified
Base image egress boundary and existing recipient-authority holds remain in force.

## Exported documents and report CSVs (`MIG-007`)

Use **Move in exported documents** on Import. Name a move-in, then add PDF files,
bulk ZIP downloads and report CSVs to it. You can return after signing in again:
select an interrupted file and **Upload or resume files** continues from its
saved byte offset. Repeated uploads of the same bytes are reused. Files are
limited to 5 MiB each and 20 MiB per move-in; ZIPs retain their original paths as
source evidence and allow up to 600 entries with 20 MiB expanded in total.

Report CSVs use **Title, Client, Date** columns, with dates in YYYY-MM-DD form.
The equivalent Document name, Client name and Created date headers are accepted.
All additional columns, such as status and value, remain source metadata.
PDF titles use their recorded title or filename. Recorded client and date
metadata narrow matches when present. Ambiguous rows need an explicit PDF choice
or **Leave this row unmapped**, followed by **Review report matches**.

The preview reports arrived agreements, items held for review, unmapped items
and duplicate PDFs. Certificate and signature-page text is recorded with its
source page; this recognition does not validate a signature. Completed files
are retained as read-only agreements. PDFs without that evidence remain
read-only open documents held for review. Every original download is
byte-identical, with its SHA-256 available under source evidence.

**Apply reviewed document move-in** binds all uploaded bytes and report choices.
Adding a file or changing a choice needs a fresh preview. After apply, the
move-in is frozen; use another move-in for more files. A later import holds
already retained documents rather than replacing them. The journal retains
original ZIPs, PDFs, report files, reviewed choices and each native change.
**Undo document move-in** removes unchanged imported documents and refuses while
a dependent proposal uses an original. Completed imports, exact originals,
reports, journals and working undo survive RER archives; staged upload transport
is local and is not restored.

This slice creates no client invitations, editable templates, native folders,
catalog items, contacts, payments or provider actions. Open-document reissue,
combined template and library conversion, catalog and contact integration,
provider enrichment and qualification of every incumbent's exports remain
unfinished. CSV image handling keeps the existing explicit failure and owner
choice to apply without images.

## Ignition Proposals CSV (`MIG-004`)

In Ignition, open **Proposals**, select **All** or the filters you need, and
choose **Export → Proposals** for one row per proposal. Ignition emails the CSV.
In Platter, open **Import → Move in Ignition proposals**, name the move-in and
upload that file. Choose **Preview Ignition proposals**, review the rows and any
line-specific skips, then **Apply reviewed Ignition proposals**. Use **Continue
Ignition move-in** until complete. Each move-in takes one UTF-8 CSV, up to 2 MB
and 1,000 data rows. [Ignition export guide](https://support.ignitionapp.com/en/articles/6327382-exporting-your-proposals-results).

**Retained Ignition proposals** shows read-only history with source statuses,
client names, dates and minimum values. Open **Source fields** on a proposal to
see the other CSV columns, including services, payment settings and client
tags. Dates and amounts keep their original text. Platter omits the **Client
Proposal View Link** and reports each affected row. When the CSV contains any
of these links, Platter records the file's SHA-256 and withholds the original
bytes from the journal and archives. Keep your own secure copy. The journal
offers the byte-identical download for exports without client proposal links.

The journal supports undo. Each owner gets one record per Ignition proposal
slug. Overlapping exports skip retained proposals and add new ones. Finish a
move-in already in progress before applying another. This export supplies
proposal history. Signed documents, editable offers, standalone client and
service records, and billing schedules require separate source data.

## Better Proposals exported files (`MIG-003`)

Choose **Better Proposals exported files** as the export source when starting a
move-in. Upload up to 30 downloaded proposal PDFs and a contacts CSV, within the
same 20-MiB total limit. Select the contacts file and explicitly review its
column mapping. For example, a file with Contact ID, Given name, Family name,
Company ID, Company, Job title and Telephone columns can use:

```json
{"delimiter":",","columns":{"contact_id":"Contact ID","first_name":"Given name","last_name":"Family name","company_id":"Company ID","company_name":"Company","title":"Job title","phone":"Telephone"},"companyIds":{}}
```

The original CSV and every supplied column remain in custody. Company IDs are
explicit; names never merge contacts. The preview holds ambiguous identities
until you retain a specific source contact or leave it held. Review each PDF's
contact binding explicitly, or leave the document held without a binding. Open
documents remain read-only even when bound. Signature-page text is source
evidence and does not establish signature validity.

**Review contact bindings**, then **Apply reviewed document move-in** to bind the
exact files, columns, identity choices and PDF bindings. The report separately
lists arrived agreements, held documents, retained and held contacts, companies
and unmapped columns. Continue the bounded import from its saved history after
signing in again. Repeated apply never creates duplicate outputs. The journal
retains the original PDFs and CSV, reviewed choices and source provenance.

One undo covers the document and contact outputs. A dependent proposal or later
contact edit refuses undo before any output is removed; unchanged outputs reverse
in dependency order. Completed custody and working undo survive an RER archive.
This owner-only file path creates no invitations, signing or sending authority,
provider calls or image requests. API import and enrichment, template and library
conversion, priced catalog adoption, open-document reissue, recipient roles and
full incumbent qualification remain unfinished.

## Qwilr Pages CSV

As a Qwilr account admin, open **Analytics → Export data → Pages**, choose a
folder or the whole account and a creation-date range, then save the emailed CSV.
In Platter, open **Import → Move in exported documents**, select **Qwilr Pages CSV**
as the export source and start a move-in. Upload the CSV (up to 2 MB and 1,000
rows), preview the pages and skipped rows, then **Apply reviewed Qwilr pages**.
Use **Continue document move-in** until it finishes. For larger exports, choose
smaller date ranges or folders in Qwilr.

**Retained Qwilr pages** shows the read-only history with original statuses,
dates and amounts. Open **Source CSV fields** on a page to see the other
retained columns, including owners, recipients, CRM references and analytics.
The preview and journal list omitted data. Platter removes Qwilr sharing,
collaborator, download and audit links and any other detected credentials.
When a value is omitted for this reason, the original CSV is unavailable in
the journal. Otherwise the journal preserves the exact file.

Import a new export whenever something changed in Qwilr. A page whose status,
title or amount changed gets its newest state, with the status before it. Pages
that only got more views are skipped, and new pages are added. Finish each
reviewed batch before applying the next. Use **Undo document move-in** to
remove an imported batch, which brings the earlier state back.

Pages that are **Live** in Qwilr are still with a buyer there. Before you or an
agent send an offer here, Platter names any such page for the same buyer. The
CSV holds no buyer until a page is accepted, so Platter looks for the client's
name in the page name. A page that does not name the client brings no warning:
check the **Live** pages yourself. Finish or disable those offers in Qwilr.

Pages CSV carries metadata. Proposal bodies, signed PDFs and payment schedules require separate
source files or workflows.

[Qwilr export instructions](https://help.qwilr.com/article/882-exporting-your-qwilr-data) ·
[Example Pages CSV](../fixtures/business/qwilr-pages.csv)

## Companies, contacts and catalog (`MIG-006`)

Use **Move in companies, contacts and catalog** on Import. Choose the record
kind and layout, paste the original CSV, then preview. The preview lists native
record counts, retained images, original field mappings and every diagnostic.
**Apply reviewed business import** binds the exact CSV, mapping, company
associations and acquired image bytes. Continue in bounded passes until complete.
The history opens the journal and downloads exact original files; undo removes
only unchanged records and refuses dependent contacts. RER archives preserve the
records, original CSV/mapping/image bytes, journals and undo custody.

Companies, contacts and catalog items are separate native records. Company links
use explicit source IDs or your reviewed exact label-to-ID associations. IDs and
exact email conflicts are held for review, never merged by names or email.
Exports with no IDs receive IDs scoped to the exact original file and row;
changing that file creates new source identities. Prices, ranges, percentages,
recurrence, tax flags, category paths, bundles and custom fields are imported
metadata for review. They never calculate a charge, convert currency or certify
an exemption. `CAT-001`, `PRICE-001`, `PRICE-003` and the full incumbent importers
inherit these exact values when their capabilities ship.

Platter contacts use these headers:

```csv
company_id,company_name,contact_id,first_name,last_name,email,title,phone,billing_address,service_address,tax_exempt
acme,Acme,contact-1,Dana,Chen,dana@acme.example,CFO,+1 212 555 0101,12 Market St,40 Studio Rd,yes
```

Catalog CSV requires `id,name`; optional columns include `sku,price,currency,
description,images,type,bundle_components,category,cost,billing_frequency,
quantity,unit_name,price_type,billing_mode,min_price,max_price,terms,tax_exempt,
optional,adjustable,tags`. All additional columns stay in `source_fields` with
warnings. The business importer accepts up to 1,000 rows and 2,000,000 UTF-8 bytes
per CSV. See the 200-contact and 50-item examples in `fixtures/business/`.

Presets read the published PandaDoc catalog and semicolon-delimited contact
layouts, Better Proposals products, Proposify fees, Qwilr saved quote lines and
Ignition services. Published import layouts are not claimed to be every version
of a vendor's export. For any differing support-provided contact or catalog
export, keep the file unchanged and choose **Reviewed column mapping**, for
example:

```json
{"delimiter":";","columns":{"contact_id":"Contact ID","first_name":"First Name","email":"Email","company_name":"Company"},"companyIds":{"Acme":"acme-source-id"}}
```

PandaDoc `Name,SKU,Type,SKUs_in_bundle,Category,Price,Cost,Currency,Description,
Images,Billing_frequency` and arbitrary custom columns remain lossless. Prices
and costs retain up to five decimal places exactly, including non-USD values;
bundles resolve explicit SKU/quantity references in the source. Descriptions are
retained as text, not executed HTML.

After the import completes, select a fixed, one-time USD bundle under
**Promote imported prices** and review the included SKUs, quantities and package
price. Enter a positive USD price if the source amount cannot be used exactly
in cents. Non-USD and recurring bundle metadata stays in the import records,
along with categories, custom columns, images and any cost that cannot be
represented exactly in cents. In the proposal editor, **Add from catalog**
inserts the bundle as a separate package with one charge. Promotion prevents
undoing the import that supplies the package.

Image URLs use credential-free HTTPS with no redirects. The server validates
public DNS answers, connects only to a validated literal IP (no second hostname
resolution), and verifies TLS for the original hostname. It accepts PNG, JPEG,
GIF and WebP byte types, at most 5 MiB each and 20 MiB per import. An unfetched
image blocks apply and its URL remains visible. The owner may explicitly confirm
**Review import without unfetched images** for that exact file; those URLs stay
marked `not-fetched`, and the confirmation is bound into the reviewed fingerprint.
A runtime without hostname-verified TLS never bypasses validation or claims a
fetch. The checked pinned workerd accepts a correct public hostname and refuses
a mismatching hostname; no hosted provider account test is claimed.

Layout references: [PandaDoc catalog](https://support.pandadoc.com/en/articles/9714700-import-and-export-your-catalog-via-csv),
[PandaDoc contacts](https://support.pandadoc.com/en/articles/9715026-add-and-manage-your-contacts),
[Better Proposals products](https://help.betterproposals.io/en/articles/10031079-import-or-update-your-product-services),
[Proposify fees](https://legacy-support.proposify.com/hc/en-us/articles/4845995797019-Add-Fees-to-the-Pricing-Library),
[Qwilr lines](https://help.qwilr.com/article/216-importing-line-items),
[Ignition services](https://support.ignitionapp.com/en/articles/734852-importing-and-updating-services-in-bulk-using-a-csv-file).

The public command API uses `business-import.preview` / `business-import.apply`
with `{kind,format,csv,mapping?,omitUnfetchedImages?,fingerprint?}` and
`business-import.journal` / `business-import.undo` with `{id}`. All require the
current active owner, the importing owner's job identity and normal Origin
checks. `/api/platter/business-records` reads all native records for that owner;
`/api/platter/business-original?job=ID&name=NAME` downloads an original from its
owner-scoped journal.

## Original client CSV kit

The original client kit and its old journals remain available below the new
business importer, with their existing fingerprint and undo behavior.

## Preview and apply

1. Prepare a file in the format below, or start with the
   [sample client CSV](../fixtures/clients.csv).
2. Paste its contents into **CSV content** and choose **Preview import**.
3. Check the reviewed clients, counts, review notes and conflicts. Preview
   writes no client records. Correct any problems and preview again.
4. Choose **Apply reviewed import** to apply the exact CSV you reviewed.
5. Read **Import result** and **Import history**. If an import needs more work,
   choose **Resume reviewed import** until it completes.

Use **View journal** to read the import status and row history, download the exact original CSV, and inspect the changes
made by an import. If you change the CSV after previewing it, preview the new
contents before applying them.

## Undo an unused import

In **Import history**, choose **Undo import**. If it runs in passes, choose
**Continue undo** until it completes. Undo removes only unchanged clients
created by that import; later changes or dependent proposals block removal.
Clients already undone in earlier passes stay removed if another record
blocks the rest.

For a client added directly in **Clients**, **Erase unused client** requires
typing its exact name. Only clients without proposal or import history can be
erased this way. Undo an unused import to remove its clients. Accepted
agreements remain retained business records.

## CSV format

Platter's first move-in kit imports clients. An active owner can preview a CSV,
apply that exact reviewed file, inspect its journal, and undo it.

Use UTF-8 CSV with these exact headers, in order:

```csv
client_id,name,email
client_001,Avery Morgan,avery@example.com
client_002,"River & Pine, Studio",hello@riverpine.example
```

The fixture is `fixtures/clients.csv`. IDs use 1–100 letters, digits, underscores
or hyphens. Names must be nonempty and at most 200 characters; emails must be
valid and at most 254 characters. Values are trimmed and emails lowercased.
Quoted commas, quotes, and newlines are supported. Each import holds 1–100
clients and at most 100,000 UTF-8 bytes. Duplicate IDs or emails within a file
are rejected with the physical line number. Existing client IDs or emails are
reported in preview and rejected on apply; client records are never overwritten.

Preview writes nothing. Apply requires the fingerprint returned by preview and
the exact same CSV bytes. Any changed file needs a fresh preview. Each atomic
batch rechecks the active owner's authority and native records. Repeating apply
with the same CSV and fingerprint resumes its journal without duplicate clients.
If the job is `applying`, repeat apply until it is `completed`.

The owner can download the original client CSV from the journal. The download requires an active owner session, just like the journal itself.

The journal retains exact original CSV bytes, source identities, native record
provenance, and applied/undone batch positions. Undo removes only unchanged
clients written by that job. Later edits, including edits without a version
bump, cause a conflict. Proposals referencing a client prevent deletion through
the native foreign key. Undo may complete in passes; repeat the same undo when
its job is `undoing`. If a later edit blocks undo, resolve that conflict before
continuing; records already undone in earlier passes remain removed.

## Server API

`src/platter/movein/index.ts` exports `importCommand(db, who, name, input)` and
`importJobs(db, who)`. Both require a native authenticated actor with role
`owner` and a current active owner row in `oa_operators`. Individual jobs belong
to their importing owner. The HTTP layer must authenticate requests and enforce
its existing request-origin checks.

| Command | Input | Result |
| --- | --- | --- |
| `import.preview` | `{csv}` | `{kit, fingerprint, counts, diagnostics, clients, conflicts, canApply}` |
| `import.apply` | `{csv, fingerprint}` | `{job, fingerprint}` |
| `import.journal` | `{id}` | `{job, originals, batches, provenance}` |
| `import.undo` | `{id}` | `{job}` |

`importJobs` returns the newest 30 owner-scoped summaries with `id`, `state`,
`checkpoint`, `total`, `fingerprint`, and `error`. Validation errors have HTTP
status 400, authorization failures 403, missing journals 404, and conflicts 409;
the error includes `code` and a human-readable `message`.

## Integration

Apply `src/platter/movein/schema.sql` as an additive migration after `p_clients`.
It installs Base's import-kit D1 schema and `p_import_client_revisions`, which
stores the import revision alongside the real `p_clients` row. Keep
`p_proposals.client_id REFERENCES p_clients(id) ON DELETE RESTRICT`. The Worker
needs `nodejs_compat`, as required by Base's kit. The copied kit and D1 transport
come from the supplied Base source; the adapter follows supplied Run Glove and
Run Lanyard integrations. This is an authored CSV interface, not a vendor export
format or an account-tested vendor connector.

Better Proposals export custody uses core migration `migrations/core/0102_betterproposals_export.sql`, after the existing applied migrations.
