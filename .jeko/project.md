# Laro

App Windows che scansiona la rete di casa, ricorda i dispositivi e notifica gli sconosciuti. Solo osservazione: niente blocchi, niente traffico.

## Stack
- Neutralino 6 + JavaScript ESM senza build, stesso stampo di sila e muko; `neu` in devDependencies, binari in `bin/`

## Struttura
- `resources/js/network.js` — script PowerShell (solo ASCII, risponde con una riga JSON) scritto in `%TEMP%\laro`: scansione (ping della /24 in due passate, Get-NetNeighbor, nomi dal DNS del router), notifica, avvio con Windows. La rete si riconosce dal MAC del router: una diversa non viene scansionata
- `resources/js/devices.js` — riconoscimento, presenze, storico; solo dati, coperto dai test. MAC normale: conta il MAC; MAC su più IP (`sharedMacs`): conta il nome, poi l'IP; MAC nuovo con nome di un conosciuto: `maybe`, decide l'utente. Nel dubbio: dispositivo nuovo e avviso
- `resources/js/identify.js` — "Identifica", solo su richiesta dell'utente e mai nelle scansioni: porte provate, servizi mDNS chiesti, lettura delle risposte, ipotesi a punti (`CLUES`). Report in `device.report`
- `resources/js/store.js` — `%APPDATA%\laro`: `network-<MAC router>.json` (+ `.bak`), copia unica (`instance.json`, `show.request`)
- `resources/js/main.js` — interfaccia, ciclo di scansione, area di notifica, impostazioni, aggiornamenti
- `resources/js/i18n.js` — testi it/en: stesse chiavi (verificato dai test)
- `resources/js/updater.js` — aggiornamenti dalle release GitHub `leolmi/laro`; impostazioni in `settings.json`

## Da sapere
- Notifiche: toast nativo con AUMID `it.leo.laro` (chiave in `HKCU\Software\Classes\AppUserModelId`). `os.showNotification` di Neutralino dice "ok" ma non compariva
- `os.setTray` si aggancia alla prima finestra Neutralino che trova (`FindWindow`): va chiamato subito all'avvio, quando è quella di Laro
- Icona: Material `visibility`. `window.png` è a 32 px con i bordi corretti, perché Windows rimpicciolisce male quella da 256; `app.png` è per l'exe e le notifiche
- I nomi arrivano dalla rete: solo `textContent`, mai HTML

## Convenzioni
- Messaggi e commenti in italiano; ogni testo dell'interfaccia passa da `i18n.js`
- MAI nomi, MAC o IP reali nel repository: nei test solo dati inventati, prove in `tmp/`
- Rilascio: versione in `package.json` e `neutralino.config.json`, commit e push, `npm run package`, `npm run release`
