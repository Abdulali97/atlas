import type { Deps } from '../http.ts';
import { subscribe } from './bus.ts';
import { unauthorized } from '../errors.ts';
import { validateSessionToken, SESSION_COOKIE } from '../sessions.ts';

/**
 * Server-sent events hub. Each authenticated client opens GET /api/stream and
 * receives org-scoped events pushed by services after mutations. Heartbeats
 * keep proxies from dropping idle connections.
 */
export function sseHandler(req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply, deps: Deps): void {
  const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  const session = validateSessionToken(deps.db, deps.clock, cookie, deps.config.idleTtlMs);
  if (!session) throw unauthorized();

  void reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  reply.raw.write(`retry: 3000\n\n`);
  reply.raw.write(`event: ready\ndata: ${JSON.stringify({ orgId: session.orgId, at: deps.clock.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    reply.raw.write(`: hb ${Date.now()}\n\n`);
  }, 20_000);

  const unsubscribe = subscribe(session.orgId, (ev) => {
    reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  });

  const cleanup = () => {
    clearInterval(heartbeat);
    unsubscribe();
    try {
      reply.raw.end();
    } catch {
      /* socket already gone */
    }
  };
  req.raw.on('close', cleanup);
}