// Only static product metadata. Never start a Worker or read an installation.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { agentRegistry } from '../src/platter/agent-registry.ts'
import { journey } from './agent-surface-journey.mjs'

const capabilityStatus = {
 tools: 'Local bearer tools only. Check tools/list for current names and input schemas.',
 policy: 'Native draft review only. Signed Business policy conformance is held.',
 pause: 'Business Pause unavailable. Native Stop permanently revokes local keys.',
 audit: 'Successful tool calls record local audit entries, including reads.',
 idempotency: 'No general replay guarantee. Keyed notes support recovery. Repeated pending review requests for the same grant and revision reuse one request.',
}

export function agentSurface() {
 const { seed, specialist, discoveryUri, authority, compatibilityTools, nonTools } = agentRegistry
 // Canonical job names and risk classes describe a wider target than this
 // endpoint. Even a held job can have a narrower callable operation.
 const tools = Object.entries(compatibilityTools).map(([name, metadata]) => {
  const { scope, requiredScopes = [scope], coreClauses, job, eventType, ...operation } = metadata
  return { name, scope: requiredScopes.join(' '), requiredScopes, ...operation, clauses: coreClauses }
 })
 return {
  schema: 'rer-agent-surface/1', seed, specialist,
  endpoint: '/api/platter/agent/mcp', method: 'POST', discoveryUri,
  scopeMatch: 'all', authority,
  capabilityBasis: 'Required Base duties. See capabilityStatus for local support and limitations.',
  capabilities: Object.keys(capabilityStatus), capabilityStatus,
  tools,
  notTools: nonTools.filter(item => item.coreClause).map(item => ({ clauses: [item.coreClause], reason: item.reasonCode })),
  resources: [],
  witness: { tool: 'search_proposals', args: { limit: 1 } },
  journeySetup: 'Synthetic records only. See docs/AGENT-ACCESS.md and tests/agent-surface.test.mjs. Resolve $from pointers in the JSON decoded from result.content[0].text.',
  journey,
 }
}

export function generateAgentSurface(command) {
 const path = 'agent-surface.json'
 const text = JSON.stringify(agentSurface(), null, 2) + '\n'
 if (existsSync(path) && readFileSync(path, 'utf8') === text) return
 if (command === 'write') {
  writeFileSync(path, text)
  console.log('Wrote ' + path)
 } else {
  console.error(path + ' is missing or stale. Run node scripts/contract-docs.mjs write.')
  process.exitCode = 1
 }
}
