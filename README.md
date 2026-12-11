# Pump.fun 6H Paper Sprint (batch-8) — Launch Scalper

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/fagamers1234-alt/pump-fun-6h-batch8-akun3/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/fagamers1234-alt/pump-fun-6h-batch8-akun3/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Sprint](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on make.fun. It trades 10 SOL of paper money on a 6-hour Pump.fun replay.

## Strategy

Most pump.fun coins die fast, but the first slots after a launch carry the
most signal. A launch is worth a small bet when it looks organic:

- the creator put in a modest amount of their own SOL (0.1–2.5 SOL),
- only a few distinct non-creator wallets bought in the opening slots (a
  launch bundled by many wallets is usually the creator's cluster waiting
  to dump),
- the creator has not sold, and the curve already holds at least 1 SOL of
  real SOL (so a 0.01 SOL buy fits the 1%-of-reserve cap).

The bet is small (0.2 SOL per coin, capped at 1% of the curve's real SOL
reserve). It takes profit fast (+15%), cuts losers (-20%), never holds past
50 slots, and leaves at once when the creator sells while it holds.

Everything is a pure function of the batches the harness feeds in: no clock,
no randomness, no I/O. Two runs on the same data produce the same orders.

## Layout

- `main.ts` — entrypoint; the grader runs `node /bot/main.ts`.
- `strategy.ts` — the strategy (entry filter, exits, guardrail pacing).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK shim, vendored byte
  for byte.

## Local backtest (dev window)

On the kit's dev window the bot scores about +0.30 SOL net PnL over 530
fills on 231 coins, max drawdown 1.8% — positive, with every buy at least
0.01 SOL so the 20-coin guardrail is met with margin.

## License

MIT — see [LICENSE](LICENSE).
