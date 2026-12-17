import { listTracks } from '@/lib/music-library';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json({ tracks: await listTracks() }, { headers: { 'Cache-Control': 'no-store' } });
}
