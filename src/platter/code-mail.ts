import branding from '#platter-branding'
import { clientLocales, clientText, type ClientLocale } from './locales'

// A client knows the firm, not the product it runs on. Setup's untouched application name is not a firm's name.
const named = branding.name.trim()
export const firm = named === 'Platter' ? '' : named

const headings: Record<ClientLocale, [plain: string, subject: string, sentence: string]> = {
 en: ['Your verification code', `Your ${firm} verification code`, `Your ${firm} verification code is `],
 es: ['Su código de verificación', `Su código de verificación de ${firm}`, `Su código de verificación de ${firm} es `],
 fr: ['Votre code de vérification', `Votre code de vérification ${firm}`, `Votre code de vérification ${firm} est `],
 de: ['Ihr Bestätigungscode', `Ihr Bestätigungscode von ${firm}`, `Ihr Bestätigungscode von ${firm} lautet `],
 pt: ['Seu código de verificação', `Seu código de verificação de ${firm}`, `Seu código de verificação de ${firm} é `],
}
const codeSubject = (locale: ClientLocale) => headings[locale][firm ? 1 : 0]

/** Every subject a code mail can be waiting under, including the one used up to 0.1.29, so a used code is cleared. */
export const codeSubjects = [...clientLocales.map(codeSubject),
 'Your Platter verification code', 'Su código de verificación de Platter', 'Votre code de vérification Platter', 'Ihr Platter-Bestätigungscode', 'Seu código de verificação do Platter']

export const codeMail = (code: string, title: string, locale: ClientLocale = 'en'): [string, string] => [codeSubject(locale),
 clientText('Your verification code is ', locale) + code + clientText('. It expires in 10 minutes.', locale) + '\n' + clientText('Proposal: ', locale) + title]

export const codeText = (code: string, locale: ClientLocale) => (firm ? headings[locale][2] : clientText('Your verification code is ', locale)) + code
 + clientText('. It expires in 10 minutes. Reply STOP to stop. HELP for help.', locale)
