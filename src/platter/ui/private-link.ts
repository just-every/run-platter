import { clientText, inClientLocale, ui, type ClientLocale } from '../locales'
import { field, panel } from './shared'
import { document } from './shell'

/** Names nobody and no agreement: whoever holds the link may not be the person it was sent to. */
export function privateLinkPage(path:string,locale:ClientLocale,feedback?:{message?:string;error?:string},status=200){
 const said=feedback&&{...(feedback.message?{message:clientText(feedback.message,locale)}:{}),...(feedback.error?{error:clientText(feedback.error,locale)}:{})}
 return inClientLocale(locale,()=>document(ui('Verify your email'),panel(ui('Private link'),
  ui('<p>This link is for the person it was emailed to. We send a code to that mailbox.</p>')+
  `<form method="post" action="${path}/action?name=code.request">${ui('<button>Send verification code</button></form>')}`+
  `<form method="post" action="${path}/action?name=code.verify">`+field(ui('Email verification code'),'code','','required autocomplete="one-time-code" inputmode="numeric"')+ui('<button>Verify email</button></form>')),{client:true,feedback:said,status}))
}
export function privateLinkUnavailable(locale:ClientLocale){
 return inClientLocale(locale,()=>document(ui('Link unavailable'),panel(ui('Private link'),ui('<p>This private link does not work or has expired. Contact the person who sent it.</p>')),{client:true,status:404}))
}
