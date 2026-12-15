---
checks:
  - yarn lint
  - yarn test
  - yarn gql:check
  - yarn format:check
---

# Review rules of browse-content-types

dprint checks the files that a change adds, with `yarn format:check`.
