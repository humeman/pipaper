#!/bin/bash
#
# Provisional installer: puts the controller in place with its own virtualenv and
# runs it as a systemd service. Run as root, on the Pi:
#
#   task controller:install    # runs this under sudo
#
# Needs network access the first time (and whenever requirements.txt changes), to
# install the Python dependencies. Safe to re-run: it updates the code and restarts.
#
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
    echo "error: run this as root" >&2
    exit 1
fi

cd "$(dirname "$0")"

LOCATION=${LOCATION:-/opt/pipaper/controller}
# The controller writes ${STATE_DIR}/config.json for the driver, and keeps program.json beside it.
STATE_DIR=${STATE_DIR:-/opt/pipaper}
SERVICE=pipaper-controller
SYSTEMD_DIR=${SYSTEMD_DIR:-/etc/systemd/system}
PYTHON=${PYTHON:-python3}
VENV="${LOCATION}/.venv"

# StrEnum, used throughout, is 3.11+.
if ! "${PYTHON}" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2> /dev/null; then
    echo "error: need Python 3.11 or newer (looked for '${PYTHON}'; override with PYTHON=...)" >&2
    exit 1
fi
if ! "${PYTHON}" -c 'import ensurepip, venv' 2> /dev/null; then
    echo "error: Python's venv module is missing; on Raspberry Pi OS: sudo apt install python3-venv" >&2
    exit 1
fi
if ! command -v git > /dev/null; then
    echo "error: git is needed to install the 'bless' dependency; on Raspberry Pi OS: sudo apt install git" >&2
    exit 1
fi

# Not fatal: the controller starts and retries without them, but it can't do its job.
if ! systemctl cat bluetooth.service > /dev/null 2>&1; then
    echo "warning: no bluetooth.service here, so the controller will have nothing to register with" >&2
fi
if ! command -v nmcli > /dev/null; then
    echo "warning: nmcli is missing, so setting WiFi from the app won't work" >&2
fi

echo "Installing to ${LOCATION}"
install -d "${LOCATION}" "${STATE_DIR}"
rm -rf "${LOCATION}/controller"
cp -r controller "${LOCATION}/controller"
find "${LOCATION}/controller" -name __pycache__ -prune -exec rm -rf {} +

# A virtualenv can't be moved, so build it here instead of copying one. Only touch pip
# when requirements.txt changed since the last successful install (the stamp is written
# last, so a failed install is retried on the next run).
stamp="${VENV}/.requirements.sha256"
wanted=$(sha256sum requirements.txt | cut -d ' ' -f 1)
if [[ ! -x "${VENV}/bin/python" ]]; then
    echo "Creating virtualenv ${VENV}"
    rm -rf "${VENV}"
    "${PYTHON}" -m venv "${VENV}"
fi
if [[ ! -f "${stamp}" || "$(cat "${stamp}")" != "${wanted}" ]]; then
    echo "Installing requirements"
    "${VENV}/bin/pip" install --disable-pip-version-check -r requirements.txt
    echo "${wanted}" > "${stamp}"
else
    echo "Requirements are already installed"
fi

echo "Creating systemd service"
# Delays between restarts that grow up to a cap need systemd 254; older ones retry at RestartSec.
systemd_version=$(systemctl --version | awk 'NR == 1 { print $2 }')
backoff=""
if [[ "${systemd_version}" =~ ^[0-9]+$ ]] && (( systemd_version >= 254 )); then
    backoff=$'RestartSteps=5\nRestartMaxDelaySec=30\n'
fi

# Runs as root, like the driver: it needs the system D-Bus to register with BlueZ, nmcli to
# change the WiFi, and to write the driver's config.
#
# It is never allowed to give up. It may start before the Bluetooth adapter is ready, or
# lose bluetoothd under it, and nobody can SSH in to fix a Pi that has stopped retrying
# (StartLimitIntervalSec=0 turns off the "too many restarts" cutoff). PartOf= restarts it
# along with bluetoothd, since its BlueZ registration doesn't survive that.
cat <<EOF > "${SYSTEMD_DIR}/${SERVICE}.service"
[Unit]
Description=pipaper controller (Bluetooth service and display scheduler)
Wants=bluetooth.service
After=bluetooth.service
PartOf=bluetooth.service
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${LOCATION}
Environment=PYTHONUNBUFFERED=1
Environment=PIPAPER_CONFIG=${STATE_DIR}/config.json
ExecStart=${VENV}/bin/python -m controller
Restart=always
RestartSec=3
${backoff}TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF

echo "Enabling and (re)starting ${SERVICE}"
systemctl daemon-reload
systemctl enable "${SERVICE}.service"
systemctl restart "${SERVICE}.service"

# It restarts itself forever, so a broken install wouldn't show up as a failure above.
sleep 3
if ! systemctl is-active --quiet "${SERVICE}.service"; then
    echo "warning: ${SERVICE} isn't staying up; it will keep retrying. Look at: journalctl -u ${SERVICE} -e" >&2
fi

echo "Done! Follow logs with: journalctl -u ${SERVICE} -f"
