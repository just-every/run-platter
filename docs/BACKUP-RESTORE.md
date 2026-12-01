# Backup and restore

Use a **RER installation archive** to take the complete supported business dataset out of a local installation. The archive contains verified JSON records and binary payloads. It can be read independently of a running app and restored by RER.

For spreadsheets, download the client list from **Clients**, the proposal pipeline from **Proposals → Report export and email**, and the deposit invoice from each accepted proposal. Clear client or pipeline filters before exporting the full report. The client list includes the optional category. CSV reports cover their displayed records. Use the installation archive for linked proposals, revisions, files, agreements and history.

## Make and verify a backup

Pause writes. From your Platter checkout, stop dev and preview if running and choose a new private file outside the checkout:

```sh
rer dev --stop
rer preview --stop
mkdir -p -m 700 "$HOME/platter-backups"
archive="$HOME/platter-backups/install-$(date -u +%Y%m%dT%H%M%SZ).rer"
rer export --output "$archive"
rer run --script scripts/inspect-archive.mjs "$archive"
git rev-parse HEAD
```

Use an absolute path for a file outside the checkout. If the export receipt displays a relative path with `..`, retain the original absolute path for import. Keep the backup in a private location outside served folders. Record the source commit, original owner email and the inventory with the backup. Keep business source and private operational settings in their existing backup stores.

The inspector verifies the entire archive before reporting table names and row counts, binary counts, migration names, schema and content hashes, exclusion names and required configuration names. It reads no running installation and shows no record values. The content hash lets you compare exports of the same schema when neither install has had new writes. Keep the original archive even after an inspection succeeds.

## What travels

Archives preserve owner and active member identities, product roles, teams and recorded collaboration, clients and their categories, proposals, revisions, recorded approvals, immutable acceptances, retained invoice CSVs, document media, import journals and erasure history. Document brand kits, templates, approval rules, workspace and template delivery defaults, independent inheritance choices, shared reminder-message templates and link-free delivery history travel with the data.

New sessions and agent keys are needed after a restore. Client invitation links, pending staff invitations, verification sessions, outbox messages, provider credentials and local settings are excluded. Synthetic development personas are suspended in the archive. Provision equivalent local test access as needed. Scheduled reminders and other outbound work need new authorization. Establish private settings again from the destination's setup and your configuration store.

## Restore into a fresh checkout

Keep the original installation and its archive until you have checked the copy. Start from a new checkout of the original source commit, or from a candidate [upgrade](UPGRADE.md) with its migration history intact. Run these commands there before setup or dev creates owner rows:

```sh
rer install
rer import --input "$HOME/platter-backups/INSTALLATION.rer" --yes
rer setup --owner-email you@example.com
rer dev
```

Substitute the actual absolute archive path. Use the same owner email stored in the backup, including the original `owner@FOLDER.test` if it was a review install. This preserves the archived owner and approval authors. Import requires empty local D1 and refuses damaged archives and incompatible migration histories.

Open the restored installation's private **RER_OPEN** link and finish setup as needed. Check client and proposal counts, search for a client category and download the CSV, open an accepted agreement and invoice, and review approval settings and team access. Re-export to a new file and inspect it. Reads that add audit entries and new setup or migration changes can change the content hash. Compare the relevant table counts and business values in that case.

## Restore older data after an erasure

When restoring an older backup after a client erasure, always supply a newer backup containing the erasure journal. The pinned runner requires the journal to be a private file inside the destination checkout; `--journal ../latest.rer` is refused before the journal is read.

Keep your original backups outside the checkout. From the fresh, empty destination, make a temporary private copy of the newer backup in the ignored recovery directory:

```sh
mkdir -p .rer/recovery
chmod 700 .rer/recovery
cp "$HOME/platter-backups/latest.rer" .rer/recovery/latest.rer
chmod 600 .rer/recovery/latest.rer
rer import --input "$HOME/platter-backups/old.rer" --journal .rer/recovery/latest.rer --yes
```

Adjust the two source paths to your backups' actual locations. If the older backup contains erased data, Platter refuses the whole restore and leaves the destination empty. Do not retry that older backup without its journal. Restore the newer backup instead:

```sh
rer import --input "$HOME/platter-backups/latest.rer" --yes
rm .rer/recovery/latest.rer
```

Remove the temporary journal only after the restore finishes. Keep the original newer backup with the erasure history whenever you retain older backups, then continue with the owner setup and access checks above. Accepted agreements and invoice amounts remain retained.

## Reconnect access

For each restored sent proposal, open it as the owner and choose **Send fresh client link**. This issues new access while keeping its frozen terms. Create replacement credentials in **Agent access** for agents that still need them. See [proposals](PROPOSALS.md) and [agent access](AGENT-ACCESS.md).

These instructions cover local archives. Hosted transfer is unavailable through the Platter archive commands. See the [local command reference](../RUN-LOCALLY.md) for transfer flags and limitations, and the [README](../README.md) for Platter-specific ownership and deployment instructions.
