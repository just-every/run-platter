# Bring a second person into Platter

The **Team** page manages product roles, teams and time zones. A person signing in through the underlying account system gets a sales role unless the workspace assigns a more specific product role. In a hosted workspace with configured mail, use **Team → Invite a member** to issue the exact role and team grant. The person opens their own email link and verifies their mailbox. The invitation expires and still depends on the issuer's authority when accepted. Reissue expired or revoked invitations from Team.

For quote preparation, a **Content editor** can work on their own drafts and exact proposals shared with them. The role cannot send or approve offers or change workspace approval rules. A **Sales** member can send their own or shared proposals when approval is satisfied. A **Viewer** can see proposals owned by people in their teams, plus proposals shared directly with them, and cannot edit drafts. Choose Sales when sending is part of the job. A team membership by itself does not give a content editor access to another person's draft. See the current [role matrix](contract-behavior.md#team-001) for other roles and partial capabilities.

## Rehearse without mail on one computer

Use a synthetic account in a local copy. Run `rer dev --as member` from the running checkout. Open its private link in a separate browser profile to create the built-in local person `member@dev.localhost`. The first entry gives it the default Sales role. In the owner profile, open **Team**, create the team if needed, find the local member under **Members**, choose **Content editor** and the team, then select **Save membership**. Reopen the member profile and confirm that its header shows the new role. Keep both links private.

As the owner, open one draft and use **Collaborators** to share it with the member. Use the editor profile to change the document on that draft. Verify that **Send** and **Approve** are unavailable and that a second unshared draft is absent from the list and refused when opened directly. The owner still controls the Clients CSV and workspace approval settings.

Local development sends no team email. The built-in persona and the owner assigning its product role rehearse authorization on the running app. Use a configured hosted install and real mailbox verification to exercise invitation delivery and acceptance. Signing into an invited address with `rer dev --as EMAIL` does not complete Platter's pending team grant.

An archive restores normal members and team grants. The runner suspends synthetic development personas on export and drops pending invitations and sessions. To rehearse again in an isolated restored checkout, add a new entry such as `{ as: 'member-recovery', role: 'member', displayName: 'Recovery editor' }` to [`src/dev-personas.ts`](../src/dev-personas.ts). Run `rer dev --as member-recovery` and assign its product role from Team as above.
