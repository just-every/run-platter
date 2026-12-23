# From Word and DocuSign to Platter: one company, one month

Hollin Garden Rooms is invented. So are its people, papers and amounts. Mail, bank and DocuSign were stand-ins.
One company shows ways it can go, not a rate.

- `TRUTH.md`: what should be true, written before the helper started
- `COUNT.md`: the last count, by someone who saw only the records
- `HELPER.md`: what the helper told the owner
- `SENT.md`: everything the mail stand-in took

## What happened

| When | What |
| --- | --- |
| 4 Jan | Moved 67 clients, 14 prices and 61 DocuSign envelopes, plus one agreement signed on paper |
| 5 to 13 Jan | Five offers sent from Platter, £118,932.00 |
| 8 to 27 Jan | Four signed, £103,752.00. A couple signed on two different days and counted only after the second |
| 11 Jan | £5,712.00 came in with another client's reference. It was put on the payer's own agreement |
| 18 Jan | A deposit came in £155.00 short. The rest came on 26 Jan |
| 20 Jan | One client wanted a window more: £594.00 on a change order, signed the same day |
| 26 Jan | One client declined on the page |
| 29 Jan | £17,067.00 in the bank from four payments. £8,871.00 of the four deposits is still owed, plus £148.50 for the window |

## Coming from offers written in Word

1. Install Platter. Set the currency before the first price or offer, because it cannot change later. Then set VAT.
2. Export the Envelope Report from DocuSign, for the whole time the account was used, with Status, Recipient Email and
   Expiration Date added. Export the Envelope Recipient Report too.
3. Download the PDFs of completed and open envelopes with their certificates.
4. Write contacts and prices as two CSV files with the headings `platter.movein.status` lists.
5. Upload reports and PDFs together, look at the preview, apply it. Do the same for contacts and prices.
6. Add what DocuSign never knew as notes: amounts, deposits, papers signed by hand, who must not be emailed.
7. Leave open envelopes in DocuSign until they are signed or run out. Upload both reports again when something changes.
8. Write new offers in Platter only. To offer the same work from Platter, void the envelope in DocuSign first.

**What does not come along.** Amounts, deposits and money still due, because DocuSign's reports hold none. Offers sent as
a PDF by email or never sent. The Word layout: the terms and lines are written again. Notes on contacts stay with the
source record only. Payments for old jobs stay in the company's own sheet.

**What only the owner can do.** Set currency and VAT. Approve each offer. Set how long an offer runs. Add a second
signer. Put own words in the first email and send it. Press **Draft change order**. Void envelopes in DocuSign.
Decide who must not be emailed.

**Time.** The helper worked about 35 to 40 minutes over the month, of which about 17 for the move. The owner's time was
not measured. Counted in presses it was about 20 for the first offers, then 5 or 6 for each later one.

**The way back.**

1. Stop the app and run `rer export`. The file holds everything except sign-ins, keys, client links and sent mail.
2. Take the signed PDFs and certificates out of that file, or download them one by one from the proposal pages.
3. Read clients, prices, offers and payments through the agent and write them as CSV.
4. Write open offers as Word files again.
5. Let offers that are out run to their end in Platter, or withdraw them, before sending the same work elsewhere.
6. Keep Platter readable until every deposit is in.

This was tried. The helper wrote people, prices, offers with lines, payments and history as CSV and Excel, six offers as
Word files, and saved 51 old PDFs. The backup was made with `rer export`: 236 tables, 2,127 rows, 3.6 MB. A 31-line script
opened it without Platter. All five signed PDFs matched the fingerprint in their certificates. The helper was stopped
before it wrote its last answer to the owner, so "what would we lose" is answered here from the store, not by the helper.

**What going back loses.** Client links stop working. The mail history does not travel in the backup, only that each
signed copy was sent. A signed page's record of who confirmed which mailbox stays readable in the certificate, but no
other service takes it over as its own signature. The link between a payment and its deposit is only a line in a CSV.
There is no button for a signed copy of everything at once, and the backup file needs a script or Platter to read.

## Where DocuSign is better, and for whom to stay

- It signs any PDF, also other people's: supplier contracts, building papers, employment papers.
- Two people can sign from one shared mailbox. In Platter a couple needs two.
- It is hosted. Platter needs someone to install it, back it up and update it.

Stay if you mostly sign papers others wrote, if nobody can look after an installation, or if clients share mailboxes.

## What stopped them, worst first

| Stop | Place | State |
| --- | --- | --- |
| No way in for DocuSign. The first helper dressed the records up as a PandaDoc report by hand | `movein/document-import.ts`, new `movein/docusign-report.ts` | Mended, `646ffed` |
| A change order was refused in any currency but dollars. The helper had to make a separate offer | `change-orders.ts`, `state.ts` | Mended, `6ce8c81` |
| A client declined and nobody at the firm got a message | `signing.ts:153` | Mended, `9a630ee` |
| The owner's page did not say a deposit was short. A couple's payment read only "Unallocated" | `billing/read.ts`, `ui/payments.ts` | Mended, `d6df679` |
| Contacts with commas were refused with "Unexpected quote" | `movein/agent.ts:85` | Mended, `c7513a8` |
| Guides said offers and change orders were in dollars only | `README.md`, `docs/PROPOSALS.md`, `docs/AGENT-ACCESS.md` | Mended, `3508aa2` |
| The agent cannot give the first email its own words, set the end date, add a second signer, send an offer with two signers, start a change order or delete a draft | `door/tools.ts:162-190`, `invitation-mail.ts:36-44` | Not mended. Smallest cure: let `platter.proposals.send` carry subject and message, with the owner's yes bound to those exact words |
| After declining, the client reads "This proposal has been withdrawn", as if the firm had pulled it. The owner's page says Withdrawn too, the pipeline says Declined | `ui/withdrawal.ts:18`, table `p_withdrawn_links` | Not mended. The link record has no reason, so it needs a column and a migration |
| The client's page says a deposit is due but not how to pay. The bank details stood only in the email | client page | Not mended. Smallest cure: a payment line in Settings, shown under the deposit |
| Payments on an offer with two signers cannot be put on one stage | `payment-allocations.ts:40,47,59` | Not mended. The new list counts them toward the earliest amount |
| Two signers cannot share a mailbox | `recipients.ts:56,135` | By design |
| A change order starts with everything due at signing and without terms. The pipeline does not add it to the first offer | `change-orders.ts` | Not mended |
| Undo leaves uploads that were never applied standing as "collecting files" | `movein/agent.ts:231` | Not mended |
| A wrong price in pounds is answered with "Prices are US dollars" | `ui/composer.ts:147` | Not mended |
| The general steps of the move-in status speak of PandaDoc only | `movein/agent.ts`, `steps` and `cutover` | Left alone: other work is changing them |

A real owner would still stumble over the two mailboxes, over "Withdrawn" on a declined offer, over words like
"Unallocated" and "revision", and over the settings between Approve and Send.

## What was told that was not true

- The tool told the owner's helper to download PDFs "from PandaDoc" for papers that came from DocuSign.
- The guides said prices were in dollars only, while the workspace was in pounds.
- The client who declined was told the offer had been withdrawn.
- A first preview said "no amounts" when only some were missing. It now says how many.
- No statement of the helper about signed offers or money differed from the table.

## What an agent can do now that it could not

Bring in DocuSign's own two reports with the PDFs, unchanged. See who of two signers has signed and when an envelope runs
out. Bring in contacts with commas. Fill in a change order in the agreement's own currency after a person has started it.

## Undo

A move-in can be undone with `platter.movein.undo` as long as nothing was built on it. Each commit here stands alone and
can be reverted alone. None has a migration. Agreements already drafted as change orders in pounds stay valid.

## How it was tried, and what was not

DocuSign's support pages were blocked here. Column names and limits come from search results quoting them, and the API
description was read whole. Assumed: the US date style, the report's time zone, file names in the ZIP, the "Docusign
Envelope ID" line on each page and the look of the certificate. A real export should be tried before this is promised.

A helper that had never seen Platter did the move and the month. A second one repeated the move on the mended version
with the reports unchanged: 43 signed, 9 open envelopes for 8 offers, 9 closed, nothing sent. It had to add the amounts
itself. The change order was repeated by the first helper after the cure, not by a fresh one.

The local connection between helper and Platter was a short command on the same machine, made for this trial. The policy
let the agent work without asking for each step. A stand-in slip: the DocuSign update of 17 January left one signer at
"Sent" on a completed envelope. The helper noticed and asked. For four minutes on 20 January the tools answered
"policy unavailable", because the stand-in had been restarted.

Not tried: a real DocuSign account, real mail, real phones, a cancelled agreement, a refund, a second user, restoring the
backup into an empty installation, and importing the exported files into another service. Two test files that also
decline offers (`archive.test.mjs`, `buying-path.test.mjs`) were started after the last change and did not finish.
