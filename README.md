# Aether

Aether is a home server dashboard for Android. It lets you use a spare phone as a small always-on server, then watch and manage that server from any browser on the same Wi-Fi. There is no account, password, or login screen.

## Why use a phone as a home server

A home server is a computer that stays on so your apps, files, and tools remain available on the local network. Many people already own a capable Android phone that can do this job after its daily use ends.

A phone is a practical home server because it:

- Is already paid for, so a first server does not require a new PC or cloud bill
- Uses little power compared with a desktop left running all day
- Has Wi-Fi, storage, and a battery that can ride through short power cuts
- Can run Linux tools through Termux, including Node.js, Python, SSH, and web apps
- Fits on a shelf and stays quiet

Typical home uses include a personal website, a small API, a bot, a file helper, a status page, or any Termux project you want reachable from a laptop or another phone.

The missing piece is visibility. A phone server is easy to start and hard to inspect. You cannot tell at a glance whether CPU is high, storage is filling up, the battery is draining, SSH is down, or a project has stopped. Aether exists to close that gap.

## Why you need Aether

Without a dashboard, running a phone server means opening Termux, remembering commands, and guessing what failed. Aether gives the phone the same kind of control panel people expect from a home server:

- **Health at a glance.** Overview shows CPU, memory, storage, battery, load, and a health score.
- **Project control.** Start, stop, restart, and read logs for apps living in the Termux home directory.
- **Remote access.** Confirm SSH is running and copy the login command for that phone.
- **Early warnings.** Alerts and the header bell report high memory, swap, load, heat, low battery, and service problems.
- **No extra account.** Open `http://DEVICE_IP:8080` on the same Wi-Fi and use it immediately.

Use Aether if you want a low-cost home server, already have an Android phone, and need a clear way to keep that phone reliable.

## Who this is for

- Someone turning an old Android phone into a home lab or personal server
- A developer hosting Node.js or Python apps in Termux
- Anyone who wants SSH access to the phone and a browser view of its health
- A household or small team sharing one trusted local dashboard URL

Aether is built for a trusted local network. It is a home and lab tool, not a public internet control panel.

## How it works

Aether runs entirely on the Android phone.

1. Termux hosts Node.js, OpenSSH, and the Aether files in `~/aether`.
2. The `aether` command starts `server.js` and binds the dashboard to port `8080`.
3. A collector samples the phone every 3 seconds. It records CPU, memory, swap, storage, battery, load, processes, network addresses, SSH, and running projects.
4. The last 180 samples stay in memory, which is about 9 minutes of history for the charts.
5. The browser loads the Aether interface and refreshes from the local JSON APIs. The bell icon opens current notifications.
6. Anyone on the same Wi-Fi can open `http://DEVICE_IP:8080`.

```text
Android phone used as the home server
  Termux
    └─ aether start
          ├─ collector  → live metrics, history, alerts
          ├─ dashboard  → http://DEVICE_IP:8080
          └─ sshd       → ssh -p 8022 USER@DEVICE_IP

Laptop, tablet, or another phone on the same Wi-Fi
  └─ Overview, Performance, Projects, Alerts, Settings
```

The dashboard URL is printed by the installer and by `aether url`. Replace `DEVICE_IP` and `USER` with the values for that phone.

## What you can do

### Watch the server

Overview is the home screen. It shows the device name, LAN IP, health score, CPU, memory, storage, battery, active alerts, the system trend, and the status of `sshd`, the dashboard, and the collector.

Performance tracks CPU, averages, peaks, load, and uptime. Memory tracks RAM, cache, swap, and recent history. Storage, Power, Network, and Processes cover the rest of the phone.

### Get notified

The header bell shows the number of active alerts. Open it to read each warning, then use **View all alerts** to open the full Alerts page. Default checks include memory, swap, battery, temperature, disk, load, and service health.

### Run projects

Projects lists apps found in the Termux home directory. You can start, stop, restart, and read logs. New projects are registered with a folder that stays inside the home directory. This is how a phone becomes useful as a home server: the apps stay on the device, and Aether shows whether they are actually running.

### Reach the phone over SSH

SSH Access shows whether the daemon is running, the port, session count, and copy-ready login and monitor commands.

### Adjust the dashboard

Settings stores refresh timing and warning thresholds in the browser. The product card shows the installed version, dashboard URL, install folder, and that login is not required. **Export snapshot** downloads the current metrics, history, and alerts as JSON.

On a phone-sized screen, the menu button opens the same navigation.

## Dashboard pages

| Page | What it shows |
| --- | --- |
| Overview | Health score, key metrics, alerts, trend, and services |
| Performance | CPU, load averages, peaks, uptime, and history |
| Memory | RAM, cache, swap, and history |
| Storage | Used and free capacity |
| Power | Battery level, temperature, and charge state |
| Network | Interfaces, addresses, and device identity |
| Processes | Running processes sorted by CPU or memory |
| Projects | Deployed apps, start/stop/restart, logs, and registration |
| Alerts | Live warnings and recent alert history |
| SSH Access | Daemon status and copy-ready remote commands |
| Settings | Refresh interval, warning thresholds, export, and product details |

## Requirements

- An Android phone or tablet to use as the server
- [Termux](https://f-droid.org/packages/com.termux/) from F-Droid
- A computer or phone on the same Wi-Fi network to open the dashboard
- Optional: Termux:API for battery readings
- Optional: Termux:Boot so Aether starts after reboot
- Recommended: keep the phone plugged in if it will stay on as a server

## Install

1. Copy this folder to the Android device, or unzip `aether-1.0.0.zip` in Termux.
2. Open Termux and run:

```bash
cd ~/aether-1.0.0   # or the folder you copied
bash install.sh
```

The installer:

- Installs Node.js, OpenSSH, process tools, and Termux:API helpers
- Copies Aether to `~/aether`
- Adds the `aether` and `monitor` commands
- Starts SSH and the dashboard
- Prints the dashboard URL for that device

Open the printed URL, for example `http://192.168.1.20:8080`. People on the same local network can open it immediately.

## Daily use

On the phone, in Termux:

```bash
aether start
aether status
aether url
aether restart
aether stop
monitor
```

From another computer:

```bash
ssh -p 8022 USER@DEVICE_IP
ssh -p 8022 USER@DEVICE_IP monitor
```

`monitor` prints a one-shot terminal snapshot of the same server.

A simple daily routine:

1. Leave the phone on power and Wi-Fi.
2. Run `aether start` if the dashboard is not already running.
3. Open the dashboard URL from your laptop.
4. Check Overview, then Projects, before you rely on a hosted app.

## Update

Copy the new files onto the device, then:

```bash
bash install.sh
aether restart
```

Existing project registrations in `~/aether/projects.json` are kept.

## Uninstall

```bash
bash ~/aether/uninstall.sh
```

## Configuration

Edit `~/aether/config.json` to change the product name, port, or bind address, then run `aether restart`.

```json
{
  "name": "Aether",
  "version": "1.0.0",
  "port": 8080,
  "host": "0.0.0.0"
}
```

Refresh timing and warning thresholds are saved in the browser from the Settings page.

## Share a release

From this project folder on a computer:

```bash
bash pack.sh
```

That creates `dist/aether-1.0.0.zip` for other people to install.

## Notes

- Keep Termux open, or install Termux:Boot and disable battery optimization for Termux.
- A phone used as a home server should stay on Wi-Fi. Mobile data addresses are not the LAN address other devices should use.
- The dashboard is meant for a trusted local network. It opens without a login by design.
- Battery details need the Termux:API app plus `pkg install termux-api`.
- History lives in memory. Restarting Aether starts a new chart window.

## License

Aether is released under the [MIT License](LICENSE).
