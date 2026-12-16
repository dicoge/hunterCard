#!/usr/bin/env python3
"""Check actual, non-store-signed production-profile AAB, never submit it."""
import hashlib
import json
import re
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ANDROID = "{http://schemas.android.com/apk/res/android}"
EXPECTED_ABIS = {"arm64-v8a", "armeabi-v7a", "x86", "x86_64"}
BARCODE = "com.google.mlkit.vision.codescanner.internal.GmsBarcodeScanningDelegateActivity"

def require(condition, message):
    if not condition:
        raise ValueError(message)

def check_elf_16k(data, name):
    # Only 64-bit architectures need this Android 15/16 page-size check.
    require(data[:5] == b"\x7fELF\x02" and data[5] in (1, 2), f"{name}: expected ELF64")
    order = "<" if data[5] == 1 else ">"
    phoff = struct.unpack_from(order + "Q", data, 32)[0]
    entsize, count = struct.unpack_from(order + "HH", data, 54)
    require(entsize >= 56 and count > 0 and phoff + entsize * count <= len(data), f"{name}: invalid program headers")
    loads = 0
    for i in range(count):
        off = phoff + i * entsize
        if struct.unpack_from(order + "I", data, off)[0] == 1:  # PT_LOAD
            loads += 1
            align = struct.unpack_from(order + "Q", data, off + 48)[0]
            require(align >= 16384, f"{name}: PT_LOAD alignment {align} < 16384")
    require(loads > 0, f"{name}: no PT_LOAD")

def inspect(aab, manifest, config, mapping):
    xml = ET.parse(manifest).getroot()
    require(xml.get("package") == "com.dicoge.holohunter", "incorrect Android package")
    sdk = xml.find("uses-sdk")
    require(sdk is not None and int(sdk.get(ANDROID + "targetSdkVersion", "0")) >= 36, "targetSdk below 36")
    activities = xml.findall("./application/activity")
    for label, predicate in [("MainActivity", lambda n: n.endswith(".MainActivity") or n == "MainActivity"), (BARCODE, lambda n: n == BARCODE)]:
        found = [a for a in activities if predicate(a.get(ANDROID + "name", ""))]
        require(len(found) == 1, f"{label}: expected one merged activity")
        require(found[0].get(ANDROID + "screenOrientation") in (None, "unspecified", "-1"), f"{label}: orientation still restricted")
    require("PAGE_ALIGNMENT_16K" in config.read_text(), "bundle config missing 16 KiB page alignment")
    content = mapping.read_text()
    require("# compiler: R8" in content and re.search(r"(?m)^\S.* -> \S+:$", content), "nonempty R8 mapping missing")
    require(re.search(r"(?m)^expo\.modules\.kotlin\.records\.Field -> expo\.modules\.kotlin\.records\.Field:$", content), "Expo Record Field annotation renamed or absent; image picker and manipulator reflection unsafe")
    with zipfile.ZipFile(aab) as z:
        names = z.namelist()
        dex = [i for i in z.infolist() if re.fullmatch(r"base/dex/classes(?:\d+)?\.dex", i.filename)]
        require(dex and all(i.file_size > 0 for i in dex), "DEX payload missing")
        libs = [n for n in names if re.fullmatch(r"base/lib/[^/]+/[^/]+\.so", n)]
        abis = {n.split("/")[2] for n in libs}
        require(abis == EXPECTED_ABIS, f"incorrect ABI set: {sorted(abis)}")
        verified = 0
        for lib in libs:
            if lib.split("/")[2] in {"arm64-v8a", "x86_64"}:
                check_elf_16k(z.read(lib), lib)
                verified += 1
        require(verified > 0, "no ELF64 libraries checked")
    return {
        "classification": "TEST ONLY; no Play upload key or submit",
        "package": xml.get("package"),
        "versionCode": xml.get(ANDROID + "versionCode"),
        "targetSdk": sdk.get(ANDROID + "targetSdkVersion"),
        "aabBytes": aab.stat().st_size,
        "sha256": hashlib.file_digest(aab.open("rb"), "sha256").hexdigest(),
        "dexFiles": len(dex),
        "uncompressedDexBytes": sum(i.file_size for i in dex),
        "abis": sorted(abis),
        "elf64Libraries16KiB": verified,
        "r8MappingBytes": mapping.stat().st_size,
        "orientationChecks": ["MainActivity", BARCODE],
        "bundlePageAlignment": "16KiB",
    }

if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit("usage: verify-test-aab.py BUNDLE MANIFEST_XML BUNDLE_CONFIG R8_MAPPING")
    try:
        print(json.dumps(inspect(*map(Path, sys.argv[1:])), indent=2))
    except (ValueError, OSError, ET.ParseError, zipfile.BadZipFile, struct.error) as error:
        sys.exit(f"AAB verification failed: {error}")
