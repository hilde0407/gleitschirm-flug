// Änderungsprotokoll der App (neueste Version zuerst). Bei jeder Änderung hier ergänzen und versionName in android/app/build.gradle anpassen.
window.FB_CHANGES = [
  { v: '1.4.1', d: '2026-12-06', t: ['Aufzeichnung › Sicherheit: Checkliste, Systemprüfung und die Frage „IGC teilen“ nach der Landung lassen sich einzeln ein- und ausschalten', 'Checklisten-Fenster: Listenwahl bricht um und passt in die Breite'] },
  { v: '1.4.0', d: '2026-12-06', t: ['Windkarte wie bei Windy: weich verlaufende Farbfläche nach Windstärke (violett schwach bis orange/rot stark) mit feinen weißen Strömungslinien, Farblegende in km/h'] },
  { v: '1.3.0', d: '2026-12-06', t: ['Flugprotokoll als PDF pro Flug (eine Seite: Daten, Streckenkarte, Höhenprofil, Pilot) – speichern oder teilen', 'Nach der Landung: Angebot, die IGC-Datei sofort zu teilen (XContest, DHV-XC)', 'Vor der Aufzeichnung: Startcheck und Systemprüfung (GPS, Akku, Berechtigungen); abschaltbar unter Aufzeichnung', 'Notfallkarte zeigt die letzte bekannte Position mit Koordinaten und Kartenlink, Teilen-Knopf'] },
  { v: '1.2.2', d: '2026-12-06', t: ['Windkarte: Animation noch langsamer'] },
  { v: '1.2.1', d: '2026-12-06', t: ['Windkarte: weniger Strömungslinien, dadurch übersichtlicher'] },
  { v: '1.2.0', d: '2026-12-06', t: ['Favoriten: Windpfeil in der Liste (Richtung, in die der Wind weht) und Knopf „Wind“ in der Ansicht, der die Karte mit Windströmung am Platz öffnet', 'Flug-Detail: Wetter am Start vergleicht die im Flug geschätzte Thermikhöhen-Windrichtung und -stärke mit dem Modell am Boden'] },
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
