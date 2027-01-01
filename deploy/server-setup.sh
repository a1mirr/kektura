#!/bin/bash
# Makes room on a small server (1 GB RAM): trims old logs and adds 2 GB of swap, which the
# Next.js build needs to avoid running out of memory. Safe to run again. Run as root: sudo bash server-setup.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

echo "Cleaning up old journal logs..."
journalctl --vacuum-time=3d

echo "Checking for large logs in /var/log..."
find /var/log -type f -name "*.log" -size +100M -exec truncate -s 0 {} \;

if ! grep -q "swapfile" /etc/fstab; then
  echo "Creating 2GB swap file..."
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo "/swapfile none swap sw 0 0" >> /etc/fstab
  echo "Swap created!"
else
  echo "Swap file already exists."
fi

cat <<'EOF' > /etc/sysctl.d/99-kektura-tcp.conf
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.ipv4.tcp_mtu_probing = 1
net.ipv4.tcp_slow_start_after_idle = 0
EOF
sysctl --system >/dev/null
