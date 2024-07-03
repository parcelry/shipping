import { FastifyError, FastifyInstance } from 'fastify';

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function installErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send(errorBody('not_found', `route ${request.method} ${request.url.split('?')[0]} not found`));
  });

  app.setErrorHandler((err: FastifyError | ApiError, request, reply) => {
    if (err instanceof ApiError) {
      reply.status(err.statusCode).send(errorBody(err.code, err.message));
      return;
    }
    const status = (err as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      // body parse errors, payload too large, ...
      reply.status(status).send(errorBody(status === 400 ? 'bad_request' : 'request_error', err.message));
      return;
    }
    request.log.error({ err }, 'unhandled error');
    reply.status(500).send(errorBody('internal_error', 'internal server error'));
  });
}
