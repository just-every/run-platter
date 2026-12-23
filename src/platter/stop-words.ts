// People rarely answer with one bare word. These are the words that may stand around a stop without changing what it says.
const around = new Set(('PLEASE PLS ALL ME US NOW IT TEXT TEXTS TEXTING MESSAGE MESSAGES MESSAGING MAIL MAILS MAILING EMAIL EMAILS EMAILING REMINDER REMINDERS '
 + 'SENDING WRITING CONTACTING THESE THIS THE YOUR FROM TO ANY MORE ANYMORE AGAIN EVER THANK THANKS YOU AND').split(' '))
const stops = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'OPTOUT'])

/** True when a message says nothing but stop, in whatever spelling. "Stop by tomorrow" says something else, so it is left to a person. */
export function saysStop(message: string) {
 const words = message.toUpperCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\bOPT (?:ME )?OUT\b/g, 'OPTOUT').replace(/\bDO ?NO?T (?:TEXT|MESSAGE|EMAIL|MAIL|CONTACT|WRITE)\b/g, 'STOP').trim().split(' ')
 return words.some(word => stops.has(word)) && words.every(word => stops.has(word) || around.has(word))
}
