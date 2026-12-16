import { laptopActionLabel, laptopActionResult, laptopActionStatus, newerLaptopActionState } from './laptopActions.js';

export function actionStatusQuestion(text) {
  const words = text.trim().replace(/[?!.]+$/, '');
  return /^(?:(?:did (?:you|it)|have you|has it) (?:already )?(?:open(?:ed)?|creat(?:e|ed)|work(?:ed)?|finish(?:ed)?|run|do(?:ne)?)(?: (?:it|that|the (?:note|app|task)|notes))?|is (?:it|that|the (?:note|app|task)) (?:open|done|finished|ready))\s*(?:yet)?$/i.test(words);
}

export function latestActionReceipt(messages, handoff) {
  const entry = messages.findLast(message => message.computerProposal || message.proposal || message.role === 'tool');
  if (!entry) return '';
  const action = entry.computerProposal;
  if (action?.type === 'laptop-action') {
    const record = handoff?.actions?.find(row => row.id === action.id);
    const device = handoff?.devices?.find(row => row.id === (record?.deviceId ?? action.deviceId));
    const state = newerLaptopActionState(action.status, record?.state);
    const detail = laptopActionResult({ ...action, state, error: record?.error, engine: record?.engine });
    return [laptopActionLabel(action), laptopActionStatus(state, device), detail].filter(Boolean).join(' · ');
  }
  if (action) {
    if (action.status === 'pending') return `“${action.title}” is waiting for you to select Confirm action.`;
    if (action.status === 'running') return `“${action.title}” is running. The result will appear on its action card.`;
    return [action.title, action.output || action.status].filter(Boolean).join(' · ');
  }
  if (entry.role === 'tool') return [entry.name, entry.text || entry.resultStatus].filter(Boolean).join(' · ');
  return `“${entry.proposal.input}” is waiting for you to select Run on its action card.`;
}
