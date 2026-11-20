const protocolVersion = '2025-11-25';
const maxValue = 1e12;
const maxTextLength = 4096;

const length = { m: 1, km: 1000, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 };
const mass = { g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237 };
const time = { s: 1, min: 60, h: 3600 };
const volume = { L: 1, mL: 0.001, gal: 3.785411784 };
const measurementScales = [length, mass, time, volume];
const celsius = {
  C: { to: value => value, from: value => value },
  F: { to: value => (value - 32) * 5 / 9, from: value => value * 9 / 5 + 32 },
  K: { to: value => value - 273.15, from: value => value + 273.15 },
};
const unitIds = [...measurementScales.flatMap(Object.keys), ...Object.keys(celsius)];
const unit = { type: 'string', enum: unitIds };
const number = { type: 'number' };
const count = { type: 'integer', minimum: 0 };
const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });
const schema = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const tools = [
  {
    name: 'convert_units',
    title: 'Convert units',
    description: 'Convert between units of distance, mass, time, volume or temperature. gal means a US liquid gallon.',
    inputSchema: schema({ value: { ...number, minimum: -maxValue, maximum: maxValue }, from: unit, to: unit }),
    outputSchema: schema({ value: number, from: unit, to: unit, converted: number }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'text_statistics',
    title: 'Count text',
    description: 'Count Unicode code points, words and lines in supplied text up to 4,096 UTF-16 code units.',
    inputSchema: schema({ text: { type: 'string', maxLength: maxTextLength } }),
    outputSchema: schema({ characters: count, words: count, lines: count }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];
const serverInfo = { name: 'cloudhand-utilities', title: 'CloudHand Utilities', version: '1.0.0' };

export const judgeMcpServers = [{ id: serverInfo.name, name: serverInfo.title, status: 'connected', tools }];

function isRecord(input) {
  if (input === null || typeof input !== 'object') return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}

function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

function convert({ value, from, to }) {
  if (!Number.isFinite(value) || Math.abs(value) > maxValue || !unitIds.includes(from) || !unitIds.includes(to)) {
    return toolError('Supply a number from -1 trillion to 1 trillion and two units from the tool schema.');
  }
  if (from === to) return toolResult({ value, from, to, converted: value });

  let converted;
  if (Object.hasOwn(celsius, from) && Object.hasOwn(celsius, to)) {
    converted = celsius[to].from(celsius[from].to(value));
  } else {
    const scale = measurementScales.find(group => Object.hasOwn(group, from) && Object.hasOwn(group, to));
    if (!scale) return toolError('Choose two units that measure the same quantity.');
    converted = value * scale[from] / scale[to];
  }
  return toolResult({ value, from, to, converted: Number(converted.toPrecision(15)) });
}

function textStatistics({ text }) {
  if (typeof text !== 'string' || text.length > maxTextLength) {
    return toolError('Supply text up to 4,096 UTF-16 code units.');
  }
  let words = 0;
  for (const word of wordSegmenter.segment(text)) {
    if (word.isWordLike) words++;
  }
  return toolResult({
    characters: [...text].length,
    words,
    lines: text === '' ? 0 : text.split(/\r\n|[\r\n\u2028\u2029]/).length,
  });
}

function toolResult(structuredContent) {
  return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
}

export function callJudgeMcpTool(name, args) {
  const tool = tools.find(tool => tool.name === name);
  if (!tool) return toolError('Unknown judge tool.');
  const properties = tool.inputSchema.required;
  if (!isRecord(args) || Object.keys(args).length !== properties.length ||
      !properties.every(key => Object.hasOwn(args, key))) {
    return toolError('Supply the arguments listed in the tool schema.');
  }
  return name === 'convert_units' ? convert(args) : textStatistics(args);
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function handleJudgeMcp(request) {
  if (!isRecord(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || !request.method) {
    return rpcError(null, -32600, 'Invalid request.');
  }
  if (!Object.hasOwn(request, 'id')) return null;

  const { id, method, params } = request;
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return rpcError(null, -32600, 'Invalid request ID.');
  if (params !== undefined && !isRecord(params)) return rpcError(id, -32602, 'Invalid parameters.');

  let result;
  switch (method) {
    case 'initialize':
      if (typeof params?.protocolVersion !== 'string' || !params.protocolVersion || !isRecord(params.capabilities) ||
          !isRecord(params.clientInfo) || typeof params.clientInfo.name !== 'string' ||
          typeof params.clientInfo.version !== 'string') {
        return rpcError(id, -32602, 'Supply the protocol version, client info and capabilities.');
      }
      result = { protocolVersion, capabilities: { tools: {} }, serverInfo };
      break;
    case 'ping':
      result = {};
      break;
    case 'tools/list':
      if (params?.cursor !== undefined) return rpcError(id, -32602, 'Invalid cursor.');
      result = { tools };
      break;
    case 'tools/call':
      if (!tools.some(tool => tool.name === params?.name)) return rpcError(id, -32602, 'Unknown judge tool.');
      if (params.arguments !== undefined && !isRecord(params.arguments)) {
        return rpcError(id, -32602, 'Arguments must be an object.');
      }
      result = callJudgeMcpTool(params.name, params.arguments);
      break;
    default:
      return rpcError(id, -32601, 'Method unavailable.');
  }
  return { jsonrpc: '2.0', id, result };
}
