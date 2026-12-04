import type { AgentArtifactMap } from '../../base/modules/agent-door/index.ts'

// Platter erases unused client records and engagement details. The read tools
// take no client identifiers and return only retained proposal and template
// summaries. Neither tool reads client records or engagement details.
export const clientAgentArtifacts: AgentArtifactMap = {
  artifacts: [
    { table: 'agent_door_state', columns: ['id', 'envelope', 'local_document', 'local_revision', 'local_paused', 'decision_lock', 'decision_until'], unrelated: 'Installation policy and admission leases.' },
    { table: 'agent_door_agents', columns: ['id', 'name', 'specialist', 'sponsor', 'sponsor_name', 'revoked', 'window', 'requests', 'tombstone'], unrelated: 'Agent identities and staff sponsors.' },
    { table: 'agent_door_audit', columns: ['sequence', 'id', 'at', 'agent', 'classes', 'row', 'evidence'], unrelated: 'Staff attribution and read decisions.' },
    { table: 'agent_door_calls', columns: ['agent', 'key', 'digest', 'decision_id', 'created_at', 'state', 'outcome', 'expires_at'], unrelated: 'Decision and replay bookkeeping.' },
    { table: 'agent_door_approvals', columns: ['id', 'state', 'saved', 'approvals', 'result', 'version'], unrelated: 'Staff authorizations and retained proposal or template summaries.' },
    { table: 'agent_door_reviews', columns: ['id', 'state', 'saved', 'marked_by', 'marked_at'], unrelated: 'Staff review of audit decisions.' },
    { table: 'agent_door_events', columns: ['sequence', 'id', 'uri', 'event'], unrelated: 'Agent lifecycle, policy and audit events.' },
    { table: 'agent_door_usage', columns: ['decision_id', 'at', 'seed', 'specialist', 'agent', 'classes'], unrelated: 'Agent policy usage measures.' },
    { table: 'agent_door_relay', columns: ['sequence', 'decision_id', 'business'], unrelated: 'Decision IDs and the installation Business ID.' },
    { table: 'agent_door_retired_refs', columns: ['digest', 'marker'], unrelated: 'Policy subject suppression digests.' },
    { table: 'agent_door_replay_aliases', columns: ['agent', 'alias', 'call_id', 'tombstone'], unrelated: 'Private replay hashes and decisions.' },
  ],
}
