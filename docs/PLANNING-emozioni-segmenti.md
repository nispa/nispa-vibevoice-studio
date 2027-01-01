# Piano: emozioni e recitazione per segmento

> Stato: **fasi 0 e 1 completate** il 2027-01-01; fasi 2 e 3 da fare, fase 4 facoltativa.

## Obiettivo

Indicare prima del voiceover come va recitata ogni frase, con una guida che mostri solo
ciò che il modello scelto capisce. L'indicazione si può dare in tre modi:

1. **dall'interfaccia**, segmento per segmento;
2. **con i tag nel testo**, nella sintassi del modello;
3. **con un file separato**, agganciato ai sottotitoli o allo script.

## Principio: la recitazione non è testo

L'indicazione si salva in un campo proprio del segmento (`direction`), non dentro `text`.
Viene tradotta nella sintassi del modello solo al momento della sintesi. Così:

- i tag non finiscono nei sottotitoli esportati e non vengono alterati dalla traduzione;
- cambiando modello l'indicazione resta valida, senza riscrivere il testo;
- i tag già scritti a mano nel testo continuano a funzionare.

## Cosa capisce ogni modello

| Modello | Come riceve l'indicazione | Cosa si può chiedere |
|---|---|---|
| Higgs v3 | tag all'inizio della frase, `<|emotion:anger|>` | 21 emozioni, 3 stili, prosodia, suoni |
| Qwen VoiceDesign | aggiunta alla descrizione della voce | testo libero |
| Qwen 1.7B voci integrate | parametro `instruct` | testo libero |
| OmniVoice | tag nel punto esatto, `[laughter]` | solo suoni, nessuna emozione |
| Qwen Base, VibeVoice | nessuno | l'interfaccia lo dice e non mostra il comando |

Queste capacità vanno nel catalogo (`direction_mode`: `tags`, `instruct`, `sounds`, `none`),
senza controlli sul nome del modello.

## File separato

Un file di testo con lo stesso nome dei sottotitoli, per esempio `lezione.srt` e
`lezione.emotions.txt`. Una riga per segmento o intervallo; `#` introduce un commento:

```text
# numero: indicazioni separate da virgola
1: enthusiasm
4-6: sadness, speed_slow
9: whispering
12: "stanco, come se parlasse a sé stesso"
```

- I nomi sono quelli del vocabolario; il testo libero va tra virgolette e vale solo per i modelli `instruct`.
- I numeri sono quelli **mostrati nell'editor dopo il raggruppamento**, perché raggruppare li cambia.
- All'importazione un'anteprima mostra frase e indicazione affiancate, e segnala numeri inesistenti e nomi sconosciuti. Nulla viene scartato in silenzio.
- Si può esportare dal job, per avere un modello già numerato da compilare.

## Fasi

### Fase 0: correzioni necessarie
- [x] Una riga di script che inizia con un tag e non ha l'oratore viene letta male: `<|emotion` diventa il nome dell'oratore.
- [x] Qwen teneva in memoria la trascrizione della voce fino al riavvio: va riletta quando il file cambia.
- [x] Interruttore `follow_accent` per usare o ignorare la trascrizione, dove è facoltativa (Qwen Base e Higgs).

### Fase 1: indicazione per segmento
- [x] Campo `direction` nel segmento, compatibile con i job esistenti, e `direction_mode` nel catalogo.
- [x] Traduttore unico da indicazione a sintassi del modello, usato da tutti i percorsi di sintesi.
- [x] Comando in Review Audio accanto a "Rigenera" e nell'editor prima della generazione.
- [x] Avviso quando il modello scelto ignora un'indicazione presente.

### Fase 2: guida
- [ ] Guida unica che cambia con il modello, a partire da quella esistente per Higgs: cosa si può chiedere, sintassi, esempio, errori comuni.
- [ ] Disponibile anche in modalità sottotitoli (oggi c'è solo negli script).
- [ ] Pagina corrispondente nella guida utente, in italiano e in inglese.

### Fase 3: file separato
- [ ] Lettura e validazione del formato, anteprima, importazione ed esportazione.
- [ ] Lo stesso formato per gli script, con il numero della battuta.

### Fase 4, opzionale: suggerimenti automatici
- [ ] Proposta delle emozioni con un modello locale (Ollama), da approvare a mano: vedi [piano precedente](PLANNING-emotion-tagging.md).

## Verifica

- Test automatici su traduzione per modello, formato del file, job esistenti ed esportazione SRT pulita.
- Prova reale su GPU con Higgs: la stessa frase neutra e con 4-5 emozioni, su una voce italiana e una inglese, ascoltata alla cieca. Serve a capire quali tag funzionano davvero, prima di proporli nella guida.
- Nel voiceover a più modelli, l'indicazione passa al modello del singolo segmento.

## Decisioni prese

1. Trascrizione: scelta manuale con `follow_accent`, attiva per impostazione predefinita.
2. Per ogni frase al massimo un'emozione e/o uno stile.

## Prima prova reale

Higgs v3 su GPU, una frase italiana con una sola voce: rabbia e tristezza sussurrata cambiano il volume (+50% e -40% circa) e i tag non vengono pronunciati. Resta da fare l'ascolto alla cieca con più voci ed emozioni, prima di scrivere la guida.
