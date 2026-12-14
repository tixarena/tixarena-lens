import type { Request, Response, NextFunction } from "express";
import { randomBytes, timingSafeEqual } from "crypto";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { c } from "./console-theme.js";

// ── Gateway Auth Middleware ──────────────────────────────────────────
// The key is MANDATORY. The original version let anyone on the network (and
// any website open in your browser) use all your MCP tools when no key was set.
// Key source: GATEWAY_API_KEY in .env, otherwise one is generated on first run
// and saved to ~/.claude/channels/tixarena-lens/.gateway-key (owner-only).

function loadOrCreateGatewayKey(): string {
  const fromEnv = process.env.GATEWAY_API_KEY || "";
  if (fromEnv) {
    if (fromEnv.length < 24) {
      console.error(c.error("GATEWAY_API_KEY is too short (minimum 24 characters). Refusing to start."));
      process.exit(1);
    }
    return fromEnv;
  }
  const dir = join(homedir(), ".claude", "channels", "tixarena-lens");
  const file = join(dir, ".gateway-key");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 24) return existing;
  } catch {}
  const key = randomBytes(24).toString("hex");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, key, { mode: 0o600 });
  console.log(c.warn(`[Auth] Generated a gateway key in ${file} — put it in the iOS app (Channel Token field).`));
  return key;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export const GATEWAY_KEY = loadOrCreateGatewayKey();

export function hasValidGatewayKey(req: Request): boolean {
  const header = req.headers["x-gateway-key"];
  if (typeof header === "string" && safeEqual(header, GATEWAY_KEY)) return true;
  const auth = req.headers["authorization"];
  return typeof auth === "string" && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), GATEWAY_KEY);
}

export function gatewayAuth() {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Health endpoint is public, but only returns details to authenticated callers
    if (req.path === "/health" || req.path === "/") {
      next();
      return;
    }

    if (hasValidGatewayKey(req)) {
      next();
      return;
    }

    console.log(
      c.warn(`[Auth] Rejected request to ${req.path} — invalid or missing X-Gateway-Key`)
    );
    res.status(401).json({ error: "Unauthorized — provide X-Gateway-Key header" });
  };
}

// ── Rate Limiter / Request Queue ─────────────────────────────────────
// Prevents concurrent Claude API calls from racing.
// Queues requests and processes them one at a time.

export class RequestQueue {
  private queue: Array<{
    execute: () => Promise<void>;
    resolve: () => void;
  }> = [];
  private running = false;
  private maxConcurrent: number;
  private activeCount = 0;

  constructor(maxConcurrent: number = 1) {
    this.maxConcurrent = maxConcurrent;
  }

  async enqueue<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = async () => {
        try {
          const result = await fn();
          resolve(result);
        } catch (err) {
          reject(err);
        }
      };

      this.queue.push({
        execute,
        resolve: () => {},
      });

      this.processQueue();
    });
  }

  private async processQueue(): Promise<void> {
    if (this.activeCount >= this.maxConcurrent) return;
    const item = this.queue.shift();
    if (!item) return;

    this.activeCount++;
    try {
      await item.execute();
    } finally {
      this.activeCount--;
      this.processQueue();
    }
  }

  get pending(): number {
    return this.queue.length;
  }

  get active(): number {
    return this.activeCount;
  }
}

// ── Simple Rate Limiter ──────────────────────────────────────────────
// Limits requests per IP per window. Prevents abuse if gateway is exposed.

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export function rateLimiter(
  maxRequests: number = 30,
  windowMs: number = 60_000
) {
  const clients = new Map<string, RateLimitEntry>();

  // Cleanup old entries every minute
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of clients) {
      if (now > entry.resetAt) clients.delete(key);
    }
  }, windowMs);

  return (req: Request, res: Response, next: NextFunction): void => {
    // Skip rate limiting for health checks
    if (req.path === "/health" || req.path === "/") {
      next();
      return;
    }

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    let entry = clients.get(ip);

    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      clients.set(ip, entry);
    }

    entry.count++;

    // Set rate limit headers
    res.setHeader("X-RateLimit-Limit", maxRequests);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, maxRequests - entry.count));
    res.setHeader("X-RateLimit-Reset", Math.ceil(entry.resetAt / 1000));

    if (entry.count > maxRequests) {
      console.log(c.warn(`[RateLimit] ${ip} exceeded ${maxRequests} req/${windowMs / 1000}s`));
      res.status(429).json({
        error: "Too many requests — try again later",
        retryAfter: Math.ceil((entry.resetAt - now) / 1000),
      });
      return;
    }

    next();
  };
}
