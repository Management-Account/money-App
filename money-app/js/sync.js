// Accounts + cloud sync against Supabase, using plain fetch (no extra libraries).
//
//  - Auth: Supabase Auth (GoTrue) endpoints  /auth/v1/*
//  - Data: Supabase PostgREST endpoints       /rest/v1/*   (protected by row-level security)
//
// The app stays offline-first: it always works from local data and syncs in the background.
import { mergeState, mergeCollections } from './store.js';
import * as config from './config.js'; // namespace import: an older config.js without newer settings still loads

const { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_EMAIL_DOMAIN } = config;

const BASE = String(SUPABASE_URL || '').replace(/\/+$/, '');
const ANON = String(SUPABASE_ANON_KEY || '');
export const cloudEnabled = Boolean(BASE && ANON);

const SESSION_KEY = 'pocketledger.session';
const OWNER_KEY = 'pocketledger.owner';

export const USERNAME_RE = /^[a-z0-9_-]{3,30}$/;
export const normalizeUsername = (u) => String(u || '').trim().toLowerCase();
export const usernameToEmail = (u) => `${normalizeUsername(u)}@${USERNAME_EMAIL_DOMAIN || 'pocketledger.app'}`;
export const displayName = (email) => String(email || '').split('@')[0];

// Turn Supabase's technical auth errors into messages a person can act on.
function friendly(e) {
  const m = String(e.message || '');
  if (/invalid login credentials/i.test(m)) return 'Wrong username or password.';
  if (/already registered|already exists/i.test(m)) return 'That username is already taken. Try another one.';
  if (/not confirmed/i.test(m)) return 'This project still requires email confirmation. In Supabase, turn off Authentication > Providers > Email > Confirm email.';
  if (/(email|address).*invalid|invalid.*(email|address)/i.test(m)) return 'Supabase rejected the internal address. Change USERNAME_EMAIL_DOMAIN in js/config.js to a real-looking domain.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/password/i.test(m) && /(weak|short|least|characters)/i.test(m)) return 'That password is too weak. Use at least 8 characters.';
  return m;
}

export class AuthError extends Error {}
export class NetworkError extends Error {}

// ---------- low-level http ----------

async function http(path, { method = 'GET', body, token, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        apikey: ANON,
        Authorization: `Bearer ${token || ANON}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new NetworkError('You appear to be offline.');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    let msg = data?.msg || data?.error_description || data?.message || data?.error || `Request failed (${res.status})`;
    if (['PGRST205', '42P01', 'PGRST204', '42703', '42P10', '42501'].includes(data?.code)) {
      msg += ' (Run the latest supabase/schema.sql in your Supabase SQL Editor. It is safe to run again on an existing project.)';
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- session storage ----------

function readSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    return s && s.access_token && s.refresh_token && s.user?.id ? s : null;
  } catch {
    return null;
  }
}

function writeSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked */
  }
}

function toSession(d) {
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: d.expires_at ? d.expires_at * 1000 : Date.now() + (d.expires_in || 3600) * 1000,
    user: { id: d.user.id, email: d.user.email },
  };
}

export const getSession = () => readSession();
export const getOwner = () => {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
};
export const setOwner = (id) => {
  try {
    if (id) localStorage.setItem(OWNER_KEY, id);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    /* ignore */
  }
};

let refreshing = null;
async function freshSession() {
  const s = readSession();
  if (!s) throw new AuthError('Please sign in.');
  if (s.expires_at - 60_000 > Date.now()) return s;
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const d = await http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } });
        const next = toSession(d);
        writeSession(next);
        return next;
      } catch (e) {
        if (e instanceof NetworkError) throw e;
        writeSession(null);
        throw new AuthError('Your session expired. Please sign in again.');
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

// ---------- account actions ----------

export async function signUp(username, password) {
  let d;
  try {
    d = await http('/auth/v1/signup', { method: 'POST', body: { email: usernameToEmail(username), password } });
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    throw new Error(friendly(e));
  }
  if (d?.access_token) {
    const session = toSession(d);
    writeSession(session);
    return session;
  }
  // No session came back: the project still requires email confirmation (or the name is taken).
  throw new Error(friendly({ message: 'not confirmed' }));
}

export async function signIn(username, password) {
  let d;
  try {
    d = await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: usernameToEmail(username), password } });
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    throw new Error(friendly(e));
  }
  const session = toSession(d);
  writeSession(session);
  return session;
}

export async function signOut() {
  const s = readSession();
  writeSession(null);
  if (s) {
    try {
      await http('/auth/v1/logout', { method: 'POST', token: s.access_token });
    } catch {
      /* already signed out locally */
    }
  }
}

export async function setPassword(password) {
  const s = await freshSession();
  try {
    await http('/auth/v1/user', { method: 'PUT', token: s.access_token, body: { password } });
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    throw new Error(friendly(e));
  }
}

// ---------- data sync ----------

async function rest(path, opts = {}) {
  const s = await freshSession();
  return http('/rest/v1/' + path, { ...opts, token: s.access_token });
}

async function fetchAll(table, pid) {
  const out = [];
  const filter = pid && scoped() ? `&profile_id=eq.${enc(pid)}` : '';
  for (let offset = 0; ; offset += 1000) {
    const rows = await rest(`${table}?select=*${filter}&order=id.asc&limit=1000&offset=${offset}`);
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

const fromCat = (r) => ({
  id: r.id, name: r.name, type: r.type, budget: Number(r.budget) || 0, emoji: r.emoji || '', color: r.color || '', updatedAt: Number(r.updated_at) || 0,
  ...(r.deleted ? { deleted: true } : {}),
});
const toCat = (c) => ({
  id: c.id, name: c.name, type: c.type, budget: c.budget || 0, emoji: c.emoji || '', color: c.color || '', updated_at: c.updatedAt || 0, deleted: !!c.deleted,
});
const fromAcc = (r) => ({
  id: r.id, name: r.name, opening: Number(r.opening) || 0, institution: r.institution || '', logo: r.logo || '', updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}),
});
const toAcc = (a) => ({ id: a.id, name: a.name, opening: a.opening || 0, institution: a.institution || '', logo: a.logo || '', updated_at: a.updatedAt || 0, deleted: !!a.deleted });
const fromTx = (r) => ({
  id: r.id, type: r.type, amount: Number(r.amount), categoryId: r.category_id || '', accountId: r.account_id || '', date: r.date, note: r.note || '',
  ...(r.type === 'transfer' ? { toAccountId: r.to_account_id || '', fee: Number(r.fee) || 0, feeAccountId: r.fee_account_id || '' } : {}),
  ...(r.transfer_id ? { transferId: r.transfer_id, leg: r.leg || '' } : {}),
  updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}),
});
const toTx = (t) => ({
  id: t.id, type: t.type, amount: t.amount, category_id: t.categoryId || '', account_id: t.accountId || '', date: t.date, note: t.note || '',
  to_account_id: t.toAccountId || '', fee: t.fee || 0, fee_account_id: t.feeAccountId || '', transfer_id: t.transferId || '', leg: t.leg || '',
  updated_at: t.updatedAt || 0, deleted: !!t.deleted,
});

const fromDebt = (r) => ({
  id: r.id, kind: r.kind, person: r.person, total: Number(r.total) || 0, date: r.date || '', due: r.due || '', note: r.note || '', inNetWorth: r.in_networth !== false,
  payments: Array.isArray(r.payments) ? r.payments : [], updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}),
});
const toDebt = (d) => ({
  id: d.id, kind: d.kind, person: d.person, total: d.total, date: d.date || '', due: d.due || '', note: d.note || '', in_networth: d.inNetWorth !== false,
  payments: d.payments || [], updated_at: d.updatedAt || 0, deleted: !!d.deleted,
});
const fromRec = (r) => ({
  id: r.id, kind: r.kind, title: r.title, amount: Number(r.amount) || 0, categoryId: r.category_id || '', accountId: r.account_id || '', freq: r.freq,
  every: Number(r.every) || 1, start: r.start_date || '', seq: Number(r.seq) || 0, endDate: r.end_date || '', mode: r.mode || 'manual', remind: r.remind ?? 3,
  note: r.note || '', active: r.active !== false, updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}),
});
const toRec = (r) => ({
  id: r.id, kind: r.kind, title: r.title, amount: r.amount, category_id: r.categoryId || '', account_id: r.accountId || '', freq: r.freq, every: r.every || 1,
  start_date: r.start, seq: r.seq || 0, end_date: r.endDate || '', mode: r.mode || 'manual', remind: r.remind ?? 3, note: r.note || '', active: r.active !== false,
  updated_at: r.updatedAt || 0, deleted: !!r.deleted,
});
const fromGoal = (r) => ({
  id: r.id, name: r.name, target: Number(r.target) || 0, start: r.start_date || '', end: r.end_date || '', every: Number(r.every) || 1, note: r.note || '',
  contributions: Array.isArray(r.contributions) ? r.contributions : [], updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}),
});
const toGoal = (g) => ({
  id: g.id, name: g.name, target: g.target, start_date: g.start, end_date: g.end, every: g.every || 1, note: g.note || '', contributions: g.contributions || [],
  updated_at: g.updatedAt || 0, deleted: !!g.deleted,
});
export const recurringTableMissing = { value: false };
export const goalsTableMissing = { value: false };

// Older projects may not have the debts table yet: sync everything else and report it instead of failing.
export const debtsTableMissing = { value: false };
const isMissingTable = (e, name = 'debts') => e && !(e instanceof NetworkError) && (e.status === 404 || new RegExp(name).test(e.message || ''));

// 'unknown' until the first sync, then 'on' (profiles table and profile_id columns exist) or 'legacy' (older schema:
// only the first profile syncs, as before).
export const familyMode = { value: 'unknown' };
const scoped = () => familyMode.value === 'on';
const enc = encodeURIComponent;

const fromProfile = (r) => ({ id: r.id, name: r.name, color: r.color || '', pin: r.pin || '', updatedAt: Number(r.updated_at) || 0, ...(r.deleted ? { deleted: true } : {}) });
const toProfile = (p) => ({ id: p.id, name: p.name, color: p.color || '', pin: p.pin || '', updated_at: p.updatedAt || 0, deleted: !!p.deleted });

// Merge the family list with the account's (newest edit per profile wins) and push back what is newer here.
export async function syncFamily(profiles) {
  let rows;
  try {
    rows = await fetchAll('profiles');
  } catch (e) {
    if (isMissingTable(e, 'profiles')) { familyMode.value = 'legacy'; return profiles; }
    throw e;
  }
  familyMode.value = 'on';
  const remote = rows.map(fromProfile);
  const merged = mergeCollections(profiles, remote);
  const seen = new Map(remote.map((r) => [r.id, r.updatedAt]));
  const newer = merged.filter((x) => !seen.has(x.id) || x.updatedAt > seen.get(x.id));
  if (newer.length) await push('profiles', newer.map(toProfile));
  return merged;
}

// Remove a deleted profile's rows from the account (best effort; the profile itself stays as a deleted marker).
export async function purgeProfileData(pid) {
  if (!scoped()) return;
  for (const t of ['transactions', 'accounts', 'categories', 'debts', 'recurring', 'goals', 'settings']) {
    try { await rest(`${t}?profile_id=eq.${enc(pid)}`, { method: 'DELETE' }); } catch (e) { if (e instanceof NetworkError) throw e; }
  }
}

async function push(table, rows, pid) {
  // Rows are keyed per user (and per profile once family profiles exist): built-in categories share ids between users.
  const withProfile = pid && scoped();
  const keys = table === 'profiles' ? 'user_id,id' : table === 'settings' ? (withProfile ? 'user_id,profile_id' : 'user_id') : withProfile ? 'user_id,profile_id,id' : 'user_id,id';
  for (let i = 0; i < rows.length; i += 500) {
    await rest(`${table}?on_conflict=${keys}`, {
      method: 'POST',
      body: rows.slice(i, i + 500).map((r) => (withProfile ? { ...r, profile_id: pid } : r)),
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
  }
}

// Pull the account's data, merge it with local data (newest edit per record wins), push back
// whatever is newer locally, and return the merged state.
export async function syncNow(state, pid = 'main') {
  if (familyMode.value === 'legacy' && pid !== 'main') return state; // older schema: only the first profile is saved to the account
  const [rc, ra, rt, rs, rd, rr, rg] = await Promise.all([
    fetchAll('categories', pid), fetchAll('accounts', pid), fetchAll('transactions', pid), rest(`settings?select=*${scoped() ? `&profile_id=eq.${enc(pid)}` : ''}`),
    fetchAll('debts', pid).catch((e) => { if (isMissingTable(e)) return null; throw e; }),
    fetchAll('recurring', pid).catch((e) => { if (isMissingTable(e, 'recurring')) return null; throw e; }),
    fetchAll('goals', pid).catch((e) => { if (isMissingTable(e, 'goals')) return null; throw e; }),
  ]);
  debtsTableMissing.value = rd === null;
  recurringTableMissing.value = rr === null;
  goalsTableMissing.value = rg === null;
  const remote = {
    categories: rc.map(fromCat),
    accounts: ra.map(fromAcc),
    transactions: rt.map(fromTx),
    debts: (rd || []).map(fromDebt),
    recurring: (rr || []).map(fromRec),
    goals: (rg || []).map(fromGoal),
    settings: rs[0] ? { currency: rs[0].currency, theme: rs[0].theme || undefined, graph: rs[0].graph || undefined, balance: rs[0].balance_style || undefined, accountList: rs[0].accounts_list || undefined, nav: rs[0].nav_style || undefined, intro: rs[0].intro_style || undefined, name: rs[0].display_name ?? undefined, avatar: rs[0].avatar ?? undefined, updatedAt: Number(rs[0].updated_at) || 0 } : undefined,
  };
  const merged = mergeState(state, remote);

  const newer = (list, remoteList) => {
    const seen = new Map(remoteList.map((r) => [r.id, r.updatedAt]));
    return list.filter((x) => !seen.has(x.id) || x.updatedAt > seen.get(x.id));
  };
  await push('categories', newer(merged.categories, remote.categories).map(toCat), pid);
  await push('accounts', newer(merged.accounts, remote.accounts).map(toAcc), pid);
  await push('transactions', newer(merged.transactions, remote.transactions).map(toTx), pid);
  if (rg !== null) await push('goals', newer(merged.goals, remote.goals).map(toGoal), pid);
  if (rr !== null) await push('recurring', newer(merged.recurring, remote.recurring).map(toRec), pid);
  if (rd !== null) await push('debts', newer(merged.debts, remote.debts).map(toDebt), pid);
  if (merged.settings.updatedAt > (remote.settings?.updatedAt ?? 0)) {
    await push('settings', [{ currency: merged.settings.currency, theme: merged.settings.theme || 'neon', graph: merged.settings.graph || 'classic', balance_style: merged.settings.balance || 'cards', accounts_list: merged.settings.accountList || 'hide', nav_style: merged.settings.nav || 'default', intro_style: merged.settings.intro || 'off', display_name: merged.settings.name || '', avatar: merged.settings.avatar || '', updated_at: merged.settings.updatedAt }], pid);
  }
  return merged;
}
