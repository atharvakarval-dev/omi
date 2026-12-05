import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface AgentConnection {
  readonly url: string;
  readonly token: string;
}
export type AgentStatus = "stopped" | "starting" | "ready" | "crashed";

/** Owns one loopback-only local-agent process and restarts unexpected exits with a bound. */
export class AgentManager {
  private child?: ChildProcess;
  private connection?: AgentConnection;
  private state: AgentStatus = "stopped";
  private restarts = 0;
  private stopping = false;
  private port = process.env.OMI_AGENT_PORT ?? "4711";

  constructor(
    private readonly cliPath: string,
    private readonly dataDirectory: string,
    private readonly allowlistedOrigins: string,
  ) {}
  status(): { state: AgentStatus; url?: string } {
    return {
      state: this.state,
      ...(this.connection ? { url: this.connection.url } : {}),
    };
  }
  getConnection(): AgentConnection | undefined {
    return this.connection;
  }

  async start(): Promise<AgentConnection> {
    if (this.connection && (await this.isHealthy())) return this.connection;
    if (this.child && this.state === "starting")
      return this.waitForConnection();
    this.stopping = false;
    this.state = "starting";
    const child = spawn(process.execPath, [this.cliPath, "serve"], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        OMI_DATA_DIR: this.dataDirectory,
        OMI_ARTIFACTS_DIRECTORY: resolve(this.dataDirectory, "..", "artifacts"),
        OMI_ARTIFACTS_DATABASE: resolve(
          this.dataDirectory,
          "..",
          "artifacts.sqlite",
        ),
        OMI_FRONTEND_ORIGINS: this.allowlistedOrigins,
        OMI_AGENT_PORT: this.port,
        OMI_FORCE_CPU: process.env.OMI_FORCE_CPU ?? "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    let lineBuffer = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      lineBuffer += text;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const data = JSON.parse(line) as {
            localAgent?: string;
            token?: string;
          };
          if (data.localAgent && data.token)
            this.connection = { url: data.localAgent, token: data.token };
        } catch {
          /* Startup diagnostics are not credentials. */
        }
      }
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      if (text.includes("EADDRINUSE")) this.port = "0";
      if (!this.stopping) console.error("[Omi local agent]", text.trim());
    });
    child.on("error", (error) => {
      this.state = "crashed";
      console.error("Omi local agent process failed to start", error.message);
    });
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.connection = undefined;
      this.state = this.stopping ? "stopped" : "crashed";
      if (!this.stopping && this.restarts < 3) {
        this.restarts++;
        void delay(500 * this.restarts)
          .then(() => this.start())
          .catch((error: unknown) =>
            console.error("Omi agent restart failed", error),
          );
      }
    });
    const connection = await this.waitForConnection();
    this.restarts = 0;
    return connection;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    this.connection = undefined;
    if (!child) {
      this.state = "stopped";
      return;
    }
    await new Promise<void>((done) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done();
      }, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      child.kill("SIGTERM");
    });
    this.child = undefined;
    this.state = "stopped";
  }

  async getModels(): Promise<unknown> {
    const connection = await this.start();
    const response = await fetch(
      `${connection.url}/api/v1/intelligence/models`,
      {
        headers: { Authorization: `Bearer ${connection.token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok)
      throw new Error(`Local model status failed (${response.status}).`);
    return response.json();
  }

  private async waitForConnection(): Promise<AgentConnection> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (this.connection && (await this.isHealthy())) {
        this.state = "ready";
        return this.connection;
      }
      if (!this.child && (this.stopping || this.restarts >= 3)) break;
      await delay(100);
    }
    throw new Error(
      "The local agent did not become ready. Check Omi's local data folder and logs.",
    );
  }
  private async isHealthy(): Promise<boolean> {
    if (!this.connection) return false;
    try {
      const response = await fetch(`${this.connection.url}/api/v1/health`, {
        headers: { Authorization: `Bearer ${this.connection.token}` },
        signal: AbortSignal.timeout(1500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
