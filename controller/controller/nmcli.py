import asyncio


async def _command(binary: str, *args: str) -> None:
    process = await asyncio.create_subprocess_exec(
        binary,
        *args,
        stdout = asyncio.subprocess.PIPE,
        stderr = asyncio.subprocess.STDOUT
    )
    res, _ = await process.communicate()
    content = res.decode().strip()
    if process.returncode != 0:
        raise RuntimeError(f"{binary} failed ({process.returncode}): {content}")

async def set_network(ssid: str, passkey: str) -> None:
    try:
        await _command(
            "nmcli",
            "connection",
            "delete",
            "id",
            "pipaper-wifi"
        )
    except RuntimeError:
        print("no connection to clean up")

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
        "pipaper-wifi",
        "password",
        passkey
    )
