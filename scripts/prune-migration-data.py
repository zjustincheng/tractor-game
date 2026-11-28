#!/usr/bin/env python3
"""Remove Tractor's retired Compose data after verified recovery and retention."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
PROOF = DATA / "operations" / "restore-drill.json"
VOLUME = "tractor-game_match-data"
ELIGIBLE_AT = dt.datetime(2026, 12, 29, tzinfo=dt.timezone.utc)
MIGRATION_DIR = re.compile(r"k8s-migration-\d{8}T\d{6}Z\Z")


def migration_archives() -> list[Path]:
    if not DATA.exists():
        return []
    found = []
    for path in DATA.iterdir():
        if MIGRATION_DIR.fullmatch(path.name):
            if path.is_symlink() or not path.is_dir():
                raise RuntimeError(f"Refusing unexpected migration path: {path}")
            found.append(path)
    return sorted(found)


def volume_is_referenced() -> bool:
    result = subprocess.run(
        ["docker", "ps", "-aq", "--filter", f"volume={VOLUME}"],
        check=True,
        capture_output=True,
        text=True,
    )
    return bool(result.stdout.strip())


def verify_receipt() -> None:
    try:
        receipt = json.loads(PROOF.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError("The local restore-drill verification receipt is missing or invalid.") from error
    required = {
        "postgresBackupVerified": True,
        "postgresRestoreVerified": True,
        "soloBackupVerified": True,
        "soloRestoreVerified": True,
        "helmRollbackVerified": True,
    }
    if any(receipt.get(key) is not value for key, value in required.items()):
        raise RuntimeError("Both store restores and the isolated Helm rollback must pass first.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="delete the listed retired data (default is a dry run)",
    )
    args = parser.parse_args()

    try:
        verify_receipt()
        archives = migration_archives()
        referenced = volume_is_referenced()
        volume_exists = subprocess.run(
            ["docker", "volume", "inspect", VOLUME],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode == 0
        print(f"Retention eligibility: {ELIGIBLE_AT.isoformat()}")
        print(f"Old Docker volume: {VOLUME} ({'referenced' if referenced else 'unused'})")
        print("Migration archive directories:")
        for path in archives:
            print(f"  {path.relative_to(ROOT)}")
        if volume_exists and referenced:
            raise RuntimeError("The old Docker volume is referenced by a container; nothing was removed.")
        if args.apply and dt.datetime.now(dt.timezone.utc) < ELIGIBLE_AT:
            raise RuntimeError("The 30-day retention period has not elapsed; nothing was removed.")
        if not args.apply:
            print("Dry run only. Use --apply after the retention date and a final volume-use check.")
            return 0

        for path in archives:
            shutil.rmtree(path)
        if volume_exists:
            subprocess.run(["docker", "volume", "rm", VOLUME], check=True)
        print("Retired migration data removed.")
        return 0
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Retention cleanup refused: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
