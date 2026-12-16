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
expected='bf2c52dbb89206454d6a2a735d7d5468db00bc47890619fdf963070d27a00552'
signature='fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c'
fixture='HoloHunter-QA-hBP09-087-RR-clean.jpg'
sourceUrl="https://i.ebayimg.com/images/g/6vYAAeSwzU1qrtq7/s-l1600.jpg"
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
# Validate the independently inspected public card photo. No seller metadata is bundled.
curl -fsSL --max-time 15 "$sourceUrl" -o "$scratch/card.jpg"
printf '%s  %s\n' 3b2b41a263303c122e05a40a6062042659d5b149875319929ab50fcd53f0f526 "$scratch/card.jpg" | sha256sum -c -
java "$here/PrepareActualCard.java" "$scratch/card.jpg" "$scratch/assets/$fixture"
fixtureSha="$(sha256sum "$scratch/assets/$fixture" | cut -d' ' -f1)"
sed "s/POSITIVE_FIXTURE_SHA256/$fixtureSha/g" "$here/SeededGalleryTest.java" > "$scratch/SeededGalleryTest.java"
printf 'Fixture SHA-256: %s\n' "$fixtureSha"
cat > "$scratch/AndroidManifest.xml" <<'MANIFEST'
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.dicoge.holohunter.releaseqa">
    <uses-sdk android:minSdkVersion="36" android:targetSdkVersion="36" />
    <application android:label="HoloHunter Gallery QA" />
    <instrumentation android:name=".SeededGalleryTest"
        android:targetPackage="com.dicoge.holohunter"
        android:label="Seeded gallery acceptance" />
</manifest>
MANIFEST
javac --release 11 -cp "$android" -d "$scratch/classes" "$scratch/SeededGalleryTest.java"
"$bin/d8" --min-api 36 --lib "$android" --output "$scratch/dex" \
  "$scratch/classes/com/dicoge/holohunter/releaseqa/SeededGalleryTest.class"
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
cp "$scratch/test.apk" "$out/holohunter-gallery-instrumentation-test-only.apk"
sha256sum "$out/holohunter-gallery-instrumentation-test-only.apk"
