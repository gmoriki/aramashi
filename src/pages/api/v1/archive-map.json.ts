import type { APIRoute } from 'astro';
import { buildArchiveMapData } from '../../../lib/archiveMapData';

export const GET: APIRoute = () => {
  const payload = buildArchiveMapData();
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
};
