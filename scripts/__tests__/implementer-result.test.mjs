import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const SOURCE = "plugin/lib/protocols/implementer-result.md";
const CODEX = "plugin-codex/lib/protocols/implementer-result.md";
const AGY = "plugin-antigravity/lib/protocols/implementer-result.md";
const DEVIN = "plugin-devin/lib/protocols/implementer-result.md";

test("implementer-result protocol exists in source and all host artifacts", async () => {
  const source = await fs.readFile(path.join(repoRoot, SOURCE), "utf8");
  assert.match(source, /CF-RESULT/);
  assert.match(source, /empty-output/);
  assert.match(source, /previous_failure/);
  assert.match(source, /Cleanup:.*success/s);

  for (const relativePath of [SOURCE, CODEX, AGY, DEVIN]) {
    const text = await fs.readFile(path.join(repoRoot, relativePath), "utf8");
    assert.match(
      text,
      /previous_failure/,
      `${relativePath} should contain previous_failure`,
    );
  }
});

test("the result regex accepts trailing text only after failure", async () => {
  const patterns = [];
  for (const relativePath of [
    SOURCE,
    "plugin/skills/cf-plan/modes/execute.md",
  ]) {
    const text = await fs.readFile(path.join(repoRoot, relativePath), "utf8");
    const found = /`(\^\\\[CF-RESULT:[^`]*\$)`/.exec(text);
    assert.ok(found, `${relativePath} must state the result regex`);
    patterns.push(found[1]);
  }
  assert.equal(
    patterns[0],
    patterns[1],
    "implementer-result.md and execute.md must state the same regex",
  );

  const signal = new RegExp(patterns[0]);
  for (const line of [
    "[CF-RESULT: success]",
    "[CF-RESULT: failure]",
    "[CF-RESULT: failure] tests-failed",
  ]) {
    assert.match(line, signal);
  }
  for (const line of [
    "[CF-RESULT: success] but tests failed",
    "[CF-RESULT: failure reason]",
  ]) {
    assert.doesNotMatch(line, signal);
  }
});
