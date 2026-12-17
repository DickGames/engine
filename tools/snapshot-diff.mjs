// Pure id-map diff helpers for host-supplied snapshots. No IO.

/** Locale-stable sort for string ids (numeric-aware). */
export function sortedIds(ids) {
  return [...ids].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

/** Ids present only in before → removed; only in after → added. */
export function idDiff(before, after) {
  const removed = [];
  const added = [];
  for (const id of before.keys()) if (!after.has(id)) removed.push(id);
  for (const id of after.keys()) if (!before.has(id)) added.push(id);
  return { removed: sortedIds(removed), added: sortedIds(added) };
}

/** Entry ids whose owner is absent from ownerSet. */
export function orphanedIds(entries, ownerSet) {
  const ids = [];
  for (const row of entries.values()) {
    if (!ownerSet.has(row.owner)) ids.push(row.id);
  }
  return sortedIds(ids);
}

/** Ownership changes for ids present in both maps. */
export function transfers(before, after) {
  const out = [];
  for (const [id, next] of after) {
    const prev = before.get(id);
    if (prev && prev.owner !== next.owner)
      out.push({ id, from: prev.owner, to: next.owner });
  }
  out.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  return out;
}
