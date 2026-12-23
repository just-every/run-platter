# From Proposify to Platter: one invented studio, one month

Not for merge. Everything here is invented: Fernhill Studio, its owner Maren Oakes, and all clients at example.com.

The studio got from its old records to money in the bank: two offers signed ($19,550.00) and two deposits received
($7,820.00). An independent count of the store against the mail, card and bank records found nothing missed, doubled or
lost.

One company shows ways it can go, not a rate.

## How it was tried

- The built Worker ran with its own local store. Mail, card service, bank and the old service were stand-ins at the network
  edge. The clock was moved from December 22, 2026 to January 21, 2027.
- The helper was a fresh agent with the old files, the public repository and the owner's sentences, nothing else.
- Clients got only the mails that reached them and opened the pages in a browser at phone and desktop width.
- The helper reached the business over a local stand-in for the company's own agent connection. The public guides name no way
  in without another service; an owner-made key for the company's own agent is being built elsewhere.
- Some database rows are stamped by triggers with the machine's clock, not the moved one. An empty `platter.proposals.changes`
  in week 3 came from that, not from the product.

### What the old records were built from

Proposify's own help and API pages could not be opened from this machine. Search summaries of them were used, so the shapes
below are assumed: a documents report as CSV (title, client, status, value, dates), an address book CSV, a fees CSV, one PDF
per document, the content library only as PDF, no single export of everything. Old client links are assumed to work until their own date
while the account is open. Also assumed: closing the account deletes its content.

## The table: expected beforehand, and what was found

Written before the helper started. All amounts in USD. "Told" is what the helper told the owner.

| At the end of | Open in Platter | Signed in Platter | Deposits received | Still to come | Old: open and in date | Store | Told |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Day one | none | none | none | none | 9, 60,480 | same | same |
| Week 1, Dec 30 | 2, 20,100 | 0 | 0 | 0 | 9, 60,480 | same | same |
| Week 2, Jan 6 | 4, 23,900 | 0 | 0 | 0 | 7, 53,480 | same | same |
| Week 3, Jan 13 | 5, 17,880 | 1, 13,050 | 5,220 | 7,830 | 7, 53,480 | same | 6, 41,680: the owner had just said one client declined |
| End, Jan 21 | 4, 11,380 | 2, 19,550 | 7,820 | 11,730 | 1, 7,350, ending that day | same | same |

In the old service since the move: Nordlys signed ($4,600.00), deposits of $2,072.00 and $1,840.00 paid, one deposit of
$5,160.00 still owed at the end. The nine old offers stayed valid on their old links until their own dates.

Day one: 60 of 60 documents (36 signed $218,470.00; 9 open $60,480.00; 10 lost $45,925.00; 5 drafts $17,251.00), 20 of 20
clients, 25 of 25 prices, 44 of 44 PDFs with identical bytes, one do-not-email mark.

## The last count, by a fresh reader of the stores only

| Count | Result |
| --- | --- |
| Offers sent | 6 clients, $30,930.00; 7 sends, one of them the cheaper revision |
| Signed | 2, $19,550.00 |
| Deposits received | 2, $7,820.00: $5,220.00 by card, $2,600.00 by bank transfer |
| Failed card attempt | 1, nothing recorded for it, paid the next day |
| Still to come | $11,730.00 |
| Open | 4, $11,380.00 |
| Missed | none |
| Doubled | none. The store keeps 79 rows for the 60 old documents because each later note adds a version; pages, answers and the download use the 60 current ones |
| Lost | none. No mail to the person who asked for none, none about an old offer |

### What was told and was not true

1. "Closes January 29", also January 21 and February 5: offers close at 00:00 on that date, so the last day to sign is the day
   before. Platter's answers give the date without that. Place: `expiryDeadline` in `src/platter/expiry-time.ts`. Closing times
   are being mended elsewhere, so this was left. The new download of records gives the last open day.
2. "I know of no way to set deposit collection once" (week 1): true of the older copy the helper had read, no longer true
   after the cure. It corrected itself later.
3. "Settle what Marchetti and Nordlys still owe through Proposify" (last day): only the third deposit is due there.

Never told to the owner: that no page visit is known for the four open offers (view measurement is off, which Platter says),
and that the reminder to four clients carried the stock sentence. The second came from a wrong tick by the person playing the
owner; the approval page did show the sentence.

## Stops, worst first

| # | Stop | Place | State |
| --- | --- | --- | --- |
| 1 | An agent had no way to bring Proposify files; it had to rewrite them in another product's columns | `src/platter/movein/` | Mended, 2e1ae9d |
| 2 | A new workspace collects no deposit online, and it had to be switched on in each offer | `src/platter/collection-policy.ts` | Mended, a36bc45: one choice for all new USD offers; 98c4ba4: a new draft tells the agent |
| 3 | No way out in files another service can read, only an archive for another Platter | `src/platter/takeaway.ts` | Mended, b4e511f, 2309984, 2a44f4f |
| 4 | A deposit wired to the bank and recorded left the client's page at "under review, contact the firm" and the owner's at "Deposit due" | `src/platter/collection.ts` | Mended, 868b515, for deposits not required to complete signing |
| 5 | The day an offer closes is given without saying it closes as that day begins | `src/platter/expiry-time.ts` | Not mended here, see above |
| 6 | Notes on open offers needed ids that no answer gave | `src/platter/movein/pandadoc-report.ts` | Mended, 11741ca |
| 7 | A note on an old offer ends silently when its status changes in a newer report | same | Now said in the preview, e9c4e63 |
| 8 | The documents say Settings, the menu said "Vendor documents" | `src/platter/ui/shell.ts` | Mended, da94337 |
| 9 | Old offers past their date still show as open until a newer report is brought in | `src/platter/movein/elsewhere.ts` | Not mended. Smallest cure: answer "open, past its date" when the due date is behind |
| 10 | Changing the price of an offer with line items: the agent can suggest, only the owner can make the revision | `src/platter/negotiation.ts` | Not mended |
| 11 | The approval page for an offer does not list its items and prices, and two presses are needed (approve the offer, then say yes to sending) | agent approvals page | Not mended |
| 12 | Nobody is mailed when a deposit arrives or a card fails; failure notices need consent for each deposit | `src/platter/payment-failure-notices.ts` | Not mended. A workspace choice like the one in 2 would do |
| 13 | A reminder that is already allowed cannot be stopped by the agent | follow-up tools | Not mended |
| 14 | Uploads begun by mistake stay on the Import page as unfinished move-ins | `src/platter/movein/document-import.ts` | Not mended |
| 15 | `platter.deposits.gaps` keeps listing a wired deposit as not applied, beside a shortfall of zero | `src/platter/billing/record.ts`, `untied` | Not mended |
| 16 | `npx` refused its cached Node runtime as unsafe on first install | the shared command-line tool | Reported only |
| 17 | `CHANGELOG.md` still says there is no Proposify import | `CHANGELOG.md` | Left for the release |

If the owner chose "required" collection, a wired deposit still leaves signing waiting for the payment, by design today.

## Facts for a page "Coming from Proposify"

Steps:

1. Install Platter and claim it as the owner.
2. In Proposify, download the documents report, the address book, the fees list and the PDFs. Write down each open link and
   its date.
3. Give the files to your agent as they are. It uploads them and shows a preview.
4. Read the counts and totals in the preview, then say yes.
5. Compare the proof with your own totals: documents, clients, prices.
6. In Settings, connect Stripe and mail, choose the days an offer stays open, and turn deposit collection on once.
7. Send new offers from Platter. Leave the open ones where they are until they are signed or run out.
8. Bring a new documents report each week until the last old offer is closed. Then download anything still missing and
   close the account.

What does not come along: live client links, signatures as live agreements (the PDFs do come), page views, comments, layouts of
the content library, automatic reminders, payments taken there.

What only the owner can do: sign in to both services, download from Proposify, connect Stripe and mail, say yes to the
move, to each send and to each recorded payment, and download the records when leaving.

Minutes: from first to last call to Platter the second helper took 4 minutes and 82 calls with untouched files, 44 of them to
read each PDF back. The first took 12 minutes and 114 calls, with one cure in between. Reading the guides is not counted. The owner's own time was not measured with a person. A guess is 45 to 60 minutes, most of it
downloads.

Way back:

1. Import, Download your records, All records (and each numbered part).
2. Download the files kept from the earlier service.
3. Stop sending from Platter. Let open offers finish or withdraw them.
4. Load clients, prices and the do-not-email marks into the next service.
5. Send open offers again from there; the old links work only while Platter runs.
6. Keep Platter running until the last balance is paid, or bill it yourself.

Lost on the way back: links, questions and answers, approvals, reminders, settings, templates, earlier versions of an offer.

Tried once at the end of the month: the download held 21 clients, 25 prices, 6 new and 60 old proposals, 15 price lines, both
payments, both agreements and both certificates; the second download held the 44 PDFs.

## Where the old service is better

- A designer lays out a page there by eye; Platter's offers are plain text, options and prices.
- It runs without anybody installing or keeping a service, and has people to call.
- View tracking, a content library with pictures and ready connections work from the first day.

Stay there if your proposals sell by their look, if nobody will own a Cloudflare account and Stripe and mail settings, or if
several sales people live in its reports every day.

## Undo

A move-in can be undone on the Import page or by the agent, with the owner's yes, until later work depends on it. Each cure is
one commit and none needs a migration, so each can be reverted alone.

## Not tried

A real Proposify account or export, a real card, bank or mail service, sales tax, several signers, a currency other than
USD, refunds, more than 25 signed offers in the download, loading the files into another real service.
