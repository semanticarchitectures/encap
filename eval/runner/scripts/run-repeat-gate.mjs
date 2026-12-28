#!/usr/bin/env node
// Runs the Phase 2 competency-question gate (docs/PLAN.md Section 5) several
// times end to end and tallies the runs against the repeat-run pass rule
// (src/repeat-runs.ts: 5 runs, each question passes in at least 4, every
// answer cites in every run, every bundle passes strict provenance).
//
// Each run is fresh: ingest, a NEW synthesis, then the gate. That is the
// point of the rule — it measures whether the agent reliably produces a
// bundle that answers as well as the source, not whether one lucky bundle
// does.
//
// Works for both Phase 2 cases:
// - single-file: <fixtureId> is a fixtures/doctrine/manifest.json id with a
//   matching question set (e.g. afdp-3-0-1-command-and-control);
// - multi-file: <fixtureId> is a key of MULTI_FILE_FIXTURES below with a
//   matching question set (e.g. afdp-3-0-1-and-3-36-excerpts).
//
// Makes real, billed Anthropic API calls (synthesis + per-question answering
// + judging, times the number of runs). Requires ANTHROPIC_API_KEY, the
// doctrine PDFs in fixtures/doctrine/ (hash-checked below), and docling
// (`just setup-docling`, then ENCAP_PDF_EXTRACTOR_CMD). Not part of
// `npm test`.
//
// Usage:
//   node scripts/run-repeat-gate.mjs <fixtureId> [--runs N]
//   node scripts/run-repeat-gate.mjs afdp-3-0-1-command-and-control
//   node scripts/run-repeat-gate.mjs afdp-3-0-1-and-3-36-excerpts --runs 5
//
// Writes every run's bundle and gate result, plus tally.json, to
// .gate-output/repeat/<fixtureId>/<timestamp>/ (gitignored).

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ingestDocument, validateStrictProvenance, writeConcept } from "@encap/okf-format";
import { multiFileUserMessage, synthesizeMultiFile, synthesizeSingleFile } from "@encap/synthesis-agent";
import { loadQuestionSet } from "../dist/question-set.js";
import { PHASE_2_PASS_RULE, tallyRepeatRuns } from "../dist/repeat-runs.js";
import { runCompetencyGate } from "../dist/run-gate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..", "..", "..");

// The multi-file case uses the opening excerpt of each document, the same
// ~15000 characters run-multifile-demo.mjs uses: synthesizing across both
// FULL documents timed out in September (see that script's header). The
// question set for this case is written against those excerpts only.
const MULTI_FILE_FIXTURES = {
  "afdp-3-0-1-and-3-36-excerpts": {
    documentIds: ["afdp-3-0-1-command-and-control", "afdp-3-36-air-mobility-operations"],
    excerptChars: 15000,
  },
};

function parseArgs(argv) {
  const fixtureId = argv[2];
  let runs = PHASE_2_PASS_RULE.runs;
  const i = argv.indexOf("--runs");
  if (i !== -1) {
    runs = Number.parseInt(argv[i + 1] ?? "", 10);
    if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs takes a whole number of 1 or more");
  }
  if (!fixtureId || fixtureId.startsWith("--")) {
    console.error("Usage: node scripts/run-repeat-gate.mjs <fixtureId> [--runs N]");
    process.exit(1);
  }
  return { fixtureId, runs };
}

function findQuestionSetFile(fixtureId) {
  const dir = join(repoRoot, "fixtures", "competency-questions");
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".question-set.json")) continue;
    const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (data.fixtureId === fixtureId) return join(dir, file);
  }
  throw new Error(`no question set in fixtures/competency-questions/ with fixtureId "${fixtureId}"`);
}

function manifestEntry(manifest, id) {
  const entry = manifest.documents.find((d) => d.id === id);
  if (!entry) throw new Error(`no fixtures/doctrine/manifest.json entry with id "${id}"`);
  return entry;
}

/** AGENTS.md Section 3: only manifest-listed files, and only the exact bytes the manifest recorded. */
function checkedPdfPath(entry) {
  const pdfPath = join(repoRoot, "fixtures", "doctrine", entry.localPath);
  const sha256 = createHash("sha256").update(readFileSync(pdfPath)).digest("hex");
  if (sha256 !== entry.sha256) {
    throw new Error(`${entry.localPath}: SHA-256 ${sha256} does not match the manifest's ${entry.sha256}`);
  }
  return pdfPath;
}

async function ingestOnce(fixtureId, manifest) {
  const multi = MULTI_FILE_FIXTURES[fixtureId];
  const ids = multi ? multi.documentIds : [fixtureId];
  const docs = [];
  for (const id of ids) {
    const entry = manifestEntry(manifest, id);
    const result = await ingestDocument(checkedPdfPath(entry));
    const markdown = multi ? result.markdown.slice(0, multi.excerptChars) : result.markdown;
    console.log(`  ${id}: ${result.markdown.length} chars ingested, using ${markdown.length} (extractor: ${result.extractor})`);
    docs.push({ id, title: entry.title, resource: entry.sourceUrl, markdown });
  }
  return { multi: Boolean(multi), docs };
}

async function main() {
  const { fixtureId, runs } = parseArgs(process.argv);
  const manifest = JSON.parse(readFileSync(join(repoRoot, "fixtures", "doctrine", "manifest.json"), "utf8"));
  const questionSet = loadQuestionSet(findQuestionSetFile(fixtureId));
  const rule = { ...PHASE_2_PASS_RULE, runs };

  const outDir = join(__dirname, "..", ".gate-output", "repeat", fixtureId, new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(outDir, { recursive: true });

  // Ingest is local and deterministic for a given docling version, so it runs
  // once; synthesis and judging, the probabilistic parts, run every time.
  console.log(`=== Ingesting (${fixtureId}) ===`);
  const { multi, docs } = await ingestOnce(fixtureId, manifest);
  const sourceContext = multi ? multiFileUserMessage(docs) : docs[0].markdown;

  const completed = [];
  for (let n = 1; n <= runs; n++) {
    console.log(`\n=== Run ${n} of ${runs}: synthesizing ===`);
    const synthesis = multi
      ? await synthesizeMultiFile(docs, `${fixtureId}.md`)
      : await synthesizeSingleFile(docs[0], `${fixtureId}.md`);
    const bundleContent = writeConcept(synthesis.concept);
    writeFileSync(join(outDir, `run-${n}.md`), bundleContent);

    const provenance = validateStrictProvenance(synthesis.concept);
    if (!provenance.valid) console.log("  strict provenance FAILED:", provenance.errors);

    console.log(`=== Run ${n} of ${runs}: gate (${questionSet.questions.length} questions) ===`);
    const gate = await runCompetencyGate({ questionSet, sourceContext, bundleContext: bundleContent });
    for (const r of gate.results) {
      console.log(`  [${r.pass ? "PASS" : "FAIL"}] ${r.question.id} (asGoodAsSource: ${r.verdict.asGoodAsSource}, cites: ${r.verdict.cites})`);
    }
    writeFileSync(
      join(outDir, `run-${n}.json`),
      JSON.stringify({ gate, strictProvenance: provenance, usage: synthesis.usage }, null, 2),
    );
    completed.push({ gate, strictProvenanceValid: provenance.valid });
  }

  const tally = tallyRepeatRuns(completed, rule);
  writeFileSync(join(outDir, "tally.json"), JSON.stringify(tally, null, 2));

  console.log(`\n=== Tally: ${tally.passed ? "PASSED" : "FAILED"} (rule: ${rule.minPassesPerQuestion} of ${rule.runs} per question, cites every run) ===`);
  for (const q of tally.questions) {
    console.log(`  ${q.meetsRule ? "ok  " : "MISS"} ${q.questionId}: passed ${q.passes}/${q.runs}, cited ${q.citedRuns}/${q.runs}`);
  }
  for (const reason of tally.reasons) console.log(`  - ${reason}`);
  console.log(`Mean compression ratio: ${tally.meanCompressionRatio.toFixed(3)} (reported, not gating)`);
  console.log(`Results in ${outDir}`);
  process.exit(tally.passed ? 0 : 1);
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
