import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';

/**
 * Content collections (marketing-brief §3.1). Every page type shares one
 * frontmatter core: who wrote it, who checked it and against what, when it
 * last changed, its sources and its FAQ. `{name}` in a title or description
 * is the brand name (filled at render; the brand guard forbids hardcoding it).
 *
 * The claims each feature page makes are tied to the allowlist in
 * src/content/claims.ts (test/content.test.ts): a feature page can only
 * exist for something the app ships.
 */

const source = z.object({
  title: z.string().min(3),
  url: z.url(),
  /** "CBIC", "GSTN", "petpooja.com"… */
  publisher: z.string().min(2),
  /** Primary (the regulator or the vendor itself) or secondary (a commentator). */
  kind: z.enum(['primary', 'secondary']).default('primary'),
  /** When we read it (YYYY-MM-DD). */
  accessed: z.coerce.date(),
});

const faq = z.object({
  q: z.string().min(8),
  a: z.string().min(8),
});

const related = z
  .object({
    features: z.array(z.string()).default([]),
    guides: z.array(z.string()).default([]),
    terms: z.array(z.string()).default([]),
  })
  .default({ features: [], guides: [], terms: [] });

const core = z.object({
  title: z.string().min(8).max(70),
  /** Meta description: ≤ 155 characters, says what the page answers. */
  description: z.string().min(50).max(160),
  /** The answer-first lede under the H1: one or two plain sentences. */
  summary: z.string().min(40).max(420),
  updated: z.coerce.date(),
  author: z.string().min(3),
  reviewer: z.string().min(3),
  sources: z.array(source).default([]),
  faqs: z.array(faq).default([]),
  related,
});

const features = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/features' }),
  schema: core.extend({
    /** H1 when it differs from the title (keyword-led). */
    h1: z.string().min(8),
    /** Menu label and hub card title. */
    label: z.string().min(2).max(40),
    /** Registry slugs and capability ids this page claims (src/content/claims.ts). */
    claims: z.array(z.string()).min(1),
    /** The registry slug whose minimumTier is "the plan" for this page. */
    tierOf: z.string().optional(),
    shot: z.string(),
    shotAlt: z.string().min(20),
    shotFrame: z.enum(['browser', 'phone']).default('browser'),
    order: z.number().int(),
  }),
});

const guides = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/guides' }),
  schema: core.extend({
    kind: z.enum(['Article', 'TechArticle']).default('Article'),
    /** Real, ordered steps: emitted as HowTo. */
    steps: z.array(z.object({ name: z.string().min(3), text: z.string().min(10) })).optional(),
    published: z.coerce.date(),
  }),
});

const compare = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/compare' }),
  schema: core.extend({
    h1: z.string().min(8),
    competitor: z.string().optional(),
    /** The date every competitor fact on the page is "as of". */
    asOf: z.coerce.date(),
    /** Comparison pages ship marked; the flag is cleared after legal sign-off. */
    legalReview: z.enum(['pending', 'approved']),
  }),
});

const useCases = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/for' }),
  schema: core.extend({
    h1: z.string().min(8),
    label: z.string().min(2).max(40),
    /** `LAUNCH_CONFIG.launchBusinessTypes` entry this page describes. */
    businessType: z.enum(['restaurant', 'cafe', 'bar', 'food_truck']),
    shot: z.string(),
    shotAlt: z.string().min(20),
    shotFrame: z.enum(['browser', 'phone']).default('browser'),
    order: z.number().int(),
  }),
});

const glossary = defineCollection({
  loader: file('./src/content/glossary.json'),
  schema: z.object({
    term: z.string().min(2),
    /** The expansion or alternative name ("Kitchen order ticket"). */
    alt: z.string().optional(),
    /** One sentence: the definition itself. */
    definition: z.string().min(20).max(320),
    detail: z.string().optional(),
    see: z.object({ href: z.string().startsWith('/'), label: z.string() }).optional(),
    source: source.optional(),
  }),
});

export const collections = { features, guides, compare, useCases, glossary };
