import type { Pacer, RunOptions } from './pacer.js';
import { readUsage } from './usage.js';

export interface PaceFetchResult<T> {
  body: T;
  headers: Headers;
}

export interface PaceFetchOptions<T> extends RunOptions<PaceFetchResult<T>> {
  init?: RequestInit;
  fetch?: typeof fetch;
}

/** Pace a JSON request, retrying it through the same shared budget. */
export function paceFetch<T = unknown>(
  pacer: Pacer,
  input: RequestInfo | URL,
  options: PaceFetchOptions<T> = {},
): Promise<PaceFetchResult<T>> {
  const { init, fetch: send = fetch, usage, headers, signal, ...run } = options;
  const request = new Request(input, signal ? { ...init, signal } : init);

  return pacer.run(async () => {
    const response = await send(request.clone());
    if (!response.ok) {
      const payload = await response.json().catch(() => undefined) as
        | { error?: { message?: unknown } }
        | undefined;
      const message = payload?.error?.message;
      throw Object.assign(new Error(typeof message === 'string' ? message : response.statusText || `HTTP ${response.status}`), {
        status: response.status,
        headers: response.headers,
        error: payload?.error,
      });
    }
    let body: T;
    try {
      body = await response.json() as T;
    } catch (cause) {
      const contentType = response.headers.get('content-type') || 'unknown';
      const targetUrl = response.url || request.url;
      throw Object.assign(
        new Error(
          `Expected JSON response from ${targetUrl} (HTTP ${response.status}, content-type: ${contentType})`,
          { cause },
        ),
        {
          status: response.status,
          headers: response.headers,
        },
      );
    }
    return { body, headers: response.headers };
  }, {
    ...run,
    signal: request.signal,
    usage: usage ?? (({ body }) => {
      const tokens = (body as { usage?: { total_tokens?: unknown } } | null)?.usage?.total_tokens;
      return readUsage(body) ?? (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : undefined);
    }),
    headers: headers ?? ((result) => result.headers),
  });
}
