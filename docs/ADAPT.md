# Adapt Platter for a business

Use a fresh checkout reserved for the adaptation so the original review install
and its settings remain available. The [Northwind Freight example](../examples/northwind-freight/README.md)
walks through an actual quote.

| Change | Where to make it | Where to check it |
| --- | --- | --- |
| Business name and accent | Set `name` and a six-digit hex `primaryColor` in [src/branding.json](../src/branding.json) before first setup. The setup form also accepts application name and brand colour. | Lobby, sign-in, owner app and client proposal frame. |
| Customer-facing copy | Set `clientIntro` for the proposal page and `invitationIntro` for the default invitation email. Leave them empty to keep the seed's copy. | Open a client preview and review the invitation before sending. The owner can edit the invitation for a particular quote. |
| An internal proposal field | Set `proposalReferenceLabel` in the same file to enable one optional, single-line reference up to 120 characters. | Create a blank or template-based draft, revise it before sending, search by the reference in the proposal pipeline, and download the filtered pipeline CSV. |
| Default workflow | As owner or admin, go to **Vendor documents → Workspace defaults** at `/app/settings`. Set the desired expiry period and save. | Prepare a blank draft and inspect its expiry. Drafts copy the current setting. Templates can have their own overrides. |

Prepare the setup state before deploying this checkout. Pass the private
answers file with
`rer setup --answers /path/to/answers.json --non-interactive`. Then run
`rer deploy --dry-run` to validate the deployment plan.

Setup preserves the extra branding properties when it saves its name and
colour answers. A previously installed checkout can have saved setup answers,
so start with the business profile before setup. Branding is bundled with the
app. Restart dev after changing it and rebuild for a production install. The
hosted Platter run site and documents describe the seed. The installed app
frames and proposal wording are the business customizations in this recipe.

The proposal reference is persisted with the proposal and included in
installation backups. Use `rer export` and `rer import` for a round trip. The
pipeline CSV is a report and has no proposal import command. With the field
enabled, send `proposalReference` in
`proposal.prepare` or `proposal.revise` through the signed-in or agent draft
command door. It can be supplied when starting from a template as well.
Omitting it during revision preserves the current value. An empty string clears
it. Copies start with an empty reference. The first send freezes it as internal
reporting metadata. Restore the same business profile alongside a backup to see
the field after restore.

The business recipe uses the existing setup branding and workspace settings.
Platter's shared code supplies the client wording slots and the reference's
composer, storage, search, and CSV plumbing. For additional fields, trace
`proposal.prepare` in [commands.ts](../src/platter/commands.ts), use a forward D1
migration, and update both the [SQL candidate search](../src/platter/search.ts)
and the [pipeline's exact match](../src/platter/pipeline.ts). The existing
[CSV formatter](../src/platter/reports/pipeline-csv.ts) preserves the applied
filters and escapes spreadsheet formulas.
