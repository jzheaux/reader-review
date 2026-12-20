/**
 * `reader-review`: prepares documents for review, and puts them up. Preparing
 * changes nothing on the web; deploying puts up all that's prepared.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { open, secret, ownAddress } from './store.js';
import { prepare, changed, remove, keyOf, hash } from './prepare.js';
import { build, workerName } from './build.js';

const USAGE = `usage: reader-review prepare <folder or file>... [--at <url>] [--worker <name>] [--reader <folder>]
       reader-review list
       reader-review deploy [--dry-run]
       reader-review remove <file>... [--forget]
       reader-review new-link <name>
       reader-review new-link --admin

  prepare    add documents to what's prepared, or update ones already there:
             branches in mode: commenting, with a live-until still to come
  list       what's prepared, who gets what, and their links
  deploy     put up everything that's prepared, on Cloudflare, with wrangler
  remove     take a document out, from the next deploy; what was written on
             it is kept, and preparing it again brings it back, unless --forget
  new-link   a new link for one person, or for your own page, from the next
             deploy; the old one stops working then

  --at <url>         where the pages go, such as https://example.org/board, a path
                     a site passes on, or a Worker's own address on workers.dev,
                     https://<worker>.<account>.workers.dev;
                     needed the first time, and when there's more than one
  --worker <name>    what Cloudflare calls the Worker
                     (default: from the address, such as example-board)
  --reader <folder>  the folder you open reader on, where you'll Import
                     (default: the outermost above the document with a .reader)
  --dry-run          build the Worker, and don't put it up
`;

const say = (line = '') => process.stdout.write(`${line}\n`);
const linkOf = (site, p) => `${site.at}/${p.slug}-${p.secret}`;
const adminOf = (site) => `${site.at}/reviews-${site.admin}`;
const table = (rows) => {
  const width = Math.max(...rows.map(([a]) => a.length));
  for (const [a, b] of rows) say(`  ${a.padEnd(width)}   ${b}`);
};

/** What's deployed is this, by each document's text, the links, and what's to be forgotten. */
const stamp = (store) => hash(JSON.stringify([store.site.admin, store.site.people, Object.entries(store.site.docs).map(([id]) => store.page(id)), store.site.forget]));

function links(store) {
  const { site } = store;
  const used = Object.entries(site.people).filter(([key]) => Object.values(site.docs).some((d) => d.people.includes(key)));
  say(site.deployed === stamp(store) ? 'Links:' : site.deployed ? 'Links (what has changed isn’t up until you deploy):' : 'Links (not working until you deploy):');
  table([...used.map(([, p]) => [p.name, linkOf(site, p)]), ['You', adminOf(site)]]);
}

const commands = {
  async prepare(store, files, { reader, worker }) {
    if (!files.length) throw new Error(`prepare what?\n\n${USAGE}`);
    store.site.worker = worker ?? store.site.worker ?? workerName(store.site.at);
    if (ownAddress(store.site.at) && store.site.worker !== workerName(store.site.at)) throw new Error(`a Worker at ${new URL(store.site.at).host} is called ${workerName(store.site.at)}`);
    const { made, skipped } = await prepare(store, files, { reader });
    for (const root of new Set(made.map((m) => m.root))) {
      const here = made.filter((m) => m.root === root);
      say(`Prepared ${here.length} document${here.length === 1 ? '' : 's'}, to import in the reader opened on ${root}`);
      table(here.map((m) => [m.rel, `${m.names.join(', ')}${m.names.length > 1 ? ' (shared)' : ''}`]));
    }
    for (const m of made) for (const image of m.missing) say(`${m.rel}: no ${image}, so it isn't shown`);
    for (const s of skipped) say(`Skipped ${s.file}: ${s.why}`);
    if (!made.length) return 1;
    say();
    links(store);
    return 0;
  },

  async list(store) {
    const docs = Object.values(store.site.docs);
    if (!docs.length) say('Nothing is prepared.');
    else {
      table(docs.map((d) => [d.file, `${d.people.map((p) => store.site.people[p].name).join(', ')}${changed(d) ? '   (changed since it was prepared)' : ''}`]));
      say();
      links(store);
    }
    return 0;
  },

  async deploy(store, _, { 'dry-run': dry }) {
    const { site } = store;
    for (const d of Object.values(site.docs)) if (changed(d)) say(`${d.file} has changed since it was prepared: what goes up is as it was then`);
    const out = await build(store);
    const wrangler = path.join(path.dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js');
    const { status } = spawnSync(process.execPath, [wrangler, 'deploy', ...(dry ? ['--dry-run'] : [])], { cwd: out, stdio: 'inherit' });
    if (status !== 0) throw new Error('wrangler didn’t put it up');
    if (dry) return 0;
    site.deployed = stamp(store);
    store.save();
    // The admin page, opened, carries out what's to be forgotten, and shows the site passes its path on.
    // A new address, or a site's new version, takes a moment to reach everywhere.
    let res;
    for (let tries = 0; tries < 6; tries++) {
      if (tries) await new Promise((go) => setTimeout(go, 5000));
      res = await fetch(adminOf(site), { method: 'HEAD', signal: AbortSignal.timeout(30000) }).catch((err) => ({ ok: false, status: err.message, headers: new Headers() }));
      if (res.ok) break;
    }
    // HEAD, so checking isn't looking: what's new stays new on the writer's page.
    if (res.ok && res.headers.get('X-Reader-Review') === 'reviews') {
      site.forget = [];
      site.deployed = stamp(store);
      store.save();
      say('\nIt’s up.');
      links(store);
    } else {
      say(`\nThe Worker ${site.worker} is up, but ${site.at} doesn’t reach it yet (${res.status}).`);
      say(ownAddress(site.at) ? 'Its address may take a few minutes to start working: run reader-review list, and try your link again.' : 'The site has to pass that path on to it: see "The site’s part" in README.md.');
    }
    return 0;
  },

  async remove(store, files, { forget }) {
    if (!files.length) throw new Error(`remove what?\n\n${USAGE}`);
    for (const f of files) {
      const abs = path.resolve(f);
      const found = Object.entries(store.site.docs).find(([, d]) => path.join(d.root, d.file) === abs || d.file === f);
      if (!found) throw new Error(`${f} isn't prepared`);
      remove(store, found[0], { forget });
      say(`${found[1].file} comes down with the next deploy${forget ? ', and what was written on it is deleted' : '; what was written on it is kept'}`);
    }
    return 0;
  },

  async 'new-link'(store, names, { admin }) {
    const { site } = store;
    if (admin) site.admin = secret();
    else {
      const person = site.people[keyOf(names.join(' '))];
      if (!person) throw new Error(`there's no ${names.join(' ') || 'name given'}: there's ${Object.values(site.people).map((p) => p.name).join(', ')}`);
      person.secret = secret();
    }
    store.save();
    links(store);
    return 0;
  },
};

export async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || ['-h', '--help', 'help'].includes(command)) {
    say(USAGE);
    return command ? 0 : 1;
  }
  if (!Object.hasOwn(commands, command)) throw new Error(`there's no ${command}\n\n${USAGE}`);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { at: { type: 'string' }, worker: { type: 'string' }, reader: { type: 'string' }, forget: { type: 'boolean' }, admin: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
  });
  if (values.reader && !fs.existsSync(values.reader)) throw new Error(`there's no ${values.reader}`);
  return commands[command](open(values.at, { make: command === 'prepare' }), positionals, values);
}
