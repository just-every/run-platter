// Index one request's ordered result without changing the fields returned to readers.
export function groupRows<T, K extends keyof T>(rows: T[], key: K) {
 const groups = new Map<T[K], T[]>()
 for (const row of rows) {
  const id = row[key], group = groups.get(id)
  if (group) group.push(row)
  else groups.set(id, [row])
 }
 return (id: T[K]) => groups.get(id) ?? []
}
