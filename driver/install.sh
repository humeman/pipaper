#!/bin/bash
#
# Provisional installer: puts the built driver in place and runs it as a systemd
# service, and starts bluetoothd without its MIDI plugin (see the end of this
# file for why the controller needs that). Build first, then run as root:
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
STATE_DIR=${STATE_DIR:-/opt/pipaper}
SERVICE=pipaper-driver
SYSTEMD_DIR=${SYSTEMD_DIR:-/etc/systemd/system}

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
cat <<EOF > "${SYSTEMD_DIR}/${SERVICE}.service"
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

# bluetoothd's MIDI plugin makes the Pi read the Bluetooth MIDI service of whatever connects to it.
# Linux laptops running BlueZ expose one, and it needs an encrypted link. The Pi isn't pairable, so it
# refuses the pairing it triggered itself, and the laptop hangs up a second or two after connecting.
# (Phones don't have the service.) Nothing here uses MIDI, so run bluetoothd without that plugin.
# Idempotent: bluetoothd, and with it the controller's BlueZ registration, is only restarted on a change.
install_bluetooth_dropin() {
    local dropin_dir="${SYSTEMD_DIR}/bluetooth.service.d"
    local dropin="${dropin_dir}/no-midi.conf"

    if ! systemctl cat bluetooth.service > /dev/null 2>&1; then
        echo "warning: no bluetooth.service here; skipping the bluetoothd MIDI fix" >&2
        return
    fi

    # Keep whatever command line this distribution's own unit uses, and add the flag.
    local exec_line
    exec_line=$(systemctl cat bluetooth.service | sed -n 's/^ExecStart=//p' | head -n 1)
    if [[ -z "${exec_line}" || ! -x "${exec_line%% *}" ]]; then
        echo "warning: couldn't find bluetoothd (got '${exec_line}'); skipping the MIDI fix" >&2
        return
    fi

    local wanted
    wanted=$(printf '[Service]\nExecStart=\nExecStart=%s --noplugin=midi' "${exec_line}")
    if [[ -f "${dropin}" && "$(cat "${dropin}")" == "${wanted}" ]]; then
        echo "bluetoothd already runs without the MIDI plugin"
        return
    fi

    echo "Starting bluetoothd without its MIDI plugin (${dropin})"
    install -d "${dropin_dir}"
    printf '%s\n' "${wanted}" > "${dropin}"
    systemctl daemon-reload
    systemctl restart bluetooth.service
    echo "note: bluetoothd was restarted; the pipaper-controller service restarts along with it, but a controller started by hand needs restarting (it registers with BlueZ at startup)"
}

install_bluetooth_dropin

echo "Done! Follow logs with: journalctl -u ${SERVICE} -f"
