import { FastifyPluginAsync } from 'fastify';
import { ApiDeps } from '../app';
import { errorBody } from '../errors';

export function healthRoutes(deps: Pick<ApiDeps, 'ready'>): FastifyPluginAsync {
  return async (app) => {
    app.get('/healthz', { logLevel: 'warn' }, async () => ({ status: 'ok' }));

    app.get('/readyz', { logLevel: 'warn' }, async (_request, reply) => {
      try {
        await deps.ready();
        return { status: 'ok' };
      } catch (err) {
        return reply.status(503).send(errorBody('not_ready', (err as Error).message));
      }
    });
  };
}
