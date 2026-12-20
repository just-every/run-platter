// Keep the recorded Base generator intact and add Platter's public tool map.
import '../src/base/contract-docs.mjs'

const command = process.argv[2]
if (!process.exitCode && ['write', 'check'].includes(command)) {
 const { generateAgentSurface } = await import('./agent-surface.mjs')
 generateAgentSurface(command)
}
