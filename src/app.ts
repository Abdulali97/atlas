import '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import type { Deps } from './http.ts';
import { AppError } from './errors.ts';
import { authRoutes } from './routes/auth.ts';
import { adminRoutes } from './routes/admin.ts';
import { assetRoutes } from './routes/assets.ts';
import { incidentRoutes } from './routes/incidents.ts';
import { incidentActionRoutes } from './routes/incidents-actions.ts';
import { workOrderRoutes } from './routes/workorders.ts';
import { inventoryRoutes } from './routes/inventory.ts';
import { slaRoutes } from './routes/sla.ts';
import { auditRoutes } from './routes/audit.ts';
import { analyticsRoutes } from './routes/analytics.ts';
import { sseRoutes } from './routes/sse.ts';
import { registerJobHandlers } from './jobs/workers.ts';

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: 256 * 1024,
    trustProxy: false,
  });

  await app.register(cookie, { secret: 'atlas-csrf-cookie-signing' });

  // Request correlation id on every response.
  app.addHook('onSend', (req, reply, payload, done) => {
    reply.header('X-Request-Id', req.id);
    void payload;
    done();
  });

  // Central error handler: AppError (4xx) exposes its message; anything else
  // is a generic 500 and only logged server-side.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const errorBody: Record<string, unknown> = {
        code: err.code,
        message: err.expose ? err.message : 'Internal error',
        requestId: req.id,
      };
      if (err.expose && err.details !== undefined) errorBody.details = err.details;
      return reply.code(err.status).send({ error: errorBody });
    }
    console.error(`[atlas] unhandled error (request ${req.id}):`, err);
    return reply.code(500).send({
      error: { code: 'internal_error', message: 'Internal error', requestId: req.id },
    });
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    time: new Date(deps.clock.now()).toISOString(),
    version: '1.0.0',
  }));

  // ---- API routes ----
  authRoutes(app, deps);
  adminRoutes(app, deps);
  assetRoutes(app, deps);
  incidentRoutes(app, deps);
  incidentActionRoutes(app, deps);
  workOrderRoutes(app, deps);
  inventoryRoutes(app, deps);
  slaRoutes(app, deps);
  auditRoutes(app, deps);
  analyticsRoutes(app, deps);
  sseRoutes(app, deps);

  // ---- Static frontend (production build) ----
  const dist = deps.config.clientDist;
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.raw.url?.startsWith('/api/')) {
        return reply.code(404).send({ error: { code: 'not_found', message: 'Not found', requestId: req.id } });
      }
      // SPA fallback: serve index.html for client-side routes.
      return reply.type('text/html').send(fs.readFileSync(path.join(dist, 'index.html')));
    });
  } else {
    app.setNotFoundHandler((req, reply) => {
      reply.code(404).send({
        error: {
          code: 'not_found',
          message: 'Not found. (Frontend not built — run `npm run build`, or use the API directly.)',
          requestId: req.id,
        },
      });
    });
  }

  // Wire durable job handlers (SLA checks, escalation, low stock, cleanup).
  registerJobHandlers();

  return app;
}