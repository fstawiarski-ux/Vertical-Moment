import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { serveWorkshopMedia } from '../../../lib/workshop-media';

export const dynamic = 'force-dynamic';

async function serve(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  return serveWorkshopMedia(request, file, {
    open(file, start, end) {
      const path = join(process.cwd(), 'public', 'workshop-assets', 'media', file);
      return Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>;
    },
  });
}

export const GET = serve;
export const HEAD = serve;
