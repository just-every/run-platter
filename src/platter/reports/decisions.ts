// Rank each proposal's newest decision revision first. At the same revision,
// an agreement has precedence over the current and then the legacy outcome row.
export const rankedDecisions = `WITH decisions AS (
 SELECT proposal_id,revision,'signed' AS basis,accepted_at AS decided_at,0 AS priority FROM p_acceptances
 UNION ALL SELECT proposal_id,revision,CASE kind WHEN 'won' THEN 'recorded-won' ELSE kind END,occurred_at,1 FROM p_outcome_records
 UNION ALL SELECT proposal_id,revision,kind,occurred_at,2 FROM p_outcomes
), ranked AS (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY proposal_id ORDER BY revision DESC,priority,decided_at DESC) AS n FROM decisions
)`
