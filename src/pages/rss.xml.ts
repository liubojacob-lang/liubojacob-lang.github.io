import type { APIContext } from 'astro';
import { createRssResponse } from '../lib/rss';

export async function GET(context: APIContext) {
  return createRssResponse(context);
}
