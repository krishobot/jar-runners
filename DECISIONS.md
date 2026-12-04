# Decisions

- 4 Dec 2026: project chosen (Jar Runners). TJAR is used unmodified as a submodule because of its AGPL licence.
- 4 Dec 2026: releasing an empty jar does not revert in TJAR (the caller pays the threshold and gets nothing),
  so searchers release through `GuardedRelease`, which checks what arrived.
