import { getCloudflareContext } from '@opennextjs/cloudflare';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import workshop from '../../workshop-release-data.json';

export const dynamic = 'force-dynamic';

type MediaRoute = { params: Promise<{ file: string }> };
type AssetFetcher = { fetch(request: Request): Promise<Response> };

function getAssets() {
  try {
    return (getCloudflareContext().env as { ASSETS?: AssetFetcher }).ASSETS;
  } catch {
    // A plain Next.js server reads the same assets from public/.
    return undefined;
  }
}

function parseRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;

  if (!match[1]) {
    const tail = Number(match[2]);
    return tail > 0 ? { start: Math.max(size - tail, 0), end: size - 1 } : null;
  }

  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

const blockSize = 2 * 1024 * 1024;

type WorkerReader = ReadableStreamBYOBReader & {
  readAtLeast(size: number, buffer: Uint8Array): Promise<ReadableStreamReadResult<Uint8Array>>;
};

async function sliceStream(body: ReadableStream<Uint8Array>, start: number, end: number, size: number) {
  if (start === 0 && end === size - 1) return body;

  const reader = body.getReader({ mode: 'byob' }) as WorkerReader;
  // Workers can fill these blocks in native code without a JS callback for each network chunk.
  let buffer: Uint8Array = new Uint8Array(Math.min(start, blockSize));
  let remaining = start;
  while (remaining > 0) {
    const block = buffer.subarray(0, Math.min(remaining, buffer.byteLength));
    const { value } = await reader.readAtLeast(block.byteLength, block);
    if (!value?.byteLength) throw new Error('Workshop media ended before the requested byte range');
    remaining -= value.byteLength;
    buffer = value;
  }

  remaining = end - start + 1;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const count = Math.min(remaining, blockSize);
      const { value } = await reader.readAtLeast(count, new Uint8Array(count));
      if (!value?.byteLength) {
        controller.error(new Error('Workshop media ended before the requested byte range'));
        return;
      }

      remaining -= value.byteLength;
      controller.enqueue(value);
      if (remaining === 0) {
        controller.close();
        await reader.cancel();
      }
    },
    cancel: reason => reader.cancel(reason),
  });
}

async function serve(request: Request, { params }: MediaRoute) {
  const { file } = await params;
  if (!Object.hasOwn(workshop.media, file)) return new Response(null, { status: 404 });

  const { bytes, sha256 } = workshop.media[file as keyof typeof workshop.media];
  const etag = '"' + sha256 + '"';
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Type': 'video/mp4',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
  });

  if (request.headers.get('if-none-match')?.split(',').some(tag => {
    const candidate = tag.trim().replace(/^W\//, '');
    return candidate === etag || candidate === '*';
  })) {
    return new Response(null, { status: 304, headers });
  }

  const ifRange = request.headers.get('if-range');
  const rangeRequest = request.method === 'GET' && (!ifRange || ifRange === etag)
    ? request.headers.get('range')
    : null;
  const range = rangeRequest ? parseRange(rangeRequest, bytes) : null;
  if (rangeRequest && !range) {
    headers.set('Content-Range', 'bytes */' + bytes);
    return new Response(null, { status: 416, headers });
  }

  const { start, end } = range ?? { start: 0, end: bytes - 1 };
  headers.set('Content-Length', String(end - start + 1));
  if (range) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes);
  if (request.method === 'HEAD') return new Response(null, { headers });

  const status = range ? 206 : 200;
  const assets = getAssets();
  if (!assets) {
    const path = join(process.cwd(), 'public', 'workshop-assets', 'media', file);
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status, headers });
  }

  const url = new URL('/workshop-assets/media/' + file, request.url);
  const asset = await assets.fetch(new Request(url, {
    headers: range ? { Range: 'bytes=' + start + '-' + end } : undefined,
  }));
  if (!asset.ok || !asset.body) {
    await asset.body?.cancel();
    return new Response(null, { status: 502 });
  }

  // Some asset runtimes return a full response even when Range is supplied.
  const body = range && asset.status === 200 ? await sliceStream(asset.body, start, end, bytes) : asset.body;
  return new Response(body, { status, headers });
}

export const GET = serve;
export const HEAD = serve;
