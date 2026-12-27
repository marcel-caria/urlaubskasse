import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, splitExpense, computeBalances, computeTransfers } from '../berechnung.js';

const expense = (id, amount, paidBy, sharedBy) => ({ id, amount, paidBy, sharedBy });
const sum = values => [...values].reduce((a, b) => a + b, 0);

test('liest deutsche und englische Betragseingaben', () => {
  const valid = { '12': 1200, '12,5': 1250, '12,50 €': 1250, '12.50': 1250, '1.234,56': 123456, '1.234': 123400, '0,07': 7, '1234,5': 123450 };
  for (const [text, cents] of Object.entries(valid)) assert.equal(parseAmount(text), cents, text);
  for (const text of ['', '0', '0,00', '-5', 'abc', '1,234', '12,345', '1,2,3', '12.', '1.23,4', '99999999']) assert.equal(parseAmount(text), null, text);
});

test('verteilt übrige Cent, ohne dass die Summe abweicht', () => {
  const shares = splitExpense(expense('x', 1000, 'a', ['a', 'b', 'c']));
  assert.deepEqual([...shares.values()].sort(), [333, 333, 334]);
});

test('übrige Cent treffen je nach Ausgabe andere Personen', () => {
  const unlucky = new Set(['x', 'y', 'z'].map(id =>
    [...splitExpense(expense(id, 1000, 'a', ['a', 'b', 'c']))].find(([, share]) => share === 334)[0]));
  assert.equal(unlucky.size, 3);
});

test('nur Beteiligte tragen eine Ausgabe', () => {
  const b = computeBalances(['a', 'b', 'c'], [expense('1', 6000, 'a', ['a', 'b', 'c']), expense('2', 3000, 'b', ['b', 'c'])], []);
  assert.deepEqual(b.get('a'), { paid: 6000, share: 2000, repaid: 0, received: 0, balance: 4000 });
  assert.deepEqual(b.get('b'), { paid: 3000, share: 3500, repaid: 0, received: 0, balance: -500 });
  assert.deepEqual(b.get('c'), { paid: 0, share: 3500, repaid: 0, received: 0, balance: -3500 });
  assert.deepEqual(computeTransfers(b), [{ from: 'c', to: 'a', amount: 3500 }, { from: 'b', to: 'a', amount: 500 }]);
});

test('eine Rückzahlung gleicht Salden aus, ohne Ausgaben oder Anteile zu ändern', () => {
  const expenses = [expense('1', 6000, 'a', ['a', 'b', 'c'])];
  const partly = computeBalances(['a', 'b', 'c'], expenses, [{ from: 'b', to: 'a', amount: 1500 }]);
  assert.deepEqual(partly.get('a'), { paid: 6000, share: 2000, repaid: 0, received: 1500, balance: 2500 });
  assert.deepEqual(partly.get('b'), { paid: 0, share: 2000, repaid: 1500, received: 0, balance: -500 });
  const settled = computeBalances(['a', 'b', 'c'], expenses, [{ from: 'b', to: 'a', amount: 2000 }, { from: 'c', to: 'a', amount: 2000 }]);
  assert.deepEqual(computeTransfers(settled), []);
  const tooMuch = computeBalances(['a', 'b'], [], [{ from: 'b', to: 'a', amount: 100 }]);
  assert.deepEqual(computeTransfers(tooMuch), [{ from: 'a', to: 'b', amount: 100 }]);
});

test('wer später beitritt, trägt Ausgaben für alle mit, aber nicht die für bestimmte Personen', () => {
  const expenses = [expense('1', 6000, 'a', 'all'), expense('2', 1000, 'a', ['a', 'b'])];
  assert.equal(computeBalances(['a', 'b'], expenses, []).get('b').balance, -3500);
  const later = computeBalances(['a', 'b', 'c'], expenses, []);
  assert.equal(later.get('b').balance, -2500);
  assert.equal(later.get('c').balance, -2000);
});

test('entfernte Mitglieder zählen weiter mit', () => {
  const b = computeBalances(['a'], [expense('1', 1000, 'a', ['a', 'weg'])], []);
  assert.equal(b.get('weg').balance, -500);
});

test('ohne Ausgaben gibt es nichts auszugleichen', () => {
  assert.deepEqual(computeTransfers(computeBalances(['a', 'b'], [], [])), []);
  assert.deepEqual(computeTransfers(computeBalances([], [], [])), []);
});

test('zufällige Kassen: Salden ergeben null und der Ausgleich geht genau auf', () => {
  for (let run = 0; run < 500; run++) {
    const ids = Array.from({ length: 1 + Math.floor(Math.random() * 9) }, (_, i) => 'm' + i);
    const pick = () => ids[Math.floor(Math.random() * ids.length)];
    const expenses = Array.from({ length: 20 }, (_, i) =>
      expense('e' + run + i, 1 + Math.floor(Math.random() * 50000), pick(), i % 2 ? 'all' : [pick(), pick(), pick()]));
    const repayments = Array.from({ length: 5 }, () => ({ from: pick(), to: pick(), amount: 1 + Math.floor(Math.random() * 5000) }));
    const balances = computeBalances(ids, expenses, repayments);
    assert.equal(sum([...balances.values()].map(b => b.balance)), 0);
    const transfers = computeTransfers(balances);
    assert.ok(transfers.length < ids.length);
    const open = new Map([...balances].map(([id, b]) => [id, b.balance]));
    for (const t of transfers) {
      assert.ok(t.amount > 0);
      open.set(t.from, open.get(t.from) + t.amount);
      open.set(t.to, open.get(t.to) - t.amount);
    }
    assert.ok([...open.values()].every(v => v === 0));
  }
});
