# Word list

The first screen after sign-in lists every word the person looked up, one row per lemma, with its meaning, how many spots and lookups it has, and when it was last looked up. It reads 50 rows at a time, and "Xem thêm" reads the next page. Search and sort start the list over. The screen shows no word status and has no status filter (decisions.md, open question 7).

## Sub-features

- `words-page` shows 50 `[data-meng-word]` rows and `[data-meng-more]` when the vault has more than 50 words.
- `words-more` appends the next 50 rows on "Xem thêm".
- `words-sort` reorders by `recent` (default), `most_looked` or `alpha`.
- `words-no-status`: no row shows a status, and the filter bar has only search and sort.
- `words-search` keeps words whose lemma or looked-up text contains the typed string, case-insensitively.
- `words-open` opens `#/words/<lemma>` on a row click.

## How to get to it (user POV)

- Sign in, or click "Từ" in the header.

## Driving it with agent-browser

Preconditions:

- A signed-in session `$S` on a default launch (300 lemmas).

- **First page.** `$B/ab.sh $S wait '[data-meng-word]'`, then `get count '[data-meng-word]'` prints `50` and `get count '[data-meng-more]'` prints `1`.
- **More.** `$B/ab.sh $S click '[data-meng-more]'`, wait 1000 ms, then `get count '[data-meng-word]'` prints `100`.
- **Sort.** `$B/ab.sh $S select '[data-meng-sort]' alpha`, wait 1000 ms. The count is back to `50`, and the first row `get attr '[data-meng-word]' data-meng-word` prints `anch` on the default seed, the lemma first by code point.
- **No status.** `get count '[data-meng-status-filter]'` prints `0`, and `$B/ab.sh $S get text '[data-meng-screen="words"] [data-slot="item-group"]'` holds none of "Đang học", "Đã biết", "Bỏ qua". The default seed has `49` known words, so the first page holds some.
- **Search.** `$B/ab.sh $S fill '[data-meng-search]' ANLO`, wait 1500 ms. One row is left, `anlo`: search ignores case. `network requests --filter search=` shows one `GET /v1/words?…search=ANLO…` after typing stops.
- **Open.** `$B/ab.sh $S click '[data-meng-word="<lemma>"]'`, then `wait '[data-meng-screen="word"][data-meng-lemma="<lemma>"]'`.
- **Evidence.** `$B/shot.sh $S word-list.png`.

## Gotchas

- A row shows only lemmas with at least one live, unhidden word lookup. A lemma whose lookups are all hidden is not in the list.
- `select` takes the option value (`alpha`), not the Vietnamese label.
- The seed is random but fixed: the same `--lookups`/`--lemmas` give the same lemmas on every launch.
- Search runs only after 400 ms without typing, and each search costs one `search` request (20 a minute per account).
