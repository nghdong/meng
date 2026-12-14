# Word detail, with no status

A word's page shows its meaning, counts, the forms seen and their dictionary entries, then its unhidden lookups 50 at a time. It shows no word status and has no control to change it (decisions.md, open question 7): the server still keeps `Word.status`, and `GET /v1/words/<lemma>` still returns it.

## Sub-features

- `word-detail` shows `[data-meng-screen="word"][data-meng-lemma="<lemma>"]`, `[data-meng-dictionary]` entries, and the first 50 `[data-meng-lookup]` rows.
- `word-bounded` reads one bounded page however many lookups the word has: `GET /v1/words/<lemma>` and `GET /v1/lookups?limit=50&…&lemma=<lemma>`.
- `word-status` proves the status is hidden: no status label and no status toggle on the page, whatever the word's status on the server.
- `word-hide` hides one lookup from the word page; the counts and the list read again.

## How to get to it (user POV)

- Click a word in the word list, or open `#/words/<lemma>`.

## Driving it with agent-browser

Preconditions:

- A signed-in session `$S`. For `word-bounded`, a launch with `--lookups 52000 --lemmas 300 --big 50000`.

- **Pick a word that is not `learning`.** `curl -s "$BASE/v1/words?sort=alpha&statuses=skipped&limit=1" -H "cookie: __Host-meng=$($B/cookie.sh $S)" | jq -r '.items[0].word.lemma'` prints a lemma `L`. The API keeps the filter; only the screen dropped it.
- **Open it.** `$B/ab.sh $S open "$BASE/#/words/$L"`, `wait "[data-meng-screen=\"word\"][data-meng-lemma=\"$L\"]"`. `get count '[data-meng-word-status], [data-meng-status]'` prints `0`, and `get text '[data-meng-screen="word"]'` holds none of "Đang học", "Đã biết", "Bỏ qua".
- **Heavy word.** Open `#/words/big` with `$B/ab.sh $S open "$BASE/#/words/big"` and `wait '[data-meng-lemma="big"] [data-meng-lookup]'`. `get count '[data-meng-lookup]'` prints `50` and `get count '[data-meng-more]'` prints `1`. Size the two responses with `curl -s -o /dev/null -w '%{http_code} %{size_download}\n' -H "cookie: __Host-meng=…"` on `$BASE/v1/words/big` and on the lookups URL that `network requests --filter lemma=big` shows.
- **Evidence.** `$B/shot.sh $S word-status.png`.

## Gotchas

- `tests/reads/seed.ts` writes a `words` row for every other lemma only. The rest read as `learning` with `rev: 0` from `wordOrDefault`. Pick from the `skipped` or `known` filter of the API, which only rows with a `words` entry reach.
- `forms` on the page is capped at 50 by `LIMITS.forms`.
- The lemma in the URL is percent-encoded (`#/words/%C4%91ich`); `data-meng-lemma` holds it raw.
