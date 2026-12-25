import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import { createAuthRoutes, requireOwnPassword, requireSession } from './auth.ts';
import { claimRoutes } from './claims.ts';
import type { Db } from './db.ts';
import { documentTypeRoutes } from './documents.ts';
import { holidayRoutes } from './holiday-routes.ts';
import { ApiError, type AppEnv } from './http.ts';
import { userRoutes } from './user-routes.ts';

/** Blocks cross-site requests. Browsers always send Origin with requests that change data. */
const sameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const origin = c.req.header('Origin');
  const safe = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (!safe && origin !== undefined) {
    const host = URL.canParse(origin) ? new URL(origin).host : null;
    if (host !== c.req.header('Host')) throw new ApiError(403, 'cross_origin');
  }
  await next();
});

export function createApp(db: Db) {
  const { publicRoutes, sessionRoutes } = createAuthRoutes();

  // Order matters: every route added after `requireOwnPassword` needs a signed-in user.
  const api = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set('db', db);
      c.header('Cache-Control', 'no-store');
      await next();
    })
    .use(sameOrigin)
    .use(
      bodyLimit({
        maxSize: 100 * 1024,
        onError: () => {
          throw new ApiError(413, 'too_large');
        },
      }),
    )
    // Read the body before checking who is asking. Otherwise someone could start a request, lose
    // their access while slowly sending the rest, and still have it carried out.
    .use(async (c, next) => {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') await c.req.text();
      await next();
    })
    .route('/', publicRoutes)
    .use(requireSession)
    .route('/', sessionRoutes)
    .use(requireOwnPassword)
    .route('/users', userRoutes)
    .route('/claims', claimRoutes)
    .route('/holidays', holidayRoutes)
    .route('/document-types', documentTypeRoutes)
    .all('*', () => {
      throw new ApiError(404, 'not_found');
    });

  const app = new Hono();
  app.use(
    secureHeaders({
      xFrameOptions: 'DENY',
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    }),
  );
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, fields: error.fields } }, error.status);
    }
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: { code: 'internal', fields: {} } }, 500);
  });
  app.route('/api', api);

  // The built web app. Unknown paths return index.html because routing happens in the browser.
  app.use(serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ root: './dist', path: 'index.html' }));
  return app;
}
