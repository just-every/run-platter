import surface from '../../../agent-surface.json'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../base/modules/agent-door/index.ts'
import { actorById } from '../credentials'
import { scope } from '../permissions'
import { starterTemplates } from '../starter-templates'
import { templateState } from '../templates'

const row = {
  type: 'object',
  properties: { id: { type: 'string' }, version: { type: 'integer' } },
  required: ['id', 'version'],
}
const proposalRow = {
  ...row,
  properties: { ...row.properties, title: { type: 'string' }, status: { type: 'string' }, revision: { type: 'integer' } },
  required: [...row.required, 'title', 'status', 'revision'],
  additionalProperties: false,
}
const templateRow = {
  ...row,
  properties: { ...row.properties, name: { type: 'string' } },
  required: [...row.required, 'name'],
  additionalProperties: false,
}

async function nativeReader(ctx: ToolContext) {
  const actor = await actorById(ctx.db, ctx.person.id)
  if (!actor) throw new ToolRefusal('sponsor_unavailable')
  return actor
}

const [proposals, templates] = surface.tools
export const tools: ToolDefinition[] = [
  {
    ...proposals,
    title: 'List proposals',
    classes: ['standard'],
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    outputSchema: { type: 'object', properties: { proposals: { type: 'array', items: proposalRow } }, required: ['proposals'] },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    untrusted: true,
    async run({ limit }, ctx) {
      const access = scope(await nativeReader(ctx), 'view')
      const result = await ctx.db.prepare(`SELECT p.id,p.title,p.status,p.revision,p.version FROM p_proposals p
        WHERE (${access.sql}) ORDER BY p.created_at DESC,p.id LIMIT ?`).bind(...access.values, limit ?? 50).all()
      return { result: { proposals: result.results } }
    },
  },
  {
    ...templates,
    title: 'List proposal templates',
    classes: ['standard'],
    inputSchema: { type: 'object', additionalProperties: false },
    outputSchema: { type: 'object', properties: { templates: { type: 'array', items: templateRow } }, required: ['templates'] },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    untrusted: true,
    async run(_args, ctx) {
      const available = [...starterTemplates(), ...await templateState(ctx.db, await nativeReader(ctx))]
      return { result: { templates: available.map(({ id, name, version }) => ({ id, name, version })) } }
    },
  },
]
