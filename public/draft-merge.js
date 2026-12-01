// Compare JSON documents independently of property order.
export function same(left, right) {
 if (left === right) return true;
 if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
 const keys = Object.keys(left);
 return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

// A bounded shortest edit script keeps separate edits in a long field separate.
// Offsets match the UTF-16 indices used by native text controls.
function edits(before, after) {
 if (before === after) return [];
 let start = 0, end = before.length, afterEnd = after.length;
 while (start < end && start < afterEnd && before[start] === after[start]) start++;
 while (end > start && afterEnd > start && before[end - 1] === after[afterEnd - 1]) { end--; afterEnd--; }
 const a = before.slice(start, end), b = after.slice(start, afterEnd);
 if (!a || !b) return [{ start, end, text: b }];

 const trace = [];
 let frontier = new Map([[1, 0]]);
 const down = (row, diagonal) => (row.get(diagonal - 1) ?? -1) < (row.get(diagonal + 1) ?? -1);
 for (let distance = 0; distance <= 128; distance++) {
  trace.push(frontier);
  const next = new Map();
  for (let k = -distance; k <= distance; k += 2) {
   let x = k === -distance || (k !== distance && down(frontier, k)) ? frontier.get(k + 1) : frontier.get(k - 1) + 1;
   let y = x - k;
   while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; }
   next.set(k, x);
   if (x < a.length || y < b.length) continue;
   const steps = [];
   for (let d = distance; d > 0; d--) {
    const diagonal = x - y, row = trace[d];
    const insertion = diagonal === -d || (diagonal !== d && down(row, diagonal));
    const prevX = row.get(diagonal + (insertion ? 1 : -1));
    const prevY = prevX - diagonal - (insertion ? 1 : -1);
    steps.push(insertion ? { start: start + prevX, end: start + prevX, text: b[prevY] } : { start: start + prevX, end: start + prevX + 1, text: '' });
    x = prevX;
    y = prevY;
   }
   const changes = [];
   for (const step of steps.reverse()) {
    const previous = changes.at(-1);
    if (previous?.end === step.start) { previous.end = step.end; previous.text += step.text; }
    else changes.push(step);
   }
   return changes;
  }
  frontier = next;
 }
 return [{ start, end, text: b }];
}

export function mapOffset(before, after, offset) {
 let shift = 0;
 for (const change of edits(before, after)) {
  if (offset < change.start) break;
  if (offset <= change.end) return change.start + shift + change.text.length;
  shift += change.text.length - (change.end - change.start);
 }
 return offset + shift;
}

function mergeText(base, local, remote) {
 const remoteEdits = edits(base, remote);
 const changes = [...remoteEdits, ...edits(base, local).filter(change => !remoteEdits.some(edit => same(edit, change)))];
 changes.sort((a, b) => a.start - b.start);
 let text = '', copied = 0;
 for (const change of changes) {
  // Both insertions survive at a shared position, with the saved edit first.
  text += base.slice(copied, Math.max(copied, change.start)) + change.text;
  copied = Math.max(copied, change.end);
 }
 return text + base.slice(copied);
}

export const textFields = ['title', 'text', 'second'];

// Place missing IDs beside the nearest surviving neighbor from their source order.
export function withMissingBlocks(order, source, valid) {
 const ids = order.filter(id => valid.has(id));
 for (const [index, id] of source.entries()) {
  if (!valid.has(id) || ids.includes(id)) continue;
  const after = source.slice(index + 1).find(next => ids.includes(next));
  ids.splice(after === undefined ? ids.length : ids.indexOf(after), 0, id);
 }
 return ids;
}

export function mergeDraft(base, local, remote, focusedBlock) {
 const conflicts = new Map();
 const mergeFields = (before, mine, theirs, block) => {
  const result = { ...theirs };
  for (const key of new Set([...Object.keys(before), ...Object.keys(mine)])) {
   if (key === 'blocks' || same(before[key], mine[key]) || same(mine[key], theirs[key])) continue;
   if (same(before[key], theirs[key])) {
    if (Object.hasOwn(mine, key)) result[key] = mine[key];
    else delete result[key];
   } else if (block && textFields.includes(key) && [before[key], mine[key], theirs[key]].every(value => typeof value === 'string')) {
    result[key] = mergeText(before[key], mine[key], theirs[key]);
   } else {
    conflicts.set((block?.id ?? 'document') + ':' + key, {
     kind: 'field', block, key, value: mine[key],
    });
   }
  }
  return result;
 };
 const [baseBlocks, localBlocks, remoteBlocks] = [base, local, remote].map(doc => new Map(doc.blocks.map(block => [block.id, block])));
 const localOrder = [...localBlocks.keys()], remoteOrder = [...remoteBlocks.keys()];
 const baseOrder = [...baseBlocks.keys()];
 const moved = (id, order) => {
  const before = baseOrder.indexOf(id), after = order.indexOf(id);
  return order.some((other, index) => baseBlocks.has(other) && (baseOrder.indexOf(other) < before) !== (index < after));
 };
 const blocks = new Map(remoteBlocks);
 for (const [id, mine] of localBlocks) {
  const before = baseBlocks.get(id), theirs = remoteBlocks.get(id);
  if (!before) {
   if (!theirs) blocks.set(id, mine);
  } else if (theirs) blocks.set(id, mergeFields(before, mine, theirs, mine));
  else if (!same(before, mine) || focusedBlock === id || moved(id, localOrder)) conflicts.set('restore:' + id, { kind: 'restore', block: mine, order: localOrder });
 }
 for (const [id, before] of baseBlocks) {
  if (localBlocks.has(id) || !remoteBlocks.has(id)) continue;
  if (same(before, remoteBlocks.get(id)) && !moved(id, remoteOrder)) blocks.delete(id);
  else conflicts.set('delete:' + id, { kind: 'delete', block: remoteBlocks.get(id) });
 }
 const common = baseOrder.filter(id => localBlocks.has(id) && remoteBlocks.has(id));
 const shared = new Set(common);
 const localShared = localOrder.filter(id => shared.has(id)), remoteShared = remoteOrder.filter(id => shared.has(id));
 const localMoved = !same(common, localShared), remoteMoved = !same(common, remoteShared);
 if (localMoved && remoteMoved && !same(localShared, remoteShared)) conflicts.set('order', { kind: 'order', order: localOrder });
 const order = localMoved && !remoteMoved ? withMissingBlocks(localOrder, remoteOrder, blocks) : withMissingBlocks(remoteOrder, localOrder, blocks);
 return {
  document: { ...mergeFields(base, local, remote), blocks: order.map(id => blocks.get(id)) },
  conflicts,
 };
}
