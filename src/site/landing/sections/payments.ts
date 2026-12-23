// 09 · Payments: Brightwire IT → Lakeside Dental, Mon Oct 19 – Thu Oct 22. The page's one failure and its recovery.
import { p6 } from '../records'
import { check, cursor, head, line, ok, t } from '../parts'

// each event's lines as drawn, centred under its dot
const sep = (s: string) => t(s).replace(/ · /g, '\u00a0·\u00a0')
const event = (cls: string, lines: string[], tag = '') => `<li class="ev ${cls}"><span class="ev-dot" aria-hidden="true">${cls === 'done' ? check : ''}</span>${tag}<span class="ev-text">${lines.map(l => `<span>${sep(l)}</span>`).join('')}</span></li>`
const evidence = (k: string, v: string) => `<div><dt class="caps">${k}</dt><dd>${line(v)}</dd></div>`

export const paymentsSection = (): string => `<section id="payments" class="sec payments">
${head(['Payments', 'Brightwire IT → Lakeside Dental', 'Mon Oct 19 – Thu Oct 22'], 'Card declined at 9:00.', 'One deposit, paid once.', t('The deposit card was declined. Kim sent a bank transfer instead, and Owen recorded it on the agreement.'), 'center')}
<div class="py-col">
<ol class="card py-rail">${event('fail', ['Mon Oct 19, 9:00 am ET · deposit', `${p6.deposit} · Visa ${p6.card}`], '<span class="pill red ev-tag">Declined</span>')}${event('', ['11:05 am · Kim sent', 'a bank transfer'])}${event('', ['Thu Oct 22 · it reached', 'Brightwire’s bank'])}${event('done', ['Thu Oct 22, 9:30 am', 'Owen recorded it ✓'])}</ol>
<span class="py-down" aria-hidden="true"></span>
<article class="card py-record"><h3 class="serif">${line('Payment received · Lakeside Dental')}</h3>
<dl class="py-ev">${evidence('Amount', p6.deposit)}${evidence('Method', 'ACH credit')}${evidence('Received', 'Thu Oct 22')}${evidence('Reference', 'Lakeside server deposit')}</dl>
<p class="py-sent"><span class="pill sage">${ok('recorded by Owen 9:30 am')}</span>${cursor('Owen', 'Brightwire', 'firm', 'py-cursor')}</p></article>
<span class="py-down" aria-hidden="true"></span>
<article class="card py-inv"><div><h3 class="serif">Server setup deposit</h3><p class="serif py-inv-sub">${line(`Lakeside Dental · ${p6.deposit}`)}</p><p class="meta">${line('card declined Mon Oct 19 · bank transfer in Thu Oct 22')}</p></div><span class="pill sage py-paid">${ok('Paid')}</span></article>
<ul class="py-chips"><li class="pill sage">${line('1 deposit · 1 receipt · paid once ✓')}</li><li class="pill grey">${line('Thu Oct 22, 10:15 am · Dev ordered the server · install Sat Oct 31')}</li></ul>
</div>
</section>`
