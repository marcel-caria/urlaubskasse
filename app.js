import { parseAmount, formatAmount, splitExpense, EVERYONE, computeBalances, computeTransfers } from './berechnung.js';
import { FIREBASE_CONFIG } from './firebase-config.js';

// Die SDK-Version muss mit der in sw.js übereinstimmen.
const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
// Lokal laufen Anmeldung und Datenbank im Firebase-Emulator (npm start), nie gegen das echte Projekt.
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

const $ = id => document.getElementById(id);

// Baut ein Element. Texte werden nie als HTML eingesetzt, denn sie stammen von anderen Benutzern.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') el.className = value;
    else if (key.startsWith('aria-')) el.setAttribute(key, value);
    else el[key] = value;
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

function loadLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidePopover();
  $('toast').showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').hidePopover(), 4000);
}

// ---------- Firebase ----------

let fb = null;
let fbLoading = null;

function connectFirebase() {
  fbLoading ||= (async () => {
    if (!LOCAL && !FIREBASE_CONFIG.projectId) throw new Error('firebase-config.js ist noch nicht ausgefüllt');
    const [appMod, authMod, storeMod] = await Promise.all([
      import(FIREBASE_SDK + 'firebase-app.js'),
      import(FIREBASE_SDK + 'firebase-auth.js'),
      import(FIREBASE_SDK + 'firebase-firestore.js'),
    ]);
    const app = appMod.getApps()[0]
      || appMod.initializeApp(LOCAL ? { apiKey: 'demo', projectId: 'demo-urlaubskasse' } : FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);
    if (LOCAL && !auth.emulatorConfig) {
      authMod.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    }
    await auth.authStateReady();
    if (!auth.currentUser) await authMod.signInAnonymously(auth);
    // Der dauerhafte Zwischenspeicher zeigt die Kasse ohne Netz an und sendet Eingaben später nach.
    const db = storeMod.initializeFirestore(app, {
      localCache: storeMod.persistentLocalCache({ tabManager: storeMod.persistentMultipleTabManager() }),
    });
    if (LOCAL) storeMod.connectFirestoreEmulator(db, '127.0.0.1', 8088);
    fb = { ...storeMod, db, uid: auth.currentUser.uid };
  })().catch(e => { fbLoading = null; throw e; });
  return fbLoading;
}

const tripDoc = id => fb.doc(fb.db, 'trips', id);
const collectionOf = kind => fb.collection(fb.db, 'trips', state.tripId, kind);

// Schreibt ohne auf den Server zu warten: Ohne Netz würde das Promise erst nach der Rückkehr des Netzes
// erfüllt. Die Änderung erscheint sofort aus dem Zwischenspeicher.
function write(promise) {
  promise.catch(e => {
    console.error(e);
    toast('Der Server hat die Änderung abgelehnt. Sie wurde zurückgenommen.');
  });
}

// Zählt mit jeder Änderung den Zähler der Kasse hoch. Daran erkennt die Startseite anderer Geräte,
// dass es etwas Neues gibt, ohne alle Einträge zu laden.
function writeChange(fill) {
  const batch = fb.writeBatch(fb.db);
  fill(batch);
  batch.update(tripDoc(state.tripId), { changes: fb.increment(1) });
  write(batch.commit());
}

// ---------- Zustand ----------

const state = {
  tripId: new URLSearchParams(location.search).get('kasse'),
  trip: null,       // { name }
  members: null,    // [{ id, name, createdAt }]
  expenses: null,   // [{ id, title, amount, date, time, paidBy, sharedBy, createdAt, pending }]
  repayments: null, // [{ id, from, to, amount, date, time, createdAt, pending }]
  synced: false,    // Stand vom Server bestätigt, nicht nur aus dem Zwischenspeicher
  problem: null,
  me: null,
  tab: 'expenses',
  showTrash: false,
};

const byCreation = (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
// Neueste zuerst, nach dem eingetragenen Zeitpunkt.
const byNewest = (a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? '') || byCreation(b, a);
const memberName = id => state.members.find(m => m.id === id)?.name ?? 'Entferntes Mitglied';
const isMember = id => state.members.some(m => m.id === id);

// Die eigene Kassenliste liegt nur in diesem Browser: { id, name, seen, trashedAt }. seen und trashedAt sind Stände
// des Änderungszählers: zuletzt gesehen und beim Verschieben in den Papierkorb.
const myTrips = () => loadLocal('uk-trips', []);
const inTrash = trip => trip.trashedAt !== undefined;

function updateTrip(id, change) {
  saveLocal('uk-trips', myTrips().map(t => t.id === id ? { ...t, ...change } : t));
}

// Wer die Kasse geöffnet vor sich hat, hat ihre Änderungen gesehen.
function markSeen() {
  if (state.trip && !document.hidden) updateTrip(state.tripId, { seen: state.trip.changes ?? 0 });
}
addEventListener('visibilitychange', markSeen);

// Der eigene Name gilt für alle Kassen in diesem Browser.
const myName = () => loadLocal('uk-name', '');
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

function setMe(id) {
  state.me = id;
  saveLocal('uk-me-' + state.tripId, id);
  saveLocal('uk-synced-name-' + state.tripId, myName());
  render();
}

// Übernimmt einen geänderten Namen in diese Kasse. Umbenannt wird nur ein Eintrag, der noch den alten eigenen
// Namen trägt. Wer beim Beitreten eine andere Person gewählt hat, benennt diese also nicht um.
function syncMyName() {
  const member = state.members.find(m => m.id === state.me);
  if (!member) return;
  if (!myName()) saveLocal('uk-name', member.name);
  const key = 'uk-synced-name-' + state.tripId;
  const oldName = loadLocal(key, myName());
  if (oldName !== myName() && member.name === oldName) {
    if (state.members.some(m => m.id !== member.id && sameName(m.name, myName()))) {
      toast(`„${myName()}“ gibt es in dieser Kasse schon. Du heißt hier weiter „${oldName}“.`);
      return;
    }
    write(fb.setDoc(fb.doc(collectionOf('members'), member.id), { name: myName(), createdAt: member.createdAt }));
  }
  saveLocal(key, myName());
}

async function openTrip() {
  state.me = loadLocal('uk-me-' + state.tripId, null);
  if (!state.me && !myName()) await askName('Du wurdest zu einer Kasse eingeladen.');
  render();
  try {
    await connectFirebase();
  } catch (e) {
    console.error(e);
    state.problem = !LOCAL && !FIREBASE_CONFIG.projectId
      ? 'Die App ist noch nicht mit Firebase verbunden (firebase-config.js).'
      : 'Keine Verbindung. Beim ersten Öffnen braucht die App Internet.';
    render();
    addEventListener('online', () => location.reload(), { once: true });
    return;
  }

  const failed = e => {
    console.error(e);
    state.problem = 'Die Kasse konnte nicht geladen werden.';
    render();
  };
  let nameSynced = false;
  const live = { includeMetadataChanges: true };
  fb.onSnapshot(tripDoc(state.tripId), live, snap => {
    state.synced = !snap.metadata.fromCache;
    if (snap.exists()) {
      state.trip = snap.data();
      state.problem = null;
      document.title = state.trip.name + ' – Urlaubskasse';
      // Öffnen holt die Kasse auch aus dem Papierkorb zurück.
      const { trashedAt, ...known } = myTrips().find(t => t.id === state.tripId) ?? {};
      saveLocal('uk-trips', [{ ...known, id: state.tripId, name: state.trip.name }, ...myTrips().filter(t => t.id !== state.tripId)]);
      markSeen();
    } else {
      state.problem = state.synced
        ? 'Diese Kasse gibt es nicht. Bitte prüfe den Link.'
        : 'Keine Verbindung. Diese Kasse wurde auf diesem Gerät noch nicht geladen.';
    }
    render();
  }, failed);
  fb.onSnapshot(collectionOf('members'), snap => {
    // Ein leerer Zwischenspeicher heißt nicht, dass die Kasse keine Mitglieder hat.
    if (snap.empty && snap.metadata.fromCache) return;
    state.members = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort(byCreation);
    if (!nameSynced) {
      nameSynced = true;
      syncMyName();
    }
    render();
  }, failed);
  for (const kind of ['expenses', 'repayments']) {
    fb.onSnapshot(collectionOf(kind), live, snap => {
      state[kind] = snap.docs.map(d => ({ id: d.id, ...d.data(), pending: d.metadata.hasPendingWrites }));
      render();
    }, failed);
  }
}

// ---------- Freischaltung ----------
// Kassen anlegen dürfen der Inhaber der App und wen er mit einem Einmal-Link freigeschaltet hat. Das prüft
// firestore.rules; hier wird nur ausgeblendet, was der Server ohnehin ablehnt.

const ownDoc = kind => fb.doc(fb.db, kind, fb.uid);
const mayCreate = () => ['owner', 'creator'].includes(loadLocal('uk-role', null));

async function fetchRole() {
  if ((await fb.getDocFromServer(ownDoc('owners'))).exists()) return 'owner';
  const creator = await fb.getDocFromServer(ownDoc('creators'));
  if (!creator.exists()) return 'guest';
  const unlock = await fb.getDocFromServer(fb.doc(fb.db, 'unlocks', creator.data().unlock));
  return unlock.exists() && unlock.data().usedBy === fb.uid ? 'creator' : 'guest';
}

// Ohne Netz gilt die zuletzt bekannte Rolle.
async function refreshRole() {
  const role = await fetchRole();
  if (role === loadLocal('uk-role', null)) return;
  saveLocal('uk-role', role);
  render();
}

// Geheime Links stehen hinter dem #, denn diesen Teil sendet der Browser nicht an den Webserver.
const secretFromUrl = kind => new RegExp('#' + kind + '=(\\w+)').exec(location.hash)?.[1];

async function becomeOwner(code) {
  try {
    await connectFirebase();
    if (!(await fb.getDocFromServer(ownDoc('owners'))).exists()) await fb.setDoc(ownDoc('owners'), { code });
    saveLocal('uk-role', 'owner');
    toast('Du kannst auf diesem Gerät jetzt Freunde freischalten.');
  } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied' ? 'Dieser Link ist ungültig.' : 'Keine Verbindung. Bitte öffne den Link noch einmal.');
  }
}

// Fragt vor dem Einlösen nach, damit bloßes Öffnen den Link nicht verbraucht.
async function redeemUnlock(id) {
  const show = (text, ...buttons) => $('main').replaceChildren(h('h1', {}, 'Urlaubskasse'),
    h('section', { class: 'card stack' }, h('p', { role: 'status' }, text), ...buttons));
  const showAndWait = (text, label) => new Promise(resolve =>
    show(text, h('button', { class: 'btn primary', onclick: resolve }, label)));
  const finish = text => showAndWait(text, 'Weiter');
  show('Lädt …');
  try {
    await connectFirebase();
    const ref = fb.doc(fb.db, 'unlocks', id);
    await refreshRole();
    if (mayCreate()) return await finish('Du kannst schon eigene Kassen anlegen. Der Link ist noch unbenutzt, wenn ihn niemand anderes eingelöst hat.');
    const unlock = await fb.getDocFromServer(ref);
    if (!unlock.exists()) return await finish('Dieser Link ist nicht mehr gültig.');
    if (unlock.data().usedBy) return await finish('Dieser Link wurde schon benutzt.');
    await showAndWait('Mit diesem Link kannst du eigene Kassen anlegen. Er funktioniert nur einmal und gilt nur für diesen Browser.', 'Freischalten');
    show('Lädt …');
    const batch = fb.writeBatch(fb.db);
    batch.update(ref, { usedBy: fb.uid, usedName: myName(), usedAt: Date.now() });
    batch.set(ownDoc('creators'), { unlock: id });
    await batch.commit();
    saveLocal('uk-role', 'creator');
    toast('Du kannst jetzt eigene Kassen anlegen.');
  } catch (e) {
    console.error(e);
    await finish(e.code === 'permission-denied' ? 'Dieser Link wurde gerade schon benutzt.'
      : 'Keine Verbindung. Bitte öffne den Link später noch einmal.');
  }
}

let unlocks = [];
let unlocksWatched = false;
function watchUnlocks() {
  if (unlocksWatched) return;
  unlocksWatched = true;
  fb.onSnapshot(fb.collection(fb.db, 'unlocks'), snap => {
    unlocks = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.createdAt - a.createdAt);
    renderUnlocks();
  }, e => console.error(e));
}

const shareUnlock = id => share({
  title: 'Urlaubskasse',
  text: 'Mit diesem Link kannst du eigene Urlaubskassen anlegen. Er funktioniert nur einmal:',
  url: location.origin + location.pathname + '#freischalten=' + id,
});

function renderUnlocks() {
  $('unlockList')?.replaceChildren(...unlocks.map(u => {
    const remove = h('button', { class: 'link', type: 'button' });
    armDelete(remove, u.usedBy ? 'sperren' : 'zurückziehen', () => write(fb.deleteDoc(fb.doc(fb.db, 'unlocks', u.id))));
    return h('li', { class: 'row' },
      h('span', {}, u.label, h('small', {}, u.usedBy ? 'eingelöst von ' + u.usedName : 'noch nicht eingelöst')),
      !u.usedBy && h('button', { class: 'link', type: 'button', onclick: () => shareUnlock(u.id) }, 'teilen'),
      remove);
  }));
}

function unlockSection() {
  const label = h('input', { maxLength: 30, autocomplete: 'off', placeholder: 'z. B. Paul' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true }, 'Bitte gib ein, für wen der Link ist.');
  const form = h('form', { class: 'card', noValidate: true },
    h('h2', {}, 'Freunde freischalten'),
    h('p', { class: 'muted' }, 'Wer einen Freischaltlink einlöst, kann eigene Kassen anlegen. Jeder Link funktioniert nur einmal.'),
    h('label', { class: 'field' }, 'Für wen ist der Link?', label),
    error, h('button', { class: 'btn primary' }, 'Freischaltlink erzeugen'),
    h('ul', { class: 'rows', id: 'unlockList' }));
  form.onsubmit = event => {
    event.preventDefault();
    error.hidden = !!label.value.trim();
    if (!fb || !label.value.trim()) return;
    const ref = fb.doc(fb.collection(fb.db, 'unlocks'));
    write(fb.setDoc(ref, { label: label.value.trim(), createdAt: Date.now() }));
    label.value = '';
    shareUnlock(ref.id);
  };
  return form;
}

// ---------- Anzeige ----------

function render() {
  const view = !state.tripId ? startView()
    : state.problem && !state.trip ? messageView(state.problem)
    : !state.trip || !state.members || !state.expenses || !state.repayments ? messageView('Lädt …')
    : !isMember(state.me) ? joinView()
    : tripView();
  $('main').replaceChildren(...view.filter(Boolean));
  renderUnlocks();
  renderTripList();
  if ($('membersDialog').open) renderMembersList();
}

const topBar = (...buttons) => h('nav', { class: 'topbar' },
  h('a', { href: location.pathname, class: 'btn' }, 'Andere Kassen'), ...buttons);

function messageView(text) {
  return [topBar(), h('h1', {}, 'Urlaubskasse'), h('p', { class: 'card' }, text)];
}

// Fragt beim ersten Start nach dem Namen und wartet auf die Antwort.
function askName(intro) {
  return new Promise(resolve => {
    const input = h('input', { maxLength: 30, autocomplete: 'off' });
    const error = h('p', { class: 'error', role: 'alert', hidden: true });
    const form = h('form', { class: 'card', noValidate: true },
      h('label', { class: 'field' }, 'Wie heißt du?', input),
      h('p', { class: 'muted' }, 'Die App merkt sich deinen Namen für alle Kassen.'),
      error, h('button', { class: 'btn primary' }, 'Weiter'));
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) {
        error.textContent = 'Bitte gib deinen Namen ein.';
        error.hidden = false;
        return;
      }
      saveLocal('uk-name', name);
      resolve();
    };
    $('main').replaceChildren(h('h1', {}, 'Urlaubskasse'), h('p', {}, intro), form);
    input.focus();
  });
}

// ---------- Kassenliste und Papierkorb ----------

// Beobachtet auf der Startseite nur den Änderungszähler jeder Kasse, auch im Papierkorb.
function watchTrips() {
  for (const { id } of myTrips()) {
    fb.onSnapshot(tripDoc(id), snap => {
      const trip = myTrips().find(t => t.id === id);
      if (!trip || !snap.exists()) return;
      const { name, changes = 0 } = snap.data();
      latestChanges.set(id, changes);
      // Ein noch unbekannter Stand gilt als gesehen, sonst wären anfangs alle Kassen markiert.
      const update = { name, seen: trip.seen ?? changes };
      if (inTrash(trip)) {
        update.trashedAt = trip.trashedAt ?? changes;
        if (changes > update.trashedAt) {
          update.trashedAt = undefined;
          toast(`In „${name}“ hat sich etwas geändert. Die Kasse ist wieder in deiner Liste.`);
        }
      }
      updateTrip(id, update);
      renderTripList();
    }, e => console.error(e));
  }
}
const latestChanges = new Map();
const hasNews = trip => latestChanges.get(trip.id) > (trip.seen ?? Infinity);

function trashIcon() {
  const template = document.createElement('template');
  template.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';
  return template.content;
}

// Die Kasse verschwindet nur aus der eigenen Liste. Für die anderen Teilnehmer ändert sich nichts.
function moveToTrash(trip) {
  updateTrip(trip.id, { trashedAt: latestChanges.get(trip.id) ?? null });
  renderTripList();
}

function restoreTrip(trip) {
  updateTrip(trip.id, { trashedAt: undefined });
  renderTripList();
}

function showTrash(show) {
  state.showTrash = show;
  render();
}

// Wird einzeln erneuert, damit eine Änderung von außen keine angefangene Eingabe auf der Startseite löscht.
function renderTripList() {
  const list = $('tripList');
  if (!list) return;
  const trips = myTrips(), trashed = trips.filter(inTrash), current = trips.filter(t => !inTrash(t));
  if (state.showTrash) {
    list.replaceChildren(trashed.length
      ? h('ul', { class: 'rows' }, trashed.map(t => h('li', { class: 'row' }, h('span', {}, t.name),
          h('button', { class: 'link', type: 'button', onclick: () => restoreTrip(t) }, 'Wiederherstellen'))))
      : h('p', { class: 'muted' }, 'Der Papierkorb ist leer.'));
    return;
  }
  list.hidden = !trips.length;
  list.replaceChildren(h('h2', {}, 'Deine Kassen'),
    current.length
      ? h('ul', { class: 'rows' }, current.map(t => h('li', { class: 'trip' },
          h('a', { class: hasNews(t) ? 'row news' : 'row', href: '?kasse=' + encodeURIComponent(t.id) },
            h('span', {}, t.name, hasNews(t) && h('span', { class: 'star', title: 'Neue Einträge', role: 'img', 'aria-label': 'Neue Einträge' }, ' ★'))),
          h('button', { class: 'icon', type: 'button', title: 'In den Papierkorb', 'aria-label': `„${t.name}“ in den Papierkorb`, onclick: () => moveToTrash(t) }, trashIcon()))))
      : h('p', { class: 'muted' }, 'Alle deine Kassen liegen im Papierkorb.'),
    trashed.length ? h('button', { class: 'btn', type: 'button', onclick: () => showTrash(true) }, `Papierkorb (${trashed.length})`) : '');
}

function trashView() {
  return [
    h('nav', { class: 'topbar' }, h('button', { class: 'btn', onclick: () => showTrash(false) }, 'Zurück')),
    h('h1', {}, 'Papierkorb'),
    h('p', { class: 'muted' }, 'Diese Kassen sind nur aus deiner Liste entfernt. Ändert sich etwas darin, kommen sie von selbst zurück.'),
    h('section', { class: 'card', id: 'tripList' }),
  ];
}

function startView() {
  if (state.showTrash) return trashView();
  const name = h('input', { maxLength: 60, autocomplete: 'off', placeholder: 'z. B. Kroatien 2027' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn primary' }, 'Kasse anlegen');
  const form = h('form', { class: 'card', noValidate: true },
    h('h2', {}, 'Neue Kasse'),
    h('label', { class: 'field' }, 'Name der Kasse', name),
    h('p', { class: 'muted' }, 'Danach verschickst du einen Link, über den die anderen beitreten.'),
    error, submit);
  const fail = text => { error.textContent = text; error.hidden = false; submit.disabled = false; };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!name.value.trim()) return fail('Bitte gib der Kasse einen Namen.');
    submit.disabled = true;
    try {
      await connectFirebase();
      await createTrip(name.value.trim());
    } catch (e) {
      console.error(e);
      fail(!LOCAL && !FIREBASE_CONFIG.projectId
        ? 'Die App ist noch nicht mit Firebase verbunden (firebase-config.js).'
        : e.code === 'permission-denied' ? 'Du bist nicht mehr dafür freigeschaltet, Kassen anzulegen.'
        : 'Das Anlegen hat nicht geklappt. Bist du online?');
    }
  };
  return [
    h('header', {}, h('h1', {}, 'Urlaubskasse'),
      h('p', { class: 'muted' }, `Du bist ${myName()} · `,
        h('button', { class: 'link', onclick: openNameDialog }, 'Namen ändern'))),
    h('section', { class: 'card', id: 'tripList' }),
    // Auf dem iPhone hat die App auf dem Startbildschirm einen eigenen Speicher, und Links öffnen sich in Safari.
    // Ohne dieses Feld käme man dort in keine bestehende Kasse.
    navigator.standalone && inviteForm(),
    mayCreate() ? form
      : loadLocal('uk-role', null) && h('p', { class: 'card muted' },
          'Neue Kassen kann nur anlegen, wer dafür freigeschaltet wurde. Einer bestehenden Kasse trittst du über den Einladungslink bei.'),
    loadLocal('uk-role', null) === 'owner' && unlockSection(),
  ];
}

function inviteForm() {
  const link = h('input', { type: 'url', autocomplete: 'off', placeholder: 'https://…' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true }, 'Das ist kein Link für die Urlaubskasse.');
  const form = h('form', { class: 'card', noValidate: true },
    h('h2', {}, 'Link öffnen'),
    h('label', { class: 'field' }, 'Link hier einfügen', link),
    error, h('button', { class: 'btn primary' }, 'Öffnen'));
  form.onsubmit = event => {
    event.preventDefault();
    const id = /[?&]kasse=(\w+)/.exec(link.value)?.[1];
    const secret = /#(freischalten|inhaber)=\w+/.exec(link.value)?.[0];
    if (id) location.search = '?kasse=' + id;
    else if (secret) location.hash = secret;
    else error.hidden = false;
  };
  return form;
}

// Wartet auf den Server, damit nur Links geteilt werden, die bei anderen auch funktionieren.
async function createTrip(name) {
  if (!navigator.onLine) throw new Error('offline');
  const trip = fb.doc(fb.collection(fb.db, 'trips'));
  const member = fb.doc(fb.collection(trip, 'members'));
  const now = Date.now();
  const batch = fb.writeBatch(fb.db);
  batch.set(trip, { name, createdAt: now });
  batch.set(member, { name: myName(), createdAt: now });
  await batch.commit();
  saveLocal('uk-me-' + trip.id, member.id);
  saveLocal('uk-synced-name-' + trip.id, myName());
  location.search = '?kasse=' + trip.id;
}

function joinView() {
  const existing = state.members.find(m => sameName(m.name, myName()));
  const others = state.members.filter(m => m !== existing);
  return [
    topBar(),
    h('h1', {}, state.trip.name),
    existing
      ? h('section', { class: 'card stack' },
          h('h2', {}, `„${existing.name}“ ist schon dabei. Bist du das?`),
          h('button', { class: 'btn primary', onclick: () => setMe(existing.id) }, 'Ja, das bin ich'),
          h('button', { class: 'btn', onclick: openNameDialog }, 'Nein, ich brauche einen anderen Namen'))
      : h('section', { class: 'card stack' },
          h('h2', {}, `Du trittst als „${myName()}“ bei`),
          h('p', { class: 'muted' }, 'Ausgaben für alle werden auch auf dich umgelegt, auch die bisherigen.'),
          h('button', { class: 'btn primary', onclick: joinTrip }, 'Beitreten'),
          h('button', { class: 'link', onclick: openNameDialog }, 'Namen ändern')),
    others.length > 0 && h('section', { class: 'card' },
      h('h2', {}, 'Du warst schon dabei, z. B. auf einem anderen Gerät?'),
      h('ul', { class: 'rows' }, others.map(m =>
        h('li', {}, h('button', { class: 'row', onclick: () => setMe(m.id) }, h('span', {}, m.name)))))),
  ];
}

function joinTrip() {
  if (state.members.length >= 50) return toast('Mehr als 50 Personen sind nicht möglich.');
  const ref = fb.doc(collectionOf('members'));
  writeChange(batch => batch.set(ref, { name: myName(), createdAt: Date.now() }));
  setMe(ref.id);
}

function signed(cents) {
  return (cents > 0 ? '+' : '') + formatAmount(cents);
}
const signClass = cents => cents > 0 ? 'plus' : cents < 0 ? 'minus' : '';

const currentBalances = () => computeBalances(state.members.map(m => m.id), state.expenses, state.repayments);

function tripView() {
  const tab = (id, label) => h('button', {
    class: 'btn', 'aria-pressed': state.tab === id, onclick: () => { state.tab = id; render(); },
  }, label);
  const views = { expenses: expensesView, settle: settleView, mine: myView };
  return [
    topBar(h('button', { class: 'btn', onclick: openMembersDialog }, 'Teilnehmer')),
    h('h1', {}, state.trip.name),
    !state.synced && h('p', { class: 'card note', role: 'status' },
      'Offline. Du kannst weiter eintragen, alles wird später gesendet.'),
    state.members.length === 1 && h('section', { class: 'card note stack' },
      h('p', {}, 'Noch bist du allein. Verschicke den Link, damit die anderen beitreten können.'),
      h('button', { class: 'btn primary', onclick: shareTrip }, 'Einladungslink teilen')),
    h('div', { class: 'tabs three' }, tab('expenses', 'Ausgaben'), tab('settle', 'Abrechnung'), tab('mine', 'Mein Stand')),
    ...views[state.tab](),
    state.tab === 'expenses' && h('button', { class: 'btn primary add', onclick: openNewEntryDialog }, '+ Eintrag'),
  ];
}

function myView() {
  const mine = currentBalances().get(state.me);
  const total = state.expenses.reduce((sum, e) => sum + e.amount, 0);
  const stat = (label, value, cls = '') => h('div', { class: cls }, h('span', { class: 'muted' }, label), h('strong', {}, value));
  return [h('section', { class: 'card stats' },
    h('div', { class: 'main' },
      h('span', { class: 'muted' }, mine.balance > 0 ? 'Du bekommst zurück' : mine.balance < 0 ? 'Du schuldest noch' : 'Du bist ausgeglichen'),
      h('strong', { class: signClass(mine.balance) }, signed(mine.balance))),
    stat('Du hast bezahlt', formatAmount(mine.paid)),
    stat('Dein Anteil', formatAmount(mine.share)),
    mine.repaid > 0 && stat('Du hast zurückgezahlt', formatAmount(mine.repaid)),
    mine.received > 0 && stat('Du hast zurückerhalten', formatAmount(mine.received)),
    stat('Ausgaben der ganzen Gruppe', formatAmount(total), 'total'))];
}

const dateFormat = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

function expensesView() {
  const rows = new Map([
    ...state.expenses.map(e => [e, expenseRow]),
    ...state.repayments.map(r => [r, repaymentRow]),
  ]);
  if (!rows.size) return [h('p', { class: 'card muted' }, 'Noch nichts eingetragen.')];
  const days = new Map();
  for (const e of [...rows.keys()].sort(byNewest)) {
    if (!days.has(e.date)) days.set(e.date, []);
    days.get(e.date).push(e);
  }
  return [...days].map(([date, entries]) => h('section', { class: 'card' },
    h('h2', {}, dateFormat.format(new Date(date))),
    h('ul', { class: 'rows' }, entries.map(e => rows.get(e)(e)))));
}

// Zwei Zeilen: oben Zweck, wer bezahlt hat und Betrag, darunter Uhrzeit, Beteiligte und eigener Anteil.
// Posten, die den eigenen Saldo nicht berühren, sind grau hinterlegt.
function entryRow(entry, { title, payer, details, share, concernsMe, onclick }) {
  return h('li', {}, h('button', { class: concernsMe ? 'entry' : 'entry other', onclick },
    h('span', { class: 'line' },
      h('span', { class: 'title' }, title),
      h('span', { class: 'payer' }, memberName(payer)),
      h('span', { class: 'amount' }, formatAmount(entry.amount))),
    h('span', { class: 'line small' },
      h('span', { class: 'time' }, entry.time ?? ''),
      details,
      h('span', { class: 'share' }, entry.pending ? 'Nicht gesendet' : share))));
}

function repaymentRow(r) {
  return entryRow(r, {
    title: 'Rückzahlung',
    payer: r.from,
    details: h('span', { class: 'title' }, 'an ' + memberName(r.to)),
    share: '',
    concernsMe: r.from === state.me || r.to === state.me,
    onclick: () => openRepaymentDialog(r),
  });
}

// Die namentlich genannten Personen einer Ausgabe.
const listedIn = expense => expense.sharedBy === EVERYONE ? [] : expense.sharedBy;

// Ein Kästchen pro Teilnehmer in der Reihenfolge der Teilnehmerliste, mit Haken für alle, die mitbezahlen.
function shareBoxes(expense) {
  const memberIds = state.members.map(m => m.id);
  const sharing = expense.sharedBy === EVERYONE ? memberIds : expense.sharedBy;
  return h('span', { class: memberIds.length > 12 ? 'boxes many' : 'boxes', role: 'img', 'aria-label': 'Beteiligt: ' + sharing.map(memberName).join(', ') },
    memberIds.map(id => h('span', { title: memberName(id) }, sharing.includes(id) ? '✓' : '')));
}

function expenseRow(e) {
  const myShare = splitExpense(e, state.members.map(m => m.id)).get(state.me);
  return entryRow(e, {
    title: e.title,
    payer: e.paidBy,
    details: shareBoxes(e),
    share: myShare == null ? 'ohne dich' : 'Anteil ' + formatAmount(myShare),
    concernsMe: myShare != null || e.paidBy === state.me,
    onclick: () => openExpenseDialog(e),
  });
}

function balanceDetails(b) {
  const parts = [`bezahlt ${formatAmount(b.paid)}`, `Anteil ${formatAmount(b.share)}`];
  if (b.repaid) parts.push(`zurückgezahlt ${formatAmount(b.repaid)}`);
  if (b.received) parts.push(`zurückerhalten ${formatAmount(b.received)}`);
  return parts.join(', ');
}

function settleView() {
  const balances = currentBalances();
  const transfers = computeTransfers(balances);
  return [
    h('section', { class: 'card' }, h('h2', {}, 'Wer ist im Plus, wer im Minus?'),
      h('ul', { class: 'rows' }, [...balances].map(([id, b]) => h('li', { class: 'row' },
        h('span', {}, memberName(id), h('small', {}, balanceDetails(b))),
        h('span', { class: 'amount ' + signClass(b.balance) }, signed(b.balance)))))),
    h('section', { class: 'card' }, h('h2', {}, 'So gleicht ihr aus'),
      transfers.length
        ? h('ul', { class: 'rows' }, transfers.map(t => h('li', { class: 'row' },
            h('span', {}, `${memberName(t.from)} zahlt an ${memberName(t.to)}`),
            h('span', { class: 'amount' }, formatAmount(t.amount)))))
        : h('p', { class: 'muted' }, 'Niemand schuldet etwas.')),
  ];
}

const shareTrip = () => share({
  title: state.trip.name,
  text: `Trag hier deine Ausgaben für „${state.trip.name}“ ein:`,
  url: location.origin + location.pathname + '?kasse=' + state.tripId,
});

async function share(content) {
  if (navigator.share) {
    try { await navigator.share(content); } catch {}
    return;
  }
  try {
    await navigator.clipboard.writeText(content.url);
    toast('Link kopiert');
  } catch {
    prompt('Link zum Teilen:', content.url);
  }
}

// ---------- Dialoge ----------

for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();

function showError(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

// Löschen braucht einen zweiten Tipp auf denselben Knopf.
function armDelete(button, label, action) {
  let armed = false;
  button.textContent = label;
  button.onclick = () => {
    if (armed) return action();
    armed = true;
    button.textContent = 'Wirklich?';
  };
}

function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function currentTime() {
  const d = new Date();
  return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
}

const amountInput = cents => (cents / 100).toFixed(2).replace('.', ',');

// Neue Einträge haben zwei Tabs. Beim Ändern bleibt die Art des Eintrags fest.
function openNewEntryDialog() {
  fillExpenseForm(null);
  fillRepaymentForm(null);
  showEntryForm('expense');
  $('entryHeading').textContent = 'Neuer Eintrag';
  $('entryTabs').hidden = false;
  $('entryDialog').showModal();
  $('expenseAmount').focus();
}

function openExpenseDialog(expense) {
  fillExpenseForm(expense);
  showEntryForm('expense');
  $('entryHeading').textContent = 'Ausgabe ändern';
  $('entryTabs').hidden = true;
  $('entryDialog').showModal();
}

function openRepaymentDialog(repayment) {
  fillRepaymentForm(repayment);
  showEntryForm('repayment');
  $('entryHeading').textContent = 'Rückzahlung ändern';
  $('entryTabs').hidden = true;
  $('entryDialog').showModal();
}

function showEntryForm(kind) {
  for (const k of ['expense', 'repayment']) {
    $(k + 'Form').hidden = k !== kind;
    $(k + 'Tab').setAttribute('aria-pressed', k === kind);
  }
}
$('expenseTab').onclick = () => showEntryForm('expense');
$('repaymentTab').onclick = () => showEntryForm('repayment');

// Eine neue Rückzahlung kommt immer vom Benutzer dieses Geräts, mit dem aktuellen Zeitpunkt.
function fillRepaymentForm(repayment) {
  const from = repayment?.from ?? state.me;
  const ids = [...new Set([...state.members.map(m => m.id), ...(repayment ? [repayment.to] : [])])].filter(id => id !== from);
  // Offene Beträge laut Abrechnung, als Vorschlag für eine neue Rückzahlung.
  const debts = new Map(repayment ? [] : computeTransfers(currentBalances()).filter(t => t.from === from).map(t => [t.to, t.amount]));
  $('repaymentToLabel').textContent = from === state.me ? 'Wem hast du Geld gegeben?' : `Wem hat ${memberName(from)} Geld gegeben?`;
  $('repaymentTo').replaceChildren(...ids.map(id => h('option', { value: id }, memberName(id))));
  $('repaymentTo').value = repayment?.to ?? [...debts.keys()][0] ?? ids[0] ?? '';
  showError('repaymentError', '');

  // Einen selbst eingetippten Betrag überschreibt der Vorschlag nicht.
  let typed = false;
  const suggest = () => {
    const debt = debts.get($('repaymentTo').value);
    if (!typed) $('repaymentAmount').value = debt ? amountInput(debt) : '';
    $('repaymentHint').textContent = debt ? `Laut Abrechnung offen: ${formatAmount(debt)}`
      : repayment ? '' : 'Laut Abrechnung schuldest du dieser Person nichts.';
  };
  $('repaymentAmount').oninput = () => { typed = true; };
  $('repaymentTo').onchange = suggest;
  if (repayment) {
    typed = true;
    $('repaymentAmount').value = amountInput(repayment.amount);
  }
  suggest();

  const ref = repayment ? fb.doc(collectionOf('repayments'), repayment.id) : fb.doc(collectionOf('repayments'));
  $('repaymentDelete').hidden = !repayment;
  armDelete($('repaymentDelete'), 'Löschen', () => {
    writeChange(batch => batch.delete(ref));
    $('entryDialog').close();
  });
  $('repaymentForm').onsubmit = event => {
    event.preventDefault();
    const data = {
      from,
      to: $('repaymentTo').value,
      amount: parseAmount($('repaymentAmount').value),
      date: repayment?.date ?? today(),
      time: repayment?.time ?? currentTime(),
      createdAt: repayment?.createdAt ?? Date.now(),
    };
    if (!data.to) return showError('repaymentError', 'Es gibt noch keine andere Person in dieser Kasse.');
    if (!data.amount) return showError('repaymentError', 'Bitte gib einen gültigen Betrag ein, z. B. 12,50.');
    writeChange(batch => batch.set(ref, data));
    $('entryDialog').close();
  };
}

function fillExpenseForm(expense) {
  // Auch entfernte Mitglieder anbieten, die in dieser Ausgabe noch vorkommen, sonst gingen sie beim Speichern verloren.
  const ids = [...new Set([...state.members.map(m => m.id), ...(expense ? [expense.paidBy, ...listedIn(expense)] : [])])];
  $('expenseAmount').value = expense ? amountInput(expense.amount) : '';
  $('expenseTitle').value = expense?.title ?? '';
  $('expenseDate').value = expense?.date ?? today();
  $('expenseTime').value = expense ? expense.time ?? '' : currentTime();
  $('expensePaidBy').replaceChildren(...ids.map(id => h('option', { value: id }, memberName(id))));
  $('expensePaidBy').value = expense?.paidBy ?? state.me;
  $('expenseSharedBy').replaceChildren(...ids.map(id => h('label', { class: 'check' },
    h('input', { type: 'checkbox', value: id, checked: !!expense && listedIn(expense).includes(id) }),
    h('span', {}, memberName(id)))));
  showError('expenseError', '');

  const forAll = !expense || expense.sharedBy === EVERYONE;
  $('sharedByAll').checked = forAll;
  $('sharedBySome').checked = !forAll;
  const sharedBy = () => $('sharedByAll').checked ? EVERYONE
    : [...$('expenseSharedBy').querySelectorAll('input:checked')].map(i => i.value);
  const showShare = () => {
    $('expenseSharedBy').hidden = $('sharedByAll').checked;
    const amount = parseAmount($('expenseAmount').value);
    const count = $('sharedByAll').checked ? state.members.length : sharedBy().length;
    $('expenseShare').textContent = amount && count ? `${amount % count ? 'etwa ' : ''}${formatAmount(amount / count)} pro Person` : '';
  };
  $('expenseForm').oninput = showShare;
  showShare();

  const ref = expense ? fb.doc(collectionOf('expenses'), expense.id) : fb.doc(collectionOf('expenses'));
  $('expenseDelete').hidden = !expense;
  armDelete($('expenseDelete'), 'Löschen', () => {
    writeChange(batch => batch.delete(ref));
    $('entryDialog').close();
  });
  $('expenseForm').onsubmit = event => {
    event.preventDefault();
    const data = {
      title: $('expenseTitle').value.trim(),
      amount: parseAmount($('expenseAmount').value),
      date: $('expenseDate').value,
      time: $('expenseTime').value,
      paidBy: $('expensePaidBy').value,
      sharedBy: sharedBy(),
      createdAt: expense?.createdAt ?? Date.now(),
    };
    if (!data.amount) return showError('expenseError', 'Bitte gib einen gültigen Betrag ein, z. B. 12,50.');
    if (!data.title) return showError('expenseError', 'Bitte gib ein, wofür das Geld ausgegeben wurde.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) return showError('expenseError', 'Bitte wähle ein Datum.');
    if (!/^\d{2}:\d{2}$/.test(data.time)) return showError('expenseError', 'Bitte gib eine Uhrzeit ein.');
    if (!data.sharedBy.length) return showError('expenseError', 'Bitte wähle mindestens eine Person aus.');
    writeChange(batch => batch.set(ref, data));
    $('entryDialog').close();
  };
}

function openMembersDialog() {
  renderMembersList();
  $('membersDialog').showModal();
}

// Entfernen lässt sich nur, wer in keinem Eintrag namentlich vorkommt. Ausgaben für alle verteilen sich danach
// auf die übrigen Teilnehmer.
function renderMembersList() {
  const used = new Set([
    ...state.expenses.flatMap(e => [e.paidBy, ...listedIn(e)]),
    ...state.repayments.flatMap(r => [r.from, r.to]),
  ]);
  $('membersList').replaceChildren(...state.members.map(m => {
    const remove = h('button', { class: 'link' });
    armDelete(remove, 'entfernen', () => writeChange(batch => batch.delete(fb.doc(collectionOf('members'), m.id))));
    return h('li', { class: 'row' },
      h('span', {}, m.name, m.id === state.me && h('small', {}, 'Das bist du')),
      // Rückweg, falls jemand beim Beitreten die falsche Person gewählt hat.
      m.id === state.me ? h('button', { class: 'link', onclick: () => { $('membersDialog').close(); setMe(null); } }, 'Das bin ich nicht')
        : !used.has(m.id) && remove);
  }));
}
$('shareButton').onclick = shareTrip;

function openNameDialog() {
  $('nameInput').value = myName();
  showError('nameError', '');
  $('nameForm').onsubmit = event => {
    event.preventDefault();
    const name = $('nameInput').value.trim();
    if (!name) return showError('nameError', 'Bitte gib deinen Namen ein.');
    saveLocal('uk-name', name);
    $('nameDialog').close();
    render();
  };
  $('nameDialog').showModal();
}

// ---------- Start ----------

navigator.serviceWorker?.register('sw.js').catch(e => console.error(e));
// Ein geheimer Link kann auch in der schon offenen App eintreffen.
addEventListener('hashchange', () => location.reload());
if (state.tripId) openTrip();
else openStart();

async function openStart() {
  const ownerCode = secretFromUrl('inhaber'), unlockId = secretFromUrl('freischalten');
  if (!myName()) await askName('Gemeinsame Ausgaben im Urlaub eintragen und am Ende fair aufteilen.');
  if (ownerCode) await becomeOwner(ownerCode);
  else if (unlockId) await redeemUnlock(unlockId);
  if (ownerCode || unlockId) history.replaceState(null, '', location.pathname);
  render();
  try {
    await connectFirebase();
    watchTrips();
    await refreshRole();
    if (loadLocal('uk-role', null) === 'owner') watchUnlocks();
  } catch (e) {
    console.error(e);
  }
}
