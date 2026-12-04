import { validEmoji } from './emoji.js';
import { validColor } from './colors.js';
import { isTheme, DEFAULT_THEME, isGraph, DEFAULT_GRAPH, isBalance, DEFAULT_BALANCE, isAccountList, DEFAULT_ACCOUNT_LIST, isNavStyle, DEFAULT_NAV, isIntroStyle, DEFAULT_INTRO } from './themes.js';
// Pure data logic for the money app: no DOM, no storage, so it can be unit-tested
// in Node and reused later by a sync backend.
//
// Data rules (these make cloud sync safe later):
//  - every record has a UUID `id` and an `updatedAt` timestamp (ms)
//  - deletes are soft (`deleted: true`) so they can sync to other devices
//  - money is stored as integer minor units (cents/piasters), never floats

export const SCHEMA_VERSION = 1;

// ---------- ids, time, dates ----------

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  // fallback: RFC 4122 v4-shaped id (the database column type is uuid)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const now = () => Date.now();

export function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const monthKey = (dateStr) => String(dateStr).slice(0, 7);

export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

// ---------- money ----------

export function normalizeDigits(input) {
  return String(input)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Arabic-Indic
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)) // Persian
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}

// "1,234.5" -> 123450. Commas are treated as thousands separators. Returns NaN if invalid.
export function toMinor(input) {
  const s = normalizeDigits(input).replace(/[\s,]/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return NaN;
  const whole = parseInt(m[1], 10);
  const frac = parseInt((m[2] || '').padEnd(2, '0'), 10);
  const total = whole * 100 + frac;
  return Number.isSafeInteger(total) ? total : NaN;
}

// Like toMinor, but allows a leading minus (a wallet can start in debt): "-50" -> -5000.
export function toMinorSigned(input) {
  const s = normalizeDigits(input).trim().replace(/^[\u2212\u2013]/, '-');
  if (!s.startsWith('-')) return toMinor(s);
  const v = toMinor(s.slice(1));
  return Number.isNaN(v) ? NaN : v === 0 ? 0 : -v;
}

// 123450 -> "1234.50" (for editing fields / CSV)
export function fromMinor(minor) {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// Always two decimals, whatever the currency, because amounts are stored in hundredths.
export function formatMoney(minor, currency = 'EGP', locale) {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  } catch {
    return `${currency} ${fromMinor(minor)}`;
  }
}

// ---------- state ----------

// Default categories use FIXED ids and updatedAt 0, so every device creates the same
// records. Syncing never duplicates them, and any real edit or delete (updatedAt > 0) wins.
const DEFAULT_CATEGORIES = [
  ['ff9bb12e-5104-4218-916e-0345c70262e9', 'Food', 'expense'],
  ['60436924-d91d-49e2-8b3b-2a3b99f552ae', 'Transport', 'expense'],
  ['52d00da5-182a-4ea5-9f4a-f0e8f7c51741', 'Bills', 'expense'],
  ['b3ae29d7-ac1d-4bdb-9f3e-d826e98851ed', 'Shopping', 'expense'],
  ['5338196f-beed-4ba0-999f-8cf8bb4085fb', 'Health', 'expense'],
  ['3c4ab7f5-6a41-449d-b48b-8e129364eb1d', 'Entertainment', 'expense'],
  ['8aed19f5-9703-4543-91f3-ddb415f10e11', 'Other', 'expense'],
  ['0e43b028-f87b-40b2-837b-9b3f96ab8b72', 'Salary', 'income'],
  ['b4a14e6c-d9b9-45b1-93be-5e5d717f7360', 'Other income', 'income'],
];

// The default wallet has a FIXED id and updatedAt 0, like the default categories, so every device
// creates the same record and syncing never duplicates it. Older transactions without a wallet count toward it.
export const DEFAULT_ACCOUNT_ID = 'c0a7f3e2-5b1d-4f6a-9c84-2d3e7a1b6f90';

export function createState() {
  return {
    version: SCHEMA_VERSION,
    settings: { currency: 'EGP', theme: 'neon', graph: 'classic', balance: DEFAULT_BALANCE, accountList: DEFAULT_ACCOUNT_LIST, nav: DEFAULT_NAV, intro: DEFAULT_INTRO, name: '', avatar: '', updatedAt: 0 },
    accounts: [{ id: DEFAULT_ACCOUNT_ID, name: 'Cash', opening: 0, updatedAt: 0 }],
    categories: DEFAULT_CATEGORIES.map(([id, name, type]) => ({ id, name, type, budget: 0, updatedAt: 0 })),
    transactions: [],
    debts: [],
    recurring: [],
    goals: [],
  };
}

export const live = (list) => list.filter((x) => !x.deleted);

export function upsert(list, rec) {
  const next = { ...rec, updatedAt: now() };
  const i = list.findIndex((x) => x.id === rec.id);
  if (i < 0) return [...list, next];
  const copy = list.slice();
  copy[i] = { ...list[i], ...next };
  return copy;
}

export function remove(list, id) {
  const t = now();
  return list.map((x) => (x.id === id ? { ...x, deleted: true, updatedAt: t } : x));
}

// ---------- merging (last write wins per record) ----------

export function mergeCollections(local, remote) {
  const map = new Map();
  for (const r of local) map.set(r.id, r);
  for (const r of remote) {
    const cur = map.get(r.id);
    if (!cur || (r.updatedAt ?? 0) > (cur.updatedAt ?? 0)) map.set(r.id, r);
  }
  return [...map.values()];
}

export function mergeState(local, remote) {
  const ls = local.settings;
  const rs = remote.settings;
  const settings = rs && (rs.updatedAt ?? 0) > (ls.updatedAt ?? 0) ? { ...ls, ...rs, theme: rs.theme || ls.theme, graph: rs.graph || ls.graph, balance: rs.balance || ls.balance || DEFAULT_BALANCE, accountList: rs.accountList || ls.accountList || DEFAULT_ACCOUNT_LIST, nav: rs.nav || ls.nav || DEFAULT_NAV, intro: rs.intro || ls.intro || DEFAULT_INTRO, name: rs.name ?? ls.name ?? '', avatar: rs.avatar ?? ls.avatar ?? '' } : ls;
  return {
    ...local,
    settings,
    categories: mergeCollections(local.categories, remote.categories),
    accounts: mergeCollections(local.accounts || [], remote.accounts || []),
    transactions: mergeCollections(local.transactions, remote.transactions),
    debts: mergeCollections(local.debts || [], remote.debts || []),
    recurring: mergeCollections(local.recurring || [], remote.recurring || []),
    goals: mergeCollections(local.goals || [], remote.goals || []),
  };
}

// Validate/clean an untrusted object (e.g. an imported JSON backup).
export function sanitizeState(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('Not a valid backup file');
  const cats = Array.isArray(obj.categories) ? obj.categories : [];
  const txs = Array.isArray(obj.transactions) ? obj.transactions : [];
  const accs = Array.isArray(obj.accounts) ? obj.accounts : [];
  const categories = cats
    .filter(
      (c) =>
        c &&
        typeof c.id === 'string' &&
        UUID_RE.test(c.id) &&
        typeof c.name === 'string' &&
        c.name.trim().length > 0 &&
        (c.type === 'expense' || c.type === 'income'),
    )
    .map((c) => ({
      id: c.id,
      name: c.name.slice(0, 60),
      type: c.type,
      budget: Number.isSafeInteger(c.budget) && c.budget > 0 ? c.budget : 0,
      emoji: validEmoji(c.emoji),
      color: validColor(c.color),
      updatedAt: Number.isFinite(c.updatedAt) ? c.updatedAt : 0,
      ...(c.deleted ? { deleted: true } : {}),
    }));
  const transactions = txs
    .filter(
      (t) =>
        t &&
        typeof t.id === 'string' &&
        UUID_RE.test(t.id) &&
        (t.type === 'expense' || t.type === 'income' || t.type === 'transfer') &&
        Number.isSafeInteger(t.amount) &&
        t.amount > 0 &&
        isValidDate(t.date),
    )
    .map((t) => ({
      id: t.id,
      type: t.type,
      amount: t.amount,
      categoryId: typeof t.categoryId === 'string' ? t.categoryId : '',
      accountId: typeof t.accountId === 'string' && UUID_RE.test(t.accountId) ? t.accountId : '',
      date: t.date,
      note: typeof t.note === 'string' ? t.note.slice(0, 200) : '',
      ...(t.type !== 'transfer' && typeof t.transferId === 'string' && UUID_RE.test(t.transferId) && ['out', 'in', 'fee'].includes(t.leg)
        ? { transferId: t.transferId, leg: t.leg }
        : {}),
      ...(t.type === 'transfer'
        ? {
            toAccountId: typeof t.toAccountId === 'string' && UUID_RE.test(t.toAccountId) ? t.toAccountId : '',
            fee: Number.isSafeInteger(t.fee) && t.fee > 0 ? t.fee : 0,
            feeAccountId: typeof t.feeAccountId === 'string' && UUID_RE.test(t.feeAccountId) ? t.feeAccountId : '',
          }
        : {}),
      updatedAt: Number.isFinite(t.updatedAt) ? t.updatedAt : 0,
      ...(t.deleted ? { deleted: true } : {}),
    }));
  const accounts = accs
    .filter((a) => a && typeof a.id === 'string' && UUID_RE.test(a.id) && typeof a.name === 'string' && a.name.trim().length > 0)
    .map((a) => ({
      id: a.id,
      name: a.name.trim().slice(0, 60),
      opening: Number.isSafeInteger(a.opening) ? a.opening : 0,
      institution: typeof a.institution === 'string' ? a.institution.trim().slice(0, 61) : '',
      logo: validLogo(a.logo),
      updatedAt: Number.isFinite(a.updatedAt) ? a.updatedAt : 0,
      ...(a.deleted ? { deleted: true } : {}),
    }));
  const debts = (Array.isArray(obj.debts) ? obj.debts : []).map(cleanDebt).filter(Boolean);
  const recurring = (Array.isArray(obj.recurring) ? obj.recurring : []).map(cleanRecurring).filter(Boolean);
  const goals = (Array.isArray(obj.goals) ? obj.goals : []).map(cleanGoal).filter(Boolean);
  const cur = typeof obj.settings?.currency === 'string' ? obj.settings.currency.toUpperCase() : '';
  const currency = /^[A-Z]{3}$/.test(cur) ? cur : 'EGP';
  const updatedAt = Number.isFinite(obj.settings?.updatedAt) ? obj.settings.updatedAt : 0;
  const graph = isGraph(obj.settings?.graph) ? obj.settings.graph : DEFAULT_GRAPH;
  const balance = isBalance(obj.settings?.balance) ? obj.settings.balance : DEFAULT_BALANCE;
  const accountList = isAccountList(obj.settings?.accountList) ? obj.settings.accountList : DEFAULT_ACCOUNT_LIST;
  const nav = isNavStyle(obj.settings?.nav) ? obj.settings.nav : DEFAULT_NAV;
  const intro = isIntroStyle(obj.settings?.intro) ? obj.settings.intro : DEFAULT_INTRO;
  const theme = isTheme(obj.settings?.theme) ? obj.settings.theme : DEFAULT_THEME;
  const name = typeof obj.settings?.name === 'string' ? obj.settings.name.trim().slice(0, 40) : '';
  const avatar = validLogo(obj.settings?.avatar);
  return { version: SCHEMA_VERSION, settings: { currency, theme, graph, balance, accountList, nav, intro, name, avatar, updatedAt }, categories, accounts, transactions, debts, recurring, goals };
}

// ---------- debts ----------
// kind 'owe' = money I owe someone, 'owed' = money someone owes me. Payments live inside the debt record
// (one synced row per debt). A payment may name an account: that account's balance then moves too.

export const debtPaid = (d) => (d.payments || []).reduce((t, p) => t + p.amount, 0);
export const debtRemaining = (d) => Math.max(0, d.total - debtPaid(d));
export const debtSettled = (d) => debtRemaining(d) === 0;

export function cleanDebt(d) {
  if (!d || typeof d.id !== 'string' || !UUID_RE.test(d.id)) return null;
  if (d.kind !== 'owe' && d.kind !== 'owed') return null;
  if (!Number.isSafeInteger(d.total) || d.total <= 0) return null;
  const person = typeof d.person === 'string' ? d.person.trim().slice(0, 60) : '';
  if (!person) return null;
  const payments = (Array.isArray(d.payments) ? d.payments : [])
    .filter((p) => p && Number.isSafeInteger(p.amount) && p.amount > 0 && isValidDate(p.date))
    .map((p) => ({
      id: typeof p.id === 'string' && p.id ? p.id.slice(0, 40) : uid(),
      date: p.date,
      amount: p.amount,
      accountId: typeof p.accountId === 'string' && UUID_RE.test(p.accountId) ? p.accountId : '',
      note: typeof p.note === 'string' ? p.note.slice(0, 120) : '',
      ...(Number.isSafeInteger(p.fee) && p.fee > 0 && typeof p.feeId === 'string' && p.feeId
        ? { fee: p.fee, feeId: p.feeId.slice(0, 40), feeAccountId: typeof p.feeAccountId === 'string' && UUID_RE.test(p.feeAccountId) ? p.feeAccountId : '' }
        : {}),
    }));
  return {
    id: d.id,
    kind: d.kind,
    person,
    total: d.total,
    date: isValidDate(d.date) ? d.date : todayStr(),
    due: isValidDate(d.due) ? d.due : '',
    note: typeof d.note === 'string' ? d.note.slice(0, 200) : '',
    inNetWorth: d.inNetWorth !== false,
    payments,
    updatedAt: Number.isFinite(d.updatedAt) ? d.updatedAt : 0,
    ...(d.deleted ? { deleted: true } : {}),
  };
}

// Outstanding amounts: what I owe, what I am owed, and the part of each that counts towards net worth.
export function debtTotals(state) {
  const out = { owe: 0, owed: 0, oweCount: 0, owedCount: 0, netWorth: 0, counted: 0 };
  for (const d of live(state.debts || [])) {
    const r = debtRemaining(d);
    if (d.kind === 'owe') { out.owe += r; if (r) out.oweCount++; } else { out.owed += r; if (r) out.owedCount++; }
    if (d.inNetWorth) { out.netWorth += d.kind === 'owed' ? r : -r; if (r) out.counted++; }
  }
  return out;
}

// Every debt payment is also a real transaction (same id as the payment): paying what I owe is an expense,
// being repaid is an income, both in the account chosen. That is how the account balance and the Activity list move.
export const DEBT_PAY_CAT = '7d1c2b5e-3f4a-4c8d-9b1e-6a0f2d4c8e11';
export const DEBT_GET_CAT = '2e9a6f40-b7c3-4d15-8a2e-5c1b9d3f7a22';
export const DEBT_FEE_CAT = '9b4e1a77-c2d8-4f36-a5e0-3d7c8b1f6a33';

function withDebtCategories(cats) {
  const have = new Set(cats.map((c) => c.id));
  const add = [];
  if (!have.has(DEBT_PAY_CAT)) add.push({ id: DEBT_PAY_CAT, name: 'Debt payments', type: 'expense', emoji: '🤝', budget: 0, updatedAt: 0 });
  if (!have.has(DEBT_GET_CAT)) add.push({ id: DEBT_GET_CAT, name: 'Debt repayments', type: 'income', emoji: '🤝', budget: 0, updatedAt: 0 });
  if (!have.has(DEBT_FEE_CAT)) add.push({ id: DEBT_FEE_CAT, name: 'Payment fees', type: 'expense', emoji: '🧾', budget: 0, updatedAt: 0 });
  return add.length ? [...cats, ...add] : cats;
}

const paymentTx = (d, p) => ({
  id: p.id,
  type: d.kind === 'owe' ? 'expense' : 'income',
  amount: p.amount,
  categoryId: d.kind === 'owe' ? DEBT_PAY_CAT : DEBT_GET_CAT,
  accountId: p.accountId,
  date: p.date,
  note: `${d.kind === 'owe' ? 'Paid' : 'Received from'} ${d.person}${p.note ? `: ${p.note}` : ''}`.slice(0, 200),
});

// An optional fee on a payment (bank or wallet charge) is its own expense, taken from the account chosen for it.
const feeTx = (d, p) => ({
  id: p.feeId,
  type: 'expense',
  amount: p.fee,
  categoryId: DEBT_FEE_CAT,
  accountId: p.feeAccountId || p.accountId,
  date: p.date,
  note: `Fee: ${d.kind === 'owe' ? 'paying' : 'receiving from'} ${d.person}`.slice(0, 200),
});

// Record a payment on a debt and its transaction together.
export function addDebtPayment(state, debt, payment) {
  const p = { ...payment, id: payment.id || uid() };
  if (p.fee > 0) p.feeId = p.feeId || uid();
  else { delete p.fee; delete p.feeId; delete p.feeAccountId; }
  let txs = p.accountId ? upsert(state.transactions, paymentTx(debt, p)) : state.transactions;
  if (p.fee > 0 && p.accountId) txs = upsert(txs, feeTx(debt, p));
  return {
    ...state,
    categories: withDebtCategories(state.categories),
    debts: upsert(state.debts, { ...debt, payments: [...(debt.payments || []), p] }),
    transactions: txs,
  };
}

export function removeDebtPayment(state, debtId, paymentId) {
  const d = (state.debts || []).find((x) => x.id === debtId && !x.deleted);
  if (!d) return state;
  const p = d.payments.find((x) => x.id === paymentId);
  let txs = remove(state.transactions, paymentId);
  if (p?.feeId) txs = remove(txs, p.feeId);
  return { ...state, debts: upsert(state.debts, { ...d, payments: d.payments.filter((x) => x.id !== paymentId) }), transactions: txs };
}

export function removeDebt(state, debtId) {
  const d = (state.debts || []).find((x) => x.id === debtId);
  if (!d) return state;
  const ids = new Set((d.payments || []).flatMap((p) => (p.feeId ? [p.id, p.feeId] : [p.id])));
  const t = now();
  return {
    ...state,
    debts: remove(state.debts, debtId),
    transactions: state.transactions.map((x) => (ids.has(x.id) && !x.deleted ? { ...x, deleted: true, updatedAt: t } : x)),
  };
}

// The debt payment a transaction belongs to, if any.
export function paymentOfTx(state, txId) {
  for (const d of live(state.debts || [])) {
    const p = (d.payments || []).find((x) => x.id === txId || (x.feeId && x.feeId === txId));
    if (p) return { debt: d, payment: p, isFee: p.id !== txId };
  }
  return null;
}

// Payments saved before they became transactions (v36 to v39) get their transaction now. Safe to run any time:
// the transaction id is the payment id, so it is never created twice, and one that was deleted stays deleted.
export function linkDebtTransactions(state) {
  const known = new Set((state.transactions || []).map((t) => t.id));
  let txs = state.transactions;
  let changed = false;
  for (const d of live(state.debts || [])) {
    for (const p of d.payments || []) {
      if (p.accountId && !known.has(p.id)) { txs = [...txs, { ...paymentTx(d, p), updatedAt: 0 }]; known.add(p.id); changed = true; }
      if (p.accountId && p.feeId && !known.has(p.feeId)) { txs = [...txs, { ...feeTx(d, p), updatedAt: 0 }]; known.add(p.feeId); changed = true; }
    }
  }
  return changed ? { ...state, categories: withDebtCategories(state.categories), transactions: txs } : state;
}

// ---------- transfers ----------
// A transfer moves money between two accounts. It is not income or spending; only its fee is an expense.
export const FEE_CAT = '__fee';
export const FEE_NAME = 'Transfer fees';

// Money-in / money-out of one transaction as seen by the whole budget.
export function flow(t) {
  // A transfer is saved as an expense in the source account, an income in the destination account and, if there
  // is a fee, a fee expense. They keep balances right; only the fee counts as spending in the budget analytics.
  if (t.transferId) return t.leg === 'fee' ? { income: 0, expense: t.amount, feeOnly: true } : { income: 0, expense: 0, feeOnly: true };
  // Paying back a debt (or being repaid) moves money and settles what is owed; it is not spending or earning, so only its fee counts.
  if (t.categoryId === DEBT_PAY_CAT || t.categoryId === DEBT_GET_CAT) return { income: 0, expense: 0, feeOnly: true };
  if (t.type === 'income') return { income: t.amount, expense: 0, feeOnly: false };
  if (t.type === 'transfer') return { income: 0, expense: t.fee || 0, feeOnly: true };
  return { income: 0, expense: t.amount, feeOnly: false };
}
export const isTransferTx = (t) => t.type === 'transfer' || !!t.transferId;
export const transferLegs = (state, transferId) => live(state.transactions).filter((t) => t.transferId === transferId);

export const netOf = (t) => { const f = flow(t); return f.income - f.expense; };

function liveAccountId(state, id) {
  const a = id && (state.accounts || []).find((x) => x.id === id && !x.deleted);
  return a ? a.id : fallbackAccountId(state);
}

// Per-account balance changes: [[accountId, delta], ...]
export function accountDeltas(state, t) {
  const from = accountIdOf(state, t);
  if (t.type === 'income') return [[from, t.amount]];
  if (t.type === 'expense') return [[from, -t.amount]];
  const to = liveAccountId(state, t.toAccountId);
  const out = [[from, -t.amount], [to, t.amount]];
  if (t.fee > 0) out.push([t.feeAccountId ? liveAccountId(state, t.feeAccountId) : from, -t.fee]);
  return out;
}

// ---------- summaries ----------

export function summarize(state, month) {
  const cats = new Map(state.categories.map((c) => [c.id, c]));
  const txs = live(state.transactions).filter((t) => monthKey(t.date) === month);
  let income = 0;
  let expense = 0;
  const spent = new Map();
  for (const t of txs) {
    const f = flow(t);
    income += f.income;
    if (f.expense > 0) {
      expense += f.expense;
      const key = f.feeOnly ? FEE_CAT : t.categoryId;
      spent.set(key, (spent.get(key) || 0) + f.expense);
    }
  }
  const rows = new Map();
  for (const [id, amount] of spent) {
    const c = cats.get(id);
    rows.set(id, { id, name: id === FEE_CAT ? FEE_NAME : c ? c.name : 'Uncategorized', spent: amount, budget: c && !c.deleted ? c.budget || 0 : 0 });
  }
  for (const c of live(state.categories)) {
    if (c.type === 'expense' && c.budget > 0 && !rows.has(c.id)) {
      rows.set(c.id, { id: c.id, name: c.name, spent: 0, budget: c.budget });
    }
  }
  const byCategory = [...rows.values()].sort((a, b) => b.spent - a.spent);
  return { income, expense, net: income - expense, count: txs.length, byCategory };
}

// ---------- recurring transactions & bills ----------

export const FREQS = ['weekly', 'monthly', 'yearly'];
const UUIDISH = (v) => typeof v === 'string' && UUID_RE.test(v);

export function cleanRecurring(r) {
  if (!r || !UUIDISH(r.id)) return null;
  if (r.kind !== 'expense' && r.kind !== 'income') return null;
  if (!Number.isSafeInteger(r.amount) || r.amount <= 0) return null;
  const title = typeof r.title === 'string' ? r.title.trim().slice(0, 60) : '';
  if (!title || !FREQS.includes(r.freq) || !isValidDate(r.start)) return null;
  return {
    id: r.id, kind: r.kind, title, amount: r.amount,
    categoryId: UUIDISH(r.categoryId) ? r.categoryId : '',
    accountId: UUIDISH(r.accountId) ? r.accountId : '',
    freq: r.freq,
    every: Number.isSafeInteger(r.every) && r.every >= 1 && r.every <= 99 ? r.every : 1,
    start: r.start,
    seq: Number.isSafeInteger(r.seq) && r.seq >= 0 ? r.seq : 0,
    endDate: isValidDate(r.endDate) ? r.endDate : '',
    mode: r.mode === 'auto' ? 'auto' : 'manual',
    remind: Number.isSafeInteger(r.remind) && r.remind >= 0 && r.remind <= 30 ? r.remind : 3,
    note: typeof r.note === 'string' ? r.note.slice(0, 200) : '',
    active: r.active !== false,
    updatedAt: Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
    ...(r.deleted ? { deleted: true } : {}),
  };
}

function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  const ny = Math.floor(t / 12), nm = t % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// The date of occurrence number i (0 = the first). Computed from the start date each time, so a bill on the 31st
// goes back to the 31st after a short month instead of drifting.
export function occurrenceDate(r, i) {
  const e = r.every || 1;
  if (r.freq === 'weekly') return addDays(r.start, 7 * e * i);
  if (r.freq === 'monthly') return addMonths(r.start, e * i);
  return addMonths(r.start, 12 * e * i);
}

export function nextDate(r) {
  const d = occurrenceDate(r, r.seq || 0);
  return r.endDate && d > r.endDate ? '' : d;
}

// The same bill+date gives the same transaction id on every device, so two devices posting it never duplicate.
export function occId(recId, date) {
  const str = recId + '|' + date;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57, h3 = 0x9e3779b9, h4 = 0x85ebca6b;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
    h3 = Math.imul(h3 ^ c, 2246822519); h4 = Math.imul(h4 ^ c, 3266489917);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909);
  h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
  h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = [h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${'89ab'[parseInt(hex[16], 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function occTx(state, r, date, accountId) {
  const acc = (state.accounts || []).find((a) => a.id === accountId && !a.deleted);
  return {
    id: occId(r.id, date), type: r.kind, amount: r.amount, categoryId: r.categoryId || '',
    accountId: acc ? acc.id : fallbackAccountId(state), date,
    note: (r.note ? `${r.title} · ${r.note}` : r.title).slice(0, 200),
  };
}

// Post every automatic occurrence that has come due (catching up if the app was closed for a while).
// Returns { state, posted } where posted is how many transactions were added.
export function runAutoRecurring(state, today = todayStr()) {
  let st = state, posted = 0;
  for (const r0 of live(state.recurring || [])) {
    if (r0.mode !== 'auto' || r0.active === false) continue;
    let r = r0, seq = r0.seq || 0, guard = 0;
    while (guard++ < 400) {
      const d = occurrenceDate({ ...r, seq }, seq);
      if (d > today || (r.endDate && d > r.endDate)) break;
      const id = occId(r.id, d);
      if (!(st.transactions || []).some((t) => t.id === id)) { // an existing (even deleted) one means it was already handled
        st = { ...st, transactions: upsert(st.transactions, occTx(st, r, d, r.accountId)) };
        posted++;
      }
      seq++;
    }
    if (seq !== (r0.seq || 0)) st = { ...st, recurring: upsert(st.recurring, { ...r0, seq }) };
  }
  return { state: st, posted };
}

// Bills the user pays by hand (and heads-ups for automatic ones) that are overdue, due today or due within their reminder window.
export function dueItems(state, today = todayStr()) {
  const out = [];
  for (const r of live(state.recurring || [])) {
    if (r.active === false) continue;
    const date = nextDate(r);
    if (!date) continue;
    const days = daysBetween(today, date);
    if (days > (r.remind ?? 3)) continue;
    if (r.mode === 'auto' && days < 0) continue;
    out.push({ rec: r, date, days, status: days < 0 ? 'overdue' : days === 0 ? 'today' : 'soon' });
  }
  return out.sort((a, b) => a.days - b.days || a.rec.title.localeCompare(b.rec.title));
}

// The user presses Pay / Receive: post the due occurrence from the chosen account and move to the next one.
export function payRecurring(state, recId, { accountId, amount, date } = {}) {
  const r = (state.recurring || []).find((x) => x.id === recId && !x.deleted);
  const due = r && nextDate(r);
  if (!due) return state;
  const t = occTx(state, { ...r, amount: Number.isSafeInteger(amount) && amount > 0 ? amount : r.amount }, due, accountId || r.accountId);
  if (isValidDate(date)) t.date = date;
  return { ...state, transactions: upsert(state.transactions, t), recurring: upsert(state.recurring, { ...r, seq: (r.seq || 0) + 1 }) };
}

export function skipRecurring(state, recId) {
  const r = (state.recurring || []).find((x) => x.id === recId && !x.deleted);
  if (!r || !nextDate(r)) return state;
  return { ...state, recurring: upsert(state.recurring, { ...r, seq: (r.seq || 0) + 1 }) };
}

export function removeRecurring(state, recId) {
  return { ...state, recurring: remove(state.recurring || [], recId) };
}

// ---------- saving goals ----------

export function cleanGoal(g) {
  if (!g || !UUIDISH(g.id)) return null;
  if (!Number.isSafeInteger(g.target) || g.target <= 0) return null;
  const name = typeof g.name === 'string' ? g.name.trim().slice(0, 60) : '';
  if (!name || !isValidDate(g.start) || !isValidDate(g.end) || g.end < g.start) return null;
  const contributions = (Array.isArray(g.contributions) ? g.contributions : [])
    .filter((c) => c && Number.isSafeInteger(c.amount) && c.amount > 0 && isValidDate(c.date))
    .map((c) => ({ id: typeof c.id === 'string' && c.id ? c.id.slice(0, 40) : uid(), date: c.date, amount: c.amount, accountId: UUIDISH(c.accountId) ? c.accountId : '', note: typeof c.note === 'string' ? c.note.slice(0, 120) : '' }));
  return {
    id: g.id, name, target: g.target, start: g.start, end: g.end,
    every: Number.isSafeInteger(g.every) && g.every >= 1 && g.every <= 365 ? g.every : 1,
    note: typeof g.note === 'string' ? g.note.slice(0, 200) : '',
    contributions,
    updatedAt: Number.isFinite(g.updatedAt) ? g.updatedAt : 0,
    ...(g.deleted ? { deleted: true } : {}),
  };
}

export const goalSaved = (g) => (g.contributions || []).reduce((n, c) => n + c.amount, 0);
export const goalRemaining = (g) => Math.max(0, g.target - goalSaved(g));
export const goalPct = (g) => Math.min(100, Math.floor((goalSaved(g) * 100) / g.target));
export const goalAssigned = (state) => live(state.goals || []).reduce((n, g) => n + goalSaved(g), 0);

// The plan: the target split evenly into payments from start to end (both included). `every` is the gap in days between
// payments: 1 = daily, 7 = weekly, or any custom number of days. A payment becomes due on the first day of its period.
export function goalPlan(g, today = todayStr()) {
  const every = Math.max(1, g.every || 1);
  const days = daysBetween(g.start, g.end) + 1;
  const periods = Math.ceil(days / every);
  const pay = Math.ceil(g.target / periods);
  const saved = goalSaved(g), remaining = goalRemaining(g);
  const started = today >= g.start;
  const elapsed = !started ? 0 : Math.min(periods, Math.floor(daysBetween(g.start, today) / every) + 1); // payments that should be made by today
  const daysLeft = today > g.end ? 0 : Math.max(0, daysBetween(today < g.start ? g.start : today, g.end) + 1);
  const shouldHave = Math.min(g.target, pay * elapsed);
  const dueToday = remaining > 0 && started && today <= g.end ? Math.min(remaining, Math.max(0, shouldHave - saved)) : 0;
  const paidToday = (g.contributions || []).filter((c) => c.date === today).reduce((n, c) => n + c.amount, 0);
  const diff = saved - shouldHave; // + ahead, - behind
  let status = 'ontrack';
  if (remaining === 0) status = 'done';
  else if (!started) status = 'upcoming';
  else if (today > g.end) status = 'ended';
  else if (diff < 0 && dueToday > pay) status = 'behind';
  else if (diff >= pay) status = 'ahead';
  const nextOn = remaining > 0 && elapsed < periods ? addDays(g.start, elapsed * every) : '';
  return {
    days, every, periods, pay, daily: pay, saved, remaining, elapsed, daysLeft, shouldHave, dueToday, paidToday, diff, status, nextOn,
    behindBy: remaining > 0 && started ? Math.max(0, shouldHave - saved) : 0,
    perDayNow: daysLeft > 0 ? Math.ceil(remaining / daysLeft) : remaining,
  };
}

// Money set aside in each account (payments made from it).
export function goalAssignedByAccount(state) {
  const m = new Map();
  for (const g of live(state.goals || [])) for (const c of g.contributions) if (c.accountId) m.set(c.accountId, (m.get(c.accountId) || 0) + c.amount);
  return m;
}

export function addGoalContribution(state, goalId, c) {
  const g = (state.goals || []).find((x) => x.id === goalId && !x.deleted);
  if (!g || !Number.isSafeInteger(c.amount) || c.amount <= 0 || !isValidDate(c.date)) return state;
  const amount = Math.min(c.amount, goalRemaining(g));
  if (amount <= 0) return state;
  const acc = (state.accounts || []).find((a) => a.id === c.accountId && !a.deleted);
  return { ...state, goals: upsert(state.goals, { ...g, contributions: [...g.contributions, { id: uid(), date: c.date, amount, accountId: acc ? acc.id : '', note: (c.note || '').slice(0, 120) }] }) };
}

export function removeGoalContribution(state, goalId, contributionId) {
  const g = (state.goals || []).find((x) => x.id === goalId && !x.deleted);
  if (!g) return state;
  return { ...state, goals: upsert(state.goals, { ...g, contributions: g.contributions.filter((c) => c.id !== contributionId) }) };
}

export function removeGoal(state, goalId) {
  return { ...state, goals: remove(state.goals || [], goalId) };
}

// ---------- wallets (accounts) ----------

export function liveAccounts(state) {
  return live(state.accounts || [])
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// Where a transaction with no (or a deleted) wallet is counted: the default wallet, else the first one.
export function fallbackAccountId(state) {
  const accs = liveAccounts(state);
  return accs.find((a) => a.id === DEFAULT_ACCOUNT_ID)?.id || accs[0]?.id || '';
}

export function accountIdOf(state, t) {
  const a = (state.accounts || []).find((x) => x.id === t.accountId && !x.deleted);
  return a ? a.id : fallbackAccountId(state);
}

// Balance of a wallet = starting balance + all its income - all its expenses (all time).
// A user-uploaded logo is a small image stored inline as a data URL.
export const MAX_LOGO_CHARS = 60000;
export const validLogo = (v) => (typeof v === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= MAX_LOGO_CHARS ? v : '');

export function accountSummaries(state) {
  const accs = liveAccounts(state);
  const rows = new Map(accs.map((a) => [a.id, { id: a.id, name: a.name, institution: a.institution || '', logo: a.logo || '', opening: a.opening || 0, income: 0, expense: 0, count: 0, balance: 0 }]));
  for (const t of live(state.transactions)) {
    const r = rows.get(accountIdOf(state, t));
    if (r) r.count++;
    for (const [id, d] of accountDeltas(state, t)) {
      const x = rows.get(id);
      if (!x) continue;
      if (d >= 0) x.income += d;
      else x.expense -= d;
    }
  }
  const accounts = [...rows.values()];
  for (const r of accounts) r.balance = r.opening + r.income - r.expense;
  return { accounts, total: accounts.reduce((sum, r) => sum + r.balance, 0) };
}

// Net worth = everything in every account, plus money owed to me minus money I owe (for debts marked to count). Series values are the total at the end of each day / month bucket.
export function netWorthSeries(state, from, to, unit = unitFor(from, to)) {
  const opening = liveAccounts(state).reduce((sum, a) => sum + (a.opening || 0), 0);
  const events = [];
  for (const t of live(state.transactions)) {
    let d = 0;
    for (const [, delta] of accountDeltas(state, t)) d += delta;
    if (d) events.push([t.date, d]);
  }
  for (const d of live(state.debts || [])) {
    if (!d.inNetWorth) continue;
    const sign = d.kind === 'owed' ? 1 : -1;
    events.push([d.date, sign * d.total]);
    for (const p of d.payments || []) events.push([p.date, -sign * p.amount]);
  }
  events.sort((a, b) => a[0].localeCompare(b[0]));
  let i = 0;
  let run = opening;
  const upTo = (end) => {
    while (i < events.length && events[i][0] <= end) run += events[i++][1];
    return run;
  };
  const start = upTo(addDays(from, -1));
  const keys = bucketKeys(from, to, unit);
  const values = keys.map((k) => upTo(unit === 'day' ? k : `${k}-99`));
  return { start, values, keys };
}

// Deleting a wallet also deletes the transactions counted in it, so totals stay truthful.
export function removeAccount(state, id) {
  const t = now();
  const hit = live(state.transactions).filter((x) => accountIdOf(state, x) === id || (x.type === 'transfer' && (x.toAccountId === id || x.feeAccountId === id)));
  const links = new Set(hit.map((x) => x.transferId).filter(Boolean));
  const doomed = new Set([...hit, ...live(state.transactions).filter((x) => x.transferId && links.has(x.transferId))].map((x) => x.id));
  return {
    ...state,
    accounts: remove(state.accounts, id),
    transactions: state.transactions.map((x) => (doomed.has(x.id) ? { ...x, deleted: true, updatedAt: t } : x)),
  };
}

// ---------- analytics ----------

// ['2026-06', ..., '2026-11'] : `count` months ending at endKey, oldest first.
// ---------- date-range analytics (Insights: day / week / month / custom) ----------

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  const t = (x) => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}

// Short ranges are shown day by day, long ones month by month.
export const unitFor = (from, to) => (daysBetween(from, to) + 1 <= 62 ? 'day' : 'month');

export function bucketKeys(from, to, unit = unitFor(from, to)) {
  const out = [];
  if (unit === 'day') {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  } else {
    const end = monthKey(to);
    for (let k = monthKey(from); k <= end; k = shiftMonth(k, 1)) out.push(k);
  }
  return out;
}

const inRange = (t, from, to) => t.date >= from && t.date <= to;

export function rangeSeries(state, from, to, unit = unitFor(from, to)) {
  const keys = bucketKeys(from, to, unit);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const rows = keys.map((key) => ({ key, income: 0, expense: 0, net: 0 }));
  for (const t of live(state.transactions)) {
    if (!inRange(t, from, to)) continue;
    const i = idx.get(unit === 'day' ? t.date : monthKey(t.date));
    if (i === undefined) continue;
    const f = flow(t);
    rows[i].income += f.income;
    rows[i].expense += f.expense;
  }
  for (const r of rows) r.net = r.income - r.expense;
  return rows;
}

export function balanceBeforeDate(state, from) {
  let sum = 0;
  for (const t of live(state.transactions)) if (t.date < from) sum += netOf(t);
  return sum;
}

export function categoryTotalsRange(state, from, to, type = 'expense') {
  const names = new Map(state.categories.map((c) => [c.id, c.name]));
  const totals = new Map();
  for (const t of live(state.transactions)) {
    if (!inRange(t, from, to)) continue;
    const f = flow(t);
    const amt = type === 'income' ? f.income : f.expense;
    if (amt <= 0) continue;
    const key = f.feeOnly ? FEE_CAT : t.categoryId;
    totals.set(key, (totals.get(key) || 0) + amt);
  }
  return [...totals].map(([id, total]) => ({ id, name: id === FEE_CAT ? FEE_NAME : names.get(id) || 'Uncategorized', total })).sort((a, b) => b.total - a.total);
}

export function monthsEnding(endKey, count) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) out.push(shiftMonth(endKey, -i));
  return out;
}

export function monthlySeries(state, months) {
  const idx = new Map(months.map((m, i) => [m, i]));
  const rows = months.map((month) => ({ month, income: 0, expense: 0, net: 0 }));
  for (const t of live(state.transactions)) {
    const i = idx.get(monthKey(t.date));
    if (i === undefined) continue;
    const f = flow(t);
    rows[i].income += f.income;
    rows[i].expense += f.expense;
  }
  for (const r of rows) r.net = r.income - r.expense;
  return rows;
}

// Net of everything dated before `firstMonth` (the starting point of a running balance).
export function balanceBefore(state, firstMonth) {
  let sum = 0;
  for (const t of live(state.transactions)) {
    if (monthKey(t.date) < firstMonth) sum += netOf(t);
  }
  return sum;
}

export function categoryTotals(state, months, type = 'expense') {
  const inRange = new Set(months);
  const names = new Map(state.categories.map((c) => [c.id, c.name]));
  const totals = new Map();
  for (const t of live(state.transactions)) {
    if (!inRange.has(monthKey(t.date))) continue;
    const f = flow(t);
    const amt = type === 'income' ? f.income : f.expense;
    if (amt <= 0) continue;
    const key = f.feeOnly ? FEE_CAT : t.categoryId;
    totals.set(key, (totals.get(key) || 0) + amt);
  }
  return [...totals]
    .map(([id, total]) => ({ id, name: id === FEE_CAT ? FEE_NAME : names.get(id) || 'Uncategorized', total }))
    .sort((a, b) => b.total - a.total);
}

// ---------- CSV ----------

const csvEscape = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCSV(state) {
  const cats = new Map(state.categories.map((c) => [c.id, c.name]));
  const accs = new Map((state.accounts || []).map((a) => [a.id, a.name]));
  const rows = live(state.transactions)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) =>
      [t.date, t.type, cats.get(t.categoryId) || '', fromMinor(t.amount), t.note, accs.get(accountIdOf(state, t)) || '', t.type === 'transfer' ? accs.get(liveAccountId(state, t.toAccountId)) || '' : '', t.type === 'transfer' && t.fee ? fromMinor(t.fee) : '', t.type === 'transfer' && t.fee ? accs.get(t.feeAccountId ? liveAccountId(state, t.feeAccountId) : accountIdOf(state, t)) || '' : '', t.transferId || '', t.transferId ? t.leg : '']
        .map(csvEscape)
        .join(','),
    );
  return ['date,type,category,amount,note,account,to_account,fee,fee_account,transfer_id,leg', ...rows].join('\n') + '\n';
}

export function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

// Returns { state, added, skipped }. Rows already present (same date/type/category/amount/note/wallet) are skipped.
// An optional "account" column puts each row in a wallet (created if it does not exist yet).
export function importCSV(state, text) {
  const rows = parseCSV(text);
  if (rows.length < 2) throw new Error('The CSV file has no data rows');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  const iDate = col('date');
  const iType = col('type');
  const iAmt = col('amount');
  if (iDate < 0 || iType < 0 || iAmt < 0) throw new Error('CSV needs the columns: date, type, amount (optional: category, note, account)');
  const iCat = col('category');
  const iNote = col('note');
  const iAcc = col('account');
  const iTo = col('to_account');
  const iFee = col('fee');
  const iFeeAcc = col('fee_account');
  const iTid = col('transfer_id');
  const iLeg = col('leg');

  let categories = state.categories.slice();
  let accounts = (state.accounts || []).slice();
  const catByKey = new Map(live(categories).map((c) => [`${c.type}:${c.name.toLowerCase()}`, c]));
  const accByName = new Map(live(accounts).map((a) => [a.name.toLowerCase(), a]));
  const accNameOf = (id) => (accounts.find((a) => a.id === id)?.name || '').toLowerCase();
  const defaultAcc = fallbackAccountId(state);
  const seen = new Set(
    live(state.transactions).map((t) => {
      const c = categories.find((x) => x.id === t.categoryId);
      const extra = t.type === 'transfer' ? [accNameOf(liveAccountId(state, t.toAccountId)), t.fee || 0, accNameOf(t.feeAccountId ? liveAccountId(state, t.feeAccountId) : accountIdOf(state, t))] : [];
      return [t.date, t.type, (c?.name || '').toLowerCase(), t.amount, t.note, accNameOf(accountIdOf(state, t)), ...extra, t.transferId || '', t.leg || ''].join('|');
    }),
  );
  const added = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const date = (r[iDate] || '').trim();
    const type = (r[iType] || '').trim().toLowerCase();
    const amount = toMinor(r[iAmt] || '');
    const catName = iCat >= 0 ? (r[iCat] || '').trim() : '';
    const note = iNote >= 0 ? (r[iNote] || '').trim() : '';
    const accName = iAcc >= 0 ? (r[iAcc] || '').trim() : '';
    if (!isValidDate(date) || (type !== 'income' && type !== 'expense' && type !== 'transfer') || !Number.isFinite(amount) || amount <= 0) {
      skipped++;
      continue;
    }
    const accIdByName = (name, fallback) => {
      if (!name) return fallback;
      let a = accByName.get(name.toLowerCase());
      if (!a) {
        a = { id: uid(), name: name.slice(0, 60), opening: 0, updatedAt: now() };
        accounts = [...accounts, a];
        accByName.set(name.toLowerCase(), a);
      }
      return a.id;
    };
    const accountId = accIdByName(accName, defaultAcc);
    let toAccountId = '';
    let fee = 0;
    let feeAccountId = '';
    if (type === 'transfer') {
      const toName = iTo >= 0 ? (r[iTo] || '').trim() : '';
      if (!toName) { skipped++; continue; }
      toAccountId = accIdByName(toName, '');
      const f = iFee >= 0 && (r[iFee] || '').trim() ? toMinor(r[iFee]) : 0;
      fee = Number.isFinite(f) && f > 0 ? f : 0;
      feeAccountId = fee > 0 ? accIdByName(iFeeAcc >= 0 ? (r[iFeeAcc] || '').trim() : '', accountId) : '';
    }
    const tid = iTid >= 0 ? (r[iTid] || '').trim() : '';
    const leg = iLeg >= 0 ? (r[iLeg] || '').trim() : '';
    const link = type !== 'transfer' && UUID_RE.test(tid) && ['out', 'in', 'fee'].includes(leg) ? { transferId: tid, leg } : {};
    const key = [date, type, catName.toLowerCase(), amount, note, accNameOf(accountId), ...(type === 'transfer' ? [accNameOf(toAccountId), fee, accNameOf(feeAccountId || accountId)] : []), link.transferId || '', link.leg || ''].join('|');
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    let categoryId = '';
    if (catName && type !== 'transfer') {
      const ck = `${type}:${catName.toLowerCase()}`;
      let c = catByKey.get(ck);
      if (!c) {
        c = { id: uid(), name: catName.slice(0, 60), type, budget: 0, updatedAt: now() };
        categories = [...categories, c];
        catByKey.set(ck, c);
      }
      categoryId = c.id;
    }
    added.push({ id: uid(), type, amount, categoryId, accountId, date, note: note.slice(0, 200), ...(type === 'transfer' ? { toAccountId, fee, feeAccountId } : {}), ...link, updatedAt: now() });
  }
  return { state: { ...state, categories, accounts, transactions: [...state.transactions, ...added] }, added: added.length, skipped };
}
