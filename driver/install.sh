#!/bin/bash
#
# Provisional installer: puts the built driver in place and runs it as a systemd
# service. Build first, then run as root:
#
#   task driver:install        # builds, then runs this under sudo
#
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
    echo "error: run this as root" >&2
    exit 1
fi

cd "$(dirname "$0")"

LOCATION=${LOCATION:-/opt/pipaper/driver}
# The driver polls ${STATE_DIR}/config.json (see README.md for the format).
STATE_DIR=${STATE_DIR:-/var/lib/pipaper}
SERVICE=pipaper-driver

if [[ ! -x build/pipaper-driver ]]; then
    echo "error: build/pipaper-driver not found; run 'task driver:build' first" >&2
    exit 1
fi

if [[ ! -e /dev/spidev0.0 ]]; then
    echo "warning: /dev/spidev0.0 is missing, so SPI is probably disabled." >&2
    echo "         Enable it with 'sudo raspi-config nonint do_spi 0' and reboot." >&2
fi

echo "Installing to ${LOCATION}"
install -d "${LOCATION}" "${STATE_DIR}"
install -m 0755 build/pipaper-driver "${LOCATION}/pipaper-driver"
rm -rf "${LOCATION}/assets"
cp -r assets "${LOCATION}/assets"

# Give a fresh install something to show; never overwrite a real config.
if [[ ! -e "${STATE_DIR}/config.json" ]]; then
    echo "Writing starter config to ${STATE_DIR}/config.json"
    echo '{"type": "TEXT", "config": {"text": "Hello, pipaper!"}}' > "${STATE_DIR}/config.json"
fi

echo "Creating systemd service"
# Runs as root: WiringPi needs GPIO and SPI access.
cat <<EOF > /etc/systemd/system/${SERVICE}.service
[Unit]
Description=pipaper e-paper display driver

[Service]
Type=simple
WorkingDirectory=${LOCATION}
Environment=PIPAPER_CONFIG=${STATE_DIR}/config.json
Environment=PIPAPER_ASSETS_DIR=${LOCATION}/assets
ExecStart=${LOCATION}/pipaper-driver
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

echo "Enabling and (re)starting ${SERVICE}"
systemctl daemon-reload
systemctl enable "${SERVICE}.service"
systemctl restart "${SERVICE}.service"

echo "Done! Follow logs with: journalctl -u ${SERVICE} -f"
