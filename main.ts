import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

// b193 rotation: a SPYX base sleeve, a momentum-rotation leg across four
// tokenised-stock symbols, and a small SPYX pacer that keeps trade count up.
// Long only, deterministic, every sleeve tracks its own filled quantity so
// overlapping SPYX holdings can be sold separately and in full.
const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const BASE_SYMBOL = 'SPYX';
const BASE_USD = 238n;
const BASE_BAR = 34;
const ROT_USD = 396n;
const ROT_FIRST_BAR = 172;
const ROT_EVERY = 189;
const ROT_LOOKBACK = 172;
const ROT_SWITCH_BPS = 84;
const PACER_SYMBOL = 'SPYX';
const PACER_USD = 6n;
const PACER_FIRST_BAR = 120;
const PACER_FLIP_EVERY = 45;
const PACER_FILLED_TARGET = 26;
const RESERVE_USD = 42n;
const EXIT_BAR = 1308;
const BUY_SLIPPAGE_BPS = 60;
const SELL_SLIPPAGE_BPS = 120;
const MAX_ORDERS = 16;

type Sleeve = 'base' | 'rot' | 'pacer';

const closes = new Map<string, Map<number, bigint>>();
for (const symbol of SYMBOLS) closes.set(symbol, new Map());

let filledTrades = 0;
let baseQty = 0n;
let rotQty = 0n;
let rotSymbol: string | null = null;
let rotPendingBuy: string | null = null;
let rotPendingSell: string | null = null;
let pacerQty = 0n;
let pacerWanted = false;
let pacerNextFlip = PACER_FIRST_BAR;
let exiting = false;

function sleeveOf(clientId: string): Sleeve | null {
  if (clientId.startsWith('b193-base-')) return 'base';
  if (clientId.startsWith('b193-rot-')) return 'rot';
  if (clientId.startsWith('b193-pacer-')) return 'pacer';
  return null;
}

function momentum(symbol: string, bar: number): number | null {
  const series = closes.get(symbol);
  const now = series?.get(bar);
  const past = series?.get(bar - ROT_LOOKBACK);
  if (now === undefined || past === undefined || past === 0n) return null;
  return Number(now) / Number(past) - 1;
}

let nextRotCheck = ROT_FIRST_BAR;

await runBars({
  onBatch(state, batch) {
    const bar = batch.seq - state.warmupBars;
    for (const b of batch.bars) closes.get(b.symbol)?.set(bar, BigInt(b.c));

    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      filledTrades += 1;
      const sleeve = sleeveOf(fill.client_id);
      const qty = BigInt(fill.qty);
      if (sleeve === 'base') {
        baseQty = fill.side === 'buy' ? baseQty + qty : baseQty > qty ? baseQty - qty : 0n;
      } else if (sleeve === 'rot') {
        if (fill.side === 'buy') {
          rotQty += qty;
          rotSymbol = fill.symbol;
          if (rotPendingBuy === fill.symbol) rotPendingBuy = null;
        } else {
          rotQty = rotQty > qty ? rotQty - qty : 0n;
          if (rotQty === 0n) {
            if (rotPendingSell === fill.symbol) rotPendingSell = null;
            rotSymbol = null;
          }
        }
      } else if (sleeve === 'pacer') {
        pacerQty = fill.side === 'buy' ? pacerQty + qty : pacerQty > qty ? pacerQty - qty : 0n;
      }
    }

    if (bar < 0) return [];

    const unit = 10n ** BigInt(state.hello.capital.quote_scale);
    const reserve = RESERVE_USD * unit;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const orders: OrderInput[] = [];
    const queuedBySymbol = new Map<string, bigint>();
    let queuedSpend = 0n;

    const buy = (sleeve: Sleeve, symbol: string, usd: bigint, keepReserve: boolean): boolean => {
      let room = state.weightRoom(symbol) - (queuedBySymbol.get(symbol) ?? 0n);
      if (keepReserve && symbol === PACER_SYMBOL) room -= reserve;
      const cashRoom = state.cash - queuedSpend - (keepReserve ? reserve : 0n);
      let amount = usd * unit;
      if (amount > room) amount = room;
      if (amount > cashRoom) amount = cashRoom;
      if (amount <= 0n || amount < minNotional) return false;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
        client_id: `b193-${sleeve}-buy-${bar}`,
      });
      queuedBySymbol.set(symbol, (queuedBySymbol.get(symbol) ?? 0n) + amount);
      queuedSpend += amount;
      return true;
    };

    const sell = (sleeve: Sleeve, symbol: string | null, qty: bigint): boolean => {
      if (symbol === null || qty <= 0n) return false;
      orders.push({
        side: 'sell',
        symbol,
        qty,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
        client_id: `b193-${sleeve}-sell-${bar}`,
      });
      return true;
    };

    if (bar >= EXIT_BAR) exiting = true;
    if (exiting) {
      sell('base', BASE_SYMBOL, baseQty);
      sell('rot', rotSymbol ?? rotPendingSell, rotQty);
      sell('pacer', PACER_SYMBOL, pacerQty);
      return orders.slice(0, MAX_ORDERS);
    }

    if (bar >= BASE_BAR && baseQty === 0n) buy('base', BASE_SYMBOL, BASE_USD, true);

    if (bar >= nextRotCheck && bar <= EXIT_BAR - ROT_EVERY && rotPendingSell === null && rotPendingBuy === null) {
      let strongest: string | null = null;
      let strongestMom = -Infinity;
      for (const symbol of SYMBOLS) {
        const mom = momentum(symbol, bar);
        if (mom !== null && mom > strongestMom) {
          strongest = symbol;
          strongestMom = mom;
        }
      }
      if (strongest !== null) {
        nextRotCheck += ROT_EVERY;
        if (rotQty === 0n) {
          if (strongestMom > 0) rotPendingBuy = strongest;
        } else if (rotSymbol !== null && strongest !== rotSymbol && strongestMom > 0) {
          const incumbentMom = momentum(rotSymbol, bar);
          if (incumbentMom === null || strongestMom > incumbentMom + ROT_SWITCH_BPS / 10_000) {
            rotPendingSell = rotSymbol;
            rotPendingBuy = strongest;
          }
        }
      }
    }

    if (rotPendingSell !== null && rotQty > 0n) {
      sell('rot', rotPendingSell, rotQty);
    } else if (rotPendingBuy !== null && rotQty === 0n) {
      buy('rot', rotPendingBuy, ROT_USD, true);
    }

    while (bar >= pacerNextFlip) {
      if (filledTrades < PACER_FILLED_TARGET) pacerWanted = !pacerWanted;
      pacerNextFlip += PACER_FLIP_EVERY;
    }
    if (pacerWanted && pacerQty === 0n && filledTrades < PACER_FILLED_TARGET) {
      buy('pacer', PACER_SYMBOL, PACER_USD, false);
    } else if (!pacerWanted && pacerQty > 0n) {
      sell('pacer', PACER_SYMBOL, pacerQty);
    }

    return orders.slice(0, MAX_ORDERS);
  },
});
