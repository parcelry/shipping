import { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../../auth/hooks';
import { ApiDeps } from '../app';

export function carrierRoutes(deps: ApiDeps): FastifyPluginAsync {
  return async (app) => {
    app.addHook('onRequest', requireUser(deps.jwtSecret));

    app.get('/carriers', async () => {
      const items = deps.listCarriers().map((c) => ({
        code: c.code,
        name: c.name,
        services: c.services.map((s) => ({ code: s.code, name: s.name, serviceLevel: s.serviceLevel })),
      }));
      return { items, total: items.length };
    });
  };
}
