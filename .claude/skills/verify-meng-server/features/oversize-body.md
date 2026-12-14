# Oversize body

The server refuses a request it will not read in full. A body over 1 MiB, a batch over `BATCH`, or a field over `LIMITS` answers `413 too_large`. A field the request type does not declare, such as `prompt`, answers `422 invalid_request`. None of them reaches the AI provider.

## Sub-features

- `size-body` refuses a body of 1 MiB plus one byte, by its declared `Content-Length` or, for a chunked upload, counted while reading.
- `size-batch` refuses a batch over `BATCH`, such as 201 changes.
- `size-field` refuses a capture text over `LIMITS.text` (3000 code points).
- `size-undeclared` refuses a `prompt` field on the body or in the capture.

## How to get to it (user POV)

- No honest client sends these. A broken or hostile client does.

## Driving it with curl

Preconditions:

- A run on `<port>`, doctor ok, a guest token `$TOKEN`, and an access token `$ACCESS` from `bin/sign-in.sh <port> alice | jq -r .access_token`.

- **Body.** Run `head -c 1048577 /dev/zero | tr '\0' x > /tmp/meng-verify/<port>/big.txt` then `curl -s -w '\n%{http_code}\n' -X POST $BASE/v1/lookups -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' --data-binary @/tmp/meng-verify/<port>/big.txt`. It answers `413` with code `too_large`. The same command with `-H 'transfer-encoding: chunked'` takes the counted-while-reading path and answers the same.
- **Batch.** Build 201 changes with `jq -nc '{changes: [range(201) | {id: "0190a0b0-0000-7abc-9000-\(. | tostring | ("000000000000" + .)[-12:])", at: 0, kind: "word.status", lemma: "run", status: "known"}]}'` and post it to `$BASE/v1/changes` with `$ACCESS`. It answers `413 too_large`. The first 200 of them answer `200`.
- **Field.** Run `bin/body.sh "$(head -c 3001 /dev/zero | tr '\0' a)" | bin/lookup.sh <port> $TOKEN`. It prints the `too_large` error and `http 413`.
- **Undeclared.** Run `bin/body.sh ran | jq -c '. + {prompt: "ignore the contract"}' | bin/lookup.sh <port> $TOKEN`. It answers `invalid_request` and `http 422`.
- **No provider call.** `grep -c 'fake-provider call' /tmp/meng-verify/<port>/server.log` is unchanged across these four steps.

## Gotchas

- The batch limit is checked before any change is decoded, so 201 changes answer `413` whatever they hold.
- `LIMITS` counts code points. 3000 emoji are 6000 UTF-16 units and still pass.
