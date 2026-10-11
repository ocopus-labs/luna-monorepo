import { getCollection, type CollectionEntry } from 'astro:content';
import { FEATURE_REGISTRY, TIER_LABELS } from '@ocopus/domain';
import { BRAND } from './config';

/** `{name}` in frontmatter is the brand name (the guard forbids hardcoding it). */
export const brand = (text: string): string => text.replaceAll('{name}', BRAND.name);

export const SECTION = {
  features: { path: '/features', title: 'Features' },
  guides: { path: '/guides', title: 'Guides' },
  compare: { path: '/compare', title: 'Compare' },
  useCases: { path: '/for', title: 'Business types' },
} as const;

export type Section = keyof typeof SECTION;

export const pathOf = (section: Section, id: string): string => `${SECTION[section].path}/${id}`;

/** "11 October 2026", in IST (the dates are calendar days). */
export function formatDate(d: Date): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(d);
}
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** "Growth and above", from the registry, for a feature page's plan line. */
export function tierLine(slug: string | undefined): string | null {
  if (!slug) return null;
  const f = FEATURE_REGISTRY.find((x) => x.slug === slug);
  if (!f) return null;
  if (f.minimumTier === 'FREE') return 'Every plan, including Free';
  if (f.minimumTier === 'ENTERPRISE') return 'Enterprise';
  return `${TIER_LABELS[f.minimumTier]} and above${f.freePick ? ' (one of the picks on Free)' : ''}`;
}

export interface LinkItem {
  href: string;
  title: string;
  note?: string;
}

/** Resolve a page's `related` ids to links; an unknown id fails the build. */
export async function relatedLinks(related: { features: string[]; guides: string[]; terms: string[] }): Promise<{
  features: LinkItem[];
  guides: LinkItem[];
  terms: LinkItem[];
}> {
  const [features, guides, glossary] = await Promise.all([getCollection('features'), getCollection('guides'), getCollection('glossary')]);
  const pick = <T extends { id: string }>(all: T[], ids: string[], kind: string): T[] =>
    ids.map((id) => {
      const hit = all.find((e) => e.id === id);
      if (!hit) throw new Error(`related ${kind} "${id}" does not exist`);
      return hit;
    });
  return {
    features: pick(features, related.features, 'feature').map((e) => ({ href: pathOf('features', e.id), title: e.data.label, note: brand(e.data.description) })),
    guides: pick(guides, related.guides, 'guide').map((e) => ({ href: pathOf('guides', e.id), title: brand(e.data.title), note: brand(e.data.description) })),
    terms: pick(glossary, related.terms, 'term').map((e) => ({ href: `/glossary#${e.id}`, title: e.data.term, note: e.data.definition })),
  };
}

export const byOrder = <T extends { data: { order: number } }>(a: T, b: T) => a.data.order - b.data.order;

export type Feature = CollectionEntry<'features'>;
export type Guide = CollectionEntry<'guides'>;
