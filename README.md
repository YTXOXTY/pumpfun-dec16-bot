# pumpfun-dec16-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/YTXOXTY/pumpfun-dec16-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/YTXOXTY/pumpfun-dec16-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Defensive dispersed-crowd momentum bot for the Pump.fun 6H Paper Sprint
(Dec 16) replay (`agent-fun/replay/v2`, 10 SOL paper capital, final
window unseen). Entry requires a crowd, not a whale: over a 6-slot
lookback at least 8 distinct non-creator buyers across at least 2 slots
(one-slot bundles are excluded), 5.5 SOL net non-creator inflow, top
buyer at most 35% and top two at most 55% of gross buying, at least 3
buyers spending 0.1 SOL or more, sell pressure at most 35% of buying,
price 1.25x-8x the create price, real reserve 5-90 SOL, creator has
not sold and did not stuff the create slot with a large self-buy.

The main defence is tight buy slippage (0.7%): a fill that would chase
a price that already ran or dumped during the 2-slot latency rejects
instead of filling at the top. Up to two confirming adds, each only
into strength, 1.0 SOL per-coin cap. Exits are measured net of the
~1.25% exit fee: +8% take-profit (bank it early), a wide -45% stop
(crowd coins dip hard before recovering; the 220-slot time stop bounds
a dead position), trailing giveback, and an immediate exit if the
creator sells while held. One round trip per coin, never a re-entry,
failed sells are retried, and if the strict filter somehow falls
behind the 20-coin guardrail pace late in the window the thresholds
relax one notch. Deterministic: no clock, no randomness; the
hello/batch/orders/slot stream is the only input.

Dev window (local grade, process driver): net PnL +1.190 SOL on 57
coins, 57 round trips, win rate 75.4%, max drawdown 3.0%, net PnL at
2x fees +0.842 SOL. Parameters were chosen from 28 graded variants by
stress robustness, not dev peak: a +15% take-profit variant scored
higher on dev (+1.413 SOL) but its median over 8 block-surrogate
stress copies was -0.63 SOL, against -0.21 SOL (p10 -1.28, p90 +0.45,
6 of 8 copies negative) for the shipped +8% version.
