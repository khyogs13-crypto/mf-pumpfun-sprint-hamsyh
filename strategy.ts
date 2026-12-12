// Sharpest Sprint: a selective momentum-and-flow paper trader for pump.fun
// bonding curves, plus a cheap quota filler.
//
// On a bonding curve the only public signal is the tape itself, and most coins
// die. Chasing every green print loses to fees (~1.25% a side) and to dumps
// that arrive two slots after the decision. The trades that survived local
// replay on the dev window shared a shape: a deep real SOL reserve (20-65 SOL,
// liquid enough to exit, not yet graduating), a busy tape (40+ trades and 20+
// distinct buyers in the last 120 slots), buys dominating sells, and a firm
// but not vertical rise (+8% to +25%). So core entries demand all of that,
// size up to 0.8 SOL under the 1%-of-reserve cap, and leave fast: take-profit,
// trailing stop, hard stop, flow reversal, or a time stop.
//
// Guardrail: the competition wants round trips of at least 0.01 SOL on at
// least 20 coins, and core signals are rare in six hours. A separate quota
// filler therefore takes small 0.02 SOL trades on liquid, active coins until
// 28 distinct coins are covered, exiting on a small gain, a small loss, or a
// short hold. In replay those fillers cost almost nothing, which beats
// loosening the core filter and bleeding on mediocre momentum.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const FEE_RATE = 0.0125; // protocol + creator fallback, per side

interface TapePrint {
  slot: number;
  price: number; // lamports per raw token, post-trade
  buySol: number;
  sellSol: number;
  user: string;
}

interface CoinTrack {
  prints: TapePrint[];
  lastTradeSlot: number;
  entries: number;
  lastExitSlot: number;
  banned: boolean;
}

interface PositionMeta {
  decidedSlot: number;
  peakPnl: number;
  quota: boolean;
}

const CORE = {
  windowSlots: 120,
  minReserveSol: 20,
  maxReserveSol: 65,
  minTrades: 40,
  minBuyers: 20,
  minBuyShare: 0.75,
  minMomentum: 0.08,
  maxMomentum: 0.25,
  minBuySol: 5,
  minAgeSlots: 20,
  maxSizeSol: 0.8,
  takeProfit: 0.35,
  trailArm: 0.15,
  trailGap: 0.08,
  stopLoss: -0.08,
  timeStopSlots: 1200,
  hardHoldSlots: 3600,
};

const QUOTA = {
  targetDistinct: 28,
  sizeSol: 0.02,
  minReserveSol: 3,
  minTrades: 4,
  minBuyers: 3,
  minBuyShare: 0.45,
  minMomentum: -0.05,
  takeProfit: 0.06,
  stopLoss: -0.06,
  holdSlots: 600,
};

export class SprintStrategy {
  private tracks = new Map<string, CoinTrack>();
  private metas = new Map<string, PositionMeta>();
  private completedMints = new Set<string>();
  private firstSlot = -1;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.firstSlot < 0) this.firstSlot = batch.slot;
    this.ingest(batch);
    this.syncMetas(state, batch);
    const orders: OrderInput[] = [];
    const selling = this.planExits(state, batch, orders);
    this.planEntries(state, batch, orders, selling);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }

  // ---- tape bookkeeping -------------------------------------------------

  private track(mint: string): CoinTrack {
    let t = this.tracks.get(mint);
    if (!t) {
      t = { prints: [], lastTradeSlot: -1, entries: 0, lastExitSlot: -1_000_000, banned: false };
      this.tracks.set(mint, t);
    }
    return t;
  }

  private ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const vt = Number(e.virtual_token_reserves);
      if (vt <= 0) continue;
      const price = Number(e.virtual_quote_reserves) / vt;
      const sol = Number(e.quote_amount) / SOL;
      const t = this.track(e.mint);
      t.prints.push({
        slot: e.slot,
        price,
        buySol: e.is_buy ? sol : 0,
        sellSol: e.is_buy ? 0 : sol,
        user: e.user,
      });
      t.lastTradeSlot = e.slot;
      // Keep a bounded tape: enough for the widest window we query.
      while (t.prints.length > 600) t.prints.shift();
      const cutoff = e.slot - 4000;
      while (t.prints.length > 0 && t.prints[0].slot < cutoff) t.prints.shift();
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.side !== 'sell') continue;
      this.completedMints.add(f.mint);
      const t = this.track(f.mint);
      t.lastExitSlot = batch.slot;
      // A core exit that never got going bans the coin: dead momentum rarely
      // revives inside six hours. Quota exits do not ban.
      const meta = this.metas.get(f.mint);
      if (meta && !meta.quota && meta.peakPnl < 0.02) t.banned = true;
      this.metas.delete(f.mint);
    }
  }

  private syncMetas(state: BotState, batch: Batch): void {
    for (const mint of state.positions.keys()) {
      if (!this.metas.has(mint)) {
        this.metas.set(mint, { decidedSlot: batch.slot, peakPnl: 0, quota: false });
      }
    }
    for (const mint of [...this.metas.keys()]) {
      if (!state.positions.has(mint) && !this.hasPendingBuy(state, mint)) {
        this.metas.delete(mint);
      }
    }
  }

  private hasPending(state: BotState, mint: string, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === side && p.order.mint === mint) return true;
    }
    return false;
  }

  private hasPendingBuy(state: BotState, mint: string): boolean {
    return this.hasPending(state, mint, 'buy');
  }

  // ---- valuation ---------------------------------------------------------

  /** Estimated net lamports from selling the whole position into the curve now. */
  private netProceeds(state: BotState, mint: string): number | null {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || curve.complete) return null;
    const tokens = Number(pos.token_amount);
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves);
    if (tokens <= 0 || vt <= 0 || vq <= 0) return null;
    // Constant-product sell: gross = vq - k / (vt + tokens).
    const gross = vq - (vq * vt) / (vt + tokens);
    return gross * (1 - FEE_RATE);
  }

  private pnlOf(state: BotState, mint: string): number | null {
    const pos = state.positions.get(mint);
    const net = this.netProceeds(state, mint);
    if (!pos || net === null) return null;
    const cost = Number(pos.cost_lamports);
    if (cost <= 0) return null;
    return net / cost - 1;
  }

  private flow(mint: string, slot: number, window: number) {
    const t = this.tracks.get(mint);
    let trades = 0;
    let buySol = 0;
    let sellSol = 0;
    const buyers = new Set<string>();
    let refPrice: number | null = null;
    let lastPrice: number | null = null;
    if (t) {
      for (const p of t.prints) {
        if (p.slot <= slot - window) {
          refPrice = p.price;
          continue;
        }
        trades += 1;
        buySol += p.buySol;
        sellSol += p.sellSol;
        if (p.buySol > 0) buyers.add(p.user);
        lastPrice = p.price;
      }
      if (refPrice === null && t.prints.length > 0) refPrice = t.prints[0].price;
    }
    const total = buySol + sellSol;
    return {
      trades,
      buySol,
      sellSol,
      buyers: buyers.size,
      buyShare: total > 0 ? buySol / total : 0,
      momentum: refPrice && lastPrice ? lastPrice / refPrice - 1 : 0,
    };
  }

  // ---- exits --------------------------------------------------------------

  private planExits(state: BotState, batch: Batch, orders: OrderInput[]): Set<string> {
    const selling = new Set<string>();
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (this.hasPending(state, mint, 'sell')) continue;
      const pnl = this.pnlOf(state, mint);
      if (pnl === null) continue;
      const meta = this.metas.get(mint) ?? { decidedSlot: batch.slot, peakPnl: pnl, quota: false };
      meta.peakPnl = Math.max(meta.peakPnl, pnl);
      this.metas.set(mint, meta);
      const held = batch.slot - meta.decidedSlot;

      let exit: boolean;
      if (meta.quota) {
        exit = pnl >= QUOTA.takeProfit || pnl <= QUOTA.stopLoss || held >= QUOTA.holdSlots;
      } else {
        const f = this.flow(mint, batch.slot, 60);
        const reversal = f.sellSol > 0.5 && f.buyShare < 0.3 && pnl < 0.05;
        exit =
          pnl >= CORE.takeProfit ||
          (meta.peakPnl >= CORE.trailArm && pnl <= meta.peakPnl - CORE.trailGap) ||
          pnl <= CORE.stopLoss ||
          reversal ||
          (held >= CORE.timeStopSlots && pnl < 0.08) ||
          held >= CORE.hardHoldSlots;
      }
      if (exit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 900,
        });
        selling.add(mint);
      }
    }
    return selling;
  }

  // ---- entries --------------------------------------------------------------

  private planEntries(
    state: BotState,
    batch: Batch,
    orders: OrderInput[],
    selling: Set<string>,
  ): void {
    const cap = state.hello.caps.max_open_positions;
    let committed = state.committedPositionCount() - selling.size;
    if (committed >= cap) return;

    const distinct = this.completedMints.size + state.positions.size;
    const elapsed = batch.slot - this.firstSlot;
    // Late in the window with the quota unmet, the filler bar drops further.
    const desperate = elapsed > 60000 && distinct < 24;
    const quotaNeeded = distinct < QUOTA.targetDistinct;

    interface Candidate {
      mint: string;
      core: boolean;
      score: number;
      sizeLamports: bigint;
    }
    const candidates: Candidate[] = [];
    const freeCash = state.freeCashLamports();

    for (const [mint, curve] of state.curves) {
      if (curve.complete) continue;
      if (state.positions.has(mint) || this.hasPendingBuy(state, mint)) continue;
      const t = this.tracks.get(mint);
      if (!t || t.banned || t.entries >= 2) continue;
      if (batch.slot - t.lastExitSlot < 600) continue;
      if (batch.slot - t.lastTradeSlot > 6) continue;
      if (curve.created_slot !== null && batch.slot - curve.created_slot < CORE.minAgeSlots) {
        continue;
      }
      const reserveSol = Number(curve.real_quote_reserves) / SOL;
      const f = this.flow(mint, batch.slot, CORE.windowSlots);

      const core =
        reserveSol >= CORE.minReserveSol &&
        reserveSol <= CORE.maxReserveSol &&
        f.trades >= CORE.minTrades &&
        f.buyers >= CORE.minBuyers &&
        f.buyShare >= CORE.minBuyShare &&
        f.momentum >= CORE.minMomentum &&
        f.momentum <= CORE.maxMomentum &&
        f.buySol >= CORE.minBuySol;
      const quota =
        quotaNeeded &&
        reserveSol >= (desperate ? 2 : QUOTA.minReserveSol) &&
        f.trades >= (desperate ? 2 : QUOTA.minTrades) &&
        f.buyers >= (desperate ? 2 : QUOTA.minBuyers) &&
        f.buyShare >= (desperate ? 0.35 : QUOTA.minBuyShare) &&
        f.momentum > QUOTA.minMomentum;
      if (!core && !quota) continue;

      const capLamports = state.maxBuyLamports(mint);
      const target = BigInt(Math.floor((core ? CORE.maxSizeSol : QUOTA.sizeSol) * SOL));
      let size = (capLamports * 92n) / 100n;
      if (size > target) size = target;
      if (size < (core ? 50_000_000n : 15_000_000n)) continue;
      if (size > freeCash / 2n) continue;
      const score =
        f.momentum * 2 + (f.buyShare - 0.5) + Math.min(f.trades, 40) / 200 + Math.min(reserveSol, 40) / 400;
      candidates.push({ mint, core, score, sizeLamports: size });
    }

    // Core signals first, then quota fillers; best score first inside each.
    candidates.sort(
      (a, b) =>
        Number(b.core) - Number(a.core) || b.score - a.score || (a.mint < b.mint ? -1 : 1),
    );
    let placed = 0;
    for (const c of candidates) {
      if (committed >= cap || placed >= 2) break;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: c.sizeLamports,
        max_slippage_bps: 600,
      });
      const t = this.track(c.mint);
      t.entries += 1;
      this.metas.set(c.mint, { decidedSlot: batch.slot, peakPnl: 0, quota: !c.core });
      committed += 1;
      placed += 1;
    }
  }
}
