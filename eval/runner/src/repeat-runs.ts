import type { GateResult } from "./types.js";

/**
 * The Phase 2 pass rule, decided by Kevin on 2026-12-27: a single run of an
 * LLM-judged gate is partly luck (the September single-file gate scored 7 of
 * 7, then 6 of 7 on a rerun), so the gate is judged over repeated runs.
 *
 * A fixture passes only if, across `runs` fresh end-to-end runs (new
 * synthesis each run, not a re-judging of one bundle):
 * - every question passes (asGoodAsSource && cites) in at least
 *   `minPassesPerQuestion` of them;
 * - every bundle answer cites, in every run (citation is never "mostly");
 * - every run's synthesized bundle passed strict provenance (AGENTS.md
 *   Section 4: a bundle that fails strict provenance is a failing test).
 * Fewer completed runs than `runs` is not a pass.
 */
export interface RepeatRunRule {
  runs: number;
  minPassesPerQuestion: number;
}

export const PHASE_2_PASS_RULE: RepeatRunRule = { runs: 5, minPassesPerQuestion: 4 };

/** One completed end-to-end run: the gate result plus whether that run's bundle passed strict provenance. */
export interface CompletedRun {
  gate: GateResult;
  strictProvenanceValid: boolean;
}

export interface QuestionTally {
  questionId: string;
  passes: number;
  citedRuns: number;
  runs: number;
  /** passes >= rule.minPassesPerQuestion && citedRuns === runs */
  meetsRule: boolean;
}

export interface RepeatRunTally {
  fixtureId: string;
  rule: RepeatRunRule;
  completedRuns: number;
  questions: QuestionTally[];
  provenanceFailures: number;
  /** Reported, not gating: mean of each run's compression ratio. */
  meanCompressionRatio: number;
  passed: boolean;
  /** Plain-language reasons the fixture did not pass; empty when it passed. */
  reasons: string[];
}

export function tallyRepeatRuns(completed: CompletedRun[], rule: RepeatRunRule = PHASE_2_PASS_RULE): RepeatRunTally {
  if (rule.minPassesPerQuestion > rule.runs) {
    throw new Error(`rule asks for ${rule.minPassesPerQuestion} passes out of only ${rule.runs} runs`);
  }
  if (completed.length === 0) throw new Error("no completed runs to tally");

  const fixtureId = completed[0]!.gate.fixtureId;
  const questionIds = completed[0]!.gate.results.map((r) => r.question.id);
  for (const run of completed) {
    if (run.gate.fixtureId !== fixtureId) {
      throw new Error(`runs mix fixtures: "${fixtureId}" and "${run.gate.fixtureId}"`);
    }
    const ids = run.gate.results.map((r) => r.question.id);
    if (ids.length !== questionIds.length || ids.some((id, i) => id !== questionIds[i])) {
      throw new Error("runs used different question sets; tally only runs of the same question set");
    }
  }

  const questions: QuestionTally[] = questionIds.map((questionId, i) => {
    const passes = completed.filter((run) => run.gate.results[i]!.pass).length;
    const citedRuns = completed.filter((run) => run.gate.results[i]!.verdict.cites).length;
    return {
      questionId,
      passes,
      citedRuns,
      runs: completed.length,
      meetsRule: passes >= rule.minPassesPerQuestion && citedRuns === completed.length,
    };
  });

  const provenanceFailures = completed.filter((run) => !run.strictProvenanceValid).length;
  const reasons: string[] = [];
  if (completed.length < rule.runs) {
    reasons.push(`only ${completed.length} of ${rule.runs} required runs completed`);
  }
  if (provenanceFailures > 0) {
    reasons.push(`${provenanceFailures} run(s) produced a bundle that failed strict provenance`);
  }
  for (const q of questions) {
    if (q.passes < rule.minPassesPerQuestion) {
      reasons.push(`${q.questionId}: passed ${q.passes} of ${q.runs} runs, needs ${rule.minPassesPerQuestion}`);
    }
    if (q.citedRuns < q.runs) {
      reasons.push(`${q.questionId}: answer did not cite in ${q.runs - q.citedRuns} run(s)`);
    }
  }

  const meanCompressionRatio =
    completed.reduce((sum, run) => sum + run.gate.compressionRatio, 0) / completed.length;

  return {
    fixtureId,
    rule,
    completedRuns: completed.length,
    questions,
    provenanceFailures,
    meanCompressionRatio,
    passed: reasons.length === 0,
    reasons,
  };
}
