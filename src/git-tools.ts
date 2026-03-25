/**
 * Pi-compatible git tools backed by @cloudflare/shell/git's createGit().
 */
import { Type } from "@sinclair/typebox";
import type { Git } from "@cloudflare/shell/git";
import type { AgentTool } from "@mariozechner/pi-agent-core";

// ─── git status ──────────────────────────────────────────────────────────────

const GitStatusParams = Type.Object({});

function createGitStatusTool(git: Git): AgentTool<typeof GitStatusParams> {
  return {
    name: "git_status",
    label: "Git Status",
    description: "Show the working tree status — lists modified, added, and deleted files.",
    parameters: GitStatusParams,
    execute: async () => {
      try {
        const entries = await git.status();
        if (entries.length === 0) {
          return {
            content: [{ type: "text", text: "Nothing to commit, working tree clean." }],
            details: { clean: true },
          };
        }
        const lines = entries.map(e => `${e.status.padEnd(24)} ${e.filepath}`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { files: entries.length },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git add ─────────────────────────────────────────────────────────────────

const GitAddParams = Type.Object({
  filepath: Type.String({ description: 'File path to stage, or "." for all changes' }),
});

function createGitAddTool(git: Git): AgentTool<typeof GitAddParams> {
  return {
    name: "git_add",
    label: "Git Add",
    description: 'Stage files for commit. Use filepath "." to stage all changes.',
    parameters: GitAddParams,
    execute: async (_id, params) => {
      try {
        const result = await git.add({ filepath: params.filepath });
        return {
          content: [{ type: "text", text: `Staged: ${result.added}` }],
          details: result,
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git commit ──────────────────────────────────────────────────────────────

const GitCommitParams = Type.Object({
  message: Type.String({ description: "Commit message" }),
});

function createGitCommitTool(git: Git): AgentTool<typeof GitCommitParams> {
  return {
    name: "git_commit",
    label: "Git Commit",
    description: "Commit staged changes with a message.",
    parameters: GitCommitParams,
    execute: async (_id, params) => {
      try {
        const result = await git.commit({
          message: params.message,
          author: { name: "pi-worker", email: "pi@cloudflare.dev" },
        });
        return {
          content: [{ type: "text", text: `Committed: ${result.oid.slice(0, 7)} ${result.message}` }],
          details: result,
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git log ─────────────────────────────────────────────────────────────────

const GitLogParams = Type.Object({
  depth: Type.Optional(Type.Number({ description: "Number of commits to show (default: 10)" })),
});

function createGitLogTool(git: Git): AgentTool<typeof GitLogParams> {
  return {
    name: "git_log",
    label: "Git Log",
    description: "Show commit history.",
    parameters: GitLogParams,
    execute: async (_id, params) => {
      try {
        const entries = await git.log({ depth: params.depth || 10 });
        if (entries.length === 0) {
          return {
            content: [{ type: "text", text: "No commits yet." }],
            details: { commits: 0 },
          };
        }
        const lines = entries.map(e => {
          const date = new Date(e.author.timestamp * 1000).toISOString().slice(0, 19);
          return `${e.oid.slice(0, 7)} ${date} ${e.message.trim()}`;
        });
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { commits: entries.length },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git diff ────────────────────────────────────────────────────────────────

const GitDiffParams = Type.Object({});

function createGitDiffTool(git: Git): AgentTool<typeof GitDiffParams> {
  return {
    name: "git_diff",
    label: "Git Diff",
    description: "Show which files have changed since the last commit.",
    parameters: GitDiffParams,
    execute: async () => {
      try {
        const changes = await git.diff();
        if (changes.length === 0) {
          return {
            content: [{ type: "text", text: "No changes." }],
            details: { changes: 0 },
          };
        }
        const lines = changes.map(c => `${c.status.padEnd(10)} ${c.filepath}`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { changes: changes.length },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git branch ──────────────────────────────────────────────────────────────

const GitBranchParams = Type.Object({
  name: Type.Optional(Type.String({ description: "Branch name to create. Omit to list branches." })),
});

function createGitBranchTool(git: Git): AgentTool<typeof GitBranchParams> {
  return {
    name: "git_branch",
    label: "Git Branch",
    description: "List branches or create a new branch.",
    parameters: GitBranchParams,
    execute: async (_id, params) => {
      try {
        if (params.name) {
          const result = await git.branch({ name: params.name });
          return {
            content: [{ type: "text", text: `Created branch: ${(result as any).created}` }],
            details: result,
          };
        }
        const result = await git.branch({ list: true });
        const r = result as { branches: string[]; current: string | void };
        const lines = r.branches.map(b => `${b === r.current ? "* " : "  "}${b}`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: result,
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git checkout ────────────────────────────────────────────────────────────

const GitCheckoutParams = Type.Object({
  ref: Type.Optional(Type.String({ description: "Branch or commit to checkout" })),
  branch: Type.Optional(Type.String({ description: "Create and checkout a new branch" })),
});

function createGitCheckoutTool(git: Git): AgentTool<typeof GitCheckoutParams> {
  return {
    name: "git_checkout",
    label: "Git Checkout",
    description: "Switch branches or create and switch to a new branch.",
    parameters: GitCheckoutParams,
    execute: async (_id, params) => {
      try {
        const result = await git.checkout({
          ref: params.ref,
          branch: params.branch,
        });
        const r = result as any;
        const msg = r.branch
          ? `Switched to new branch '${r.branch}'`
          : `Switched to '${r.ref}'`;
        return {
          content: [{ type: "text", text: msg }],
          details: result,
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── git init ────────────────────────────────────────────────────────────────

const GitInitParams = Type.Object({
  defaultBranch: Type.Optional(Type.String({ description: "Default branch name (default: main)" })),
});

function createGitInitTool(git: Git): AgentTool<typeof GitInitParams> {
  return {
    name: "git_init",
    label: "Git Init",
    description: "Initialize a new git repository.",
    parameters: GitInitParams,
    execute: async (_id, params) => {
      try {
        const result = await git.init({ defaultBranch: params.defaultBranch || "main" });
        return {
          content: [{ type: "text", text: `Initialized git repository in ${result.initialized}` }],
          details: result,
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Factory ─────────────────────────────────────────────────────────────────

export function createGitTools(git: Git): AgentTool[] {
  return [
    createGitStatusTool(git),
    createGitAddTool(git),
    createGitCommitTool(git),
    createGitLogTool(git),
    createGitDiffTool(git),
    createGitBranchTool(git),
    createGitCheckoutTool(git),
    createGitInitTool(git),
  ];
}
