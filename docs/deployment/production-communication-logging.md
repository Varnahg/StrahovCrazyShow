# Provozní logování komunikace na Raspberry Pi

## Rozhodnutí před implementací

1. **Problém:** během produkční jízdy 15. 11. 2026 byly časté záseky. V okně 10:46–11:26 SEČ kontejner hry nezapsal žádný řádek, ani tunel/OS nedoložily chybu. Připravenost a nulový počet restartů měří život procesu.
2. **Mechanismus:** veřejný klient nepoužívá lokální podrobný recorder. Server už měří běh simulace a obsluhuje RTT sondu, ale hodnoty nezapisuje. Příčina záseků (snímek, klientem pozdržená odpověď, spojení nebo simulace) dosud nebyla rozlišena.
3. **Jediná změna:** omezené souhrny vlastního serveru a klienta na existujících hranicích komunikace. Zapnutí na Pi konfigurací Compose; bez zásahu do fyziky, kvality, povolování požadavků nebo cache.
4. **Hlavní metrika:** časově přiřaditelná trojice serverové zpoždění/tick, RTT včetně klientské blokace, časy snímků v popředí. Příjem souhrnu není důkaz plynulosti.
5. **Správnost:** žádný vliv na existující HTTP/WS protokol, pravidla hosta, obnovu spojení či časování. Žádná tajemství/obsah, neomezené buffery, zápisy po paketu ani veřejný přístup k logu.
6. **Přijetí:** HTTP a živý klient Colyseus vyvolají a uloží očekávané třídy provozních záznamů. Stará i chybná sonda dostane standardní odpověď. Test ověří měření skryté karty, hranice 100/500 ms, throttling, soukromí a tlak na výstup. Reálné nasazení ještě ověří identitu aktivního buildu, rotaci a čitelnost logu a krátký průjezd; tento požadavek sám neslibuje lepší FPS.

## Co se loguje

| Vrstva | Rozsah |
| --- | --- |
| HTTP | Pevné skupiny statiky, zdraví, počasí/přítomnosti, účtu, matchmakingu, AI/feedbacku a ostatních cest. Počet podle výsledku, přerušené odpovědi a maximální čas obsluhy; dokončení na serveru není potvrzení přijetí v prohlížeči. |
| WebSocket | Výsledky autorizace při párování, upgradu a vstupu do místnosti, přijetí transportu a ukončení s kódem, vstup/odchod hry a trvání. Identifikátor pro korelaci existuje jen v rámci jednoho běhu serveru a není přihlašovací údaj. Vzorkované objemy a fronta transportu měří úsek od serveru k jeho protistraně (v produkci tunelu). |
| Simulace a zprávy | Souhrny zátěže, tick, počty vstupů a síťových obnov, zahozený simulační čas, nejdelší odmlka mezi simulačními callbacky a zpoždění event loopu; počty herních zpráv popisují aplikační provoz, ne garantované doručení. |
| Prohlížeč | V připraveném multiplayeru ve viditelné kartě nejvýše jednou za 15 s ve stávající sondě: počet snímků, intervaly ≥100/500 ms a maximum, RTT vzorky a maximum, pozorovaný překryv s Long Task i počet vzorků s neúplným pokrytím, timeouty a tick poslední platné sondy. Bez dalšího spojení či opakovaného odesílání; při výpadku tedy záznam může chybět. |
| Provoz | Start/stop a agregované chyby knihovny, pokud je transport předává aplikaci. Stav tunelu, hostitele a updateru zůstává v jejich vlastních žurnálech. |

Sonda měří RTT včetně čekání v prohlížeči a na serveru; neměří čistou síťovou latenci. Čas serveru je čas příjmu, ne přesný okamžik záseku. Tick a délka okna pomáhají časově spojit události. Klientské údaje jsou orientační a server je ověřuje před zápisem. Záznamy nepřebírají polohy, zprávy, výrazy z URL, IP, účty, tokeny, cookies ani chybové texty s možným cizím obsahem.

## Proč tato varianta

Pouhý access log neukáže, zda se při zaseknutí zastavily snímky nebo síť. Duplicita každého rámce na disk by přidala alokace a I/O v kritické smyčce a zbytečně zachycovala osobní obsah; otevření lokálního recorderu by mělo podobnou nevýhodu. Samostatný HTTP endpoint, externí sběrač nebo databáze by přidaly spojení, údržbu a další místo ukládání. Pevné serverové čítače a volitelný doplněk sondy využijí existující životní cyklus. Omezený výstup nebrzdí hru a může pod tlakem vynechat záznam. Pi zůstane u rotovaných kontejnerových logů, bez změny globálního loggingu pro ostatní služby.

Podklady: [Node.js HTTP](https://nodejs.org/docs/latest-v24.x/api/http.html#event-finish_1), [Node.js perf_hooks](https://nodejs.org/docs/latest-v24.x/api/perf_hooks.html#perf_hooksmonitoreventloopdelayoptions), [Colyseus Room](https://docs.colyseus.io/room), [Docker log delivery](https://docs.docker.com/engine/logging/configure/#configure-the-delivery-mode-of-log-messages-from-container-to-log-driver), [Docker local driver](https://docs.docker.com/engine/logging/drivers/local/), [Page Visibility](https://html.spec.whatwg.org/multipage/interaction.html#page-visibility), [Chromium Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames).

## Obsluha

Na Pi načítá updater hostitelskou kopii `/opt/strahov-crazy-show/compose.pi.yaml`. Vydání obrazů ji samo nepřepíše. Pro aktivaci musí schválený obraz se zapisovačem běžet s aktualizovaným override souborem. Při výměně kontejneru se hráči krátce odpojí. Docker loguje v režimu `non-blocking` s bufferem 256 KiB a rotuje tři 10 MB soubory; retence je podle velikosti a končí odstraněním kontejneru. Před výměnou exportuj případný incident do úložiště správce se stejným omezením přístupu.

```sh
game=strahov-crazy-show-game-1
sudo docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{json .HostConfig.LogConfig}}' "$game"
sudo docker logs --since 30m "$game" 2>&1 | python3 -c 'import json, sys
for line in sys.stdin:
    try: row = json.loads(line)
    except ValueError: continue
    if isinstance(row, dict) and row.get("v") == 1 and "boot" in row:
        print(line.rstrip())'
sudo journalctl -u cloudflared -u strahov-crazy-show-update.service --since "30 minutes ago"
```

První kontrola po nasazení: porovnej revizi s aktivním release, ověř řádek `service.start` a nejméně jeden `traffic.window`. V nové soukromé testovací relaci otevři multiplayer ve viditelné kartě na nejméně 30 sekund; porovnej `player.join`, `client.playback` a čas/tick serverového okna, potom ověř `ws.close` a `player.leave`. Při incidentu porovnávej maxima, počty vzorků a mezery; chybějící řádek není nulová latence. Nastavení jde vrátit vypnutím `STRAHOV_COMMUNICATION_LOG` v Compose při příští řízené obnově kontejneru.

Po vydání 15. 11. 2026 stará karta znovu použila předchozí HTML. Podmíněný požadavek s `If-Modified-Since` dostal 304, protože se hodnota `Last-Modified` mezi obrazy nezměnila. Pokud karta po vydání neumí načíst starý dynamický modul, obnov ji bez cache (Ctrl+F5 v Edge). [Důkaz a průjezd](../agents/handoffs/production-logging-rollout-20261115.md).

## Lokální dashboard přes SSH

[Konfigurace monitoringu pro Pi](../../scripts/pi-deploy/observability/README.md) obsahuje samostatný Compose projekt Grafany a Loki a omezený hostovský sběr. Sběr čte výhradně správně označený herní kontejner a dál předává jen verzované provozní údaje. Hra si zachová lokální rotaci 3×10 MB; Loki má 24hodinovou retenci a sběr se pozastaví pod hranicí volného místa. Grafana a Loki nemají Docker socket ani veřejnou trasu. Při vypnutí monitoringu hra dál používá vlastní logování.

Po instalaci spusť na svém počítači `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3300:127.0.0.1:3300 rpi` a otevři [dashboard](http://127.0.0.1:3300/d/strahov-ops/strahov-c2b7-produkcni-provoz). Přihlas se do Grafany; místní heslo správce je popsané v návodu k instalaci. První start prázdné Grafany na Pi může potřebovat více než minutu na migrace a pluginy. Grafy oddělují odpojení a chyby HTTP, zpoždění a zahozený čas simulace, RTT, záseky i počet přijatých souhrnů. Prázdný vzorek se nekreslí jako nula.

Grafana a Loki používají [zavedenou konfiguraci Grafany](https://grafana.com/docs/grafana/latest/administration/provisioning/), [retenci Loki](https://grafana.com/docs/loki/latest/operations/storage/retention/) a [vazbu Docker portů na localhost](https://docs.docker.com/engine/network/port-publishing/). Pro jiné prostředí lze později použít Alloy se systémovým žurnálem; na tomto Pi by měnil účinnou retenci a zvětšil nároky na prostor.
