# Marigold Studio PandaDoc exports

All names, addresses, documents and prices in this fixture are synthetic. The ZIPs follow the structure of a PandaDoc bulk PDF download. The report and catalog use their published CSV headers. The two JSON files are offline responses in the published List Contacts and List Members shapes.

- `documents-01.zip` and `documents-02.zip` contain 71 PDF entries including one overlapping download. Two documents share a title and have distinct PDF bytes. One completed PDF sits under an archive folder.
- `document-activity.csv` has 72 rows, including two removed documents with no downloadable PDF. It uses UTC report columns and includes currency, completion, recipient and source URL fields.
- `contacts.json` has 96 records, including two distinct IDs sharing a mailbox. It includes Japanese address fields, accented text and null values.
- `members.json` has 27 records, including an inactive member, a custom role and an active member whose email is unverified. The timestamps include offsets around daylight-saving changes.
- `catalog.csv` has 28 products including a two-component bundle, long multiline text, five-place decimals in CAD, a custom column and one expired image URL.

The [move-in documentation](../../docs/MOVE-IN.md#move-a-pandadoc-workspace-from-saved-files) links to the source formats and specifies the local command.
