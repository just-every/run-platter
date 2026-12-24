import { document } from './shell'
import { escape, field, panel } from './shared'

export function publicSigningPage(path: string, title: string, status=200, error?: string, firm?: string) {
 const html=status===410?'<p>This public signing link is no longer available. Contact the firm for a current offer.</p>':
  '<p>Enter your details to receive a private invitation. Verify your mailbox to review the offer, choose any optional items and sign.</p>'+
  '<form method="post" action="'+escape(path)+'">'+
  field('Full name','name','','required maxlength="200" autocomplete="name"')+
  field('Email','email','','required type="email" maxlength="254" autocomplete="email"')+
  field('Company','company','','required maxlength="200" autocomplete="organization"')+
  '<button>Send my signing invitation</button></form>'
 return document(title,panel(status===410?'Link unavailable':'Request a signing invitation',html),{client:true,firm,status,feedback:error?{error}:undefined})
}

export function publicSigningSubmitted(firm?: string) {
 return document('Check your email',panel('Signing invitation requested','<p>Open the invitation in your email to verify your mailbox and continue.</p>'),{client:true,firm})
}
