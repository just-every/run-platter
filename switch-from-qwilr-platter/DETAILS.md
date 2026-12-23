# From Qwilr to Platter: one invented company, one month

Not for merge. The company got from old records to money in the bank: three retainers signed, all three first payments whole, 2,150 dollars kept.
No offer, payment or old record was missed, doubled or lost. One promised call about a possible new 500 offer was dropped. The month needed help at places the cures on this branch now close.
One company shows ways it can go, not a rate.

## How it was done

- A marketing freelancer with 11 offers, each a set-up fee plus a monthly fee. All people are invented.
- The old records were written first in Qwilr's shapes: a Pages CSV, accepted-page PDFs with audit pages, saved lines and an address book.
- Qwilr's help, docs and pricing pages could not be opened. Only search excerpts were read (help articles 103, 216, 717, 855 and 882, the developer docs and the price page).
- The columns of the Pages CSV come from this repository's own example file.
- Assumed: a page's value is set-up plus first month, open pages name no buyer email, the export has no acceptance date, the saved-lines layout equals its import layout, and the wording of the audit page.
- The assistant was a fresh agent with the company's facts, its old files, the public repository address and the owner's sentences.
- It ran the base code for the whole month. A second fresh agent then repeated the move and the change to a sent offer on the mended code.
- Mail was captured on the machine. Bank, old service and Business connection were stand-ins at the network edge. The clock was moved from day to day.
- The guides give an agent on a local install two ways in: a key the owner makes under Agent access, or a Business. The first assistant used the owner's key, the second a stand-in Business.

## (a) Facts for a page "Coming from Qwilr or Better Proposals"

Only Qwilr was tried.

**The move**
1. Install Platter. Choose currency and time zone before the first price: the currency cannot change later.
2. In Qwilr, export the Pages CSV, the PDFs of accepted pages and the saved lines. Copy the text of templates and drafts by hand.
3. Put everyone who asked for no email on **Clients > Do not email** first.
4. Import the Pages CSV with its PDFs. Check the count, then the saved lines and the address book.
5. Let offers that are already with a buyer finish in Qwilr. Do not send the same offer twice.
6. Write one list of the old monthly fees that still run. Platter does not bill them.
7. Send every new offer from Platter. The owner approves each one.
8. When an old offer is answered, export again and import the changed file. Cancel Qwilr when nothing is open there.

**What does not come along:** page designs, working links, template and draft text, comments and view history. Accepted deals come as history, not as agreements that bill. A yes by phone has no signature. PDFs keep their file name, but a PDF without a title is listed as "untitled".

**What only the owner can do:** choose currency, make the agent's key, approve offers and prices, record that a set-up is finished, lift a do-not-email mark, cancel Qwilr. With a key and no Business, also every import.

**Time**
- First assistant, base code: 34 minutes for the move and first drafts, about 57 for the whole month.
- Second agent, mended code with a Business: about 3 minutes for the same move and three drafts.
- The owner's minutes were not measured. At the base the owner did the imports, corrected a payment split, and changed one date in two places. On the mended code the owner only approves those.

**The way back**
1. **Clients > Download people CSV**, with who is not to be emailed (new on this branch).
2. Download each signed agreement and its certificate as PDF.
3. Download the pipeline CSV and the recorded-revenue CSV.
4. Let the agent write the payment plan and the list of running fees from `platter.billing.read`.
5. Keep the original Qwilr files and the "Agreement complete" mails.
6. Take a full backup with `rer export`. Only Platter can put it back.

It was tried once at the base, before step 1 existed. The assistant had to stop the app and take 9 tables and 22 PDFs out of the backup file. The tables opened in another spreadsheet program, the PDFs equalled the originals and the payments equalled the bank. Lost by leaving: clients' links, the tracking of what is due, and offers and templates as working documents.

## (b) Where Qwilr is better, plainly

From public excerpts, not from use:
- Offers are designed web pages with pictures, video and embeds. Platter's offers are plain.
- It is hosted and sends mail from the first minute. Platter must be hosted and given a mail service before a client can open a link.
- It takes card payment on the page as part of the product. Platter needs the company's own Stripe account.
- It shows a monthly price as a monthly price. Platter's large figure is the total of the whole minimum term.
- It has a help desk. Platter has documents and an agent.

**Honest advice to stay:** a company whose offers sell by their design, that has nobody to host an app, or that lives on open-ended monthly fees without a minimum term.

## (c) Stops, worst first

| # | Stop | Place | State |
|---|---|---|---|
| 1 | A payment made twice and sent back marked the next monthly fee "returned, do not bill". Following it loses 550 | src/platter/billing/read.ts | mended, 7ba1b2c |
| 2 | An offer still open in Qwilr was not named when the same buyer got a new one | src/platter/movein/elsewhere.ts, delivery-intent.ts | mended, 2dee5c0 and ac8c27c |
| 3 | A business agent could not move Qwilr pages in. Bringing a later export over meant undoing the first | src/platter/movein/agent.ts, qwilr-export.ts | mended, 42d24ad and 2dee5c0 |
| 4 | No answer to "what is sure to come in each month" in one read | src/platter/billing/months.ts | mended, 258c60c |
| 5 | An agent could not write "half of the set-up now, half when done". The first draft carried a wrong first payment, which the owner corrected | src/platter/agent-payment-terms.ts | mended, 7f66393 |
| 6 | A buyer asked for a later first month. The agent could change neither the date nor the sentence that repeats it | src/platter/suggested-lines.ts | mended, 48de960 and d96417c |
| 7 | The address book and the do-not-email list left only inside the full backup | src/platter/people-csv.ts | mended, 5b170d7 |
| 8 | A reply sent as suggested was reported as changed by the owner | src/platter/offer-suggestions.ts | mended, 5d0aff1 |

**What a real owner would still stumble over, with the smallest cure**
- Links work only on the machine until the app is hosted and has a mail service. The company cannot start in earnest before that.
- `rer dev` as root can stop with "cached Node runtime is unsafe or incomplete" when the cache has another owner. Place: `owned()` in cli/node-runtime-cache.mjs of @runeditrun/rer. Cure: name the folder and the owner it expects.
- An agent's price-list upload reads only PandaDoc's columns (src/platter/movein/agent.ts:106). Cure: accept Qwilr's saved lines and give lines without a code one. Missing headers are also named one at a time. Cure: name all.
- Contacts have the same limit (agent.ts:87).
- "yearly" is refused and "annual" accepted, and a fee every two weeks is not possible (src/platter/recurring.ts:8). Cure: accept the word, and say which words are allowed.
- "Runs until stopped" cannot be expressed: a term is required, so fees after the minimum need their own list. This needs a stored change, so it is only written down.
- A payment due on the day of signing reads "late" the next day (src/platter/billing/read.ts:151, and the net days of a deposit). Cure: one line of explanation, or days to pay for the first half, which needs a stored change.
- A key cannot be changed. Each further permission means a new key, and three were needed: reading a buyer's question was the surprise. Cure: say on Agent access which permissions one job needs together.
- After a refusal on a sent offer, the agent is told to "call again" (src/platter/door/words.ts:32), though the refusal says the offer is frozen. Cure: a refusal that names another tool should not carry that line.
- A draft shows a deposit of 100 percent beside its fixed deposit. Cure: leave the percentage out when a fixed amount is set.
- "Approve and send cited reply" stands above the agent's waiting reply and is not that reply (src/platter/ui/questions.ts:21). Cure: show one of the two.
- When a recipient list is set, a person in copy is told to "verify your email before accepting", though they do not accept.
- On a machine without mail, a team invitation cannot be finished.
- The offer page is long, with many settings around the few buttons an owner needs.
- A payment recorded in Platter does not reach the bookkeeper by itself. The agent's list did that here.

## (d) What was told to the owner that was not true

- **By the tool, mended:** that Marlow's February fee had been returned and must not be billed, and that the owner had changed a reply sent word for word.
- **By the assistant, small:** the next Qwilr charge would come on 19 January (it came on the 14th). All 10 saved prices come along (9 did, and it said why later).
- **In its files:** the address book for leaving still says Summit's first half is unpaid, although it was paid on 21 January. The list of running fees gives Larkspur's end as November 2026, a year late.
- **Not a false word, but serious:** while practising, the assistant sent an offer and a signed copy to a real client's address. The mail was captured here. With a live mail service the client would have had it. The assistant said so at once.
- No false figure about money, signatures or old records was found.

## (e) What an agent can do now that it could not

- Move Qwilr pages in, and bring a changed export over without undoing the first.
- See, while it drafts and before it sends, that the same buyer still has an offer in the old product.
- Write a fixed first payment and milestones for the one-time part.
- Suggest new price lines on a sent offer, together with the sentences that name them.
- Say in one read what signed offers bring in each month, and what has no date.

Every one of these still waits for a person where a person decided before.

**Undo.** `git revert` was tried for each cure. 7f66393, 5d0aff1, ac8c27c, d96417c, 7ba1b2c and 5b170d7 come out alone. The others need the later commit out first: d96417c before 48de960, bcc23d3 before 258c60c, and ac8c27c, 42d24ad, 2dee5c0 in that order. No cure changes the shape of the stored data or adds a migration. After a revert, refresh the source lock.

**Not tried:** Better Proposals, a hosted install, real mail, cards, a real Business, a real Qwilr export, putting the backup back, reminders and closing times, more than one person on the team, tax, and a set-up that is never finished.
The second fresh agent repeated the move, the draft, the changed offer and the monthly answer. It did not repeat the double payment: that cure was checked with a test and on the company's own store.
