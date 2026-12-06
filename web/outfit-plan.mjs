// Rigid instances batch once per active pass. Independently posed skins
// normally need one submission per actor and part. Supply measured pass costs.
export function planOutfits(groups, { margin = 0 } = {}) {
  if (!Number.isSafeInteger(margin) || margin < 0)
    throw RangeError("Invalid switch margin");
  const seen = new Set();
  let draws = 0;
  const choices = groups.map(
    ({ id, forward, shadow, rigid, packed, current }) => {
      if (typeof id !== "string" || !id || seen.has(id))
        throw Error("Expected distinct model IDs");
      seen.add(id);
      if (current !== undefined && !["rigid", "packed"].includes(current))
        throw Error("Invalid current variant");
      for (const n of [
        forward,
        shadow,
        rigid.forward,
        rigid.shadow,
        packed.forward,
        packed.shadow,
      ]) {
        if (!Number.isSafeInteger(n) || n < 0)
          throw RangeError("Invalid pass count");
      }
      const costs = {
        rigid: (forward ? rigid.forward : 0) + (shadow ? rigid.shadow : 0),
        packed: forward * packed.forward + shadow * packed.shadow,
      };
      if (!Object.values(costs).every(Number.isSafeInteger))
        throw RangeError("Draw count overflow");
      const best = costs.packed < costs.rigid ? "packed" : "rigid";
      const variant =
        current && costs[current] - costs[best] <= margin ? current : best;
      draws += costs[variant];
      if (!Number.isSafeInteger(draws)) throw RangeError("Draw count overflow");
      return { id, variant, costs, draws: costs[variant] };
    },
  );
  return { choices, draws };
}
