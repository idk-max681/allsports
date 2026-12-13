# AllSports – aggiornamento automatico ogni ora (con approvazione)

Questo progetto fa tre cose, ogni ora, senza server tuoi e senza costi di hosting:

1. **Scarica dati** da fonti gratuite: classifiche, risultati degli ultimi 8 giorni e prossime partite (10 giorni) di Serie A, Premier League, LaLiga, Bundesliga, Ligue 1 e Champions League (football-data.org), più l'ultimo Gran Premio di F1 (Jolpica). Con questi dati si aggiornano da soli il riquadro "Live scores", le pagine dei campionati, la pagina "Risultati" e la pagina "Prossime partite".
2. **Fa scrivere bozze di articoli a Gemini** (in italiano e in inglese), usando *solo* i fatti scaricati. Un controllo automatico scarta i testi che contengono numeri non presenti nei dati.
3. **Apre una pull request su GitHub**: le bozze non vanno online finché non fai **Merge**. Dopo il merge, il sito si ripubblica da solo su GitHub Pages.

## Come installarlo (una volta, circa 20 minuti)

1. Crea un account su GitHub e un **repository pubblico** (i minuti di GitHub Actions sono gratuiti per i repository pubblici, entro i limiti del piano).
2. Carica tutti i file di questa cartella nel repository (ramo `main`).
3. Chiavi API gratuite:
   - **Gemini**: crea una chiave su Google AI Studio.
   - **football-data.org**: registrati e prendi la chiave del piano gratuito.
4. Nel repository: *Settings → Secrets and variables → Actions → New repository secret*. Crea `GEMINI_API_KEY` e `FOOTBALL_DATA_KEY`.
5. *Settings → Pages → Source: GitHub Actions*.
6. *Settings → Actions → General → Workflow permissions*: scegli "Read and write" e spunta **"Allow GitHub Actions to create and approve pull requests"**.
7. Tab *Actions → Deploy site → Run workflow* (pubblica il sito con i 28 articoli già presenti). Poi *Update articles → Run workflow* per provare la prima bozza.

Da quel momento ogni ora (circa) si aggiorna la pull request "Nuove bozze di articoli da approvare". Tu la guardi e fai Merge.

## Cosa NON fa (limiti onesti)

- **Un aggiornamento ogni ora, non il minuto per minuto**: i risultati arrivano con l'orario di aggiornamento e quelli del piano gratuito di football-data.org possono avere ritardo. Le finestre di dettaglio delle partite nuove mostrano punteggio, data e competizione, non marcatori né statistiche.
- **Ogni aggiornamento usa circa 18 richieste** a football-data.org (3 per competizione, con pause di 7 secondi per rispettare il limite gratuito di 10 al minuto): il workflow dura circa 2-3 minuti.
- **Non scrive analisi o cronache dettagliate**: i dati gratuiti contengono risultati e classifiche, non marcatori, minuti o dichiarazioni. Gli articoli generati sono brevi resoconti basati solo su questi dati. Per articoli più ricchi servono fonti di notizie con licenza adatta.
- **Tennis, MotoGP, calciomercato, Europa League e Conference League** non hanno una fonte gratuita affidabile in questo progetto: restano gli articoli già presenti, che puoi aggiungere a mano in `data/articles.json`.
- **Le foto**: non vengono scaricate in automatico. Il sito ha già lo spazio per foto con credito e licenza (campo `PH` nel template); manca solo la fase che le scarica da Wikimedia Commons, da aggiungere quando l'ambiente ha accesso alla rete.
- **Non è stato provato con le vere API.** Nel mio ambiente non c'era accesso a internet: ho collaudato tutto con dati di prova (`npm test`). I formati delle risposte di football-data.org, Jolpica e Gemini sono scritti dalla documentazione che conosco; al primo avvio guarda il log del workflow e, se qualcosa non torna, correggi `scripts/update.mjs`. Il nome del modello Gemini (`geminiModel` in `config/config.json`) può essere cambiato o ritirato: controlla quello attuale.

## Regole e responsabilità (importante)

- **Condizioni d'uso**: il piano gratuito di football-data.org può avere limiti sull'uso commerciale; l'API gratuita di Gemini ha limiti di richieste e condizioni sull'uso dei contenuti inviati. Leggile prima di inserire pubblicità.
- **Trasparenza AI**: ogni articolo dice di essere riassunto dall'AI e indica le fonti. Tu, approvando la pull request, sei la persona che si assume la responsabilità editoriale. Dal 2 agosto 2026 si applicano gli obblighi dell'articolo 50 dell'AI Act sui testi generati dall'AI: verifica con un professionista come adempierli.
- **Fonti**: il progetto non copia articoli. Se aggiungi feed RSS di giornali, controlla che la licenza permetta di usarli sul tuo sito.

## Dove sta cosa

| File | A cosa serve |
|---|---|
| `data/articles.json` | tutti gli articoli (testo inglese + traduzioni, sezioni, fonti) |
| `data/tables.json` | classifiche dei campionati |
| `data/fixtures.json` | risultati recenti e prossime partite per campionato (aggiornato ogni ora) |
| `data/live.json` | riquadri F1, tennis e MotoGP e finestre di dettaglio partita (calcio: dettagli solo per le partite già inserite) |
| `config/config.json` | lingue, competizioni, limite di articoli per ora, modello Gemini |
| `config/home.json` | `auto` (la home mostra le notizie più recenti) o `pinned` (scegli gli id) |
| `template/index.html` | il sito (grafica, menu, lingue, pagine articolo) |
| `scripts/update.mjs` | l'aggiornamento orario |
| `scripts/build.mjs` | genera `dist/index.html` dai dati |
| `test/run.mjs` | collaudo offline: `npm test` |

**Aggiungere una lingua**: in `config/config.json` aggiungi il codice (es. `"es"`) a `languages`. Le bozze nuove usciranno anche in quella lingua; per gli articoli già presenti, aggiungi la traduzione in `tr`.

**Cambiare la frequenza**: modifica la riga `cron` in `.github/workflows/update.yml`. Su repository pubblici, GitHub sospende i workflow programmati dopo 60 giorni senza attività nel repository: fare merge regolarmente lo evita.
