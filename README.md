# reader-review

Puts [reader](https://github.com/jzheaux/reader)'s live review pages on the web, for a few people you invite.
Each person gets one private link, listing everything that's theirs to review.
They tick boxes, fill in fields and write asides, and it's sent as they go.
You get a page of your own, to see how far along everyone is and download it all as a zip, which reader's **Import** takes as it is.

Nothing else of reader is deployed: no file list, no editor, no way to reach your files.
The design, as agreed: [design.md](design.md).

## Using it

```console
$ reader-review prepare ~/Documents/board --at https://example.org/board
Prepared 2 documents, to import in the reader opened on /Users/you/Documents
  board/walkthrough.ana.md   Ana
  board/walkthrough.ben.md    Ben

Links (not working until you deploy):
  Ana   https://example.org/board/ana-k7m2qf9xw4tzb6hn3vrc8pydsa
  Ben    https://example.org/board/ben-…
  You      https://example.org/board/reviews-…

$ reader-review deploy
```

A document is prepared when it's a branch in `mode: commenting` with a `live-until:` still to come.
It's open until its `open-until:`, read-only until its `live-until:`, and gone after, by your clock.
One for several reviewers is on each one's list, and they write on it together.

| Command | |
| --- | --- |
| `prepare <folder or file>...` | adds documents to what's prepared, or updates them; nothing changes on the web |
| `list` | what's prepared, who gets what, the links |
| `deploy` | puts up everything that's prepared, with wrangler, logged in to your Cloudflare account |
| `remove <file> [--forget]` | takes a document down at the next deploy; what was written on it is kept, unless `--forget` |
| `new-link <name>` | a new link for one person (`--admin`, for your own page); the old one stops working at the next deploy |

The links are kept in `~/.reader-review/`, which only you can read: lose it, and everyone needs a new link.
Each document's record is kept where you open reader (`--reader <folder>`, or else the outermost folder above it with a `.reader`), so Import there knows it.

## The site's part

The Worker has no address of its own.
The site that `--at` names passes it what comes to that path, with a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/), so the site depends on nothing of reader-review's but the Worker's name, and has none of its secrets, nor it the site's.
For a Worker with static assets:

```jsonc
// wrangler.jsonc
"assets": { "run_worker_first": ["/board/*"] },
"services": [{ "binding": "BOARD", "service": "example-board" }],
// The page addresses are the secrets: don't log requests.
"observability": { "enabled": true, "logs": { "enabled": true, "invocation_logs": false } }
```

```js
// the site's Worker
if (new URL(request.url).pathname.startsWith('/board/')) return env.BOARD.fetch(request);
```

Deploy `reader-review` first, once: the site's deploy fails while the Worker it names isn't there.
After that, either can be deployed without the other.

## Working on it

```console
$ npm install
$ npm test
$ npm run lint
```

`package.json` pins reader at the commit that brought `reader/review` (jzheaux/reader#351); it'll pin a tagged reader once one is released.
`src/` is the command (`prepare.js`, `build.js`, `store.js`); `worker/` is the Worker: `worker.js` routes, `page.js` is each document's Durable Object, `views.js` the two pages of its own, `zip.js` the downloads.
