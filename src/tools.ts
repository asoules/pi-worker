/**
 * Pi-compatible tools backed by @cloudflare/shell's StateBackend.
 * 
 * These tools implement the AgentTool interface from pi-agent-core
 * and delegate to a StateBackend for filesystem operations.
 */
import { Type, type Static } from "@sinclair/typebox";
import type { StateBackend } from "@cloudflare/shell";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@mariozechner/pi-agent-core";

// ─── Read Tool ───────────────────────────────────────────────────────────────

const ReadParams = Type.Object({
  path: Type.String({ description: "Path to the file to read" }),
  offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

export function createReadTool(backend: StateBackend): AgentTool<typeof ReadParams> {
  return {
    name: "read",
    label: "Read",
    description: "Read the contents of a file. Use offset/limit for large files.",
    parameters: ReadParams,
    execute: async (toolCallId, params) => {
      try {
        let content = await backend.readFile(params.path);

        if (params.offset || params.limit) {
          const lines = content.split("\n");
          const start = (params.offset || 1) - 1;
          const end = params.limit ? start + params.limit : lines.length;
          content = lines.slice(start, end).join("\n");

          const remaining = lines.length - end;
          if (remaining > 0) {
            content += `\n\n[${remaining} more lines in file. Use offset=${end + 1} to continue.]`;
          }
        }

        return {
          content: [{ type: "text", text: content }],
          details: { path: params.path },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error reading ${params.path}: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Write Tool ──────────────────────────────────────────────────────────────

const WriteParams = Type.Object({
  path: Type.String({ description: "Path to the file to write" }),
  content: Type.String({ description: "Content to write to the file" }),
});

export function createWriteTool(backend: StateBackend): AgentTool<typeof WriteParams> {
  return {
    name: "write",
    label: "Write",
    description: "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    parameters: WriteParams,
    execute: async (toolCallId, params) => {
      try {
        // Ensure parent directory exists
        const dir = params.path.substring(0, params.path.lastIndexOf("/"));
        if (dir) {
          await backend.mkdir(dir, { recursive: true });
        }
        await backend.writeFile(params.path, params.content);
        return {
          content: [{ type: "text", text: `Successfully wrote ${params.content.length} bytes to ${params.path}` }],
          details: { path: params.path, bytes: params.content.length },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error writing ${params.path}: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Edit Tool ───────────────────────────────────────────────────────────────

const EditParams = Type.Object({
  path: Type.String({ description: "Path to the file to edit" }),
  oldText: Type.String({ description: "Exact text to find and replace (must match exactly)" }),
  newText: Type.String({ description: "New text to replace the old text with" }),
});

export function createEditTool(backend: StateBackend): AgentTool<typeof EditParams> {
  return {
    name: "edit",
    label: "Edit",
    description: "Edit a file by replacing exact text. The oldText must match exactly (including whitespace). Use this for precise, surgical edits.",
    parameters: EditParams,
    execute: async (toolCallId, params) => {
      try {
        const content = await backend.readFile(params.path);
        const index = content.indexOf(params.oldText);

        if (index === -1) {
          return {
            content: [{ type: "text", text: `Error: oldText not found in ${params.path}. Make sure the text matches exactly, including whitespace.` }],
            details: { error: "oldText not found" },
          };
        }

        // Check for multiple occurrences
        const secondIndex = content.indexOf(params.oldText, index + 1);
        if (secondIndex !== -1) {
          return {
            content: [{ type: "text", text: `Error: oldText found multiple times in ${params.path}. Make the search text more specific.` }],
            details: { error: "multiple matches" },
          };
        }

        const newContent = content.slice(0, index) + params.newText + content.slice(index + params.oldText.length);
        await backend.writeFile(params.path, newContent);

        return {
          content: [{ type: "text", text: `Successfully edited ${params.path}` }],
          details: { path: params.path },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error editing ${params.path}: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Ls Tool ─────────────────────────────────────────────────────────────────

const LsParams = Type.Object({
  path: Type.Optional(Type.String({ description: "Directory path to list (default: /)" })),
});

export function createLsTool(backend: StateBackend): AgentTool<typeof LsParams> {
  return {
    name: "ls",
    label: "List",
    description: "List files and directories at the given path.",
    parameters: LsParams,
    execute: async (toolCallId, params) => {
      try {
        const path = params.path || "/";
        const entries = await backend.readdirWithFileTypes(path);
        const lines = entries.map(e => {
          const suffix = e.isDirectory ? "/" : "";
          return `${e.name}${suffix}`;
        });
        return {
          content: [{ type: "text", text: lines.join("\n") || "(empty directory)" }],
          details: { path, count: entries.length },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error listing ${params.path || "/"}: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Grep/Search Tool ────────────────────────────────────────────────────────

const GrepParams = Type.Object({
  pattern: Type.String({ description: "Text or regex pattern to search for" }),
  path: Type.Optional(Type.String({ description: "File glob pattern to search in (default: **/*)" })),
});

export function createGrepTool(backend: StateBackend): AgentTool<typeof GrepParams> {
  return {
    name: "grep",
    label: "Grep",
    description: "Search for text patterns across files.",
    parameters: GrepParams,
    execute: async (toolCallId, params) => {
      try {
        const glob = params.path || "**/*";
        const results = await backend.searchFiles(glob, params.pattern);
        
        if (results.length === 0) {
          return {
            content: [{ type: "text", text: "No matches found." }],
            details: { matches: 0 },
          };
        }

        const output = results.map(r => {
          const matchLines = r.matches.map(m => `  ${m.line}:${m.text}`).join("\n");
          return `${r.path}:\n${matchLines}`;
        }).join("\n\n");

        return {
          content: [{ type: "text", text: output }],
          details: { files: results.length, matches: results.reduce((n, r) => n + r.matches.length, 0) },
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `Error searching: ${e.message}` }],
          details: { error: e.message },
        };
      }
    },
  };
}

// ─── Tree Tool ───────────────────────────────────────────────────────────────

const TreeParams = Type.Object({
  path: Type.Optional(Type.String({ description: "Root path (default: /)" })),
  maxDepth: Type.Optional(Type.Number({ description: "Maximum depth to traverse (default: 3)" })),
});

export function createTreeTool(backend: StateBackend): AgentTool<typeof TreeParams> {
  return {
    name: "tree",
    label: "Tree",
    description: "Show a tree view of the filesystem structure.",
    parameters: TreeParams,
    execute: async (toolCallId, params) => {
      try {
        const summary = await backend.summarizeTree(params.path || "/", {
          maxDepth: params.maxDepth || 3,
        });
        
        const lines: string[] = [];
        lines.push(`${summary.totalFiles} files, ${summary.totalDirs} directories, ${summary.totalSize} bytes`);
        lines.push("");
        
        // Format the tree
        function formatNode(node: any, prefix: string = "") {
          const isDir = node.type === "directory";
          lines.push(`${prefix}${node.name}${isDir ? "/" : ""}`);
          if (node.children) {
            for (let i = 0; i < node.children.length; i++) {
              const isLast = i === node.children.length - 1;
              formatNode(node.children[i], prefix + (isLast ? "  " : "│ "));
            }
          }
        }

        if (summary.tree) {
          formatNode(summary.tree);
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: summary,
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

export function createWorkerTools(backend: StateBackend): AgentTool[] {
  return [
    createReadTool(backend),
    createWriteTool(backend),
    createEditTool(backend),
    createLsTool(backend),
    createGrepTool(backend),
    createTreeTool(backend),
  ];
}
