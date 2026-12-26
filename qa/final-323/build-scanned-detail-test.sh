#!/usr/bin/env bash
# Compile on the existing approved CI Android SDK only. Never installs SDK packages,
# accepts licenses, changes Gradle, or touches production signing credentials.
set -euo pipefail
if [[ $# != 3 ]]; then
  echo "Usage: $0 TEST_APP_APK EXPO_DEBUG_KEYSTORE OUT_DIR" >&2
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
app="$(realpath "$1")"
ks="$(realpath "$2")"
out="$(realpath -m "$3")"
sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
expected=${EXPECTED_SCAN_APK_SHA256:?exact APK hash required}
signature='fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c'
fixture='HoloHunter-QA-hSD06-005-P-02-official.png'

if [[ -z "$sdk" || ! -f "$sdk/platforms/android-36/android.jar" ]]; then
  echo "Approved Android API 36 SDK not present; no download attempted." >&2
  exit 3
fi
bin="$sdk/build-tools/36.0.0"
android="$sdk/platforms/android-36/android.jar"
for tool in aapt2 d8 zipalign apksigner; do
  [[ -x "$bin/$tool" ]] || { echo "Missing approved build-tools binary $tool" >&2; exit 3; }
done
printf '%s  %s\n' "$expected" "$app" | sha256sum -c -
cert() {
  "$bin/apksigner" verify --print-certs "$1" | awk -F ': ' '/certificate SHA-256 digest:/{print $2}'
}
[[ "$(cert "$app")" == "$signature" ]] || { echo "Not the pinned test-only signer." >&2; exit 4; }
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch"/{assets,classes,dex} "$out"
# Derive PNG solely from the reviewed public official promo artwork fixture.
# This fixture has no user photo or personal information. Python standard library only.
python3 - "$here/../../scripts/fixtures/local-art-promo-focus.json" "$scratch/assets/$fixture" <<'PY2'
import base64,json,struct,sys,zlib,pathlib
source=next(f for f in json.loads(pathlib.Path(sys.argv[1]).read_text()) if f['number']=='hSD06-005' and f['sourceUrl'].endswith('/hSD06-005_P_02.png'))
w,h=source['width'],source['height'];assert (w,h)==(100,140)
raw=zlib.decompress(base64.b64decode(source['rgbaZlib']));assert len(raw)==w*h*4
def chunk(kind,data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',w,h,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(b'\x00'+raw[y*w*4:(y+1)*w*4] for y in range(h)),9))+chunk(b'IEND',b'')
pathlib.Path(sys.argv[2]).write_bytes(png)
PY2
fixtureSha="$(sha256sum "$scratch/assets/$fixture" | cut -d' ' -f1)"
sed "s/PROMO_FIXTURE_SHA256/$fixtureSha/g" "$here/ScannedDetailAcceptanceTest.java" > "$scratch/ScannedDetailAcceptanceTest.java"
cat > "$scratch/AndroidManifest.xml" <<'MANIFEST'
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.dicoge.holohunter.releaseqa">
    <uses-sdk android:minSdkVersion="36" android:targetSdkVersion="36" />
    <application android:label="HoloHunter Scanned Detail QA" />
    <instrumentation android:name=".ScannedDetailAcceptanceTest"
        android:targetPackage="com.dicoge.holohunter"
        android:label="Exact new promo scan detail acceptance" />
</manifest>
MANIFEST
javac --release 11 -cp "$android" -d "$scratch/classes" "$scratch/ScannedDetailAcceptanceTest.java"
"$bin/d8" --min-api 36 --lib "$android" --output "$scratch/dex" \
  "$scratch/classes/com/dicoge/holohunter/releaseqa/ScannedDetailAcceptanceTest.class"
"$bin/aapt2" link --manifest "$scratch/AndroidManifest.xml" -I "$android" \
  -A "$scratch/assets" -o "$scratch/unaligned.apk"
python3 - "$scratch" <<'PY'
import pathlib
import sys
import zipfile
p = pathlib.Path(sys.argv[1])
with zipfile.ZipFile(p / "unaligned.apk", "a", zipfile.ZIP_DEFLATED) as z:
    assert "classes.dex" not in z.namelist()
    z.write(p / "dex" / "classes.dex", "classes.dex")
PY
"$bin/zipalign" -f 4 "$scratch/unaligned.apk" "$scratch/aligned.apk"
"$bin/apksigner" sign --ks "$ks" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android --out "$scratch/test.apk" "$scratch/aligned.apk"
[[ "$(cert "$scratch/test.apk")" == "$signature" ]] || { echo "Tester signer mismatch." >&2; exit 4; }
"$bin/aapt2" dump badging "$scratch/test.apk" | grep -F "package: name='com.dicoge.holohunter.releaseqa'"
cp "$scratch/test.apk" "$out/holohunter-scanned-detail-instrumentation-test-only.apk"
sha256sum "$out/holohunter-scanned-detail-instrumentation-test-only.apk"
