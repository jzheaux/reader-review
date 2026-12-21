/**
 * One document, as it is now: a Durable Object, which takes one request at a
 * time, so two sends never write over each other. What may be written on it
 * is reader's to say (`reader/review`), run on this object's storage in
 * place of a disk.
 *
 * A document deployed again with other text is merged with what its
 * reviewers wrote, line by line. Where both changed the same lines, it stays
 * as it was, and the writer's page says so.
 *
 * A reviewer says when they're done with it (`mark`), for the writer to know
 * there's something to download. It's kept here, by alias, and not in the
 * document: it isn't part of what's imported.
 */

import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { DurableObject } from 'cloudflare:workers';
import { PAGES, SCRIPTS } from 'review:told';
import { createReviews, merge, progressOf, shortHash, stateOf } from 'reader/review';
import { readAsides } from 'reader/asides';
import { now } from './clock.js';
import { packed } from './zip.js';

// How big a document may get.
const FILE = 1024 * 1024;
// How many sends a document takes in ten minutes, from one address and in all.
const PER = 10 * 60 * 1000;
const SENDS = { address: 300, page: 1000 };

/**
 * The writer's notes in `text`, asides and replies not signed by any of
 * `page`'s reviewers, each as a hash of what it says and what it answers:
 * what a reviewer may not have read yet.
 */
function notesOf(text, page) {
  const theirs = new Set(page.reviewers.map((r) => r.alias));
  const mine = (n) => !n.by?.who || !theirs.has(n.by.who.alias);
  const hash = (...s) => crypto.createHash('sha256').update(s.join('\u0000')).digest('base64url').slice(0, 16);
  return readAsides(text).flatMap((a) => [
    ...(mine(a) ? [hash(a.text)] : []),
    ...(a.replies ?? []).filter(mine).map((r) => hash(a.text, r.text)),
  ]);
}

const missing = (rel) => Object.assign(new Error(`no such file: ${rel}`), { code: 'ENOENT' });

export class ReviewPage extends DurableObject {
  sends = [];

  constructor(ctx, env) {
    super(ctx, env);
    this.kv = ctx.storage.kv;
  }

  /** The document `id`, brought up to what's deployed: `{ page, reviews }`. */
  ready(id) {
    const page = PAGES.find((p) => p.id === id);
    this.settle(page);
    return { page, reviews: createReviews(this.content(page)) };
  }

  /** What reader's reviews read and write, out of this object's storage: the one document, and what it reads. */
  content(page) {
    const { kv } = this;
    return {
      read: (rel) => {
        if (rel === page.file) return { text: kv.get('text'), mtime: 0 };
        if (Object.hasOwn(page.reads, rel)) return { text: page.reads[rel], mtime: 0 };
        throw missing(rel);
      },
      write: (rel, text) => {
        if (rel !== page.file) throw missing(rel);
        if (Buffer.byteLength(text) > FILE) throw Object.assign(new Error('This page is full: it takes no more'), { status: 413 });
        kv.put('text', text);
        return { mtime: 0 };
      },
      bytes: (rel) => {
        if (!Object.hasOwn(page.images, rel)) throw missing(rel);
        return Buffer.from(page.images[rel], 'base64');
      },
      statFile: (rel) => { throw missing(rel); },
      base: (hash) => kv.get(`base:${hash}`) ?? null,
      keepBase: (text) => {
        const hash = shortHash(text);
        kv.put(`base:${hash}`, text);
        return hash;
      },
      records: {
        get: (id) => (id === page.id ? kv.get('record') ?? null : null),
        put: (record) => {
          kv.put('record', record);
          // A text no page still sends from is let go.
          const kept = new Set(record.bases.map((b) => `base:${b}`));
          for (const [key] of [...kv.list({ prefix: 'base:' })]) if (!kept.has(key)) kv.delete(key);
        },
        all: () => [kv.get('record')].filter(Boolean),
      },
      pageScripts: () => SCRIPTS,
    };
  }

  /** Takes the document as it's deployed now, merging it with what's been written here since it last was. */
  settle(page) {
    const { kv } = this;
    const hash = shortHash(page.text);
    const seed = kv.get('seed');
    if (!seed) {
      const token = crypto.randomBytes(32).toString('base64url');
      kv.put('text', page.text);
      kv.put('record', { id: page.id, file: page.file, kind: 'live', reviewers: page.reviewers, open: true, token, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), bases: [], taken: [] });
    } else if (seed.hash === hash || kv.get('behind')?.hash === hash) {
      return;
    } else {
      // What both began from: what the writer last imported, if that's since the last deploy.
      const from = page.from ? shortHash(page.from) : null;
      const base = from && from !== seed.from ? page.from : seed.text;
      const { text, conflicts } = merge(base, kv.get('text'), page.text);
      if (conflicts.length) {
        kv.put('behind', { hash, lines: conflicts.map((c) => c.theirs[0] + 1) });
        return;
      }
      kv.put('text', text);
      kv.put('record', { ...kv.get('record'), reviewers: page.reviewers });
    }
    kv.put('seed', { hash, text: page.text, from: page.from ? shortHash(page.from) : null });
    kv.delete('behind');
  }

  tooMany(address) {
    const at = Date.now();
    this.sends = this.sends.filter((s) => s.at > at - PER);
    if (this.sends.length >= SENDS.page || this.sends.filter((s) => s.address === address).length >= SENDS.address) return true;
    this.sends.push({ at, address });
    return false;
  }

  /** How it stands: its dates, how far along it is, what each reviewer has sent, by alias, and the lines a deploy couldn't change. */
  async status(id, { as = null } = {}) {
    const { page } = this.ready(id);
    const text = this.kv.get('text');
    // What the writer's said that `as` hasn't opened the page since.
    const seen = new Set(as == null ? [] : this.kv.get(`seen:${as}`) ?? []);
    const unread = as == null ? 0 : notesOf(text, page).filter((n) => !seen.has(n)).length;
    // What's been sent since the writer last looked.
    const looked = this.kv.get('looked') ?? 0;
    const sent = this.kv.get('sent') ?? {};
    // Who's said they're done with it, and when, by alias.
    const done = this.kv.get('done') ?? {};
    // New when sent or marked done since the writer last looked (at the same moment counts).
    const since = (at) => at != null && at >= looked;
    const news = Object.fromEntries(page.reviewers.map(({ alias }) => [alias, since(sent[alias]?.at) || since(done[alias])]));
    return { ...stateOf(text, { now: now() }), progress: progressOf(text), sent, done, news, unread, behind: this.kv.get('behind')?.lines ?? null };
  }

  /** The reviewer `as` is done with it, or isn't after all: `{ status, value }`. Only while it's open. */
  async mark(id, { as, done, address }) {
    this.ready(id);
    if (this.tooMany(address)) return { status: 429, value: { error: 'too many sent: try again later' } };
    if (stateOf(this.kv.get('text'), { now: now() }).state !== 'open') return { status: 403, value: { error: 'This page is closed: it takes nothing more' } };
    const marks = { ...this.kv.get('done') };
    if (done) marks[as] = Date.now();
    else delete marks[as];
    this.kv.put('done', marks);
    return { status: 200, value: { done } };
  }

  /** The writer's looked at what's been sent. */
  async looked(id) {
    this.ready(id);
    this.kv.put('looked', Date.now());
  }

  /** Its page, for the reviewer `as`, or null when it's closed. */
  async show(id, { send, as }) {
    const { page, reviews } = this.ready(id);
    const html = (await reviews.livePage(id, { send, as, writer: page.writer, now: now() }))?.html ?? null;
    // Opened, what the writer's said there is read.
    if (html) this.kv.put(`seen:${as}`, notesOf(this.kv.get('text'), page));
    return html;
  }

  /** Takes what the reviewer `as` wrote: `{ status, value }`. */
  async take(id, { token, ...review }, { as, address }) {
    const { reviews } = this.ready(id);
    if (this.tooMany(address)) return { status: 429, value: { error: 'too many sent: try again later' } };
    try {
      const { asides, answers, by = [] } = reviews.receive(review, token, { as, now: now() });
      // Their asides and their replies.
      const notes = by.reduce((n, r) => n + r.asides, 0);
      const sent = this.kv.get('sent') ?? {};
      if (notes || answers) this.kv.put('sent', { ...sent, [as]: { at: Date.now(), asides: (sent[as]?.asides ?? 0) + notes } });
      return { status: 200, value: { asides, answers } };
    } catch (err) {
      if (err.status && err.status < 500) return { status: err.status, value: { error: err.message } };
      console.error(err);
      return { status: 500, value: { error: 'it could not be taken' } };
    }
  }

  /** It as a review sent back, to go in a zip, closed or not. */
  async back(id) {
    const { page, reviews } = this.ready(id);
    const { name, html } = await reviews.sentBack(id, { base: this.kv.get('seed').hash });
    return packed(page.reviewers.length > 1 ? `${page.name}.review.html` : name, html);
  }

  /** Deletes all that's kept of it. */
  async forget() {
    await this.ctx.storage.deleteAll();
  }
}
