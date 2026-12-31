# Update Platter from an older version

For the owner, or an agent that updates an installation for one. Find your version with `rer describe` or in `package.json`. In both tables below, only the rows newer than your version concern you. Each version links to its full notes.

## Can you go back?

Settle this with the owner before you start.

- **An older version on the updated database: only with faults.** What was recorded since stays there, but the older version misreads or hides some of it. Each version you go back adds more. See [Going back](#going-back).
- **A version before 0.1.25: not to work on.** The notes of 0.1.22 to 0.1.25 allow the older version only shut off, with nobody writing and nothing sending.
- **A version before 0.1.31, once you have an offer with VAT, GST or a saved national rate: no.** Pages that show such an offer fail, and your client's link with them.
- **The state before the update: yes**, from the right copy, made in step 2. Everything recorded after that copy is lost: signatures, payments, stops and messages.

**Which copy is a way back.** Make it with your old version, before the update:

| Copy | Way back to the state before? |
| --- | --- |
| The restore point of a deployed database | Yes, with sign-ins, agents' keys and client links. It lasts a limited time. Not tried |
| The SQL file of a deployed database | Yes, with the same contents, into a new and empty deployment. Make it loadable first with `rer run loadable-backup`, which came with 0.1.35 and also takes files from earlier versions. Tried between databases on one computer, not with a hosted one |
| The whole checkout folder on your own computer, copied while stopped | Yes, with sign-ins, keys and client links. Tried |
| An archive from `rer export` | **Not by itself.** It keeps the business records only. Sign-ins, agents' keys, client links, the yes to reminders and the Stripe connection are gone, and only the version that made it is sure to take it |

So make the copy, check the updated installation the same day, and decide then. After that, mending forward is usually better than going back.

**After going back, agents stop until the owner sends the company policy again.** A paired Platter works on a signed policy from Business that lasts at most 15 minutes. Until a fresh one arrives, every call answers `policy_unavailable`. An agent cannot send it: the owner does that from Business.

## Steps

1. Read the rows newer than your version, oldest first. Ask the owner what only they can answer: when Platter may be down, who may get new permissions, and whether the way back above is acceptable.
2. Stop everything that writes, then make the copies. For a deployed installation, follow [Back up a deployed installation](BACKUP-RESTORE.md#back-up-a-deployed-installation) and note the restore point. On your own computer, stop with `rer dev --stop` and copy the whole checkout folder, hidden folders included.
3. **Answer every waiting request before the update:** approve or dismiss it. A yes given after it can send nothing, and the agent then has to ask again. Look also at unsent mail and at deposits the bank is working on. What you answer after making the copy is not in the copy, so answer first where you can.
4. Bring the new version into your checkout, for example `git merge v0.1.43`, and keep your own changes. Install the frozen dependencies with `corepack pnpm install --frozen-lockfile`, then `rer build`. Do not rename or edit a migration that has run.
5. Start it with `rer dev`, or run `rer deploy --dry-run` and then `rer deploy` for a deployed one. Both apply the missing migrations in order.
6. Check before you let people in: one signed offer, its PDF and its balance, one client link, the waiting requests, the agents' keys. Then list the tools again in each connected client.

No way in from another product was tried with a real export, in any version. If you move in after the update, [compare first](MOVE-IN.md#move-in-with-an-agent): that page says for each product what it was tried with and what to look at.

Existing keys keep working and gain no permission from any version below. A key that should do more needs a new one from the owner.

## What each version changes

| Version | Migrations | New permissions | What changes by itself | What to do, and what waits |
| --- | --- | --- | --- | --- |
| [0.1.22](../CHANGELOG.md#0122-20-dec-2026) | 0127, 0128 | `followups.private.read`, `proposals.deliver` | Nothing | Requests made with `request_send` stay and wait for the owner, through every version here |
| [0.1.23](../CHANGELOG.md#0123-21-dec-2026) | None | `questions.answer` | Buyers can ask about payment on a signed, unpaid agreement after the offer has closed | Look at who holds `followups.private.read`: they see these questions |
| [0.1.24](../CHANGELOG.md#0124-21-dec-2026) | 0129 | None | Buyers can also ask after a part payment | Look at who may answer |
| [0.1.25](../CHANGELOG.md#0125-21-dec-2026) | None | None | Nothing | Look at who shares folders and proposals |
| [0.1.26](../CHANGELOG.md#0126-22-dec-2026) | 0130 | `inputs.manage` | Nothing | Nothing |
| [0.1.27](../CHANGELOG.md#0127-22-dec-2026) | None | `offers.answer`, `payments.record` | Nothing | A key with `offers.answer` writes to buyers without review. Give it with care |
| [0.1.28](../CHANGELOG.md#0128-22-dec-2026) | 0132 | `offers.suggest`, `revisions.deliver`, `changes.read` | A payment recorded with a key is applied when only one amount fits. The door for [Business agents](BUSINESS-AGENTS.md) opens at `/mcp`, and refuses every call until you pair | Only the owner pairs a Business |
| [0.1.29](../CHANGELOG.md#0129-22-dec-2026) | None | None | A Business agent's request waits 30 days, not about five minutes | Requests already waiting keep their short time. The agent asks again |
| [0.1.30](../CHANGELOG.md#0130-22-dec-2026) | 0136 | `agreements.change`, `movein.read`, `movein.manage` | The list of people who are not emailed starts. People the company's mail relay refused because they said stop join it at the first scheduled run. An address that only bounced does not | Add the stops you know of on **Clients** |
| [0.1.31](../CHANGELOG.md#0131-22-dec-2026) | 0139 | `reminders.schedule` | Deposits the bank has cleared are recorded from the first scheduled run, and their signed copies go out. Several can arrive at once | Tell clients who wait for a copy. The Stripe webhook is optional and only the owner can add it |
| [0.1.32](../CHANGELOG.md#0132-22-dec-2026) | 0140, 0141, 0142 | `engagement.read` | The first email of each kind from a Business agent asks the owner. Expiry warnings leave in allowed hours, not at midnight, and not to a person who said stop. An open offer an agent sent gets no warning until someone saves its expiry again | A yes to a Business agent's request from before the update sends nothing. The agent asks again |
| [0.1.33](../CHANGELOG.md#0133-23-dec-2026) | 0143 | None | Mail about money owed waits and goes later when the mail service is at its limit. The owner gets one email when a client declines. A key with `offers.answer` waits for a person while approvals are on | A yes to a Business agent's request from before the update sends nothing. The agent asks again |
| [0.1.34](../CHANGELOG.md#0134-23-dec-2026) | 0144, 0145 | `stops:read`, `stops:write` | The company's mail relay, where there is one, is told each stop recorded here | Without the relay, let an agent carry stops between the company's tools. Only the owner connects Orbit and makes acceptance codes |
| [0.1.35](../CHANGELOG.md#0135-23-dec-2026) | None | `messages.send` | A later stop from the same person counts as new. An online deposit with another sum or currency at Stripe is named, and nothing is recorded for it | An owner decides on each deposit named that way |
| [0.1.36](../CHANGELOG.md#0136-23-dec-2026) | None | None | A rule or limit on the total counts every payment of a monthly retainer. An admin role that is taken back ends at once. A deposit that already went back at Stripe is not recorded. Reader codes and public forms have daily limits | Look once at Team for admins who should not be, at sent offers with a retainer, and at recorded Stripe deposits |
| [0.1.37](../CHANGELOG.md#0137-23-dec-2026) | None | `offers.hold` | A client gets at most one letter a day about closing and reminders: a reminder that falls on the day of the warning goes the next day. Whoever sent an offer gets one email when an email to its client comes back. The daily overview shows the whole price, with every retainer payment | Look at the closing day of each open offer: it closes at the start of that day. Import a Proposify table with a second currency again. Set the price of a yearly fee by hand where it has none. On an offer several people signed, check the billing address |
| [0.1.38](../CHANGELOG.md#0138-24-dec-2026) | None | None | People who marked an email as spam join the list of people who are not emailed, and offer and reminder texts follow that list. Signed agreements stop going to a Google Drive whose connector has left or is no longer an owner or admin. A report schedule leaves out a person whose role was reduced since. Colleagues read a client's details only with an offer they may see. The invitation email names the company | Look at the list on **Clients**, at the Drive in Settings and at each report schedule. Hold Stripe deposits linked by hand against refunds in Stripe. An agent's invitation still waiting for the mail service is held: send it again |
| [0.1.39](../CHANGELOG.md#0139-24-dec-2026) | None | None | A lasting yes the owner took back no longer returns when an earlier yes finishes late. One that already came back stays until the owner takes it back | Let every yes already pressed show its outcome before the update. Before agents start again, look once at **Goes out without asking you** on the **Agents** page, `/agents`, which the link under **Business agents** in **Agent access** opens, at the company rules for **Sending outside the company** and at the reminders on open offers, also those approved together with a send. See [After a lasting yes is taken back](BUSINESS-AGENTS.md#after-a-lasting-yes-is-taken-back) |
| [0.1.40](../CHANGELOG.md#0140-25-dec-2026) | None | None | An agent cannot send the same words to the same client again while an earlier message may have been sent, or for a day after the mail service took it. A result that could not be saved reads as possibly sent | List the tools again. Look at the mail service before anybody repeats an unclear message |
| [0.1.41](../CHANGELOG.md#0141-27-dec-2026) | None | None | A signed proposal shows the chosen option with its extras and the agreed deposit. The audit log marks repeats. A new deposit invoice CSV in US dollars is due after the agreed days to pay. Signed copies and invoices already made stay as they are | Look once at signed agreements with extras, and at the amount and due date of what you billed for them. See [Check a signed agreement](PROPOSALS.md#check-a-signed-agreement) |
| [0.1.42](../CHANGELOG.md#0142-27-dec-2026) | None | None | Placeholders stay with their text when a block is moved, copied or deleted. **Restore revision** brings back the chosen revision, also right after a save. **Variables** shows which blocks use a value. Drafts and templates already saved stay as they are | Check each personal and shared template once for wording of an earlier client. See [Reuse a personal template for separate drafts](PROPOSALS.md#reuse-a-personal-template-for-separate-drafts) |
| [0.1.43](../CHANGELOG.md#0143-31-dec-2026) | None | None | Platter checks queued reopening emails, including those left by 0.1.42, before sending. A closure after the last check can be too late. Submitted mail cannot be recalled | Check pending and uncertain mail with the owner. For Business offers and revisions use `platter.deliveries.lookup` on the original connection. [Reconcile without resending](PROPOSAL-DELIVERY.md#reconcile-without-resending) |

## Going back

Read from the top down to the version you want to run. Every row on the way applies, not only the last one. First make a backup with the version you are leaving: an older version refuses to back up a store with migrations it does not know. Then pause mail and agents, run the older version's code on the same database, and keep every migration.

| Leaving | What the older version gets wrong, or loses | Before you go |
| --- | --- | --- |
| [0.1.43](../CHANGELOG.md#0143-31-dec-2026) | A queued reopening email can again go out with a closed link. A Business receipt can suggest repeating the write | Pause agents, writes and dispatch. Back up and reconcile pending and uncertain mail first. Use signed v0.1.42 and its own lock on the same paused current store. Stay paused on 0.1.43 if any outcome is unclear. Keep using lookup. Do not rewind data or replay any action |
| [0.1.42](../CHANGELOG.md#0142-27-dec-2026) | A moved, copied or deleted block can lose its placeholders, and a template saved from that draft then carries one client's wording to the next. **Restore revision** is refused after a save until you reload the page | Follow [Before you leave 0.1.42](#before-you-leave-0142) |
| [0.1.41](../CHANGELOG.md#0141-27-dec-2026) | The chosen option shows its price and deposit without the extras, and terms of options nobody chose. A repeat reads as a new acceptance, invoice or receipt, and each signature of several reads as accepted. A new deposit invoice CSV is due on the day of the export | Follow [Before you leave 0.1.41](#before-you-leave-0141) |
| [0.1.40](../CHANGELOG.md#0140-25-dec-2026) | After an unclear send an agent can email the client the same message again under a new key, and the page asks to try again | Look at messages with an unclear outcome on the proposal page, and tell your agent not to repeat them |
| [0.1.39](../CHANGELOG.md#0139-24-dec-2026) | A lasting yes you took back can return when an earlier yes finishes late, and the next email of that kind then goes out without asking. The Agents page and two answers that agents read say that the next one asks, also where company policy lets it go | Set **Sending outside the company** to **Ask first**, then take back every lasting yes. That also holds the reminders and expiry warnings that ran on them. There, answer only with **Yes to this one only** |
| [0.1.38](../CHANGELOG.md#0138-24-dec-2026) | It files agreements again in a Drive whose connector has left, sends reports to a person whose role was reduced, and sends offer and reminder texts to somebody who asked for no more email. It takes no stop in a person's own words. A client's own no reads as withdrawn. Nobody can correct a saved address, and when a deposit clears after the client's address was corrected, no signed copy goes out. No email goes out about more time on a closed offer | Disconnect such a Drive, end such report schedules and cancel such texts. Let deposits of clients with a corrected address clear, or hand over their signed copies yourself. Add stops you read yourself on **Clients** |
| [0.1.37](../CHANGELOG.md#0137-23-dec-2026) | Where signing was stopped it says that the buyer still has the older revision. In fact nobody can sign it, and the client's link says only that the invitation was replaced. It has no place to record finished work on an offer several people signed. Its overview leaves out retainer payments. A reminder and a warning can go on one day | Send the new version of every offer whose signing is stopped, or withdraw the offer. Record finished work |
| [0.1.36](../CHANGELOG.md#0136-23-dec-2026) | A demoted admin can stay admin. Approval sums leave out retainer payments. A deposit that went back at Stripe is recorded as paid | Go back for a short time only. Read retainers yourself and look in Stripe before you rely on a new receipt |
| [0.1.35](../CHANGELOG.md#0135-23-dec-2026) | Deposits with another sum at Stripe read as due. A later stop is not kept. Plain messages to clients are not shown | Write down the deposits listed with `depositMismatch`. Let waiting messages finish |
| [0.1.34](../CHANGELOG.md#0134-23-dec-2026) | It does not say on a certificate that an owner's code proved no email address. It can write to an erased person who said stop | Send a fresh link for offers with a code from the last day |
| [0.1.33](../CHANGELOG.md#0133-23-dec-2026) | An offer without a deposit, signed there, owes 0.01 percent as one, also after you go forward again. Days to pay are left out | Withdraw every open offer without a deposit |
| [0.1.32](../CHANGELOG.md#0132-22-dec-2026) | Agents send without the first ask. Expiry warnings go at midnight, also ones that were held | Switch email off and keep it off, or remove the warnings. Delete the rows in `p_refused_steps` |
| [0.1.31](../CHANGELOG.md#0131-22-dec-2026) | Pages with a VAT, GST or national-rate offer fail. Payments of another kind show as a wire. Late deposits are not noticed | **Stop here if you have such an offer.** Turn scheduled reminders off. Keep a list of the other payments |
| [0.1.30](../CHANGELOG.md#0130-22-dec-2026) | Lowered and cancelled jobs show and ask for the old price. There is no stop list, so people on it get mail | Keep both lists yourself. Cancel their open Stripe requests |
| [0.1.29](../CHANGELOG.md#0129-22-dec-2026) | A late yes to a Business agent's request closes it and runs nothing | Decide or dismiss every waiting request |
| [0.1.28](../CHANGELOG.md#0128-22-dec-2026) | Private links to signed copies stop. The Business connection is gone | Stop agent access, and revoke keys with the three permissions of 0.1.28 |
| [0.1.27](../CHANGELOG.md#0127-22-dec-2026) | It sends an unsent answer after its key was revoked | Revoke keys with `offers.answer` or `payments.record`, and empty the outbox |
| [0.1.26](../CHANGELOG.md#0126-22-dec-2026) | Buyers' files and answers are out of reach. A buyer who answers gets an error | Tell buyers who were asked for something |
| [0.1.25](../CHANGELOG.md#0125-21-dec-2026) and older | The older version may only be read, shut off from clients, agents, mail and schedules | Restore the copy from before the update instead |

An older version starts on the newer store and shows no warning, and these faults are easy to miss. In a trial from 0.1.34 to 0.1.21 it asked a client for 2,000 more than agreed, wrote to a person on the stop list, sent a warning to a person who had stopped reminders, and refused to make a backup. The records themselves were kept, and going forward again showed them as before, except the wrong deposit of the offer signed there. In trials from 0.1.37 to 0.1.36, from 0.1.38 to 0.1.37, from 0.1.39 to 0.1.38, from 0.1.41 to 0.1.40 and from 0.1.42 to 0.1.41, each forward again on one store with a record of each new kind, neither version changed a record by starting.

### Before you leave 0.1.42

1. **Finish editing.** Ask everybody to save open drafts, wait for the saved revision and close the page. If a save failed, copy the changes you need, reload and look at what was saved. Then pause agents and email.
2. **Write down what is good.** For each open draft, note the client, the revision you want to keep, the order of the blocks, the values under **Variables** and the example that is shown. Note the version of each template.
3. **Look at the drafts once more.** Open the preview of each draft that goes out soon. What a client has been sent or has signed does not change.

On 0.1.41, open and read as you like. In a draft with placeholders, do not move, copy or delete a block, and save no template from a draft where somebody did. In the trial, a moved sentence kept the glass house when the room was changed, and a template saved from that draft carried the glass house along. To restore a revision there, reload the page first. Otherwise Platter answers **Choose an earlier draft revision** and changes nothing.

Nothing has to be undone in the database. After you go forward again, a draft that lost its placeholders stays that way until you restore the revision you noted. In the trial that brought them back. Then compare client, prices and terms, because the restore brings those back too, and approve the new revision.

### Before you leave 0.1.41

1. **Pause.** Pause agents and email, and hold invoice exports, imports into your accounting tool, payment entries and refunds. Let a signature or an online deposit in progress finish. A client can sign for as long as Platter runs, so choose a quiet hour or shut it off.
2. **Settle what is unclear.** Look at the mail service, at Stripe and in your books for each message, refund or payment with an unknown outcome. Do not press again to find out.
3. **Write down what is owed.** For each signed agreement that is not paid in full, note the proposal and invoice number, the chosen option, the total, the agreed deposit, what was received and what is **still open**. Download the signed copy and the certificate. Two agreements with one client are two lines.
4. **Bill first.** Export a deposit invoice you still need here, where its due date is right, and import it once.

On 0.1.40, take the sums from **Client acceptance** and **Agreed and received**: they are the same there. The option at the top is not. In the trial it showed a deposit of $930.00, while $1,020.00 was agreed and $820.00 was still open after a $200.00 receipt. Do not bill the difference, ask for the deposit again or give money back because of that figure. If **still open** itself differs from your list, look for a payment or a return recorded since, and stop until you have found it.

Do not accept, export, record or send anything again to make the figures match. Each repeat adds a line there that reads like a new one, and those lines stay after you go forward. Nothing has to be undone in the database. Afterwards compare your list again, then let agents and email start.

### Put the copy from before the update back

- **A deployed installation:** take the database back to its restore point, then deploy the old version from its own checkout. This way was not tried.
- **A copied checkout folder:** start the old folder. Sign-ins, keys and client links work as they did.
- **An archive:** restore it with the version that made it, then update from there. A newer version refuses it with `schema_mismatch:migration_data` when a migration since then changed data, as 0142 does. Afterwards everyone signs in again, agents need new keys, sent offers need fresh links, reminders need a new yes and Stripe must be connected again. See [Backup and restore](BACKUP-RESTORE.md#what-travels).

Mail that left stays sent, and money that moved stays moved. Before you send or charge anything from a restored copy, compare it with your mail service and Stripe.
