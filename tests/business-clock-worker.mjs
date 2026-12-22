// The built Worker under a clock the test can move forward, so days pass without waiting. Only time differs.
import built from '../dist/server/index.js'

const Real = Date
let ahead = 0
globalThis.Date = class extends Real {
 constructor(...args) { super(...(args.length ? args : [Real.now() + ahead])) }
 static now() { return Real.now() + ahead }
}

export default {
 ...built,
 async fetch(request, env, execution) {
  if (new URL(request.url).pathname !== '/__test/clock') return built.fetch(request, env, execution)
  ;({ ahead } = await request.json())
  return Response.json({ ahead })
 },
}
