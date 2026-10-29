import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer, type SessionHost } from "../mcp/tools.js";

/**
 * MCP over Streamable HTTP on 127.0.0.1, serving the document open in the
 * editor. Claude connects with:
 *   claude mcp add --transport http scriptwright-live http://127.0.0.1:<port>/mcp
 */
export class LiveMcp {
  private http: Server | null = null;
  private transports = new Map<string, StreamableHTTPServerTransport>();
  private lastSeen = new Map<string, number>();
  private sweeper: NodeJS.Timeout | null = null;
  port = 0;
  onClientsChanged: (count: number) => void = () => {};

  constructor(private host: SessionHost) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  /** Clients active in the last 10 minutes (HTTP clients often never say goodbye). */
  get clients(): number {
    const cutoff = Date.now() - 10 * 60_000;
    return [...this.lastSeen.values()].filter((t) => t >= cutoff).length;
  }

  private touch(id: string) {
    const before = this.clients;
    this.lastSeen.set(id, Date.now());
    if (this.clients !== before) this.onClientsChanged(this.clients);
  }

  /** Close sessions idle for an hour and refresh the active count. */
  private sweep() {
    const cutoff = Date.now() - 60 * 60_000;
    for (const [id, t] of this.lastSeen) {
      if (t >= cutoff) continue;
      this.transports.get(id)?.close().catch(() => {});
      this.transports.delete(id);
      this.lastSeen.delete(id);
    }
    this.onClientsChanged(this.clients);
  }

  async start(preferred = 7331): Promise<number> {
    for (let port = preferred; port < preferred + 20; port++) {
      try {
        await this.listen(port);
        this.port = port;
        this.sweeper = setInterval(() => this.sweep(), 60_000);
        this.sweeper.unref();
        return port;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
      }
    }
    throw new Error("No free port for the live MCP server");
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res, port).catch((err) => {
          if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: String(err) }, id: null }));
        });
      });
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        this.http = server;
        resolve();
      });
    });
  }

  private async handle(req: IncomingMessage, res: import("node:http").ServerResponse, port: number): Promise<void> {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const body = req.method === "POST" ? await readJson(req) : undefined;
    let transport = sessionId ? this.transports.get(sessionId) : undefined;
    if (!transport) {
      if (req.method !== "POST" || !isInitializeRequest(body)) {
        res.writeHead(sessionId ? 404 : 400, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "No valid MCP session" }, id: null }));
        return;
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableDnsRebindingProtection: true,
        allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
        onsessioninitialized: (id) => {
          this.transports.set(id, created);
          this.touch(id);
        },
      });
      created.onclose = () => {
        if (created.sessionId) {
          this.transports.delete(created.sessionId);
          this.lastSeen.delete(created.sessionId);
        }
        this.onClientsChanged(this.clients);
      };
      await createMcpServer(this.host).connect(created);
      transport = created;
    } else if (sessionId) {
      this.touch(sessionId);
    }
    await transport.handleRequest(req, res, body);
  }

  async stop(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    for (const t of this.transports.values()) await t.close().catch(() => {});
    this.transports.clear();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) {
        reject(new Error("Request too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}
