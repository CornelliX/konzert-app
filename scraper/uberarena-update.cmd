@echo off
rem Holt die Uber-Arena-Termine (CI wird dort geblockt) und pusht uberarena.json. Läuft wöchentlich per Aufgabenplanung.
cd /d "%~dp0"
node scrape.js uberarena || exit /b 1
git add uberarena.json
git diff --cached --quiet && exit /b 0
git commit -m "chore: Uber-Arena-Termine lokal aktualisiert [skip ci]" -- uberarena.json
git pull --rebase -q && git push -q
