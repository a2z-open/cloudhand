import { newerLaptopActionState } from './laptopActions.js';
import { useState, useSyncExternalStore } from 'react';
import { maxAgentInstructions } from './importSkill.js';

const storageKey = 'cloudhand.workspace.v1';
const maxFileSize = 2 * 1024 * 1024;

const briefTemplate = { label: 'Draft a task brief', prompt: 'Create a task brief for ' };
const checklistTemplate = { label: 'Make a checklist', prompt: 'Make a checklist for ' };
const fileTemplate = { label: 'Review a file', prompt: 'Preview the attached file' };

const builtInAgents = [
  {
    id: 'cloudhand', name: 'CloudHand', accent: '#7768e8', builtIn: true,
    description: 'General assistant', instructions: 'Define the goal, organize the work, and identify the next step.',
    templates: [briefTemplate, checklistTemplate, fileTemplate],
  },
  {
    id: 'scout', name: 'Scout', accent: '#3b987b', builtIn: true,
    description: 'Research assistant', instructions: 'Identify the question, map credible sources, and record evidence gaps.',
    templates: [
      { label: 'Plan research', prompt: 'Create a research plan for ' },
      { label: 'Set up a source checklist', prompt: 'Make a source checklist for ' },
      fileTemplate,
    ],
  },
  {
    id: 'pixel', name: 'Pixel', accent: '#4782d8', builtIn: true,
    description: 'Build assistant', instructions: 'Describe the deliverable, capture constraints, and define acceptance criteria.',
    templates: [
      { label: 'Draft a build brief', prompt: 'Create a build brief for ' },
      { label: 'Plan implementation', prompt: 'Make an implementation checklist for ' },
      fileTemplate,
    ],
  },
];

function getStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function loadWorkspace(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) ?? 'null');
    if (saved && Array.isArray(saved.customAgents) && Array.isArray(saved.tasks) && saved.selectedTasks) {
      return {
        ...saved,
        tasks: saved.tasks.map(task => task.status === 'working' ? {
          ...task,
          status: task.messages.at(-1)?.resultStatus === 'working' ? 'error' : task.messages.at(-1)?.resultStatus ?? 'error',
          messages: task.messages.map(message => message.resultStatus === 'working' ? {
            ...message,
            text: task.mode === 'private' ? 'The on-device request was interrupted. Send the prompt again to retry.' : 'The file preview was interrupted. Attach the file again to retry.',
            resultStatus: 'error',
          } : message),
        } : task),
      };
    }
  } catch {
    // The workspace remains usable with in-memory storage.
  }
  return { customAgents: [], tasks: [], activeAgentId: 'cloudhand', selectedTasks: {} };
}

const newId = () => globalThis.crypto.randomUUID?.()
  ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
const now = () => new Date().toISOString();

function taskTitle(input) {
  const title = input.trim().replace(/\s+/g, ' ');
  if (title.length <= 70) return title;
  const excerpt = title.slice(0, 69);
  const boundary = excerpt.lastIndexOf(' ');
  return `${title[69] === ' ' || boundary < 1 ? excerpt : excerpt.slice(0, boundary)}…`;
}

function movingPlan(request, prioritizeVan, spanish) {
  const date = request.match(/\b(?:(?:next|this)\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b|\b\d{4}-\d{2}-\d{2}\b/i)?.[0];
  if (spanish) {
    return [
      [date ? `Antes de la mudanza (${date})` : 'Antes de la mudanza', [
        prioritizeVan ? 'Reservar una furgoneta y confirmar el horario de recogida y devolución.' : 'Reservar una furgoneta o contratar una empresa de mudanzas.',
        'Acordar la entrega de llaves, el acceso al ascensor y el estacionamiento con ambos edificios.',
        'Programar el cambio de domicilio y el alta de los servicios.',
        'Etiquetar las cajas por habitación y preparar un bolso con lo imprescindible para la primera noche.',
      ]],
      ['El día de la mudanza', [
        'Fotografiar el estado de las dos viviendas y guardar las actas de entrega.',
        'Revisar armarios y trasteros y entregar las llaves anteriores según lo acordado.',
      ]],
    ];
  }
  return [
    [date ? `Before ${date}` : 'Before moving day', [
      prioritizeVan ? 'Reserve a van and confirm pickup and return times.' : 'Reserve a van or movers and confirm the arrival window.',
      'Confirm key handover, elevator access, and parking with both buildings.',
      'Schedule your change of address and utility transfers.',
      'Label boxes by room and pack a separate first-night bag.',
    ]],
    ['On moving day', [
      'Photograph the condition of both apartments and keep the inspection records.',
      'Check closets and storage areas before returning your old keys.',
    ]],
  ];
}

function buildDocument(text, agent, messages) {
  const checklist = /\b(checklist|research plan|implementation plan|lista (?:de mudanza|de (?:tareas|verificaci[oó]n)))/i.test(text);
  const brief = /\b(task brief|research brief|build brief|project brief)\b/i.test(text);
  if (!checklist && !brief) return null;

  const preferences = `${agent.instructions}\n${text}`;
  const spanish = /\b(?:in Spanish|Spanish only|en espa[ñn]ol|solo espa[ñn]ol)\b/i.test(preferences);
  const prioritizeVan = /\b(?:book(?:ing)?|reserv(?:e|ing|ar)|rent(?:ing)?|alquilar)\s+(?:(?:a|the|una|la)\s+)?(?:van|furgoneta)\b/i.test(preferences);
  const previousRequest = messages.findLast(message => message.role === 'user')?.text ?? '';
  const hasTopic = !/^(?:create|make|draft|generate)?\s*(?:a|the)?\s*(?:task brief|checklist)[.!]?$/i.test(text);
  const topic = hasTopic ? text : previousRequest;
  const moving = /\b(?:mov(?:e|ing)\s+(?:to|into)\s+(?:a|an|my|our|the)\s+(?:(?:new|first|next)\s+)?(?:apartment|house|home)|mov(?:e|ing)\s+(?:house|day)|apartment move|mudanza|mudarme|mudarnos)\b/i.test(topic);
  const history = messages
    .filter(message => message.role === 'user' && message.text && message.text !== text)
    .slice(-5)
    .map(message => `- ${message.text.replace(/\n/g, '\n  ')}`);
  const labels = spanish
    ? { request: 'Solicitud', history: 'Mensajes anteriores', notes: 'Notas del agente', checklist: 'Lista de tareas', brief: 'Ficha de la tarea', movingChecklist: 'Lista de mudanza', movingBrief: 'Plan de mudanza' }
    : { request: 'Request', history: 'Prior messages', notes: 'Agent notes', checklist: 'Task checklist', brief: 'Task brief', movingChecklist: 'Moving checklist', movingBrief: 'Moving brief' };
  const heading = moving
    ? (checklist ? labels.movingChecklist : labels.movingBrief)
    : (checklist ? labels.checklist : labels.brief);
  const sections = [
    `# ${heading}`,
    `## ${labels.request}\n${text}`,
    ...(history.length ? [`## ${labels.history}\n${history.join('\n')}`] : []),
    ...(!agent.builtIn && agent.instructions ? [`## ${labels.notes} · ${agent.name}\n${agent.instructions}`] : []),
  ];
  if (moving) {
    for (const [phase, steps] of movingPlan(topic, prioritizeVan, spanish)) {
      sections.push(`## ${phase}\n${steps.map(step => `- ${checklist ? '[ ] ' : ''}${step}`).join('\n')}`);
    }
  } else if (checklist) {
    const steps = spanish
      ? ['Definir el resultado esperado.', 'Identificar los recursos, las dependencias y las limitaciones.', 'Asignar la próxima acción a una persona.', 'Acordar cómo se verificará el resultado.']
      : agent.id === 'scout'
      ? ['Write the research question and scope.', 'List primary sources to consult.', 'Record source dates, findings, and open questions.', 'Check important claims against an independent source.']
      : agent.id === 'pixel'
        ? ['Define the deliverable and acceptance criteria.', 'Identify dependencies and constraints.', 'Implement the smallest usable version.', 'Verify the result against the acceptance criteria.']
        : ['Write down the intended outcome.', 'Identify inputs, dependencies, and constraints.', 'Assign the next action and an owner.', 'Confirm what will count as done.'];
    sections.push(`## ${spanish ? 'Pasos' : 'Steps'}\n${steps.map(step => `- [ ] ${step}`).join('\n')}`);
  } else {
    sections.push(spanish
      ? '## Detalles por completar\n- Resultado esperado\n- Entregables\n- Recursos y limitaciones\n- Responsable y plazo\n- Criterios de aceptación'
      : '## Details to fill in\n- Desired outcome\n- Deliverables\n- Inputs and constraints\n- Owner and timeline\n- Acceptance criteria');
  }
  return {
    resultStatus: 'complete',
    text: spanish
      ? `Preparé una plantilla Markdown para «${heading}». Puedes descargarla y adaptarla a tu situación.`
      : `Created a Markdown template for your ${heading.toLowerCase()}. Download it to tailor the details.`,
    artifact: { name: `${moving ? 'moving' : 'task'}-${checklist ? 'checklist' : 'brief'}.md`, type: 'text/markdown', content: `${sections.join('\n\n')}\n` },
  };
}

function previewCsv(source) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let count = 0;
  let columnCount = 0;

  function endRow() {
    row.push(field);
    if (count < 5) rows.push(row.slice(0, 8));
    columnCount = Math.max(columnCount, row.length);
    count++;
    row = [];
    field = '';
  }

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"' && quoted && source[index + 1] === '"') {
      field += '"';
      index++;
    } else if (char === '"' && (quoted || !field)) {
      quoted = !quoted;
    } else if (!quoted && char === ',') {
      row.push(field);
      field = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      endRow();
      if (char === '\r' && source[index + 1] === '\n') index++;
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('Unclosed quoted field');
  if (row.length || field || /"$/.test(source)) endRow();

  const preview = rows.map(cells => cells.map(cell => cell.replace(/\r?\n/g, ' ').slice(0, 70)).join('  |  ')).join('\n');
  return `${count} CSV rows (including any header), ${columnCount} columns.\n${preview}`.trim();
}

async function reviewFile(file) {
  const csv = file.type === 'text/csv' || /\.csv$/i.test(file.name);
  const readable = csv || file.type.startsWith('text/') || /\.(txt|md|json|tsv|log)$/i.test(file.name);
  if (!readable) return { text: `${file.name} · Attached. Local preview supports text and CSV files.`, previewed: false };
  try {
    const source = (await file.text()).replace(/^\uFEFF/, '');
    if (csv) return { text: `${file.name}\n${previewCsv(source)}`, previewed: true };
    const lines = source ? source.split(/\r\n|\r|\n/).length : 0;
    const words = source.trim() ? source.trim().split(/\s+/).length : 0;
    const counts = [[lines, 'line'], [words, 'word'], [source.length, 'character']]
      .map(([count, label]) => `${count} ${label}${count === 1 ? '' : 's'}`).join(' · ');
    const excerpt = source.length > 640 ? source.slice(0, 640) + '…' : source;
    return { text: `${file.name} · ${counts}\n\n${excerpt || 'This file is empty.'}`, previewed: true };
  } catch {
    return { text: `${file.name} · The file could not be read as ${csv ? 'CSV' : 'text'}.`, previewed: false };
  }
}

export function createWorkspace(storage = getStorage()) {
  let state = loadWorkspace(storage);
  let storageAvailable = Boolean(storage);
  const listeners = new Set();

  function getView() {
    const agents = [...builtInAgents, ...state.customAgents];
    const activeAgent = agents.find(agent => agent.id === state.activeAgentId) ?? agents[0];
    const activeTask = state.tasks.find(task => task.id === state.selectedTasks[activeAgent.id]) ?? null;
    return { agents, activeAgent, activeTask, tasks: state.tasks, storageAvailable };
  }

  let view = getView();

  function commit(nextState) {
    state = nextState;
    try {
      storage?.setItem(storageKey, JSON.stringify(state));
      storageAvailable = Boolean(storage);
    } catch {
      storageAvailable = false;
    }
    view = getView();
    for (const listener of listeners) listener();
  }

  function saveTask(task) {
    const found = state.tasks.some(existing => existing.id === task.id);
    const tasks = found
      ? state.tasks.map(existing => existing.id === task.id ? task : existing)
      : [task, ...state.tasks];
    commit({ ...state, tasks, selectedTasks: { ...state.selectedTasks, [task.agentId]: task.id } });
  }

  function changeAgent(id, { name = '', instructions = '', accent = '' }) {
    name = name.trim();
    instructions = instructions.trim();
    const existing = state.customAgents.find(agent => agent.id === id);
    if (id && !existing) return { ok: false, error: 'Select a custom agent to edit.' };
    if (!name || name.length > 40) return { ok: false, error: 'Enter an agent name between 1 and 40 characters.' };
    if (instructions.length > maxAgentInstructions) return { ok: false, error: 'Use up to 4,000 characters for instructions.' };
    if (view.agents.some(agent => agent.id !== id && agent.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'An agent already uses that name.' };
    }
    const agent = {
      id: id ?? newId(), name, instructions,
      description: 'Custom agent', builtIn: false,
      accent: /^#[\da-f]{6}$/i.test(accent) ? accent : '#7768e8',
      templates: [briefTemplate, checklistTemplate, fileTemplate],
    };
    const customAgents = existing
      ? state.customAgents.map(candidate => candidate.id === id ? agent : candidate)
      : [...state.customAgents, agent];
    commit({ ...state, customAgents, activeAgentId: agent.id });
    return { ok: true };
  }

  async function submit(input, files = []) {
    const text = input.trim();
    if (!text && !files.length) return { ok: false, error: 'Enter a request or attach a file.' };
    if (text.length > 10000) return { ok: false, error: 'Use up to 10,000 characters per message.' };
    if (files.length > 5) return { ok: false, error: 'Attach up to five files per message.' };
    if (files.some(file => file.size > maxFileSize)) return { ok: false, error: 'Each attachment must be 2 MB or smaller.' };

    const { activeAgent, activeTask } = view;
    const timestamp = now();
    const task = ((activeTask?.mode ?? 'local') === 'local' && activeTask) || {
      id: newId(), agentId: activeAgent.id, createdAt: timestamp, messages: [],
      title: taskTitle(text || files[0].name),
    };
    const request = {
      id: newId(), role: 'user', text,
      attachments: files.map(({ name, type, size }) => ({ name, type, size })),
    };
    const response = {
      id: newId(), role: 'assistant', text: 'Reading attachments…', attachments: [], resultStatus: 'working',
    };
    saveTask({
      ...task, updatedAt: timestamp, status: 'working',
      messages: [...task.messages, request, response],
    });

    const document = buildDocument(text, activeAgent, task.messages);
    const previews = await Promise.all(files.map(reviewFile));
    const previewed = previews.some(result => result.previewed);
    const needsRuntime = text && !document && !/^preview (the )?(attached )?files?$/i.test(text);
    const status = needsRuntime ? 'needs-runtime' : document || previewed ? 'complete' : 'error';
    const details = [
      ...previews.map(result => result.text),
      ...(document ? [document.text] : []),
      ...(needsRuntime ? [`${activeAgent.name} needs a connected agent runtime to carry out this request. You can create a task brief or checklist, or preview a text or CSV attachment in this workspace.`] : []),
      ...(!previews.length && !document && !needsRuntime ? ['Attach a text or CSV file to preview it.'] : []),
    ];
    const current = state.tasks.find(candidate => candidate.id === task.id);
    if (current) {
      const messages = current.messages.map(message => message.id === response.id ? {
        ...message, text: details.join('\n\n'), resultStatus: status,
        ...(document ? { artifact: document.artifact } : {}),
      } : message);
      const taskStatus = messages.some(message => message.resultStatus === 'working')
        ? 'working'
        : messages.at(-1).resultStatus;
      const updated = { ...current, messages, status: taskStatus, updatedAt: now() };
      commit({ ...state, tasks: state.tasks.map(candidate => candidate.id === task.id ? updated : candidate) });
    }
    return { ok: true };
  }

  async function submitPrivate(input, respond) {
    const text = input.trim();
    if (!text) return { ok: false, error: 'Enter a prompt for Private AI.' };
    if (new TextEncoder().encode(text).length > 8000) return { ok: false, error: 'Shorten the prompt to fit the on-device model’s 8 KB input limit.' };

    const { activeAgent, activeTask } = view;
    const timestamp = now();
    const task = activeTask?.mode === 'private' ? activeTask : {
      id: newId(), agentId: activeAgent.id, createdAt: timestamp, messages: [],
      title: taskTitle(text), mode: 'private',
    };
    if (task.status === 'working') return { ok: false, error: 'Wait for the on-device reply.' };

    const responseId = newId();
    const messages = [...task.messages,
      { id: newId(), role: 'user', text },
      { id: responseId, role: 'assistant', text: 'Working on this Mac…', resultStatus: 'working' },
    ];
    saveTask({ ...task, messages, status: 'working', updatedAt: timestamp });

    const history = task.messages.flatMap((message, index) => {
      if (message.role !== 'assistant' || message.computerRequest || message.resultStatus !== 'complete' || task.messages[index - 1]?.role !== 'user') return [];
      return [task.messages[index - 1], message];
    }).slice(-6).map(message => ({
      role: message.role, content: message.text.slice(0, 2000),
    }));

    let status = 'complete';
    let output;
    let transcriptTokens;
    try {
      const reply = await respond({
        input: text, history, agent: { name: activeAgent.name, instructions: activeAgent.instructions },
      });
      if (typeof reply?.output !== 'string' || !reply.output.trim()) throw new Error('The on-device model returned an empty reply.');
      output = reply.output;
      if (Number.isSafeInteger(reply.transcriptTokens) && reply.transcriptTokens >= 0) transcriptTokens = reply.transcriptTokens;
    } catch (error) {
      status = 'error';
      output = error?.message || 'The on-device request could not finish.';
    }

    const current = state.tasks.find(candidate => candidate.id === task.id);
    if (current) {
      const updated = {
        ...current, updatedAt: now(), status,
        messages: current.messages.map(message => message.id === responseId ? {
          ...message, text: output, resultStatus: status,
          ...(transcriptTokens !== undefined ? { transcriptTokens } : {}),
        } : message),
      };
      commit({ ...state, tasks: state.tasks.map(candidate => candidate.id === task.id ? updated : candidate) });
    }
    return { ok: true };
  }

  return {
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    selectAgent(id) {
      if (view.agents.some(agent => agent.id === id)) commit({ ...state, activeAgentId: id });
    },
    selectTask(id) {
      const task = state.tasks.find(candidate => candidate.id === id);
      if (task) commit({
        ...state, activeAgentId: task.agentId, selectedTasks: { ...state.selectedTasks, [task.agentId]: task.id },
      });
    },
    newTask() {
      commit({ ...state, selectedTasks: { ...state.selectedTasks, [view.activeAgent.id]: null } });
    },
    addComputerTurn({ input, mode, taskId, proposal, error, reply }) {
      const timestamp = now();
      const current = taskId && state.tasks.find(task => task.id === taskId);
      const task = current || { id: taskId || newId(), agentId: view.activeAgent.id, mode,
        title: taskTitle(input), messages: [], createdAt: timestamp };
      const status = error ? 'error' : 'complete';
      saveTask({ ...task, status, updatedAt: timestamp, messages: [...task.messages,
        { id: newId(), role: 'user', text: input, createdAt: timestamp, computerRequest: true },
        { id: newId(), role: 'assistant', text: error || reply || '', createdAt: timestamp,
          computerRequest: true, computerProposal: proposal, resultStatus: status },
      ] });
      return task.id;
    },
    updateComputerProposal(taskId, proposal) {
      const task = state.tasks.find(task => task.id === taskId);
      const prior = task?.messages.find(message => message.computerProposal?.id === proposal.id);
      if (!prior || prior.computerProposal.status === proposal.status || ['complete','error','expired'].includes(prior.computerProposal.status)) return;
      if (proposal.type === 'laptop-action'
          && newerLaptopActionState(prior.computerProposal.status, proposal.status) !== proposal.status) return;
      const messages = task.messages.map(message => message !== prior ? message : { ...message,
        computerProposal: proposal, resultStatus: ['expired', 'error'].includes(proposal.status) ? 'error' : 'complete' });
      commit({ ...state, tasks: state.tasks.map(item => item !== task ? item : { ...task, messages,
        status: messages.at(-1).resultStatus, updatedAt: now() }) });
    },
    submit,
    submitPrivate,
    createAgent: values => changeAgent(null, values),
    editAgent: changeAgent,
    deleteTask(id) {
      const task = state.tasks.find(candidate => candidate.id === id);
      if (!task) return;
      const selectedTasks = { ...state.selectedTasks };
      if (selectedTasks[task.agentId] === id) selectedTasks[task.agentId] = null;
      commit({ ...state, selectedTasks, tasks: state.tasks.filter(candidate => candidate.id !== id) });
    },
  };
}

export function useWorkspace() {
  const [workspace] = useState(createWorkspace);
  const view = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  return { ...workspace, ...view };
}
