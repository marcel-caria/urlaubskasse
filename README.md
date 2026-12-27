# Urlaubskasse

Browser-App für gemeinsame Reisekosten: Jeder trägt seine Ausgaben ein, alle sehen dieselbe Liste, und die App berechnet, wer wie viel im Plus oder Minus ist. Kein Build-Schritt, keine Registrierung.

**Benutzen:** https://marcel-caria.github.io/urlaubskasse/

## Bedienung

- **Name:** Die App fragt einmal danach und merkt ihn sich in diesem Browser für alle Kassen. Ändern geht auf der Startseite; eine Kasse übernimmt den neuen Namen beim nächsten Öffnen.
- **Kasse anlegen** und über „Teilnehmer“ den Einladungslink verschicken. Die anderen treten selbst bei und tragen ab dann alle Ausgaben für alle mit, auch die bisherigen.
- **Ausgabe eintragen:** Betrag, Zweck, Datum, Uhrzeit, wer bezahlt hat und ob alle oder nur bestimmte Personen sie tragen. „Alle“ schließt auch ein, wer später beitritt. Ein Tipp auf eine Ausgabe ändert oder löscht sie. Die Kästchen unter jeder Ausgabe zeigen in der Reihenfolge der Teilnehmerliste, wer mitbezahlt.
- **Rückzahlung eintragen:** Im zweiten Tab von „+ Eintrag“ die Person und den Betrag angeben. Das ändert nur die Salden, nicht die Ausgaben.
- **Abrechnung** zeigt den Saldo jeder Person und schlägt Überweisungen zum Ausgleich vor.
- **Mein Stand** zeigt die eigenen Werte: Saldo, bezahlt, Anteil, Rückzahlungen und die Gesamtausgaben der Gruppe.
- **Kassen anlegen** dürfen nur der Inhaber und wen er freigeschaltet hat. Beitreten kann jeder mit Einladungslink. Der Inhaber erzeugt auf der Startseite Freischaltlinks, die je genau einmal funktionieren, und kann sie zurückziehen oder die Freischaltung wieder sperren. Eine Freischaltung gilt für einen Browser.
- **Papierkorb:** Das Mülleimer-Symbol entfernt eine Kasse nur aus der eigenen Liste. Sobald sich darin etwas ändert, kommt sie von selbst zurück. Kassen mit Änderungen, die man noch nicht gesehen hat, sind fett und mit ★ markiert.
- **Teilnehmer** zeigt den Einladungslink und alle Personen. Entfernen geht nur, solange eine Person in keinem Eintrag namentlich vorkommt; Ausgaben für alle verteilen sich dann auf die übrigen.
- **Ohne Netz** lässt sich die Kasse weiter ansehen und ergänzen, sobald sie auf dem Gerät einmal geladen wurde. Zum Nachsenden muss die App wieder offen sein.

- **Als App:** Im Browser „Zum Startbildschirm hinzufügen“ wählen. Auf dem iPhone hat die App einen eigenen Speicher; dort den Einladungslink einmal auf der Startseite einfügen.

Wer den Link hat, kann alles sehen und ändern.

## Technik

| Datei | Inhalt |
| --- | --- |
| `index.html`, `app.js` | Oberfläche und Firestore-Anbindung |
| `berechnung.js` | Aufteilung, Salden und Ausgleich in ganzen Cent |
| `sw.js` | Service Worker, macht die App selbst offline verfügbar |
| `manifest.webmanifest`, `icon/` | Icon und Angaben für den Startbildschirm |
| `firestore.rules` | Zugriffsregeln |
| `firebase-config.js` | Verbindung zum Firebase-Projekt |

Der geheime Inhaberlink steht nur lokal in `inhaberlink.txt` (nicht im Repository), in `firestore.rules` nur die Prüfsumme seines Codes.

Daten: `unlocks` (Freischaltlinks), `creators` und `owners` (Rechte je Browser) sowie `trips/{id}` mit den Untersammlungen `members`, `expenses` und `repayments`.

Beim Wechsel der Firebase-SDK-Version `app.js` und `sw.js` gemeinsam ändern und in `sw.js` den Namen `CACHE` hochzählen.

## Lokal starten und testen

Braucht Node, Java und die Firebase CLI. Auf `localhost` nutzt die App immer den Emulator, nie das echte Projekt. Die Daten sind nach dem Beenden weg.

- `npm start`, dann http://localhost:5000/. Zum Anlegen von Kassen den lokalen Link aus `inhaberlink.txt` öffnen. Ein zweites Gerät lässt sich mit einem privaten Fenster nachstellen.
- `npm test` prüft die Berechnung.
- `npm run test:regeln` prüft die Zugriffsregeln (`npm start` vorher beenden).

## Veröffentlichen

- **App:** Jeder Push auf `main` wird über GitHub Pages veröffentlicht.
- **Zugriffsregeln:** `firebase deploy --only firestore` (Projekt `urlaubskasse-e09f`, Firestore in `europe-west3`, anonyme Anmeldung). Geänderte Regeln vor der App einspielen.
