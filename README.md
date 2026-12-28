# LabMap

A self-hosted diagram of your network: which port of which switch goes to which port of the next, the VLANs, and access, trunk and uplink ports. As a drawing and in 3D.

## What it does

It has three screens:

- **Connect**: enter the IP address and SNMP community of a firewall or switch. LabMap says at once what came in ("48 ports, 12 VLANs"), or why nothing did.
  Do this for each one. **Search my network** looks for others with the same community
- **Diagram**: every firewall and switch with its ports. Which port goes to which port of which switch, the uplink of each switch, access and trunk ports,
  and the VLANs on them. Click a switch for all its ports, a cable for only that one, or a VLAN to see where it runs
- **3D**: the same as a hologram, with data on its way to the internet. **Cables and path** shows the way from one device to another, port by port

And also:

- **Change the structure** tells which firewall, core and main switches you have and what hangs under them, also without SNMP. **Edit VLANs** says what each VLAN is for
- **Open details** of a device: its name and type, cables you enter yourself, and which firewall takes over when it fails
- **Find** (Ctrl+K), undo, a backup file (under Connect), a light and a dark theme, and one password, chosen on the first visit

## Start

You need Python 3.12+ (3.11 also works) and Node 18+.

```bash
./start.sh
```

Open http://127.0.0.1:8420 and choose a password. `HOST=0.0.0.0 ./start.sh` opens it to your network;
set the password right away then, because the first visitor chooses it.

With Docker: `docker compose up -d --build`

On an Ubuntu or Debian server, without Docker and opened through Apache:

```bash
sudo ./install-apache.sh
```

LabMap then runs as a service and starts with the server; Apache shows it on port 8080 (`sudo WEB_PORT=8090 ./install-apache.sh` for another one).
To update: `git pull`, then the same command. The data is in `/var/lib/labmap`; what LabMap had in Docker or with `start.sh` is taken along the first time.

## Follow a real switch

LabMap only reads (SNMP v2c, GETBULK); it can't change anything on a switch. **Connect** tells for each one whether its data comes in, and if not, why.

1. On the switch, turn on SNMP with a **read-only** community, and allow only the computer LabMap runs on. Turn on LLDP too, if the switch has it.
2. In LabMap, open **Connect**, and enter the IP address of the switch and the community.

That reads the switch once. **Read all again** reads all of them. LabMap doesn't look by itself unless you turn on **Read them again every minute by itself**.
**Disconnect** forgets the SNMP community but keeps everything that was read.

The switch then decides mode, VLANs and speed of its ports. Port names, uplink marks and cables you draw stay yours.

Once two or more switches are followed, LabMap draws the cables between them. LLDP names both ports exactly. Without LLDP it works them out
from the MAC addresses each port has seen, which has limits: a switch in between that LabMap doesn't follow stays unnoticed, and the cables
of a LAG can't be told apart. A cable you drew yourself is never replaced.

It uses the standard tables (IF-MIB, Q-BRIDGE-MIB, BRIDGE-MIB, IEEE8023-LAG-MIB, LLDP-MIB) and is tested against simulated switches.
SNMP v2c isn't encrypted, and the community is stored readable in LabMap's database, so don't reuse a password for it.

## Two firewalls, one standing by

Open the details of one firewall in the diagram and choose the other one under **Failover**. **Read all again** then finds out which one is working.
With **Read them again every minute by itself** on, LabMap looks every 5 seconds, so it notices a takeover when it happens.
It needs no login to the firewalls and works with any make, because it looks from outside:

1. **Give each firewall an IP address of its own**, different from the one they share. If one stops answering three times in a row, the other one is working.
2. **To tell them apart while both are on**, also enter the shared IP address, follow the switch they are plugged into, and draw both cables.
   LabMap sees at which port the shared address is. LabMap must run in the same network as that address for this.

A device that is cut off from LabMap looks the same as one that is off.

## Develop

```bash
cd backend && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest
cd frontend && npm test
```

For live reload, run the backend as above and `npm run dev` in `frontend/`.

| Path | What |
|---|---|
| `backend/app/models.py` | The lab document and its rules |
| `backend/app/db.py` | SQLite; the lab is one JSON document with a revision number |
| `backend/app/scanner.py`, `checker.py`, `probe.py` | Scan, status checks, and the probes both use |
| `backend/app/subnets.py`, `survey.py` | Finding the subnets, and mapping the whole network in one go |
| `backend/app/pairs.py` | Which device of a failover pair is working |
| `backend/app/check.py` | One look at everything, and what changed |
| `backend/app/snmp.py`, `switches.py`, `cables.py` | SNMP reader, following switches, and finding the cables between them |
| `frontend/src/model.ts` | The same rules in the browser, and the problem finder |
| `frontend/src/store.ts` | State, undo/redo, autosave |
| `frontend/src/landscape.ts`, `World.tsx` | The whole network in 3D |
| `frontend/src/graph.ts`, `hologram.ts`, `Flow.tsx` | The way data takes, the 3D drawing, and the page around it |
| `backend/app/vlans.py`, `history.py` | The VLANs of the firewall against the switches, and what changed since the last mapping |
| `frontend/src/Connect.tsx` | Connecting switches and firewalls, and whether their data comes in |
| `frontend/src/wiring.ts`, `PortMap.tsx` | The diagram |
| `frontend/src/plan.ts`, `Structure.tsx` | How the network is built, as the user tells it |
| `frontend/src/lanes.ts`, `Vlans.tsx` | What each VLAN is for, where it comes from and its port |
| `frontend/src/Panel.tsx` | The details of a device or cable |

## Settings

| Variable | Default | |
|---|---|---|
| `LABMAP_DB` | `data/labmap.db` | Where the database is |
| `LABMAP_CHECK_INTERVAL` | `60` | Seconds between checks of a device |
| `LABMAP_SYNC_INTERVAL` | `60` | Seconds between reads of a followed switch (at least 15), with **Read them again every minute by itself** on |
| `HOST`, `PORT` | `127.0.0.1`, `8420` | For `start.sh` (Docker: `PORT` only) |

## Limits

- A scan only sees devices that are awake and reachable. Devices behind a router *further down* can't be reached, so run LabMap there. Guest Wi-Fi usually hides devices from each other.
- Finding the subnets sends four pings towards 1.1.1.1. In every 192.168.x and 172.16.x network, and those near the known ones, it tries .1 and .254 (ping, and ports 443, 80 and 22). Where both are silent, it pings twelve addresses that devices often have. The rest of 172.x and 10.x is too large: it looks at some usual places there, and goes on where a router answers.
- A VLAN where nothing answers LabMap can only be found by reading the firewall or a switch over SNMP, or be entered under **Edit VLANs**.
- Of a subnet with more than 1024 addresses, only the parts where something is known to be are scanned.
- SNMP v2c sends the community unencrypted. **Map my network** sends it to the devices found, except phones, PCs, printers, storage and cameras.
- Makers' names come from the `ieee-data` package (`/usr/share/ieee-data/oui.csv`), when it is installed.
- IPv4 only. MAC addresses are found only for devices in the same network segment.
- There is no HTTPS built in; put a reverse proxy in front before using it outside your own network.
- Forgot the password? Stop LabMap and run
  `sqlite3 data/labmap.db "DELETE FROM settings; DELETE FROM sessions"`, then choose a new one. Your lab stays.

## Thanks

The ideas for port tables, racks and discovery come from [homelab-diagram](https://github.com/Goblinmine/homelab-diagram)
and [homelable](https://github.com/Pouzor/homelable), both MIT licensed. LabMap has its own code.
