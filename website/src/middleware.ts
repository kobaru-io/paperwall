// Kept as middleware.ts, not Next 16's proxy.ts: proxy.ts runs on the Node.js
// runtime, which OpenNext for Cloudflare supports only as experimental and
// unmaintained. Do not run the middleware-to-proxy codemod here.
import createMiddleware from 'next-intl/middleware';
import { routing } from './i18n/routing';

export default createMiddleware(routing);

export const config = {
  matcher: ['/((?!_next|_vercel|.*\\..*).*)'],
};
