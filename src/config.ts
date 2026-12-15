import { fileURLToPath } from 'node:url';
import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  clientDist: string;
  sessionTtlMs: number;
  idleTtlMs: number;
  loginRateLimit: { windowMs: number; max: number };
  jobPollMs: number;
  jobStaleMs: number;
  isProd: boolean;
}

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, '..');

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const cfg: Config = {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.ATLAS_DB ?? path.join(repoRoot, 'data', 'atlas.db'),
    clientDist: path.join(repoRoot, 'client', 'dist'),
    sessionTtlMs: Number(env.ATLAS_SESSION_TTL_MS ?? 8 * 60 * 60 * 1000), // 8h absolute
    idleTtlMs: Number(env.ATLAS_IDLE_TTL_MS ?? 60 * 60 * 1000), // 1h idle
    loginRateLimit: {
      windowMs: Number(env.ATLAS_LOGIN_WINDOW_MS ?? 5 * 60 * 1000),
      max: Number(env.ATLAS_LOGIN_MAX ?? 10),
    },
    jobPollMs: Number(env.ATLAS_JOB_POLL_MS ?? 1000),
    jobStaleMs: Number(env.ATLAS_JOB_STALE_MS ?? 60_000),
    isProd: (env.NODE_ENV ?? 'development') === 'production',
    ...overrides,
  };
  return cfg;
}