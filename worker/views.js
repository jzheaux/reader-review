/**
 * The two pages that are this Worker's own, a person's list of documents and
 * the writer's page: each `[html, headers]`. Their policy lets them run and
 * load nothing but what's written here.
 *
 * They're drawn on reader's own paper, in its type, so a list reads as the
 * pages it opens do: each person in the colour their chip is drawn in on a
 * page, their name in that chip, and what's new for them marked with a dot.
 *
 * On their list, a reviewer presses I'm done on each document they've
 * finished, a form with no script, and the writer's page says who's done
 * with what, so the writer knows there's something to download.
 */

import crypto from 'node:crypto';
import { dateOf, now, timeOf } from './clock.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// reader's family, light and dark, in the order a key deals them
// (features/asides/asides.css), with its paper and inks (src/columns.css).
const FAMILY = [
  ['#a83906', '#f8926a'], ['#257d6f', '#81cfc2'], ['#7b52a4', '#cca7f8'], ['#975800', '#ecac5f'],
  ['#305dba', '#73b6fa'], ['#9e4573', '#f59ac5'], ['#4f7715', '#a1ca76'], ['#5a6b84', '#b4c1d4'],
];

const CSS = `
:root {
  color-scheme: light dark;
  --paper: light-dark(#fff, #22252b);
  --ink: light-dark(#1a1a1a, #f5f3ee);
  --soft: light-dark(#555, #cfcbc3);
  --well: light-dark(#f7f6f3, #2b2f36);
  --wash: light-dark(#ebe9e4, #363b44);
  --track: light-dark(#dcd8d0, #474d58);
  --warn: light-dark(#975800, #ecac5f);
  --new: #f5c400;
  --new-ring: light-dark(#7a5c00, #22252b);
  --serif: "Iowan Old Style", Charter, "Palatino Linotype", Palatino, Georgia, serif;
  --sans: "Avenir Next", Avenir, "Helvetica Neue", Inter, system-ui, sans-serif;
  --by: light-dark(${FAMILY[7][0]}, ${FAMILY[7][1]});
}
${FAMILY.map(([l, d], i) => `.k${i + 1} { --by: light-dark(${l}, ${d}); }`).join('\n')}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 1rem/1.5 var(--sans); }
main { max-width: 42rem; margin: 0 auto; padding: 3.5rem 1.25rem 4rem; }
h1 { font: 600 clamp(2rem, 6vw, 2.6rem)/1.1 var(--serif); margin: 0 0 .75rem; letter-spacing: -.01em; overflow-wrap: anywhere; }
h2 { font: 600 1.3rem/1.3 var(--serif); margin: 0; overflow-wrap: anywhere; }
p { margin: 0; }
.lede { font: 1.15rem/1.55 var(--serif); max-width: 34rem; }
.soft { color: var(--soft); }
.small { font-size: .875rem; }
.signed { margin-top: 1rem; }
/* A reviewer's name, in their chip, as it signs what they write on a page. */
.chip { display: inline-block; padding: 0 .45em; border-radius: 3px; background: var(--by); color: var(--paper); font: 600 .8em/1.5 var(--sans); letter-spacing: .02em; vertical-align: .1em; }
.chip.big { font-size: 1rem; padding: .1em .55em; }
ul { list-style: none; margin: 2.5rem 0 0; padding: 0; display: grid; gap: .75rem; }
/* One document: its row is a ground of its own, no border. */
.doc { background: var(--well); border-radius: 12px; padding: 1.1rem 1.25rem 1.2rem; display: grid; grid-template-columns: 1fr auto; gap: .35rem 1rem; align-items: start; }
.doc > * { grid-column: 1; }
.doc > .go { grid-column: 2; grid-row: 1 / span 2; align-self: center; }
.doc.closed { background: none; box-shadow: inset 0 0 0 1px var(--track); }
.opening { font: italic 1rem/1.5 var(--serif); color: var(--soft); max-width: 32rem; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem 1rem; margin-top: .5rem; font-size: .875rem; color: var(--soft); }
.meta progress { width: 8rem; }
/* What's new: a yellow dot, and words saying what. */
.news { display: flex; align-items: center; gap: .5rem; font-size: .9rem; font-weight: 600; }
.dot { flex: none; width: .7rem; height: .7rem; border-radius: 50%; background: var(--new); box-shadow: 0 0 0 1.5px var(--new-ring); }
.done { font-weight: 600; color: var(--ink); }
/* I'm done, under a document, and what pressing it said. */
.mark { margin: .6rem 0 0; display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; }
.mark .act { min-height: 2.5rem; }
.mark .act.undo { background: none; box-shadow: inset 0 0 0 1px var(--track); font-weight: 500; }
.mark .act.undo:hover { background: var(--wash); }
.said { display: inline-flex; align-items: center; gap: .4rem; font-weight: 600; }
.said svg { width: 1.1rem; height: 1.1rem; color: var(--by); }
.warn { color: var(--warn); }
/* Buttons: a press 44 pixels high, an icon and a word. */
.act { position: relative; display: inline-flex; align-items: center; gap: .5rem; min-height: 2.75rem; padding: 0 1.1rem 0 .95rem; border: 0; border-radius: 999px; background: var(--wash); color: var(--ink); font: 600 .95rem/1 var(--sans); text-decoration: none; cursor: pointer; white-space: nowrap; }
.act:hover { background: var(--track); }
.act svg { width: 1.2rem; height: 1.2rem; flex: none; }
.act.main { background: var(--by); color: var(--paper); }
.act.main:hover { background: color-mix(in srgb, var(--by) 85%, var(--ink)); }
.act .dot { position: absolute; top: -.1rem; right: -.1rem; width: .85rem; height: .85rem; box-shadow: 0 0 0 2px var(--well), 0 0 0 3.5px var(--new-ring); }
:focus-visible { outline: 3px solid var(--by); outline-offset: 3px; }
progress { height: .4rem; appearance: none; border: 0; border-radius: 999px; background: var(--track); overflow: hidden; }
progress::-webkit-progress-bar { background: var(--track); }
progress::-webkit-progress-value { background: var(--by); border-radius: 999px; }
progress::-moz-progress-bar { background: var(--by); border-radius: 999px; }
.foot { margin-top: 2.5rem; }
/* The writer's page: a person, then their documents. */
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }
.top h1 { margin: 0; }
.top + .lede { margin-top: .75rem; }
.person { margin-top: 2.75rem; }
.person + .person { margin-top: 3rem; }
.who { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
.who h2 { font-size: 1rem; }
.acts { display: flex; flex-wrap: wrap; gap: .5rem; }
.person ul { margin-top: .9rem; }
.person .doc { grid-template-columns: 1fr; }
@media (max-width: 30rem) {
  main { padding-top: 2.25rem; }
  .doc { grid-template-columns: 1fr; }
  .doc > .go { grid-column: 1; grid-row: auto; order: 1; justify-self: start; margin-top: .6rem; }
}
@media (forced-colors: active) {
  .chip, .act.main { forced-color-adjust: none; background: CanvasText; color: Canvas; }
  .dot { forced-color-adjust: none; background: Highlight; }
  .doc { border: 1px solid CanvasText; }
}
`;

const JS = `
const says = document.getElementById('says');
for (const b of document.querySelectorAll('button[data-copy]')) {
  const label = b.querySelector('span');
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      label.textContent = 'Copied';
      says.textContent = 'Copied ' + b.dataset.who + '\\u2019s link';
    } catch {
      prompt(b.dataset.who + '\\u2019s link', b.dataset.copy);
    }
    setTimeout(() => { label.textContent = 'Copy link'; }, 2000);
  });
}
`;

const of = (s) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
const policy = ({ forms = false } = {}) => `default-src 'none'; style-src ${of(CSS)}; script-src ${of(JS)}; base-uri 'none'; form-action ${forms ? "'self'" : "'none'"}; frame-ancestors 'none'`;

const page = (title, body, script = '', { forms = false } = {}) => [`<!doctype html>
<html lang="en" data-reader-review>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${body}
</main>
${script && `<script>${script}</script>`}
</body>
</html>
`, { 'Content-Security-Policy': policy({ forms }) }];

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  // A speech bubble with a pen across its corner: review.
  review: svg('<path d="M20 11V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2v3.5L11.5 17"/><path d="M8 8.5h8M8 12h4.5"/><path d="m15 21 6-6a1.4 1.4 0 0 0-2-2l-6 6-.6 2.6z"/>'),
  read: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  done: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
};

/** The class a colour reader dealt is drawn in, `var(--gm-key-3)` -> `k3`; an author's own is the slate's here. */
const tone = (colour) => {
  const n = /--gm-key-(\d)\)/.exec(colour ?? '')?.[1];
  return n ? `k${n}` : 'k8';
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DAY = 24 * 60 * 60 * 1000;

/** How long it's open, by the writer's clock: `11 days left`, `Last day`; null past it. */
function left(until) {
  const [, y, mo, d] = /^["']?(\d{4})-(\d{2})-(\d{2})/.exec(until) ?? [];
  if (!y) return null;
  const days = Math.ceil((Date.UTC(y, mo - 1, d) + DAY - now()) / DAY);
  if (days < 1) return null;
  return days === 1 ? 'Last day' : `${days} days left`;
}

/** When it can be written on, read, or no more: `11 days left, until Jan 24`. */
function when({ state, openUntil, liveUntil }) {
  if (state === 'open') {
    const until = openUntil ?? liveUntil;
    if (!until) return 'Open';
    const l = left(until);
    return l ? `${l}, until ${dateOf(until)}` : `Open until ${dateOf(until)}`;
  }
  if (state === 'read-only') return `Read only now, until ${dateOf(liveUntil)}`;
  return liveUntil ? `Closed ${dateOf(liveUntil)}` : 'Closed';
}

const bar = ({ done, of: all }, what) => (all ? `<progress max="${all}" value="${done}" aria-label="${esc(what)}"></progress>` : '');

const ORDER = ['open', 'read-only', 'closed'];
const sorted = (docs) => [...docs].sort((a, b) => ORDER.indexOf(a.state ?? 'closed') - ORDER.indexOf(b.state ?? 'closed') || String(a.openUntil ?? a.liveUntil).localeCompare(String(b.openUntil ?? b.liveUntil)) || a.page.title.localeCompare(b.page.title, undefined, { numeric: true }));

const aliasIn = (page, key) => page.reviewers[page.people.indexOf(key)]?.alias;
const names = (list) => list.join(', ').replace(/, (?=[^,]*$)/, ' and ');
const isOpen = (d) => d.state === 'open' || d.state === 'read-only';

/** How far along a reviewer is with `d`, in words: `5 of 7 sections done`, or what they've written. */
function along(d, alias) {
  const { done, of: all } = d.progress;
  const what = d.page.counts ?? 'section';
  if (all) return done === all ? `<span class="done">${all === 1 ? 'Done' : `All ${plural(all, what)} done`}. Thank you!</span>` : `${done} of ${plural(all, what)} done`;
  const notes = d.sent[alias]?.asides ?? 0;
  return notes ? `You’ve written ${plural(notes, 'note')}` : 'Nothing written yet';
}

/** `person`'s documents, at the address `here`. */
export async function landing(person, docs, here) {
  const writer = names([...new Set(docs.map((d) => d.page.writer).filter(Boolean))]) || 'The writer';
  const live = docs.filter(isOpen);
  const first = live[0] ?? docs[0];
  const marked = (d) => d.done?.[aliasIn(d.page, person.key)] ?? null;
  const finished = live.length && live.every((d) => marked(d) || (d.progress.of && d.progress.done === d.progress.of));
  const items = sorted(docs).map((d) => {
    const alias = aliasIn(d.page, person.key);
    const open = isOpen(d);
    const others = d.page.reviewers.filter((r) => r.alias !== alias).map((r) => r.name);
    const from = d.page.writer || 'The writer';
    const unread = open ? d.unread : 0;
    const verb = d.state === 'open' ? 'Review' : 'Read';
    const news = unread ? `<p class="news"><span class="dot" aria-hidden="true"></span>${esc(from)} left you ${plural(unread, 'note')} to read</p>` : '';
    // I'm done, while it's open; pressed, it says so, and can be taken back.
    const at = marked(d);
    const action = esc(`${here}/${d.page.name}/done`);
    const mark = d.state !== 'open' ? (at ? `<p class="mark said">${ICON.done}You said you’re done</p>` : '')
      : at ? `<form class="mark" method="post" action="${action}"><span class="said">${ICON.done}You said you’re done, ${esc(timeOf(at))}</span><input type="hidden" name="done" value="0"><button type="submit" class="act undo" aria-label="Not done with ${esc(d.page.title)} yet">Not done yet</button></form>`
        : `<form class="mark" method="post" action="${action}"><input type="hidden" name="done" value="1"><button type="submit" class="act" aria-label="I’m done with ${esc(d.page.title)}">${ICON.done}<span>I’m done</span></button></form>`;
    const go = open ? `<a class="act main go" href="${esc(`${here}/${d.page.name}`)}" aria-label="${verb} ${esc(d.page.title)}${unread ? `, ${plural(unread, 'new note')}` : ''}">${d.state === 'open' ? ICON.review : ICON.read}<span>${verb}</span>${unread ? '<span class="dot" aria-hidden="true"></span>' : ''}</a>` : '';
    return `<li class="doc ${tone(d.page.colours?.[alias])}${open ? '' : ' closed'}" id="${esc(d.page.name)}">
<h2>${esc(d.page.title)}</h2>
${go}
${d.page.opening ? `<p class="opening">${esc(d.page.opening)}</p>` : ''}
${news}
<div class="meta">${open ? `${bar(d.progress, `${d.page.title}: how far along`)}<span>${along(d, alias)}</span>` : ''}<span>${esc(when(d))}</span>${others.length ? `<span>Shared with ${esc(names(others))}</span>` : ''}</div>
${mark}
</li>`;
  });
  const signed = first ? `<p class="signed soft small">What you write is signed <span class="chip ${tone(first.page.colours?.[aliasIn(first.page, person.key)])}">${esc(person.name)}</span> and reaches ${esc(writer)} as you go. When you’ve finished one, press <b>I’m done</b> under it, so ${esc(writer)} knows.</p>` : '';
  const lede = !live.length ? 'These are closed now. Thank you for your thoughts.' : finished ? `You’re all done. Thank you, ${person.name}.` : `${writer} would like your thoughts on ${live.length === 1 ? 'this' : 'these'}.`;
  return page(`For ${person.name}`, `<h1>Hi, ${esc(person.name)}</h1>
<p class="lede">${esc(lede)}</p>
${live.length ? signed : ''}
<ul>${items.join('\n')}</ul>
<p class="foot soft small">This link is yours alone, so please don’t pass it on.</p>`, '', { forms: true });
}

/** The writer's page, at `here`: `people` as `[{ name, key, slug, url, docs }]`. */
export async function admin(people, here) {
  const sections = people.map((p) => {
    const docs = sorted(p.docs);
    const colour = tone(docs[0]?.page.colours?.[aliasIn(docs[0].page, p.key)]);
    const finished = docs.filter((d) => d.done).length;
    return `<section class="person ${colour}" aria-label="${esc(p.name)}">
<div class="who"><h2><span class="chip big">${esc(p.name)}</span>${docs.length ? ` <span class="soft small">Done with ${finished} of ${docs.length}</span>` : ''}</h2><div class="acts">
<button type="button" class="act" data-copy="${esc(p.url)}" data-who="${esc(p.name)}" aria-label="Copy ${esc(p.name)}’s link">${ICON.link}<span>Copy link</span></button>
<a class="act" href="${esc(`${here}/${p.slug}.zip`)}" aria-label="Download ${esc(p.name)}’s reviews">${ICON.download}<span>Download</span></a></div></div>
<ul>${docs.map((d) => {
    const alias = aliasIn(d.page, p.key);
    const sent = d.sent ? `Last sent ${esc(timeOf(d.sent.at))}${d.sent.asides ? `, ${plural(d.sent.asides, 'note')} in all` : ''}` : 'Nothing sent yet';
    const shared = d.page.people.length > 1 ? '<span>Shared, so its progress is everyone’s</span>' : '';
    const progress = d.progress.of ? `<span>${d.progress.done === d.progress.of ? 'All done' : `${d.progress.done} of ${plural(d.progress.of, d.page.counts ?? 'section')}`}</span>` : '';
    return `<li class="doc ${tone(d.page.colours?.[alias])}">
<h2>${esc(d.page.title)}</h2>
${d.fresh ? '<p class="news"><span class="dot" aria-hidden="true"></span>New since you last looked</p>' : ''}
<div class="meta">${d.done ? `<span class="said">${ICON.done}Done, ${esc(timeOf(d.done))}</span>` : ''}${bar(d.progress, `${p.name}, ${d.page.title}: how far along`)}${progress}<span>${sent}</span><span>${esc(when(d))}</span>${shared}</div>
${d.behind ? `<p class="warn small">Your last changes aren’t up: you both changed what’s at line${d.behind.length === 1 ? '' : 's'} ${d.behind.join(', ')} of yours. Download and import this, then prepare and deploy it again.</p>` : ''}
</li>`;
  }).join('\n')}</ul>
</section>`;
  });
  const fresh = people.some((p) => p.docs.some((d) => d.fresh));
  return page('Reviews', `<div class="top"><h1>Reviews</h1>${people.length ? `<a class="act main" href="${esc(`${here}/all.zip`)}">${ICON.download}<span>Download all</span></a>` : ''}</div>
<p class="lede">${fresh ? 'There’s something new since you last looked.' : 'Nothing new since you last looked.'}</p>
<p class="soft small signed">Import a download in reader as it is. This link is yours: it reaches everyone’s.</p>
<p id="says" role="status" class="soft small"></p>
${sections.join('\n')}`, JS);
}
