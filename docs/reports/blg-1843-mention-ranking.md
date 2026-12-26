# How the "@" list ranks suggestions

Why the "@" list missed what people meant, which libraries were compared, and what replaced it (BLG-1843, 2026-12-26).

> [!TIP]
> The ranking was our own prefix and substring code. **uFuzzy** (`@leeoniya/ufuzzy`) now finds and sorts the matches.
> On 400 real titles, a query with one typo puts the right title in the first 6 rows 85% of the time. Before, it was 0 to 1%.

**Contents:** [Before](#before) · [Libraries compared](#libraries-compared) · [What the list does now](#what-the-list-does-now) · [Limits](#limits)

## Before

The logic was in `src/ui/suggest.ts` and `src/shared/task-refs.ts`, with a second copy for friends' channels in `packages/mac/src/network/chat-model.ts`.

| Weak spot | Example |
|---|---|
| No typos | "@taggign" found nothing |
| Words had to be side by side, in order | "@improve-suggestions" missed "Improve tagging helper suggestions" |
| Names and files matched only from their first letter | "@api" missed `bob-api` |
| Accents had to be typed | "@cagri" missed Çağrı |
| Sections had a fixed order | An exact file name came under up to 12 looser tasks and chats |
| A finished name was left out | Return on "@claude" picked "@claude:bob" |

## Libraries compared

Each query was made from one of 400 titles in this repository's git history. The cells show how often that title was in the first 6 rows, in percent. "Noise" is the average number of rows for words that no title has.

| Library | Word start | Two words | Any order | Inside a word | Typo (missing / swapped / wrong letter) | Noise |
|---|---:|---:|---:|---:|---:|---:|
| Our old code | 57 | 2 | 0 | 56 | 0 / 1 / 0 | 0 |
| **uFuzzy 1.0.19** | 63 | 91 | 73 | 62 | 77 / 78 / 78 | 0 |
| Fuse.js 7.5 (token search, 0.3) | 58 | 89 | 89 | 58 | 83 / 44 / 84 | 0 |
| fuzzysort 4.1 (threshold 0) | 62 | 90 | 88 | 60 | 75 / 44 / 4 | 3 |
| match-sorter 8.4 | 61 | 82 | 2 | 61 | 46 / 8 / 0 | 3 |
| fzf 0.5 | 57 | 88 | 3 | 44 | 46 / 8 / 0 | 3 |
| **The list now** (uFuzzy, set up as below) | 63 | 91 | 90 | 62 | 85 / 85 / 85 | 0 |

"Word start" stays near 60% for all of them because many titles share a word: five letters cannot tell them apart.

uFuzzy was chosen because it is the only one that handles all three kinds of typo without noise. It also has no dependencies, is about 8 KB minified, has an MIT license, and says where each match starts, which the list needs to compare sections.

## What the list does now

`src/ui/mention-rank.ts` holds the ranking for all three lists.

1. uFuzzy searches three times: words from their start, then inside words, then with one typo per word. The search that finds an item says how good the match is.
2. The section with the best match comes first. A section stays whole, under its heading.
3. A finished name or key is always first.
4. Tasks keep their order by status (BLG-575), but a loose match no longer passes a close one.
5. Other projects' tasks stay last, and never show for a typo (BLG-397).

With 2,000 tasks and 500 chats, a keystroke takes about 4 ms (8 ms at most).

### Long text

uFuzzy writes out every possible typo of a word, so its typo search grows fast with length ([uFuzzy #65](https://github.com/leeoniya/uFuzzy/issues/65)). `rank` skips that search above 25 characters. Times in ms for one search:

| Typed | Titles | No limit | Limit of 25 |
|---|---:|---:|---:|
| Normal typing, median | 4,000 | 3.0 | 3.0 |
| Three words, any order | 4,000 | 4.8 | 4.0 |
| 25 letters, Cyrillic | 400 | 28.5 | 23.6 |
| 200 letters | 4,000 | 85 | 2 |
| 200 letters, Cyrillic | 400 | 579 | 0.3 |
| 2,000 letters | 4,000 | crash | 6 |
| 20,000 letters | 4,000 | not run | 15 |

The other two searches need no limit, so a long exact name still matches. The version is pinned to exactly 1.0.19, so an update is always a choice.

## Limits

- "@" sees the files of the top folder, or of the folder being typed. A file deeper down needs its folder first ("@src/ui/sug").
- Marks such as `'`, `&` and `#` work inside a name ("@don't", "@Q&A"). After a word they end the "@", so "@mia?" sends.
- After a space, only chats are offered, and only when their name has those exact words in a row (BLG-1845).
- A typo in the first letter of a word is not forgiven, and none is above 25 characters.
- Slash commands ("/") still match from the start of a name.
