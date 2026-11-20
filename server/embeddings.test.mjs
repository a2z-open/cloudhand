import assert from 'node:assert/strict';
import test from 'node:test';
import { EmbeddingError, embedTexts } from './embeddings.mjs';

test('requests Akamai embeddings and restores provider response order', async t => {
  const previous = process.env.AKAMAI_INFERENCE_API_KEY;
  process.env.AKAMAI_INFERENCE_API_KEY = 'synthetic-key';
  t.after(() => {
    if (previous === undefined) delete process.env.AKAMAI_INFERENCE_API_KEY;
    else process.env.AKAMAI_INFERENCE_API_KEY = previous;
  });
  const input = ['Search phrase', 'Previous prompt'];
  const vectors = await embedTexts(input, async (url, options) => {
    assert.equal(url, 'https://api.akamai-inference.com/v1/embeddings');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), {
      model: 'qwen3-embedding-8b', input, encoding_format: 'float',
    });
    return Response.json({ data: [
      { index: 1, embedding: [0, 2] },
      { index: 0, embedding: [3, 0] },
    ] });
  });
  assert.deepEqual(vectors, [[1, 0], [0, 1]]);
});

test('rejects malformed embedding batches and surfaces throttling', async t => {
  const previous = process.env.AKAMAI_INFERENCE_API_KEY;
  process.env.AKAMAI_INFERENCE_API_KEY = 'synthetic-key';
  t.after(() => {
    if (previous === undefined) delete process.env.AKAMAI_INFERENCE_API_KEY;
    else process.env.AKAMAI_INFERENCE_API_KEY = previous;
  });
  const input = ['Search phrase', 'Previous prompt'];
  const first = { index: 0, embedding: [3, 0] };
  for (const malformed of [
    [first],
    [first, first],
    [first, { index: 3, embedding: [1, 0] }],
    [first, { index: 1, embedding: [2] }],
    [first, { index: 1, embedding: [null, 0] }],
    [first, { index: 1, embedding: [0, 0] }],
  ]) {
    await assert.rejects(embedTexts(input, async () => Response.json({ data: malformed })), /embedding/);
  }
  await assert.rejects(embedTexts(input, async () => new Response(null, { status: 429 })),
    error => error instanceof EmbeddingError && error.status === 429);
});
