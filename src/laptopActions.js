export const laptopActions = {
  'open-calculator': 'Open Calculator',
  'open-editor': 'Open the text editor',
  'center-pointer': 'Move the pointer to the center',
  'open-notes': 'Open Apple Notes',
  'create-note': 'Create a note in Apple Notes',
};

export function supportsLaptopAction(device, action) {
  return !device.revoked && (['open-notes', 'create-note'].includes(action) ? device.notesActions : device.desktopActions);
}

export function laptopActionLabel({ action, title }) {
  return action === 'create-note' && title ? `Create note “${title}” in Apple Notes` : laptopActions[action];
}

export function laptopActionResult({ action, state, title, error, engine }) {
  if (error) return error;
  if (action !== 'create-note') return '';
  if (state === 'unknown') return 'Check Apple Notes on your Mac before approving another request.';
  if (state === 'done') {
    const driver = engine === 'ocu' ? 'Open Computer Use' : 'The cursor';
    return `${driver} clicked New Note and CloudHand verified ${title ? 'the title' : 'the new note'} in Apple Notes.`;
  }
  return '';
}

export function validLaptopNoteTitle(title) {
  return typeof title === 'string' && title.isWellFormed() && title === title.trim() &&
    new TextEncoder().encode(title).byteLength <= 512 && !/[\p{Cc}\u2028\u2029]/u.test(title);
}

export function laptopActionIntent(input) {
  const request = input.trim();
  if (/\s+(?:on|in)\s+(?:(?:my|the|this)\s+)?(?:cloud|linux|akamai)(?:\s+(?:desktop|computer|server))?[.!?]*$/iu.test(request)) return null;
  const paired = /^(.*?)\s+(?:on|in)\s+(?:my|the|this)\s+(?:paired\s+)?(?:mac(?:book)?|laptop)[.!?]*$/iu.exec(request);
  const notesRequest = paired?.[1] ?? request;
  const notes = computerIntent(notesRequest, 'mac');
  if (notes?.kind === 'mac-note') return { action: 'create-note', title: notes.title.trim() };
  if ((notes?.kind === 'app' && notes.app === 'notes') ||
      /^(?:(?:can|could|would) you )?(?:please )?(?:opens?|launch|start) (?:the )?(?:apple )?notes(?: app)?[.!?]*$/i.test(notesRequest)) {
    return 'open-notes';
  }
  if (paired) {
    const create = /^(?:please )?create (?:a )?(?:new )?note(?: (?:called|named|titled) (.+))?$/iu.exec(notesRequest);
    if (create) {
      let title = (create[1] ?? '').trim();
      const quoted = /^(?:"(.*)"|'(.*)'|“(.*)”)$/u.exec(title);
      if (quoted) title = quoted.slice(1).find(part => part !== undefined).trim();
      return { action: 'create-note', title };
    }
  }
  const match = /^(?:please\s+)?(.+?) on (?:my|the) (?:paired )?laptop[.!?]?$/i.exec(request);
  if (!match) return null;
  const verb = match[1].toLowerCase();
  if (/^open (?:the )?calculator$/.test(verb)) return 'open-calculator';
  if (/^open (?:the )?(?:text editor|editor|textedit|notepad)$/.test(verb)) return 'open-editor';
  if (/^(?:center (?:the )?(?:mouse |mouse-)?(?:pointer|cursor)|move (?:the )?(?:mouse |mouse-)?(?:pointer|cursor) to (?:the )?center)$/.test(verb)) return 'center-pointer';
  return null;
}

const actionProgress = { pending: 0, approving: 1, queued: 2, leased: 3 };

export function newerLaptopActionState(previous, current) {
  return current && (actionProgress[previous] ?? 4) < (actionProgress[current] ?? 4) ? current : previous;
}

export function laptopActionStatus(status, device) {
  switch (status) {
    case 'queued': return device?.paused ? 'Laptop paused' : device?.online === false ? 'Waiting for laptop' : 'Action queued';
    case 'leased': return 'Laptop accepted the action';
    case 'done': return 'Completed on laptop';
    case 'failed': return 'Action failed on laptop';
    case 'unknown': return 'Laptop did not confirm the outcome';
    case 'cancelled': return 'Action canceled or expired';
    case 'approving': return 'Waiting for workspace confirmation';
    default: return 'Approval required';
  }
}
import { computerIntent } from './computerIntent.js';

