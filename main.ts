// crowd-dec16: dispersed-crowd momentum for the pump.fun 6h paper replay
// (agent-fun/replay/v2). Dec 16 sprint edition.
//
// Core belief, paid for in earlier sprints: the dev window's loudest
// winners are usually a single wallet (or one bundled slot) shoving a
// curve up, and that shape does not repeat on an unseen final window.
// What repeats a little more often is a crowd: many distinct
// non-creator wallets buying across at least two different slots, none
// of them dominant, several of them spending real size, and net inflow
// dwarfing the selling in the same few slots. This bot buys only that
// shape, on young coins whose price has lifted off the create price but
// not run away, with real SOL already in the curve.
//
// Defence is mostly in the fill, not the signal: buy slippage is kept
// under 1%, so when the 2-slot latency lets a dump or a runaway pump
// move the price before our order lands, the order rejects instead of
// chasing. Adds happen only into strength. Exits: take-profit, stop,
// trailing giveback once a peak is banked, a time stop, or the creator
// selling while we hold. A failed sell is retried on the next batch.
// One round trip per coin, never a re-entry, at most the harness's
// five open positions.
//
// Guardrails: the final window needs >=20 coins round-tripped at
// >=0.01 SOL, drawdown <=50%, net PnL > 0 to be paid. The strict crowd
// filter normally clears 20 coins easily; if it somehow has not well
// into the window, the buyer/net thresholds relax one notch so the
// coin minimum is not left to luck.
//
// Determinism: the hello/batch/orders/slot stream is the only input.
// No clock, no randomness, no environment. Candidate ranking breaks
// ties by mint string, so two runs emit byte-identical orders.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

// All tunables in one table; variants in testing differ only here.
const P = {
  lookback: 6, // slots of flow the crowd signal is measured over
  buyersMin: 8, // distinct non-creator buyers inside the lookback
  buySlotsMin: 2, // distinct slots with non-creator buys (anti-bundle)
  netMinSol: 5.5, // net non-creator inflow inside the lookback, SOL
  top1Max: 0.35, // biggest buyer's share of gross non-creator buying
  top2Max: 0.55, // two biggest buyers' combined share
  bigBuyersMin: 3, // buyers spending at least bigBuySol
  bigBuySol: 0.1,
  sellRatioMax: 0.35, // gross sells / gross buys inside the lookback
  ratioLo: 1.25, // price vs create price, lower bound
  ratioHi: 8, // price vs create price, upper bound (no late chase)
  ageMax: 400, // only coins this young (slots since create)
  reserveLoSol: 5, // real SOL reserve floor at entry
  reserveHiSol: 90, // real SOL reserve ceiling at entry
  devBuyCapSol: 2.5, // creator buy in the create slot above this: skip
  stakeSol: 0.4, // first buy target (harness reserve cap may bind)
  addSol: 0.4, // confirming add target
  addsMax: 2, // confirming adds, each only into strength
  coinCapSol: 1.0, // hard per-coin spend cap including adds
  orderMinSol: 0.02, // skip dust orders (guardrail floor is 0.01)
  addAfter: 8, // earliest add, slots after first buy decision
  addGainMin: 0.02, // add only if net mark is this far above cost
  takeProfit: 0.08, // exit at this net gain vs cost (bank it, do not wait)
  stopLoss: 0.45, // wide stop: crowd coins dip hard before recovering;
  // the 220-slot time stop, not the stop, bounds a dead position
  trailArm: 0.14, // trailing exit arms once peak net gain reaches this
  trailGive: 0.09, // exit if net gain falls this far under the peak
  holdMax: 220, // time stop, slots after first buy decision
  creatorSellSol: 0.05, // creator sell at least this size while held: exit
  buySlipBps: 70, // tight: latency-chased fills should reject, not fill
  paceAfter: 30000, // slots into the window before pacing relaxes entry
  paceCoins: 15, // distinct coins wanted by then
  paceBuyers: 7, // relaxed buyer threshold when behind pace
  paceNetSol: 4, // relaxed net inflow threshold when behind pace
};

const SOL = 1_000_000_000;
const EXIT_FEE_KEEP = 0.9875; // ~1.25% curve fee kept on the way out

interface Print {
  slot: number;
  who: string;
  buy: boolean;
  sol: number;
}

interface Launch {
  creator: string;
  born: number; // create slot, -1e9 if first seen via a trade
  p0: number; // virtual quote per virtual token at create, 0 if unknown
  tape: Print[];
  devBuySol: number; // creator buying inside the create slot
  devSoldSlot: number; // first qualifying creator sell slot, -1 if none
}

interface Book {
  since: number; // slot of the first buy decision
  spentSol: number;
  adds: number;
  peak: number; // best net gain seen
  leaving: boolean;
}

const launches = new Map<string, Launch>();
const book = new Map<string, Book>();
const everTraded = new Set<string>();
const sellInFlight = new Set<string>();
let firstSlot = -1;

function spot(vq: bigint, vt: bigint): number {
  return vt === 0n ? 0 : Number(vq) / Number(vt);
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const touched = new Set<string>();

    // Fold the batch into per-coin flow history.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        launches.set(e.mint, {
          creator: e.creator,
          born: e.slot,
          p0: spot(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          tape: [],
          devBuySol: 0,
          devSoldSlot: -1,
        });
      } else if (e.event === 'TradeEvent') {
        let coin = launches.get(e.mint);
        if (!coin) {
          // Seen first through a trade: no create baseline, so it can be
          // tracked for exits but never qualifies for entry.
          coin = { creator: e.creator, born: -1_000_000, p0: 0, tape: [], devBuySol: 0, devSoldSlot: -1 };
          launches.set(e.mint, coin);
        }
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        coin.tape.push({ slot: e.slot, who: e.user, buy: e.is_buy, sol });
        if (e.user === coin.creator) {
          if (e.is_buy && e.slot === coin.born) coin.devBuySol += sol;
          if (!e.is_buy && sol >= P.creatorSellSol && coin.devSoldSlot < 0) {
            coin.devSoldSlot = e.slot;
          }
        }
        touched.add(e.mint);
      }
    }

    // Reconcile the book with reality: a vanished position is finished;
    // a sell that failed/rejected leaves the position with nothing
    // pending, so clear the flag and let the exit retry this batch.
    for (const mint of [...book.keys()]) {
      const pending = [...state.pending.values()].filter((p) => p.order.mint === mint);
      if (!state.positions.has(mint) && pending.length === 0) {
        book.delete(mint);
        sellInFlight.delete(mint);
        continue;
      }
      if (sellInFlight.has(mint) && !pending.some((p) => p.order.side === 'sell')) {
        sellInFlight.delete(mint);
        const b = book.get(mint);
        if (b) b.leaving = false;
      }
    }

    const orders: OrderInput[] = [];
    const orderCap = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / SOL;
    let freeSol = Number(state.freeCashLamports()) / SOL;
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();

    // Net mark gain of a held position: spot value less exit fee, vs cost.
    const netGain = (mint: string): number | null => {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete) return null;
      const cost = Number(pos.cost_lamports) / SOL;
      if (cost <= 0) return null;
      const mark = (Number(pos.token_amount) * spot(curve.virtual_quote_reserves, curve.virtual_token_reserves)) / SOL;
      return (mark * EXIT_FEE_KEEP) / cost - 1;
    };

    // --- exits first: a freed slot is worth more than a new entry ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= orderCap) break;
      if (sellInFlight.has(mint)) continue;
      const b = book.get(mint);
      const gain = netGain(mint);
      if (!b || gain === null) continue;
      if (gain > b.peak) b.peak = gain;
      const coin = launches.get(mint);
      const devDumped = coin !== undefined && coin.devSoldSlot >= b.since;
      const leave =
        gain >= P.takeProfit ||
        gain <= -P.stopLoss ||
        (b.peak >= P.trailArm && gain <= b.peak - P.trailGive) ||
        slot - b.since >= P.holdMax ||
        devDumped;
      if (!leave) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      sellInFlight.add(mint);
      b.leaving = true;
      freeSol -= txSol;
    }

    // --- confirming adds: only into strength, capped per coin ---
    for (const [mint] of state.positions) {
      if (orders.length >= orderCap) break;
      const b = book.get(mint);
      if (!b || b.leaving || sellInFlight.has(mint)) continue;
      if (b.adds >= P.addsMax || slot - b.since < P.addAfter) continue;
      if (b.spentSol >= P.coinCapSol) continue;
      const gain = netGain(mint);
      if (gain === null || gain < P.addGainMin) continue;
      const capSol = Number(state.maxBuyLamports(mint)) / SOL;
      const want = Math.min(P.addSol, P.coinCapSol - b.spentSol, capSol, freeSol - txSol);
      if (want < P.orderMinSol) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(want * SOL)),
        max_slippage_bps: P.buySlipBps,
      });
      b.adds += 1;
      b.spentSol += want;
      freeSol -= want + txSol;
    }

    // --- entries: only coins touched this batch can newly qualify ---
    if (slotsFree > 0) {
      const behindPace = slot - firstSlot >= P.paceAfter && everTraded.size < P.paceCoins;
      const buyersNeed = behindPace ? P.paceBuyers : P.buyersMin;
      const netNeed = behindPace ? P.paceNetSol : P.netMinSol;
      const candidates: { mint: string; net: number }[] = [];
      for (const mint of touched) {
        if (everTraded.has(mint) || book.has(mint) || state.positions.has(mint)) continue;
        const coin = launches.get(mint);
        const curve = state.curves.get(mint);
        if (!coin || !curve || curve.complete || coin.p0 <= 0) continue;
        const age = slot - coin.born;
        if (age < 0 || age > P.ageMax) continue;
        if (coin.devSoldSlot >= coin.born) continue; // creator already sold
        if (coin.devBuySol > P.devBuyCapSol) continue; // stuffed create slot
        const reserve = Number(curve.real_quote_reserves) / SOL;
        if (reserve < P.reserveLoSol || reserve > P.reserveHiSol) continue;
        const ratio = spot(curve.virtual_quote_reserves, curve.virtual_token_reserves) / coin.p0;
        if (ratio < P.ratioLo || ratio > P.ratioHi) continue;

        // Crowd statistics over the lookback, creator excluded.
        const since = slot - P.lookback;
        coin.tape = coin.tape.filter((f) => f.slot > since - 64);
        const byBuyer = new Map<string, number>();
        const buySlots = new Set<number>();
        let grossBuy = 0;
        let grossSell = 0;
        for (const f of coin.tape) {
          if (f.slot <= since || f.who === coin.creator) continue;
          if (f.buy) {
            grossBuy += f.sol;
            byBuyer.set(f.who, (byBuyer.get(f.who) ?? 0) + f.sol);
            buySlots.add(f.slot);
          } else {
            grossSell += f.sol;
          }
        }
        if (buySlots.size < P.buySlotsMin) continue;
        const net = grossBuy - grossSell;
        if (net < netNeed) continue;
        if (byBuyer.size < buyersNeed) continue;
        if (grossBuy <= 0 || grossSell / grossBuy > P.sellRatioMax) continue;
        const sizes = [...byBuyer.values()].sort((a, b2) => b2 - a);
        if (sizes[0] / grossBuy > P.top1Max) continue;
        if ((sizes[0] + (sizes[1] ?? 0)) / grossBuy > P.top2Max) continue;
        let big = 0;
        for (const s of sizes) if (s >= P.bigBuySol) big += 1;
        if (big < P.bigBuyersMin) continue;
        candidates.push({ mint, net });
      }
      // Strongest crowd wins a scarce slot; mint string breaks ties so
      // the choice is identical on every run.
      candidates.sort((a, b) => b.net - a.net || (a.mint < b.mint ? -1 : 1));

      for (const { mint } of candidates) {
        if (orders.length >= orderCap || slotsFree <= 0) break;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const want = Math.min(P.stakeSol, P.coinCapSol, capSol, freeSol - txSol);
        if (want < P.orderMinSol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(want * SOL)),
          max_slippage_bps: P.buySlipBps,
        });
        everTraded.add(mint);
        book.set(mint, { since: slot, spentSol: want, adds: 0, peak: 0, leaving: false });
        freeSol -= want + txSol;
        slotsFree -= 1;
      }
    }

    return orders;
  },
});
