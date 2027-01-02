# Lookup eval

Scores the word lookup prompt (`buildPrompt` in `packages/prompt`) on real models, so a change to the prompt or the model can be judged by numbers instead of by a few screenshots.

```bash
bun tools/eval/run.ts                                   # Gemini 3.8 Flash and Claude Haiku 5.5, judged by Claude Opus 5.5
bun tools/eval/run.ts --models claude-haiku-5-5 --against main --repeat 2   # this prompt against main's, judged in the same calls
bun tools/eval/run.ts --only plane-bank,saw-off --no-judge
```

It needs `MENG_ANTHROPIC_API_KEY` and, for Gemini, `MENG_GEMINI_API_KEY`. One run of 60 cases costs under one cent per model for the lookups and about $0.25 per model for the judge.

The free tier of the Gemini API is not enough: it allows 20 requests a day per model (Gemini 3.8 Flash and Gemini 4 Hydrogen, December 2026), and it often answers 503 when the model is busy. A full run needs a key on a paid project. The runner retries 429 and 5xx answers, but gives up on a lookup when the vendor asks it to wait more than five minutes, which is what a spent daily quota looks like.

## What it does

1. `cases.ts` holds 60 lookups. 15 sentences come word for word from public-domain books on Project Gutenberg (Austen, Conan Doyle, Dickens, Twain); 19 were written to hit known traps: senses that differ by context, phrasal verbs, idioms, inflected forms and a split phrasal verb; 6 are everyday words, to check that the gloss does not get too thin; 20 are words looked up alone (`lone`), with no sentence, where the answer must not speak of one; 9 of them stand on a page, and 8 of those in another sense than the best known one. Each case lists the accepted lemmas, the intended sense, and right and wrong Vietnamese glosses a person checked.
2. Each case goes through `explain` and `parseAnswer`, the same code the server runs, so the eval tests the prompt as it is checked out. `--against main` also runs the prompt of `main` (or any git ref) in a temporary worktree, and the judge grades both prompts' answers in the same call, so two prompts are compared blind.
3. `rules.ts` checks each answer by code: it parses, has all four sections, opens on the meaning line with no markdown, the popup finds a first sense to bold, the meaning has at most 10 words with no "ở đây"/"nghĩa là", quotes or English word, no brackets, and the explanation has at most two sentences and 35 words. The limits are the prompt's own. It also checks the lemma.
4. `judge.ts` sends the answers of all models for one case to Claude Opus 5.5, with the models hidden behind shuffled labels, and gets a 0 to 2 score for the meaning, the explanation and the translation.
5. The runner prints a table per model (score out of 100, judge scores, rules, lemma, time to the meaning line and to the end, cost per 1000 lookups) and one row per answer, compares the score with the last run, and writes everything to `tools/eval/out/` (ignored by git).

The score out of 100 weighs one answer as meaning 50, explanation 20, translation 10, and 20 when every rule passes.

## Reading the numbers

- When the judge returns no verdict for an answer, the runner says so and the answer is left out of the judge scores.
- One run has noise: the same prompt can move a few points. Use `--repeat 2` or more before you trust a gap under 5 points.
- The judge is a Claude model, and one of the models it grades is a Claude model. The labels are hidden and the judge gets the expected sense, but read the per-answer rows before you trust a close call.
- Latency counts only the attempt that answered; retries after a 429 or 503 are left out and counted under "retries".
