// 03 · Draft: Brightwire IT → Lakeside Dental, Fri Oct 9. The timed notes, the cited two-package draft and the margin check.
import { p6 } from '../records'
import { cursor, dots, head, line, ok, sparks, t } from '../parts'

const cite = (time: string) => `<span class="cite">${time}</span>`
// Margin bars on one linear 0–100% scale at every width: solid to the low end of the range, pale to the high end; the 34% floor is a tick on each.
const bar = (low: number, high: number, kind: 'amber' | 'sage', label: string) => `<figure class="gauge-bar ${kind}"><figcaption>${label}</figcaption><svg viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="projected margin ${low.toFixed(2)}% to ${high.toFixed(2)}% against a 34% floor"><rect width="100" height="8" rx="4" class="track"/><rect width="${high}" height="8" rx="4" class="range"/><rect width="${low}" height="8" rx="4" class="fill"/><line x1="34" x2="34" y1="-2" y2="10" class="floor"/></svg><span class="floor-label" style="left:34%">34% floor</span></figure>`

const notes = [
  ['04:12', 'We need BW-SERVER'],
  ['11:48', '12 × BW-INSTALL'],
  ['19:05', 'We need BW-BACKUP'],
  ['22:40', 'optional: BW-CARE; 12 installments from 2026-11-01'],
  ['27:30', 'We need front-desk phones'],
  ['31:00', 'assumption: the move is on a Saturday'],
]

export const draftSection = (): string => `<section id="draft" class="sec draft">
${head(['Draft', 'Brightwire IT → Lakeside Dental', 'Fri Oct 9'], 'A 40-minute call.', 'Priced from the notes.', t('Owen pasted his timed notes. Platter matched each request to Brightwire’s catalog, built two packages and listed what it could not match. Owen raised the price and sent it.'), 'split')}
<div class="dr-flow">
<article class="card dr-notes tilt-l"><h3 class="serif">${line('Notes · Fri Oct 9')}</h3><p class="sub">Owen’s notes from the call with Dr. Elena Alvarez and Kim Russo</p>
<ul class="dr-quotes">${notes.map(([time, said]) => `<li><span class="mono">[${time}]</span><span>${t(said)}</span></li>`).join('')}</ul></article>
<span class="dr-link" aria-hidden="true">${cite('04:12')}</span>
<article class="card dr-draft"><h3 class="serif">${line('Drafted from the notes')}</h3><p class="sub">two packages from Brightwire’s catalog</p>
<h4 class="serif">${line('Core scope')}</h4>
<ul class="dr-lines">
${[['On-site install and data migration', '12 h × $150.00 = $1,800.00', '11:48'], ['Tower server, mirrored storage, configured', '1 × $2,600.00', '04:12'], ['Backup appliance and nightly off-site copy', '1 × $1,000.00', '19:05']].map(([what, sum, at]) => `<li>${dots([t(what), `${t(sum)} ${cite(at)}`])}</li>`).join('')}
</ul>
<p class="dr-total">Total ${p6.draft}</p>
<h4 class="serif">${line('Expanded scope')}</h4>
<p>${t('Core scope + Managed care $390.00/mo × 12')} ${cite('22:40')}</p>
<p class="dr-out">${dots([`${t('Front-desk phones')} ${cite('27:30')}`, t('no matching catalog item'), t('left out')], 'dl-grey')}</p>
<p class="dr-terms">${line('30% deposit on signing · balance on install, net 15')}</p></article>
<span class="dr-link" aria-hidden="true">${cite('11:48')}</span>
<article class="card dr-gauge tilt-r"><h3 class="serif">${t('Checked against 5 past jobs')}</h3>
<p class="sub">${line('5 server setups you entered: 16 h planned, 15.0 to 17.5 h actual, and what each cost')}</p>
<p class="sub">${line('your margin floor 34%')}</p>
${bar(27.69, 30.56, 'amber', `<b>${t(`At ${p6.draft}:`)}</b> ${line('projected margin 27.69% to 30.56% · below your floor')}`)}
${bar(34.92, 37.5, 'sage', `<b>${t(`At ${p6.priced}:`)}</b> ${line('34.92% to 37.50% · meets your floor')}`)}
<p class="dr-free">${ok('Week of Mon Oct 26 · 17.5 h required · 20 h available')}</p>
<p class="dr-log">${line(`11:20 am · Owen raised the price to ${p6.priced}`)}</p>
<p class="dr-log">${line('11:24 am · sent by Owen ✓')}</p>
${sparks('dr-sparks')}${cursor('Owen', 'Brightwire', 'firm', 'dr-cursor')}</article>
</div>
</section>`
