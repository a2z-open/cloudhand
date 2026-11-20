import { computerIntent, looksLikeComputerRequest } from './computerIntent.js';

export const codexModelId = 'codex-local';
export const codexModelLabel = 'Codex on this Mac';

export function runModelAvailable(runtime, modelId) {
  return modelId === codexModelId
    ? runtime?.hostRole === 'mac' && runtime.codexLocal === true
    : runtime?.configured === true;
}

export function previewsComputerAction(input, hostRole, { codex = false, screenshot = false } = {}) {
  if (!codex) return looksLikeComputerRequest(input, hostRole, { screenshot });
  return hostRole === 'mac' && Boolean(computerIntent(input, hostRole));
}
