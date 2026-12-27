// Prüft firestore.rules gegen den Emulator: npm run test:regeln
import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:8088/v1/projects/demo-urlaubskasse/databases/(default)/documents';
const signUp = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo',
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
const token = (await signUp.json()).idToken;

const encode = v => typeof v === 'string' ? { stringValue: v }
  : Array.isArray(v) ? { arrayValue: { values: v.map(encode) } }
  : Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
async function request(method, path, data, auth = token) {
  const response = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: 'Bearer ' + auth }) },
    body: data && JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)])) }),
  });
  return response.status;
}

const trip = { name: 'Kroatien', createdAt: 1 };
const expense = { title: 'Eis', amount: 1250, date: '2027-07-01', time: '14:30', paidBy: 'a', sharedBy: ['a', 'b'], createdAt: 1 };

test('mit Anmeldung und ID lässt sich eine Kasse nutzen', async () => {
  assert.equal(await request('PATCH', '/trips/t1', trip), 200);
  assert.equal(await request('PATCH', '/trips/t1/members/a', { name: 'Anna', createdAt: 1 }), 200);
  assert.equal(await request('PATCH', '/trips/t1/expenses/e1', expense), 200);
  assert.equal(await request('PATCH', '/trips/t1/expenses/e1', { ...expense, sharedBy: 'all' }), 200);
  assert.equal(await request('GET', '/trips/t1'), 200);
  assert.equal(await request('GET', '/trips/t1/expenses'), 200);
  assert.equal(await request('DELETE', '/trips/t1/expenses/e1'), 200);
});

test('Kassen lassen sich weder auflisten noch löschen', async () => {
  assert.equal(await request('GET', '/trips'), 403);
  assert.equal(await request('DELETE', '/trips/t1'), 403);
});

test('ohne Anmeldung ist nichts erlaubt', async () => {
  assert.equal(await request('GET', '/trips/t1', undefined, null), 403);
  assert.equal(await request('PATCH', '/trips/t2', trip, null), 403);
});

test('ungültige Ausgaben werden abgelehnt', async () => {
  const invalid = [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, { amount: '5' }, { title: '' }, { title: 'x'.repeat(81) },
    { date: 'heute' }, { time: '' }, { time: '9:30' }, { time: 930 }, { sharedBy: [] }, { sharedBy: 'a' }, { extra: 1 }];
  for (const change of invalid) {
    assert.equal(await request('PATCH', '/trips/t1/expenses/e2', { ...expense, ...change }), 403, JSON.stringify(change));
  }
});

test('Rückzahlungen gehen nur an andere und nur mit gültigem Betrag', async () => {
  const repayment = { from: 'b', to: 'a', amount: 500, date: '2027-07-01', time: '14:30', createdAt: 1 };
  assert.equal(await request('PATCH', '/trips/t1/repayments/r1', repayment), 200);
  assert.equal(await request('GET', '/trips/t1/repayments'), 200);
  for (const change of [{ to: 'b' }, { to: '' }, { amount: 0 }, { amount: -5 }, { time: '' }, { extra: 1 }]) {
    assert.equal(await request('PATCH', '/trips/t1/repayments/r2', { ...repayment, ...change }), 403, JSON.stringify(change));
  }
  assert.equal(await request('GET', '/trips/t1/repayments', undefined, null), 403);
  assert.equal(await request('DELETE', '/trips/t1/repayments/r1'), 200);
});
