/**
 * The whole of it but Cloudflare: documents prepared from a folder, the
 * Worker built from them and run here, with a Durable Object's storage stood
 * in for by a Map, and what's downloaded imported by reader.
 */

// A Worker's clock is UTC, whatever the writer's is.
process.env.TZ = 'UTC';

import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { createContent, createReviews } from 'reader/review';
import { open, secret, slug, addressOf } from '../src/store.js';
import { prepare, remove, changed, rootOf } from '../src/prepare.js';
import { code, told, workerName } from '../src/build.js';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-review-'));
  dirs.push(dir);
  return dir;
};
let AT = 'https://example.org/board';

const doc = (reviewers, { title = 'A story', open: until = '2999-01-24', live = '2999-01-31', body = 'Hello.\n\nGoodbye.\n' } = {}) => `---
title: ${title}
type: workbook
reviewer #: Josh
${reviewers.map((r) => `reviewer ${r[0].toLowerCase()}: ${r}\n`).join('')}mode: commenting, filling
${until ? `open-until: ${until}\n` : ''}live-until: ${live}
---

<!-- not for them -->
${body}`;

/** A folder of `files`, opened in reader, and a site of its own for it. */
function writers(files) {
  process.env.READER_REVIEW_HOME = scratch();
  const dir = scratch();
  fs.mkdirSync(path.join(dir, '.reader'));
  const put = (f, text) => fs.writeFileSync(path.join(dir, f), text);
  for (const [f, text] of Object.entries(files)) put(f, text);
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const store = open(AT, { make: true });
  return { dir, put, read, store, ready: () => prepare(store, [dir]), edit: (f, a, b) => put(f, read(f).replace(a, b)), reviews: createReviews(createContent(dir)) };
}

// esbuild is slow enough to bundle once, and what the Worker's told set after.
let built;
const MARKS = { AT: '/mark-at', ZONE: 'mark-zone', PEOPLE: 'mark-people', ADMIN: 'mark-admin', PAGES: [{ text: 'mark-pages' }], FORGET: 'mark-forget' };
before(async () => { built = await code(MARKS); });

/** Cloudflare, deployed to over and over with its storage kept. */
function cloud() {
  const kept = new Map();
  const objects = new Map();
  let entry;
  const storageOf = (id) => {
    if (!kept.has(id)) kept.set(id, new Map());
    const m = kept.get(id);
    return {
      deleteAll: async () => m.clear(),
      kv: { get: (k) => structuredClone(m.get(k)), put: (k, v) => { m.set(k, structuredClone(v)); }, delete: (k) => m.delete(k), list: ({ prefix }) => [...m].filter(([k]) => k.startsWith(prefix)) },
    };
  };
  const site = {
    kept,
    async deploy(store) {
      const what = { ...told(store), ZONE: 'America/Denver' };
      const stub = 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }';
      let js = built.replaceAll('cloudflare:workers', stub);
      for (const [k, mark] of Object.entries(MARKS)) {
        const was = k === 'PAGES' ? /\[\{text:"mark-pages"\}\]/ : new RegExp(JSON.stringify(mark));
        assert.match(js, was, k);
        js = js.replace(new RegExp(was, 'g'), () => JSON.stringify(what[k]));
      }
      const file = path.join(scratch(), 'worker.mjs');
      fs.writeFileSync(file, js);
      const { default: worker, ReviewPage } = await import(file);
      objects.clear();
      const env = { PAGES: { idFromName: (n) => n, get: (id) => {
        if (!objects.has(id)) objects.set(id, new ReviewPage({ storage: storageOf(id) }, {}));
        return objects.get(id);
      } } };
      entry = (url, init) => worker.fetch(new Request(url, init), env);
    },
    get: (url) => entry(url),
    fetch: (url, init) => entry(url, init),
    text: async (url) => (await entry(url)).text(),
  };
  return site;
}

const linkOf = ({ site }, name) => `${AT}/${site.people[name].slug}-${site.people[name].secret}`;
const adminOf = ({ site }) => `${AT}/reviews-${site.admin}`;
const copyOf = (html) => JSON.parse(/window\.ReviewCopy = (\{.*?\});\n/s.exec(html)[1]);
const sourceOf = (html) => JSON.parse(/<script type="application\/json" id="reader-source">([\s\S]*?)<\/script>/.exec(html)[1]).src;

/** Writes on the page at `url`, under or over the line `at`. */
async function write(site, url, at, text, { headers = {}, ...more } = {}) {
  const html = await site.text(url);
  const { copy, send, live, reviewers } = copyOf(html);
  assert.equal(send.url, url);
  const line = sourceOf(html).split('\n').indexOf(at);
  const change = { kind: 'aside', id: `c${Math.random().toString(36).slice(2)}`, line, lineText: at, alias: reviewers[0].alias, ...(more.kind ? {} : { topics: [] }), text, ...more };
  return site.fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body: JSON.stringify({ copy, token: send.token, base: live.base, changes: [change] }) });
}

/** The files in a zip, as `[name, text]`. */
async function unzip(res) {
  assert.equal(res.headers.get('content-type'), 'application/zip');
  const b = Buffer.from(await res.arrayBuffer());
  const out = [];
  for (let at = 0; b.readUInt32LE(at) === 0x04034b50;) {
    const [packed, name] = [b.readUInt32LE(at + 18), b.readUInt16LE(at + 26)];
    out.push([b.toString('utf8', at + 30, at + 30 + name), inflateRawSync(b.subarray(at + 30 + name, at + 30 + name + packed)).toString()]);
    at += 30 + name + packed;
  }
  return out;
}

test('each person has one link, to all that\'s theirs; nothing else is there', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']), 'story.ben.md': doc(['Ben']), 'other.ana.md': doc(['Ana'], { title: 'Another' }), 'plain.md': '# Plain\n' });
  const { made, skipped } = await w.ready();
  assert.deepEqual(made.map((m) => [m.rel, m.names]), [['other.ana.md', ['Ana']], ['story.ana.md', ['Ana']], ['story.ben.md', ['Ben']]]);
  assert.deepEqual(skipped.map((s) => s.file), ['plain.md']);
  const site = cloud();
  await site.deploy(w.store);
  const ana = linkOf(w.store, 'ana');
  assert.match(ana, /\/board\/ana-[a-z2-9]{26}$/);
  const list = await site.get(ana);
  assert.equal(list.status, 200);
  assert.match(list.headers.get('x-robots-tag'), /noindex/);
  assert.match(list.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await list.text();
  assert.match(html, /For Ana/);
  assert.match(html, /Hi, Ana[^]*<div class="summary">[^]*0 of 2 done[^]*until Jan 24[^]*<h2>A story<\/h2>[^]*<h2>Another<\/h2>/);
  assert.doesNotMatch(html, /class="when"/, 'the deadline they share is said once, above them');
  assert.ok(!html.includes(w.store.site.people.ben.secret) && !html.includes(w.store.site.admin));
  const page = await site.get(`${ana}/story`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /not for them/);
  const none = [AT, `${AT}/`, `${AT}/ana`, `${AT}/ana/story`, `${ana}x`, `${ana}/none`, `${ana}/story/more`, `${ana}/all.zip`, `${AT}/ana-${w.store.site.people.ben.secret}`, `${AT}/reviews-${w.store.site.people.ana.secret}`, 'https://example.org/api/tree', `${adminOf(w.store)}/none.zip`];
  for (const url of none) assert.deepEqual([(await site.get(url)).status, await site.text(url)], [404, 'not found'], url);
  assert.equal((await site.fetch(`${ana}/story`, { method: 'PUT', body: 'x' })).status, 405);
  assert.equal((await site.fetch(ana, { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await site.fetch(adminOf(w.store), { method: 'POST', body: 'x' })).status, 405);
});

test('a send from another site, without the token, of the wrong type or too big is refused', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const url = `${linkOf(w.store, 'ana')}/story`;
  const sent = async (...a) => (await write(site, url, 'Hello.', ...a)).status;
  assert.equal(await sent('Hm.', { headers: { Origin: 'https://elsewhere.example' } }), 403);
  assert.equal(await sent('Hm.', { headers: { 'Content-Type': 'application/json' } }), 415);
  assert.equal(await sent('An <b>aside</b>'), 422);
  assert.equal(await sent('As Josh.', { alias: '#' }), 422);
  const post = async (body) => (await site.fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })).status;
  const { copy, live } = copyOf(await site.text(url));
  assert.equal(await post(JSON.stringify({ copy, token: 'x'.repeat(43), base: live.base, changes: [] })), 403);
  assert.equal(await post('x'.repeat(1024 * 1024 + 1)), 413);
  assert.equal(await post('{'), 400);
  assert.doesNotMatch(sourceOf(await site.text(url)), /~a/);
});

test('the writer\'s page says what\'s been sent, and its zips are imported, each time only what\'s new', async () => {
  const body = '## [ ] One\n\n- [ ] Read it.\n\n## [ ] Two\n\nHello.\n';
  const w = writers({ 'story.ana.md': doc(['Ana'], { body }), 'story.ben.md': doc(['Ben'], { body }) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const admin = adminOf(w.store);
  assert.match(await site.text(admin), /Ana[^]*0 of 2 sections<\/span><span>Nothing sent yet/);
  const ana = linkOf(w.store, 'ana');
  assert.equal((await write(site, `${ana}/story`, '## [ ] Two', '## [x] Two', { kind: 'box' })).status, 200);
  assert.equal((await write(site, `${ana}/story`, 'Hello.', 'Which hello?')).status, 200);
  const html = await site.text(admin);
  assert.ok(html.includes(`data-copy="${ana}"`));
  assert.match(html, /New since you last looked[^]*1 of 2 sections<\/span><span>Last sent [^<]*, 1 note in all[^]*Ben[^]*Nothing sent yet/);
  assert.doesNotMatch(html.slice(html.indexOf('Ben')), /New since/, 'only where something was sent');
  assert.doesNotMatch(await site.text(admin), /New since/, 'new once');
  assert.match(await site.text(ana), /1 of 2 sections done/);
  const all = await unzip(await site.get(`${admin}/all.zip`));
  assert.deepEqual(all.map(([n]) => n).sort(), ['story.ana.review.html', 'story.ben.review.html']);
  const took = (files) => files.map(([, html]) => w.reviews.importCopy(html)).map((o) => [o.path, o.asides, o.answers]).sort();
  assert.deepEqual(took(all), [['story.ana.md', 1, 1], ['story.ben.md', 0, 0]]);
  assert.match(w.read('story.ana.md'), /not for them[^]*## \[x\] Two\n\nHello\.\n~a \[ \] Which hello\?/);
  assert.deepEqual(took(await unzip(await site.get(`${admin}/ana.zip`))), [['story.ana.md', 0, 0]]);

  // The writer replies and puts it up again, while Ana writes on.
  await write(site, `${ana}/story`, '- [ ] Read it.', '- [x] Read it.', { kind: 'box' });
  w.edit('story.ana.md', 'Which hello?', 'Which hello?\n~~# The first.');
  await w.ready();
  assert.equal(linkOf(w.store, 'ana'), ana, 'the same link');
  await site.deploy(w.store);
  assert.match(await site.text(ana), /Josh left you 1 note to read/);
  assert.match(sourceOf(await site.text(`${ana}/story`)), /- \[x\] Read it\.[^]*~~# The first\./);
  assert.doesNotMatch(await site.text(ana), /left you/, 'read, once the page is opened');
  assert.deepEqual(took(await unzip(await site.get(`${admin}/ana.zip`))), [['story.ana.md', 0, 1]]);
});

test('a document for several is on each one\'s page, the same one, signed by whose link it is', async () => {
  const w = writers({ 'notes.md': doc(['Ana', 'Ben'], { title: 'Notes' }) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const [k, r] = ['ana', 'ben'].map((n) => `${linkOf(w.store, n)}/notes`);
  assert.match(await site.text(linkOf(w.store, 'ana')), /With <span class="chip k\d">Ben<\/span>/);
  assert.deepEqual(copyOf(await site.text(r)).reviewers, [{ alias: 'b', name: 'Ben' }]);
  assert.equal((await write(site, k, 'Hello.', 'Which hello?')).status, 200);
  assert.equal((await write(site, r, 'Hello.', 'As Ana.', { alias: 'a' })).status, 422);
  assert.equal((await write(site, r, '~a [ ] Which hello?', 'The first.', { reply: true })).status, 200);
  const all = await unzip(await site.get(`${adminOf(w.store)}/all.zip`));
  assert.equal(all.length, 1);
  w.reviews.importCopy(all[0][1]);
  assert.match(w.read('notes.md'), /Hello\.\n~a \[ \] Which hello\?\n~~b The first\./);
});

test('a reviewer says on their list when they\'re done with a document, or not after all, and the writer\'s page says so', async (t) => {
  const w = writers({ 'notes.md': doc(['Ana', 'Ben'], { title: 'Notes', open: '2999-06-01 18:00' }), 'story.ana.md': doc(['Ana']) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const [ana, ben, admin] = [linkOf(w.store, 'ana'), linkOf(w.store, 'ben'), adminOf(w.store)];
  const form = (url, body, headers = {}) => site.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body, redirect: 'manual' });
  const list = await site.get(ana);
  assert.match(list.headers.get('content-security-policy'), /form-action 'self'/);
  assert.match(await list.text(), /<form class="mark" method="post" action="[^"]*\/notes\/done"><input type="hidden" name="done" value="1">/);
  assert.match(await site.text(admin), /Ana<\/span> <span class="soft small">Done with 0 of 2/);
  await site.text(admin);

  const res = await form(`${ana}/notes/done`, 'done=1');
  assert.deepEqual([res.status, res.headers.get('location')], [303, `${new URL(ana).pathname}#notes`]);
  const folded = await site.text(ana);
  assert.match(folded, /<li class="doc folded k\d" id="notes"><details>\n<summary>[^]*<span class="said">Done, [^<]+<\/span>[^]*<\/summary>[^]*name="done" value="0">[^]*<\/details><\/li>/, 'it folds to a line, and opens to take it back');
  assert.match(folded, /1 of 2 done/);
  assert.doesNotMatch(await site.text(ben), /doc folded/, 'a shared one is each one\'s own to finish');
  const mine = await site.text(admin);
  assert.match(mine, /Ana<\/span> <span class="soft small">Done with 1 of 2[^]*New since you last looked[^]*Done, [^]*Ben<\/span> <span class="soft small">Done with 0 of 1/);
  assert.doesNotMatch(mine.slice(mine.indexOf('Ben</span>')), /Done, /);
  await form(`${ana}/story/done`, 'done=1');
  assert.match(await site.text(ana), /You’re all done\. Thank you, Ana\./);
  await form(`${ana}/story/done`, 'done=0');
  assert.doesNotMatch(await site.text(ana), /all done/);
  assert.match(await site.text(admin), /Done with 1 of 2/);

  assert.equal((await form(`${ana}/notes/done`, 'done=1', { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await form(`${ana}/notes/done`, 'done=yes')).status, 400);
  assert.equal((await site.fetch(`${ana}/notes/done`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'done=1' })).status, 415);
  assert.equal((await site.get(`${ana}/notes/done`)).status, 405);
  assert.equal((await form(`${ana}/none/done`, 'done=1')).status, 404);
  assert.equal((await form(`${ana}/notes/done/more`, 'done=1')).status, 404);

  // Once it's shut, there's nothing more to say, and it still says what was.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2999-06-02T00:00:30Z') });
  assert.equal((await form(`${ben}/notes/done`, 'done=1')).status, 403);
  assert.match(await site.text(ana), /id="notes"><details>\n<summary>[^]*Done, /);
  assert.doesNotMatch(await site.text(ana), /\/notes\/done/);
});

test('a document\'s time: shows on the list, and what\'s still to do is added up when each one says', async () => {
  const timed = (time, title) => doc(['Ana'], { title }).replace('mode:', `time: ${time}\nmode:`);
  const w = writers({ 'one.ana.md': timed('45m', 'One'), 'two.ana.md': timed('1.25h', 'Two') });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const ana = linkOf(w.store, 'ana');
  const list = await site.text(ana);
  const takes = (html, title) => new RegExp(`<h2>${title}</h2>(?:(?!</li>)[^])*?<div class="key"><span class="takes"><svg[^]*?</svg>([^<]*)</span>`).exec(html)?.[1] ?? null;
  assert.deepEqual([takes(list, 'One'), takes(list, 'Two')], ['About 45 minutes', 'About 1 hour 15 minutes']);
  assert.match(list, /<span class="left"><svg[^]*?<\/svg><span>About 2 hours<span class="soft"> to go<\/span>/);
  await site.fetch(`${ana}/one/done`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'done=1', redirect: 'manual' });
  assert.match(await site.text(ana), /About 1 hour 15 minutes<span class="soft"> to go/, 'what\'s done isn\'t still to do');

  w.put('three.ana.md', doc(['Ana'], { title: 'Three' }));
  w.edit('one.ana.md', 'time: 45m', 'time: soon');
  await w.ready();
  await site.deploy(w.store);
  const again = await site.text(ana);
  assert.equal(takes(again, 'Three'), null, 'one that doesn\'t say shows none');
  assert.doesNotMatch(again, /id="one"><details>[^]*?class="takes"[^]*?<\/details>/, 'nor one that can\'t be read');
  assert.doesNotMatch(again, /to go/, 'nor is it added up while one doesn\'t say');
});

test('open-until shuts it, live-until takes it down, by the writer\'s clock; the writer can still download it', async (t) => {
  const w = writers({ 'story.ana.md': doc(['Ana'], { open: '2999-06-01 18:00', live: '2999-06-02 18:00' }) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const list = linkOf(w.store, 'ana');
  const url = `${list}/story`;
  // 18:00 in Denver, in summer, is midnight UTC.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2999-06-01T23:59:30Z') });
  assert.match(await site.text(list), /until Jun 1, 6:00/);
  assert.equal((await write(site, url, 'Hello.', 'In time.')).status, 200);
  t.mock.timers.setTime(Date.parse('2999-06-02T00:00:30Z'));
  assert.match(await site.text(list), /Read only now, until Jun 2/);
  assert.match(await site.text(url), /"closed":true/);
  assert.equal((await write(site, url, 'Hello.', 'Late.')).status, 403);
  t.mock.timers.setTime(Date.parse('2999-06-03T00:00:30Z'));
  const html = await site.text(list);
  assert.match(html, /Closed Jun 2/);
  assert.ok(!html.includes('href="/board'), 'no link');
  assert.equal((await site.get(url)).status, 404);
  const [[, back]] = await unzip(await site.get(`${adminOf(w.store)}/all.zip`));
  assert.equal(w.reviews.importCopy(back).asides, 1);
});

test('where both changed the same lines, what was written is kept, and the writer\'s page says so', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const url = `${linkOf(w.store, 'ana')}/story`;
  await write(site, url, 'Hello.', 'Which hello?');
  w.edit('story.ana.md', 'Hello.', 'Hello there.');
  assert.ok(Object.values(w.store.site.docs).every(changed));
  await w.ready();
  await site.deploy(w.store);
  assert.match(sourceOf(await site.text(url)), /Hello\.\n~a \[ \] Which hello\?/);
  assert.match(await site.text(adminOf(w.store)), /Your last changes aren’t up/);
});

test('a document taken out is gone, and back as it was when it\'s prepared again, unless it was forgotten', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']), 'other.ana.md': doc(['Ana']) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const list = linkOf(w.store, 'ana');
  const url = `${list}/story`;
  const id = () => Object.entries(w.store.site.docs).find(([, d]) => d.file === 'story.ana.md')[0];
  await write(site, url, 'Hello.', 'Which hello?');
  remove(w.store, id());
  await site.deploy(w.store);
  assert.equal((await site.get(url)).status, 404);
  assert.equal((await site.get(`${list}/other`)).status, 200);
  await w.ready();
  await site.deploy(w.store);
  assert.match(await site.text(url), /Which hello\?/);
  const was = id();
  remove(w.store, was, { forget: true });
  await site.deploy(w.store);
  await site.get(adminOf(w.store));
  assert.equal(site.kept.get(was).size, 0);
  await w.ready();
  assert.notEqual(id(), was);
  await site.deploy(w.store);
  assert.doesNotMatch(await site.text(url), /Which hello\?/);
});

test('a new link replaces one person\'s, and the rest stay', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']), 'story.ben.md': doc(['Ben']) });
  await w.ready();
  const site = cloud();
  await site.deploy(w.store);
  const [was, ben] = [linkOf(w.store, 'ana'), linkOf(w.store, 'ben')];
  w.store.site.people.ana.secret = secret();
  await site.deploy(w.store);
  assert.deepEqual([(await site.get(was)).status, (await site.get(linkOf(w.store, 'ana'))).status, (await site.get(ben)).status], [404, 200, 200]);
});

test('the links are kept where only this user reads them, under an address with a path of its own', async () => {
  const w = writers({ 'story.ana.md': doc(['Ana']) });
  await w.ready();
  assert.equal(fs.statSync(path.join(w.store.dir, 'site.json')).mode & 0o777, 0o600);
  assert.equal(addressOf('https://example.org/board/'), AT);
  for (const at of ['example.org/board', 'https://example.org', 'file:///x/y']) assert.throws(() => addressOf(at), /--at/);
  assert.equal(workerName('https://example.org/board'), 'example-board');
  assert.equal(addressOf('https://reviews.me.workers.dev/'), 'https://reviews.me.workers.dev');
  assert.equal(workerName('https://reviews.me.workers.dev'), 'reviews');
  assert.equal(slug('María José'), 'maria-jose');
  const inner = path.join(w.dir, 'a', 'b');
  fs.mkdirSync(path.join(inner, '.reader'), { recursive: true });
  assert.equal(rootOf(path.join(inner, 'x.md')), w.dir, 'the outermost');
});

test('a Worker at an address of its own serves from its root', async () => {
  const was = AT;
  AT = 'https://reviews.me.workers.dev';
  try {
    const w = writers({ 'part-1.mary.md': doc(['Mary']) });
    await w.ready();
    const site = cloud();
    await site.deploy(w.store);
    const mary = linkOf(w.store, 'mary');
    assert.match(mary, /^https:\/\/reviews\.me\.workers\.dev\/mary-[a-z2-9]{26}$/);
    assert.equal((await site.get(`${mary}/part-1`)).status, 200);
    assert.equal((await site.get(adminOf(w.store))).status, 200);
    for (const url of [`${AT}/`, `${AT}/mary`, `${AT}/favicon.ico`]) assert.equal((await site.get(url)).status, 404, url);
  } finally {
    AT = was;
  }
});
