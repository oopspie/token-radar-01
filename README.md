# Token Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/oopspie/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/oopspie/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

Build the best token launch radar. A [make.fun](https://make.fun/bounty/token-radar-01) bounty entry.

## What it does

Reads a sealed DefiLlama snapshot (758 protocols, as of 2026-11-14), ranks every
protocol that records no token by what its launch would be worth, and hands in a
static dashboard a reader can use: the board, a detail view for each protocol,
filters, and a concrete farm plan per protocol.

## The value model

`implied = TVL × multiple(category) × growth(7d) × age(years with no token) × reach(chains)`

- **Multiple** — the median market-cap / TVL ratio of the traded protocols in the
  same category, shrunk toward the global median (k = 5), clamped to 0.05–1.5.
- **Growth** — 1 + the 7-day TVL change, clamped to ±40%, then to 0.6–1.4.
- **Age** — 1 + 0.12 × ln(1 + years since first tracked). Overdue launches earn a
  modest premium, never a dominant one.
- **Reach** — 1 + 0.02 per extra chain, at most 1.10.

Everything is computed from the snapshot at run time. No protocol is hardcoded
by name; the board covers all 40 watchlist protocols and ranks 198 pre-token
protocols in all. Wrapped, staked and bridged products of tokens that already
trade, exchanges and versioned copies are not ranked, by the same rule the
watchlist uses. Protocols whose token already trades are shown separately as a
live reference, with their real market cap — their value is already priced by
the market, so they are not ranked.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22+, standard library only, no network. The program writes `board.json`,
`data.js`, `dashboard/` and `screenshots/` to the output directory, plus
`dossier.json`. It runs twice byte-identical.

## Layout

- `main.ts` — entry point: read snapshot, build board, write outputs, dossier
- `lib/model.ts` — the value model, the board, the farm plans
- `dashboard/` — the static page: `index.html`, `app.css`, `app.js`
- `screenshots/` — the board, a detail view and a filtered view
- `vendor/makefun-board.ts` — make.fun's dossier library (verbatim from the kit)

Implied values are this entry's own model output, not investment advice and not
a prediction that any token will launch.

## License

MIT. See [LICENSE](LICENSE).
