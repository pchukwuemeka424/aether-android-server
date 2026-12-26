# Aether

Aether is a local Android server dashboard. Install it on a phone running Termux, open the printed URL in any browser on the same Wi-Fi, and watch the device in real time. There is no account, password, or login screen.

![Aether overview dashboard showing live CPU, memory, storage, battery, health score, alerts, and services](docs/screenshots/overview.png)

## Purpose

Aether turns an Android phone into a small, always-on server that you can inspect from a laptop, tablet, or another phone. It is built for people who host personal apps, SSH into Termux, and need a clear view of CPU, memory, storage, battery, processes, projects, and alerts without installing a cloud agent or creating an account.

Use Aether when you want to:

- See whether the phone is healthy before you leave a service running
- Start, stop, and inspect Termux projects from a browser
- Copy SSH commands and confirm that remote access is up
- Share one dashboard URL with people on the same trusted local network

## How it works

Aether runs entirely on the Android device.

1. Termux hosts Node.js, OpenSSH, and the Aether files in `~/aether`.
2. The `aether` command starts `server.js` and binds the dashboard to port `8080` on every network interface.
3. A collector samples the phone every 3 seconds. It records CPU, memory, swap, storage, battery, load, processes, network addresses, SSH, and running projects.
4. The last 180 samples stay in memory, which is about 9 minutes of history for the charts.
5. The browser loads the Aether interface and refreshes from the local JSON APIs. The bell icon opens the current notifications.
6. Anyone on the same Wi-Fi can open `http://DEVICE_IP:8080`. The product is designed for a trusted local network and opens without a login.

```text
Android phone (Termux)
  └─ aether start
        ├─ collector  → live metrics, history, alerts
        ├─ dashboard  → http://DEVICE_IP:8080
        └─ sshd       → ssh -p 8022 USER@DEVICE_IP

Laptop / phone browser on the same Wi-Fi
  └─ Overview, Performance, Projects, Alerts, Settings
```

The dashboard URL is printed by the installer and by `aether url`. Replace `DEVICE_IP` and `USER` with the values for that phone.

## Screenshots

These screenshots were captured from a live Aether install.

### Overview

The overview page is the home screen. It shows the device name, LAN IP, health score, CPU, memory, storage, battery, active alerts, the system trend, and the status of `sshd`, the dashboard, and the collector.

![Aether overview with health score, system trend, and running services](docs/screenshots/overview.png)

### Notifications

The header bell shows the number of active alerts. Open it to read each warning, then use **View all alerts** to open the full Alerts page.

![Aether notification panel listing swap and load warnings](docs/screenshots/notifications.png)

### Performance and memory

Performance tracks current CPU, averages, peaks, load, and uptime. Memory tracks RAM, cache, swap, and recent history.

![Aether performance page with CPU and load history](docs/screenshots/performance.png)

![Aether memory page with RAM and swap history](docs/screenshots/memory.png)

### Projects

Projects lists apps found in the Termux home directory. You can start, stop, restart, and read logs. New projects are registered with a folder that stays inside the home directory.

![Aether projects page with the dashboard running and a register form](docs/screenshots/projects.png)

### Alerts

Alerts lists live threshold warnings and a short history of recent changes. Default checks include memory, swap, battery, temperature, disk, load, and service health.

![Aether alerts page with current warnings and history](docs/screenshots/alerts.png)

### SSH access

SSH Access shows whether the daemon is running, the port, session count, and copy-ready login and monitor commands.

![Aether SSH Access page with a copy-ready login command](docs/screenshots/ssh.png)

### Settings

Settings stores refresh timing and warning thresholds in the browser. The product card shows the installed version, dashboard URL, install folder, and that login is not required. **Export snapshot** downloads the current metrics, history, and alerts as JSON.

![Aether settings page with thresholds, product details, and no-login status](docs/screenshots/settings.png)

### Phone layout

On a phone, Aether keeps the same live cards, health score, alerts, and notification panel. The menu button opens the full navigation.

![Aether overview on a phone-sized screen](docs/screenshots/mobile.png)

![Aether notifications panel on a phone-sized screen](docs/screenshots/mobile-notifications.png)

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

- Android phone or tablet
- [Termux](https://f-droid.org/packages/com.termux/) from F-Droid
- A computer or phone on the same Wi-Fi network
- Optional: Termux:API for battery readings
- Optional: Termux:Boot so Aether starts after reboot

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

That creates `dist/aether-1.0.0.zip` for other people to install. The archive includes this README and the screenshots in `docs/screenshots`.

## Notes

- Keep Termux open, or install Termux:Boot and disable battery optimization for Termux.
- The dashboard is meant for a trusted local network. It opens without a login by design.
- Battery details need the Termux:API app plus `pkg install termux-api`.
- History lives in memory. Restarting Aether starts a new chart window.

## License

Aether is released under the [MIT License](LICENSE).
