const units = new Map(Object.entries({
  m: ['meter', 'meters', 'metre', 'metres'],
  km: ['kilometer', 'kilometers', 'kilometre', 'kilometres'],
  cm: ['centimeter', 'centimeters', 'centimetre', 'centimetres'],
  mm: ['millimeter', 'millimeters', 'millimetre', 'millimetres'],
  in: ['inch', 'inches'],
  ft: ['foot', 'feet'],
  yd: ['yard', 'yards'],
  mi: ['mile', 'miles'],
  g: ['gram', 'grams'],
  kg: ['kilogram', 'kilograms'],
  oz: ['ounce', 'ounces'],
  lb: ['lbs', 'pound', 'pounds'],
  C: ['°c', 'celsius', 'degrees celsius'],
  F: ['°f', 'fahrenheit', 'degrees fahrenheit'],
  K: ['kelvin', 'kelvins'],
  s: ['sec', 'second', 'seconds'],
  min: ['minute', 'minutes'],
  h: ['hr', 'hour', 'hours'],
  L: ['liter', 'liters', 'litre', 'litres'],
  mL: ['milliliter', 'milliliters', 'millilitre', 'millilitres'],
  gal: ['gallon', 'gallons', 'us gallon', 'us gallons'],
}).flatMap(([unit, aliases]) => [unit.toLowerCase(), ...aliases].map(alias => [alias, unit])));

const quantity = String.raw`(?<amount>[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[+-]?\.\d+)`;
const unitLabel = String.raw`[a-z°]+(?: [a-z°]+){0,2}?`;
const requestIntro = String.raw`(?:please +)?(?:use (?:the )?(?:cloudhand utilities )?mcp to +)?`;
const convertRequest = new RegExp(`^${requestIntro}(?:convert +)?${quantity} *(?<from>${unitLabel}) (?:to|in) (?<to>${unitLabel})[?.!]?$`, 'i');
const equivalentRequest = new RegExp(`^${requestIntro}how many (?<to>${unitLabel}) (?:are )?in ${quantity} *(?<from>${unitLabel})[?.!]?$`, 'i');
const textRequest = new RegExp(String.raw`^${requestIntro}count (?:the )?(words|characters|lines) in(?: (?:this|the) text)?:(?: |\r?\n)?([\s\S]+)$`, 'i');

function parseConversion(input) {
  const match = convertRequest.exec(input) || equivalentRequest.exec(input);
  if (!match) return null;
  const value = Number(match.groups.amount.replaceAll(',', ''));
  const from = units.get(match.groups.from.toLowerCase());
  const to = units.get(match.groups.to.toLowerCase());
  return Number.isFinite(value) && from && to ? { value, from, to } : null;
}

function renderResult(name, args, result, measure) {
  if (name === 'convert_units' && result.value === args.value && result.from === args.from &&
      result.to === args.to && Number.isFinite(result.converted)) {
    return `**${result.value} ${result.from} = ${result.converted} ${result.to}**`;
  }
  if (name === 'text_statistics' && Number.isSafeInteger(result[measure]) && result[measure] >= 0) {
    const count = result[measure];
    const label = count === 1 ? measure.slice(0, -1) : measure;
    return `**${count} ${label}**`;
  }
  return null;
}

export async function resolveJudgeToolTask(input, { callTool, signal } = {}) {
  if (typeof input !== 'string' || typeof callTool !== 'function') return null;
  const text = textRequest.exec(input.trimStart());
  const args = text ? { text: text[2] } : parseConversion(input.trim());
  if (!args) return null;
  const name = text ? 'text_statistics' : 'convert_units';
  signal?.throwIfAborted();
  const result = await callTool(name, args);
  signal?.throwIfAborted();
  const answer = !result?.isError && result?.structuredContent &&
    renderResult(name, args, result.structuredContent, text?.[1].toLowerCase());
  if (answer) return `${answer}\n\nMCP tool used: CloudHand Utilities MCP · \`${name}\``;
  return text
    ? 'The MCP tool could not complete the text count. Try a shorter passage.'
    : 'The MCP tool could not complete the conversion. Check that the quantity is within range and that both units measure the same thing.';
}
