import type { Product } from './old-product'

const currency = (where: string) => `Currency first: the owner sets the workspace currency in Settings before the first price, template or proposal exists. It cannot change after that. Compare it with ${where}.`
const stops = 'Record who asked not to be emailed with platter.clients.stop before anything can be sent.'
const proved = 'Read this status again. proof.equal is true when what is here equals what the files held.'
const compare = 'Read platter.movein.compare and show the owner what a past month would have looked like here, beside what the old product recorded.'
const agree = 'Agree the cutover with the owner, then start new offers here.'
const finish = (product: Product) => `Offers already with a buyer finish in ${product}, with its links, reminders, signatures and payments. Every new offer goes from Platter only. So nothing is sent, chased or charged twice.`

/** What to do, in order, and when the old product stops. Each product lets a company take out something else. */
export const guides: Record<Product, { steps: string[]; cutover: string }> = {
 PandaDoc: {
  steps: [currency('the Total currency column of the report'),
   'Ask the company for five exports from PandaDoc: contacts CSV (its support team sends it), catalog CSV, the full documents report CSV, the bulk PDF download of completed and open documents (ZIP), and each template as a Word file. Ask too for what no export holds: who asked not to be emailed, who already signed a half-signed document, deposits due and reminder dates.',
   stops, 'For contacts, catalog, templates (after the catalog) and documents: platter.movein.upload, platter.movein.preview, look, platter.movein.apply. Put what the exports leave out in notes on the documents.', proved, compare, agree],
  cutover: finish('PandaDoc') + ' Before the first new offer, someone in PandaDoc cancels scheduled documents and leaves drafts unsent. Import the report again when an open offer changes: only changed rows come in. Close the PandaDoc account when no offer is open there, no payment is due there and every PDF is here.',
 },
 Proposify: {
  steps: [currency('the amounts in the documents table'),
   'Ask the company for what Proposify lets it take out: the documents table under Reports as CSV, the fee list it imported or keeps as CSV, and the PDF of each signed and open document, downloaded one at a time and put together in ZIP files. Proposify documents no download of contacts, sections or templates: ask for the address book the company keeps, and copy sections by hand. Ask too for what no file holds: who asked not to be emailed, who already signed a half-signed document, which deposits are due, and the link of each open offer.',
   stops, 'For contacts, catalog and documents: platter.movein.upload with from: Proposify on the first file, platter.movein.preview, look, platter.movein.apply. Proposify does not publish the column names of its table, so the first preview lists them and you say in columns what each one holds. Send the files as the company got them. Put what they leave out in notes on the documents.', proved, compare, agree],
  cutover: finish('Proposify') + ' Leave Proposify drafts unsent. Import the documents table again when an open offer changes: only changed rows come in. Closing a Proposify account deletes its documents, and the links stop with it. Keep it until no offer is open there, no payment is due there and every PDF is here.',
 },
 Qwilr: {
  steps: [currency('the currency of the pages'),
   'Ask the Qwilr account admin for Analytics, Export data, Pages as CSV, and for the PDF of each accepted page, because nothing else holds the wording. Ask too for the company’s own address book, who asked not to be emailed and which deposits are due.',
   stops, 'Upload the Pages CSV with from: Qwilr, then platter.movein.preview, look, platter.movein.apply. Upload the address book as contacts with from: Qwilr too: its first preview lists the columns and you say what each one holds. The owner imports the PDFs of accepted pages under Import.', proved, compare, agree],
  cutover: finish('Qwilr') + ' Leave Qwilr drafts unpublished. Upload a new Pages CSV when an offer changes there, and once more before the account closes: only changed pages come in. Close the account when no offer is open there, no payment is due there and every accepted page’s PDF is kept.',
 },
}
