/** Expo SDK 54's template uses proguard-android.txt, which disables the
 * optimiser even when release minification is enabled. Use the optimising
 * default and the AGP 8.11 patch Google recommends for accurate R8 statistics.
 * Keep project and library consumer keep rules. Do not override newer templates.
 */
const AGP_PATCH = '8.11.2';

function replaceOnce(source, pattern, replacement, label) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`Android R8: expected one ${label}, got ${matches.length}`);
  return source.replace(pattern, replacement);
}

function optimizeAppGradle(source) {
  if (source.includes('proguard-android-optimize.txt')) return source;
  return replaceOnce(source, /getDefaultProguardFile\(['"]proguard-android\.txt['"]\)/g,
    'getDefaultProguardFile("proguard-android-optimize.txt")', 'legacy default ProGuard rule file');
}

function patchProjectGradle(source) {
  if (source.includes(`com.android.tools.build:gradle:${AGP_PATCH}`)) return source;
  // SDK 54 / RN 0.81 uses the versionless root dependency resolved to 8.11.0
  // by RN's Gradle plugin. Pin the compatible patch, not a major AGP upgrade.
  return replaceOnce(source, /classpath\(['"]com\.android\.tools\.build:gradle['"]\)/g,
    `classpath('com.android.tools.build:gradle:${AGP_PATCH}')`, 'SDK 54 AGP classpath');
}

module.exports = function withAndroidR8Optimize(config) {
  const { withAppBuildGradle, withProjectBuildGradle } = require('@expo/config-plugins');
  let out = withAppBuildGradle(config, mod => {
    if (mod.modResults.language !== 'groovy') throw new Error('Android R8: expected Groovy app Gradle');
    mod.modResults.contents = optimizeAppGradle(mod.modResults.contents);
    return mod;
  });
  return withProjectBuildGradle(out, mod => {
    if (mod.modResults.language !== 'groovy') throw new Error('Android R8: expected Groovy project Gradle');
    mod.modResults.contents = patchProjectGradle(mod.modResults.contents);
    return mod;
  });
};
module.exports.__internal = { optimizeAppGradle, patchProjectGradle, AGP_PATCH };
