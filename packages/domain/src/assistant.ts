/**
 * The assistant's data disclosure (brief §5.5, PRD 15 AI-FR-28, decisions
 * D10 and D18).
 *
 * DRAFT, PENDING LEGAL REVIEW. D10 (business and customer data leaving India
 * for third-party AI providers) is not signed off; this copy is the brief's
 * wording, not an approved notice. Bump `ASSISTANT_DISCLOSURE_VERSION` whenever
 * the wording changes: the API stores each acknowledgement against the version
 * and the provider list the person saw, and asks again when either changes.
 *
 * Lives here, next to its version, so the API (which records consent) and the
 * web (which shows the text on the assistant, Assistant usage and Features)
 * cannot drift apart.
 */

/** Current disclosure version. A new value re-asks every user once. */
export const ASSISTANT_DISCLOSURE_VERSION = '2026-10-11.draft';

/** True while the copy below has not been through legal review. */
export const ASSISTANT_DISCLOSURE_IS_DRAFT = true;

export interface AssistantDisclosureCopy {
  heading: string;
  /** Paragraphs, in order. */
  body: string[];
  checkbox: string;
  action: string;
  linkLabel: string;
}

/**
 * Join provider labels for a sentence: "Groq", "Groq and Cerebras",
 * "Groq, Cerebras and OpenRouter".
 */
export function joinProviderLabels(labels: readonly string[]): string {
  const clean = labels.map((l) => l.trim()).filter(Boolean);
  if (clean.length === 0) return 'our AI providers';
  if (clean.length === 1) return clean[0];
  return `${clean.slice(0, -1).join(', ')} and ${clean[clean.length - 1]}`;
}

/** The disclosure text for the providers the status endpoint named. */
export function assistantDisclosure(
  providerLabels: readonly string[],
): AssistantDisclosureCopy {
  const providers = joinProviderLabels(providerLabels);
  return {
    heading: 'Before you start',
    body: [
      `Your questions, and the business and customer data the assistant reads to answer them, are sent to ${providers} to generate replies. These services may process the data outside India.`,
      'Conversations are stored encrypted and kept until you delete them. The assistant follows your role’s permissions and asks before changing anything.',
    ],
    checkbox: 'I understand',
    action: 'Start using the assistant',
    linkLabel: 'How the assistant handles data',
  };
}
