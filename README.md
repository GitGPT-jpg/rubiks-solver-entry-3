# Rubik's Cube Solver — make.fun

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/GitGPT-jpg/rubiks-solver-entry-3/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/GitGPT-jpg/rubiks-solver-entry-3/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
`rubiks-cube-solver-01-run-20261206` bounty ($150, top 50 share). One program
answers 10 scrambled cubes, each with a move string that solves it, as short
as possible in the half-turn metric.

## Method

Kociemba's two-phase algorithm, implemented from scratch in dependency-free
Node (TypeScript-stripped, runs as plain JavaScript):

- **Phase 1** reaches the subgroup G1 (all corners and edges oriented, E-slice
  edges in the E slice) by IDA* over the coordinates twist (3^7), flip (2^11)
  and slice (C(12,4)), pruned by two BFS tables built at startup.
- **Phase 2** solves inside G1 by IDA* over corner permutation (8!), U/D edge
  permutation (8!) and E-slice permutation (4!), pruned by two more BFS
  tables.
- The search tries total lengths 21, 22, 23, 24, then shortens the best
  solution one move at a time, inside a fixed per-cube node budget.

Everything is deterministic: fixed move order, work-count budgets only — no
clock, no randomness, no environment reads. Two runs on the same set write
byte-identical outputs.

## Practice set

On the kit's practice set (10 cubes), single core:

| cube | moves |
| ---- | ----- |
| i001 | 21 |
| i002 | 20 |
| i003 | 23 |
| i004 | 21 |
| i005 | 19 |
| i006 | 22 |
| i007 | 24 |
| i008 | 19 |
| i009 | 20 |
| i010 | 21 |

Practice score **615,583 / 1,000,000**, above the house baseline's 585,405
on the same set. Whole-set run: ~4.3 s on one core, far inside the 60 s
server budget.

## Run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (54 facelets, Kociemba order) and
writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (space-separated moves, one
line). Defaults are `/input` and `/output`, as the grader mounts them.

## License

MIT — see [LICENSE](LICENSE).
