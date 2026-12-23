// 08 · Records: Fernhill → Bluebonnet Café, Thu Oct 8 – Tue Oct 13. The signed agreement and the one deposit on it.
import { p1 } from '../records'
import { eyebrow, heading, line, ok, pill, sparks, t } from '../parts'

const amount = (label: string, value: string) => `<li><span>${t(label)}</span><span class="num">${value}</span></li>`

export const booksSection = (): string => `<section id="books" class="sec books">
<header class="sec-head bk-copy">${eyebrow(['Records', 'Fernhill → Bluebonnet Café', 'Thu Oct 8 – Tue Oct 13'])}${heading('Paid in Stripe.', 'Recorded on the agreement.')}
<p class="lede">${t('Rosa’s deposit settled on Tuesday. Platter recorded it once, against the total she signed.')}</p></header>
<article class="card bk-deal"><p class="caps">Signed agreement</p><h3 class="serif">${line('Bluebonnet Café · brand refresh')}</h3><p class="pill sage">${t('Signed Thu Oct 8')}</p>
<p class="bk-big serif">${p1.total}</p><ul class="bk-lines">${amount('Better package', p1.better)}${amount(`Menu boards 2 × ${p1.board}`, p1.boards)}${amount('Austin 8.25% tax', p1.tax)}</ul>
<p class="meta">${line('rev 2 · signed by Rosa Mendez · 50% deposit on signing')}</p></article>
<article class="card bk-ledger">${sparks('bk-sparks')}<h3 class="serif bk-title">Payments</h3><p class="caps">On this agreement</p>
<div class="bk-row"><p>${line('Tue Oct 13 · Rosa Mendez')}</p><p class="bk-paid">${ok(`Deposit ${p1.deposit} · ACH · settled Tue Oct 13`)}</p></div>
<p class="bk-bal"><span class="serif">Balance</span>${pill(p1.deposit, 'butter')}</p></article>
</section>`
