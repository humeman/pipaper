import asyncio
import re

# The profile the app manages. A new network is first tried under _TRIAL, and only takes over this
# name once it has connected: if it fails, whatever worked before is still there.
_PROFILE = "pipaper-wifi"
_TRIAL = "pipaper-wifi-new"

_MAX_DETAIL = 200

# NetworkManager only keeps the access point it is connected to in its list: it hardly scans while
# associated, and `connect` can only join something in that list. So before connecting we ask for a
# scan for this very SSID (which also finds hidden networks) and wait for it to show up.
_SCAN_POLLS = 15
_SCAN_INTERVAL = 1.0


class CommandFailed(RuntimeError):
    def __init__(self, binary: str, code: int | None, output: str):
        super().__init__(f"{binary} failed ({code}): {output}")
        self.code = code
        self.output = output


class NetworkError(Exception):
    """A network change that didn't work. The message is fit to show the person who asked."""


async def _command(binary: str, *args: str) -> str:
    process = await asyncio.create_subprocess_exec(
        binary,
        *args,
        stdout = asyncio.subprocess.PIPE,
        stderr = asyncio.subprocess.STDOUT
    )
    res, _ = await process.communicate()
    content = res.decode().strip()
    if process.returncode != 0:
        raise CommandFailed(binary, process.returncode, content)
    return content

async def _delete(name: str) -> None:
    try:
        await _command("nmcli", "connection", "delete", "id", name)
    except CommandFailed:
        pass # nothing by that name

async def _wait_until_visible(ssid: str) -> bool:
    """Scan for `ssid` and wait for NetworkManager to list it. False if it never appears."""
    try:
        await _command("nmcli", "dev", "wifi", "rescan", "ifname", "wlan0", "ssid", ssid)
    except CommandFailed as e:
        print(f"scan request refused ({e.output}); trying with what is already listed")

    for poll in range(_SCAN_POLLS):
        listing = await _command("nmcli", "-t", "-f", "SSID", "dev", "wifi", "list", "ifname", "wlan0", "--rescan", "no")
        # Terse output escapes ':' and '\\' with a backslash.
        if ssid in (re.sub(r"\\(.)", r"\1", line) for line in listing.splitlines()):
            return True
        if poll < _SCAN_POLLS - 1:
            await asyncio.sleep(_SCAN_INTERVAL)
    return False

def _explain(failure: CommandFailed, ssid: str, passkey: str) -> str:
    out = failure.output.replace(passkey, "***") if passkey else failure.output
    if "No network with SSID" in out:
        return (
            f"The display can't find a network called \"{ssid}\". "
            "It can only join 2.4 GHz networks, and the name has to match exactly (capitals and spaces too)."
        )
    if "Secrets were required" in out or "(7)" in out:
        return f"\"{ssid}\" refused the password."
    if "Timeout expired" in out or failure.code == 3:
        return f"Timed out trying to join \"{ssid}\"."
    return f"Couldn't join \"{ssid}\": {out[:_MAX_DETAIL] or f'nmcli exited with {failure.code}'}"

async def set_network(ssid: str, passkey: str) -> None:
    """Join a WiFi network, replacing the one set up before.

    Raises NetworkError, with a message for the user, if it can't."""
    try:
        await _delete(_TRIAL) # left over from an attempt that was cut short
        try:
            if not await _wait_until_visible(ssid):
                print(f"{ssid!r} didn't show up in a scan; letting nmcli try anyway")
            await _command(
                "nmcli",
                "--wait",
                "30",
                "dev",
                "wifi",
                "connect",
                ssid,
                "ifname",
                "wlan0",
                "name",
                _TRIAL,
                "password",
                passkey
            )
        except CommandFailed as e:
            await _delete(_TRIAL) # a failed attempt can leave its profile behind
            raise NetworkError(_explain(e, ssid, passkey)) from e
    except FileNotFoundError as e:
        raise NetworkError("NetworkManager (nmcli) isn't installed on the display.") from e

    # Connected. Only now is the old profile replaced.
    await _delete(_PROFILE)
    try:
        await _command("nmcli", "connection", "modify", _TRIAL, "connection.id", _PROFILE)
    except CommandFailed:
        print(f"connected to {ssid}, but couldn't rename the profile")
