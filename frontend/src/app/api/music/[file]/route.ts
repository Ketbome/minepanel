import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { resolveTrack } from '@/lib/music-library';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const track = await resolveTrack((await params).file);
  if (!track) return new Response('Not found', { status: 404 });

  const headers = new Headers({ 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
  // Browsers seek with Range requests
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  let start = 0;
  let end = track.size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), end);
    } else {
      start = Math.max(track.size - Number(range[2]), 0);
    }
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${track.size}` } });
    headers.set('Content-Range', `bytes ${start}-${end}/${track.size}`);
  }
  headers.set('Content-Length', String(end - start + 1));

  const body = Readable.toWeb(createReadStream(track.file, { start, end })) as ReadableStream;
  return new Response(body, { status: range ? 206 : 200, headers });
}
