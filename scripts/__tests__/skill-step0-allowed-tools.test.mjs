/**
 * Claude Code runs a skill's Step 0 fence at load time and never prompts, so
 * each skill must pre-approve its own `load-custom-guide.sh <name>` call in
 * `allowed-tools`. /cf-later also pre-approves
 * `capture-later.sh --source manual --input-dir *`, so capture-later.sh must
 * refuse any --input-dir that is not its own /tmp/cf-later.* dir.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const skillsDir = path.join(repoRoot, "plugin/skills");
const captureLater = path.join(repoRoot, "plugin/lib/capture-later.sh");

// Items of the frontmatter `allowed-tools` flow list, one-line or wrapped.
function allowedTools(markdown) {
  const fm = markdown.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return [];
  const key = `${fm[1]}\n`.match(
    /^allowed-tools:([^\n]*\n(?:[ \t]+[^\n]*\n)*)/m,
  );
  if (!key) return [];
  return key[1]
    .replace(/\s*\n\s*/g, " ")
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^(['"])(.*)\1$/, "$2"))
    .filter(Boolean);
}

test("every skill pre-approves its own Step 0 load-custom-guide call", () => {
  const fence =
    /^bash "\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/load-custom-guide\.sh" (\S+)$/m;
  let checked = 0;
  for (const skill of fs.readdirSync(skillsDir)) {
    const file = path.join(skillsDir, skill, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const markdown = fs.readFileSync(file, "utf8");
    const body = markdown.replace(/^---\n[\s\S]*?\n---\n?/, "");
    const match = body.match(fence);
    if (!match) continue;
    checked += 1;
    const name = match[1];
    assert.equal(name, skill, `${skill}: Step 0 loads the guide of ${name}`);
    const rule = `Bash(bash "\${CLAUDE_PLUGIN_ROOT}/lib/load-custom-guide.sh" ${name})`;
    const items = allowedTools(markdown);
    assert.ok(
      items.includes(rule) || items.includes("Bash"),
      `${skill}: allowed-tools must contain ${rule} or Bash (has ${JSON.stringify(items)})`,
    );
  }
  assert.ok(checked > 0, "no skill with a Step 0 fence was found");
});

function makeCfLaterDir() {
  const res = spawnSync("mktemp", ["-d", "/tmp/cf-later.XXXXXX"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
}

function runCapture(docsRoot, inputDir) {
  return spawnSync(
    "bash",
    [captureLater, "--source", "manual", "--input-dir", inputDir],
    { env: { ...process.env, CF_DOCS_ROOT: docsRoot }, encoding: "utf8" },
  );
}

function withCleanup(t) {
  const paths = [];
  t.after(() => {
    for (const p of paths) fs.rmSync(p, { recursive: true, force: true });
  });
  return (p) => {
    paths.push(p);
    return p;
  };
}

function assertRefused(res, docsRoot) {
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /^capture-later\.sh: refusing --input-dir/);
  assert.equal(res.stdout, "");
  assert.equal(fs.existsSync(path.join(docsRoot, "later")), false);
}

test("capture-later --input-dir writes the doc and removes the input dir", (t) => {
  const track = withCleanup(t);
  const docsRoot = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-docs-")));
  const dir = track(makeCfLaterDir());
  fs.writeFileSync(path.join(dir, "name.txt"), "Fix the flaky widget");
  fs.writeFileSync(path.join(dir, "desc.txt"), "It fails on Tuesdays.");

  const res = runCapture(docsRoot, dir);

  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout.trim();
  assert.ok(
    out.startsWith(path.join(docsRoot, "later") + path.sep),
    `unexpected path: ${out}`,
  );
  const doc = fs.readFileSync(out, "utf8");
  assert.match(doc, /^# Fix the flaky widget$/m);
  assert.match(doc, /^It fails on Tuesdays\.$/m);
  assert.equal(fs.existsSync(dir), false);
});

test("capture-later refuses an --input-dir not named cf-later.*", (t) => {
  const track = withCleanup(t);
  const docsRoot = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-docs-")));
  const dir = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-notlater-")));
  fs.writeFileSync(path.join(dir, "name.txt"), "title");
  fs.writeFileSync(path.join(dir, "desc.txt"), "text");

  assertRefused(runCapture(docsRoot, dir), docsRoot);
  assert.equal(fs.readFileSync(path.join(dir, "name.txt"), "utf8"), "title");
  assert.equal(fs.readFileSync(path.join(dir, "desc.txt"), "utf8"), "text");
});

test("capture-later refuses a symlinked cf-later.* --input-dir", (t) => {
  const track = withCleanup(t);
  const docsRoot = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-docs-")));
  const target = track(makeCfLaterDir());
  fs.writeFileSync(path.join(target, "name.txt"), "title");
  fs.writeFileSync(path.join(target, "desc.txt"), "text");
  const link = track(
    path.join("/tmp", `cf-later.${randomBytes(6).toString("hex")}`),
  );
  fs.symlinkSync(target, link);

  for (const arg of [link, `${link}/`]) {
    assertRefused(runCapture(docsRoot, arg), docsRoot);
  }
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(target, "name.txt"), "utf8"), "title");
  assert.equal(fs.readFileSync(path.join(target, "desc.txt"), "utf8"), "text");
});

test("capture-later refuses a cf-later.* dir whose name.txt is a symlink", (t) => {
  const track = withCleanup(t);
  const docsRoot = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-docs-")));
  const elsewhere = track(fs.mkdtempSync(path.join(os.tmpdir(), "cf-secret-")));
  const secret = path.join(elsewhere, "secret.txt");
  fs.writeFileSync(secret, "do not read or delete");
  const dir = track(makeCfLaterDir());
  fs.symlinkSync(secret, path.join(dir, "name.txt"));
  fs.writeFileSync(path.join(dir, "desc.txt"), "text");

  assertRefused(runCapture(docsRoot, dir), docsRoot);
  assert.ok(fs.lstatSync(path.join(dir, "name.txt")).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(dir, "desc.txt"), "utf8"), "text");
  assert.equal(fs.readFileSync(secret, "utf8"), "do not read or delete");
});
