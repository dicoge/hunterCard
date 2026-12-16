/** Android 16 ignores fixed orientation on large screens. Keep the existing
 * iOS orientation policy and remove Android's explicit portrait lock. The
 * ML Kit barcode delegate is supplied by expo-camera's code-scanner library;
 * override only its orientation attribute, not the library's other fields.
 */
const BARCODE_ACTIVITY = 'com.google.mlkit.vision.codescanner.internal.GmsBarcodeScanningDelegateActivity';
const ORIENTATION = 'android:screenOrientation';

function adaptAndroidManifest(manifest) {
  const root = manifest.manifest;
  const app = root.application?.[0];
  const activities = app?.activity;
  if (!Array.isArray(activities)) throw new Error('Android adaptive manifest: no activities');
  const main = activities.find(a => /(^|\.)MainActivity$/.test(a?.$?.['android:name'] || ''));
  if (!main) throw new Error('Android adaptive manifest: MainActivity missing');
  delete main.$[ORIENTATION];
  root.$ ??= {};
  root.$['xmlns:tools'] ??= 'http://schemas.android.com/tools';
  let barcode = activities.find(a => a?.$?.['android:name'] === BARCODE_ACTIVITY);
  if (!barcode) {
    barcode = { $: { 'android:name': BARCODE_ACTIVITY } };
    activities.push(barcode);
  }
  delete barcode.$[ORIENTATION];
  // Manifest merger removes only the dependency's orientation attribute.
  const remove = new Set((barcode.$['tools:remove'] || '').split(',').map(s => s.trim()).filter(Boolean));
  remove.add(ORIENTATION);
  barcode.$['tools:remove'] = [...remove].join(',');
  return manifest;
}

module.exports = function withAndroidAdaptiveManifest(config) {
  const { withAndroidManifest } = require('@expo/config-plugins');
  return withAndroidManifest(config, mod => {
    mod.modResults = adaptAndroidManifest(mod.modResults);
    return mod;
  });
};
module.exports.adaptAndroidManifest = adaptAndroidManifest;
