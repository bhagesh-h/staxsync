/**
 * Three-way merge for synced files. `base` is the copy both sides last agreed on (kept by the
 * sync engine), `local` is this device, `remote` is what another device committed.
 *
 * - A side that didn't change something takes the other side's change.
 * - Records (annotations, tags) are matched by id, so concurrent additions both survive and a
 *   deletion on one side applies unless the other side edited that record.
 * - Sets (a paper's tags) merge additions and removals from both sides.
 * - A true conflict (both sides changed the same field) keeps the remote value: the other device
 *   committed first, and every device resolves the same way, so all of them converge.
 * - Without a base (first sync of a device), everything is combined; nothing is deleted.
 */

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Merge of a set: remote, plus what local added, minus what local removed. Keeps order. */
export function mergeSet<T>(base: readonly T[] | undefined, local: readonly T[], remote: readonly T[]): T[] {
  const b = base ?? [];
  const added = local.filter((x) => !b.includes(x));
  const removed = b.filter((x) => !local.includes(x));
  const out = remote.filter((x) => !removed.includes(x));
  for (const x of added) if (!out.includes(x)) out.push(x);
  return out;
}

/** Field-by-field merge of a flat object. `sets` names fields that merge as sets. */
export function mergeObject<T extends Record<string, unknown>>(base: T | undefined, local: T, remote: T, sets: readonly string[] = []): T {
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(remote), ...Object.keys(local), ...Object.keys(base ?? {})]);
  for (const key of keys) {
    const b = base?.[key];
    const l = local[key];
    const r = remote[key];
    let v: unknown;
    if (sets.includes(key) && Array.isArray(l) && Array.isArray(r)) v = mergeSet(Array.isArray(b) ? b : undefined, l, r);
    else if (same(l, r)) v = r;
    else if (base && same(l, b)) v = r;
    else if (base && same(r, b)) v = l;
    else v = r === undefined ? l : r;
    if (v !== undefined) out[key] = v;
  }
  return out as T;
}

interface WithId {
  id: string;
}

/**
 * Merge two lists of records by id. `pick` resolves a record both sides changed
 * (default: remote). Order: remote's, then records only local has.
 */
export function mergeRecords<T extends WithId>(base: readonly T[] | undefined, local: readonly T[], remote: readonly T[], pick: (local: T, remote: T) => T = (_l, r) => r): T[] {
  const byId = (list: readonly T[] | undefined) => new Map((list ?? []).map((x) => [x.id, x]));
  const B = byId(base);
  const L = byId(local);
  const R = byId(remote);
  const ids = [...R.keys(), ...[...L.keys()].filter((id) => !R.has(id))];
  const out: T[] = [];
  for (const id of ids) {
    const b = B.get(id);
    const l = L.get(id);
    const r = R.get(id);
    if (l && r) {
      if (same(l, r) || (b && same(l, b))) out.push(r);
      else if (b && same(r, b)) out.push(l);
      else out.push(pick(l, r));
    } else if (r) {
      // Local deleted it (it was in base) unless remote changed it since.
      if (!b || !same(r, b)) out.push(r);
    } else if (l) {
      // Remote deleted it unless local changed it since.
      if (!b || !same(l, b)) out.push(l);
    }
  }
  return out;
}

/** Later `updatedAt` wins; ties go to remote. */
export function newerRecord<T extends { updatedAt?: string }>(local: T, remote: T): T {
  return (local.updatedAt ?? "") > (remote.updatedAt ?? "") ? local : remote;
}

/**
 * Plain text (paper notes). If both sides changed it, both versions are kept, remote first,
 * so nothing typed on either device is lost.
 */
export function mergeText(base: string | undefined, local: string, remote: string): string {
  if (local === remote || local === base) return remote;
  if (remote === base) return local;
  if (remote.includes(local)) return remote;
  if (local.includes(remote)) return local;
  return `${remote.trimEnd()}\n\n---\n\n${local.trimStart()}`;
}
