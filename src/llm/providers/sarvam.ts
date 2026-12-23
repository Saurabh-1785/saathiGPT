// Sarvam chat completions (section 7.7). One request, no retry. Bodies are never logged.
import type { Provider, ProviderReply } from '../client.ts';

const URL = 'https://api.sarvam.ai/v1/chat/completions';

type Reply = {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null };
};

export function createSarvam(o: { apiKey: string; model: string; fetch?: typeof fetch }): Provider {
  const doFetch = o.fetch ?? fetch;
  return {
    name: 'sarvam',
    model: o.model,
    async complete({ system, user, schema, timeoutMs }): Promise<ProviderReply> {
      let res: Response;
      let body: Reply;
      try {
        res = await doFetch(URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'api-subscription-key': o.apiKey },
          body: JSON.stringify({
            model: o.model,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            temperature: 0,
            max_tokens: 300,
            response_format: { type: 'json_schema', json_schema: { name: 'ndr_labels', strict: true, schema } },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          await res.body?.cancel();
          return { kind: 'http_error', status: res.status };
        }
        body = (await res.json()) as Reply;
      } catch (e) {
        if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { kind: 'timeout' };
        return { kind: 'http_error', status: 0 };
      }
      const choice = body.choices?.[0];
      const u = body.usage ?? {};
      const usage = { input: u.prompt_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, output: u.completion_tokens ?? 0 };
      const refusal = choice?.message?.refusal ?? (choice?.finish_reason === 'content_filter' ? 'content_filter' : null);
      return { kind: 'ok', content: choice?.message?.content ?? '', refusal, usage };
    },
  };
}
