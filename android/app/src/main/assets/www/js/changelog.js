// Änderungsprotokoll der App (neueste Version zuerst). Bei jeder Änderung hier ergänzen und versionName in android/app/build.gradle anpassen.
window.FB_CHANGES = [
  { v: '1.1.1', d: '2026-12-06', t: ['Windkarte: Animation deutlich langsamer und ruhiger'] },
  { v: '1.1.0', d: '2026-12-06', t: ['Favoriten zuerst als Liste mit Ampel (grün gut, gelb Vorsicht, rot ungünstig) und aktuellem Wind; Tipp öffnet die ganze Ansicht, Zurück-Taste führt zur Liste'] },
  { v: '1.0.2', d: '2026-12-06', t: ['Aufzeichnung › Töne und Warnungen neu gestaltet: Gruppen (Vario, Höhenwarnung, Luftraum, Sicherheit), einheitliche Schalter, Regler mit Werten, Höhengrenzen nebeneinander'] },
  { v: '1.0.1', d: '2026-12-06', t: ['Windkarte: Wind-Knopf zeigt klar, ob die Funktion an ist (blau gefüllt, Schalter, Beschriftung „Wind an“)'] },
  { v: '1.0.0', d: '2026-12-06', t: [
    'Notfallkarte auf dem Sperrbildschirm während der Aufzeichnung (Pilot, Lizenz, Notfallkontakte mit Anruf-Knopf, Versicherung)',
    'Vorflug-Check mit den offiziellen Checklisten: Vorflugcheck und 5-Punkte-Startcheck',
    'Windkarte wie bei Windy (Strömungslinien, Boden/1500 m/3000 m, Zeitregler, Wind an Tippstelle)',
    'Favoriten: Karte fliegt weich zum gewählten Platz',
    '3D-Flug: Bedienung im Bild, ausgedünnte Spur für lange Aufzeichnungen, Vollbild mit Ausblenden, höheres Fenster',
    'Mehr-Menü neu geordnet, Pilot ganz oben; Platzimport schneller bei ParaglidingEarth-Ausfall (Velivole + OpenStreetMap)',
    'Platz-Info online mit deutscher Übersetzung, Favoriten mit Wetter und Flügen, Luftraumwarnung (OpenAIP)',
    'Erste vollständige Fassung: Import (IGC, GPX), Auswertung, Logbuch, Statistik, 3D mit Gelände, Aufzeichnung mit Vario-Tönen, Platzdatenbank, Ausrüstung, Pilotenprofil'
  ] }
]
