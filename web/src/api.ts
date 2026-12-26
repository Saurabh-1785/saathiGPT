// The fetch helper of every page, and the chat and demo calls (sections 9.4 and 9.5). The console's
// calls are in ops-api.ts, so the chat page never loads them.

export type From = 'bot' | 'team' | 'me';
export type ChatMessage = { seq: number; from: From; text: string; at: string; client_msg_id?: string };
export type ChatLang = 'en' | 'hinglish' | 'hi' | 'ta';
export type Chat = { brand: string; item: string | null; language: ChatLang; can_write: boolean; writer: 'bot' | 'team'; messages: ChatMessage[] };

// status 0: no answer at all (offline, timeout).
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  // What is wrong with each field of the form that was sent.
  readonly fields: Record<string, string>;
  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const fieldError = (e: unknown, field: string): string | undefined => (e instanceof HttpError ? e.fields[field] : undefined);
// The chat page sends only a text. The server refuses it for one reason: too many characters (400) or, in
// Hindi and Tamil, where a letter takes 3 bytes, too many bytes (413). Sending it again cannot help.
export const isTooLong = (e: unknown): boolean => e instanceof HttpError && (e.status === 400 || e.status === 413);

export async function call<T>(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, timeoutMs = 30_000, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(0, 'offline', 'No answer from the server.');
  }
  const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; fields?: Record<string, string> } } | null;
  if (!res.ok) throw new HttpError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `HTTP ${res.status}`, json?.error?.fields);
  return json as T;
}

export const chatApi = (token: string) => ({
  load: () => call<Chat>('GET', `/api/chat/${token}`),
  since: (after: number) => call<{ messages: ChatMessage[]; last_seq: number; writer: Chat['writer'] }>('GET', `/api/chat/${token}/messages?after=${after}`, undefined, 10_000),
  send: (text: string, clientMsgId: string) =>
    call<{ accepted_seq: number; messages: ChatMessage[] }>('POST', `/api/chat/${token}/messages`, { text, client_msg_id: clientMsgId }),
});

export type DemoRequest = { reason_code: string; language: 'en' | 'hi' | 'ta' | null; customer_name: string };
// `notice` and `city` come only when the TMS could not make a parcel and the chat uses a saved one.
export type DemoResult = { awb: string; chat_url: string; console_url: string; notice?: string; city?: string };

export const createDemo = (body: DemoRequest) => call<DemoResult>('POST', '/api/demo/conversations', body, 45_000);
