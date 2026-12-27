// Prüft firestore.rules gegen den Emulator: npm run test:regeln
import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:8088/v1/projects/demo-urlaubskasse/databases/(default)/documents';
async function signUp() {
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
  const { idToken, localId } = await response.json();
  return { token: idToken, uid: localId };
}
// Mit diesem Token umgeht der Emulator alle Regeln.
const ADMIN = 'owner';
const { token, uid } = await signUp();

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

// Mehrere Schreibvorgänge in einem Schritt, wie beim Einlösen.
async function commit(auth, ...writes) {
  const response = await fetch(BASE + ':commit', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
    body: JSON.stringify({ writes: writes.map(([path, data]) => ({
      update: { name: BASE.slice(BASE.indexOf('projects/')) + path, fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)])) },
      updateMask: { fieldPaths: Object.keys(data) },
    })) }),
  });
  return response.status;
}
const redeem = (who, id) => commit(who.token,
  ['/unlocks/' + id, { usedBy: who.uid, usedName: 'Paul', usedAt: 2 }], ['/creators/' + who.uid, { unlock: id }]);

await request('PATCH', '/owners/' + uid, { code: 'test' }, ADMIN);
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

test('der Änderungszähler einer Kasse ist eine ganze Zahl', async () => {
  assert.equal(await request('PATCH', '/trips/t1', { ...trip, changes: 3 }), 200);
  assert.equal(await request('PATCH', '/trips/t1', { ...trip, changes: 'viele' }), 403);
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

test('Inhaber wird nur, wer den Code kennt', async () => {
  const other = await signUp();
  assert.equal(await request('PATCH', '/owners/' + other.uid, { code: 'geraten' }, other.token), 403);
  assert.equal(await request('GET', '/owners/' + uid, undefined, other.token), 403);
});

test('ein Freischaltlink erlaubt genau einer Person, Kassen anzulegen, bis er gelöscht wird', async () => {
  const run = Date.now(), link = 'u' + run, [paul, eva] = [await signUp(), await signUp()];
  const create = (who, n) => request('PATCH', `/trips/x${run}${n}`, trip, who.token);
  assert.equal(await create(paul, 1), 403);
  assert.equal(await request('PATCH', '/unlocks/' + link, { label: 'Paul', createdAt: 1 }, paul.token), 403);
  assert.equal(await request('PATCH', '/unlocks/' + link, { label: 'Paul', createdAt: 1 }), 200);
  assert.equal(await request('GET', '/unlocks', undefined, paul.token), 403);
  // ohne den Link zu verbrauchen, geht es nicht
  assert.equal(await commit(paul.token, ['/creators/' + paul.uid, { unlock: link }]), 403);
  assert.deepEqual((await Promise.all([redeem(paul, link), redeem(eva, link)])).filter(s => s === 200).length, 1);
  const [winner, loser] = await create(paul, 2) === 200 ? [paul, eva] : [eva, paul];
  assert.equal(await create(winner, 3), 200);
  assert.equal(await create(loser, 4), 403);
  assert.equal(await redeem(loser, link), 403);
  assert.equal(await commit(loser.token, ['/creators/' + loser.uid, { unlock: link }]), 403);
  // beitreten und eintragen dürfen alle
  assert.equal(await request('PATCH', `/trips/x${run}3/members/m`, { name: 'Eva', createdAt: 1 }, loser.token), 200);
  assert.equal(await request('DELETE', '/unlocks/' + link, undefined, winner.token), 403);
  assert.equal(await request('DELETE', '/unlocks/' + link), 200);
  assert.equal(await create(winner, 5), 403);
});
