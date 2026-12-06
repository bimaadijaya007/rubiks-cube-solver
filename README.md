# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/bimaadijaya007/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/bimaadijaya007/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers a set of 10 scrambled 3×3×3 cubes with the shortest half-turn-metric solutions it can find inside a fixed work budget.

## How it works

Kociemba's two-phase algorithm, implemented from scratch in a single `main.ts` (plain JavaScript, Node 22, no dependencies):

- **Cubie model** (corner/edge permutation + orientation) with the six quarter-turn move tables, cross-checked against the kit's own cube model on 300 random scrambles.
- **Phase 1** reaches the subgroup G1 (all corners and edges oriented, E-slice edges in the slice) with an IDA* search over the 18 moves, guided by combined pruning tables (slice×twist, slice×flip, twist×flip). Phase 1 enumerates *every* G1 state at each depth and offers each one to phase 2, so the best total length at that depth is found, not the first.
- **Phase 2** finishes inside G1 with an IDA* search over the 10 G1 moves, guided by combined pruning tables (corner-perm×slice-edge, U/D-edge-perm×slice-edge). Depths are tried ascending from a lower bound, so the first solution found at the smallest completed length is (near-)shortest.
- **Six-way search:** the two-phase search runs with the phase-1 subgroup built on each of the cube's three axes — the other two axes are reached by conjugating the cube with whole-cube rotations, which relabels the move and coordinate tables (rotating the facelet string itself would move the centers and break parity, so it is never done) — and on the cube and its inverse (a solution for the inverse cube, inverted, solves the original). The node budget is shared between the six searches with carry-over, and once a solution exists, later searches are capped at one move shorter, so their nodes only hunt for improvements.
- **Shortening pass:** every candidate solution passes through a commutation-aware merge (opposite faces commute, so `F … B … F` patterns collapse) that is kept only when the result still solves the cube.
- **Deterministic by construction:** every budget is a node count, never the wall clock, so two executions write byte-identical outputs. No network, no clock, no environment reads beyond the kit's input/output directories.

## Practice-set result (kit's own scorer)

| | Score | Lengths (10 cubes) | Time |
|---|---|---|---|
| This solver | **716,323** | 19, 20, 19, 19, 19, 19, 20, 18, 19, 16 (avg 18.8) | ~30 s |
| House baseline (two-phase 1.0.0) | 585,405 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 (avg 21.7) | ~1.9 s |

All 10 instances answered, `passed: 1`. The budget is 50,000,000 search nodes per cube, split across the six searches; measured larger budgets buy almost nothing per unit time (400M nodes on one hard cube finds a single extra move in ~21 s), so this is the point where the whole set still finishes with a wide margin under the 60-second limit.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input-dir>/<id>/cube.txt` for every instance id and writes `<id>/solution.txt` (moves separated by spaces) into the output directory.

## License

MIT — see [LICENSE](LICENSE).
