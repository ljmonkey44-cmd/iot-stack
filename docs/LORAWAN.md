# LoRaWAN: gateway, senzory, displej a tracker (prosinec 2026)

Rozšíření stacku o LoRaWAN zařízení z kitu zapůjčeného na ČZU. Data jdou
oběma směry: senzory posílají měření do cloudu (uplink) a server posílá
hodnoty na e-ink displej (downlink).

## Architektura

```mermaid
flowchart LR
    subgraph Domov
        EM["EM300-TH<br/>teplota, vlhkost venku"]
        AT["AT101<br/>GPS tracker"]
        DS["DS3604<br/>e-ink displej"]
        GW["Milesight UG56<br/>gateway + network server"]
    end

    subgraph Cloud["Google Cloud VM · Docker"]
        M["Mosquitto"]
        N["Node-RED"]
        P[("PostgreSQL")]
        W["Web"]
    end

    EM -- "LoRa 868 MHz" --> GW
    AT -- "LoRa" --> GW
    GW -- "LoRa (downlink)" --> DS
    DS -- "LoRa (hlášení)" --> GW
    GW -- "MQTT home/lora/uplink" --> M
    M -- "home/lora/downlink/DEVEUI" --> GW
    M <--> N
    N -- "INSERT / SELECT" --> P
    P --> W
```

Gateway má vestavěný **network server**, takže nepotřebuje TTN ani jinou
externí síť. Zařízení zaregistrovaná v gatewayi patří do aplikace „Domov“,
jejíž data gateway posílá přes MQTT do cloudového Mosquitta.

## Zařízení

| Zařízení | Jméno v síti | DevEUI | Profil | Kodek | Poznámka |
|----------|--------------|--------|--------|-------|----------|
| Milesight EM300-TH | `em300-venku` | `24E124136E442748` | ClassA-OTAA | EM300-TH | umístěn venku |
| Milesight DS3604 | `eink-displej` | `24E124601E284531` | ClassA-OTAA | – | z výroby Class B, přepnuto na A |
| Milesight AT101 | `tracker` | `24E124745E425993` | ClassA-OTAA | AT101 | jen GNSS, potřebuje výhled na oblohu |
| Adeunis FTD (ARF8123AA) | `ftd` | `0018B2000002749F` | ClassA-OTAA | – | nepřipojen, chybí AppKey |

Milesight zařízení mají společné výchozí klíče (AppEUI `24E124C0002A0001`,
AppKey `5572404c696e6b4c6f52613230313823`). Nastavují se mobilem přes NFC
v aplikaci Milesight ToolBox.

## Gateway (UG56)

- **Network Server → General:** zapnutý.
- **Applications → Domov → Data Transmission (MQTT):**
  broker `DOMÉNA:1883`, uživatel `gateway`, topicy
  - Uplink data: `home/lora/uplink`
  - Downlink data: `home/lora/downlink/$deveui`
- **Device:** zařízení z tabulky výše.
- **Packets:** přehled všech přijatých i odeslaných rámců (JnReq/JnAcc,
  UpUnc, DnUnc) s RSSI a SNR. Nejlepší nástroj na ladění.

ACL v Mosquittu (viz [`mosquitto/config/acl`](../mosquitto/config/acl)):
gateway smí zapisovat do `home/lora/#` a číst `home/lora/downlink/#`,
Node-RED smí do `home/lora/downlink/#` zapisovat.

## Uplink: senzory → databáze

Gateway rozkóduje payload podle kodeku a pošle JSON, například:

```json
{"deviceName":"em300-venku","devEUI":"24e124136e442748",
 "temperature":2.4,"humidity":85.5,"fPort":85,"rxInfo":[...]}
```

Node-RED na `home/lora/uplink` rozděluje zprávy podle `deviceName`:

- **EM300:** teplota a vlhkost do `sensor_data` (device `em300-venku`).
- **AT101:** souřadnice do `gps_data`
  (viz [`db/init/02_gps.sql`](../db/init/02_gps.sql)). Zprávy bez polohy
  (tracker nechytil satelity) se zahazují.

Web zobrazuje venkovní hodnoty, porovnání pokoj vs. venek, doporučení
k větrání a mapu trasy trackeru (Leaflet + OpenStreetMap, `GET /api/track`).

## Downlink: databáze → e-ink displej

Displej je v **Class A**: poslouchá jen krátce po vlastním odeslání zprávy.
Server ho tedy nemůže „vzbudit“. Zpráva čeká ve frontě gatewaye a doručí se
při nejbližším hlášení displeje (interval 10 min nebo stisk tlačítka).

Tok v Node-RED:

```
LoRa uplink → switch (deviceName == eink-displej) → dotaz (SQL)
  → postgresql → displej (sestaví bajty) → mqtt out home/lora/downlink/<deveui>
```

Každé hlášení displeje spustí přípravu čerstvých dat, která se doručí
při dalším hlášení. Data na displeji jsou tak nejvýš o jeden interval starší.

### Formát zprávy

Gateway chce JSON s daty v **base64**:

```json
{"confirmed": false, "fport": 85, "data": "<base64>"}
```

Bajty pro displej (DS3604):

| Příkaz | Bajty | Význam |
|--------|-------|--------|
| text do modulu | `fb 01 [ID] [délka] [UTF-8 text]` | zapíše text do modulu šablony |
| překreslit | `ff 3d 02` | překreslí obrazovku (posílá se na konec) |
| interval hlášení | `ff 03 [sekundy, 2 B little-endian]` | např. 300 s = `ff 03 2c 01` |

Více textů a překreslení jde poslat v jedné zprávě. Při SF12 je limit
51 bajtů, při SF7 222 bajtů.

### ID modulů šablony

Editor šablon v ToolBoxu čísluje moduly **od 1**, displej **od 0**.
Skutečné ID je tedy o jedna menší, než ukazuje editor.

| Modul | ID |
|-------|----|
| teplota uvnitř | 0 |
| CO₂ (ppm) | 1 |
| vlhkost uvnitř | 2 |
| čas měření | 4 |
| teplota venku | 8 |
| vlhkost venku | 9 |

Ověření ID: diagnostická zpráva zapíše do modulů 0–10 jejich číslo (`#0`
až `#10`). Na displeji je pak hned vidět, které pole má jaké ID.

```json
{"confirmed":false,"fport":85,"data":"+wEAAiMw+wEBAiMx+wECAiMy+wEDAiMz+wEEAiM0+wEFAiM1+wEGAiM2+wEHAiM3+wEIAiM4+wEJAiM5+wEKAyMxMP89Ag=="}
```

Po testu stačí šablonu z ToolBoxu znovu zapsat (Write) a popisky se vrátí.

## Co se při zprovoznění pokazilo (a proč)

| Problém | Příčina | Řešení |
|---------|---------|--------|
| gateway bez internetu po resetu | ETH port nebyl DHCP klient | Network → Interface → Port → DHCP Client |
| displej se nepřipojil | nebyl zaregistrovaný v gatewayi | Device → Add |
| downlink nedorazil | překlep v topicu (`home/downlink/…` bez `lora/`), ACL ho blokovalo | opravit topic na `home/lora/downlink/$deveui` |
| flow se nespouštěl | ve switchi `ink-displej` místo `eink-displej` | jména musí sedět znak po znaku |
| hodnoty ve špatných polích | editor čísluje moduly od 1, displej od 0 | diagnostická zpráva, ID − 1 |
| tracker bez souřadnic | ležel v místnosti, jen GNSS | dát ven / na balkon |
| FTD jen JnReq bez JnAcc | AppKey Adeunisu není Milesight výchozí | nutný klíč od vyučujícího nebo přenastavení přes USB |

## Vrácení kitu

1. Záloha konfigurace gatewaye (Maintenance → Backup and Restore → Backup)
   a export šablony displeje z ToolBoxu.
2. Senzory přes ToolBox vypnout (Device Status OFF), displej vrátit do
   továrního nastavení (vypínač podržet déle než 10 s).
3. Gateway: Maintenance → Backup and Restore → Factory Reset, počkat ~20 s,
   odpojit.
4. Na serveru zrušit MQTT uživatele `gateway`.

Historická data v databázi zůstávají a web je dál zobrazuje, zařízení jen
ukazují stav offline.
