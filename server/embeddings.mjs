import { localCodexModel } from './local-codex.mjs';
import { inferenceConfigured } from './inference.mjs';

const embeddingModel = 'qwen3-embedding-8b';
const maxSources = 24;
const maxPromptLength = 2_000;
export const maxQueryLength = 400;
const embeddingTimeout = 18_000;

export class EmbeddingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function unitVector(vector) {
  if (!Array.isArray(vector) || vector.length === 0 || vector.length > 8192 || !vector.every(Number.isFinite)) {
    throw new Error('Akamai returned an invalid embedding vector.');
  }
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('Akamai returned an invalid embedding norm.');
  return vector.map(value => value / norm);
}

export async function embedTexts(input, fetcher = fetch) {
  if (!inferenceConfigured()) throw new EmbeddingError(503, 'Akamai Inference is not configured.');
  const response = await fetcher('https://api.akamai-inference.com/v1/embeddings', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.AKAMAI_INFERENCE_API_KEY.trim()}`,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(embeddingTimeout),
    body: JSON.stringify({ model: embeddingModel, input, encoding_format: 'float' }),
  });
  if (response.status === 429) throw new EmbeddingError(429, 'Akamai is rate limiting conversation search. Try again shortly.');
  if (!response.ok) throw new Error(`Akamai embeddings returned HTTP ${response.status}.`);
  const { data } = await response.json();
  if (!Array.isArray(data) || data.length !== input.length) {
    throw new Error('Akamai returned the wrong number of embeddings.');
  }
  const vectors = Array(input.length).fill(null);
  for (const entry of data) {
    const { index, embedding } = entry ?? {};
    if (!Number.isInteger(index) || index < 0 || index >= vectors.length || vectors[index]) {
      throw new Error('Akamai returned invalid embedding indices.');
    }
    vectors[index] = unitVector(embedding);
  }
  if (!vectors.every(vector => vector.length === vectors[0].length)) {
    throw new Error('Akamai returned inconsistent embedding dimensions.');
  }
  return vectors;
}

function filenames(text) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}_.-]+\.[\p{L}\p{N}]{1,12}(?![\p{L}\p{N}_-])/gu) ?? []);
}

export function createRunSearch(db, recentRunLimit, embed = embedTexts) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_embeddings (
      run_id TEXT NOT NULL,
      model TEXT NOT NULL,
      vector TEXT NOT NULL,
      PRIMARY KEY (run_id, model)
    );
  `);
  const sources = db.prepare(`
    WITH visible_runs AS (
      SELECT seq, task_id, status, tool FROM runs WHERE model_id IS NOT '${localCodexModel.id}' ORDER BY seq DESC LIMIT ?
    ), recent AS (
      SELECT MAX(seq) AS seq FROM visible_runs
        WHERE status = 'complete' AND tool IS NULL
        GROUP BY task_id
        ORDER BY seq DESC LIMIT ?
    )
    SELECT runs.id, runs.task_id, runs.input, run_embeddings.vector
      FROM recent JOIN runs ON runs.seq = recent.seq
      LEFT JOIN run_embeddings ON run_embeddings.run_id = runs.id AND run_embeddings.model = ?
      ORDER BY runs.seq DESC
  `);
  const cache = db.prepare('INSERT OR REPLACE INTO run_embeddings (run_id, model, vector) VALUES (?, ?, ?)');
  const prune = db.prepare('DELETE FROM run_embeddings WHERE run_id NOT IN (SELECT id FROM runs ORDER BY seq DESC LIMIT ?)');
  let pending;

  async function search(query) {
    const rows = sources.all(recentRunLimit, maxSources, embeddingModel);
    if (!rows.length) return { matches: [], searched: 0 };

    const queryPrompt = `Instruct: Given a search query, retrieve relevant previous conversation prompts.\nQuery: ${query}`;
    const unavailable = rows.filter(row => row.vector === null);

    let queryVector;
    const vectors = new Map();
    try {
      const embedded = await embed([queryPrompt, ...unavailable.map(row => row.input.slice(0, maxPromptLength).toWellFormed())]);
      queryVector = unitVector(embedded[0]);
      for (const row of rows) {
        if (row.vector !== null) vectors.set(row.id, unitVector(JSON.parse(row.vector)));
      }
      unavailable.forEach((row, index) => vectors.set(row.id, unitVector(embedded[index + 1])));
      if ([...vectors.values()].some(vector => vector.length !== queryVector.length)) {
        throw new Error('Embedding dimensions are inconsistent.');
      }
    } catch (error) {
      if (error instanceof EmbeddingError) throw error;
      if (error?.name === 'TimeoutError') throw new EmbeddingError(504, 'Akamai conversation search timed out. Try again.');
      throw new EmbeddingError(502, 'Akamai conversation search could not finish. Try again.');
    }

    if (unavailable.length) {
      db.exec('BEGIN');
      try {
        for (const row of unavailable) cache.run(row.id, embeddingModel, JSON.stringify(vectors.get(row.id)));
        prune.run(recentRunLimit);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    const namedFiles = filenames(query);
    const matches = rows.map(row => {
      const inputFiles = filenames(row.input);
      const exact = [...namedFiles].some(name => inputFiles.has(name));
      const score = vectors.get(row.id).reduce((sum, value, index) => sum + value * queryVector[index], 0);
      return { id: row.id, taskId: row.task_id, input: row.input, score: Math.max(-1, Math.min(1, score)), exact };
    }).sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
    return { matches: matches.slice(0, 5).map(({ exact, ...match }) => match), searched: rows.length };
  }

  return {
    search(query) {
      if (pending) throw new EmbeddingError(429, 'Another conversation search is running. Try again shortly.');
      pending = search(query).finally(() => { pending = undefined; });
      return pending;
    },
    async settle() {
      await Promise.allSettled([pending]);
    },
  };
}
