// Copies a file from `wrangler d1 export` into one that `wrangler d1 execute --file` can load.
// D1 takes at most 100,000 bytes in one statement, while the export writes each record as one
// statement, however large. A longer record is written as several short statements here: its long
// values arrive in pieces, and one insert joins them, so no trigger or check sees half a record.
// The export also writes records before a table they point to, so all tables come first here.
import { createReadStream, realpathSync } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Pieces are smaller than they must be: wrangler reads short values much faster when it loads a file locally.
const statementLimit = 100_000, pieceSize = 20_000
const pieces = '"platter_load_pieces"', check = '"platter_load_check"'
const quote = 0x27, semicolon = 0x3b, insert = Buffer.from('INSERT INTO '), create = Buffer.from('CREATE TABLE ')
const starts = (line, word) => line.subarray(0, word.length).equals(word)
const quotes = bytes => { let count = 0; for (let at = bytes.indexOf(quote); at >= 0; at = bytes.indexOf(quote, at + 1)) count++; return count }

/** False while a CREATE TABLE goes on in the next line. */
function closed(sql) {
 const outside = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[^]*?\*\//g, '')
 return outside.endsWith(';') && outside.split('(').length === outside.split(')').length
}

/** The lines of the export. A record whose text holds line breaks stays in one piece, and so does a table. */
async function* records(path) {
 let rest = [], open = false, ended = false
 const whole = () => { const line = Buffer.concat(rest); rest = []; if (line.length) ended = line.at(-1) === semicolon; return line }
 for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
  let from = 0
  for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
   rest.push(chunk.subarray(from, at)); from = at + 1
   const line = whole()
   open = starts(line, insert) ? quotes(line) % 2 === 1 : starts(line, create) && !closed(line.toString('utf8'))
   if (open) rest.push(line, Buffer.from('\n')); else yield line
  }
  if (from < chunk.length) rest.push(Buffer.from(chunk.subarray(from)))
 }
 const last = whole()
 if (open || !ended) throw new Error('The file is cut off. Export the database again.')
 if (last.length) yield last
}

/** Where the text and blob values of one insert stand, quotes included. */
function literals(sql) {
 const found = []
 for (let at = 0; at < sql.length; at++) {
  const mark = sql[at]
  if (mark !== quote && mark !== 0x22) continue
  let end = at + 1
  while (end < sql.length && (sql[end] !== mark || sql[end + 1] === mark)) end += sql[end] === mark ? 2 : 1
  const blob = mark === quote && (sql[at - 1] | 0x20) === 0x78
  if (mark === quote) found.push({ from: blob ? at - 1 : at, to: end + 1, inside: sql.subarray(at + 1, end), blob })
  at = end
 }
 return found
}

/** Cuts a value between bytes of a blob, or between characters and never inside a doubled quote. */
function cut({ inside, blob }) {
 const parts = []
 for (let from = 0; from < inside.length;) {
  let to = Math.min(from + pieceSize, inside.length)
  if (to < inside.length && !blob) {
   while ((inside[to] & 0xc0) === 0x80) to--
   let run = 0
   while (inside[to - 1 - run] === quote && to - run > from) run++
   if (run % 2) to--
  }
  parts.push(inside.subarray(from, to)); from = to
 }
 return parts
}

// Joined as a tree, because D1 also bounds how deep one expression may nest.
const joined = ids => ids.length === 1 ? `(SELECT piece FROM ${pieces} WHERE id=${ids[0]})`
 : `(${joined(ids.slice(0, ids.length >> 1))}||${joined(ids.slice(ids.length >> 1))})`

/** The short statements that store the same record as one that is too long. */
function shortened(sql) {
 if (!starts(sql, insert)) throw new Error('A statement that is not a record is longer than D1 takes: ' + sql.subarray(0, 60).toString('utf8'))
 const statements = [], replaced = []
 let length = sql.length, id = 0
 for (const value of literals(sql).sort((a, b) => b.inside.length - a.inside.length)) {
  if (length <= statementLimit) break
  const ids = cut(value).map(part => {
   statements.push(Buffer.concat([Buffer.from(`INSERT INTO ${pieces} VALUES(${++id},${value.blob ? 'X' : ''}'`), part, Buffer.from("');")]))
   return id
  })
  if (!ids.length) break
  const text = Buffer.from(value.blob ? `CAST(${joined(ids)} AS BLOB)` : joined(ids))
  length += text.length - (value.to - value.from)
  replaced.push({ ...value, text })
 }
 if (length > statementLimit) throw new Error('A record stays longer than D1 takes: ' + sql.subarray(0, 60).toString('utf8'))
 const out = []
 let from = 0
 for (const { from: start, to, text } of replaced.sort((a, b) => a.from - b.from)) { out.push(sql.subarray(from, start), text); from = to }
 out.push(sql.subarray(from))
 return [...statements, Buffer.concat(out), Buffer.from(`DELETE FROM ${pieces};`)]
}

const tableName = line => /^CREATE TABLE (?:IF NOT EXISTS )?("(?:[^"]|"")+"|'(?:[^']|'')+'|\[[^\]]+\]|`[^`]+`|\w+)/i.exec(line.subarray(0, 300).toString('utf8'))?.[1]

// The file goes into an empty database, or into one that `rer deploy` has just made: the empty tables
// there give way. One that holds clients or offers, or belongs to a newer version, refuses the whole file.
function opening(tables, migrations) {
 const known = `(${migrations.join(',') || "''"})`
 return [
  ...['p_clients', 'p_proposals'].map(name => `CREATE TABLE IF NOT EXISTS ${name}(id TEXT);`),
  'CREATE TABLE IF NOT EXISTS d1_migrations(name TEXT);',
  `CREATE TABLE ${check}(empty INTEGER CONSTRAINT "this database already holds clients or offers" CHECK(empty),known INTEGER CONSTRAINT "this database belongs to a newer version than the backup" CHECK(known));`,
  `INSERT INTO ${check} VALUES(NOT EXISTS(SELECT 1 FROM p_clients) AND NOT EXISTS(SELECT 1 FROM p_proposals),NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name NOT IN ${known}));`,
  `DROP TABLE ${check};`,
  ...[...tables].reverse().map(name => `DROP TABLE IF EXISTS ${name};`),
  `CREATE TABLE ${pieces}(id INTEGER PRIMARY KEY,piece);`,
 ]
}

export async function loadableBackup(input, output) {
 const tables = [], created = [], migrations = []
 for await (const line of records(input)) {
  const name = tableName(line)
  if (name) { tables.push(name); created.push(line) }
  else if (line.subarray(0, 28).toString('latin1') === 'INSERT INTO "d1_migrations" ') migrations.push(/'(?:[^']|'')+\.sql'/.exec(line.toString('utf8'))?.[0])
 }
 if (!tables.some(name => /^["'[`]?p_proposals\b/.test(name))) throw new Error('This is not an export of a Platter database made with wrangler d1 export.')
 const file = await open(output, 'wx', 0o600)
 let long = 0
 try {
  const write = async (...lines) => { for (const line of lines) await file.write(Buffer.concat([Buffer.from(line), Buffer.from('\n')])) }
  let first = true
  for await (const line of records(input)) {
   if (line.length > statementLimit) { long++; await write(...shortened(line)) } else if (!tableName(line)) await write(line)
   // Every table first: the export writes some records before the table they point to, which D1 refuses.
   if (first) { first = false; await write(...opening(tables, migrations.filter(Boolean)), ...created) }
  }
  await write(`DROP TABLE ${pieces};`)
 } catch (error) { await file.close(); await rm(output, { force: true }); throw error }
 await file.close()
 return { shortened: long }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
 const [input, output, ...more] = process.argv.slice(2)
 if (!input || !output || more.length) { console.error('Usage: rer run loadable-backup EXPORT.sql NEW.sql'); process.exitCode = 2 }
 else try {
  const { shortened } = await loadableBackup(input, output)
  console.log(`Wrote ${output} with every record of the export. Written in pieces because they were too long for one statement: ${shortened}. Keep the original too.`)
 } catch (error) {
  console.error(error.code === 'EEXIST' ? `${output} exists. Choose a new file name.` : error.message)
  process.exitCode = 1
 }
}
