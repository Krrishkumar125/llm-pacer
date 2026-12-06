# Contributing

Thanks for helping build llm-pacer. This guide covers setup, tests, and the parts of the codebase that must stay in sync.

## Setup

Requires Node.js 20 or newer.

```bash
git clone https://github.com/Krrishkumar125/llm-pacer.git
cd llm-pacer
npm install
```

## Checks before a pull request

```bash
npm test
npm run typecheck
npm run build
```

## Redis tests

`test/redis.test.ts` and `test/bullmq.test.ts` are skipped unless Redis is reachable. To run the full suite, start Redis and set:

```bash
REDIS_URL=redis://127.0.0.1:6379 npm test
```

## Stress check

`npm run storm` runs `examples/storm.ts`, a local stress check that hammers the limiter with many concurrent calls. Optional, not part of CI.

## Where things live

- `src/` - pacer, stores, headers, classify, paceJob
- `test/` - the test suite; Redis-backed tests skip when Redis is missing
- `examples/storm.ts` - the storm stress script

## Style

Plain TypeScript, no extra dependencies without discussion. ASCII only; no typographic dashes.

## Pull requests

- Link the issue you fix (`Closes #N`) and say what you verified.
- Keep changes focused; small PRs merge faster.
