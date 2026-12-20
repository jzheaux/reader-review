/**
 * What's prepared for each address, kept on this machine in
 * `~/.reader-review/<address>/`, outside any repo, as the links are in it:
 *
 *   site.json        the address, the admin page's secret, who the people
 *                    are and their secrets, and each document, by its id
 *   docs/<id>.json   a document as it was prepared: its text, and every
 *                    file it reads and image it shows
 *   worker/          the Worker, as it was last built (build.js)
 *
 * Only this user can read it.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = () => process.env.READER_REVIEW_HOME || path.join(os.homedir(), '.reader-review');

/** `https://example.org/board/` as `https://example.org/board`, or an error. */
export function addressOf(at) {
  const url = URL.canParse(at) ? new URL(at) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash || url.username) throw new Error(`--at is where the pages go, such as https://example.org/board, not ${at}`);
  const where = url.pathname.replace(/\/+$/, '');
  // A Worker with an address of its own has all of it; under a site, only its own path.
  if (!where && !ownAddress(url.href)) throw new Error('--at needs a path of its own, such as https://example.org/board: the rest is the site’s');
  return `${url.origin}${where}`;
}

/** Whether `at` is a Worker's own address, `https://<worker>.<account>.workers.dev`, rather than a path a site passes on. */
export const ownAddress = (at) => /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev(?:\/|$)/.test(at);

const dirOf = (at) => path.join(home(), at.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_'));

// Lower-case letters and digits, less those read for one another: 5 bits each, so 130 in all.
const LETTERS = 'abcdefghijkmnpqrstuvwxyz23456789';
export const secret = () => [...crypto.randomBytes(26)].map((b) => LETTERS[b % 32]).join('');

/** A name as part of an address: `Maria José` -> `maria-jose`. */
export const slug = (name) => String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'reviewer';

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The addresses there's something prepared for. */
export function sites() {
  try {
    return fs.readdirSync(home()).map((d) => path.join(home(), d, 'site.json')).filter((f) => fs.existsSync(f)).map((f) => read(f).at);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** The site at `at`, or, without it, the only one there is; `make` makes it when it's new. */
export function open(at, { make = false } = {}) {
  let where = at && addressOf(at);
  if (!where) {
    const all = sites();
    if (!all.length) throw new Error('nothing is prepared yet: say where the pages go with --at, such as --at https://example.org/board');
    if (all.length > 1) throw new Error(`say which with --at: ${all.join(', ')}`);
    [where] = all;
  }
  const dir = dirOf(where);
  const file = path.join(dir, 'site.json');
  let site;
  if (fs.existsSync(file)) site = read(file);
  else if (make) site = { at: where, worker: null, admin: secret(), people: {}, docs: {}, forget: [], deployed: null };
  else throw new Error(`nothing is prepared for ${where}`);
  if (site.at !== where) throw new Error(`${dir} is for ${site.at}, not ${where}`);
  const docFile = (id) => path.join(dir, 'docs', `${id}.json`);
  return {
    site,
    dir,
    save: () => write(file, site),
    page: (id) => read(docFile(id)),
    putPage: (id, page) => write(docFile(id), page),
    dropPage: (id) => fs.rmSync(docFile(id), { force: true }),
  };
}
