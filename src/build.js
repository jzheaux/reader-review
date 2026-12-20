/**
 * The Worker, bundled into one module with reader's renderer, the pages it
 * serves, who they're for, and the script each page runs. Its `node:crypto`
 * and `node:buffer` are the Worker's own.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { readerPlugin, reviewScripts, languagesIn } from 'reader/build';
import { ownAddress } from './store.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** What the Worker is told of `store`'s site: `{ AT, ZONE, PEOPLE, ADMIN, PAGES, FORGET }`. */
export function told(store) {
  const { site } = store;
  const used = new Set(Object.values(site.docs).flatMap((d) => d.people));
  return {
    AT: new URL(site.at).pathname.replace(/\/$/, ''),
    ZONE: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // The admin page shows each person's link; its own is kept only by its hash.
    PEOPLE: Object.entries(site.people).filter(([key]) => used.has(key)).map(([key, p]) => ({ key, name: p.name, slug: p.slug, link: `${p.slug}-${p.secret}` })),
    ADMIN: sha(`reviews-${site.admin}`),
    PAGES: Object.entries(site.docs).map(([id, d]) => ({ ...store.page(id), people: d.people, writer: d.writer })),
    FORGET: site.forget,
  };
}

/** The Worker's code, for what it's `told`. */
export async function code(what) {
  const languages = [...new Set(what.PAGES.flatMap((p) => languagesIn(p.text)))].sort();
  const all = { ...what, SCRIPTS: await reviewScripts({ languages }) };
  const { outputFiles } = await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../worker/worker.js', import.meta.url))],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: 'es2022',
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: 'eof',
    logLevel: 'warning',
    external: ['cloudflare:workers', 'node:crypto', 'node:buffer'],
    plugins: [{
      name: 'reader-review',
      setup(build) {
        build.onResolve({ filter: /^review:told$/ }, () => ({ path: 'told', namespace: 'review' }));
        build.onLoad({ filter: /.*/, namespace: 'review' }, () => ({ contents: Object.entries(all).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};`).join('\n'), loader: 'js' }));
      },
    }, readerPlugin({ languages, server: true })],
  });
  return outputFiles[0].text;
}

/** `https://example.org/board` -> `example-board`; a Worker's own address, `https://reviews.me.workers.dev`, is its name. */
export const workerName = (at) => {
  const { hostname, pathname } = new URL(at);
  if (ownAddress(at)) return hostname.split('.')[0];
  return `${hostname.split('.')[0]}${pathname}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 54);
};

/** Writes the Worker and its `wrangler.json` in the site's own folder, and says where. */
export async function build(store) {
  const { site } = store;
  const out = path.join(store.dir, 'worker');
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(out, 'worker.js'), await code(told(store)), { mode: 0o600 });
  fs.writeFileSync(path.join(out, 'wrangler.json'), `${JSON.stringify({
    name: site.worker,
    main: 'worker.js',
    compatibility_date: '2026-11-19',
    compatibility_flags: ['nodejs_compat'],
    no_bundle: true,
    // At its own address, on workers.dev; or none, and the site passes it what comes to its path.
    workers_dev: ownAddress(site.at),
    preview_urls: false,
    durable_objects: { bindings: [{ name: 'PAGES', class_name: 'ReviewPage' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['ReviewPage'] }],
    // Errors are logged; requests, whose addresses are the links, aren't.
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
  }, null, 2)}\n`);
  return out;
}
