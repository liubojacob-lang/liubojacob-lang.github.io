import type { APIRoute } from 'astro';
import { formatDate, getAllPosts, getPostUrl } from '../lib/posts';

export const GET: APIRoute = async () => {
  const posts = await getAllPosts();
  const payload = posts.map((post) => ({
    title: post.data.title,
    description: post.data.description,
    url: getPostUrl(post),
    date: formatDate(post.data.date),
    category: post.data.category,
    tags: post.data.tags,
    featured: post.data.featured,
    badge: post.data.badge,
  }));

  return new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
