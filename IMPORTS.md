# Imports

App Credits is built from five repositories. This file says where each one came from and where it lives now.

| Repository                                                                                                  | Revision                                   | License | Path                     | How                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------- | ------------------------ | -------------------------------------------------------------------------------------------------------- |
| [`pwngh/economy-lab`](https://github.com/pwngh/economy-lab/tree/aa24e76f396154f8f031eec788ec598f4abc94cd)   | `aa24e76f396154f8f031eec788ec598f4abc94cd` | MIT     | repository root          | Full history pushed as `main`, with its upstream tags `v0.1.2` to `v0.7.0`. A mirror, not a GitHub fork. |
| [`pwngh/economy-edge`](https://github.com/pwngh/economy-edge/tree/60f71b363d7ffc6a5d8eb674ea7dad3f1220f02d) | `60f71b363d7ffc6a5d8eb674ea7dad3f1220f02d` | MIT     | `packages/economy-edge/` | `git subtree add`, full history.                                                                         |
| [`pwngh/money`](https://github.com/pwngh/money/tree/5c7d680f1717189f195f4c7aa38bdc89e8cf429b)               | `5c7d680f1717189f195f4c7aa38bdc89e8cf429b` | MIT     | `packages/pwngh-money/`  | `git subtree add`, full history.                                                                         |
| [`pwngh/economy-ops`](https://github.com/pwngh/economy-ops/tree/3cd466f4ae81ca7266e7062926d22edf63e66152)   | `3cd466f4ae81ca7266e7062926d22edf63e66152` | MIT     | `archive/economy-ops/`   | `git subtree add`, full history. Kept for provenance. Not built or tested.                               |
| [`pwngh/taskq`](https://github.com/pwngh/taskq/tree/1df11042f941abcbf40549823f629d91f16aa6bf)               | `1df11042f941abcbf40549823f629d91f16aa6bf` | MIT     | not copied               | npm dependency `@pwngh/taskq` pinned at `0.1.0`, as economy-lab already had it.                          |

## Licenses

All five are MIT, copyright Preston Neal, so they combine under the root `LICENSE.md` with no new terms. Each imported directory keeps its own `LICENSE.md`.

## Notes

- `packages/money/` was already taken. It is economy-lab's own `@pwngh/economy-money`, which the ledger uses. `pwngh/money` (`@pwngh/money`) is in `packages/pwngh-money/`.
- `packages/economy-edge/` and `packages/pwngh-money/` are not npm workspaces of the root. The root `package.json` leaves them out with `!packages/<name>` entries. Each keeps its own lockfile, lint, format and tests, and `.github/workflows/assemble.yml` runs them.
- The root still installs `@pwngh/economy-edge` `0.1.0` from npm, as economy-lab did. That release was built from economy-edge `546ca73`, four commits before the imported revision. Switching the root to the imported source is later work.
- `@pwngh/taskq` `0.1.0` was built from taskq `1a2404e`. The pinned `main` differs from it only in `package.json` metadata. Nothing here changes taskq yet, so it stays an npm dependency.
- The `.github/` folders inside imported directories came with their history. GitHub only runs the root `.github/workflows/`.
- Package names and public imports are unchanged: `@pwngh/economy-lab` and its subpaths, the `@pwngh/economy-*` workspace packages, `create-economy`, `@pwngh/economy-edge`, `@pwngh/money` and `@pwngh/taskq`.

## Updating an import

Pull a newer revision into a subtree, then update the revision in the table above:

```sh
git subtree pull --prefix=packages/economy-edge https://github.com/pwngh/economy-edge.git <revision>
```
