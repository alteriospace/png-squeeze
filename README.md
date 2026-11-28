# png-squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/alteriospace/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/alteriospace/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Lossless PNG squeezing in plain Node (no dependencies). Each screenshot is tried in every exact form: a palette in three orders, grey, grey and alpha, RGB with or without a tRNS key, and RGBA. Each form is tried under every row filtering: the five fixed filters, minimum sum, minimum entropy, fewest distinct bytes, and brute force for grey. zlib screens the candidates. The best one is then deflated again by an optimal-parsing deflate written for this entry (`deflate.js`), in the spirit of zopfli. It finds the matches with hash chains, adding the row above and the pixel before as hints. It picks the cheapest parse by dynamic programming under an iterated cost model, and uses length-limited Huffman codes by package-merge. Blocks are split greedily, and each block is re-parsed under its own model. Every optimal stream is inflated back and compared with its data before it is used.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
