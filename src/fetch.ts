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
  // Node's own TypeError for these inputs quotes the full URL, credentials and query included.
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined;
  if (href !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      throw new TypeError('Failed to parse URL from the request input');
    }
    if (parsed.username || parsed.password) {
      throw new TypeError('Request cannot be constructed from a URL that includes credentials');
    }
  }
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
      // Only the origin: the path, query, credentials and fragment can carry secrets.
      const target = describeOrigin(response.url || request.url);
      throw Object.assign(
        new Error(
          `Expected JSON response from ${target} (HTTP ${response.status}, content-type: ${contentType})`,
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

function describeOrigin(url: string): string {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? 'the provider' : origin;
  } catch {
    return 'the provider';
  }
}
