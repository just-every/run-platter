import type { Product } from './old-product'

const currency = (where: string) => `Currency first: the owner sets the workspace currency in Settings before the first price, template or proposal exists. It cannot change after that. Compare it with ${where}.`
const stops = 'Record who asked not to be emailed with platter.clients.stop before anything can be sent.'
const proved = 'Read this status again. proof.equal is true when what is here equals what the files held.'
const compare = 'Read platter.movein.compare and show the owner what a past month would have looked like here, beside what the old product recorded.'
const agree = 'Agree the cutover with the owner, then start new offers here.'
const finish = (product: Product) => `Offers already with a buyer finish in ${product}, with its links, reminders, signatures and payments. Every new offer goes from Platter only. So nothing is sent, chased or charged twice. The do-not-email list here does not reach ${product}: for each open offer marked askedNotToBeEmailed, have somebody switch off its reminders there.`
const back = (product: Product) => ` To go back to ${product}, start new offers there again. An offer sent from here stays open, with any reminders a person said yes to, until it is signed, closes or is withdrawn. Withdrawing it emails that buyer. Offers signed here, with their payments, finish here: keep Platter until they are paid. The owner downloads people on Clients and all records on Import.`

/** What to do, in order, and when the old product stops. Each product lets a company take out something else. */
export const guides: Record<Product, { steps: string[]; cutover: string }> = {
 PandaDoc: {
  steps: [currency('the Total currency column of the report'),
   'Ask the company for five exports from PandaDoc: contacts CSV (its support team sends it), catalog CSV, the full documents report CSV, the bulk PDF download of completed and open documents (ZIP), and each template as a Word file. Ask too for what no export holds: who asked not to be emailed, who already signed a half-signed document, deposits due and reminder dates.',
   stops, 'For contacts, catalog, templates (after the catalog) and documents: platter.movein.upload, platter.movein.preview, look, platter.movein.apply. Put what the exports leave out in notes on the documents.', proved, compare, agree],
  cutover: finish('PandaDoc') + ' Before the first new offer, someone in PandaDoc cancels scheduled documents and leaves drafts unsent. Import the report again when an open offer changes: only changed rows come in. Close the PandaDoc account when no offer is open there, no payment is due there and every PDF is here.' + back('PandaDoc'),
 },
 Proposify: {
  steps: [currency('the amounts in the documents table'),
   'Ask the company for what Proposify lets it take out: the documents table under Reports as CSV, the fee list it imported or keeps as CSV, and the PDF of each signed and open document, downloaded one at a time and put together in ZIP files. Proposify documents no download of contacts, sections or templates: ask for the address book the company keeps, and copy sections by hand. Ask too for what no file holds: who asked not to be emailed, who already signed a half-signed document, which deposits are due, and the link of each open offer.',
   stops, 'For contacts, catalog and documents: platter.movein.upload with from: Proposify on the first file, platter.movein.preview, look, platter.movein.apply. Proposify does not publish the column names of its table, so the first preview lists them and you say in columns what each one holds. Send the files as the company got them. Put what they leave out in notes on the documents.', proved, compare, agree],
  cutover: finish('Proposify') + ' Leave Proposify drafts unsent. Import the documents table again when an open offer changes: only changed rows come in. Closing a Proposify account deletes its documents, and the links stop with it. Keep it until no offer is open there, no payment is due there and every PDF is here.' + back('Proposify'),
 },
 Qwilr: {
  steps: [currency('the currency of the pages'),
   'Ask the Qwilr account admin for Analytics, Export data, Pages as CSV, and for the PDF of each accepted page, because nothing else holds the wording. Ask too for the company’s own address book, who asked not to be emailed and which deposits are due.',
   'List every monthly fee that still runs, with its amount, its end and who collects it: the export shows none of this. Read the accepted pages and the company’s books, then ask the owner about each client whose fee is in only one of them. A fee paid by card through QwilrPay may be missing from the books. Each fee is billed in one place only, and Platter bills none of them.',
   stops, 'Upload the Pages CSV with from: Qwilr, then platter.movein.preview, look, platter.movein.apply. Upload the address book as contacts with from: Qwilr too: its first preview lists the columns and you say what each one holds. The owner imports the PDFs of accepted pages under Import. Tell the owner that the moved pages are listed there: Proposals starts at 0.', proved, compare, agree],
  cutover: finish('Qwilr') + ' Leave Qwilr drafts unpublished. Upload a new Pages CSV when an offer changes there, and once more before the account closes: only changed pages come in. Close the account when no offer is open there, no payment is due there and every accepted page’s PDF is kept. Its page links stop working then. If Qwilr still collects a fee by card, ask its support how that ends, and bill the fee from the books from the first month Qwilr no longer takes it.' + back('Qwilr'),
 },
 // DocuSign signs documents that were written somewhere else. It holds no price list, no contacts worth moving and no amounts.
 DocuSign: {
  steps: [currency('the prices the company keeps itself'),
   'Ask the company for these from DocuSign, for the whole time the account was used: the Envelope Report with the columns Status, Recipient Email and Expiration Date added, the Envelope Recipient Report, and the PDFs of completed and open envelopes with their certificates (ZIP).',
   'People and prices live elsewhere, for example in Outlook and a spreadsheet. Write them as CSV files with these headings. contacts: email, first_name, last_name, company, phone, title, street_address, city, postal_code, country, state, notes, with commas or semicolons; notes stay with the source record only. catalog, with commas: Name, SKU, Type, SKUs_in_bundle, Category, Price, Cost, Currency, Description, Images, Billing_frequency, with Type product.',
   stops, 'For contacts, catalog and documents: platter.movein.upload with from: DocuSign on the first file, platter.movein.preview, look, platter.movein.apply. Both reports and all PDFs go into one documents move-in, unchanged. DocuSign does not know these, so ask for them and put them in notes on the documents: amounts, deposits and what is still due, offers only sent by email or signed on paper, and offers never sent.', proved, compare, agree],
  cutover: 'Envelopes already with a buyer finish in DocuSign. Every new offer goes from Platter only. DocuSign voids an open envelope on its expiration date, shown as runsOut. To offer the same work from here, first void the envelope there. The do-not-email list here does not reach DocuSign: for each open envelope marked askedNotToBeEmailed, have somebody switch off its reminders there. Upload both reports again to a new move-in when something changes. Close the account when no envelope is open there and every completed PDF is here with its certificate.' + back('DocuSign'),
 },
}
