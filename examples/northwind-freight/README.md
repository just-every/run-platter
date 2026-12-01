# Northwind Freight

Northwind Freight is an invented 60-truck carrier based in Columbus, Ohio. Its
dispatch desk covers Ohio and nearby states with scheduled dry-van loads,
expedited runs and drop trailers. Quotes expire after seven calendar days
because truck availability and rates change during the week.

## Start a local example

Use a fresh checkout of this branch. From its root, with the launcher and
runtime available as described in [RUN-LOCALLY.md](../../RUN-LOCALLY.md), run:

```sh
rer install
mkdir -p .rer
platter_answers=$(mktemp .rer/northwind-answers.XXXXXX)
install -m 600 examples/northwind-freight/setup-answers.json "$platter_answers"
rer setup --answers "$platter_answers" --non-interactive &&
  rm -f "$platter_answers" &&
  rer dev
```

Setup writes this checkout's application name and primary color to
`src/branding.json`. Open the private local sign-in URL from `rer dev` and finish
first-run setup. The example uses an invented mailbox and local development mail.

## Prepare and check a quote

Use the values in [quote.json](quote.json) in the following order.

1. On **Proposals**, use **Report export and email → Installation time zone**
   to save **America/New_York**. At `/app/settings`, set **Workspace defaults →
   Default expiry days after sending** to **7** and leave the warning at **1** day.
2. In **Team → Shared resource folders**, create one **Proposals** folder per
   category in the example. Leave the team list empty for workspace visibility
   and confirm the audience. Add the sample shipper in **Clients**.
3. Under **Proposals → Prepare a proposal**, enter the quote, select **Dry van,
   scheduled** under **Folder for new proposal**, and confirm its audience.
   Prepare the draft. The quote should show a seven-day period in **Expiry and
   reopening**.
4. Under **Document blocks → Brand kit**, set the name to **Northwind Freight**,
   the accent to **#165B55**, the text to **#1C1C24**, the paper to **#FFFFFF**,
   and the font to **Sans serif**. Set the example cover heading, click **Apply
   brand kit**, then add a **Cover page** with the example copy. Save and open
   **Preview** to see the branded client page. Use **Save personal template**
   with the name **Northwind regional quote** if you want to reuse that cover
   and wording.
5. Approve the revision, then use the example subject and message under
   **Review invitation email** before sending. Open the resulting private
   client link. Check the name, cover, accent and expiry date. In development,
   Platter captures client verification mail locally on the owner's proposal.
6. Return to the pipeline, search for **dry van, scheduled**, and confirm the
   quote's folder appears on its row. Open **Download pipeline CSV** and check
   that **Proposal folder** contains the same value. Clear the query and try
   the **Proposal folder** filter as well.

The category is internal to dispatch. The customer sees the quote and terms,
and the category travels with business records in an installation archive.
