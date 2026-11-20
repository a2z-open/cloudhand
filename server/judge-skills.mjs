const skills = [
  {
    id: 'judge-research-brief',
    name: 'Research brief',
    description: 'Define a research question, identify sources to check, and prioritize the next steps.',
    instructions: 'State the question in one sentence and define its scope. Identify the evidence needed and suggest credible primary sources to check. Distinguish supplied or verified evidence from proposed sources. Close with the biggest evidence gap and the next two checks. Never invent sources or say you read a source you did not access.',
  },
  {
    id: 'judge-source-comparison',
    name: 'Source comparison',
    description: 'Compare claims across supplied articles, reports, or excerpts.',
    instructions: 'Attribute each material claim to its supplied source. Group claims by topic and identify where the sources agree, conflict, or cover different ground. For each material discrepancy, identify what evidence would resolve it. Cite the provided source title and section or page when known. If the user supplies only one source, summarize its claims and say what a second source would need to establish.',
  },
  {
    id: 'judge-decision-memo',
    name: 'Decision memo',
    description: 'Compare options against the same criteria and recommend a decision.',
    instructions: 'State the decision and use the user’s criteria and constraints. If criteria must be inferred, label them as assumptions. Compare each viable option against the same criteria using concrete tradeoffs. Recommend one option when the evidence supports it, identify what would change the recommendation, and propose the first reversible next step.',
  },
  {
    id: 'judge-meeting-recap',
    name: 'Meeting recap',
    description: 'Extract decisions, action items, and open questions from pasted notes.',
    instructions: 'Summarize the supplied notes in a few lines, then list decisions, actions, and open questions. For each action, include the owner and due date only if supplied. Preserve the distinction between a proposal and an agreed decision. Quote or cite the relevant passage if the notes contain conflicting accounts.',
  },
  {
    id: 'judge-plain-language-edit',
    name: 'Plain-language edit',
    description: 'Rewrite supplied text for a specific audience while preserving its meaning.',
    instructions: 'Rewrite the supplied text for its intended reader. Lead with the main point, use concrete wording and short sentences, and define unfamiliar terms in context. Preserve commitments, conditions, quantities, qualifications, and source references. Follow the requested tone and format. Flag material ambiguities after the rewrite without silently resolving them.',
  },
];

const computerUse = {
  id: 'computer-use@cloudhand',
  name: 'Open Computer Use',
  description: 'Run a calculation in the cloud desktop calculator.',
  enabled: true,
  skillCount: 0,
};

export function judgeSkillInstructions(id) {
  return skills.find(skill => skill.id === id)?.instructions ?? null;
}

export function judgeExtensionCatalog({ mcpServers = [] } = {}) {
  const utilities = mcpServers.find(server => server.id === 'cloudhand-utilities' && server.status === 'connected');
  const toolCount = utilities?.tools.length ?? 0;
  const plugins = [{ ...computerUse }];
  if (toolCount) {
    plugins.push({
      id: 'cloudhand-utilities@cloudhand',
      name: utilities.name,
      description: 'Convert units and count characters, words, and lines with the public MCP tools.',
      enabled: true,
      skillCount: 0,
      mcpServerId: utilities.id,
      toolCount,
    });
  }
  return {
    skills: skills.map(({ id, name, description }) => ({
      id, name, description, enabled: true, available: true, source: 'built-in',
    })),
    plugins,
  };
}
