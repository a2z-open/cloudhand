const htmlDocument = /^(?:<!doctype\s+html\s*>|<html(?:\s[^>]*)?>)[\s\S]*<\/html\s*>$/i;
const htmlFence = /^\x60{3}html[ \t]*\r?\n([\s\S]*?)^\x60{3}[ \t]*\r?$/gim;
const runId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function pageFromReply(text) {
  if (typeof text !== 'string') return null;
  if (htmlDocument.test(text.trim())) return text.trim();
  for (const [, html] of text.matchAll(htmlFence)) {
    if (htmlDocument.test(html.trim())) return html.trim();
  }
  return null;
}

export function canPublishPage(message) {
  if (message.resultStatus !== 'complete' || !runId.test(message.cloudRunId) || !message.text) return false;
  return Boolean(pageFromReply(message.text));
}
