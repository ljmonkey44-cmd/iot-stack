# Výpadek: plný disk serveru (prosinec 2026)

## Shrnutí

Systémový disk virtuálního serveru (14 GB) se zaplnil na 100 %.
Mosquitto nemohl zapisovat (`No space left on device`), Node-RED
přestal ukládat měření do PostgreSQL a Docker se dostal do nekonzistentního
stavu (kontejnery se nedaly spustit). V datech vznikla **mezera
přibližně 17 hodin**. Žádná data uložená před výpadkem se neztratila.

Nešlo o útok, ale o **růst logů bez limitu**. Systém i aplikace
zapisovaly logy, nic je neomezovalo a malý disk na to nestačil.

## Jak se to projevilo

- Graf na webu i v Grafaně skončil a nové body nepřibývaly.
- `docker compose up -d` hlásil chyby a kontejner Mosquitto se nespustil.
- `df -h` ukázal 100 % obsazeno na `/`.

## Příčina

| Co zabíralo místo | Proč rostlo |
|-------------------|-------------|
| systémový žurnál (`/var/log/journal`) | journald neměl nastavený limit velikosti |
| `/var/log/syslog` | opakované hlášky v systémovém logu (zdroj nedohledán) |
| Google Cloud Ops Agent | sběr metrik a logů zapisoval na disk, ale nevyužíval jsem ho |
| logy kontejnerů Dockeru | výchozí ovladač `json-file` nemá limit velikosti |

Základní problém: **disk 14 GB je pro Docker a stack s osmi kontejnery
malý** a žádná vrstva logování neměla horní hranici.

## Postup obnovy

1. Diagnostika místa:
   ```bash
   df -h
   sudo du -xh / --max-depth=2 | sort -h | tail -20
   ```
2. Uvolnění místa (asi 2,7 GB):
   ```bash
   sudo journalctl --vacuum-size=100M
   sudo truncate -s 0 /var/log/syslog
   sudo apt remove google-cloud-ops-agent
   ```
3. Zvětšení disku v Google Cloud Console z 14 GB na 30 GB (Compute Engine,
   Disks, Edit). Ubuntu po restartu oddíl zvětšil samo (`df -h` ukázal 29 GB).
4. Restart VM a `docker compose up -d`. Všechny kontejnery naběhly
   a data znovu tečou.

## Opatření, aby se to neopakovalo

**Limit žurnálu**, soubor `/etc/systemd/journald.conf.d/limit.conf`:
```ini
[Journal]
SystemMaxUse=200M
```
Aktivace: `sudo systemctl restart systemd-journald`

**Rotace logů kontejnerů** v `docker-compose.yml` (společné nastavení
pro všechny služby):
```yaml
x-logging: &default-logging
  driver: json-file
  options:
    max-size: "10m"
    max-file: "3"
```
Každý kontejner tak zabere na logy nejvýš 30 MB.

**Větší disk:** 30 GB místo 14 GB. Je v tom rezerva pro databázi i obrazy kontejnerů.

## Jak velkou mezeru výpadek způsobil

Mezery v datech najde tento dotaz (ukáže pět nejdelších mezer mezi měřeními):
```sql
SELECT ts AS konec_mezery,
       ts - lag(ts) OVER (ORDER BY ts) AS delka
FROM sensor_data
WHERE device = 'co2-sensor'
ORDER BY delka DESC NULLS LAST
LIMIT 5;
```

## Vedlejší problém: `git pull` a práva k souborům

Po obnově `git pull` selhal s chybou `unable to unlink ... acl: Permission denied`.
Soubory Mosquitta patřily uživateli kontejneru, ne mému účtu, takže je Git
nemohl přepsat. Pomohlo:
```bash
sudo chown xjuzl001: mosquitto/config mosquitto/config/acl mosquitto/config/mosquitto.conf
```
Soubor `passwd` zůstává vlastněný Mosquittem (`1883:1883`, práva `600`),
protože obsahuje hashe hesel a Git ho stejně nesleduje.

## Poučení

- **Každý log musí mít horní hranici.** Výchozí nastavení Linuxu
  i Dockeru počítá s velkým diskem.
- **Hlídat volné místo** dřív, než dojde. Stačí jednou za čas `df -h`,
  lépe upozornění (budget alert hlídá peníze, ne disk).
- **Nepoužívané agenty nemít nainstalované.** Ops Agent jen zabíral
  místo a nic mi nepřinášel.
- Výpadek databáze se v grafech ukáže jako mezera. Dashboard proto
  zobrazuje stav zařízení (online / offline) podle stáří posledního měření.
