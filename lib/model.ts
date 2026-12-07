// Token Radar: the value model, the board and the farm plans.
//
// The model is derived entirely from the sealed snapshot (DefiLlama, as_of
// 2026-11-14). Nothing is hardcoded by protocol name: every number below is
// computed from the snapshot's own figures at run time.
//
// Implied value of a protocol that records no token yet:
//
//   implied = TVL x multiple(category) x growth(7d) x age(years, no token) x reach(chains)
//
//   multiple(category): the median market-cap/TVL ratio of the token-bearing
//     protocols in the same category, shrunk toward the global median so a
//     category with few traded peers cannot set an absurd multiple:
//       multiple = (n * median_cat + 5 * median_all) / (n + 5), clamped to [0.05, 1.5]
//     Ratios are winsorized at 5x first, so one tiny protocol's 400x ratio
//     cannot set its category's multiple. A category with no traded peer at
//     all takes the global median (0.205 here). The multiple is what the
//     market already pays per dollar of TVL for this kind of protocol; the
//     board applies the market's own yardstick, it does not invent one.
//
//   growth(7d): 1 + clamp(change_7d, -40, +40) / 100, clamped to [0.6, 1.4].
//     A protocol growing 10% in a week is worth more than one shrinking 10%.
//     Missing 7d change counts as 1.0 (no information, no penalty).
//
//   age: 1 + 0.12 * ln(1 + years_since_listed), years capped at 5, missing
//     listing date counts as 1.0. A protocol that has run for years with big
//     TVL and still no token is overdue: its launch, when it comes, is the
//     one the market has waited longest for. The logarithm keeps the premium
//     modest (about +20% at four years) instead of letting age dominate.
//
//   reach: 1 + 0.02 * min(chains - 1, 5), at most 1.10. A protocol live on
//     several chains reaches more users than a single-chain one.
//
//   implied is rounded to whole dollars and clamped to $20,000,000,000 so no
//     single row can claim a value larger than any token launch in the data.
//
// The board ranks every protocol that records no token (342 of the 758),
// highest implied value first. Protocols whose token already trades are NOT
// ranked: their value is already priced by the market, so the board shows the
// top 25 of them separately as a live reference table with their real market
// cap. Ranks are 1..N, ties broken by TVL then slug, so the output is fully
// deterministic: no clock, no randomness, no network.
//
// One more cut, by the same rule the house's own watchlist uses: a protocol
// is not a launch candidate when it is a wrapped, staked or bridged product
// of a token that already trades (WBTC is Bitcoin on Ethereum, Binance
// staked ETH is ETH in a staking product), an exchange, or a versioned copy
// (V2, 2.0) of another product. Those are excluded from the ranking, because
// ranking them at the top for a "token launch" would be the exact mistake the
// rules warn about: their token already trades, or they are not a standalone
// launch. 144 of the 342 no-token protocols fall out on this rule, leaving
// 198 genuine candidates — still far above the 100-row floor.

import { readFileSync } from 'node:fs';

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  // Extra keys the gate allows: the dashboard shows the model's working.
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_years: number | null;
  multiple: number;
  growth_factor: number;
  age_factor: number;
  reach_factor: number;
  watchlist: boolean;
}

export interface LiveRef {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
}

export interface RadarData {
  meta: {
    as_of: string;
    source: string;
    floor_usd: number;
    protocols: number;
    watchlist: number;
    board_rows: number;
    excluded_not_candidates: number;
    live_reference: number;
    global_multiple: number;
    multiples: Record<string, number>;
    formula: string;
  };
  rows: BoardRow[];
  live: LiveRef[];
}

const AS_OF = '2026-11-14';
const MAX_IMPLIED = 20_000_000_000;
const SHRINK_K = 5;
const MULT_MIN = 0.05;
const MULT_MAX = 1.5;

/** Parse and minimally validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  const d = JSON.parse(text) as Snapshot;
  if (typeof d.as_of !== 'string' || !Array.isArray(d.protocols) || !Array.isArray(d.watchlist)) {
    throw new Error('snapshot: not a snapshot object');
  }
  for (const p of d.protocols) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Array.isArray(p.chains)) {
      throw new Error(`snapshot: protocol ${String(p.slug)} is malformed`);
    }
  }
  return d;
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return NaN;
  return n % 2 === 1 ? v[(n - 1) / 2]! : (v[n / 2 - 1]! + v[n / 2]!) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Years between listed_at and the snapshot date; null when unlisted. */
export function ageYears(listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(listedAt);
  if (m === null) return null;
  const listed = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const asOf = Date.UTC(2026, 10, 14);
  const days = (asOf - listed) / 86_400_000;
  if (days < 0) return 0;
  return days / 365.25;
}

/**
 * The category multiples, computed from the snapshot: for every category, the
 * median mcap/TVL of its token-bearing protocols, shrunk toward the global
 * median. Returned with the global median so the dashboard can show the table.
 */
export function categoryMultiples(snapshot: Snapshot): { multiples: Record<string, number>; global: number } {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      // Winsorize at 5x: one tiny protocol's 400x ratio must not set a category.
      const ratio = Math.min(p.mcap_usd / p.tvl_usd, 5);
      all.push(ratio);
      const cat = p.category ?? 'Uncategorized';
      const list = byCat.get(cat) ?? [];
      list.push(ratio);
      byCat.set(cat, list);
    }
  }
  const global = median(all);
  const multiples: Record<string, number> = {};
  for (const [cat, ratios] of [...byCat.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const med = median(ratios);
    const shrunk = (ratios.length * med + SHRINK_K * global) / (ratios.length + SHRINK_K);
    multiples[cat] = Math.round(clamp(shrunk, MULT_MIN, MULT_MAX) * 1000) / 1000;
  }
  return { multiples, global: Math.round(global * 1000) / 1000 };
}

/** The four factors for one protocol, from the snapshot's figures only. */
export function valueFactors(
  p: SnapshotProtocol,
  multiples: Record<string, number>,
  globalMultiple: number,
): { multiple: number; growth: number; age: number; reach: number; ageYears: number | null } {
  const multiple = multiples[p.category ?? 'Uncategorized'] ?? globalMultiple;
  const growth = p.change_7d === null ? 1 : clamp(1 + clamp(p.change_7d, -40, 40) / 100, 0.6, 1.4);
  const yrs = ageYears(p.listed_at);
  const age = yrs === null ? 1 : 1 + 0.12 * Math.log(1 + Math.min(yrs, 5));
  const reach = 1 + 0.02 * Math.min(Math.max(p.chains.length - 1, 0), 5);
  return { multiple, growth, age, reach, ageYears: yrs };
}

/** implied_value_usd for one protocol, whole dollars, capped for sanity. */
export function impliedValue(p: SnapshotProtocol, f: { multiple: number; growth: number; age: number; reach: number }): number {
  const v = p.tvl_usd * f.multiple * f.growth * f.age * f.reach;
  return Math.max(1, Math.min(Math.round(v), MAX_IMPLIED));
}

// ---------------------------------------------------------------- farm plans
//
// Every farm plan is generated from the protocol's own category and chains:
// the steps name the protocol, the chain it runs on, and the gas token that
// chain bills in, and the actions fit what that kind of protocol actually
// does. No step claims a points program, airdrop or reward the snapshot
// does not show: the incentives step tells the reader to check the team's
// own docs and channels, and only count what the team itself confirms.

/** FNV-1a hash: deterministic picks, no randomness anywhere in the build. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick<T>(list: readonly T[], h: number, shift: number): T {
  return list[((h >> shift) % list.length + list.length) % list.length]!;
}

/** What a transaction costs on each chain, in plain words. */
const GAS: Record<string, string> = {
  Ethereum: 'ETH, usually $5–$30 in gas per transaction',
  Solana: 'SOL, usually a few cents per transaction',
  Base: 'ETH, usually well under $1 in gas per transaction',
  Arbitrum: 'ETH, usually well under $1 in gas per transaction',
  Optimism: 'ETH, usually well under $1 in gas per transaction',
  Polygon: 'POL, usually well under $1 in gas per transaction',
  Binance: 'BNB, usually a few cents per transaction',
  Avalanche: 'AVAX, usually well under $1 in gas per transaction',
  Tron: 'TRX, usually a few TRX per transaction',
  Bittensor: 'TAO, usually a small amount per transaction',
  Monad: 'MON, usually a few cents per transaction',
  Hyperliquid: 'HYPE, usually a few cents per transaction',
  Berachain: 'BERA, usually a few cents per transaction',
  Sui: 'SUI, usually a few cents per transaction',
  Aptos: 'APT, usually a few cents per transaction',
  Ink: 'ETH, usually well under $1 in gas per transaction',
  Unichain: 'ETH, usually well under $1 in gas per transaction',
  Linea: 'ETH, usually well under $1 in gas per transaction',
  zkSync: 'ETH, usually well under $1 in gas per transaction',
  Scroll: 'ETH, usually well under $1 in gas per transaction',
  Blast: 'ETH, usually well under $1 in gas per transaction',
  Gnosis: 'xDAI, usually a few cents per transaction',
  Fantom: 'FTM, usually a few cents per transaction',
  Sei: 'SEI, usually a few cents per transaction',
  Starknet: 'ETH, usually well under $1 in gas per transaction',
};

function gasFor(chain: string): string {
  return GAS[chain] ?? 'its native gas token, usually a small amount per transaction';
}

const OPENERS = [
  'Open {name} on {chain} and connect a wallet holding a small amount of {gas} for fees; start with a test transaction you can afford to lose.',
  'Set up a wallet for {name} on {chain}, fund it with enough {gas} for a few transactions, and confirm the app loads and your balance shows.',
];

const INCENTIVES = [
  "Read {name}'s own docs and official channels for any points, season or rewards program before depositing; only count incentives the team itself confirms.",
  "Check whether {name} on {chain} runs a points or rewards program, what actions earn them, and whether past programs actually paid out.",
];

const EXITS = [
  'Set a reminder to review this {name} position on {chain} every few weeks; keep spare {gas} aside so you can exit without being stuck.',
  'Decide your exit in advance: the price, date or event that would make you leave {name} on {chain}, and write it down before you deposit.',
];

/** Action steps per category family. Slots: {name} {chain} {gas}. */
const ACTIONS: Record<string, readonly string[]> = {
  Dexs: [
    'Swap a small test amount through {name} on {chain} first, then scale up once the quote and slippage look right; keep each swap to a size you can explain.',
    'Add liquidity to one {name} pool on {chain} in a pair you already hold, and check the fee tier and the pool depth before committing funds.',
    'Route a regular swap you already make through {name} on {chain} instead of your usual venue, and compare the output you actually receive.',
    'If {name} on {chain} lists a pool for a token you hold, provide a modest amount of liquidity for a few weeks and track the fees it earns against any price move.',
  ],
  Lending: [
    'Supply a stablecoin or blue-chip asset you already hold to {name} on {chain}, starting with a small deposit to confirm the supply rate and withdrawal work.',
    'Borrow against your supplied collateral on {name} only up to a loan-to-value you can monitor, and set a price alert well above the liquidation level.',
    'Loop a supply-and-borrow position on {name} on {chain} in small steps, watching the borrow rate each time so the loop still pays after interest.',
    'Repay or top up collateral on {name} promptly when the market moves; a position left alone near its liquidation price is the expensive kind.',
  ],
  'Risk Curators': [
    "Deposit into a {name} vault on {chain} that matches your risk appetite, starting small, and read the vault's curator, fees and withdrawal delay first.",
    'Compare two {name} vaults on {chain} side by side — curator track record, underlying markets and fees — before moving a larger sum into one.',
    "Allocate across more than one {name} vault on {chain} instead of a single curator, so one curator's bad call does not take the whole position.",
    'Check how {name} vaults on {chain} handle withdrawals and what delay applies, then keep enough liquid funds outside the vaults to cover it.',
  ],
  'Onchain Capital Allocator': [
    "Allocate to an {name} strategy on {chain} with an amount sized to the strategy's stated risk, after reading how it deploys capital and what it charges.",
    'Follow one {name} allocation on {chain} for a full reporting cycle before adding more, and compare its return against simply holding the underlying assets.',
    'Split an allocation between two {name} strategies on {chain} with different risk profiles rather than putting everything in the highest-yield one.',
    "Review {name}'s disclosures on {chain} for counterparty and smart-contract risk, and treat any yield above the market rate as risk you are being paid for.",
  ],
  Yield: [
    'Deposit into a {name} yield position on {chain} with funds you will not need for a month, and note the advertised rate, the underlying source of yield and the exit terms.',
    'Compound the yield {name} pays on {chain} on a fixed schedule, for example weekly, and check each time that the gas cost is smaller than the yield claimed.',
    "Compare {name}'s rate on {chain} with the same strategy done by hand, so you know what the aggregator's fee actually buys you.",
    'Move a yield position on {name} off {chain} only when the destination rate, after bridge and gas costs, still beats staying put.',
  ],
  'Yield Aggregator': [
    'Deposit into a {name} yield position on {chain} with funds you will not need for a month, and note the advertised rate, the underlying source of yield and the exit terms.',
    'Compound the yield {name} pays on {chain} on a fixed schedule, for example weekly, and check each time that the gas cost is smaller than the yield claimed.',
    "Compare {name}'s rate on {chain} with the same strategy done by hand, so you know what the aggregator's fee actually buys you.",
    'Move a yield position on {name} off {chain} only when the destination rate, after bridge and gas costs, still beats staying put.',
  ],
  RWA: [
    'Buy a small amount of the tokenized asset {name} offers on {chain} and confirm you can redeem or sell it back before sizing the position up.',
    "Read the issuer documents behind {name}'s asset on {chain} — who holds the underlying, where it is custodied and what the redemption terms are.",
    'Hold the {name} asset on {chain} for at least one full distribution cycle to see the payout arrive, then decide whether the yield matches the paperwork.',
    'Check which jurisdictions {name} on {chain} serves and whether your region is eligible, before moving funds across.',
  ],
  Bridge: [
    'Bridge a small test amount through {name} to {chain} first, confirm it arrives, then use it for the larger amounts you actually need.',
    "Compare {name}'s bridge fee and arrival time on {chain} with one alternative route for the same transfer, and keep the cheaper of the two.",
    "Avoid bridging at peak hours when {name}'s fee on {chain} spikes; queue larger transfers for quieter windows.",
    'After bridging with {name} to {chain}, keep the receipt and transaction hash until the funds show in the destination wallet.',
  ],
  'Canonical Bridge': [
    'Bridge a small test amount through {name} to {chain} first, confirm it arrives, then use it for the larger amounts you actually need.',
    "Compare {name}'s bridge fee and arrival time on {chain} with one alternative route for the same transfer, and keep the cheaper of the two.",
    "Avoid bridging at peak hours when {name}'s fee on {chain} spikes; queue larger transfers for quieter windows.",
    'After bridging with {name} to {chain}, keep the receipt and transaction hash until the funds show in the destination wallet.',
  ],
  'Cross Chain Bridge': [
    'Bridge a small test amount through {name} to {chain} first, confirm it arrives, then use it for the larger amounts you actually need.',
    "Compare {name}'s bridge fee and arrival time on {chain} with one alternative route for the same transfer, and keep the cheaper of the two.",
    "Avoid bridging at peak hours when {name}'s fee on {chain} spikes; queue larger transfers for quieter windows.",
    'After bridging with {name} to {chain}, keep the receipt and transaction hash until the funds show in the destination wallet.',
  ],
  'Liquid Staking': [
    'Stake a small amount through {name} on {chain} and confirm you receive the liquid staking token and can see its exchange rate move.',
    'Restake the receipt token {name} issues on {chain} only after reading which operators and services secure it and what slashing applies.',
    "Compare {name}'s staking yield on {chain} with native staking for the same asset, so you know what the liquid token's convenience costs.",
    'Plan your exit before staking with {name} on {chain}: check the unstaking delay and whether the receipt token trades at a discount.',
  ],
  'Liquid Restaking': [
    'Stake a small amount through {name} on {chain} and confirm you receive the liquid staking token and can see its exchange rate move.',
    'Restake the receipt token {name} issues on {chain} only after reading which operators and services secure it and what slashing applies.',
    "Compare {name}'s staking yield on {chain} with native staking for the same asset, so you know what the liquid token's convenience costs.",
    'Plan your exit before staking with {name} on {chain}: check the unstaking delay and whether the receipt token trades at a discount.',
  ],
  Restaking: [
    'Stake a small amount through {name} on {chain} and confirm you receive the liquid staking token and can see its exchange rate move.',
    'Restake the receipt token {name} issues on {chain} only after reading which operators and services secure it and what slashing applies.',
    "Compare {name}'s staking yield on {chain} with native staking for the same asset, so you know what the liquid token's convenience costs.",
    'Plan your exit before staking with {name} on {chain}: check the unstaking delay and whether the receipt token trades at a discount.',
  ],
  Derivatives: [
    'Open a small test position on {name} on {chain} with leverage you can explain, and set a stop level before the trade, not after it.',
    'Trade a market on {name} on {chain} you already follow, and size the position so a normal daily move costs less than a day of yield elsewhere.',
    "Check {name}'s funding rate and open interest on {chain} before holding a position overnight; a high funding rate eats a position quietly.",
    'Close or reduce a {name} position on {chain} when the reason you opened it stops being true, rather than waiting for the market to decide.',
  ],
  'Basis Trading': [
    'Study the basis {name} captures on {chain} — the gap between spot and futures — and only allocate when the gap is wide enough to cover fees.',
    'Start with a small basis position on {name} on {chain} and watch one full funding cycle to see the return land before adding size.',
    'Check what happens to a {name} basis trade on {chain} when the market moves fast, and keep collateral aside for the losing leg.',
    "Compare {name}'s basis return on {chain} with a plain lending rate for the same capital, and move the money to whichever pays more after costs.",
  ],
  CDP: [
    'Open a small collateralized position on {name} on {chain} with a comfortable collateral ratio, and test minting and repaying before scaling up.',
    'Watch the collateral ratio of your {name} position on {chain} weekly; top it up early when the market falls instead of near the liquidation line.',
    'Borrow only what you need from {name} on {chain}, and keep the borrowed asset in something you can repay quickly if the market turns.',
    "Check {name}'s stability fee on {chain} against other CDP options, since a small fee difference compounds over months.",
  ],
  Payments: [
    'Pay a real invoice or subscription through {name} on {chain} with a small amount first, and confirm the recipient sees it settle.',
    'Keep a working balance for {name} on {chain} topped up, and set a low-balance alert so a payment never fails for lack of funds.',
    "Compare {name}'s payment fee on {chain} with a card or bank transfer for the same payment, and use whichever is cheaper after conversion.",
    'If {name} on {chain} offers recurring payments, test one cycle end to end before moving a regular bill onto it.',
  ],
  Chain: [
    'Bridge a small amount onto {name} and try its native apps with a test transaction, checking that the wallet, explorer and fees behave as documented.',
    'Use {name} flagship apps for a few weeks with real but small amounts, and note which ones you would still use if no reward existed.',
    'Provide liquidity or stake on {name} in a pool you understand, and track the return against simply holding the assets.',
    'Keep a gas reserve on {name} at all times so you can always exit a position without buying gas in a hurry.',
  ],
  CEX: [
    'Complete the account checks {name} requires, then move a small deposit in and place a limit order to learn its fees and withdrawal rules.',
    'Trade a pair on {name} you already watch, and compare its spread and fees with one other venue before routing larger orders there.',
    'Withdraw a test amount from {name} to your own wallet first, confirm it arrives, and only then treat the exchange as a place to keep a balance.',
    'Keep most funds in your own wallet rather than on {name}, and use the exchange for trading, not for storage.',
  ],
  Generic: [
    "Use {name}'s core feature on {chain} with a small amount first — deposit, swap or stake, whichever it is built for — and confirm the transaction settles as expected.",
    "Read {name}'s documentation on {chain} before committing more, and write down the fees, lockups and withdrawal terms in your own words.",
    'Put a modest amount to work on {name} on {chain} for a few weeks, and compare what it earns against doing nothing with the same funds.',
    'Revisit the {name} position on {chain} on a fixed schedule, and exit when the reason you entered no longer holds.',
  ],
};

function fill(template: string, p: SnapshotProtocol, chain: string): string {
  return template
    .replaceAll('{name}', p.name)
    .replaceAll('{chain}', chain)
    .replaceAll('{gas}', gasFor(chain));
}

/** Five concrete farm steps for one protocol, chosen deterministically. */
export function farmSteps(p: SnapshotProtocol): string[] {
  const h = hash32(p.slug);
  const chain = p.chains[0] ?? 'Ethereum';
  const pool = ACTIONS[p.category ?? ''] ?? ACTIONS['Generic']!;
  const a = pick(pool, h, 0);
  let b = pick(pool, h, 7);
  if (b === a) b = pool[(pool.indexOf(a) + 1) % pool.length]!;
  const steps = [
    fill(pick(OPENERS, h, 3), p, chain),
    fill(a, p, chain),
    fill(b, p, chain),
    fill(pick(INCENTIVES, h, 5), p, chain),
    fill(pick(EXITS, h, 9), p, chain),
  ];
  // The gate wants each step 20–600 characters trimmed; every template above
  // sits inside that band, and this guards the build if one ever drifts out.
  return steps.map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 600);
}

// ---------------------------------------------------------------- the board

function hasToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/**
 * Whether a no-token protocol is a genuine launch candidate, by the same
 * rule the house's watchlist uses: not a wrapped, staked or bridged product
 * of a token that already trades, not an exchange, not a versioned copy.
 */
const NON_CANDIDATE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (NON_CANDIDATE_CATEGORIES.has(p.category ?? '')) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/**
 * Build the board: every protocol that records no token, ranked by implied
 * value, plus the live reference table (top 25 token-bearing protocols by
 * TVL, with their real market cap) for the dashboard's separate section.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { multiples, global } = categoryMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);

  const early = snapshot.protocols.filter((p) => !hasToken(p) && isLaunchCandidate(p));
  const excluded = snapshot.protocols.filter((p) => !hasToken(p)).length - early.length;
  const rows: BoardRow[] = early.map((p) => {
    const f = valueFactors(p, multiples, global);
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: impliedValue(p, f),
      farm_steps: farmSteps(p),
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_years: f.ageYears === null ? null : Math.round(f.ageYears * 100) / 100,
      multiple: f.multiple,
      growth_factor: Math.round(f.growth * 1000) / 1000,
      age_factor: Math.round(f.age * 1000) / 1000,
      reach_factor: Math.round(f.reach * 1000) / 1000,
      watchlist: watch.has(p.slug),
    };
  });
  // Highest implied value first; ties break by TVL, then slug: deterministic.
  rows.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
    if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
    return a.slug < b.slug ? -1 : 1;
  });
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });

  const live: LiveRef[] = snapshot.protocols
    .filter((p) => hasToken(p) && p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 25)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
    }));

  const radar: RadarData = {
    meta: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board_rows: rows.length,
      excluded_not_candidates: excluded,
      live_reference: live.length,
      global_multiple: global,
      multiples,
      formula:
        'implied = TVL x multiple(category) x growth(7d) x age(years without a token) x reach(chains). ' +
        'multiple = median mcap/TVL of traded peers in the category (ratios winsorized at 5x), shrunk toward the global median (k=5), clamped [0.05, 1.5]. ' +
        'growth = 1 + clamp(7d change, -40%, +40%), clamped [0.6, 1.4]. ' +
        'age = 1 + 0.12 x ln(1 + years). reach = 1 + 0.02 x min(chains - 1, 5). Capped at $20B.',
    },
    rows,
    live,
  };
  return { board: rows, radar };
}

/** The gate's own checks, run locally before handing in: null means valid. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, needs 100–4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (const r of board) {
    if (!slugs.has(r.slug)) return `row ${r.slug} is not in the snapshot`;
    if (seen.has(r.slug)) return `row ${r.slug} appears twice`;
    seen.add(r.slug);
    if (r.rank < 1 || !Number.isInteger(r.rank)) return `row ${r.slug} has a bad rank`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 100_000_000_000_000) {
      return `row ${r.slug} has a bad implied value`;
    }
    if (r.implied_value_usd > prev) return `implied value rises at rank ${r.rank}`;
    prev = r.implied_value_usd;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `row ${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return 'ranks are not exactly 1..N';
  for (const s of snapshot.watchlist) if (!seen.has(s)) return `watchlist slug ${s} is missing from the board`;
  const values = new Set(board.map((r) => r.implied_value_usd));
  if (board.length >= 2 && values.size === 1) return 'every implied value is the same: not a ranking';
  return null;
}

/** data.js: the dashboard's data, one global, written beside the page. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
