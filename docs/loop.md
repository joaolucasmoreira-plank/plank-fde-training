# Timing the loop

The loop: create a branch, make the change, run `pnpm check`, open a pull request (`gh pr create --fill`), run the Codex review while CI and the Vercel preview build, check the preview at desktop and phone widths, then merge (`gh pr merge --merge`). Each pull request is timed from creating the branch to merging it, with the review and CI included. The target is 10 merged pull requests an hour, about 6 minutes each.

## Measurements

| Pull request                                                                                                 | Total       | Change + `pnpm check` | Commit, push, open PR | Codex review | CI + Vercel preview | Preview check + merge |
| ------------------------------------------------------------------------------------------------------------ | ----------- | --------------------- | --------------------- | ------------ | ------------------- | --------------------- |
| [#6](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/6) 404 page                           | **10m 12s** | 0m 21s                | 0m 05s                | 0m 16s       | 0m 35s              | 9m 11s                |
| [#7](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/7) Favicon                            | **4m 08s**  | 0m 17s                | 0m 05s                | 0m 15s       | 0m 42s              | 3m 04s                |
| [#8](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/8) robots.txt                         | **3m 18s**  | 0m 15s                | 0m 05s                | 0m 13s       | 0m 36s              | 2m 22s                |
| [#9](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/9) Page metadata                      | **5m 45s**  | 0m 21s                | 0m 06s                | 0m 22s       | 1m 02s              | 4m 16s                |
| [#10](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/10) Footer                           | **3m 06s**  | 0m 16s                | 0m 07s                | 0m 15s       | 0m 35s              | 2m 08s                |
| [#11](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/11) Shared header (after the change) | **4m 20s**  | 0m 15s                | 0m 08s                | 0m 09s       | 0m 41s              | 3m 16s                |

The five pull requests before the change took 26m 29s together: 5m 18s each on average, about 11 an hour. Codex runs alongside CI, so its time doesn't add to the total.

## Slowest step

**The preview check and merge**: 21m 01s of the 26m 29s, about 80%. Every automated step together took about a minute per pull request. The check itself is quick; the time went on finding the right URL (#6 was checked on an older deployment first), on browser quirks (#7: Safari's favicon cache) and on going back and forth in chat to get the links and report back.

## The change: the check

Each pull request now carries its own check. When it's opened, its description gets a **How to check** section with a direct preview link to every changed page, what each page should show at desktop and phone widths, and any known pitfall. The reviewer checks and merges from the pull request page, without waiting for links in chat.

## Result

First pull request after the change, [#11](https://github.com/joaolucasmoreira-plank/plank-fde-training/pull/11): the preview check and merge took 3m 16s, against 4m 12s on average (3m 04s median) for the five before, while covering three pages instead of one. That's one sample, so the next pull requests will show whether it holds.
