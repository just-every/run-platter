const written = /:\/\/|www\.|mailto:|\/p\/[a-f0-9]{64}/i
// Mail programs make a link of a bare address too. With something after the slash any ending counts, otherwise a common one.
const host = String.raw`(?<![\p{L}\p{N}@._-])(?:[\p{L}\p{N}-]+\.)+`
const page = new RegExp(host + String.raw`\p{L}{2,}(?::\d+)?/[\p{L}\p{N}?#]`, 'iu')
const site = new RegExp(host + String.raw`(?:com|net|org|info|biz|io|co|app|dev|ai|xyz|shop|store|online|site|website|link|click|top|club|live|pro|eu|uk|us|ca|au|nz|ie|de|fr|nl|es|pl|se|ch)(?![\p{L}\p{N}-])`, 'giu')

/** True when an agent's words to a client would reach them with a link. A site the client named in \`asked\` may be named back. */
export const carriesLink = (words: string, asked = '') => written.test(words) || page.test(words)
 || (words.match(site) ?? []).some(name => !asked.toLowerCase().includes(name.toLowerCase()))
