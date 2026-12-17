# Extension performance run

`bun tests/perf/run.ts` measures what a reader feels when the extension is installed, in a real Chrome with the extension loaded, against the lane server (`tests/server/serve.ts`) with the fake AI and the fake Google. It costs nothing and needs no account.

```sh
bun tests/perf/run.ts --label main                          # the extension of this tree
bun tests/perf/run.ts --ref ext-v0.3.0 --label ext-v0.3.0   # the extension of a tag or commit, built in a temporary worktree
bun tests/perf/compare.ts .perf/ext-v0.3.0.json .perf/main.json
```

A run takes about four minutes. It writes `.perf/<label>.json` and prints a table, with ❌ beside a metric over its budget (`BUDGETS` in `report.ts`). `compare.ts` puts two runs side by side and marks a metric "worse" past both 15% and a small absolute step, so run-to-run noise does not count. Run the two sides one after the other on an otherwise idle machine: anything else running at the same time (a test suite, a build) shows up as a regression.

With `--ref`, only the extension comes from that commit. The server, the pages and the vault are those of this tree, so the two runs differ only in the extension.

## What it opens

- A vault of 3,600 lookups (2,000 spread over other pages, the rest on the pages below), synced by signing in from Options.
- `article-N`: a 10,000-word article with N lookups on it (0, 100 or 500). `long-N`: a 70,000-word page. The text is made of English-looking words with a Zipf spread, and each lookup is a rarer word, anchored as the content script anchors a selection.
- `grow-500`: the article with 500 lookups that adds a paragraph every 200 ms for 10 s, as a live blog does.
- A 150-page text PDF, opened from disk in Meng PDF.

## Metrics

| Prefix | What | How |
|---|---|---|
| `bundle.*` | bytes of `content.js`, `background.js`, the pages and the pdf.js worker, raw and gzipped | from the build |
| `sync.first_pull_*` | sign-in plus the first pull of the vault: time, bytes and requests | from the sign-in click to `[data-meng-replica="complete"]`, bytes from the service worker's network log |
| `sync.page_marks_500.*` | the `page_marks` round trip on a page with 500 lookups | `probe.html`, 100 calls |
| `load.<page>.*` | opening the page: when the underlines appear (`underline_ms` from navigation, `underline_after_load_ms` after the load event), the content script's CPU time (`meng_cpu_ms`), its longest stretch without a break (`meng_block_ms`), and the page's long tasks with and without Meng | CPU profile of the tab, `longtask` observer in the page, the same page in a context without the extension |
| `hover.*` | the pointer rests on an underline until the card opens | includes the 200 ms the card waits on purpose |
| `sweep.*` | 300 pointer moves over a page with 500 underlines | CPU per move |
| `select.*` | double click on a word until the M dot shows | 10 words |
| `popup.*` | Alt+M on a selection until the card opens, and until the fake AI's answer settles | 5 lookups |
| `scroll.*` | 60 wheel steps on the 70,000-word page with 500 lookups | frames per second, Meng CPU |
| `grow.*` | 12 s on `grow-500` | Meng CPU, longest block, redraws |
| `panel.*` | Alt+M with no selection until the side panel lists its cards | polled every 5 ms |
| `pdf.*` | open the 150-page PDF until page 1 renders, the 5 s after, then 80 wheel steps | long tasks, script time, frames per second |
| `memory.*` | the heap Meng adds to a page, and the service worker's heap | after a garbage collection |

`meng_cpu_ms` and `meng_block_ms` count only time with `content.js` on the stack, so they are Meng's own share of the page's main thread. `meng_block_ms` is the closest a CPU profile gets to "the longest task Meng caused": the aim is none over 100 ms, the point where a click or a scroll starts to feel stuck.

## Options

- `--runs N` (default 3): page loads are measured N times and the median is kept. The other scenarios repeat inside themselves.
- `--only load,select,…`: some scenarios. Sign-in always runs, since everything needs the synced vault.
- `--port` (default 18900): the run uses this port and the next one, and `/tmp/meng-perf/<port>`.
- `--headed`: show the browser.
- `MENG_PERF_PROFILES=<dir>` keeps the CPU profile of each page load and of `grow` as a `.cpuprofile` file, which Chrome DevTools opens.
- Chrome comes from `MENG_CHROME`, else Chrome for Testing at `/opt/pw-browsers/chromium` (the cloud container), else Chrome for Testing or Google Chrome in `/Applications` on a Mac.

## When a feature lands

Run it on main before and after, or against the last release tag, and compare. A new surface (a new kind of page the content script reads, a new card, a new page of the extension) should get its own scenario here, with a budget in `BUDGETS`.
