# Platter

Proposals and quotes for a small Australian agency or studio. Prepare two priced options, approve the exact offer, let a client accept one after email verification, and keep the agreement and a once-only deposit invoice export.

New offers use **USD**. Existing first-release offers and agreements retain their **GST-free AUD** amounts and invoice files without conversion. USD proposals include Stripe deposit collection after signing; current wallet and bank-verification qualification gaps are recorded under PAY-001. Platter does not calculate sales tax. [ACCEPTANCE.md](ACCEPTANCE.md) names the supported jobs.

## Run from a fresh clone

Install Git, then follow the same two steps shown on the site's **Run** page:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
```

If the installer prints a PATH activation command, run it in this terminal before step two. It makes `rer` available now and in new terminals.

```sh
rer dev just-every/run-platter
```

Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-platter` performs both steps. You do not need to install pnpm yourself.

To start it again later, run `cd run-platter && rer dev` from the folder where you first launched it. If installation or launch is interrupted, use that same command to resume; if you are already inside `run-platter`, run `rer dev`. Follow any repair command printed by the launcher before retrying.

Already working in a Git checkout? Run `rer dev` from its root, with no repository argument. It will use that checkout, including your changes. If the pinned Node or pnpm download fails but npm works, use the [exact-version npm fallback](RUN-LOCALLY.md#recover-a-pinned-runtime-download). If setup claims the owner and then fails in a Linux container, see the [child reaper launch command](RUN-LOCALLY.md#run-in-a-linux-container-without-child-reaping).

RER installs the pinned dependencies, selects Node 22.20.0, creates local D1, and opens a local owner account. First-run time and disk use depend on what is already cached. Open the private owner link printed in your terminal, under **Open your app** and again as `RER_OPEN`. Keep both lines out of shared logs. Complete the short setup screen, then open **Proposals** at `/app`.

For a real owner's local install, install rer as above, then run `rer setup just-every/run-platter --owner-email you@example.com` in place of the start command, then `cd run-platter && rer dev`. Review installs use a local owner automatically. To stop the managed server, run `rer dev --stop`.

The run site is live at https://run-platter.com, with the run page at https://run-platter.com/run. Locally, the address printed as `RER_SITE` has the same marketing homepage, `/run` and [the docs](docs/README.md). The installed app’s `/` is the Lobby.

## Set up with company details

An installer can pass a private JSON answers file in the checkout to `rer setup --answers .rer/company.json --non-interactive`. Set `OWNER_EMAIL` for the designated owner and include a `company` object. Use `name`, `timeZone`, `about` and `offers` where known. Each offer can supply a `name` and `description`. The company introduction and service names are public.

Once setup claims the owner, the signed-out homepage introduces the company and explains how to open a private proposal. Staff go directly to **Proposals** and can use the company introduction and service descriptions from the shared content library. Add a client and enter the actual scope, prices and deposit when preparing an offer. The installer records its changes in **Audit log**, keeps existing library content and time zone settings, and applies the company content once.

## Send and accept an offer

1. Open **Clients**, add your client's name and email, then return to **Proposals**.
2. Prepare a proposal with its scope, two option labels and prices, and the deposit percentage. Open the proposal from the list.
3. Review both prices and scope, click **Approve this revision**, then **Send approved proposal**. The owner approves the exact revision; saving a draft revision clears prior approval. Sent and accepted offers are frozen.
4. Open **Open client proposal**, preferably in another browser session. Request the email code. Locally, no external email is sent: return to the owner's proposal and read **Local development mail**, then enter the six-digit code on the client page. On a configured deployment the code goes to the client's mailbox.
5. Choose an option, enter the client's full name, confirm acceptance, and click **Accept proposal**. The acceptance shows the agreed total and deposit.
6. Return to the owner's proposal and click **Export invoice CSV**, then **Download deposit invoice CSV**. Repeating export returns the same invoice. Import it into your books once; Platter cannot prevent you importing a downloaded file twice. The CSV uses Xero sales-invoice columns and account code 200. Retained AUD invoices keep GST Free Income; new USD invoices use No Tax because sales tax is not calculated. Confirm these fit your books before importing.

An expired or lost client verification can be replaced with **Send fresh client link** on a sent proposal. It revokes the earlier link and session without changing the offer. Client codes expire after ten minutes, permit five attempts, and have a one-minute resend interval. The invitation itself remains valid until replaced or accepted; treat it as private.

## Prepare with an agent

In **Agent access**, create a key and store the once-shown value securely. It expires after 30 days and can be revoked immediately. Agent keys can read proposal context and prepare drafts, never approve, send, erase, import or export. Browser members can prepare drafts; the owner handles commitment and access.

Use the HTTP command door with an `Authorization: Bearer` header. Keep credentials in your client's private configuration, never in source or shell history:

```text
GET  /api/platter/agent/context
POST /api/platter/agent/command
{"name":"proposal.prepare","input":{"clientId":"...","title":"Brand photography","scope":"Studio shoot and edited photographs","optionOne":"Essentials","priceOne":"2400.00","optionTwo":"Campaign","priceTwo":"4200.00","depositPercent":"25"}}
```

`proposal.revise` takes those fields plus `id` and the current `version`. Owner browser actions record the approval author, time and revision. Agent credentials are tied to the active owner and their current account version.

## Move in and preserve data

Open **Import**, paste [fixtures/clients.csv](fixtures/clients.csv), and click **Preview import**. Review the names, emails and conflicts, then **Apply reviewed import**. **View journal** shows retained originals and changes; **Undo import** removes only unchanged clients with no dependent proposals. Larger imports may need **Resume reviewed import** or **Continue undo**. See [Client CSV shape and limits](docs/MOVE-IN.md).

Clients without proposals or import history can be erased in **Clients** by typing their exact name. Accepted business agreements remain retained. Undo an unused import before attempting to erase its records.

Stop the app before an archive operation:

```sh
rer dev --stop
rer export --output "$HOME/platter-backup.rer"
```

Backups are private files and must stay outside the checkout and served folders. Restore into a fresh clone with empty D1:

```sh
rer import --input "$HOME/platter-backup.rer" --yes
rer setup --owner-email you@example.com
rer dev
```

Use the same owner email that the backup contains in the setup step above. A review backup may use the `owner@FOLDER.test` address printed by its original `rer dev`; keep that original address when restoring into a differently named checkout. This protects the archived owner and approval authors.

Owner identities, business records, revisions, approvals, acceptances, invoice CSVs and import journals travel. Sign-in sessions, agent keys, client invitations, verification sessions, outbox messages and private provider settings do not. Use **Send fresh client link** for a restored sent proposal. RER refuses a nonempty destination or damaged archive. When restoring an older backup after erasure, follow the [older-backup recovery steps](docs/BACKUP-RESTORE.md#restore-older-data-after-an-erasure). They stage a temporary private journal in the destination's ignored recovery directory, as the pinned runner requires. An older archive containing erased data is refused; restore the newer backup instead, then remove the temporary journal. Never retry an older backup without its erasure journal.

## Deploy to your account

Use your own Cloudflare account, D1 and verified mail sender. A push does not deploy. Keep the generated `proposals/platter` project, `proposals-platter` Worker, and `foundation` D1 identities unchanged.

1. Stop local dev. Supply `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` privately in the environment. `deploy.json` starts with `MAIL_PROVIDER` `none`: mail is off, sends are refused with `mail_off` and no sender or mail key is needed. To send email, set your verified `MAIL_FROM` and a supported `MAIL_PROVIDER`, and supply `MAIL_API_KEY`. Supply `OWNER_EMAIL`, `SESSION_SECRET` and `SETUP_TOKEN` through the private environment named by `deploy.json`. Generate fresh random secrets; never commit them.
2. Run `rer deploy --dry-run` to build and inspect the plan locally, without credentials or provider requests. A real `rer deploy` without Cloudflare access prints the account inputs and their purposes before building or contacting the provider. Invalid mail configuration also stops before building.
3. Commit your nonsecret configuration, then run `rer deploy`. RER provisions the declared resources on that account, applies all migrations, configures the origin and checks health. [OPERATIONS.md](OPERATIONS.md) covers account permissions and private configuration.
4. Use `rer signin` for the hosted owner's initial entry, then complete setup. Test real mail with your own mailbox before inviting clients. Mail marked **Accepted by provider** means handoff, not delivery. An uncertain provider attempt is retained and is not retried automatically.

The optional product domain is not needed to run or deploy this seed. Build the run site locally with `rer build --site` to review its homepage and `/run` page.

## Development

To adapt this seed for a business, see [Adapt Platter](docs/ADAPT.md) and the
[Northwind Freight example](examples/northwind-freight/README.md).

The checkout uses its own pinned `@runeditrun/rer` package and Node 22.20.0. After stopping dev:

```sh
rer verify
```

Full verification builds the Worker and run site, typechecks, and runs browser, Worker/D1 business-flow and archive suites. It can take well over ten minutes. For a shorter local loop, run `rer check` for the command contract, then `PLATTER_VERIFY_SHARD=core rer verify` for generated contract docs, builds and types. Run the tests for the behavior you changed as well. See [the verification workflow](.github/workflows/verify.yml) and [source reuse](docs/SOURCE.md).
