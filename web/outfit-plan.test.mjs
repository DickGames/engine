import test from "node:test";
import assert from "node:assert/strict";
import { planOutfits } from "./outfit-plan.mjs";
const group = {
  id: "a",
  forward: 40,
  shadow: 10,
  rigid: { forward: 24, shadow: 24 },
  packed: { forward: 1, shadow: 1 },
};
test("selects per repeated model and accounts for shadow-only participants", () => {
  const r = planOutfits([group, { ...group, id: "b", forward: 0, shadow: 2 }]);
  assert.deepEqual(
    r.choices.map((c) => c.variant),
    ["rigid", "packed"],
  );
  assert.equal(r.draws, 50);
});
test("ties prefer the installed variant and the margin limits churn", () => {
  const a = { ...group, current: "packed" };
  assert.equal(planOutfits([a], { margin: 2 }).draws, 50);
  assert.equal(planOutfits([a], { margin: 1 }).draws, 48);
  assert.equal(
    planOutfits([{ ...a, forward: 38 }]).choices[0].variant,
    "packed",
  );
  assert.equal(planOutfits([{ ...group, forward: 0, shadow: 0 }]).draws, 0);
});
test("invalid measurements cannot become savings", () => {
  assert.throws(() => planOutfits([group, group]));
  assert.throws(() => planOutfits([{ ...group, shadow: undefined }]));
  assert.throws(() => planOutfits([group], { margin: -1 }));
});
