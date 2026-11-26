// Steady Scalper — a Sharpe-first paper bot for the pump.fun Sharpe Sprint.
//
// Idea: the rank is the HOURLY Sharpe ratio over a short final window, so the bot
// optimises for small, steady, repeatable wins and hard-capped losses instead of
// chasing moonshots. It cycles the 5 open-position slots fast: one small buy per
// fresh coin that passes an early-momentum + anti-rug screen, then a partial exit
// (bank half at +8%), a take-profit on the rest (+18%), a tight stop-loss (-8%),
// and a hard time exit so no stale bag ever rides an hourly mark down. The screen
// only buys inside a +1.5%..+30% momentum band vs the launch price, near the
// recent peak, with no creator dump and no creator concentration — buying the top
// of a flash pump is what used to produce the -80% round trips. Every round trip
// is at least 0.01 SOL so it counts toward the 20-coin guardrail.
//
// Deterministic: no clock, no Math.random, no environment reads. All decisions
// come from the hello message and the batch stream the harness delivers.

import { LAMPORTS_PER_SOL, runBot, type BotState, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

// ---- tunable knobs (swept over 18 grade-local variants; this set is the measured best) ----
const STAKE_LAMPORTS = (LAMPORTS_PER_SOL * 5n) / 100n; // 0.05 SOL per buy
const MIN_BUY_LAMPORTS = (LAMPORTS_PER_SOL * 1n) / 100n; // 0.01 SOL: round-trip floor
const PARTIAL_BPS = 800; // +8%: bank half the position early (most coins never reach +25%)
const TAKE_PROFIT_BPS = 1800; // +18% on cost -> sell the rest
const STOP_LOSS_BPS = -800; // -8% on cost -> sell all
const MAX_HOLD_SLOTS = 1200; // ~8 minutes: stale positions get flattened by us, not the clock
const FRESH_MIN_SLOTS = 0; // buy at the first batch where the screen passes: in a flash
// pump the whole cycle takes ~40 slots, so waiting 30 slots means buying the top
const FRESH_SLOTS = 3600; // decide any time in the first ~24 minutes of a coin's life
const MIN_TRADES = 6; // early activity needed before we trust a coin
const MIN_REAL_SOL = (LAMPORTS_PER_SOL * 35n) / 100n; // 0.35 SOL of real reserve
const MIN_MOMENTUM_BPS = 150; // mark price at least +1.5% above launch price
const MAX_MOMENTUM_BPS = 3000; // ...but no more than +30%: above that the first leg is
// already over and we would be buying the top of a flash pump
const BUY_SLIPPAGE_BPS = 300; // 3% on entries: in a flash pump the price moves
// far more than 3% in the 2-slot fill latency, so the order FAILS instead of
// filling at the top. Slow, grindy coins still fill at ~the decision price.
const SELL_SLIPPAGE_BPS = 10000; // exits must execute: wide open

interface CoinTrack {
  createdSlot: number;
  creator: string;
  firstPriceNum: bigint; // virtual quote reserves at first sight
  firstPriceDen: bigint; // virtual token reserves at first sight
  peakNum: bigint; // highest mark price seen since first sight (numerator)
  peakDen: bigint; // highest mark price seen since first sight (denominator)
  trades: number;
  buySol: bigint;
  sellSol: bigint;
  creatorBuySol: bigint; // SOL the creator themselves bought (a big creator bag = rug risk)
  creatorSold: boolean;
  decided: boolean; // bought once, or rejected for good
  boughtSlot: number; // slot of our fill decision, -1 when never bought
  halfTaken: boolean; // the +10% partial exit already fired for this round trip
}

const tracks = new Map<string, CoinTrack>();
let buysSent = 0;
let sellsSent = 0;

/** Mark price of a curve as a (numerator, denominator) pair: SOL per token. */
function markPrice(state: BotState, mint: string): [bigint, bigint] | null {
  const c = state.curves.get(mint);
  if (c === undefined || c.complete) return null;
  if (c.virtual_token_reserves <= 0n || c.virtual_quote_reserves <= 0n) return null;
  return [c.virtual_quote_reserves, c.virtual_token_reserves];
}

/** Unrealised return of a holding in basis points, from mark price vs cost. */
function unrealisedBps(state: BotState, mint: string, tokens: bigint, cost: bigint): number | null {
  const price = markPrice(state, mint);
  if (price === null || cost <= 0n) return null;
  const value = (tokens * price[0]) / price[1];
  return Number(((value - cost) * 10000n) / cost);
}

await runBot({
  onHello(state) {
    console.error(`steady-scalper hello: capital=${state.hello.capital.lamports} lamports, maxPositions=${state.hello.caps.max_open_positions}, latency=${state.hello.latency_slots} slots`);
  },

  onBatch(state, batch) {
    const orders: (BuyInput | SellInput)[] = [];
    const caps = state.hello.caps;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();

    // Fold this batch's events into the per-coin tracks first.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!tracks.has(e.mint)) {
          tracks.set(e.mint, {
            createdSlot: e.slot,
            creator: e.creator,
            firstPriceNum: BigInt(e.virtual_sol_reserves),
            firstPriceDen: BigInt(e.virtual_token_reserves),
            peakNum: BigInt(e.virtual_sol_reserves),
            peakDen: BigInt(e.virtual_token_reserves),
            trades: 0,
            buySol: 0n,
            sellSol: 0n,
            creatorBuySol: 0n,
            creatorSold: false,
            decided: false,
            boughtSlot: -1,
            halfTaken: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        const t = tracks.get(e.mint);
        if (t === undefined) continue;
        t.trades += 1;
        const sol = BigInt(e.sol_amount);
        if (e.is_buy) {
          t.buySol += sol;
          if (e.user === t.creator) t.creatorBuySol += sol;
        } else {
          t.sellSol += sol;
          if (e.user === t.creator) t.creatorSold = true;
        }
      } else {
        // CompleteEvent: the curve is done; drop the track so we never touch it again.
        const t = tracks.get(e.mint);
        if (t !== undefined) t.decided = true;
      }
    }

    // ---- exits first: free slots before we spend them on entries ----
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    for (const [mint, holding] of state.positions) {
      if (pendingSell.has(mint)) continue;
      if (orders.length >= caps.max_orders_per_batch) break;
      const t = tracks.get(mint);
      const ret = unrealisedBps(state, mint, holding.token_amount, holding.cost_lamports);
      if (ret === null) continue;
      const heldSlots = t !== undefined && t.boughtSlot >= 0 ? state.slot - t.boughtSlot : 0;
      if (ret >= TAKE_PROFIT_BPS || ret <= STOP_LOSS_BPS || heldSlots >= MAX_HOLD_SLOTS) {
        // Full exit: the runner finished, the loser hit its cap, or time ran out.
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        sellsSent += 1;
      } else if (ret >= PARTIAL_BPS && t !== undefined && !t.halfTaken) {
        // Bank half at +10%: a small locked-in win beats a round trip back to the stop.
        const half = holding.token_amount / 2n;
        if (half > 0n) {
          t.halfTaken = true;
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: SELL_SLIPPAGE_BPS });
          sellsSent += 1;
        }
      }
    }

    // ---- entries: one small buy per fresh coin that passes the screen ----
    for (const e of batch.events) {
      if (e.event !== 'CreateEvent' && e.event !== 'TradeEvent') continue;
      if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
      const mint = e.mint;
      const t = tracks.get(mint);
      if (t === undefined || t.decided) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) {
        t.decided = true;
        continue;
      }
      // Freshness: only coins decided shortly after launch, never in the first seconds.
      const age = state.slot - t.createdSlot;
      if (age < FRESH_MIN_SLOTS || age > FRESH_SLOTS) {
        if (age > FRESH_SLOTS) t.decided = true;
        continue;
      }
      // Screen: enough early trades, real liquidity, strong net buying, no creator
      // dump, and the mark price inside the +1.5%..+30% band vs the launch price
      // (real momentum, not a dead-cat bounce off the launch print).
      if (t.trades < MIN_TRADES) continue;
      if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
      if (t.creatorSold) {
        t.decided = true;
        continue;
      }
      // Creator concentration: if the creator is more than 20% of all buying,
      // they hold a bag big enough to crater the curve in one dump. Skip.
      if (t.buySol > 0n && t.creatorBuySol * 5n > t.buySol) continue;
      if (t.buySol * 4n < t.sellSol * 7n) continue;
      const price = markPrice(state, mint);
      if (price === null) continue;
      // Track the peak: a coin that pumped +50% and retraced to +2% looks
      // identical to a steady +2% grinder on launch-price momentum alone, but
      // it is a falling knife. Only buy within 20% of the recent peak.
      if (price[0] * t.peakDen > t.peakNum * price[1]) {
        t.peakNum = price[0];
        t.peakDen = price[1];
      }
      // price now >= launch price * 1.015: cross-multiplied, no floats.
      if (price[0] * t.firstPriceDen * 10000n < t.firstPriceNum * price[1] * (10000n + BigInt(MIN_MOMENTUM_BPS))) continue;
      // Momentum ceiling: above +30% vs launch the first leg is already over.
      if (price[0] * t.firstPriceDen * 10000n > t.firstPriceNum * price[1] * (10000n + BigInt(MAX_MOMENTUM_BPS))) continue;
      // No falling knives: current price must be at least 80% of the peak.
      if (price[0] * t.peakDen * 5n < t.peakNum * price[1] * 4n) continue;
      // Size: min(stake, per-mint cap); skip when the cap is below the round-trip floor.
      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_BUY_LAMPORTS) continue;
      const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
      if (free < amount + tx) continue;
      t.decided = true;
      t.boughtSlot = state.slot;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      buysSent += 1;
      free -= amount + tx;
      slots -= 1;
    }

    return orders;
  },

  onDone(state) {
    console.error(
      `steady-scalper done: batches=${state.seq} buys=${buysSent} sells=${sellsSent} cash=${state.cash} positions=${state.positions.size}`,
    );
  },
});
