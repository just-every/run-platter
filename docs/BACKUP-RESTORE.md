# Backup and restore

## Take your records to another service

The owner opens **Import** and chooses **All records** under **Download your records**. No command line is needed and the app keeps running. The ZIP holds `clients.csv` (with everyone who asked not to be emailed), `prices.csv`, `proposals.csv`, `proposal-lines.csv`, `payments.csv` and, in `signed/`, the agreement and certificate PDF of each proposal signed in Platter, or the uploaded copy of one signed on paper. More than 25 signed proposals come in numbered parts. Files brought in from an earlier service are a separate download for each move-in.

An agent cannot download these files. It can tell the owner where they are, and what is not in them: templates and saved sections, page views, questions and answers, approvals, reminders and settings. Client links stay on this installation, so open offers need sending again from the new service, and the old links stop working when Platter is switched off. Stripe keeps its own payment history under your account.

The archives below are for restoring into another Platter installation, not for other services.

RER archives preserve Platter's business records so you can restore them into a fresh installation. Stop the running app before exporting or importing so nothing writes during the transfer.

## Make a backup

From your Platter checkout, stop the app and export to a private file using an absolute path outside the checkout:

```sh
rer dev --stop
rer export --output "$HOME/platter-backup.rer"
```

If you ran preview, stop it with `rer preview --stop` too. Keep the archive in a private, backed-up location outside served folders. It contains client and agreement data. Choose a new filename when keeping another dated copy.

## Back up a deployed installation

`rer export` saves the copy on your computer, not the deployed one. Do this before you update a deployed installation. Run the commands from the checkout that deployed it, with the same `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in your private environment.

The deployed database is called `platter-production-db`. With `rer deploy --environment NAME` it is `platter-NAME-db`; `rer deploy --dry-run` prints the name after **D1 database**.

**A quick way back.** Note the restore point Cloudflare holds right now:

```sh
npx wrangler d1 time-travel info platter-production-db
```

It prints a bookmark and the command that takes the database back to it. This is a restore point, not a copy to keep: it stays inside Cloudflare and lasts a limited time. Going back also drops everything saved after that point.

**A copy to keep.** Pick a quiet moment, because Platter answers nothing while the export runs. Choose a file outside the checkout:

```sh
npx wrangler d1 export platter-production-db --remote --output "$HOME/platter-2026-12-23.sql"
```

Keep the file private, and any download link Cloudflare shows while it works. It holds everything in the database: client and agreement data, and also sign-in sessions, working client links and queued mail, which the archives above leave out. A file or restore point from before a client erasure still holds that client.

Attachments, pictures and signed PDFs are in the database, so they are in the file. Platter keeps nothing in object storage. Your deployment settings and secrets are not in it: `OWNER_EMAIL`, `SESSION_SECRET`, `SETUP_TOKEN`, `MAIL_API_KEY` and any other keys you supplied. Keep `.rer/deploy/production.secrets.env` privately as well. Connected accounts in the file can only be read with the same `SESSION_SECRET`.

### Put the file back

Do not load the export itself. A record over 100,000 bytes, such as a signed PDF of 49 KB, stops wrangler with `statement too long: SQLITE_TOOBIG`. So does one saved template or library section, with `no such table: main.p_resource_folders`, because the export puts some records before the table they point to. Either way nothing is loaded. Make a loadable copy first, from this checkout:

```sh
rer run loadable-backup "$HOME/platter-2026-12-23.sql" "$HOME/platter-loadable.sql"
```

It writes a new private file with all tables first and the same records after them, the long ones in pieces that the database joins again. It changes no database and leaves the export as it was.

**If you already hold such an export**, nothing in it is lost. Run the same command on that file. The command comes with version 0.1.35, and the file may be from any earlier one: run it from a second checkout of 0.1.35 or later if yours is older. You need no new export.

**Check it on your computer.** Do this with every backup you count on. Load the copy into a new, empty folder, then count some records and look for broken links between them:

```sh
npx wrangler d1 execute foundation --local --persist-to "$HOME/platter-check" --file "$HOME/platter-loadable.sql"
npx wrangler d1 execute foundation --local --persist-to "$HOME/platter-check" --command "SELECT (SELECT count(*) FROM p_proposals) AS offers, (SELECT count(*) FROM p_agreement_artifacts) AS signed"
npx wrangler d1 execute foundation --local --persist-to "$HOME/platter-check" --command "PRAGMA foreign_key_check"
```

`foundation` is the database's name on your computer. Loading can take a few minutes. The last command should list no results. Delete the folder afterwards; it holds the same private data.

**Put it into a deployed installation.** The copy goes into an empty database, or into one that `rer deploy` has just made. Leave the old installation as it is until the new one is checked.

1. Deploy the version that made the backup, from its own checkout. A database of a newer version refuses the file. Update after the restore.
2. Use the same `OWNER_EMAIL` and `SESSION_SECRET` as before, and set `MAIL_PROVIDER` to `none` for now. The file also holds queued mail, and no letter should leave a copy you have not checked.
3. Deploy beside the old installation with a new name, then load the copy into its database:

   ```sh
   rer deploy --environment recovery
   npx wrangler d1 execute platter-recovery-db --remote --file "$HOME/platter-loadable.sql"
   ```

4. Sign in with `rer signin --environment recovery`. Open some offers and signed agreements, and compare the counts above.
5. Give Platter the stops people have said since the backup, on Clients or with `platter.stops.take`. The file does not know them.
6. Turn off the old installation before you turn mail on here, so that only one of them writes to clients.

The load replaces the empty tables of the new installation. A database that already holds clients or offers refuses the whole file with `this database already holds clients or offers`, and one of a newer version with `this database belongs to a newer version than the backup`. Neither is changed. Client links in the file belong to the old address, so send open offers a fresh client link from the new one.

These steps were tried between databases on one computer, with signed agreements of 60 KB and 1.9 MB, close to the 2 MB that D1 takes in one record. Every record came back the same. Loading the copy into a hosted database, and running a hosted installation from it, were not tried. Until you have tried it with your own account, note the restore point as well.

## What travels

Archives preserve owner identities, clients, proposals, revisions, recorded approvals, immutable acceptances, retained invoice CSVs, import journals, erasure history, and requested items with their answers, checks and files. Workspace and template delivery defaults, independent inheritance choices, shared reminder-message templates and choices, proposal snapshots and link-free delivery-settings/reminder history also travel. Scheduled-reminder authorizations and invitation transport do not; after restoring, a sender must explicitly authorize each schedule again with the recipient’s IANA time zone.

Sign-in sessions, agent keys, client invitations, verification sessions, outbox messages and private provider settings do not travel. Set up private configuration again after restoring. Sent offers need fresh client invitations, and agents need new keys.

## Restore into a fresh clone

Keep the original installation and its archive until you have checked the restored copy. Clone Platter into a new folder, then run these commands from that new checkout before launching it:

```sh
rer import --input "$HOME/platter-backup.rer" --yes
rer setup --owner-email you@example.com
rer dev
```

Adjust the archive path to its actual location. Use the same owner email stored in the backup. A review installation may have used the `owner@FOLDER.test` address printed by its original `rer dev`; retain that original address even if the new checkout has a different folder name. This preserves the archived owner and approval authors.

Restore an archive with the version of Platter that made it, then [update from there](updating.md). A newer version can refuse it with `schema_mismatch:migration_data`, and an older one refuses it always.

Import requires empty local D1 and a valid archive. It refuses a nonempty destination or a damaged archive. Do not start `rer dev` in the fresh clone before importing: launch prepares local data.

Open the restored installation's private **RER_OPEN** link, finish setup as needed and inspect your clients, proposals, approvals, accepted agreements and retained invoices. Configure the private hosting and mail settings again before using a deployment.

## Restore older data after an erasure

When restoring an older backup after a client erasure, always supply a newer backup containing the erasure journal. The pinned runner requires the journal to be a private file inside the destination checkout; `--journal ../latest.rer` is refused before the journal is read.

Keep your original backups outside the checkout. From the fresh, empty destination, make a temporary private copy of the newer backup in the ignored recovery directory:

```sh
mkdir -p .rer/recovery
chmod 700 .rer/recovery
cp ../latest.rer .rer/recovery/latest.rer
chmod 600 .rer/recovery/latest.rer
rer import --input ../old.rer --journal .rer/recovery/latest.rer --yes
```

Adjust the two source paths to your backups' actual locations. If the older backup contains erased data, Platter refuses the whole restore and leaves the destination empty. Do not retry that older backup without its journal. Restore the newer backup instead:

```sh
rer import --input ../latest.rer --yes
rm .rer/recovery/latest.rer
```

Remove the temporary journal only after the restore finishes. Keep the original newer backup with the erasure history whenever you retain older backups, then continue with the owner setup and access checks above. Accepted agreements and invoice amounts remain retained.

## Reconnect access

For each restored sent proposal, open it as the owner and choose **Send fresh client link**. This issues new access while keeping its frozen terms. Create replacement credentials in **Agent access** for agents that still need them. Connect [the tool that keeps your deals](PROPOSALS.md#show-offers-on-your-deals) again. See [proposals](PROPOSALS.md) and [agent access](AGENT-ACCESS.md).

Apart from [Back up a deployed installation](#back-up-a-deployed-installation), these instructions cover local archives. See the [local command reference](../RUN-LOCALLY.md) for transfer flags and limitations, and the [README](../README.md) for Platter-specific ownership and deployment instructions.
