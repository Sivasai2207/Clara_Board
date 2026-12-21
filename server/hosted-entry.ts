/**
 * The hosted board as a host runs it: one `fetch` handler, made from the environment the
 * first time a request comes. Built to `dist/hosted.js`; Vercel calls it from
 * `api/index.mjs`, and any host that runs a Web `fetch` handler can do the same.
 *
 * Settings that are missing or wrong answer every request with a page that names them, so a
 * deploy that forgot one says so in the browser and in the host's log, and shows no value.
 */
import { existsSync } from 'node:fs';
import { isClaraError } from '../library/errors.js';
import { type Assets, loadAssets } from './assets.js';
import { hostedApp, hostedOptionsFromEnv } from './hosted.js';

export { hostedApp, hostedOptionsFromEnv } from './hosted.js';

export interface HostedHandlerOptions {
  /** The built web app to serve too, when the host does not serve it as static files. */
  web?: string;
  /** Overrides, for tests. */
  fetch?: typeof fetch;
  api?: string;
  githubWeb?: string;
}

export type Handler = (request: Request) => Promise<Response>;

export function hostedHandler(
  env: Record<string, string | undefined>,
  options: HostedHandlerOptions = {},
): Handler {
  let app: ReturnType<typeof hostedApp> | undefined;
  let refusal: { message: string; hint: string } | undefined;
  const make = () => {
    try {
      const assets: Assets | undefined =
        options.web !== undefined && existsSync(options.web) ? loadAssets(options.web) : undefined;
      app = hostedApp({
        ...hostedOptionsFromEnv(env),
        ...(assets === undefined ? {} : { assets }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.api === undefined ? {} : { api: options.api }),
        ...(options.githubWeb === undefined ? {} : { web: options.githubWeb }),
        onBug: (error) => console.error('clara: a bug in the hosted board', error),
      });
    } catch (error) {
      if (!isClaraError(error)) throw error;
      refusal = { message: error.message, hint: error.hint };
      console.error(`clara: ${error.message} ${error.hint}`);
    }
  };
  return async (request) => {
    if (app === undefined && refusal === undefined) make();
    if (app !== undefined) return app.fetch(request);
    const { message, hint } = refusal as { message: string; hint: string };
    if (new URL(request.url).pathname === '/api/me' && env.CLARA_MODE === 'organization')
      return new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'UNCONFIGURED',
            message: 'Clara organization is not configured.',
            hint: 'Review the hosting configuration.',
          },
        }),
        {
          status: 503,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
            'x-clara-organization': '1',
          },
        },
      );
    if (new URL(request.url).pathname === '/api/workspace')
      return new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'UNCONFIGURED',
            message: 'Clara hosting is not configured.',
            hint: 'Check required Vercel environment variables and function logs.',
          },
        }),
        {
          status: 503,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
            'x-clara-workspace': '1',
          },
        },
      );
    return new Response(`This board is not set up yet.\n${message}\n${hint}\n`, {
      status: 500,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  };
}
