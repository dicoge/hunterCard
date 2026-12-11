#!/usr/bin/env python3
"""Offline fixtures for QA AAB verifier; not a substitute for real packaging."""
import importlib.util
from pathlib import Path
import struct
import tempfile
import zipfile

spec = importlib.util.spec_from_file_location("verify_test_aab", Path(__file__).parent / "ci/verify-test-aab.py")
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)

def elf(align):
    data = bytearray(120)
    data[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HH", data, 54, 56, 1)
    struct.pack_into("<I", data, 64, 1)
    struct.pack_into("<Q", data, 112, align)
    return data

def fixture(root, orientation="", align=16384, omit="", config="PAGE_ALIGNMENT_16K", mapping="# compiler: R8\ncom.example.Class -> a:\nexpo.modules.kotlin.records.Field -> expo.modules.kotlin.records.Field:\n"):
    bundle, manifest, cfg, r8 = [root / n for n in ["test.aab", "manifest.xml", "config.txt", "mapping.txt"]]
    manifest.write_text(f'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.dicoge.holohunter" android:versionCode="21"><uses-sdk android:targetSdkVersion="36"/><application><activity android:name=".MainActivity" {orientation}/><activity android:name="{verifier.BARCODE}"/></application></manifest>')
    cfg.write_text(config)
    r8.write_text(mapping)
    with zipfile.ZipFile(bundle, "w") as z:
        z.writestr("base/dex/classes.dex", b"dex")
        for abi in verifier.EXPECTED_ABIS - {omit}:
            z.writestr(f"base/lib/{abi}/libtest.so", elf(align) if abi in {"arm64-v8a", "x86_64"} else b"test")
    return bundle, manifest, cfg, r8

with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    result = verifier.inspect(*fixture(root))
    assert result["dexFiles"] == 1 and result["uncompressedDexBytes"] == 3 and result["elf64Libraries16KiB"] == 2
    for kwargs, reason in [
        ({"orientation": 'android:screenOrientation="portrait"'}, "orientation"),
        ({"align": 4096}, "PT_LOAD alignment"),
        ({"omit": "x86"}, "ABI set"),
        ({"config": "PAGE_ALIGNMENT_4K"}, "16 KiB"),
        ({"mapping": "not an R8 mapping"}, "R8 mapping"),
        ({"mapping": "# compiler: R8\nexpo.modules.kotlin.records.Field -> x.y:\n"}, "Record Field annotation"),
    ]:
        try:
            verifier.inspect(*fixture(root, **kwargs))
        except ValueError as error:
            assert reason in str(error), str(error)
        else:
            raise AssertionError(f"verifier accepted incorrect fixture: {kwargs}")
print("AAB verifier: 7 checks passed")
