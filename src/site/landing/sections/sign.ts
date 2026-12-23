// 07 · Sign: Brightwire IT → Lakeside Dental, Wed Oct 14. Two client signers in order, and the certificate of completion.
import { p6 } from '../records'
import { eyebrow, line, note, t } from '../parts'
import { elena } from '../signatures'

export const drawn = (sig: { viewBox: string; transform: string; d: string }, label: string, cls: string): string =>
  `<svg class="sig-drawn ${cls}" viewBox="${sig.viewBox}" role="img" aria-label="${label}"><g transform="${sig.transform}"><path d="${sig.d}" fill="currentColor"/></g></svg>`

const signer = (name: string, rows: string[]) => `<div class="ct-signer"><h4 class="serif">${name}</h4><ul>${rows.map(r => `<li>${line(r)}</li>`).join('')}</ul></div>`

export const signSection = (): string => `<section id="sign" class="sec sign">
<div class="sg-copy">${eyebrow(['Sign', 'Brightwire IT → Lakeside Dental', 'Wed Oct 14'])}
<h2 class="display"><span>Dr. Alvarez, then Kim.</span> <span class="grad">Signed in order, with proof.</span></h2>
<p class="lede">${t('Each signer opened their own link and entered a mailbox code. The signed PDF and its certificate reached everyone.')}</p>
<ol class="sg-ladder"><li class="card-s"><span class="sg-n">1</span>${line('Dr. Elena Alvarez · signer · 12:35 pm ✓')}</li><li class="card-s"><span class="sg-n">2</span>${line('Kim Russo, office manager · signer · 4:46 pm ✓')}</li></ol>
<p class="sg-order">Kim could sign only after Dr. Alvarez</p>
<ul class="sg-chips"><li class="pill sage">${line('4:46 pm · signed PDF and certificate emailed to Dr. Alvarez, Kim Russo and Owen Brady ✓')}</li></ul>
</div>
<div class="sg-docs"><article class="sg-cert"aria-label="Certificate of completion"><div class="ct-inner"><h3 class="serif ct-title">Certificate of completion</h3>
<p>${line('Brightwire IT → Lakeside Dental · Server setup · rev 1')}</p><p>${t('Completed Wed Oct 14, 4:46 pm ET')}</p><p>${t('Document SHA-256 9b2e…4f70')}</p>
${signer('Dr. Elena Alvarez', ['Verified by mailbox code 12:33 pm', 'Consented to electronic records · signed 12:35 pm', 'Laconia, NH · iPhone, Safari'])}
${signer('Kim Russo', ['Verified by mailbox code 4:43 pm', 'Consented to electronic records · signed 4:46 pm', 'Laconia, NH · Windows, Edge'])}
</div></article>
<figure class="sg-pdf card" aria-label="Signature page of the signed PDF"><figcaption class="caps">Signed PDF · signatures</figcaption>
<div class="sg-marks"><div>${drawn(elena, 'Drawn signature: Elena Alvarez', 'sg-mark')}<p>Dr. Elena Alvarez</p></div><div><p class="sig-typed sg-mark" aria-label="Typed signature: Kim Russo">Kim Russo</p><p>Kim Russo</p></div></div>
<p class="ct-note">${note('signed between patients')}</p></figure></div>
<p class="sec-foot">${line(`Kim can pay the ${p6.deposit} deposit on the same page, now or when she comes back`)}</p>
</section>`
