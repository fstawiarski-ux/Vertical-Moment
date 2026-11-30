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

async function servePartialAsset(assets: AssetFetcher, url: URL, headers: Headers, bytes: number, start: number, end: number) {
  const cache = (caches as CacheStorage & { default: Cache }).default;
  const cacheUrl = new URL(url);
  cacheUrl.searchParams.set('workshop-ranges', 'v1');
  const key = new Request(cacheUrl);
  const request = new Request(key, { headers: { Range: 'bytes=' + start + '-' + end } });
  const cached = await cache.match(request);
  if (cached?.status === 206) return cached;
  await cached?.body?.cancel();

  const asset = await assets.fetch(new Request(url));
  if (!asset.ok || !asset.body) {
    await asset.body?.cancel();
    return new Response(null, { status: 502 });
  }

  // The edge cache serves byte ranges natively once it has a complete asset of known length.
  const fullHeaders = new Headers(headers);
  fullHeaders.delete('Content-Range');
  fullHeaders.set('Content-Length', String(bytes));
  await cache.put(key, new Response(asset.body, { headers: fullHeaders }));
  const partial = await cache.match(request);
  if (partial?.status === 206) return partial;
  await partial?.body?.cancel();
  return new Response(null, { status: 502 });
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
  if (range && (start !== 0 || end !== bytes - 1)) {
    return servePartialAsset(assets, url, headers, bytes, start, end);
  }
  const asset = await assets.fetch(new Request(url));
  if (!asset.ok || !asset.body) {
    await asset.body?.cancel();
    return new Response(null, { status: 502 });
  }
  return new Response(asset.body, { status, headers });
}

export const GET = serve;
export const HEAD = serve;
