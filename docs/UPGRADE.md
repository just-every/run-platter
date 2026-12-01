# Upgrade an adapted Platter installation

Keep your business changes in commits on your own branch and track the seed release you started from. Keep example values, template recipes and business-owned assets in your own directory. Document which settings live in the installation. The document brand, templates, approval rules, client categories and active team memberships are database records. The installer's application-wide name and colour are written to `src/branding.json`. If you customize those, keep the desired values in a tracked business profile and account for any local change to that file before merging.

## Rehearse the source update

Use the verified upstream release tag. If you cloned directly from the seed, `origin` already points there. When your company's fork is `origin`, use its configured seed remote instead. These commands assume a clean business branch and use a detached worktree to keep the running checkout and its database available.

```sh
git fetch origin tag NEW_TAG
git log --oneline OLD_TAG..NEW_TAG
git diff --stat OLD_TAG NEW_TAG
git diff --name-status OLD_TAG NEW_TAG -- migrations/
git worktree add --detach ../platter-upgrade HEAD
cd ../platter-upgrade
git merge --no-commit --no-ff NEW_TAG
```

Replace both tags with the releases you use. A clean merge can still change behavior. Review the staged diff before completing it and read the release notes. An example directory that the seed leaves alone merges cleanly. Edits to the same lines in the app shell, setup manifest or application branding can conflict. Keep the business behavior you need and carry forward the release's changes. Use `git diff --name-only --diff-filter=U` to list unresolved paths. To discard a merge attempt, run `git merge --abort` in the rehearsal worktree.

Preserve the names and bytes of migrations already applied in either installation. Add a later migration for new business schema changes. If the two branches added incompatible migrations, reconcile them with the migration history of every installation you intend to upgrade before trying the restore. RER checks that history when importing.

If `sources.lock.json` conflicts, select one side as a temporary input, resolve and stage the actual source changes, then regenerate the lock with the merged checkout's pinned tools. When `CONTRACT.md` changes, regenerate its derived views before locking. Keep the dependency lockfile consistent with the merged manifest. The source lock records actual checkout bytes, including any tracked branding change.

```sh
rer install
rer run --script src/base/contract-docs.mjs write
rer run --script src/base/contract-docs.mjs check
git add ACCEPTANCE.md docs/CLAIMS.md
rer run --script scripts/edition-authoring/cli.mjs lock
rer run --script scripts/edition-authoring/cli.mjs check
git add sources.lock.json
```

## Rehearse the data update

1. From the old install, pause writes and make and verify a [full archive](BACKUP-RESTORE.md). Record the exact source commit and the original owner email. Keep business source and private provider configuration in their existing backup stores.
2. Import the archive into the empty rehearsal checkout **before** starting dev or setup there. Configure the same archived owner locally, then open the app. Follow the restore guide for older backups affected by erasure.
3. Verify client and proposal counts, one searchable client category and its CSV, one sent or accepted offer including any document media and an invoice, and the business's approval flow. Check a narrow [team role](TEAM.md) in a separate browser profile. Create a test proposal to check which defaults apply to new records. Re-export and compare the inventory. An additive migration can change the schema and content hash, so verify retained record counts and business values as well.
4. Stop the rehearsal app, run `rer check` and the relevant verification shard or `rer verify`, then integrate the tested source merge into the business branch. For a local cutover, repeat the backup and restore with the latest data after the write pause. Keep the old source and archive until the new install passes the business checks. Rolling back source alone can leave it facing a newer schema. Restore into a fresh checkout of the old source with the pre-upgrade archive when you need that rollback.

The [source reuse notes](SOURCE.md) describe how Platter itself was assembled. Updating a business copy means merging the Platter release. Its runtime and migration inventory follow the merged checkout.
