import type { NextFunction, Request, Response } from 'express';
import type { RateLimitSnapshot } from '../src/types.ts';

interface BucketConfig {
  windowMs: number;
  maxRequests: number;
}

const GENERAL_CONFIG: BucketConfig = {
  windowMs: 60_000,
  maxRequests: 160,
};

const AI_CONFIG: BucketConfig = {
  windowMs: 60_000,
  maxRequests: 45,
};

const generalBuckets = new Map<string, number[]>();
const aiBuckets = new Map<string, number[]>();

function pruneWindow(timestamps: number[], windowMs: number, now: number): number[] {
  const cutoff = now - windowMs;
  let firstValid = 0;
  while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
    firstValid += 1;
  }
  return firstValid > 0 ? timestamps.slice(firstValid) : timestamps;
}

const MAX_BUCKETS = 2000;

function pruneStore(store: Map<string, number[]>, windowMs: number, now: number) {
  if (store.size <= MAX_BUCKETS) return;
  for (const [k, timestamps] of store.entries()) {
    const pruned = pruneWindow(timestamps, windowMs, now);
    if (pruned.length === 0) {
      store.delete(k);
    } else {
      store.set(k, pruned);
    }
  }
}

export function getClientKey(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || 'local';
  return raw.slice(0, 128);
}

export function getRateLimitSnapshot(clientKey: string): RateLimitSnapshot {
  const now = Date.now();
  const genHits = pruneWindow(generalBuckets.get(clientKey) ?? [], GENERAL_CONFIG.windowMs, now);
  const aiHits = pruneWindow(aiBuckets.get(clientKey) ?? [], AI_CONFIG.windowMs, now);
  generalBuckets.set(clientKey, genHits);
  aiBuckets.set(clientKey, aiHits);

  const oldest = aiHits[0] ?? genHits[0] ?? now;
  const resetInSeconds = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));

  return {
    general_limit: GENERAL_CONFIG.maxRequests,
    general_remaining: Math.max(0, GENERAL_CONFIG.maxRequests - genHits.length),
    ai_limit: AI_CONFIG.maxRequests,
    ai_remaining: Math.max(0, AI_CONFIG.maxRequests - aiHits.length),
    reset_in_seconds: resetInSeconds,
  };
}

export function createRateLimiter(options: {
  tier: 'general' | 'ai';
  onRateLimited?: () => void;
}) {
  const config = options.tier === 'ai' ? AI_CONFIG : GENERAL_CONFIG;
  const store = options.tier === 'ai' ? aiBuckets : generalBuckets;

  return (req: Request, res: Response, next: NextFunction) => {
    const key = getClientKey(req);
    const now = Date.now();
    pruneStore(store, config.windowMs, now);
    const hits = pruneWindow(store.get(key) ?? [], config.windowMs, now);

    if (hits.length >= config.maxRequests) {
      const oldest = hits[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + config.windowMs - now) / 1000));
      store.set(key, hits);

      res.setHeader('X-RateLimit-Limit', String(config.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('X-RateLimit-Reset', String(retryAfterSeconds));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      options.onRateLimited?.();

      res.status(429).json({
        error: `Rate limit exceeded (${config.maxRequests} requests per minute). Please retry in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
      return;
    }

    hits.push(now);
    store.set(key, hits);

    const remaining = Math.max(0, config.maxRequests - hits.length);
    const oldest = hits[0] ?? now;
    const resetSeconds = Math.max(1, Math.ceil((oldest + config.windowMs - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(config.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetSeconds));
    next();
  };
}
