"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SCRIPT = path.resolve(__dirname, "../session-init.sh");
const PLUGIN_ROOT = path.resolve(__dirname, "../..");

describe("session-init.sh", () => {
  it("emits Codex host context when CF_HOST=codex", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-init-"));
    try {
      const stdout = execFileSync("bash", [SCRIPT], {
        cwd,
        input: JSON.stringify({ hookEventName: "SessionStart" }),
        encoding: "utf8",
        env: {
          ...process.env,
          PLUGIN_ROOT,
          CF_HOST: "codex",
        },
      });

      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "HOST: codex",
      );
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "## Security: Content Isolation",
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("emits HOST: devin and PLUGIN_ROOT when CF_HOST=devin", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-init-"));
    try {
      const env = { ...process.env, PLUGIN_ROOT, CF_HOST: "devin" };
      delete env.CLAUDE_PLUGIN_ROOT;
      delete env.CODEX_SESSION_ID;
      delete env.OMP_SESSION_ID;
      const stdout = execFileSync("bash", [SCRIPT], {
        cwd,
        input: JSON.stringify({
          hook_event_name: "SessionStart",
          session_id: "devin-slug",
          source: "startup",
        }),
        encoding: "utf8",
        env,
      });

      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "HOST: devin",
      );
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        `PLUGIN_ROOT: ${PLUGIN_ROOT}`,
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not emit PLUGIN_ROOT for the default claude host", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-init-"));
    try {
      const env = { ...process.env, PLUGIN_ROOT };
      delete env.CF_HOST;
      delete env.CODEX_SESSION_ID;
      delete env.OMP_SESSION_ID;
      const stdout = execFileSync("bash", [SCRIPT], {
        cwd,
        input: JSON.stringify({ hookEventName: "SessionStart" }),
        encoding: "utf8",
        env,
      });

      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "HOST: claude",
      );
      expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
        "PLUGIN_ROOT:",
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("stays on claude when only CODEX_HOME is exported", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-init-"));
    try {
      const env = { ...process.env, PLUGIN_ROOT, CODEX_HOME: "/home/u/.codex" };
      delete env.CF_HOST;
      delete env.CODEX_SESSION_ID;
      const stdout = execFileSync("bash", [SCRIPT], {
        cwd,
        input: JSON.stringify({ hookEventName: "SessionStart" }),
        encoding: "utf8",
        env,
      });

      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "HOST: claude",
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("detects codex from the session-scoped CODEX_SESSION_ID", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-init-"));
    try {
      const env = { ...process.env, PLUGIN_ROOT, CODEX_SESSION_ID: "abc123" };
      delete env.CF_HOST;
      const stdout = execFileSync("bash", [SCRIPT], {
        cwd,
        input: JSON.stringify({ hookEventName: "SessionStart" }),
        encoding: "utf8",
        env,
      });

      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.additionalContext).toContain(
        "HOST: codex",
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("session-init.sh TDD header line", () => {
  let tmp;
  let home;
  let cwd;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-tdd-"));
    home = path.join(tmp, "home");
    cwd = path.join(tmp, "project");
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function writeConfig(root, config) {
    fs.mkdirSync(path.join(root, ".coding-friend"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".coding-friend", "config.json"),
      JSON.stringify(config),
    );
  }

  // Header only: the bootstrap body after the first blank line may mention
  // the marker in prose.
  function headerLines() {
    const stdout = execFileSync("bash", [SCRIPT], {
      cwd,
      input: JSON.stringify({ hookEventName: "SessionStart" }),
      encoding: "utf8",
      env: {
        ...process.env,
        PLUGIN_ROOT,
        CF_HOST: "claude",
        HOME: home,
        CF_PROJECTS_FILE: path.join(tmp, "projects.json"),
      },
    });
    const context = JSON.parse(stdout).hookSpecificOutput.additionalContext;
    return context.split("\n\n")[0].split("\n");
  }

  it("is present when tdd is true", () => {
    writeConfig(cwd, { tdd: true });
    expect(headerLines()).toContain("TDD: on");
  });

  it("is absent when tdd is missing or false", () => {
    expect(headerLines()).not.toContain("TDD: on");
    writeConfig(cwd, { tdd: false });
    expect(headerLines()).not.toContain("TDD: on");
  });

  it("lets a local false win over a global true", () => {
    writeConfig(home, { tdd: true });
    expect(headerLines()).toContain("TDD: on");
    writeConfig(cwd, { tdd: false });
    expect(headerLines()).not.toContain("TDD: on");
  });
});

describe("session-init.sh project registry", () => {
  function runInit(projectRegistry) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cf-session-reg-"));
    const cwd = path.join(tmp, "project");
    fs.mkdirSync(path.join(cwd, ".coding-friend"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, ".coding-friend", "config.json"),
      JSON.stringify({ projectRegistry }),
    );
    const projectsFile = path.join(tmp, "projects.json");
    const env = { ...process.env, PLUGIN_ROOT, CF_PROJECTS_FILE: projectsFile };
    delete env.CF_HOST;
    delete env.CODEX_SESSION_ID;
    delete env.OMP_SESSION_ID;
    const stdout = execFileSync("bash", [SCRIPT], {
      cwd,
      input: JSON.stringify({ hookEventName: "SessionStart" }),
      encoding: "utf8",
      env,
    });
    return { tmp, cwd, projectsFile, stdout };
  }

  it("records the project with host claude and keeps stdout valid JSON", () => {
    const { tmp, cwd, projectsFile, stdout } = runInit(true);
    try {
      const parsed = JSON.parse(stdout);
      expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
      const registry = JSON.parse(fs.readFileSync(projectsFile, "utf8"));
      const entry = registry.projects.find(
        (p) => p.path === fs.realpathSync(cwd),
      );
      expect(entry).toBeDefined();
      expect(entry.hosts).toContain("claude");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("does not create the registry when projectRegistry is false", () => {
    const { tmp, projectsFile, stdout } = runInit(false);
    try {
      expect(() => JSON.parse(stdout)).not.toThrow();
      expect(fs.existsSync(projectsFile)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
