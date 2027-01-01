# Laro

Tiene d'occhio la rete Wi-Fi di casa e avvisa con una notifica di Windows se compare un dispositivo sconosciuto. Osserva soltanto: non blocca nessuno e non legge il traffico. Non serve installare altro né essere amministratore.

*Laro watches your home Wi-Fi and shows a Windows notification when an unknown device appears. It only observes: no blocking, no traffic capture. Interface in Italian and English.*

![Laro con una rete inventata](docs/screenshot.png)

## Uso

Scarica `laro-win_x64.exe` dalle [release](https://github.com/leolmi/laro/releases) e avvialo: dopo la prima scansione segna i dispositivi che riconosci. Laro scansiona ogni 10 minuti (si cambia nelle impostazioni) o quando clicchi il cerchio in basso a destra.

Chiudendo la finestra continua a sorvegliare: per uscire usa l'icona nell'area di notifica. L'avvio con Windows si attiva nelle impostazioni.

- **Non risponde** non vuol dire andato via: può essere spento o in standby.
- **Incerto**: più dispositivi hanno lo stesso MAC, di solito dietro un ripetitore, e Laro li distingue dal nome.
- **È un ripetitore** (in Mostra informazioni): Laro sa che quei MAC sono suoi, e segna "via" chi ci passa attraverso. Lì conta il nome, non il MAC.
- I telefoni cambiano MAC per privacy: se il nome è quello di un dispositivo conosciuto, Laro chiede se è lui.
- Se il PC si collega a un'altra rete, Laro non la scansiona.

**Mostra informazioni** (la "i" su ogni dispositivo) elenca tutti i MAC con cui Laro lo riconosce e quello che ne sa, da copiare. Da lì **Identifica** prova alcune porte note e chiede al dispositivo come si presenta, solo quando lo chiedi: ne esce un'ipotesi, non una certezza. Non accede a nulla e non prova password.

Nomi, MAC e IP restano in `%APPDATA%\laro`.

## Sviluppo

```
npm install       # strumenti e binari Neutralino
npm run dev       # app desktop
npm test          # test di riconoscimento e testi
npm run package   # exe e manifest in release/
npm run release   # pubblica la release su GitHub
```
