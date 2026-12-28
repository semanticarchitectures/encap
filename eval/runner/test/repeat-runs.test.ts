import { describe, expect, it } from "vitest";
import { PHASE_2_PASS_RULE, tallyRepeatRuns, type CompletedRun } from "../src/repeat-runs.js";
import type { GateResult } from "../src/types.js";

/** Builds one run; each entry is [asGoodAsSource, cites] for q1, q2, ... */
function run(verdicts: [boolean, boolean][], strictProvenanceValid = true, fixtureId = "fx"): CompletedRun {
  const results = verdicts.map(([asGoodAsSource, cites], i) => ({
    question: { id: `q${i + 1}`, question: `Q${i + 1}?`, expectedAnswerNotes: "n" },
    sourceAnswer: "s",
    bundleAnswer: "b",
    verdict: { asGoodAsSource, cites, reasoning: "r" },
    pass: asGoodAsSource && cites,
  }));
  const gate: GateResult = { fixtureId, results, passed: results.every((r) => r.pass), compressionRatio: 0.2 };
  return { gate, strictProvenanceValid };
}

const ALL_PASS: [boolean, boolean][] = [
  [true, true],
  [true, true],
];
const Q2_MISSES: [boolean, boolean][] = [
  [true, true],
  [false, true],
];

describe("tallyRepeatRuns (Phase 2 pass rule: 5 runs, 4 of 5 per question, cites every run)", () => {
  it("uses 5 runs and 4 passes as the default rule", () => {
    expect(PHASE_2_PASS_RULE).toEqual({ runs: 5, minPassesPerQuestion: 4 });
  });

  it("passes when every question passes in all five runs", () => {
    const t = tallyRepeatRuns([run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(true);
    expect(t.reasons).toEqual([]);
    expect(t.questions.map((q) => q.passes)).toEqual([5, 5]);
  });

  it("passes when a question misses its content in one run of five but still cites", () => {
    const t = tallyRepeatRuns([run(Q2_MISSES), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(true);
    expect(t.questions[1]).toMatchObject({ questionId: "q2", passes: 4, citedRuns: 5, meetsRule: true });
  });

  it("fails when a question misses in two runs of five", () => {
    const t = tallyRepeatRuns([run(Q2_MISSES), run(Q2_MISSES), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(false);
    expect(t.reasons).toEqual(["q2: passed 3 of 5 runs, needs 4"]);
  });

  it("fails when an answer goes uncited in a single run, even with 4 of 5 passes", () => {
    const uncited: [boolean, boolean][] = [
      [true, true],
      [true, false],
    ];
    const t = tallyRepeatRuns([run(uncited), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(false);
    expect(t.reasons).toEqual(["q2: answer did not cite in 1 run(s)"]);
  });

  it("fails when any run's bundle failed strict provenance", () => {
    const t = tallyRepeatRuns([run(ALL_PASS, false), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(false);
    expect(t.provenanceFailures).toBe(1);
  });

  it("does not pass with fewer runs than the rule requires", () => {
    const t = tallyRepeatRuns([run(ALL_PASS), run(ALL_PASS), run(ALL_PASS), run(ALL_PASS)]);
    expect(t.passed).toBe(false);
    expect(t.reasons[0]).toBe("only 4 of 5 required runs completed");
  });

  it("refuses to tally runs from different fixtures or question sets", () => {
    expect(() => tallyRepeatRuns([run(ALL_PASS), run(ALL_PASS, true, "other")])).toThrow(/mix fixtures/);
    expect(() => tallyRepeatRuns([run(ALL_PASS), run([[true, true]])])).toThrow(/different question sets/);
  });

  it("refuses a rule that asks for more passes than runs", () => {
    expect(() => tallyRepeatRuns([run(ALL_PASS)], { runs: 3, minPassesPerQuestion: 4 })).toThrow();
  });
});
