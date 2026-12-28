import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createPacer, MemoryStore, paceFetch } from '../src/index.js';

const url = 'https://provider.example/v1/generate';
const createTestPacer = () => createPacer({
  name: 'fetch',
  store: new MemoryStore(() => 1000),
  limits: { rpm: 10, tpm: 100 },
});

it('settles the real usage and exposes the observed headers', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(
    { usage: { total_tokens: 7 } },
    { headers: { 'x-ratelimit-remaining-requests': '3' } },
  ));

  const result = await paceFetch(pacer, url, { fetch: mock, tokens: 40 });

  expect(result.body).toEqual({ usage: { total_tokens: 7 } });
  expect(result.headers.get('x-ratelimit-remaining-requests')).toBe('3');
  expect(await pacer.status()).toMatchObject({ tokensLeft: 93, requestsLeft: 3 });
});

it('honors Retry-After and replays the request body on a permitted retry', async () => {
  let now = 1000;
  const pacer = createPacer({ name: 'retry', store: new MemoryStore(() => now), limits: { rpm: 10 } });
  const pause = pacer.pause.bind(pacer);
  const observedPause = vi.spyOn(pacer, 'pause').mockImplementation(async (ms) => {
    await pause(ms);
    now += ms;
  });
  const bodies: string[] = [];
  const mock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    bodies.push(await (input as Request).text());
    return bodies.length === 1
      ? new Response('Temporarily limited', { status: 429, headers: { 'retry-after': '2' } })
      : Response.json({ ok: true });
  });
  const request = new Request(url, { method: 'POST', body: '{"prompt":"example"}' });

  const result = await paceFetch(pacer, request, { fetch: mock, retries: 1 });

  expect(result.body).toEqual({ ok: true });
  expect(bodies).toEqual(['{"prompt":"example"}', '{"prompt":"example"}']);
  expect(observedPause).toHaveBeenCalledExactlyOnceWith(2000);
});

it('does not retry exhausted quota even when retries are available', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ error: { code: 'insufficient_quota', message: 'Quota exhausted' } }, { status: 429 }),
  );

  await expect(paceFetch(pacer, url, { fetch: mock, retries: 2 })).rejects.toMatchObject({
    status: 429,
    message: 'Quota exhausted',
  });
  expect(mock).toHaveBeenCalledTimes(1);
});

it('accepts usage and header readers for other provider response shapes', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ credits: 9, requestsRemaining: 4 }),
  );

  await paceFetch<{ credits: number; requestsRemaining: number }>(pacer, url, {
    fetch: mock,
    tokens: 40,
    usage: ({ body }) => body.credits,
    headers: ({ body }) => ({ 'x-ratelimit-remaining-requests': String(body.requestsRemaining) }),
  });

  expect(await pacer.status()).toMatchObject({ tokensLeft: 91, requestsLeft: 4 });
});

it('throws a descriptive error when a 2xx response is not valid JSON', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response('<html>gateway page</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
  );

  let caught: unknown;
  try {
    await paceFetch(pacer, url, { fetch: mock, retries: 0 });
  } catch (err) {
    caught = err;
  }

  expect(caught).toBeInstanceOf(Error);
  const error = caught as Error & { status?: number; headers?: Headers; cause?: unknown };
  expect(error.message).toBe(
    'Expected JSON response from https://provider.example (HTTP 200, content-type: text/html; charset=utf-8)',
  );
  expect(error.message).toContain('text/html; charset=utf-8');
  expect(error.status).toBe(200);
  expect(error.cause).toBeInstanceOf(Error);
});

const htmlResponse = () =>
  new Response('<html>gateway page</html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected the call to reject');
}

function errorText(error: Error): string {
  return `${error.stack ?? error.message} ${String(error.cause ?? '')}`;
}

it('leaves the query and fragment out of the JSON parse error for a mock response', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockImplementation(async () => htmlResponse());

  const error = await rejection(paceFetch(
    pacer,
    `${url}?key=QUERYMARK&api_key=SECOND#FRAGMENTMARK`,
    { fetch: mock, retries: 0 },
  ));

  expect(error.message).toBe(
    'Expected JSON response from https://provider.example (HTTP 200, content-type: text/html; charset=utf-8)',
  );
  expect(errorText(error)).not.toMatch(/QUERYMARK|SECOND|FRAGMENTMARK/);
  expect((error as Error & { status?: number }).status).toBe(200);
});

it('leaves query values out of the JSON parse error after a redirect', async () => {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/start')) {
      res.writeHead(302, { location: '/final?key=REDIRECTMARK' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>gateway page</html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const error = await rejection(paceFetch(
      createTestPacer(),
      `http://127.0.0.1:${port}/start?key=QUERYMARK#FRAGMENTMARK`,
      { retries: 0 },
    ));

    expect(error.message).toBe(
      `Expected JSON response from http://127.0.0.1:${port} (HTTP 200, content-type: text/html)`,
    );
    expect(errorText(error)).not.toMatch(/QUERYMARK|REDIRECTMARK|FRAGMENTMARK/);
  } finally {
    server.close();
  }
});

it('rejects a URL with credentials without repeating the URL', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockImplementation(async () => htmlResponse());

  for (const input of [
    'https://user:PASSWORDMARK@provider.example/v1/generate?key=QUERYMARK#FRAGMENTMARK',
    new URL('https://user:PASSWORDMARK@provider.example/v1/generate?key=QUERYMARK'),
  ]) {
    let caught: unknown;
    try {
      await paceFetch(pacer, input, { fetch: mock, retries: 0 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(TypeError);
    expect((caught as Error).message).toBe('Request cannot be constructed from a URL that includes credentials');
    expect(errorText(caught as Error)).not.toMatch(/PASSWORDMARK|QUERYMARK|FRAGMENTMARK/);
  }
  expect(mock).not.toHaveBeenCalled();
});

it('rejects an unparsable URL without repeating the input', async () => {
  const pacer = createTestPacer();
  const mock = vi.fn<typeof fetch>().mockImplementation(async () => htmlResponse());

  let caught: unknown;
  try {
    await paceFetch(pacer, 'http://[bad?key=QUERYMARK', { fetch: mock, retries: 0 });
  } catch (err) {
    caught = err;
  }

  expect(caught).toBeInstanceOf(TypeError);
  expect((caught as Error).message).toBe('Failed to parse URL from the request input');
  expect(errorText(caught as Error)).not.toContain('QUERYMARK');
  expect(mock).not.toHaveBeenCalled();
});
