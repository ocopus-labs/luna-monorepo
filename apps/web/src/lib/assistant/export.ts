import {
  formatDateTime,
  messageText,
  toolCalls,
  toolLabel,
  type AgentMessage,
} from '@ocopus/client-core';

/**
 * A conversation as Markdown for its owner (PRD 15 AI-FR-08), times in the
 * business timezone. Built and downloaded in memory; nothing is stored.
 */
export function conversationMarkdown(
  title: string,
  messages: readonly AgentMessage[],
  timeZone: string,
): string {
  const lines = [`# ${title}`, ''];
  for (const m of messages) {
    const when = m.createdAt ? formatDateTime(m.createdAt, { timeZone }) : '';
    lines.push(`**${m.role === 'user' ? 'You' : 'Assistant'}**${when ? ` · ${when}` : ''}`, '');
    const used = toolCalls(m).map((c) => toolLabel(c.toolName));
    if (used.length) lines.push(`_Used: ${used.join(', ')}_`, '');
    const text = messageText(m);
    if (text) lines.push(text, '');
  }
  return lines.join('\n');
}

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function exportFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  return `${slug || 'conversation'}.md`;
}
