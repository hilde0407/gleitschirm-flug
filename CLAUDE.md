# Hinweise für die Weiterentwicklung (Flugbuch)

- Antworten und Texte auf Deutsch, kurz.
- **Versionsnummern pflegen bei jeder Änderung an der App:**
  - `appVersion` in `android/app/build.gradle` (MAJOR.MINOR.PATCH; versionCode wird daraus berechnet). Neue Funktion: MINOR erhöhen und PATCH auf 0; Fehlerbehebung: PATCH erhöhen; großer Umbau: MAJOR.
  - Neuen Eintrag oben in `android/app/src/main/assets/www/js/changelog.js` (Version, Datum, kurze Punkte). Er erscheint in der App unter Mehr › Version.
  - Handbuch (PDF) trägt die Version auf der Titelseite; beim Neuerzeugen die Version aus `build.gradle` übernehmen.
  - Uhren-App „Gleitschirm Vario“ hat eigene Version im Projekt paragliding-vario (aktuell 1.4.0); bei Änderungen dort ebenfalls erhöhen und im Handbuch nennen.
- Commit-Nachrichten enden mit den Co-Authored-By- und Claude-Session-Zeilen aus der Sitzung.
- Veröffentlichen heißt: pushen, CI-Build abwarten, APK aus der Veröffentlichung „testbau“ laden und an den Nutzer senden (plus aktualisiertes Handbuch).
