# Northwind Freight

Northwind Freight is an invented 60-truck dry-van carrier based in Columbus,
Ohio. Its dispatch team quotes regional freight in Ohio and neighboring states.
The team records an internal origin-to-destination lane on each quote so it can
find and export comparable work. Quotes expire seven calendar days after sending
because spot rates and truck availability change quickly.

## Try it locally

From a fresh Platter checkout reserved for this example:

```sh
cp examples/northwind-freight/branding.json src/branding.json
rer dev
```

Open the private owner link in the terminal and finish setup. Under
**Vendor documents → Workspace defaults** (`/app/settings`), set **Default
expiry days after sending** to **7** and click **Save workspace defaults**.
Do this before preparing a quote. Existing proposals retain their own settings.
For a real owner, use [the owner setup commands](../../RUN-LOCALLY.md#install-for-a-real-owner)
after copying the branding file.

## Check a quote

1. Create a client called Lake Erie Components with `shipping@example.test`.
2. Prepare a proposal called **Tuesday pallet shipment**. For the scope, enter
   **16 palletized machine parts, 24,000 lb, dry van, afternoon pickup**. Offer
   **Standard pickup** at **$950** and **Guaranteed morning delivery** at
   **$1,175**. Set a **25%** deposit and enter **Columbus, OH → Cleveland, OH**
   in **Freight lane**.
3. In **Proposals**, search for **Cleveland, OH**. Confirm the row shows its
   lane. Under **Report export and email**, download the filtered pipeline CSV
   and check its **Freight lane** column.
4. Open the quote and check that its expiry is **7 days after sending**. Approve
   the revision and inspect **Review invitation email** for the Northwind
   message. Send it locally and open the client proposal. Check the Northwind
   name, green wordmark and freight wording. Development mail stays in the
   local outbox.

The lane is an internal reporting reference. It stays off the client page,
signed agreement and invoice CSV. Fill it in when preparing a new proposal or
edit it before the first send. The sample values and expiry choice belong to
this example.
