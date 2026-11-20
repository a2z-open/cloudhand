import assert from 'node:assert/strict';
import test from 'node:test';
import { chatModels, createModelCatalog, infer } from './inference.mjs';

test('catalog caches verified fallback and preserves a last known empty catalog on discovery failures', async () => {
  let time = 10;
  let calls = 0;
  const getModels = createModelCatalog(chatModels, async () => {
    calls++;
    if (calls === 2) return ['embedding-only'];
    throw new Error('offline');
  }, () => time);
  assert.deepEqual(await getModels(), chatModels);
  assert.deepEqual(await getModels(), chatModels);
  assert.equal(calls, 1);
  time += 16_000;
  assert.deepEqual(await getModels(), []);
  time += 61_000;
  assert.deepEqual(await getModels(), []);
  assert.equal(calls, 3);
});

test('inference sends research report constraints and maps provider finish reasons', async (t) => {
  const previous = process.env.AKAMAI_INFERENCE_API_KEY;
  process.env.AKAMAI_INFERENCE_API_KEY = 'fixture';
  t.after(() => {
    if (previous === undefined) delete process.env.AKAMAI_INFERENCE_API_KEY;
    else process.env.AKAMAI_INFERENCE_API_KEY = previous;
  });
  const agent = { name: 'Researcher', instructions: 'Compare candidates.' };
  const input = 'Metadata followed by the user brief';
  for (const finishReason of ['length', 'stop', undefined]) {
    const researchReport = finishReason === 'length';
    const result = await infer({ agent, input, researchReport }, async (_url, options) => {
      const { messages } = JSON.parse(options.body);
      const [system, user] = messages;
      assert.deepEqual(user, { role: 'user', content: input });
      assert.equal(system.content.includes('Return only one JSON object'), researchReport);
      assert.equal(system.content.includes('Only listed README records have been reviewed.'), researchReport);
      return Response.json({
        choices: [{ message: { content: ' Reply ' }, finish_reason: finishReason }],
        usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
      });
    });
    assert.deepEqual(result, {
      output: 'Reply',
      usage: { input: 15, output: 5, total: 20 },
      ...(finishReason && { finishReason }),
    });
  }
  const image = { mediaType: 'image/png', base64: 'aW1hZ2U=' };
  const history = [{ role: 'user', content: 'Previous prompt' }];
  await infer({ agent, input, image, history }, async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    assert.deepEqual(messages.slice(1), [
      ...history,
      { role: 'user', content: [
        { type: 'text', text: input },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } },
      ] },
    ]);
    return Response.json({ choices: [{ message: { content: 'The screenshot shows a circle.' } }] });
  });
});
