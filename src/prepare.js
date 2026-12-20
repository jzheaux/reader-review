/**
 * Documents made ready to host: each branch in `mode: commenting` that's
 * still live, with its record kept in the folder reader is opened on, so
 * that Import there knows what comes back.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createContent, createReviews, stateOf, writer as writing } from 'reader/review';
import { exportHtml } from 'reader/export';
import { blankComments, readAsides } from 'reader/asides';
import { render } from 'reader/render';
import { secret, slug } from './store.js';

const DOC = /\.(?:md|markdown)$/i;
export const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** The folder reader is opened on for `file`, as far as can be told: the outermost above it with a `.reader`. */
export function rootOf(file) {
  let found = null;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.reader'))) found = dir;
    if (dir === path.dirname(dir)) return found ?? path.dirname(file);
  }
}

/** Every document at `given`, a file or a folder, by its whole path. */
function documents(given) {
  const abs = path.resolve(given);
  if (!fs.existsSync(abs)) throw new Error(`there's no ${given}`);
  if (!fs.statSync(abs).isDirectory()) return [abs];
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules')
    .flatMap((e) => (e.isDirectory() ? documents(path.join(abs, e.name)) : e.isFile() && DOC.test(e.name) ? [path.join(abs, e.name)] : []))
    .sort();
}

/** One page as the Worker carries it: its text, and every file it reads and image it shows. */
function carried(content, rel, { writer }) {
  const page = createReviews(content).host(rel, { writer });
  const reads = {};
  const images = {};
  const { missing } = exportHtml({
    read: (r) => {
      if (r === rel) return { text: page.text };
      const { text } = content.read(r);
      reads[r] = blankComments(text);
      return { text };
    },
    bytes: (r) => {
      const bytes = fs.readFileSync(content.statFile(r).abs);
      images[r] = bytes.toString('base64');
      return bytes;
    },
  }, rel, { live: true, lines: true });
  return { page: { ...page, reads, images }, missing };
}

/** `board-walkthrough.ana.md` for Ana alone is `board-walkthrough`: the address says whose it is. */
function nameOf(rel, reviewers) {
  const stem = path.posix.basename(rel).replace(DOC, '');
  const own = reviewers.length === 1 && [slug(reviewers[0].name), slug(reviewers[0].name.split(/\s+/)[0])].find((s) => stem.toLowerCase().endsWith(`.${s}`));
  return slug(own ? stem.slice(0, -own.length - 1) : stem);
}

export const keyOf = (name) => name.trim().toLowerCase();

/**
 * Prepares the documents at `given` for the site `store`: `{ made, skipped
 * }`, `made` as `[{ rel, root, names, missing }]`, `skipped` as `[{ file, why }]`.
 * `reader` is the folder reader is opened on, when it isn't found (`rootOf`).
 */
export async function prepare(store, given, { reader = null } = {}) {
  const { site } = store;
  const made = [];
  const skipped = [];
  for (const abs of [...new Set(given.flatMap(documents))]) {
    const root = reader ? path.resolve(reader) : rootOf(abs);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (rel.startsWith('../')) throw new Error(`${abs} isn't under ${root}`);
    const text = fs.readFileSync(abs, 'utf8');
    const { state, why } = stateOf(text);
    if (state == null || state === 'closed') {
      skipped.push({ file: rel, why });
      continue;
    }
    const writer = await writing(root);
    let it;
    try {
      it = carried(createContent(root), rel, { writer });
    } catch (err) {
      skipped.push({ file: rel, why: err.message });
      continue;
    }
    const { page, missing } = it;
    for (const { name } of page.reviewers) {
      const key = keyOf(name);
      if (site.people[key]) continue;
      const taken = new Set(Object.values(site.people).map((p) => p.slug));
      let s = slug(name);
      for (let i = 2; taken.has(s); i++) s = `${slug(name)}-${i}`;
      site.people[key] = { name, slug: s, secret: secret() };
    }
    const others = Object.entries(site.docs).filter(([id]) => id !== page.id).map(([, d]) => d);
    const shares = (d) => d.people.some((p) => page.reviewers.some((r) => keyOf(r.name) === p));
    const base = nameOf(rel, page.reviewers);
    let name = base;
    for (let i = 2; others.some((d) => d.name === name && shares(d)); i++) name = `${base}-${i}`;
    const { title } = render(page.text, { file: rel });
    store.putPage(page.id, { ...page, name, title, opening: openingOf(page.text), colours: coloursOf(page.text, page.reviewers), counts: /^#{1,6} \[[ xX]\] /m.test(page.text) ? 'section' : 'item' });
    site.docs[page.id] = { file: rel, root, name, title, people: page.reviewers.map((r) => keyOf(r.name)), source: hash(text), writer };
    site.forget = site.forget.filter((id) => id !== page.id);
    made.push({ rel, root, names: page.reviewers.map((r) => r.name), missing });
  }
  store.save();
  return { made, skipped };
}

/** Its first sentence, as plain words, to show on a reviewer's list: what it's about, before it's opened. */
export function openingOf(text) {
  const body = text.replace(/^(-{3,})\r?\n[\s\S]*?\r?\n\1\r?\n/, '').replace(/<!--[\s\S]*?-->/g, '');
  const line = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^(#|~|>|:::|\+\+\+|```|---|\||!\[|<|- \[|[-*+] |\d+[.)] |@ )/.test(l));
  if (!line) return '';
  const words = line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[a-z-]+:\[([^\]]*)\]/g, '$1').replace(/\[([^\]]*)\]\{[^}]*\}/g, '$1').replace(/[*_`]+/g, '').replace(/\\(.)/g, '$1');
  const first = /^.+?[.!?]["”’)]?(?=\s|$)/.exec(words)?.[0] ?? words;
  return first.length > 160 ? `${first.slice(0, 159).replace(/\s+\S*$/, '')}…` : first;
}

/** Each reviewer's colour on `text`, as reader draws their chip: `{ alias: 'var(--gm-key-3)' }`, or an author's own. */
export function coloursOf(text, reviewers) {
  return Object.fromEntries(reviewers.map(({ alias }) => {
    const [aside] = readAsides(`${text.replace(/\s*$/, '')}\n\n<!-- -->\n\nA line.\n~${alias} An aside.\n`).slice(-1);
    return [alias, aside?.by?.who?.color ?? null];
  }));
}

/** Whether the document `doc` reads otherwise than when it was prepared, or is gone. */
export function changed(doc) {
  try {
    return hash(fs.readFileSync(path.join(doc.root, doc.file), 'utf8')) !== doc.source;
  } catch {
    return true;
  }
}

/** Takes the document `id` out: with `forget`, for good, so preparing it again begins again. */
export function remove(store, id, { forget = false } = {}) {
  const { site } = store;
  const doc = site.docs[id];
  if (forget) {
    createReviews(createContent(doc.root)).close(id);
    site.forget.push(id);
  }
  delete site.docs[id];
  store.dropPage(id);
  store.save();
}
