import { syncApi, maintenance, type SyncEnv } from '../lib/sync-api';

/**
 * Sync API only, for a plain Cloudflare Workers deployment (wrangler.sync.jsonc).
 * The Sites build (worker/index.ts) also serves the Next.js status page; this entry does not.
 */
export default {
  fetch(request: Request, env: SyncEnv, ctx: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith('/api/v1/')) return syncApi(request, env, ctx);
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
  // Collects pruned and orphaned ZIPs even on days with no API traffic.
  scheduled(_controller: ScheduledController, env: SyncEnv, ctx: ExecutionContext) {
    if (env.SYNC_ENABLED === 'true' && env.DB && env.BUCKET) ctx.waitUntil(maintenance(env.DB, env.BUCKET));
  }
};
