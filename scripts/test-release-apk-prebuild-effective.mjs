#!/usr/bin/env node
/**
 * DIC-1266 release-APK effective-configuration guard.
 *
 * The static suite `scripts/test-release-apk-size-optim.mjs` validates the
 * plugin's inputs and its isolated string transform. That is necessary but
 * not sufficient: the DIC-1269 CR round-1 ran a real `npx expo prebuild`
 * and found that the plugin's `packagingOptions.jniLibs.useLegacyPackaging
 * = true` insertion in `build.gradle` was silently reverted by the Expo
 * template's later `useLegacyPackaging enableLegacyPackaging.toBoolean()`
 * block (reading `expo.useLegacyPackaging` from gradle.properties, default
 * `false`).
 *
 * This suite runs a real `npx expo prebuild --platform android --no-install
 * --clean` against the checkout with `EAS_BUILD_PROFILE=production-apk`
 * (and again with `production`) and then asserts the EFFECTIVE generated
 * configuration:
 *
 *   1. `android/gradle.properties` sets `expo.useLegacyPackaging=true`
 *      exactly once for `production-apk`; `production` keeps the default
 *      `false`.
 *
 *   2. `android/app/build.gradle` for `production-apk` carries exactly one
 *      EXECUTABLE `abiFilters` occurrence (comment-stripped) referencing
 *      only `arm64-v8a`. No `splits { abi { include "x86" } }` construct
 *      reintroduces other ABIs. The abiFilters call lives inside the REAL
 *      `defaultConfig` block, not inside a hidden `/* … *​/` comment
 *      (DIC-1269 CR round-2 blocker 2 — the assertion runs against the
 *      comment-stripped Gradle so a doc-comment cannot fake it).
 *
 *   3. `applicationId` on the generated Gradle matches
 *      `com.dicoge.holohunter`.
 *
 *   4. Running the plugin with `EAS_BUILD_PROFILE=production` (the Play
 *      AAB profile) MUST NOT emit either change — the AAB keeps all four
 *      ABIs and the stored-JNI Play default.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadPlugin() {
  // The plugin exports `stripGroovyComments` on its __internal surface —
  // reuse it here so the assertion runs on the exact same comment-strip
  // semantics as the plugin's own DSL selection.
  const cjs = await import(pathToFileURL(path.join(ROOT, 'plugins', 'withReleaseApkSizeOptim.js')).href);
  return cjs.default?.__internal ?? cjs.__internal ?? cjs.default;
}

function runPrebuild(env) {
  const result = spawnSync(
    'npx',
    ['expo', 'prebuild', '--platform', 'android', '--no-install', '--clean'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
          process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? 'dic1266-effective-guard-placeholder',
        EAS_BUILD_PLATFORM: 'android',
        ...env,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `expo prebuild exited with status ${result.status}\n` +
        `stdout:\n${result.stdout}\n` +
        `stderr:\n${result.stderr}`,
    );
  }
}

function readIfExists(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, 'utf8');
}

function cleanAndroid() {
  const p = path.join(ROOT, 'android');
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}

check('production-apk prebuild sets expo.useLegacyPackaging=true exactly once', async () => {
  cleanAndroid();
  runPrebuild({ EAS_BUILD_PROFILE: 'production-apk' });
  const gradleProps = readIfExists('android/gradle.properties');
  assert.ok(gradleProps, 'expo prebuild must produce android/gradle.properties');
  const matches = gradleProps.match(/^\s*expo\.useLegacyPackaging\s*=\s*(\S+)\s*$/gm) ?? [];
  assert.equal(
    matches.length,
    1,
    `android/gradle.properties must define expo.useLegacyPackaging exactly once. Found ${matches.length}:\n${matches.join('\n')}`,
  );
  const value = matches[0].split('=')[1].trim();
  assert.equal(value, 'true', `expo.useLegacyPackaging must be "true". Got "${value}".`);
});

check('production-apk prebuild sets reactNativeArchitectures=arm64-v8a (DIC-1277 QA blocker)', async () => {
  // The RN gradle plugin's NdkConfiguratorUtils.kt line 61-65:
  //   ext.defaultConfig.ndk.abiFilters.addAll(architectures)
  // means whatever `reactNativeArchitectures` lists gets UNIONED onto
  // the DSL abiFilters. If we leave the property multi-ABI, the real
  // packaged APK ships all four ABIs even when the DSL text carries
  // `abiFilters "arm64-v8a"`. Pin it to arm64-v8a so the union is a
  // no-op with respect to the required set.
  const gradleProps = readIfExists('android/gradle.properties');
  const matches = gradleProps.match(/^\s*reactNativeArchitectures\s*=\s*(\S+)\s*$/gm) ?? [];
  assert.equal(
    matches.length,
    1,
    `android/gradle.properties must define reactNativeArchitectures exactly once. Found ${matches.length}:\n${matches.join('\n')}`,
  );
  const value = matches[0].split('=')[1].trim();
  assert.equal(
    value,
    'arm64-v8a',
    `reactNativeArchitectures must be "arm64-v8a" (comma-list with anything else lets the RN gradle plugin re-add other ABIs). Got "${value}".`,
  );
});

check('production-apk build.gradle carries exactly one EXECUTABLE arm64-v8a abiFilters, inside the REAL defaultConfig (comment-aware + string-aware)', async () => {
  const plugin = await loadPlugin();
  const { locateRealDefaultConfigBounds, findExecutableAbiFilterCalls, findExecutableSplitsAbiBody } = plugin;
  const buildGradle = readIfExists('android/app/build.gradle');
  assert.ok(buildGradle, 'expo prebuild must produce android/app/build.gradle');
  const calls = findExecutableAbiFilterCalls(buildGradle);
  assert.equal(
    calls.length,
    1,
    `build.gradle must carry exactly one executable abiFilters statement. Found ${calls.length}:\n${calls.map((c) => '  ' + c.originalLine.trim()).join('\n')}`,
  );
  assert.match(
    calls[0].originalLine,
    /"arm64-v8a"/,
    `the sole abiFilters must include "arm64-v8a". Got: ${calls[0].originalLine.trim()}`,
  );
  assert.ok(
    !/\b(x86|x86_64|armeabi|armeabi-v7a|mips|mips64)\b/.test(calls[0].originalLine),
    `abiFilters must not reintroduce non-arm64 ABIs. Got: ${calls[0].originalLine.trim()}`,
  );
  const splitsBody = findExecutableSplitsAbiBody(buildGradle);
  if (splitsBody) {
    assert.ok(
      !/\b(x86|x86_64|armeabi|armeabi-v7a|mips|mips64)\b/.test(splitsBody),
      `splits.abi block references a non-arm64 ABI:\n${splitsBody}`,
    );
  }
  // Structural anchor: the executable call must sit inside the real
  // defaultConfig block located under the executable android { } closure.
  const bounds = locateRealDefaultConfigBounds(buildGradle);
  assert.ok(bounds, 'the real defaultConfig block must be locatable inside the android { } closure');
  assert.ok(
    calls[0].strippedStart > bounds.openStripped && calls[0].strippedStart < bounds.closeStripped,
    `arm64-v8a abiFilters must sit inside the real defaultConfig block ` +
      `(bounds stripped=${bounds.openStripped}..${bounds.closeStripped}, call=${calls[0].strippedStart})`,
  );
});

check('production-apk generated Gradle keeps applicationId com.dicoge.holohunter', () => {
  const buildGradle = readIfExists('android/app/build.gradle');
  assert.ok(
    /applicationId\s+['"]com\.dicoge\.holohunter['"]/.test(buildGradle),
    'the generated build.gradle must keep applicationId com.dicoge.holohunter',
  );
});

check('production (AAB) prebuild must NOT set expo.useLegacyPackaging=true, must keep all four ABIs, and must NOT narrow reactNativeArchitectures (DIC-1269 CR round-1 blocker 2 + DIC-1277)', async () => {
  const plugin = await loadPlugin();
  const { findExecutableAbiFilterCalls } = plugin;
  cleanAndroid();
  runPrebuild({ EAS_BUILD_PROFILE: 'production' });
  const gradleProps = readIfExists('android/gradle.properties');
  assert.ok(gradleProps, 'expo prebuild must produce android/gradle.properties');
  const legacy = gradleProps.match(/^\s*expo\.useLegacyPackaging\s*=\s*(\S+)\s*$/m);
  assert.ok(legacy, 'gradle.properties must define expo.useLegacyPackaging');
  assert.equal(
    legacy[1].trim(),
    'false',
    'the production AAB must keep the Expo default expo.useLegacyPackaging=false — DIC-1269 CR round-1 blocker 2 forbids narrowing the store bundle',
  );
  const archs = gradleProps.match(/^\s*reactNativeArchitectures\s*=\s*(\S+)\s*$/m);
  assert.ok(archs, 'gradle.properties must define reactNativeArchitectures');
  const archList = archs[1].trim().split(',');
  for (const abi of ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64']) {
    assert.ok(
      archList.includes(abi),
      `the production AAB must keep ${abi} in reactNativeArchitectures. Got: ${archs[1].trim()}`,
    );
  }
  const buildGradle = readIfExists('android/app/build.gradle');
  const calls = findExecutableAbiFilterCalls(buildGradle);
  assert.equal(
    calls.length,
    0,
    `the production AAB must have zero executable abiFilters statements. Found:\n${calls.map((c) => '  ' + c.originalLine.trim()).join('\n')}`,
  );
});

// Check the store AAB, not the separately optimised sideload APK. Expo SDK 54
// wires these exact properties to the release build type; debug is unchanged.
check('production AAB prebuild enables R8 minify and resource shrinking', () => {
  const props = readIfExists('android/gradle.properties');
  const gradle = readIfExists('android/app/build.gradle');
  for (const name of ['android.enableMinifyInReleaseBuilds', 'android.enableShrinkResourcesInReleaseBuilds']) {
    const matches = props.split(/\r?\n/).filter(line => line.trim().startsWith(`${name}=`));
    assert.deepEqual(matches.map(line => line.trim()), [`${name}=true`], `${name} must be enabled exactly once`);
    assert.ok(gradle.includes(name), `generated Gradle must read ${name}`);
  }
  assert.match(gradle, /minifyEnabled\s+enableMinifyInReleaseBuilds/);
  assert.match(gradle, /shrinkResources\s+/);
  assert.match(gradle, /getDefaultProguardFile\(['"]proguard-android-optimize\.txt['"]\)/);
  assert.doesNotMatch(gradle, /getDefaultProguardFile\(['"]proguard-android\.txt['"]\)/);
  assert.match(readIfExists('android/build.gradle'), /com\.android\.tools\.build:gradle:8\.11\.2/);
  // Expo Modules core 3.0.30 reflects on this annotation when decoding options.
  // Upstream expo/expo#51206 confirmed renaming it breaks optimized release image picker.
  assert.match(readIfExists('android/app/proguard-rules.pro'), /-keep @interface expo\.modules\.kotlin\.records\.Field \{ \*; \}/);
});

check('Android manifest removes fixed portrait on MainActivity and overrides the barcode delegate attribute only', () => {
  const manifest = readIfExists('android/app/src/main/AndroidManifest.xml');
  const main = manifest.match(/<activity\b[^>]*android:name="(?:[^"]*\.)?MainActivity"[^>]*>/s)?.[0];
  assert.ok(main, 'MainActivity must remain declared');
  assert.doesNotMatch(main, /android:screenOrientation=/, 'MainActivity must support resizing/rotation');
  const barcode = manifest.match(/<activity\b[^>]*android:name="com\.google\.mlkit\.vision\.codescanner\.internal\.GmsBarcodeScanningDelegateActivity"[^>]*>/s)?.[0];
  assert.ok(barcode, 'manifest merger override must be present');
  assert.match(barcode, /tools:remove="[^"]*android:screenOrientation[^"]*"/);
  assert.doesNotMatch(barcode, /android:screenOrientation=/, 'do not replace with a different fixed orientation');
});

// ---------- run ----------------------------------------------------------------

let failed = 0;
try {
  for (const { name, fn } of checks) {
    try {
      await fn();
      process.stdout.write(`ok  ${name}\n`);
    } catch (err) {
      failed += 1;
      process.stdout.write(`FAIL ${name}\n`);
      process.stderr.write(`     ${err?.message ?? err}\n`);
    }
  }
} finally {
  cleanAndroid();
}
process.stdout.write(`\n${checks.length - failed}/${checks.length} checks passed\n`);
if (failed) process.exit(1);
