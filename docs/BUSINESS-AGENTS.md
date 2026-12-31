# Business agents

Connect this Platter to your company's Business and its agents can sell with it. They follow the
company's own policy, approvals, Pause and Stop. Nobody copies a key.

Keys you issue under [Agent access](AGENT-ACCESS.md) are separate. They keep working at
`/api/platter/agent/mcp` with the permissions you gave them, and they are not accepted at `/mcp`.

## Connect

Pair Platter from Business. Business then:

- finds the agent address, `/mcp`, from `/.well-known/oauth-protected-resource`;
- sends the company name and time zone. A time zone you choose yourself in **Reports** stays yours, and
  a later change in Business does not replace it. Report schedules keep the next run they already have;
- sends the company's agent policy. Until it arrives, every call is refused.

Business grants each agent named permissions. The person it works for must be the owner of this
Platter. **Agent access** lists the connected agents under **Business agents**. The link there, **See what
they did, decide what waits for you, or pause them**, opens the **Agents** page at `/agents`: waiting
approvals, what goes out without asking, reviews and the record of every call.

## What an agent can do

| Permission | Tools | Class |
| --- | --- | --- |
| `proposals.read` | `platter.proposals.overview`, `.search`, `.read`, `.engagement`, `platter.followups.list`, `platter.buyers.options` | standard |
| `engagement.read` | `platter.buyers.progress`, for [how far each buyer got and what stopped them](AGENT-ACCESS.md#find-out-why-a-buyer-is-stuck) | standard |
| `changes.read` | `platter.proposals.changes` | standard |
| `templates.read`, `catalog.read` | `platter.templates.search`, `platter.catalog.read` | standard |
| `clients.write` | `platter.clients.create`, `platter.clients.stop` | standard |
| `stops:read`, `stops:write` | `platter.stops.read`, `platter.stops.take`, to [carry who said stop between the company's tools](#carry-stops-between-tools) | standard |
| `movein.read` | `platter.movein.status`, `.preview`, `.records`, `.compare`, `.file` | standard |
| `movein.manage` | `platter.movein.upload`, `.apply` | standard |
| `movein.manage` | `platter.movein.undo` | destructive |
| `proposals.write` | `platter.drafts.prepare`, `.prepare_from_template`, `.revise` | standard |
| `discovery.write` | `platter.drafts.prepare_from_notes`, `.recover` | standard |
| `requests.write` | `platter.proposals.request_review` | standard |
| `proposals.deliver` | `platter.deliveries.inspect`, `platter.deliveries.lookup` | standard |
| `proposals.deliver` | `platter.proposals.send`, for a first invitation | external and commitment |
| `reminders.schedule` | `platter.reminders.schedule`, and `reminders` on either send | external |
| `offers.suggest` | `platter.offers.suggest`, `platter.offers.suggestions` | standard |
| `offers.hold` | `platter.offers.hold`, to [stop signing until a new version is sent](#what-the-client-can-sign-meanwhile) | external |
| `revisions.deliver` | `platter.revisions.inspect` | standard |
| `revisions.deliver` | `platter.revisions.send`, for a revised offer a person approved | external and commitment |
| `followups.private.read` | `platter.followups.inspect`, `platter.questions.closed` | standard |
| `offers.answer`, `questions.answer` | `platter.offers.answer`, `platter.questions.answer` | external |
| `messages.send` | `platter.clients.message`, for [a plain message to a client who signed](#write-to-a-client-who-signed) | external |
| `inputs.read` | `platter.inputs.read`, `platter.inputs.file` | standard |
| `inputs.manage` | `platter.inputs.request`, `.replace`, `.withdraw`, `.check` | external |
| `inputs.manage` | `platter.inputs.remind`, which drafts a message for a person to send | standard |
| `billing.read`, `settlements.read`, `reports.read` | `platter.billing.read`, `platter.settlements.read`, `platter.deposits.gaps`, `platter.reports.*` | standard |
| `payments.record`, `payments.return` | `platter.payments.record`, `platter.payments.return` | money |
| `agreements.change` | `platter.agreements.change`, for a lower price or cancelled job already agreed | commitment |
| `payments.record` | `platter.billing.sync` | money |

`tools/list` shows the tools an agent has permission for. Any other one answers `insufficient_scope`.
Commitment is the offer's highest-priced package, in the offer's own currency, with every optional item, every
payment of a separate monthly retainer and before any discount. The request a person answers also names each
package at the price the buyer reads. For an agreed change it is the amount taken off.
Recording a payment moves no money: it writes down what a bank or billing tool already shows.
`depositMismatch` on an agreement means that Stripe reports another sum than the accepted deposit. It names both
sums and [what a person does about it](AGENT-ACCESS.md#when-stripe-reports-another-sum). Do not chase the buyer meanwhile.

## Send an offer

1. `platter.clients.create`, then `platter.drafts.prepare`. Both return the ids the next step needs.
   For a client who is already here, a moved one included, `platter.clients.create` with that email creates nothing,
   and its refusal names the id to use. Until the offer goes out, the draft, its read and the delivery check also say what the buyer meets.
   `depositPayment` with `online` false says that they cannot pay the deposit on the page: put how to pay in
   `terms`, account details included, in the firm's words, because an agent's answer to a buyer may not carry payment
   details later. If you were not told them, ask the owner and leave step 2 until they answer. If a buyer
   signed without them, a person sends them from the proposal page, under **Write to the client**. `closes`
   says when the offer closes unsigned: 60 days after it is sent, unless a person sets something else on
   the proposal under **Expiry and reopening**. No tool here sets it, and an approval stands when it changes, so ask for
   the right day before you ask for the send.
   A sent offer keeps its words. Leave out what another buyer can take first, such as free dates or
   stock, or say in the offer that it can go before this buyer signs.
2. `platter.proposals.request_review` puts the draft in front of a person. Platter's own approval steps
   still apply, and a person completes them in Platter.
3. `platter.proposals.read` for the new version, then `platter.deliveries.inspect` with that exact id,
   revision and version. It returns the recipient, terms and a digest.
4. `platter.proposals.send` with those values, the digest and a new `idempotency_key`.
   The first one waits for the owner (see [The first email of each kind](#the-first-email-of-each-kind)), and
   company policy may hold any. Give the person the approval link and leave that send until they
   answer. Other offers need not wait for it: ask for each now, and each gets its own yes.
5. After approval, check the send with `platter.deliveries.lookup` on the original Business connection.
   Pass the send's `idempotency_key` as `originalKey`. This also works for `platter.revisions.send`.
   A receipt with `submission: pending` means the email was queued. Repeating the write with the same key
   can return the saved result without dispatching mail. Lookup reads the current record and sends nothing.
   If mail stays queued, ask the owner to check it. Do not resend.
   `submission: accepted` means the mail provider took the message. Only a delivery event shows it arrived,
   and only the client's response shows an answer.

### When it is unclear whether a message was sent

The mail service can take a message and Platter can still fail to record it. The agent then reads `sending` or
`uncertain`, a failed call whose effect is unknown, or a refusal with `uncertain: true`. In each case the message
may have been sent:

1. For an offer, use `platter.deliveries.lookup` as above. If the original connection is gone or no receipt
   is visible, the outcome can still be unknown. For an answer use `platter.followups.inspect`. For a plain
   message look on the proposal page under **Write to the client**.
2. Do not send it again, under the same key, a new one or in other words.
3. Tell the owner. They look at the mail service's own log or ask the client, and a person decides.

A refusal without `uncertain` sent nothing.

No reminder follows a send by itself. To include them, pass `reminders` with the client's time zone. The
person approving sees the days, and that yes covers the reminders named there. Each planned reminder
counts as one more email under the company's limits. Every answer about an open offer has `reminders`:
the next date, or what is missing and who can supply it. See
[Get reminders going](PROPOSAL-DELIVERY.md#get-reminders-going).

When `platter.deliveries.inspect` refuses, its `code` says why and its next step says what works.
`approval_needed` waits for a person's approval. `mail_off` means email is off: go on with
[Sell without email](#sell-without-email). Only `record_changed` means reading the record again helps.

### The first email of each kind

The first time an agent wants to email a client in the company's name, the call waits for the owner. The
approval page shows the subject and words, the address and the amount. The client's private link does not
exist yet, so its place is marked. Approving an offer inside Platter settles what it says and emails nobody,
so it does not count as this yes.

| Kind | Tools | What a lasting yes allows from then on |
| --- | --- | --- |
| `platter.offers.first` | `platter.proposals.send` | the first version of an offer, once Platter's own approval steps are done, with the reminders named in the same request |
| `platter.offers.revised` | `platter.revisions.send` | a revised offer a person approved, in place of the one the client has, with the reminders named in the same request |
| `platter.offers.reminders` | `platter.reminders.schedule` | reminder emails in the firm's own wording, up to the limit on the offer |
| `platter.offers.answers` | `platter.offers.answer` | an answer to a question the client asked on an offer |
| `platter.clients.messages` | `platter.clients.message` | a plain message in the agent's own words to a client who signed, which nobody reads first |

The owner can say yes to this one only, yes to later ones too, or no. After a no nothing is sent and the
agent gets the reason, if the owner gave one. A lasting yes counts for what is asked after it: each request
that already waits still needs its own answer. The owner finds a lasting yes on the **Agents** page, `/agents`,
under **Goes out without asking you**, and takes it back there. To get to that page, open **Agent access** and follow
the link under **Business agents**. Company policy then decides whether the next one asks: see
[After a lasting yes is taken back](#after-a-lasting-yes-is-taken-back).

`tools/list` says for each of these tools whether the yes is `needed`, `each_time`, `standing`, `not_needed`, or
left to a stricter `policy`. A company rule that names the external class and lets it go is already the yes for every kind. A rule for
every class (`*`) is not. A rule that asks each time keeps asking each time, and limits, quiet hours, opt-outs,
Pause and Stop apply as before.

With email off nothing goes out, so nothing is asked: sends and reminders answer `mail_off`, and an answer
only shows on the client's page. An answer to a payment question never sends an email and does not wait here.

### After a lasting yes is taken back

A yes the owner pressed before taking it back does not bring the permission back, however late its email goes
out. What happens to the next email of that kind depends on the company's rule for **Sending outside the company**:

| Company rule | The next email of that kind |
| --- | --- |
| None that names it | Waits for the owner, unless they have given a newer lasting yes since |
| **Allow**, or **Allow, then review** | Goes out without asking |
| **Ask first** | Waits for whoever the rule names, every time |
| **Block** | Is refused, and nobody is asked |

A rule can also cover one agent or one tool only, so read those too. To have every later email wait, the owner sets
**Ask first** before taking the lasting yes back.

Taking it back does not cancel everything already under way:

- **An email the owner approved** can still go out once. One the mail service has cannot be recalled.
- **Reminders and expiry warnings that ran on that lasting yes** are held. `reminders` on the offer says what will still
  go. Reminders passed with a send, and the warning of that offer, belong to the yes for that kind of send, not to the
  one for reminders. A newer lasting yes does not release them. The agent schedules the reminders again, or a person sets
  them on the proposal. For the warning, a person saves the expiry there again.
- **Reminders and expiry warnings the owner approved** still go, whichever yes they pressed, also after **Ask first**.
  That covers reminders asked for on their own, and those named in the request to send the offer: the yes to that send
  was the yes to them. Reminders an agent set while company policy allowed them go too. No tool here turns either off.
  A person sets **Scheduled reminders** to **Off** under **Email reminders** on each open offer, and clears the warning
  days under **Expiry and reopening**. **Pause** holds both, where an agent set them, until someone resumes the agents.

Before agents start again, the owner opens `/agents` and looks at **Goes out without asking you**, the waiting requests,
the rules for **Sending outside the company**, sends with an unknown outcome, and the reminders and closing day of each
open offer. A send with an unknown outcome is checked with the mail service or the client, never repeated to find out.

An agent can read before each send whether that kind asks, read `reminders` on the offer, and tell the owner when a
kind they took back still goes out. It cannot give a lasting yes or take one back. After
`standing_approval_withdrawn` it reads the offer. If nothing was sent and the email is still wanted, it makes the same
call again with the same key. Company policy or a newer lasting yes can decide that call. Otherwise it waits for the owner.

### Monthly and other repeating prices

A package's `price` is one amount. Put a price that repeats on a line in `pricingTables`, or on an optional
item, with `recurrence`. `interval` is `weekly`, `monthly`, `quarterly` or `annual`, `term` is the number of
payments (1 to 120), and `startsOn` is the date of the first one. `unitPrice` is what one payment costs. This
offers two choices for three months with a 25 percent deposit:

```json
{"clientId":"CLIENT","title":"Garden care","scope":"One visit a month.","depositPercent":25,
 "packages":[{"id":"basic","label":"Basic care"},{"id":"full","label":"Full care"}],
 "pricingTables":[
  {"optionId":"basic","name":"Monthly care","lines":[{"name":"Visit","quantity":"1","unit":"month","unitPrice":"200.00","recurrence":{"interval":"monthly","term":3,"startsOn":"2097-02-01"}}]},
  {"optionId":"full","name":"Monthly care","lines":[{"name":"Visit","quantity":"1","unit":"month","unitPrice":"350.00","recurrence":{"interval":"monthly","term":3,"startsOn":"2097-02-01"}}]}]}
```

The packages total 600.00 and 1,050.00. The deposit is a share of that total, due at acceptance and taken off
the earliest payments. Platter bills and collects nothing by itself.

When the client pays part of a one-off fee at signing and the rest when the work is done, give `paymentTerms`
in place of `depositPercent`. This asks 450.00 of a 900.00 set-up at signing and the rest 15 days after a person
records the event in Platter, with the monthly fee on its own dates:

```json
{"clientId":"CLIENT","title":"Social media care","scope":"Set-up, then monthly care.","packages":[{"id":"care","label":"Care"}],
 "pricingTables":[{"optionId":"care","name":"Fees","lines":[
  {"name":"Set-up","quantity":"1","unit":"project","unitPrice":"900.00"},
  {"name":"Monthly care","quantity":"1","unit":"month","unitPrice":"450.00","recurrence":{"interval":"monthly","term":6,"startsOn":"2097-02-01"}}]}],
 "paymentTerms":{"depositFixed":"450.00","netDays":15,"milestones":[{"label":"Second half of set-up","percent":100,"event":"Set-up finished"}]}}
```

### Several people sign

When more than one person signs for the client, name all of them in `signers` on `platter.drafts.prepare` or
`.revise`, the client included with the address saved for them:

```json
"signers":[{"name":"Avery Buyer","email":"avery@buyer.example"},{"name":"Blake Partner","email":"blake@buyer.example"}]
```

They sign one offer, with one price and one set of dates. A start date belongs to a priced line, never to a
signer, so two signers and one start date is an ordinary offer. Each gets their own link and signs in any order.
The agreement is complete when everyone has signed.

A person approves the offer as usual. Then only the owner sends it, from the proposal page: an agent's delivery
check and send are refused. The answer to the draft says so at once in `sending`, so ask the owner then and promise
the client no day before they have. The send is held while any of them is on the do-not-email list, and
`platter.buyers.options` names who. Only the owner adds the firm's own signature, another role or a signing order,
and after that an agent can no longer change who signs.

`signers` in `platter.proposals.read` and `platter.proposals.engagement` says who signed, when, and in `stillToSign`
who has not. `platter.proposals.overview` and `platter.buyers.progress` say it too. No reminder emails go out for
such an offer, so a person writes to whoever has not signed. A payment received after signing counts toward the whole
agreement and is not matched to one amount.

## Sell without email

A company can sell before its email is connected. Platter then emails nothing, and a client cannot accept by
the link alone, because the code that confirms who signs normally goes by email. The agent prepares the offer as usual. A person
does the rest:

1. **Send.** Once the offer is approved, a person opens the proposal and chooses **Send this invitation**. This
   freezes the offer and shows the client link. They pass the link on themselves. The client can read the offer
   there, and the page says how to accept.
2. **Accept**, in one of these ways, all on the proposal page:
   - **Acceptance code**, for a client who is not in the room. The owner makes a code and tells it to the client,
     for example by phone. The client enters it at the link and accepts there. The code works once, within one
     day, for that offer and revision. No agent and no other person can make it. The certificate says that the
     owner gave the code and that no email address was proved.
   - **In-person signing.** The person hands over their device. The client chooses, signs, sees what they
     accepted and can take the signed PDF. The workspace stays locked until the person signs in again.
   - **Record acceptance signed outside Platter.** The client signs a copy on paper or in their own system,
     and the owner uploads it.
   - **SMS Settings**, where text messages are set up. The person records the client's consent to
     verification texts, then chooses **Require a text code to accept by link**.
3. **Hand over the copy.** The signed agreement is not emailed either. Unless the client took it when signing,
   a person downloads it from the proposal and gives it to them.

The agent finds its place in this from the tools. `accept` in `platter.buyers.options` lists the ways open for
one offer, before and after it is sent. `platter.proposals.overview` says which step is next: `send_offer`,
`hand_over_link`, then `due_payment` for the deposit and `hand_over_copy`. Do not tell a client that they can
accept by the link alone or that anything was emailed.

A person whose own Gmail or Microsoft mailbox is connected can still send the invitation from it. The code
cannot go that way, so the ways to accept stay the same.
### VAT or GST

Once the owner has saved the company's VAT or GST in Settings, every new priced offer states it. Give a line or
optional item `tax`: `standard`, `reduced`, `zero` or `exempt`. A line that names none is standard, so a firm whose usual work is at the reduced rate, such as fitting or
building in some countries, needs `reduced` on every line. For a client who is not charged, give the offer
`tax: {"charge":"none","reason":"<a saved reason>"}`. Ask the firm which applies: nothing is worked out from an address, and only the owner writes a new reason.

The `tax` in every draft, read and delivery check gives net, tax, total and deposit for each package, the rates and
the saved reasons. The client pays `totalCents`. `platter.billing.read` splits each agreed amount into `netCents`
and `taxCents`.

## Negotiate a sent offer

1. `platter.offers.suggest` saves a reply to an open question, or a changed offer: a new `title`, a new
   `scope`, a new price, or all in one call. A new package `price` keeps the lines and shows a lower price as a
   discount; `addition` names the work a higher price adds. `pricingTables` changes the lines themselves, so a
   monthly fee can start later. Pass the new `scope` or `terms` with it when they name what changes. Tax stays as
   the offer has it. A reply also needs `followups.private.read`. The buyer sees nothing and keeps the offer they
   have. A suggestion is not an offer.
2. A person sends, changes or dismisses the reply, and approves, edits, rejects or dismisses the changed offer,
   on the proposal in Platter. `platter.offers.suggestions` shows what they decided.
3. After approval, `platter.revisions.inspect` and `platter.revisions.send` replace the buyer's offer.
   They need `revisions.deliver`, and they never send a first invitation. Give `proposals.deliver` too,
   so the agent can look the send up with `platter.deliveries.lookup`. Company policy may hold this send
   like any other.

### What the client can sign meanwhile

An offer a firm has sent stands until the firm takes it back. So while a changed offer waits for its last yes, the
client can still sign the revision they have, at its price. `clientHas` says so in the answer to
`platter.offers.suggest` and in every read of the offer: the `revision`, whether they `canSign` it, and the `prices`.
The request the owner answers and the proposal page say the same.

If the old price must not be signed, stop it. A person who may withdraw the offer chooses **Stop signing until the
new version is sent** on the proposal page. An agent calls `platter.offers.hold` with the id, revision and version of
the waiting change. It needs `offers.hold`, which is new: no agent has it until the owner gives it, and a private
key cannot have it. The client's link then says that a new version is coming, not that the firm withdrew. No email
goes, and reminders for the old revision stop. Sending the new revision opens signing on that one. If the change is
dismissed instead, signing stays stopped until a person sends a fresh link.

If the client signs in the same moment, one of the two happens. When they were first, the call is refused and that
agreement holds.

`platter.proposals.changes` hands each recorded outcome on once, for another tool to pick up.

Two reads keep what the agent tells the buyer true:

- `limits`, on every read of an open offer, gives the lowest price staff set for each package or says that
  none is set, and the lowest price this buyer was last told, with the date and place. An agent that calls a
  price final passes it as `limitPrice` with its answer, so the next session finds it. See
  [say only what is true about the price](AGENT-ACCESS.md#say-only-what-is-true-about-the-price).
- `platter.buyers.options` lists what can be sent to this buyer or asked of them now, who does it, and the
  reason for what cannot happen. Read it before saying that something is on its way.

A request, answer or reminder that Platter would refuse is refused before a person is asked to approve it.

## Write to a client who signed

`platter.clients.message` emails one plain message, such as a start date, to the person who signed. It takes the
proposal `id`, a `subject` and `text`, and needs `proposals.read` and `messages.send`. That permission is new, so
no agent has it until the owner gives it. A private key cannot have it, because nobody could be asked first.

The owner reads the exact subject, words and address before the first one goes. The message goes to the address
on the signature, also when the client's record changed later. If no emailed code proved that address, as with a
paper copy, the request says so. Links, bare website addresses and account details are refused. Where several people signed, it goes only to
the one who signed first, and a person writes to the others.

It is also refused before the agreement is complete, on an offer another person sells, while email is off and for a person who
asked not to be emailed. Then nobody is asked. An approved message that has not left is held when the
permission ends. Repeat a call with the same `idempotency_key` and the client still gets one message. `message` in
the answer says what became of it.

An agent cannot send the same words to the same client again under a new key. While an earlier one may have been sent the
refusal is `may_have_been_sent` with `uncertain: true`. For a day after the mail service took it, it is `already_sent`. See
[When it is unclear whether a message was sent](#when-it-is-unclear-whether-a-message-was-sent).

A person writes to the client on the proposal page, under **Write to the client**, which lists every message with its
words. **Audit log** names who wrote each one. A message changes nothing on the signed agreement.

## When mail is refused

A refused message was not sent. The answer gives a `reason` and a `next` step, the same at both agent
addresses. See [what the mail service said](PROPOSAL-DELIVERY.md#when-the-mail-service-refuses).

A person who asked not to be emailed is on one list, whoever learned it first: the owner, an agent through
`platter.clients.stop`, another tool, or the mail service. With Resend or SendGrid, a spam complaint in a signed
delivery event counts too. No letter you send reaches them. Answers to their own
questions do. Do not try another route. The refusal says when they asked and where. A person can still hand them an
approved offer: **Make the client link without email** on the proposal page sends nothing, and the person passes the
link on, signs with them in person or uploads a signed copy. `platter.buyers.options` says so for that offer.

## Carry stops between tools

A person who tells one tool of the company not to write to them should get no letters from any of them.

- **With the company's mail relay**, Platter does this by itself. It tells the relay each stop it hears and asks
  the relay before each letter. When somebody says stop to you or to the owner, record it once with
  `platter.stops.take`.
- **With any other mail service**, you carry the stops. Before letters go out, and at least once each day, call
  `stops.take` on every tool of the company that writes to people, with the stops you have and `since`. In
  Platter that is `platter.stops.take`. The answer holds the stops Platter learned of since that mark. Keep the
  new `mark` for next time.

```json
{"stops":[{"email":"dana@example.test","at":"2026-03-31","said_to":"The company, by phone"}],"since":""}
```

`at` is when the person said it: a day, or a time with its zone. For an old list without days, use the day of the
list. Pass `said_to` on as you read it. One call takes up to 1,000 people. A repeat
with the same or an earlier time changes nothing, and a later one counts as `taken` and is listed again, because the
person may have said yes to another tool in between.

`newer_yes` lists people for whom the owner recorded a wish for email again after that day. Their yes stays.
`unreadable` names rows by position, and the other rows still count. `address_unknown` counts erased people:
Platter still holds their mail back and cannot name them.

A later stop of an erased person can come back as `409` with `Every stop you gave is recorded here and holds`. All
stops of that call are recorded and Platter writes to none of these people. Only the company's mail relay did not
answer, and Platter keeps no address to tell it later. Give the same stops again in a few minutes, until the call
goes through. Until then the relay does not know this later stop, so do not write to that person from another tool.
`platter.stops.read` still gives you what others said in the meantime. `platter.clients.stop` answers the same way.

A stop ends letters. Verification codes, answers to the client's own questions and notices about their own payment
still go. So does their signed copy after a stop said elsewhere. After a stop recorded in Platter itself, on
Clients or with `platter.clients.stop`, the emailed signed copy is held and a person hands it over.

The two permissions are separate from every other one. A key from [Agent access](AGENT-ACCESS.md) can hold them too.

## How long an approval waits

A held call waits 30 days for a person, or as long as the company's own policy says. The agent's sign-in
may end long before that. The yes is judged on what stands when it is given:

- the company's policy then. If it now forbids the act or asks for someone else, nothing runs. While the
  policy cannot be read, the request keeps waiting.
- the offer, recipient, approval and amounts then. If they changed, nothing is sent and the agent asks
  again.

No, **Stop agent access**, ending the Business connection, and withdrawing the agent, its permission or
its sign-in end the request at once: a later yes runs nothing. A yes while agents are paused runs nothing
either. A request ended this way can stay listed until someone answers it or it expires.

A held call that only the owner of a connected Business can answer, for any reason, also carries
`business_request`. Pass it on to the Business as its `next` says, and the owner finds the request on their
Today. A send that was already waiting when Platter was updated never appears there. The owner finds it on the
**Agents** page, a yes to it sends nothing because the page now shows the exact words, and the agent asks again.

A sign-in may last up to a day. One that lasts more than 15 minutes is refused once a newer company
policy has arrived, and Business then issues another.

## Limits

One call can be up to 8 MiB, enough for a 5 MiB file. A call that waits for a person can carry about
1.8 MB, so larger files go in parts there. A call that is too big is refused with the limit it passed.
What a waiting call carried is deleted once the call is settled: run, declined, refused or expired. A
request ended by **Stop agent access** or a withdrawal keeps it until someone answers or it expires. The
decision and its outcome stay.

## Move a company in from PandaDoc, Proposify, Qwilr or DocuSign

Start with `platter.movein.status`. It lists the steps, compares each upload with what is here, and says when
the old product stops. `newOffers` says after how many days an offer made here closes by itself, where a person changes
that, and whether email is on. An offer closes at the start of its closing day in the workspace time zone: to keep one open
through Wednesday, set Thursday. [Move in with an agent](MOVE-IN.md#move-in-with-an-agent) has the whole path, and
[Move in from DocuSign](MOVE-IN.md#move-in-from-docusign-with-offers-written-in-word) the one for offers written in Word.

## What stays with a person

Choosing the workspace currency, setting up VAT or GST and the reasons for charging none, downloading the exports from the old product, agreeing the day it stops,
and allowing email again to someone who asked for none.

Approving an offer or a suggested price inside Platter, sending a suggested reply, the yes to the first email
of each kind and taking a lasting yes back, approving a call the policy holds, setting the closing day, adding the firm's own signature or a signing order ([where the owner does it](PROPOSALS.md#send-the-offer)), sending an offer that more than one person signs, signing, withdrawing a sent offer, sending a reminder by hand, changing a reminder's wording, refunds and card collection, team access and settings.

## Stop

- **Pause** on the **Agents** page, `/agents`, or in Business, refuses every call until someone resumes it.
- Removing an agent or its permission in Business ends it here. Work already sent stays sent.
- In your account settings, under **Business**, choose **Confirm identity**, open the emailed link, then
  **Stop taking settings from Business**. This ends the whole connection for good.
- **Stop agent access** under **Agent access** ends every connected agent as well as your own keys. An agent
  works here again only when Business gives it a new permission.

An agent that comes back under a new permission is a new identity. It cannot look up sends made under
the old one; read the proposal instead.
