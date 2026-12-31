# Proposals and acceptance

Each Platter offer has a scope of work, two prices in your workspace currency (or the original GST-free AUD prices on a first-release proposal) and a deposit percentage. The workspace's approval rules apply to the exact revision before sending. Sending freezes the offer.

## Prepare an offer

1. Add the client in **Clients**, or use an existing client.
2. Open **Proposals** and find **Prepare a proposal**.
3. Choose the client and enter the **Proposal title** and **Scope of work**.
4. Give each option a label and a price, then enter the **Deposit percentage**.
5. Choose **Prepare proposal**, then open the proposal from **Your proposals**.

For example, a Brand photography offer can have Essentials at $2,400.00 and Campaign at $4,200.00. A 25% deposit is $600.00 for Essentials or $1,050.00 for Campaign. The client accepts one option.

Browser members and [agents](AGENT-ACCESS.md) can prepare or revise drafts. The workspace policy and key settings determine review. Only authorized people can approve or export invoices. The owner can also [delegate first delivery](PROPOSAL-DELIVERY.md) of their own priced offers.

## Charge VAT or GST

For a company in the United Kingdom, Ireland, Australia or New Zealand. The owner opens **Settings**, then **VAT or GST**, and enters once the country, the name on the offer, the registration number, the standard rate, a reduced rate if there is one, the date it applies from, and whether the prices you enter already include it. Add the reasons you use for charging none, one per line.

Every new offer then uses it. Each line and optional item is **Standard rate**, **Reduced rate**, **Zero rate** or **Exempt**, and standard unless you choose. For a client you do not charge, such as a business abroad, choose **Charge no VAT, for the reason below** on the offer. The reason is printed on it. You decide every rate. Platter never works one out from an address.

The tax is worked out once for each rate on the whole selection and rounded to the nearest cent. The offer, its PDF, the signed agreement, the deposit and every scheduled payment show the same net, tax and total. Recurring lines and retainers work the same way: a £500.00 month at 20% is £600.00.

A later rate gets its own start date. Offers already sent or signed keep what they say, and a draft saved before you set this up stays without tax until you choose to charge it. The deposit invoice CSV, the QuickBooks and Xero invoices and reusable signing forms do not carry VAT or GST: take the net and tax of each payment from `platter.billing.read` ([what is owed](AGENT-ACCESS.md)).

## Link a booking privately

After saving, open **Private booking origin** on the proposal. Enter the booking
installation ID and opaque booking ID, then choose **Link booking**. Leave these
IDs out of the scope, title and client documents. Text already pasted there stays
visible to signers. Platter never converts it into a link.

Proposal editors can use **Correct booking link** or **Retire link and keep history**.
These actions record who supplied the change and when, even after acceptance.
They leave the offer, approval, invoice and receipts unchanged. **Link history**
distinguishes a person's testimony from an [integration submission](AGENT-ACCESS.md#follow-a-private-booking-origin).
Verify the record in the booking system before relying on it.

## Payment terms and schedules

In the composer, the owner, an admin or a manager of the proposal's team can choose **Include schedule**. Use the deposit percentage or choose a fixed deposit amount in the proposal's currency. A fixed deposit must fit every offered package.

Add milestone labels, their percentages of the balance after the deposit, and a calendar date or named event such as Design approval. Milestone percentages must sum to 100. Choose net 14, net 15 or net 30 for milestone and retainer payments. **Days to pay each amount** sets how long the client has for every other amount: 0 means due the day they sign. Set your usual number under Workspace defaults, and change it on a template or an offer. Offers already signed keep what they say. For a job with nothing to pay up front, enter a deposit of 0: the client then sees no deposit line and is not asked for a payment when they sign. An optional monthly retainer uses a percentage of the selected package value, a first date and a month count; it is additional to the package price, and an approval rule on the total counts every one of its payments. Dates such as January 31 become February 28 in a shorter month.

An agent that prepares drafts can write the same schedule with `paymentTerms`. You approve it with the rest of the draft, and only the owner records that a named event happened: on the signed proposal, under **Payments and refunds**, with **Record milestone completion**. The amount falls due from that day, plus its net days.

Review package and optional-item quantities in the client preview. The same server calculation supplies the client page, unsigned PDF and frozen agreement JSON. A template copies its terms into each new draft; changing that draft's deposit from 30% to 25% leaves the template unchanged. Revision restore, duplication and installation archives retain the terms. Legacy offers without a schedule keep their original percentage-deposit snapshots.

These schedules are informational. Saving or accepting one creates no automatic charge, invoice or message. Existing payment-term rules require an explicit review of a structured schedule, and changing the schedule clears prior approval.

## Approve the revision

Check the client's email, scope, both offered prices and deposit percentage. When a step names you, choose **Approve this revision** once they are correct. The proposal records who approved it and when.

To change a draft or approved offer, edit **Revise proposal** and choose **Save revision**. Saving clears the previous approval. Complete any steps required by the current policy for the revised offer.

## Send the offer

Choose **Send approved proposal** or **Send proposal** when no approval is required. Sending freezes the scope, options and prices. The **Shared offer** section shows the mail status, and **Open client proposal** opens the private invitation.

Open invitations do not reserve days, so check your capacity before promising the same dates twice.

Set the day the offer closes before you send it, on the proposal under **Expiry and reopening**. A person does this, not an agent, and an approval you already gave stands. The offer closes at the start of that day, so choose **Specific date**, enter the day after the last one on which the client may accept, and press **Save expiry**. The page then names the last day to accept. One automatic warning email goes to the client before it closes, unless you leave **Warning lead days** blank.

After it closes, a client who has verified their email can ask for more time on the same page. Platter emails the owner once. Extending or removing the expiry queues one update for each eligible signer who has yet to sign. No reminder or expiry warning follows that day.

Platter checks the invitation again before sending the update. It holds the email if the offer has closed, the link or deadline has changed, or the signer is no longer eligible. A change during submission can come too late to stop the email. Platter cannot recall a message the mail service has taken.

A client who changes the package keeps an optional item they had ticked when the new package offers the same item at the same price. After a client declines, their own link says that their answer arrived.

When more than one person signs, name them before you approve, on the proposal under **Recipients and signing**. The owner does this. Open **Add recipient**, fill in the client first and press **Add recipient slot**, then do the same for each other signer. People in the same signing group can sign in any order; a higher group waits for the one before it. Adding or changing a signer clears an approval you already gave. Each person gets their own private link and signs with a code sent to their own mailbox, and the agreement completes when all of them have signed.

On a configured deployment, the client receives mail through your configured sender. **Accepted by provider** means the sender accepted the message; it does not prove delivery to the recipient. An uncertain sending attempt is retained without an automatic retry.

While email is off for your company, sending still freezes the offer and makes the client link, but nothing is emailed. Pass the link on yourself. The proposal page says this before you send. The client can read the offer at the link, and accepts it there only with a code that you give them. See [Accept without email](#accept-without-email).

Locally, no external mail is sent. Open **Open client proposal**, preferably in a separate browser session, to try the client flow yourself.

## Publish a reusable signing form

1. Save the offer as a template. If you configured recipient roles, leave the public signer slot open and select **Keep the assigned recipient mailboxes in this template** to retain the other roles. Put the public signer before other required recipients.
2. From the template card under **Proposals**, start a draft with a sample client and leave the offer unchanged. Review the draft and complete your proposal approval steps.
3. Return to the template card, open **Public signing**, select the review and, when shown, the public signer role. Set the submission cap and the link expiry date, authorize public use, then choose **Publish public signing link**.
4. Share **Open public signing form**. Each submitted form uses one place and emails a private invitation. A mailbox that has not signed gets at most three invitations a day from one form. The visitor verifies that mailbox, chooses an offered package and any optional items, completes their assigned fields and signs. After the visitor signs, Platter sends invitations to assigned recipients, including the firm countersigner.

The link closes at the start of the expiry date in the workspace time zone. Editing the template pauses the link until you publish the newly approved version. **Disable public signing link** closes it immediately. Proposals already issued keep their own review, invitations and expiry.

For a local trial, use **Local development mail** on each newly created proposal to open the invitation and read its verification code.

## Verify and accept

1. On the client proposal, choose **Send verification code**.
2. Read the code in the client's mailbox. When trying Platter locally, return to the owner's proposal and read **Local development mail** instead.
3. Enter the six-digit **Email verification code** and choose **Verify email**.
4. Choose one option, enter **Your full name**, and confirm the acceptance checkbox after checking the scope, total and deposit.
5. Choose **Accept proposal**.

The acceptance retains the chosen option, total, deposit, name, email and time. The accepted agreement is permanent and cannot be revised through Platter.

Codes expire after ten minutes, allow five attempts and have a one-minute resend interval. A sent proposal's invitation remains valid until it is replaced or accepted. Keep the invitation private.

### Accept without email

The code above goes by email. While email is off the client can read the offer at the link but cannot accept it by the link alone. These ways need no email. Open the sent proposal and use one of them:

- **Acceptance code**, when the client is not in the room. The owner chooses **Make an acceptance code** and tells the client the six digits, for example by phone. The page shows them once. First make sure that you are speaking to the right person: the code is the only check. The client enters it under **Enter your code from the firm** at the link, chooses an option and accepts.
  - The code is for that offer and its exact revision. It works once, within one day, and ends after five wrong tries.
  - A new code, a fresh client link, a changed offer that you send, or a withdrawal ends it. A new code also closes the page that an earlier code opened.
  - The proposal, the signed agreement and the certificate say that the owner gave the code and that no email address was proved.
  - No email about the signature or a payment goes to the client later on the strength of this code, also after you turn email on.
- **In-person signing.** Enter the name of the person signing, choose **Start in-person signing** and hand over your device. The client chooses an option and signs there. They then see what they accepted and can open the signed PDF. Your workspace stays locked until you sign in again.
- **Record acceptance signed outside Platter.** This also works from the client's home. Once the offer is sent, download **Export A4 PDF** or **Export US Letter PDF** on the proposal and send it to the client. They sign it on screen, on paper or in their own system and send it back. The owner uploads it with the signer's name and date. Platter keeps the file and does not check the signature.
- **SMS Settings**, where text messages are set up. Record the client's consent to verification texts, then choose **Require a text code to accept by link**. The client gets the code by text and accepts at the link.

A client who asked not to be emailed can still be handed an offer while email is on. Their approved proposal shows **Make the client link without email**. It freezes the offer and emails nothing. Pass the link on, start **In-person signing**, or print the exported PDF, which then has a place to sign. When they ask after the offer went out, the PDF of that offer has it too. Acceptance codes stay for companies without email: at the link this client asks for the usual emailed code.

A proposal with its own recipient list offers only in-person signing. A firm countersigner still needs an emailed code, so that agreement completes once email is on. A client who came from a public signing form also needs an emailed code; use a paper copy.

While email is off the signed agreement is not emailed either. **Client acceptance** on the proposal says so and has the PDF to pass on. A client who accepted with a code from you can also open the PDF at the link for one day.

## Replace a client link

For a sent proposal, the owner can choose **Send fresh client link**. This revokes the previous link and verification session while keeping the offer frozen. Use it if access is lost or needs replacing, or after [restoring a backup](BACKUP-RESTORE.md). It does not change the offered terms.

## Collect a deposit

In Settings, an owner or admin connects Stripe with its secret key and matching publishable key. On a USD draft, open **Deposit collection** and choose **Required** or **Due** before sending. Required retains the signature while acceptance waits for a successful deposit. Due completes acceptance when signed and keeps an unpaid deposit due. A declined payment never changes the signed terms.

To start every new offer with the same choice, an owner or admin sets **Deposit collection on new offers** under **Workspace defaults** in Settings. It applies to drafts in US dollars that ask for a deposit and are made afterwards, also by an agent or from a template. A change order and a document without prices start with it off. Existing drafts keep their own choice.

After signing, the verified client chooses an offered method, confirms preparation and selects **Continue to secure payment**. Stripe loads only after that action and collects payment details inside its own secure fields. The client reviews the deposit, any separate card fee and total before paying. **Refresh payment status** reads Stripe's current result; a processing bank debit is not shown as paid.

A bank debit can take several days to clear. Nobody has to open a page for it. Platter records the deposit once when Stripe confirms it, then finishes the agreement and sends the signed copies. Until then the deposit reads as processing, not paid and not late. If the debit fails, the deposit is due again and the client can pay from the same link.

Platter learns the outcome in two ways:

- **It asks Stripe itself.** About once an hour it looks at each deposit that is processing or was authorized in the last three days, and once a day after that. This needs only the Stripe connection.
- **Stripe tells it.** This is optional and faster. In Stripe, add a webhook endpoint for your Platter address followed by `/api/platter/stripe/events`. Send it `payment_intent.processing`, `payment_intent.succeeded`, `payment_intent.payment_failed` and `payment_intent.canceled`. Copy the endpoint's signing secret into the Stripe connection in Settings.

To take bank debits at all, turn on ACH Direct Debit in Stripe's payment method settings. Reconnecting Stripe replaces the saved signing secret, so enter it again. It also ends the owner's consent for failed-payment notices on open deposits. While Stripe is disconnected nothing is recorded; the first look after you reconnect the same account catches up.

After an update to this version, deposits already in progress are looked at from the first scheduled run, ten at a time. One that cleared earlier is recorded then, and its signed copies go out then.

A deposit is dated the day the client's payment was made at Stripe. A payment whose amount or currency at Stripe differs from the accepted deposit is not recorded. **Deposit status** on the proposal then names both sums and what to do. The sum from Stripe leaves out what already went back, and reads 0.00 while the buyer's bank contests the payment: do not record that one, and answer the dispute in Stripe. Otherwise record by hand what Stripe holds, under **Other** with Stripe's payment id as the reference, or refund it in full or cancel it in Stripe. The notice ends when you record it, within a day of the refund or cancellation, or when Stripe reports the accepted sum again. The client cannot pay that deposit online again, and an agreement that completes only with its online deposit stays waiting. A payment that Stripe already returned, or the bank contests, before Platter has recorded it is not recorded either. A bank debit returned after it cleared is a Stripe dispute, and Platter does not reverse the receipt by itself.

Workspace methods are copied into blank proposals. Personal and shared templates retain their method choices, and each proposal can change its copied methods before sending. Owners and admins configure the card fee in Settings after confirming it is permitted. Unknown billing states, states marked prohibited and ACH payments have no card fee. Fee settings do not authorize future charges.

Wallet availability depends on the device, wallet and Stripe account configuration. Current release evidence and outstanding bank verification and wallet proofs are recorded under PAY-001 in [CONTRACT.md](../CONTRACT.md).

## Check a signed agreement

Open the signed proposal as an owner or admin. Go by the name of the option, not by its place: a later revision can change the order.

1. **What was agreed.** The option marked **Chosen option** shows the total with the extras the client picked, and the deposit on it. **Client acceptance** (**Signature record** when the deposit is collected online) has the same total and the **Agreed deposit**. **Your selection** lists the extras. Compare them with **Selected option total** and **Deposit due** at the top of the **Signed agreement PDF**.
2. **Who signed.** Open the **Certificate of completion** from the same panel. It names each signer with their address, the way they were verified and the time. With several signers, **Recipients and signing** shows whose decision is retained and which signatures of an earlier revision are void. The audit log says only "A verified recipient".
3. **What is still owed.** Read **Agreed and received** under **Payments and refunds**. The agreed deposit does not go down when money arrives. The amount **still open** does.

For example, a client chose Studio essentials at $3,100.00 with $300.00 of prints. The total is $3,400.00, and the 30% deposit is $1,020.00. After a $200.00 receipt, $820.00 of the deposit is still open. The 30% of the package alone, $930.00, is not owed by anybody.

**Two agreements with one client.** Each proposal has its own option, signed copy, deposit invoice and balance. Match them by the proposal and its invoice number, not by the client's name or the amount, and record each payment on the proposal it belongs to. A signature or receipt on one changes nothing on the other.

**A repeat or a completion.** When an answer got lost, people press the button again. That returns what is already there and adds no signature, invoice or receipt. The **Audit log** shows the difference:

| Completed, once | A repeat that changed nothing |
| --- | --- |
| accepted (`proposal.accept`) | returned to the existing acceptance of (`proposal.accept.replay`) |
| signed a copy of (`recipient.sign`), once for each signer | returned to their existing signature on (`recipient.sign.replay`) |
| exported the deposit invoice for (`invoice.export`) | retrieved the existing deposit invoice for (`invoice.export.replay`) |
| recorded received money (`payment.record`) | returned to the existing payment record (`payment.record.replay`) |

With several signers, the agreement is complete only when **accepted** appears, after the last signature. Lines from before 0.1.41 do not tell the two apart: there, **accepted** can be one signature of several, or a repeat. Signing in person shows only its start, and an agent's repeated receipt is not marked. When in doubt, count the signers on the certificate and the receipts under **Payments and refunds**, not the lines.

**Signed copies from before 0.1.41** stay exactly as they were signed. In such a copy, each package further down can show its own **Total** and **Deposit due** without the extras. The **Selected option total** and the **Deposit due** right after it count.

## Apply a received payment

At the top of **Payments and refunds** on a signed proposal, owner, admin and
billing users see each agreed amount, what is still open on it and what is
recorded in all. A payment that was not applied to one amount counts toward the
earliest one there. So a deposit that arrives short shows the missing sum, also
when several people signed.

On a single-client agreement without US sales tax, with a frozen payment
schedule and online collection off, an owner, admin or billing user can apply an existing
payment received outside Platter. In **Payments and refunds**, find the receipt or
record money already received. For a card terminal, another processor, cash or
a bank transfer outside the US, choose **Other** and name it. If the same
amount already stands under another method near that date, Platter asks before
it counts it again. The QuickBooks sync has no matching method for **Other**,
so enter that payment in QuickBooks yourself. Under **Accepted payment schedule**, choose
**Deposit** or the intended installment. Select the receipt, enter the
amount, confirm and choose **Allocate received payment**. Repeat for a split
within the remaining receipt and obligation amounts. An event milestone
still requires the owner to record completion first.

Recording a receipt changes agreement cash coverage. Only an explicit
allocation to **Deposit** applies that offline receipt to the deposit.
A milestone allocation leaves it unchanged. Allocations issue no invoice,
request no money and contact no one. After a return, review the original
allocations. Platter shows unknown remaining amounts when a partial return
cannot be assigned to a specific share. The original allocation limits
still apply. See [deposit application evidence](AGENT-ACCESS.md#check-the-deposit-application).

## Record a returned payment

After you confirm the return outside Platter, open the accepted proposal as an owner, admin or billing operator. Under **Payments and refunds**, find the original receipt by its reference, date and amount. Choose **Record a confirmed reversal**. Enter the amount returned in the receipt currency, the actual return date and a short reason or reference. Omit bank and account details. Confirm and select **Record offline reversal**. An agent with the owner's [`payments.record` grant](AGENT-ACCESS.md#bill-a-signed-agreement) can record the same return.

Platter records the return without moving money or contacting a provider. A partial return leaves the rest of the receipt available. If two returns on the same receipt have the same date and amount, use distinct references to distinguish them. Review existing allocations against the remaining cash and reconcile any difference in your books. The accepted terms, historical allocations and exported deposit invoice stay intact.

## Record a lower price or a cancelled job

After you and the client agree that a signed job costs less or does not go on, open it as an owner, admin or billing operator. Under **Lower price or cancelled job**, choose **Record what you and the client agreed**. Enter the whole new total, or what you keep for a cancelled job, with the date, who agreed and the reason. An agent with the owner's [`agreements.change` grant](AGENT-ACCESS.md#record-a-lower-price-or-a-cancelled-job) can record the same.

The signed document stays as it is. Balances, reports and the client's page then use the new total. The client sees the date, who agreed and the amounts, not the reason. An open online request for a deposit that changed is cancelled at Stripe. Platter returns no money: anything received beyond the new total shows as owed back until you return it and record that. Change bills in your accounting tool yourself. A mistake is corrected with a new entry, up to the signed price. More work needs a change order.

## Export the deposit invoice

After acceptance, open the owner's proposal and choose **Export invoice CSV**, then **Download deposit invoice CSV**. Repeating the export returns the same retained invoice; downloading it again does not create another invoice.

The CSV uses Xero sales-invoice columns and account code `200`. Original AUD invoices retain `GST Free Income`; new USD invoices use `No Tax`, since sales tax is not calculated. Confirm these match your books before importing. Import the invoice into your accounting system once: Platter cannot prevent a downloaded file being imported twice.

In this CSV the invoice of a US dollar agreement is due on the signing day, in your company's time zone, plus the agreed days to pay. Before 0.1.41 it was due on the day of the export. An invoice exported then keeps that date, so correct it in your accounting system if the agreement gives more time. Original AUD invoices are still due on the day of the export.

This export records the deposit invoice. Platter does not collect the deposit, calculate sales tax or sync directly with Xero.

Delivery events and bounced invitations (`SEND-002`) use the installation's mail
provider. For Resend or SendGrid, configure the provider's signed webhook at
`/api/platter/mail/events` and set the Worker secret `MAIL_WEBHOOK_KEY` to the
Resend signing secret or SendGrid verification public key. Keep the endpoint
identity stable when rotating that key. The installation verifies signatures,
provider message correlation and the exact recipient before retaining an event.
Duplicate callbacks do not create duplicate notices. Provider acceptance is
shown separately from recipient mail-server delivery, which never proves a
person read the message. Cloudflare mail displays “Delivery events unavailable
with this mail transport”; it has no signed HTTP event intake here.

The sending owner sees a durable bounce notice and open address-correction
follow-up in Proposals. At the next scheduled run Platter also emails them once,
unless they have read or closed the notice by then. Reading the notice leaves the task open. On the
proposal, **Correct address and send fresh invitation** sends the same offer to
the right address, invalidates the old link and verification session, and keeps the frozen offer and client record unchanged.
To correct the saved client record as well, an owner or admin opens **Clients**
and corrects the address there. Later offers go to the new address. Offers
already sent or signed keep the address they went to, and the signed copy goes
to the address that signed. A request for no more email holds for both
addresses, whichever one it was said for. Reminders on unsent offers need a new
yes. Where an unsent offer names its signers, change the address there first.
Verification codes use the corrected invitation address. The follow-up closes
only when the provider accepts that correction, or the owner logs a dismissal
reason; an uncertain sending result stays open. While it is open, no scheduled
reminder or expiry warning goes to the returned address. If the owner closes it
because the address is good, missed reminders follow one a day. Business notices and logged
resolutions travel in RER archives; mail bodies, invitation links, delivery
attempts and provider event receipts remain installation-local.

## Client questions

After verifying their mailbox, the invited client can ask about scope, pricing or terms on the sent revision. The owner sees open questions on Proposals and the proposal, answers in the thread, and the client receives a notification. Questions and answers remain with the accepted agreement and portable archive.

In **Client questions**, Platter suggests replies that quote the sent proposal and identify the source section and revision. The sales owner reviews each draft and chooses **Approve and send cited reply**. Use **Prepare revised offer** to update the question’s text section or a flat package price. Review the draft in the proposal editor, then use the proposal’s approval and sending steps. The live offer stays available until its approved replacement is sent.

The original verified recipient can choose **Acknowledge answer**, including after verifying a replacement invitation. Until then, the thread stays in **Open client questions**. A proposal decision closes its remaining threads and preserves their history.

An agent with the owner's [`offers.answer` grant](AGENT-ACCESS.md#answer-a-question-before-signing) can answer an open question on a sent, unsigned offer. While approvals are required, the answer waits under the question until you send, change or dismiss it. With approvals off it goes out at once. The buyer gets the same notification. Without that grant the question waits for the sales owner.

After signing, the verified buyer can use **Ask about payment** under **Agreement question history** on the original page while the signed price has a recorded balance, even after a partial payment or the offer deadline. If a receipt, allocation or return closes an earlier question, ask again about the current balance. Previous questions and answers stay in the history. Full payment closes the form.

A [separately authorized agent](AGENT-ACCESS.md#answer-a-payment-question-after-signing) can post one **Team answer** there. Return to that page to see and acknowledge it. These questions and replies send no email. The original offer and agreement remain unchanged.

For a sent proposal, the owner can also answer a question by email when Resend receiving is configured. Set `QUESTION_REPLY_DOMAIN` to the installation's Resend receiving domain, set `MAIL_WEBHOOK_KEY` to its signing secret, and direct signed `email.received` events to `/api/platter/question-replies`. Use the existing Resend `MAIL_API_KEY` with access to fetch received messages. Other transports use app answers. Out-of-office and other automatic replies are ignored. **Email me this question** sends a fresh notice to the active owner mailbox and replaces the prior private reply address. Reply from that exact mailbox within seven days, in plain text without attachments. The complete reply is retained as the answer, including quoted text; remove any quoted private reply address. Each private address works once. An app answer also spends outstanding addresses. Provider acceptance of a notification does not prove recipient delivery.


## Client email reply records

When Resend receiving is configured, the sender may opt in to saving one plain-text client email reply per invitation. Direct signed `email.received` events to `/api/platter/client-mail-replies`. The private Reply-To address is one-use and rotates with a fresh invitation. The reply appears in Invitation delivery for people who can view the proposal. It is a record only: it cannot approve, sign or change the proposal. A reply whose first line says only stop, in any wording, also puts the client on the list of people who are not emailed. The claimed From address is not proven client identity; Platter shows Resend's receiving-server SPF/DKIM results, or “unavailable” for older/missing results. Sender-controlled Authentication-Results headers are never used as provider results. Automatic replies, bulk/list mail and out-of-office replies are discarded without a record or notice. Reaching the one-reply cap creates one owner-only in-app notice, with no automatic outbound email. Reply text and provenance survive archives; reply authority does not.

## While a changed offer waits

An offer you have sent stands until you take it back. While a changed one waits for approval or sending, the client can still sign the revision they have, at its price. The proposal page says which revision that is and at what sum.

If they must not sign it any more, choose **Stop signing until the new version is sent**. Whoever may withdraw the offer can do it. No email goes. The client's link then says that a new version is coming, not that you withdrew. Signing opens again when you send the new version. If you dismiss the change instead, send a fresh client link, or nobody can sign. If the client signs in the same moment, one of the two counts: either the agreement holds, or nothing was signed.

## Email reminders and delivery defaults

The first line of **Email reminders** on a proposal says when the next reminder goes, or that none goes and what is missing. Days copied from the defaults send nothing until someone authorizes them for that offer. Open the panel to set its schedule, cap, recipient IANA time zone, subject and message. Check the authorization box when enabling scheduled email, then choose **Save reminder settings**. Review its dates before sending. Relative dates assume sending today in the installation zone the first send will capture; the actual sending day fixes them. A negotiated send starts its period again, while an already-sent deadline keeps its recorded zone. The same panel offers **Send manual email reminder** for the current unsigned recipient, even with the schedule off. Multiple unsigned recipients remain pending.

Owners and admins set **Workspace defaults** and **Reminder quiet hours** in Settings. On Proposals, expand **Reminder and expiry defaults** for a personal or shared template. Reminders, expiry and warning can each follow the workspace at creation or use a template override. Each draft copies the resolved settings and chosen reminder-message text; editing a template, shared message or workspace default never changes existing drafts. A duplicate copies its source’s edited settings without its authorizations, history, recipient first-name input or invitation. Shared-template edits follow the existing template editing roles; sales members can edit their own personal templates. An offer closes at the start of its expiry date in the workspace time zone: for a last day of 28 February, choose 1 March.

Owners and admins create and edit **Shared reminder messages** in Settings, choose a workspace default and lock a message against member text edits. A proposal template can choose its own reminder message. In **Email reminders**, select a message, supply the recipient first name when its variables require one, and choose **Use selected reminder message** to load it for review. Loading always turns the schedule off; explicitly authorize it again after reviewing the text. A locked selection refuses member text edits; choosing a different or custom message is allowed. Existing selections retain their copied source text when the shared source is edited. Supported variables are `{client.first_name}`, `{client.company}`, `{proposal.title}`, `{sender.name}` and `{proposal.expires_on}`; the recipient first name is explicit input, never inferred from a mailbox or company. Missing values block sending. Scheduled attempts fill current proposal/expiry values and retain the exact filled copy in the timeline. Shared message controls currently apply to reminder email.

The signed-in, same-origin `POST /api/platter/command` door exposes the same actions. Owner/admin quiet hours use `reminder.policy` with the current policy version, `quietStart` and `quietEnd` (whole hours 0–23, default 20 and 8). Agent keys cannot use these commands. A key with `reminders.schedule` can [get reminders going](PROPOSAL-DELIVERY.md#get-reminders-going) with your saved wording and cap. A schedule you save replaces the agent's.

A person who can send the proposal first supplies its recipient's IANA time zone. They may copy its saved workspace/template day lists and cap by omitting `afterDays`, `beforeDays` and `cap`, or set them explicitly. Obtain `id` and the current proposal `version` from the signed-in state response:

```json
{"name":"reminder.configure","input":{"id":"synthetic-platter-proposal","version":2,"enabled":true,"consent":true,"timeZone":"America/Los_Angeles","afterDays":[2,5,9],"beforeDays":[3],"cap":2,"subject":"Please review your proposal","message":"Let me know if you have questions."}}
```

Configuration changes the proposal's metadata version, without changing its frozen revision or approvals. The delivery settings timeline retains the exact reminder settings and message, actor and time; expiry changes appear there too. Scheduled execution requires this explicit audited consent. Existing and restored settings never activate sending; reauthorize a restored schedule explicitly. Recipient zones are supplied, never inferred. This conservative rollout/restore default awaits product-policy approval. Scheduled email waits for the owner-set quiet hours to end and stops after acceptance, decline, withdrawal, expiry or verified recipient opt-out. Every claimed attempt counts toward the cap, including uncertain attempts, which are never blindly retried. A client gets at most one scheduled letter a day: a reminder that falls on the day of the closing warning goes the next day, if the offer is still open then.

With a recipient zone configured, send an immediate manual reminder even when the schedule is disabled or its cap is zero:

```json
{"name":"reminder.send","input":{"id":"synthetic-platter-proposal","requestId":"synthetic-platter-7000","subject":"Following up on the start date","message":"Could you review the proposed start date?"}}
```

Reuse a request id only for the identical request. A second manual reminder to the same recipient on the same recipient calendar day returns 429; manual attempts do not consume the scheduled cap and manual email bypasses quiet hours. The current sending member's connected Gmail or Microsoft mailbox sends the reminder or answer, with the same visible broken-connection fallback and uncertain-send hold as an invitation. Sending authority, current invitation and recipient decisions are rechecked immediately before provider I/O. Platter appends the current private client link only to transport mail; the exact retained subject/message and provider status appear in Invitation delivery. Archives keep these facts without transport credentials or active schedules.

After mailbox verification, the client may choose **Stop email reminders** on the proposal. This stops reminder email for that revision without accepting or declining it. Opt-out persists in archives. A new revision is a separate recipient decision.


## Build a document

Open a prepared proposal’s **Document blocks** section. Add cover pages, headings, formatted text, images, video, two-column sections, placed pricing tables, quotes, bios, case studies, terms, Client fields, typed-signature blocks and page breaks. Use the drag handle or **Move up/Move down**, duplicate/delete controls and **Undo** to arrange it. Text supports **bold**, _italic_ and lines beginning with `- ` for lists.

Block changes autosave after a pause. Once document content is present, proposal details and itemised table edits autosave too; quantities show a server-confirmed total. Every save creates a guarded draft revision and clears approval. A conflicting tab cannot overwrite a newer revision: keep your edits, reload to review and then save again. **Save document** and **Save revision** remain explicit retry controls. New blank proposals and the first negotiated draft still require their explicit Prepare actions.

The **Brand kit** sets the firm name, an uploaded logo, readable text/accent/paper colors, serif or sans-serif font and the default cover heading. New covers use that heading. Copies and templates retain these document choices and exact media references; starting for another client rebinds the Client field role and never copies a prior signer’s values.

Use **Upload display media** for PNG/JPEG images (up to 5 MiB and 16 megapixels) and MP4/WebM video (up to 20 MiB). Confirm display consent, then place the upload in a block or choose it as the logo. Video needs an uploaded image poster. Only files actually placed in the source document travel into a copy or template. Ordinary attachments stay download-only. External embeds and galleries are not yet available.

A pricing block places one of the proposal’s saved tables. Its quantities and totals use the same server arithmetic as the offer. Remove or reassign placed blocks before adding or removing tables in that package, then place the new table arrangement. Terms blocks inherit the template’s terms lock: sales members can move them, but an authorized person must unlock them before their content or visibility changes.

Client fields currently support required or optional text, dates and checkboxes for the invited Client role. Each typed-signature block must match the name adopted at acceptance. Required values block acceptance and then remain immutable with the agreement. File collection, additional recipient roles, signed certificates and invoice/CRM propagation remain separate capabilities.

Preview the exact unsent revision before approving. Package and optional-item conditions govern document sections in the preview, client page, selected unsigned PDF and accepted snapshot. Verified clients can ask about a block and can suggest tracked text edits where you explicitly enable them. Accepting a suggestion creates a separate unapproved draft; it never changes the live offer. Unsigned PDFs use US Letter pages, the chosen brand, uploaded images and video stills, two-column text and the same block order, with the revision and “Not signed” on every page.

Test qualification uses test-only `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` injected into `node ./tests/stripe-sandbox.mjs`. After `pnpm build`, `node ./tests/collection-browser.mjs` exercises the real Payment Element at 1440 and 390. The journeys refund successful test charges and cancel unfinished intents; Stripe retains those records. They create no webhook endpoint.

### Reuse a personal template for separate drafts

Keep a working draft for the reusable wording. In **Document blocks**, put the
room description, display sequence and each example in separate blocks. Try
`Start in {{Custom.Room}}.` in a **Text** block. For two alternative examples,
enter `Custom.Example` without braces in **Visibility variable (optional)** on
both blocks. Set **Required variable value** to `Ink` on one and `Clay` on the
other. The spelling and case must match the value you fill.

1. Choose **Save document**, wait for the saved revision and reload. Under
   **Save a personal template**, check that revision, enter a **Template name**
   such as *Exhibition outline* and choose **Save personal template**.
2. In **Proposals** → **Personal templates**, note the version, give the draft
   a distinct title and choose **Start from Exhibition outline**. Repeat for
   the second event. Each draft has its own blocks and order.
3. In each draft's **Variables**, fill `Custom.Room` and `Custom.Example`, then
   choose **Fill proposal variables**. Check which examples say **Shown in this
   draft**. Use **Move up** or **Move down** to change the sequence. Variable
   values belong to the draft. After saving, reload and check the block numbers
   beside each placeholder in **Variables**. If you edit the sentence itself,
   keep `{{Custom.Room}}` where you want future drafts to fill the room.
4. To correct the starter, edit and save the working draft. If you can’t
   identify it, start a fresh copy from the current template and make only
   the correction. A replacement also copies any event-specific wording you
   typed directly. Check the saved draft revision, open **Replace an existing
   personal template** and check the template version. Choose **Replace
   Exhibition outline with this revision**. Confirm the new version under
   **Personal templates** before starting the next event. Earlier drafts
   keep their own content.

**Undo** steps back through edits while the editor stays open. If a save fails,
copy any changes you need to keep and reload to check the saved draft before
replacing a template. To compare saved revisions, use **Revision history** →
**Compare from** and **Compare to**, then **Compare revisions**. To bring back
just one example, fill its earlier value in **Variables** and leave the other
fields blank. **Deliberately clear** saves an empty value. **Restore revision**
brings back the earlier draft’s contents together as a new revision, including
the old block order, client, prices and terms. Save and reload before comparing.

**Check a draft before you use it.** Do this for every client, also when the
template was fine last time:

1. Reload the proposal and note the saved revision.
2. In **Variables**, read the saved value of each placeholder and the blocks
   that use it. No name should be listed as unfilled. If a sentence shows a
   room but **Variables** doesn't ask for one, the placeholder is gone and the
   words belong to whoever was there before.
3. Open **Preview client page**, for each package. Check the client, the room,
   the order, the one example you chose, the prices and the terms. Look for the
   name or wording of another client.
4. Approve that revision only when the preview is right. An edit or a restore
   makes a new revision, and that one needs its own approval.

**Go back safely.** Note the revision you are leaving before you choose
**Restore revision**. No revision is removed, so you can restore that one too.
Then go through the check above again. A restore changes neither the template
nor any other draft. What a client was sent or has signed stays as it is.

**Drafts and templates from before 0.1.42.** Moving, copying or deleting a
block could drop its placeholders there, and the update doesn't bring them
back. Start a fresh draft from each template and check it as above. If a
placeholder is missing, restore a revision from before the move, or type
`{{Custom.Room}}` into the text again. Then save, reload and replace the
template.

### One-off and recurring pricing

A pricing line or optional item can recur weekly, monthly, quarterly or annually.
Set its start date and number of installments, up to 120. Unit prices apply to
each installment; package totals include the whole agreed term. The client sees
the one-off amount, each recurring rate and the first-year value separately.
The first year starts on the earliest selected recurring start date and ends
before its first anniversary. Monthly dates clip to the last day of shorter
months. The renewal date is the next interval after the agreed term. Platter renews
no fee by itself, so an offer calls that day the one the fee ends before.

The schedule retains every installment and credits the deposit against the
one-off amount first, then the earliest recurring installments. Discounts are
allocated in integer cents; a final installment can carry a rounding adjustment.
Use recurring pricing lines instead of a separate percentage retainer in the
payment-term settings. Existing milestone and net terms still apply. Preview,
client review, PDF and acceptance use the same selected quantities and cents.
The accepted schedule is frozen. These terms authorize no automatic payment,
renewal, invoice or message; PAY-003 and RENEW-002 must consume the frozen terms
when those execution capabilities ship.

The follow-up queue ranks package values using one-off value plus the first
year of recurring fees, retaining separate currency totals.

## Show offers on your deals

An owner connects Orbit once, and each offer, signature and payment then shows on its deal by itself. Nobody copies it.

1. In Orbit, open **Settings › Capture › Website and app events**. Connect a source, choose **Calls, offers and payments from another tool**, and copy the connection. It is one text: an address, a `#` and a private secret.
2. In Platter, open **Settings → The tool that keeps your deals**, paste it and choose **Connect**. Platter checks it before keeping it. Tick **Also tell it about the last 30 days** to include recent offers and payments.

To end it, choose **Disconnect** in Platter, or remove the source in Orbit. Either is enough, and what the deals already show stays there.

Platter tells the other tool when an offer is sent, opened, changed, signed, declined, withdrawn or expired, and when a payment is recorded or returned:

- the client's name and email address, the offer's title and revision, a link for a teammate, and the reason a person gave for refusing, withdrawing or closing it. It sends no line items, notes, questions or files, and never a client's private link;
- the amount with its tax, deposit and currency, in the smallest unit. An offer with several packages or optional items has no single price until it is signed, so its amount is left out;
- **opened** only once for each sending, and only when the client confirmed their mailbox. A mail scanner or a colleague does not count;
- an offer you mark as won without a signature as withdrawn, with that reason, because nothing was signed.

It tells a change right after it is made, in order. When the other tool is away, for a day or longer, Platter keeps its place, tries at the next change and every 15 minutes, and then tells everything it missed. Settings shows since when there is a problem. Offers, signatures and payments never wait for it.

The other tool decides which deal an offer belongs to and never guesses. Being told sends nothing to a client and moves no money. Backups leave the connection out, so connect again after a restore.

Another tool that keeps deals can take the same events: its address must accept Orbit's [documented request](https://github.com/just-every/run-orbit/blob/main/SIGNALS-AND-OUTREACH.md#calls-offers-and-payments-from-another-tool), its signature and the empty check. For any other receiver, use the public API's webhooks or [the list of changes](AGENT-ACCESS.md#hand-outcomes-to-another-tool).

## Provider connection recovery

Settings shows a broken workspace connection when a provider confirms that its credential was revoked or lacks the requested access. Reconnect explicitly. Held archive jobs, CRM attempts, chat messages and refunds stay available for review and never restart merely because a connection was replaced. Confirm the provider outcome before starting new work; refunds and uncertain writes retain their original reservations.

When the installation has a Google Drive OAuth application configured, Settings offers **Authorize Google Drive**. It requests only files and folders selected for this app, not general Drive access. Google must make the chosen destination available to the app before archiving can use it. Authorization renews through an encrypted refresh grant. The owner or an admin must separately review the account, destination and naming pattern for future completed agreements. When the person who connected the Drive leaves or is no longer an owner or admin, filing stops and Settings names them: connect another Drive, or authorize the same one again if it belongs to the company. A restore requires a new connection and fresh authorization.

A temporary provider refusal, rate limit or ambiguous request holds the affected operation without declaring the credential broken. Temporary mailbox refresh failures also hold the message instead of switching carrier. Confirmed mailbox credential refusal keeps the existing visible installation-sender fallback. No uncertain send is retried automatically.
