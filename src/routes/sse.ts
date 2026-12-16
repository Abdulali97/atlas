import type { FastifyInstance } from 'fastify';
import type { Deps } from '../http.ts';
import { sseHandler } from '../realtime/sse.ts';

export function sseRoutes(app: FastifyInstance, deps: Deps): void {
  app.get('/api/stream', (req, reply) => {
    reply.hijack();
    sseHandler(req, reply, deps);
  });
}