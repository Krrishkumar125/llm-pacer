/**
 * Pace OpenAI chat completions with plain fetch (no SDK needed).
 *   OPENAI_API_KEY=... REDIS_URL=redis://127.0.0.1:6379 npx tsx examples/openai-fetch.ts
 */
import { Redis } from 'ioredis';
import { createPacer, estimateTokens, paceFetch } from '../src/index.js';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
// Use the limits shown for your org and model on the provider dashboard.
const pacer = createPacer({ name: 'openai:gpt-4o-mini', redis, limits: { rpm: 500, tpm: 200_000, concurrency: 20 } });

async function ask(question: string) {
  const messages = [{ role: 'user', content: question }];
  const max_tokens = 300;
  return paceFetch(pacer, 'https://api.openai.com/v1/chat/completions', {
    init: {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o-mini', messages, max_tokens }),
    },
    tokens: estimateTokens(messages, { maxOutputTokens: max_tokens }),
    retries: 3,
  });
}

const out = await ask('Say hello in five words.');
console.log(JSON.stringify(out.body, null, 2));
await redis.quit();
