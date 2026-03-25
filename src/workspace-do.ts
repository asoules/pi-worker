/**
 * Durable Object that owns a Workspace (virtual filesystem).
 * Each DO instance gets its own isolated SQLite-backed filesystem.
 * 
 * The Worker routes requests to the correct DO by session ID.
 */
import { DurableObject } from "cloudflare:workers";
import { Agent as PiAgent } from "@mariozechner/pi-agent-core";
import { getModel } from "@mariozechner/pi-ai";
import { Workspace, createWorkspaceStateBackend } from "@cloudflare/shell";
import { createGit, type Git } from "@cloudflare/shell/git";
import { WorkspaceFileSystem } from "@cloudflare/shell";
import { createWorkerTools } from "./tools.js";
import { createGitTools } from "./git-tools.js";

export interface Env {
  ANTHROPIC_API_KEY: string;
  WORKSPACE: DurableObjectNamespace<PiWorkspace>;
  R2_BUCKET?: R2Bucket;
}

// Default files to seed a new workspace
const SEED_FILES: Record<string, string> = {
  "/README.md": "# My Project\n\nA sample project running in a Cloudflare Worker.\n",
  "/src/index.ts": [
    'export function greet(name: string): string {',
    '  return `Hello, ${name}!`;',
    '}',
    '',
    'export function add(a: number, b: number): number {',
    '  return a + b;',
    '}',
  ].join("\n") + "\n",
  "/src/utils.ts": [
    'export function capitalize(s: string): string {',
    '  return s.charAt(0).toUpperCase() + s.slice(1);',
    '}',
    '',
    'export function slugify(s: string): string {',
    '  return s.toLowerCase().replace(/\\s+/g, "-");',
    '}',
  ].join("\n") + "\n",
  "/package.json": JSON.stringify({ name: "my-project", version: "1.0.0", type: "module" }, null, 2) + "\n",
  "/tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ES2022", strict: true } }, null, 2) + "\n",
};

export class PiWorkspace extends DurableObject<Env> {
  private workspace: Workspace;
  private git: Git;
  private seeded = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    this.workspace = new Workspace({
      sql: ctx.storage.sql,
      r2: env.R2_BUCKET,
      name: () => ctx.id.toString(),
    });

    const fs = new WorkspaceFileSystem(this.workspace);
    this.git = createGit(fs, "/");
  }

  private async ensureSeeded(): Promise<void> {
    if (this.seeded) return;
    const info = await this.workspace.getWorkspaceInfo();
    if (info.fileCount === 0) {
      for (const [path, content] of Object.entries(SEED_FILES)) {
        await this.workspace.writeFile(path, content);
      }
      // Initialize git repo
      await this.git.init({ defaultBranch: "main" });
      await this.git.add({ filepath: "." });
      await this.git.commit({
        message: "Initial commit",
        author: { name: "pi-worker", email: "pi@cloudflare.dev" },
      });
    }
    this.seeded = true;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/info") {
      await this.ensureSeeded();
      const info = await this.workspace.getWorkspaceInfo();
      return Response.json(info);
    }

    if (url.pathname !== "/chat" || request.method !== "POST") {
      return Response.json({ error: "POST /chat" }, { status: 404 });
    }

    try {
      await this.ensureSeeded();

      const body = (await request.json()) as {
        message?: string;
        stream?: boolean;
        model?: string;
      };
      const message = body.message || "What files are in this project?";

      const model = getModel("anthropic", body.model || "claude-sonnet-4-20250514");
      if (!model) {
        return Response.json({ error: "Model not found" }, { status: 500 });
      }

      // Build tools: filesystem + git
      const backend = createWorkspaceStateBackend(this.workspace);
      const fsTools = createWorkerTools(backend);
      const gitTools = createGitTools(this.git);
      const tools = [...fsTools, ...gitTools];

      const agent = new PiAgent({
        initialState: {
          systemPrompt: `You are a helpful coding assistant running inside a Cloudflare Worker with a persistent virtual filesystem and git.

You have filesystem tools: read, write, edit, ls, grep, tree
You have git tools: git_status, git_add, git_commit, git_log, git_branch, git_checkout, git_diff, git_init

The filesystem persists across conversations. Use git to track your changes.
After making significant changes, stage and commit them with descriptive messages.
Be concise and helpful.`,
          model,
          thinkingLevel: "off",
          tools,
        },
        getApiKey: async () => this.env.ANTHROPIC_API_KEY,
        sessionId: this.ctx.id.toString(),
      });

      if (body.stream) {
        const encoder = new TextEncoder();
        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();

        const sendEvent = async (event: string, data: any) => {
          await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };

        agent.subscribe(async (event) => {
          if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
            await sendEvent("text_delta", { delta: event.assistantMessageEvent.delta });
          } else if (event.type === "tool_execution_start") {
            await sendEvent("tool_start", { tool: event.toolName, args: event.args });
          } else if (event.type === "tool_execution_end") {
            await sendEvent("tool_end", { tool: event.toolName, error: event.isError });
          }
        });

        (async () => {
          try {
            await agent.prompt(message);
            await sendEvent("done", {});
          } catch (e: any) {
            await sendEvent("error", { message: e.message });
          } finally {
            await writer.close();
          }
        })();

        return new Response(readable, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
          },
        });
      }

      // Non-streaming
      let responseText = "";
      const toolCalls: Array<{ tool: string; args: any }> = [];

      agent.subscribe((event) => {
        if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
          responseText += event.assistantMessageEvent.delta;
        } else if (event.type === "tool_execution_start") {
          toolCalls.push({ tool: event.toolName, args: event.args });
        }
      });

      await agent.prompt(message);

      return Response.json({ response: responseText, toolCalls });
    } catch (error: any) {
      return Response.json(
        { error: error.message, stack: error.stack },
        { status: 500 }
      );
    }
  }
}
