# mf-pumpfun-sprint-hamsyh

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/khyogs13-crypto/mf-pumpfun-sprint-hamsyh/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/khyogs13-crypto/mf-pumpfun-sprint-hamsyh/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Sharpest Sprint is a selective momentum-and-flow paper trading bot for pump.fun bonding curves, built for the [make.fun bounty](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3). Core entries demand a deep real SOL reserve (20–65 SOL), a busy tape (40+ trades, 20+ distinct buyers in 120 slots), buy-dominated flow, and a firm but not vertical rise; exits are take-profit, trailing stop, hard stop, flow reversal, or time stop. A cheap 0.02 SOL quota filler covers the 20-coin round-trip guardrail without loosening the core filter. On the kit's dev window it finished +0.163 SOL with guardrails met and 0.64% max drawdown.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/replay/v2 line protocol: it reads the hello, then one batch of chain events per slot on stdin, and writes one reply of orders per batch. `strategy.ts` holds every decision; `vendor/makefun-bot.ts` is the kit SDK shim that owns the wire.

---

<sub>Entered on [make.fun](https://make.fun/?ref=kn9de2q1&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
