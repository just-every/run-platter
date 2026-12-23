# Update Platter from an older version

For the owner, or an agent that updates an installation for one. Find your version with `rer describe` or in `package.json`. In both tables below, only the rows newer than your version concern you. Each version links to its full notes.

## Can you go back?

Settle this with the owner before you start.

- **An older version on the updated database: only with faults.** What was recorded since stays there, but the older version misreads or hides some of it. Each version you go back adds more. See [Going back](#going-back).
- **A version before 0.1.25: not to work on.** The notes of 0.1.22 to 0.1.25 allow the older version only shut off, with nobody writing and nothing sending.
- **A version before 0.1.31, once you have an offer with VAT, GST or a saved national rate: no.** Pages that show such an offer fail, and your client's link with them.
- **The state before the update: yes**, from the copy you make in step 2. Everything recorded after that copy is lost: signatures, payments, stops and messages.

So make the copy, check the updated installation the same day, and decide then. After that, mending forward is usually better than going back.

## Steps

1. Read the rows newer than your version, oldest first. Ask the owner what only they can answer: when Platter may be down, who may get new permissions, and whether the way back above is acceptable.
2. Stop everything that writes, then make the copies. For a deployed installation, follow [Back up a deployed installation](BACKUP-RESTORE.md#back-up-a-deployed-installation) and note the restore point. On your own computer, stop with `rer dev --stop` and copy the whole checkout folder, hidden folders included. It keeps sign-ins, keys and client links. An archive from `rer export` leaves these out.
3. Look at what is waiting: requests for a yes, unsent mail, deposits the bank is working on. Answer what you can before the update.
4. Bring the new version into your checkout, for example `git merge v0.1.34`, and keep your own changes. Install the frozen dependencies with `corepack pnpm install --frozen-lockfile`, then `rer build`. Do not rename or edit a migration that has run.
5. Start it with `rer dev`, or run `rer deploy --dry-run` and then `rer deploy` for a deployed one. Both apply the missing migrations in order.
6. Check before you let people in: one signed offer, its PDF and its balance, one client link, the waiting requests, the agents' keys. Then list the tools again in each connected client.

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

## Going back

Read from the top down to the version you want to run. Every row on the way applies, not only the last one. First make a backup with the version you are leaving: an older version refuses to back up a store with migrations it does not know. Then pause mail and agents, run the older version's code on the same database, and keep every migration.

| Leaving | What the older version gets wrong, or loses | Before you go |
| --- | --- | --- |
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

An older version starts on the newer store and shows no warning, and these faults are easy to miss. In a trial from 0.1.34 to 0.1.21 it asked a client for 2,000 more than agreed, wrote to a person on the stop list, sent a warning to a person who had stopped reminders, and refused to make a backup. The records themselves were kept, and going forward again showed them as before, except the wrong deposit of the offer signed there.

### Put the copy from before the update back

- **A deployed installation:** take the database back to its restore point, then deploy the old version from its own checkout. This way was not tried.
- **A copied checkout folder:** start the old folder. Sign-ins, keys and client links work as they did.
- **An archive:** restore it with the version that made it, then update from there. A newer version refuses it with `schema_mismatch:migration_data` when a migration since then changed data, as 0142 does. Afterwards everyone signs in again, agents need new keys, sent offers need fresh links, reminders need a new yes and Stripe must be connected again. See [Backup and restore](BACKUP-RESTORE.md#what-travels).

Mail that left stays sent, and money that moved stays moved. Before you send or charge anything from a restored copy, compare it with your mail service and Stripe.
