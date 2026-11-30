// @ts-ignore OpenNext generates this entry point during the Cloudflare build.
import openNext from './.open-next/worker.js';
import { serveWorkshopMedia, WORKSHOP_MEDIA_PATH } from './lib/workshop-media';

// @ts-ignore Preserve the generated Worker exports.
export * from './.open-next/worker.js';

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (env.ASSETS && pathname.startsWith(WORKSHOP_MEDIA_PATH)) {
      const file = pathname.slice(WORKSHOP_MEDIA_PATH.length);
      return serveWorkshopMedia(request, file, { assets: env.ASSETS });
    }
    return openNext.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<CloudflareEnv>;
