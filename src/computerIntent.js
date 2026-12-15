const apps = {
  finder: 'finder', notes: 'notes', 'apple notes': 'notes', preview: 'preview', textedit: 'textedit',
  xcode: 'xcode', vscode: 'vscode', 'vs code': 'vscode', 'visual studio code': 'vscode',
  calculator: 'calculator', calendar: 'calendar', clock: 'clock', dictionary: 'dictionary',
  maps: 'maps', music: 'music', photos: 'photos', reminders: 'reminders', stickies: 'stickies',
  quicktime: 'quicktime', 'quicktime player': 'quicktime', 'activity monitor': 'activity-monitor',
  terminal: 'terminal', safari: 'safari', chrome: 'chrome', 'google chrome': 'chrome',
  brave: 'brave', 'brave browser': 'brave', vlc: 'vlc', 'vlc media player': 'vlc',
};

export const macAppIds = new Set(Object.values(apps));

export const cloudApps = {
  calculator: 'Calculator', 'text-editor': 'Text Editor', terminal: 'Terminal', 'web-browser': 'Web Browser',
};

const cloudAppNames = {
  calculator: 'calculator', xcalc: 'calculator',
  'text editor': 'text-editor', xedit: 'text-editor',
  terminal: 'terminal', xterm: 'terminal',
  browser: 'web-browser', 'web browser': 'web-browser', netsurf: 'web-browser',
};

const calculatorOperators = {
  '+': '+', plus: '+', '-': '-', '−': '-', minus: '-', '*': '*', '×': '*', x: '*', times: '*',
  'multiplied by': '*', '/': '/', '÷': '/', 'divided by': '/', over: '/',
};

function calculatorIntent(request, hostRole) {
  const raw = request.toLowerCase().trim();
  if (hostRole !== 'linux' && !/\b(?:cloud|linux)\b/.test(raw)) return null;
  if (/\b(?:mac(?:book)?|laptop|windows|local|paired)\b/.test(raw)) return null;
  if (!/\b(?:calculator|xcalc|cloud desktop|linux desktop)\b/.test(raw)) return null;
  let expression = raw
    .replace(/^use open computer use to\s+/, '')
    .replace(/^(?:(?:open|launch|use) (?:up )?(?:the )?(?:(?:cloud|linux)(?: desktop)? )?(?:calculator|xcalc))\s*(?:(?:and(?: then)?|to)\s+|[:,]\s*)/, '')
    .replace(/^(?:calculate|compute|evaluate|work out|what is|what's|do|enter)\s+/, '')
    .replace(/\s+(?:(?:using|with|in|on) (?:the |my )?(?:(?:cloud|linux)(?: desktop)? )?(?:calculator|xcalc))(?: on (?:the )?(?:cloud|linux)(?: desktop)?)?$/, '')
    .replace(/\s+on (?:the |my )?(?:cloud|linux)(?: desktop| computer)?$/, '')
    .replace(/^[:\s]+|\s*=$/g, '').trim();
  const word = /^(add|subtract|multiply|divide)\s+(\d+)\s+(and|to|from|by)\s+(\d+)$/.exec(expression);
  let left, operator, right;
  if (word) {
    const [, verb, first, separator, last] = word;
    const verbs = { add: ['+', ['and', 'to']], subtract: ['-', ['from']], multiply: ['*', ['by', 'and']], divide: ['/', ['by']] };
    if (!verbs[verb][1].includes(separator)) return null;
    operator = verbs[verb][0];
    [left, right] = verb === 'subtract' ? [last, first] : [first, last];
  } else {
    const binary = /^(\d+)\s*(multiplied by|divided by|plus|minus|times|over|[-+*/×÷x−])\s*(\d+)$/.exec(expression);
    if (!binary) return null;
    [, left, operator, right] = binary;
    operator = calculatorOperators[operator];
  }
  if (left.length > 4 || right.length > 4 || (operator === '/' && Number(right) === 0)) return null;
  return { kind: 'cloud-calculate', left: Number(left), operator, right: Number(right) };
}

function pointerIntent(hostRole, action, destination, computer) {
  const host = computer?.toLowerCase();
  const kind = (host === 'mac' || (!host && hostRole === 'mac') ? 'mac' : 'cloud') + '-' + action;
  const target = destination.trim().toLowerCase().replace(/\s+/g, '-');
  if (action === 'click' && target === 'here') return { kind };
  if (/^(?:center|top|bottom|left|right|(?:top|bottom)-(?:left|right))$/.test(target)) return { kind, target };
  const point = /^(?:\(\s*(\d{1,5})\s*,\s*(\d{1,5})\s*\)|(\d{1,5})\s*,\s*(\d{1,5}))$/.exec(destination);
  return point ? { kind, x: Number(point[1] ?? point[3]), y: Number(point[2] ?? point[4]) } : null;
}

export function computerIntent(input, hostRole = 'mac') {
  if (typeof input !== 'string') return null;
  const request = input.trimStart().replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?)/i, '');
  const scratchpad = /^(create|open|start|append to|add to|replace(?: the text in)?)\s+(?:(?:a new|a|the|my)\s+)?(?:cloud\s+)?scratchpad\s*(?:: ?|\b(?:with|containing) )([\s\S]+)$/i.exec(request);
  if (scratchpad) {
    const verb = scratchpad[1].toLowerCase();
    const operation = /^(append|add)/.test(verb) ? 'append' : verb.startsWith('replace') ? 'replace' : 'create';
    return { kind: 'ocu-scratchpad', operation, text: scratchpad[2] };
  }
  const words = request.trim().replace(/[.!?]+$/, '');
  const arithmetic = calculatorIntent(words, hostRole);
  if (arithmetic) return arithmetic;
  const notesRequest = request.trim().replace(/(?:\s+(?:on|in) (?:my |this |the )?mac(?:book)?)?[.!?]*$/i, '');
  const onMac = '(?: (?:on|in) (?:my |this |the )?mac(?:book)?)?';
  const notes = new RegExp('^(?:opens? (?:apple )?notes(?: app)?' + onMac + ' and (?:create|make|add) (?:a )?(?:new )?note|(?:create|make|add) (?:a )?(?:new )?note in (?:apple )?notes(?: app)?' + onMac + ')(?: (?:called|named|titled) (.+))?$', 'i').exec(notesRequest);
  if (notes) {
    const title = notes[1]?.trim().replace(/^(?:"(.+)"|“(.+)”|'(.+)')$/u, '$1$2$3') ?? '';
    return { kind: 'mac-note', title };
  }
  if (/^(?:open|show)(?: me)? (?:my |the )?downloads(?: folder)?(?: in finder)?(?: on (?:my |this )?mac)?$/i.test(words)) return { kind: 'downloads' };
  const app = /^(?:opens?|launch|start) (?:a |an |the )?(.+?)(?: app| window)?(?: on (?:my |this |the )?mac(?:book)?)?$/i.exec(words);
  if (hostRole === 'mac' && app && Object.hasOwn(apps, app[1].toLowerCase())) {
    return { kind: 'app', app: apps[app[1].toLowerCase()] };
  }
  const cloudApp = /^(?:open|launch|start) (?:a |the |an )?(?:cloud |linux )?(.+?)(?: app| window)?(?: on (?:the |my )?(?:cloud|linux)(?: desktop| computer)?)?$/i.exec(words);
  if (cloudApp && Object.hasOwn(cloudAppNames, cloudApp[1].toLowerCase())) {
    return { kind: 'cloud-app', app: cloudAppNames[cloudApp[1].toLowerCase()] };
  }
  if (app && Object.hasOwn(apps, app[1].toLowerCase())) {
    return { kind: 'app', app: apps[app[1].toLowerCase()] };
  }

  const pointer = /^(?:move|put|position) (?:the |your |my )?(?:mouse(?: pointer| cursor)?|cursor|pointer) to (?:the )?(.+?)(?: (?:corner|edge))?(?: (?:on|of) (?:the |my |this )?(cloud|linux|mac)(?: desktop| computer| screen)?)?(?: of (?:the |my |this )?(?:screen|display))?$/i.exec(words);
  if (pointer) return pointerIntent(hostRole, 'pointer', pointer[1], pointer[2]);
  const click = /^(?:left[- ]?)?click (?:(?:at (?:the )?)?(.+?))(?: (?:corner|edge))?(?: (?:on|of) (?:the |my |this )?(cloud|linux|mac)(?: desktop| computer| screen)?)?(?: of (?:the |my |this )?(?:screen|display))?$/i.exec(words);
  if (click) return pointerIntent(hostRole, 'click', click[1], click[2]);

  // Match just the instruction. Preserve the payload's case, punctuation and newlines.
  const text = /^(?:create|make|write|show|display|open|type)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:(textedit)(?:\s+(?:document|draft|note|file))?|(?:document|draft|note|file)\s+in\s+(textedit)|(?:cloud|linux)(?:\s+desktop)?\s+(note)|(?:note|message)\s+on\s+(?:the\s+|my\s+)?(?:cloud|linux)(?:\s+(desktop))?|(note|draft))\s*(?:(?:that\s+(?:says|reads)|saying|containing|with(?:\s+(?:the\s+)?text)?)\s*:?\s*|:\s?)([\s\S]+)$/i.exec(request);
  if (text) {
    const kind = text[1] || text[2] || (text[5] && hostRole === 'mac') ? 'draft' : 'cloud-note';
    return { kind, text: text[6] };
  }
  const quoted = /^(?:type|write)\s+(?:"([\s\S]+)"|“([\s\S]+)”|'([\s\S]+)')\s+(?:in|into)\s+(?:a new )?textedit(?: document)?[.!?]?$/i.exec(request);
  if (quoted) return { kind: 'draft', text: quoted[1] ?? quoted[2] ?? quoted[3] };
  const type = /^(?:type|write) (?:in|into) textedit\s*:\s?([\s\S]+)$/i.exec(request);
  if (type) return { kind: 'draft', text: type[1] };
  return null;
}

export function looksLikeComputerRequest(input, hostRole, { screenshot = false } = {}) {
  if (computerIntent(input, hostRole)) return true;
  if (typeof input !== 'string') return false;
  const words = input.trimStart().replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?)/i, '');
  if (screenshot && /^opens?\s+(?:(?:this|the|my)\s+)?(?:(?:attached|uploaded|pasted)\s+)?(?:screen ?shot|image|picture|photo)\b/i.test(words)) return false;
  if (/^(?:(?:use|open|launch) (?:the )?(?:(?:cloud|linux)(?: desktop)? )?(?:calculator|xcalc)\b)/i.test(words) || /\b(?:in|using|with|on) (?:the )?(?:(?:cloud|linux) )?(?:calculator|xcalc)\b/i.test(words)) return true;
  return /^(?:opens?|launch)\s+\S/i.test(words) ||
    /^(?:move|put|position)\s+(?:the |your |my )?(?:mouse|cursor|pointer)\b/i.test(words) ||
    /^(?:left[- ]?)?click\s+(?:here\b|at\b|\(?\s*\d)/i.test(words) ||
    /^(?:create|make|add|write|type|show|display)\b[^:\n]{0,80}\b(?:textedit|finder|desktop|cloud note|linux note|(?:apple )?notes)\b/i.test(words);
}

export const macWorkspaceUrl = 'http://127.0.0.1:4317/';

const macTaskFragment = '#mac-task=';
const explicitMacTarget = /\s+(?:on|in|of) (?:my |this |the )?mac(?:book)?(?: desktop| computer| screen)?[.!?]*$/i;
const localActionKinds = new Set(['app', 'downloads', 'draft', 'mac-note', 'mac-pointer', 'mac-click']);

function validMacDraft(input) {
  return input.length <= 10000 && input.isWellFormed() && explicitMacTarget.test(input.trim()) && localActionKinds.has(computerIntent(input, 'mac')?.kind);
}

export function macWorkspaceLink(input, runtime, { pairedAction = false, screenshot = false } = {}) {
  if (runtime?.hostRole !== 'linux' || (pairedAction && !runtime.guestWorkspace)) return null;
  const cloudIntent = computerIntent(input, 'linux');
  if (cloudIntent && !localActionKinds.has(cloudIntent.kind)) return null;
  if (!cloudIntent) {
    if (!explicitMacTarget.test(input.trim())) return null;
    const command = input.trimStart().replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?)/i, '');
    const desktopCommand = /^(?:opens?|launch|start|click|move|position)\b/i.test(command) &&
      looksLikeComputerRequest(input, 'linux', { screenshot });
    const localTask = /^(?:run\s+|use\s+.+\b(?:skill|codex)\b)/i.test(command);
    if (!desktopCommand && !localTask) return null;
  }
  const fragment = validMacDraft(input) ? macTaskFragment + encodeURIComponent(input) : '';
  return macWorkspaceUrl + fragment;
}

export function macWorkspaceDraft(url) {
  if (url.origin + url.pathname !== macWorkspaceUrl || !url.hash.startsWith(macTaskFragment)) return '';
  const input = new URLSearchParams(url.hash.slice(1)).get('mac-task');
  return input && validMacDraft(input) ? input : '';
}
