# LabMap

A self-hosted map of your homelab: your infrastructure in layers and in 3D, ports and VLANs, an inventory, a network scan and live status.

## What it does

- **Overview**: only the infrastructure, in layers: internet, firewall, core, main switches, access switches and access points. Press **Map my network** and LabMap
  finds the subnets, switches, firewalls, VLANs and cables by itself. VLANs, ports and cables need the SNMP community of your switches
- **Your structure**: press **Change the structure** to tell which firewall, core and main switches you have and what hangs under them. No SNMP needed.
  Cables that LabMap reads from the switches count first
- **One firewall, its VLANs on demand**: the VLAN gateways that were found become addresses of the firewall by themselves, not boxes of their own. Click the firewall or a switch for its VLANs,
  or press **Show VLANs**. **Edit VLANs** says what each one is for, which device it comes from, and its port there
- **Ports and VLANs**: every switch port with its mode (access or trunk), VLAN, tagged VLANs, speed, uplink mark and what is connected to it.
  Change many ports at once ("1-12, 15"), and see per VLAN which ports are in it. The sockets are drawn like the real ones, in the colour of their VLAN
- **Port map**: a diagram of every firewall and switch with its ports. Which port goes to which port of which switch, the uplink of each switch, access and trunk ports, and the VLANs on them
- **3D view, whole network**: the same infrastructure as a colourful landscape, with simulated data on its way to the internet, and the VLANs when asked for
- **3D view, cables and path**: which way data goes from one device to another, port by port, and between VLANs through the working firewall. Shows what is plugged into
  every switch (also what you never drew), trunk or access with the VLAN IDs, and how much data each cable carries each way
- **Reads real switches**: ports, VLANs, links and traffic of managed switches over SNMP
- **Compares the VLANs** on the firewall with those on the switches: a VLAN that is on one side only, tagged on one side and untagged on the other,
  or lost on a cable on the way
- **Remembers what it found**: after every mapping you see which devices, subnets, VLANs and cables are new, gone or different. The last 20 are kept
- **Checks when you ask**: press **Check network** and see what changed since the last time. In between, the picture stays as it was
- **Cables between switches**: drawn automatically, port to port, and moved when the switches report another port
- **Racks**: which device is in which unit
- **Your own device types**: choose **Create or remove a type** wherever a type is chosen, such as under Discover, and say what it works like
- **VMs and containers** inside the device they run on
- **Light and dark theme**: the sun or moon button at the top
- **Find anything**: Ctrl+K finds any device, and one click under Ports shows only one VLAN
- **All switches at a glance**: which switch is connected to which, port by port, and which ports each VLAN has on every switch
- **Inventory**: add devices, connect their ports, save and open a backup, search, sort, and a list of problems (duplicate IPs, wrong subnet, VLAN or trunk mismatch)
- **Discover**: scans private ranges with ping, TCP and ARP, without root or nmap. Finds the subnets by itself too
- **Failover pairs**: for two firewalls of which one takes over, shows which one is working now, says when the other takes over, and keeps the history
- **Status**: ping, TCP, HTTP or HTTPS check per device
- **Login**: one password, chosen on the first visit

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

LabMap only reads (SNMP v2c, GETBULK); it can't change anything on a switch. Under Overview, **Data from your switches and firewalls** tells for each one whether its data comes in, and if not, why.

1. On the switch, turn on SNMP with a **read-only** community, and allow only the computer LabMap runs on. Turn on LLDP too, if the switch has it.
2. In LabMap, add the switch and enter its IP address.
3. Open **Ports**, choose the switch, press **Follow real switch** and enter the community.

That reads the switch once. **Check network** at the top reads all of them again, looks which firewall is working, and lists what changed: VLANs, links,
cables and takeovers. LabMap doesn't look by itself unless you turn on **Keep checking by itself** there. **Stop following** forgets the SNMP community
but keeps everything that was read. The checks of single devices (ping, HTTP and so on) are separate, and run whenever you set them.

The switch then decides mode, VLANs and speed of its ports. Port names, uplink marks and cables you draw stay yours.

Once two or more switches are followed, LabMap draws the cables between them. LLDP names both ports exactly. Without LLDP it works them out
from the MAC addresses each port has seen, which has limits: a switch in between that LabMap doesn't follow stays unnoticed, and the cables
of a LAG can't be told apart. A cable you drew yourself is never replaced; Ports tells you when the switches disagree with it.

It uses the standard tables (IF-MIB, Q-BRIDGE-MIB, BRIDGE-MIB, IEEE8023-LAG-MIB, LLDP-MIB) and is tested against simulated switches.
SNMP v2c isn't encrypted, and the community is stored readable in LabMap's database, so don't reuse a password for it.

## Two firewalls, one standing by

Select one of the firewalls under **Inventory** and choose the other one under **Failover**. **Check network** then finds out which one is working.
With **Keep checking by itself** on, LabMap looks every 5 seconds, so it notices a takeover when it happens.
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
| `frontend/src/Overview.tsx`, `Infra.tsx` | The overview, and the network in layers |
| `frontend/src/plan.ts`, `Structure.tsx` | How the network is built, as the user tells it |
| `frontend/src/lanes.ts`, `Vlans.tsx` | What each VLAN is for, where it comes from and its port |
| `frontend/src/Ports.tsx`, `Racks.tsx`, `Panel.tsx`, `Inventory.tsx`, `Discover.tsx` | The views |

## Settings

| Variable | Default | |
|---|---|---|
| `LABMAP_DB` | `data/labmap.db` | Where the database is |
| `LABMAP_CHECK_INTERVAL` | `60` | Seconds between checks of a device |
| `LABMAP_SYNC_INTERVAL` | `60` | Seconds between reads of a followed switch (at least 15), with **Keep checking by itself** on |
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
