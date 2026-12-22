import { registerHooks } from 'node:module'

// The door in src/modules/agent-door is newer than the conformance checks inside the pinned `rer`. Those expect a held or
// refused call to tell the agent its classified facts, which this door shows only to the person deciding. Run the checks
// that came with the door instead, on the same built Worker, host and fixtures. Remove this once the pinned `rer` has them.
const pinned = /\/@runeditrun\/rer\/modules\/agent-door\/(conformance\/(?:index|surface|fixtures)\.mjs)$/
registerHooks({
 resolve(specifier, context, next) {
  const found = next(specifier, context), [, own] = pinned.exec(found.url) ?? []
  return own ? { ...found, url: new URL('../src/modules/agent-door/' + own, import.meta.url).href } : found
 },
})
