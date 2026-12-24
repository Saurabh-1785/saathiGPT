// The one error shape of every endpoint (section 9.1): {"error": {"code", "message"}}.
import type { FastifyError, FastifyInstance } from 'fastify';
import { Refusal, type RefusalCode } from '../chat/refusal.ts';
import { log } from '../log.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const REFUSAL_STATUS: Record<RefusalCode, number> = {
  not_allowed: 403, not_found: 404,
  already_taken: 409, wrong_state: 409, write_in_progress: 409, opted_out: 409, conversation_superseded: 409,
  blocked_text: 422, invalid_date: 422, invalid_pincode: 422,
  tms_unavailable: 502,
};

export function errorHandling(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError | ApiError>(async (error, req, reply) => {
    if (error instanceof ApiError) return reply.status(error.status).send({ error: { code: error.code, message: error.message } });
    if (error instanceof Refusal) return reply.status(REFUSAL_STATUS[error.code]).send({ error: { code: error.code, message: error.message } });
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.status(413).send({ error: { code: 'body_too_large', message: 'The body is over the size limit.' } });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.status(400).send({ error: { code: 'invalid_request', message: 'The request is not valid JSON of the right shape.' } });
    }
    log.error('request_failed', { req_id: req.id, route: req.routeOptions.url ?? 'unknown', error });
    return reply.status(500).send({ error: { code: 'internal_error', message: `Something went wrong. Request id ${req.id}.` } });
  });

  // The default 404 repeats the URL, which may hold a chat token.
  app.setNotFoundHandler(async (_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Not found.' } }));
}
