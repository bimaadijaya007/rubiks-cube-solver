# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/bimaadijaya007/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/bimaadijaya007/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers a set of 10 scrambled 3×3×3 cubes with the shortest half-turn-metric solutions it can find inside a fixed work budget.

## How it works

Kociemba's two-phase algorithm, implemented from scratch in a single `main.ts` (plain JavaScript, Node 22, no dependencies):

- **Cubie model** (corner/edge permutation + orientation) with the six quarter-turn move tables, cross-checked against the kit's own cube model on 300 random scrambles.
- **Phase 1** reaches the subgroup G1 (all corners and edges oriented, E-slice edges in the slice) with an IDA* search over the 18 moves, guided by combined pruning tables (slice×twist, slice×flip).
- **Phase 2** finishes inside G1 with an IDA* search over the 10 G1 moves, guided by combined pruning tables (corner-perm×slice-edge, U/D-edge-perm×slice-edge). Depths are tried ascending from a lower bound, so the first solution found at the smallest completed length is (near-)shortest.
- **Two-sided search:** every cube is also solved from its inverse (a solution for the inverse cube, inverted, solves the original), and the shorter of the two is kept — the two-phase heuristic often finds a shorter solution on one side than the other.
- **Deterministic by construction:** every budget is a node count, never the wall clock, so two executions write byte-identical outputs. No network, no clock, no environment reads beyond the kit's input/output directories.

## Practice-set result (kit's own scorer)

| | Score | Lengths (10 cubes) | Time |
|---|---|---|---|
| This solver | **698,131** | 19, 20, 20, 20, 19, 20, 20, 18, 20, 16 (avg 19.2) | ~7.7 s |
| House baseline (two-phase 1.0.0) | 585,405 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 (avg 21.7) | ~1.9 s |

All 10 instances answered, `passed: 1`. The budget is 20,000,000 search nodes per cube (10M per side); raising it to 40M only adds ~5k points for twice the time, so the smaller budget is the safer one on a slower grading container.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input-dir>/<id>/cube.txt` for every instance id and writes `<id>/solution.txt` (moves separated by spaces) into the output directory.

## License

MIT — see [LICENSE](LICENSE).
