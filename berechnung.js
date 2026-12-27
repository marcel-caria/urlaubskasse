// Reine Berechnung ohne Oberfläche und Datenbank. Alle Beträge sind ganze Cent, damit keine
// Rundungsfehler entstehen.

// Liest deutsche Eingaben wie „12“, „12,5“, „12.50“ oder „1.234,56 €“. Liefert null, wenn ungültig.
export function parseAmount(text) {
  let s = text.replace(/[\s€]/g, '');
  if (s.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(s)) {
    if (!/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(s)) return null;
    s = s.replaceAll('.', '').replace(',', '.');
  }
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const formatAmount = cents => euro.format(cents / 100);

// Eine Ausgabe gilt für alle Teilnehmer oder nur für die Personen in der Liste sharedBy.
export const EVERYONE = 'all';

// Teilt eine Ausgabe auf die Beteiligten auf. „Für alle“ meint die aktuellen Teilnehmer: Wer später beitritt,
// trägt auch die früheren Ausgaben für alle mit. Bleiben Cent übrig (10,00 € durch 3), bekommt sie nicht
// immer dieselbe Person: Die ID der Ausgabe bestimmt, bei wem begonnen wird. So rechnen alle Geräte gleich.
export function splitExpense(expense, memberIds) {
  const ids = [...new Set(expense.sharedBy === EVERYONE ? memberIds : expense.sharedBy)].sort();
  const base = Math.floor(expense.amount / ids.length);
  const rest = expense.amount % ids.length;
  const start = [...expense.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % ids.length;
  const shares = new Map();
  ids.forEach((id, i) => {
    const position = (i - start + ids.length) % ids.length;
    shares.set(id, base + (position < rest ? 1 : 0));
  });
  return shares;
}

// Bezahlt, Anteil, Rückzahlungen und Saldo je Mitglied. Positiver Saldo: bekommt Geld zurück.
// Rückzahlungen verschieben nur Salden, denn dabei wird kein neues Geld ausgegeben.
// Auch Mitglieder, die es nicht mehr gibt, zählen mit, sonst ginge die Rechnung nicht auf.
export function computeBalances(memberIds, expenses, repayments) {
  const result = new Map();
  const entry = id => {
    if (!result.has(id)) result.set(id, { paid: 0, share: 0, repaid: 0, received: 0, balance: 0 });
    return result.get(id);
  };
  memberIds.forEach(entry);
  for (const expense of expenses) {
    entry(expense.paidBy).paid += expense.amount;
    for (const [id, share] of splitExpense(expense, memberIds)) entry(id).share += share;
  }
  for (const { from, to, amount } of repayments) {
    entry(from).repaid += amount;
    entry(to).received += amount;
  }
  for (const e of result.values()) e.balance = e.paid - e.share + e.repaid - e.received;
  return result;
}

// Ausgleich: Wer am meisten schuldet, zahlt an den, der am meisten bekommt. Das ergibt höchstens
// eine Überweisung weniger als Mitglieder.
export function computeTransfers(balances) {
  const open = [...balances].map(([id, b]) => ({ id, balance: b.balance }));
  const transfers = [];
  while (true) {
    open.sort((a, b) => a.balance - b.balance || (a.id < b.id ? -1 : 1));
    const debtor = open[0], creditor = open[open.length - 1];
    if (!debtor || debtor.balance >= 0) return transfers;
    const amount = Math.min(-debtor.balance, creditor.balance);
    transfers.push({ from: debtor.id, to: creditor.id, amount });
    debtor.balance += amount;
    creditor.balance -= amount;
  }
}
