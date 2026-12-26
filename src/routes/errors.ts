// The one error shape of every endpoint (section 9.1): {"error": {"code", "message"}}. When an input of a
// form is wrong there is also "fields": what is wrong with each field, in words the page shows beside it.
// The test hooks never send it.
import type { FastifyError, FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { Refusal, type RefusalCode } from '../chat/refusal.ts';
import { log } from '../log.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Fields | undefined;

  constructor(status: number, code: string, message: string, fields?: Fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

type Fields = Record<string, string>;

// A body or query of the right shape, or a 400 that names every wrong field.
export function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const fields: Fields = {};
  for (const issue of result.error.issues) fields[String(issue.path[0] ?? 'the body')] ??= issue.message;
  throw new ApiError(400, 'invalid_request', `Missing or not valid: ${Object.keys(fields).join(', ')}.`, fields);
}

const REFUSAL_STATUS: Record<RefusalCode, number> = {
  not_allowed: 403, not_found: 404,
  already_taken: 409, wrong_state: 409, write_in_progress: 409, opted_out: 409, conversation_superseded: 409,
  blocked_text: 422, invalid_date: 422, invalid_pincode: 422,
  tms_unavailable: 502,
};
// The field a rule refused.
const REFUSAL_FIELD: Partial<Record<RefusalCode, string>> = { blocked_text: 'text', invalid_date: 'date', invalid_pincode: 'pincode' };

const answer = (code: string, message: string, fields?: Fields) => ({ error: { code, message, ...(fields ? { fields } : {}) } });

export function errorHandling(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError | ApiError>(async (error, req, reply) => {
    if (error instanceof ApiError) return reply.status(error.status).send(answer(error.code, error.message, error.fields));
    if (error instanceof Refusal) {
      const field = REFUSAL_FIELD[error.code];
      return reply.status(REFUSAL_STATUS[error.code]).send(answer(error.code, error.message, field ? { [field]: error.message } : undefined));
    }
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
