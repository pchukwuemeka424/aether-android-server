#!/usr/bin/env bash
# Snapshot monitor for an Aether Android server.
#   monitor
#   ssh -p 8022 USER@DEVICE_IP monitor

set -u
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export PATH="$PREFIX/bin:/system/bin:${PATH:-}"

hr() { printf '%s\n' '----------------------------------------'; }

lan_ip() {
  local ip=""
  if command -v ifconfig >/dev/null 2>&1; then
    ip="$(ifconfig wlan0 2>/dev/null | awk '/inet / {gsub("addr:","",$2); print $2; exit}')"
    if [ -z "$ip" ]; then
      ip="$(ifconfig 2>/dev/null | awk '
        /^[a-zA-Z0-9._-]+:/ { iface=$1; sub(":","",iface) }
        /inet / {
          addr=$2; sub("addr:","",addr);
          if (iface !~ /^(lo|ccmni|rmnet|dummy|tun)/ && addr !~ /^127\./) { print addr; exit }
        }')"
    fi
  fi
  echo "${ip:-unknown}"
}

port=8080
if [ -f "$HOME/aether/config.json" ]; then
  port="$(node -e "try{process.stdout.write(String(require(process.env.HOME + '/aether/config.json').port||8080))}catch{process.stdout.write('8080')}" 2>/dev/null || echo 8080)"
fi

echo "AETHER ANDROID SERVER"
echo "time     : $(date '+%Y-%m-%d %H:%M:%S')"
echo "host     : $(getprop ro.product.model 2>/dev/null || hostname) / Android $(getprop ro.build.version.release 2>/dev/null || echo '?')"
echo "uptime   : $(uptime)"
hr

echo "CPU / LOAD"
if [ -r /proc/loadavg ]; then
  echo "loadavg  : $(cat /proc/loadavg)"
fi
if command -v ps >/dev/null 2>&1; then
  cpu_sum=$(ps -A -o pcpu= | awk '{s+=$1} END {printf "%.1f", s+0}')
  cores=$(nproc 2>/dev/null || echo 1)
  echo "cpu      : ${cpu_sum}% across ${cores} cores"
fi
hr

echo "MEMORY"
free -h 2>/dev/null || true
hr

echo "DISK"
df -h "$HOME" /storage/emulated/0 2>/dev/null | awk 'NR==1 || !seen[$1]++'
hr

echo "BATTERY"
if command -v termux-battery-status >/dev/null 2>&1; then
  timeout 4 termux-battery-status 2>/dev/null || echo "termux-battery-status unavailable (install the Termux:API app)"
else
  echo "termux-api command not found"
fi
hr

echo "SSH"
if pgrep -x sshd >/dev/null 2>&1; then
  echo "sshd     : running (pid $(pgrep -x sshd | tr '\n' ' '))"
else
  echo "sshd     : NOT running"
fi
echo "sessions : $(pgrep -c sshd-session 2>/dev/null || echo 0)"
hr

echo "LISTEN"
if command -v ss >/dev/null 2>&1; then
  ss -lnt 2>/dev/null || true
else
  netstat -tln 2>/dev/null || true
fi
hr

echo "TOP PROCESSES"
ps -A -o pid,pcpu,pmem,rss,etime,args 2>/dev/null | head -n 1
ps -A -o pid,pcpu,pmem,rss,etime,args 2>/dev/null | awk 'NR>1' | sort -k2 -nr | head -n 8
hr

echo "DASHBOARD"
if pgrep -f "node .*/aether/server.js" >/dev/null 2>&1 || pgrep -f "node .*/home-dashboard/server.js" >/dev/null 2>&1 || pgrep -f "node server.js" >/dev/null 2>&1; then
  echo "web ui   : running on http://$(lan_ip):$port"
else
  echo "web ui   : stopped (start with: aether start)"
fi
