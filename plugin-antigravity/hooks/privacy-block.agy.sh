#!/usr/bin/env bash
# PreToolUse hook (Antigravity): block access to sensitive files.
#
# Same patterns as privacy-block.sh. Speaks AGY's hook contract:
#   stdin  – JSON with camelCase toolCall.args
#   stdout – {"decision":"allow"} or {"decision":"deny","reason":"..."}
#   Exit 0 always (including deny). Malformed JSON fails open; a missing
#   node fails closed (every matched tool is denied).
#
# Configuration:
#   "privacyBlock": false in .coding-friend/config.json disables the hook.

set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../lib/agy-hook-io.sh
source "$PLUGIN_ROOT/lib/agy-hook-io.sh"
# shellcheck source=../lib/privacy-patterns.sh
source "$PLUGIN_ROOT/lib/privacy-patterns.sh"
# shellcheck source=../lib/cf-paths.sh
source "$PLUGIN_ROOT/lib/cf-paths.sh"

# Hook cwd is the plugin dir. Read payload first, cd to workspacePaths[0],
# then resolve project config (privacyBlock / .coding-friend/).
agy_read_payload

# Without a working node the payload cannot be read (agy-hook-io.sh parses it
# with node), so nothing would be checked: deny every tool the matcher sends
# here (all of them read or write files). `node -e 0` also catches a node on
# PATH that does not run (a version-manager shim, a broken install). This runs
# before the config lookup: without node the workspace is unknown, so the
# project's privacyBlock: false cannot be read, and a config found from the
# hook's cwd must not turn it off. The JSON is a literal: agy_emit_deny needs
# node too. The payload is read first so the caller's write never breaks.
if ! node -e 0 >/dev/null 2>&1; then
  printf '%s\n' '{"decision":"deny","reason":"privacy-block needs node to check file and command tools on Antigravity. Install node: without it the project config cannot be read."}'
  exit 0
fi

WS="$(agy_field 'workspacePaths[0]' || true)"
WS="${WS//$'\n'/}"
WS="${WS//$'\r'/}"
case "$WS" in
  "~") WS="$HOME" ;;
  "~/"*) WS="$HOME/${WS#\~/}" ;;
esac
if [ -n "$WS" ] && [ -d "$WS" ]; then
  cd "$WS"
fi

cf_resolve_paths

# Check if hook is disabled via config
CONFIG_FILE="$CF_CONFIG_FILE"
if [ -f "$CONFIG_FILE" ]; then
  if grep -q '"privacyBlock"[[:space:]]*:[[:space:]]*false' "$CONFIG_FILE" 2>/dev/null; then
    agy_emit_allow
    exit 0
  fi
fi

# The node checks (lib/privacy-glob.cjs) read the patterns from env vars.
privacy_export_env

# privacy_agy_glob_pattern <path> — print the sensitive name that a glob
# segment of <path> (*, ? or [...]) could match, and return 0. Same matcher as
# run_command (lib/privacy-glob.cjs over PRIVACY_GLOB_NAMES), with \ escapes
# resolved (\e is a literal e); a node failure prints a reason too (fail closed).
PRIVACY_AGY_GLOB_JS='const lib = require(process.argv[1]);
const hit = lib.createMatcher(process["env"]).globPattern(lib.lexGlob(process.argv[2]));
if (hit) process.stdout.write("glob " + hit + "\n");'
privacy_agy_glob_pattern() {
  local hit
  hit="$(node -e "$PRIVACY_AGY_GLOB_JS" "$PLUGIN_ROOT/lib/privacy-glob.cjs" "$1" 2>/dev/null)" ||
    hit="privacy-block could not check the glob"
  [ -n "$hit" ] || return 1
  printf '%s\n' "$hit"
}

# Directory SearchPath values like ~/.ssh have no trailing slash; also check
# the slash-terminated form so '\.ssh/' (and similar) still match.
# Glob Pattern values (*.env, .env*) are de-globbed (* and ? stripped) so
# they still match the .env patterns in privacy-patterns.sh, and matched as
# globs against sensitive names (.en? has no .env left once de-globbed).
# A value with a backslash is also checked with every backslash removed
# (.\env is .env to a glob engine).
privacy_agy_denied_pattern() {
  local path="$1"
  local check_path deglobbed unesc
  case "$path" in
    *[*?[]*) privacy_agy_glob_pattern "$path" && return 0 ;;
  esac
  deglobbed="${path//[*?]/}"
  local probes=("$path" "${path%/}/" "$deglobbed" "${deglobbed%/}/")
  case "$path" in
    *\\*)
      unesc="${path//\\/}"
      probes+=("$unesc" "${unesc%/}/" "${unesc//[*?]/}")
      ;;
  esac
  for check_path in "${probes[@]}"; do
    [ -z "$check_path" ] && continue
    privacy_sensitive_pattern "$check_path" && return 0
  done
  return 1
}

# PRIVACY_AGY_JS — the run_command check, run as ONE node process (a bash
# loop forked ~80 greps per token and hit AGY's 10 s hook timeout). It reads
# the payload on stdin, checks CommandLine and Cwd with the strict policy of
# lib/privacy-command.cjs (argv[1]) and prints the matched pattern on deny,
# nothing on allow. Any error exits non-zero, which the caller turns into a
# deny.
IFS= read -r -d '' PRIVACY_AGY_JS <<'JS' || true
"use strict";
const { checkCommand, denied } = require(process.argv[1]);

const payload = JSON.parse(require("fs").readFileSync(0, "utf8"));
const args = (payload.toolCall && payload.toolCall.args) || {};
let hit = typeof args.CommandLine === "string" ? checkCommand(args.CommandLine, 0) : null;
if (!hit && typeof args.Cwd === "string" && args.Cwd) {
  const cwd = denied([...args.Cwd].map((c) => ({ c, q: 1 })));
  if (cwd) hit = cwd + " (Cwd " + args.Cwd + ")";
}
if (hit) process.stdout.write(hit + "\n");
JS

TOOL_NAME="$(agy_field 'toolCall.name' || true)"
TOOL_NAME="${TOOL_NAME//$'\n'/}"
TOOL_NAME="${TOOL_NAME//$'\r'/}"

# run_command: one node pass over the raw CommandLine (and Cwd). A node
# failure denies: this hook is the only read barrier for run_command on AGY.
if [ "$TOOL_NAME" = run_command ]; then
  rc=0
  pattern="$(printf '%s' "$AGY_PAYLOAD" |
    node -e "$PRIVACY_AGY_JS" "$PLUGIN_ROOT/lib/privacy-command.cjs" 2>/dev/null)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    pattern="privacy-block could not check the command"
  fi
  if [ -n "$pattern" ]; then
    command_line="$(agy_field 'toolCall.args.CommandLine' || true)"
    agy_emit_deny "Access to '$command_line' blocked by privacy-block. File matches sensitive pattern: $pattern"
    exit 0
  fi
  agy_emit_allow
  exit 0
fi

# bash 3.2 + set -u: skip empty lines from a blank path list.
path_list="$(agy_path_args || true)"
while IFS= read -r path || [ -n "${path:-}" ]; do
  [ -z "${path:-}" ] && continue

  pattern="$(privacy_agy_denied_pattern "$path" || true)"
  if [ -n "$pattern" ]; then
    agy_emit_deny "Access to '$path' blocked by privacy-block. File matches sensitive pattern: $pattern"
    exit 0
  fi
done <<< "$path_list"

agy_emit_allow
