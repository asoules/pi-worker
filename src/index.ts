/**
 * Pi Worker — thin routing layer.
 * 
 * Each session gets its own Durable Object with an isolated
 * filesystem (SQLite-backed) and git repository.
 */
export { PiWorkspace } from "./workspace-do.js";

export interface Env {
  ANTHROPIC_API_KEY: string;
  WORKSPACE: DurableObjectNamespace;
  R2_BUCKET?: R2Bucket;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/health") {
      return new Response("ok");
    }

    // API docs
    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "pi-worker",
        description: "Pi coding agent running in a Cloudflare Worker with persistent filesystem and git",
        endpoints: {
          "GET /health": "Health check",
          "POST /session/:id/chat": "Send a message to a session (creates if new)",
          "GET /session/:id/info": "Get workspace info for a session",
          "POST /session/new": "Create a new session, returns { sessionId }",
        },
        example: {
          create: "POST /session/new",
          chat: 'POST /session/{id}/chat { "message": "List files in this project" }',
          stream: 'POST /session/{id}/chat { "message": "...", "stream": true }',
        },
      });
    }

    // Create new session
    if (url.pathname === "/session/new" && request.method === "POST") {
      const sessionId = crypto.randomUUID();
      return Response.json({ sessionId });
    }

    // Route /session/:id/* to the Durable Object
    const match = url.pathname.match(/^\/session\/([^/]+)(\/.*)?$/);
    if (!match) {
      return Response.json({ error: "Not found. Try GET / for API docs." }, { status: 404 });
    }

    const sessionId = match[1];
    const subPath = match[2] || "/";

    // Get or create the DO for this session
    const doId = env.WORKSPACE.idFromName(sessionId);
    const stub = env.WORKSPACE.get(doId);

    // Forward the request to the DO with the sub-path
    const doUrl = new URL(request.url);
    doUrl.pathname = subPath;

    return stub.fetch(new Request(doUrl.toString(), {
      method: request.method,
      headers: request.headers,
      body: request.body,
    }));
  },
};
