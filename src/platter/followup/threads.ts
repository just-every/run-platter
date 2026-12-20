import { waitingThreadSql, type QuestionAnswer, type QuestionThread } from '../questions'

type Question = Pick<QuestionThread, 'id' | 'revision' | 'section' | 'block_id' | 'block_title' | 'text' | 'created_at'>
type Answer = Pick<QuestionAnswer, 'id' | 'question_id' | 'text' | 'created_at' | 'acknowledged_at'>

// Only used for one scoped proposal in the queue snapshot. Do not load
// identities, reply capabilities, draft evidence or decided discussions.
export function threadStatements(db: D1Database, where: { sql: string; values: unknown[] }) {
 const from = `FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id`
 const filter = `WHERE ${where.sql} AND ${waitingThreadSql}`
 return [
  db.prepare(`SELECT q.id,q.revision,q.section,q.block_id,q.block_title,q.text,q.created_at
   ${from} ${filter} ORDER BY q.created_at,q.id`).bind(...where.values),
  db.prepare(`SELECT r.id,r.question_id,r.text,r.created_at,r.acknowledged_at
   ${from} JOIN p_question_answers r ON r.question_id=q.id
   ${filter} ORDER BY r.created_at,r.id`).bind(...where.values),
 ]
}

export function waitingThreads(questions: D1Result, answers: D1Result) {
 const grouped = new Map<string, Omit<Answer, 'question_id'>[]>()
 for (const { question_id, ...answer } of answers.results as Answer[]) {
  const rows = grouped.get(question_id) ?? []
  rows.push(answer)
  grouped.set(question_id, rows)
 }
 return (questions.results as Question[]).map(question => {
  const replies = grouped.get(question.id) ?? []
  return { ...question, status: replies.length ? 'answered' : 'open', answers: replies }
 })
}
