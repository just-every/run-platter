import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

const id = n => String(n).padStart(26, '0')

export async function vectorFixture() {
 const token = randomBytes(32).toString('hex'), devKey = randomBytes(32).toString('hex')
 const teamId = id(1), leadOperatorId = id(2), projects = [], issues = []
 const state = { failIssue: null, writes: 0, checks: 0, errors: [] }
 const server = createServer(async (request, response) => {
  const reply = (status, value) => {
   response.writeHead(status, { 'content-type': 'application/json' })
   response.end(JSON.stringify(value))
  }
  try {
   if (request.headers.authorization !== 'Bearer ' + token || request.headers['x-rer-dev-key'] !== devKey)
    return reply(401, { error: 'unauthorized' })
   if (request.method === 'GET' && request.url === '/api/v1/metadata') {
    state.checks++
    return reply(200, {
     viewer: { id: leadOperatorId, role: 'owner' },
     teams: [{ id: teamId, archivedAt: null, canRead: true }],
    })
   }
   assert.equal(request.method, 'POST')
   const body = JSON.parse(await new Response(request).text())
   state.writes++
   if (request.url === '/api/v1/projects') {
    assert.deepEqual(Object.keys(body).filter(key => !['targetDate', 'startDate'].includes(key)).sort(), ['description', 'leadOperatorId', 'name'])
    assert.equal(body.leadOperatorId, leadOperatorId)
    const project = { ...body, id: id(100 + projects.length) }
    projects.push(project)
    return reply(201, project)
   }
   assert.equal(request.url, '/api/v1/issues')
   assert.deepEqual(Object.keys(body).filter(key => !['dueDate', 'startDate'].includes(key)).sort(), ['description', 'projectId', 'teamId', 'title'])
   assert.equal(body.teamId, teamId)
   assert.ok(projects.some(project => project.id === body.projectId))
   if (body.title === state.failIssue) return reply(503, { error: 'unavailable' })
   const issue = { ...body, id: id(200 + issues.length), identifier: 'DEL-' + (issues.length + 1) }
   issues.push(issue)
   return reply(201, issue)
  } catch (error) {
   state.errors.push(error)
   reply(500, { error: 'fixture_error' })
  }
 })
 server.listen(0, '127.0.0.1')
 await once(server, 'listening')
 const origin = 'http://127.0.0.1:' + server.address().port
 return {
  origin, connection: { provider: 'vector', origin, teamId, token, devKey, version: 0, consent: true },
  state, projects, issues,
  async outboundService(request) {
   assert.equal(new URL(request.url).origin, origin)
   const headers = new Headers(request.headers)
   for (const name of ['host', 'connection', 'content-length', 'transfer-encoding']) headers.delete(name)
   return fetch(request.url, {
    method: request.method, headers, redirect: 'manual',
    body: request.method === 'POST' ? await request.arrayBuffer() : undefined,
   })
  },
  close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
 }
}
