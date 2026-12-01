# Adapt Platter to your business

Use a fresh checkout for each installation so it has its own owner and local D1
state. Try the changes in a local installation first. The
[Northwind Freight example](../examples/northwind-freight/README.md) provides
working values for a regional freight carrier.

| Change | Where to make it |
| --- | --- |
| Application name and base brand color | Supply `APP_NAME` and `PRIMARY_COLOR` to `rer setup --answers PATH --non-interactive`. Setup writes `src/branding.json`, which the Lobby and auth screens use. The app and client page use that name in the header and browser title. Proposal verification email uses it in the subject. |
| Customer-facing quote copy and colors | Open a draft's **Document blocks → Brand kit**. Set the brand name, accent, paper and text colors, and the default cover heading. Apply the kit before adding a cover, then add the business copy and save. Preview the client page and PDF. Save that revision as a personal or shared template to reuse it. Set the subject and message under **Review invitation email** after approval and before sending. |
| One category per quote | Create proposal folders under **Team → Shared resource folders** and choose their audiences. Owners and admins can select a folder and confirm its audience when creating a draft, including a draft from a template. The folder is shown in the pipeline, searchable by name, and included in the pipeline CSV. |
| Standard quote lifetime | In `/app/settings`, open **Workspace defaults** and change the expiry period and warning. The installation time zone is under the pipeline's **Report export and email**. A sent quote's calendar deadline is calculated there. To apply future workspace changes to a template, set its expiry and warning sources to **Follow workspace at creation**. |

The document brand is part of a proposal revision. Editing a template applies
to drafts created from it later. Workspace defaults apply to new drafts, and a
sent quote's saved deadline survives a replacement invitation.

Use [proposal folders](PROPOSALS.md#categorize-proposals-with-folders) for a
single internal category. Use a [Client field](PROPOSALS.md#build-a-document)
when a recipient must supply text, a date or a checkbox as part of acceptance.
For a different kind of business field, trace a blank save and a template
start through `src/platter/commands.ts` and `src/platter/templates.ts`. Check
what gets stored on the current proposal and in the revision snapshot before
deciding where the field belongs. The signed-in list uses `state.ts` and
`pipeline.ts`, the HTTP pipeline also uses `search.ts`, and the pipeline CSV uses
`reports/pipeline-csv.ts`. If you store a new value, add a forward migration
and check the installation archive and previously saved proposals.

The same-origin owner command endpoint accepts JSON at `POST /api/platter/command`.
For a blank draft use `proposal.prepare`, and for a template draft use
`template.start`. Each accepts an optional `folderId` with `shareConsent: true`
from an owner or admin. Read visible folder IDs and the workspace defaults
version from `GET /api/platter/state`. Use that version with `workspace.defaults`
to apply only the required setting changes. Obtain owner authority through
the supported local sign-in workflow and keep that browser session private.
