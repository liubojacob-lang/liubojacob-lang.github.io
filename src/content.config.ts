import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    updated: z.coerce.date().optional(),
    permalink: z.string(),
    category: z.string(),
    tags: z.array(z.string()).default([]),
    featured: z.boolean().default(true),
    pinned: z.boolean().default(false),
    badge: z.string().default('技术实战'),
    words: z.string().optional(),
    readingTime: z.number().optional(),
    calloutType: z.enum(['archive', 'reference']).optional(),
    calloutHtml: z.string().optional(),
    keyPoints: z.array(z.string()).optional(),
    keySummary: z.array(z.string()).optional(),
    hasChecklist: z.boolean().optional(),
  }),
});

export const collections = { posts };
