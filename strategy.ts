// Batch-8 launch scalper for the agent-fun pump.fun replay (agent-fun/replay/v2).
//
// The window after a launch is where the money is: a fresh bonding curve
// either finds real buyers in its first slots or dies quietly. This bot
// only bets when the launch smells organic — the creator risked some of
// their own SOL, a handful of different wallets (not one cluster) bought
// in early, the creator has not dumped, and the curve already holds real
// SOL. Each bet is 0.2 SOL, exits are quick (+15% take-profit, -20% stop,
// 50-slot cap), and a creator sale while holding ends the trade at once.
//
// Pure function of the harness batches: no clock, no randomness, no I/O.
// Iteration follows insertion order only, so the same data always yields
// the same orders.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since the CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot (SOL): window. */
  minDevBuySol: number;
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry, at most. */
  maxBuyers: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  takeProfitBps: number;
  /** Exit when the position is worth this much under its cost (bps). */
  stopLossBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHoldSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Skip a coin whose creator sold before entry. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 2,
  stakeSol: 0.2,
  minBuySol: 0.005,
  minRealSol: 1.0,
  maxRealSol: 30,
  minDevBuySol: 0.1,
  maxDevBuySol: 2.5,
  maxBuyers: 10,
  minBuyers: 1,
  maxSellRatioBps: 10_000,
  takeProfitBps: 1500,
  stopLossBps: 2000,
  // Trailing stop stays off: arming it at +100000% means it never fires.
  // On the dev window it gave back more than it banked, so exits are
  // take-profit / stop-loss / time limit / creator dump only.
  trailArmBps: 100_000,
  trailBps: 100_000,
  maxHoldSlots: 50,
  exitOnDevSell: true,
  skipDevSold: true,
  buySlippageBps: 10_000,
};

const LAMPORTS = 1_000_000_000n;
/** Curve fees on a sell: protocol 95 bps + creator 30 bps. */
const SELL_FEE_BPS = 125n;

interface Launch {
  createSlot: number;
  creator: Pubkey;
  devBuy: bigint;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  devSold: boolean;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
}

interface OpenTrade {
  openedSlot: number;
  /** Tx fees paid on this position's orders so far. */
  txPaid: bigint;
  /** Best sell value seen (lamports, after curve fees, before tx fee). */
  best: bigint;
}

const sol = (x: number): bigint => BigInt(Math.round(x * 1e9));

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function saleValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * SELL_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const launches = new Map<Pubkey, Launch>();
  const open = new Map<Pubkey, OpenTrade>();
  const exiting = new Set<Pubkey>();

  const bet = sol(p.stakeSol);
  const minTicket = sol(p.minBuySol);
  const minReal = sol(p.minRealSol);
  const maxReal = sol(p.maxRealSol);
  const minDevBuy = sol(p.minDevBuySol);
  const maxDevBuy = sol(p.maxDevBuySol);

  function hasOpenOrder(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const po of state.pending.values()) {
      if (po.order.mint === mint && po.order.side === side) return true;
    }
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      // Fold this batch's events into the per-coin tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          launches.set(e.mint, {
            createSlot: e.slot,
            creator: e.creator,
            devBuy: 0n,
            buyers: new Set(),
            bought: 0n,
            soldByOthers: 0n,
            devSold: false,
            done: false,
          });
        } else if (e.event === 'TradeEvent') {
          const coin = launches.get(e.mint);
          if (coin === undefined) continue;
          const amount = BigInt(e.sol_amount);
          const isDev = e.user === coin.creator;
          if (e.is_buy) {
            coin.bought += amount;
            if (isDev && e.slot === coin.createSlot) coin.devBuy += amount;
            else if (!isDev) coin.buyers.add(e.user);
          } else if (isDev) {
            coin.devSold = true;
          } else {
            coin.soldByOthers += amount;
          }
        } else {
          const coin = launches.get(e.mint);
          if (coin !== undefined) coin.done = true;
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const fee = state.txFeeLamports();
      const quotes = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        quotes.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Track fills: a filled buy opens a position record, a harness close
      // (client_id starting with '_') drops it.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          exiting.delete(f.mint);
          continue;
        }
        const rec = open.get(f.mint);
        if (f.status !== 'rejected' && rec !== undefined) rec.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && rec === undefined) {
          open.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
        }
      }
      for (const mint of [...exiting]) if (!hasOpenOrder(state, mint, 'sell')) exiting.delete(mint);
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !exiting.has(mint) && !hasOpenOrder(state, mint, 'buy')) open.delete(mint);
      }

      // Exits first: take profit, stop loss, time limit, creator dump.
      for (const [mint, holding] of state.positions) {
        if (orders.length >= cap) break;
        if (exiting.has(mint)) continue;
        const coin = launches.get(mint);
        let rec = open.get(mint);
        if (rec === undefined) {
          rec = { openedSlot: state.slot, txPaid: fee, best: 0n };
          open.set(mint, rec);
        }
        let mark = quotes.get(mint);
        if (mark === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          mark = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const worth = saleValue(holding.token_amount, mark.vq, mark.vt) - fee;
        const costBase = holding.cost_lamports + rec.txPaid;
        if (worth > rec.best) rec.best = worth;
        let leave = false;
        if (costBase > 0n) {
          if (worth * BPS >= costBase * (BPS + BigInt(p.takeProfitBps))) leave = true;
          if (worth * BPS <= costBase * (BPS - BigInt(p.stopLossBps))) leave = true;
          // Trailing stop: once the position has run up trailArmBps, bank
          // the move when it gives back trailBps from its best value.
          if (rec.best * BPS >= costBase * (BPS + BigInt(p.trailArmBps)) && worth * BPS <= rec.best * (BPS - BigInt(p.trailBps))) leave = true;
        }
        if (state.slot - rec.openedSlot >= p.maxHoldSlots) leave = true;
        if (coin !== undefined && p.exitOnDevSell && coin.devSold) leave = true;
        if (!leave) continue;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        exiting.add(mint);
        if (coin !== undefined) coin.done = true;
      }

      // Entries: young coins that pass the organic-launch filter.
      let cash = state.freeCashLamports() - fee * BigInt(orders.length);
      let used = state.committedPositionCount();
      for (const [mint, coin] of launches) {
        if (orders.length >= cap) break;
        if (coin.done) continue;
        const age = state.slot - coin.createSlot;
        if (age > p.maxAge) {
          coin.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (used >= state.hello.caps.max_open_positions) continue;
        if (hasOpenOrder(state, mint, 'buy')) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (coin.devSold && p.skipDevSold) {
          coin.done = true;
          continue;
        }
        const rq = curve.real_quote_reserves;
        if (rq < minReal || rq > maxReal) continue;
        if (coin.devBuy < minDevBuy || coin.devBuy > maxDevBuy) continue;
        if (coin.buyers.size < p.minBuyers || coin.buyers.size > p.maxBuyers) continue;
        if (coin.bought > 0n && (coin.soldByOthers * BPS) / coin.bought > BigInt(p.maxSellRatioBps)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const size = bet < maxBuy ? bet : maxBuy;
        if (size < minTicket) continue;
        if (cash < size + fee) continue;
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: p.buySlippageBps });
        cash -= size + fee;
        used += 1;
      }
      return orders;
    },
  };
}
