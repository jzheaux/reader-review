/**
 * The review pages on Cloudflare. It serves what it was built with
 * (src/build.js) and nothing else: there's no list of files, no editor, and
 * no way to put a document in but to deploy it.
 *
 *   <at>/<name>-<secret>              one person's documents
 *   <at>/<name>-<secret>/<document>   one of them; GET, and POST what they write
 *   <at>/<name>-<secret>/<document>/done   POST, from their list: they're done with it, or not
 *   <at>/reviews-<secret>             the writer's page
 *   <at>/reviews-<secret>/all.zip     everyone's, to Import; `<name>.zip` for one person's
 *
 * Anything else is 404, and says no more than that. Each document is a
 * Durable Object (page.js).
 */

import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { AT, ADMIN, FORGET, PAGES, PEOPLE } from 'review:told';
import { admin, landing } from './views.js';
import { zip } from './zip.js';

export { ReviewPage } from './page.js';

// How big one send may be.
const BODY = 1024 * 1024;

const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};
const answer = (status, body, headers = {}) => new Response(body, { status, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers } });
const html = (body, headers) => answer(200, body, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
const gone = () => answer(404, 'not found');
const refused = (status, error) => answer(status, JSON.stringify({ error }), { 'Content-Type': 'application/json; charset=utf-8' });

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Looked up by its hash, so how long it takes tells nothing of a secret.
const BY_HASH = new Map(PEOPLE.map((p) => [sha(p.link), p]));

const objectOf = (env, id) => env.PAGES.get(env.PAGES.idFromName(id));
const pagesOf = (person) => PAGES.filter((p) => p.people.includes(person.key));
const aliasOf = (page, person) => page.reviewers[page.people.indexOf(person.key)].alias;
const statuses = (env, pages, who = null) => Promise.all(pages.map(async (page) => ({ page, ...await objectOf(env, page.id).status(page.id, { as: who && aliasOf(page, who) }) })));

async function person(request, env, who, [name, ...more], here) {
  const reads = request.method === 'GET' || request.method === 'HEAD';
  if (!name) return reads ? html(...await landing(who, await statuses(env, pagesOf(who), who), here)) : answer(405, 'method not allowed', { Allow: 'GET, HEAD' });
  const marking = more.length === 1 && more[0] === 'done';
  const page = (!more.length || marking) && pagesOf(who).find((p) => p.name === name);
  if (!page) return gone();
  const as = aliasOf(page, who);
  const object = objectOf(env, page.id);
  if (marking) return mark(request, object, page, as, here);
  if (reads) {
    const url = new URL(request.url);
    const drawn = await object.show(page.id, { send: `${url.origin}${url.pathname}`, as });
    return drawn ? html(drawn) : gone();
  }
  if (request.method !== 'POST') return answer(405, 'method not allowed', { Allow: 'GET, HEAD, POST' });
  // A browser names where a POST is from: only the page itself sends here.
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return refused(403, 'This page takes only its own');
  if (!/^text\/plain\s*(;|$)/i.test(request.headers.get('Content-Type') ?? '')) return answer(415, 'expected text/plain');
  if (Number(request.headers.get('Content-Length')) > BODY) return answer(413, 'request too large');
  const text = await request.text();
  if (Buffer.byteLength(text) > BODY) return answer(413, 'request too large');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refused(400, 'bad json');
  }
  if (typeof body?.copy !== 'string' || typeof body.token !== 'string' || typeof body.base !== 'string' || !Array.isArray(body.changes)) return refused(400, 'What a page sends is { copy, token, base, changes }');
  const { status, value } = await object.take(page.id, { copy: body.copy, token: body.token, base: body.base, changes: body.changes }, { as, address: request.headers.get('CF-Connecting-IP') ?? '' });
  return answer(status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', ...(status === 429 && { 'Retry-After': '600' }) });
}

/**
 * Done, or not after all, pressed on the list at `here`: a form's POST,
 * `done=1` or `done=0`, from this site alone, and back to the list.
 */
async function mark(request, object, page, as, here) {
  if (request.method !== 'POST') return answer(405, 'method not allowed', { Allow: 'POST' });
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return refused(403, 'This page takes only its own');
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(request.headers.get('Content-Type') ?? '')) return answer(415, 'expected a form');
  const text = await request.text();
  if (text.length > 64) return answer(413, 'request too large');
  const said = new URLSearchParams(text).get('done');
  if (said !== '1' && said !== '0') return refused(400, 'What the list sends is done=1 or done=0');
  const { status, value } = await object.mark(page.id, { as, done: said === '1', address: request.headers.get('CF-Connecting-IP') ?? '' });
  if (status !== 200) return answer(status, value.error, status === 429 ? { 'Retry-After': '600' } : {});
  return new Response(null, { status: 303, headers: { ...HEADERS, Location: `${here}#${page.name}` } });
}

async function writers(request, env, [name, ...more], here) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405, 'method not allowed', { Allow: 'GET, HEAD' });
  if (more.length) return gone();
  if (!name) {
    // What the writer asked to be forgotten when this was deployed.
    await Promise.all(FORGET.map((id) => objectOf(env, id).forget()));
    const all = await statuses(env, PAGES);
    const drawn = await admin(PEOPLE.map((p) => ({ ...p, url: `${new URL(request.url).origin}${AT}/${p.link}`, docs: all.filter((d) => d.page.people.includes(p.key)).map((d) => ({ ...d, sent: d.sent[aliasOf(d.page, p)] ?? null, done: d.done[aliasOf(d.page, p)] ?? null, fresh: d.news[aliasOf(d.page, p)] ?? false })) })), here);
    // Shown once as new: what's sent after this is new next time.
    if (request.method === 'GET') await Promise.all(PAGES.map((p) => objectOf(env, p.id).looked(p.id)));
    return html(drawn[0], { ...drawn[1], 'X-Reader-Review': 'reviews' });
  }
  const who = PEOPLE.find((p) => `${p.slug}.zip` === name);
  if (!who && name !== 'all.zip') return gone();
  const files = await Promise.all((who ? pagesOf(who) : PAGES).map((p) => objectOf(env, p.id).back(p.id)));
  return answer(200, zip(files), { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="reviews-${who ? who.slug : 'all'}.zip"` });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(`${AT}/`)) return gone();
    const [first, ...rest] = pathname.slice(AT.length + 1).replace(/\/$/, '').split('/');
    const given = sha(first);
    const here = `${AT}/${first}`;
    if (given === ADMIN) return writers(request, env, rest, here);
    const who = BY_HASH.get(given);
    return who ? person(request, env, who, rest, here) : gone();
  },
};
