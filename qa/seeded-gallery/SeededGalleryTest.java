package com.dicoge.holohunter.releaseqa;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Log;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.function.Predicate;

/** Isolated QA package. Never include this source, assets or signing in the app AAB. */
public final class SeededGalleryTest extends Instrumentation {
  private static final String APP = "com.dicoge.holohunter";
  private static final String REPORT = "HoloHunterGalleryQA";
  private static final String FIXTURE = "HoloHunter-QA-hSD20-007-cc5d9b7af5cb.jpg";
  private static final String FIXTURE_SHA =
      "cc5d9b7af5cb73368de1718eb625649fb2c7d476f8e95f5601218f202a4c9294";
  private Context target;
  private UiAutomation ui;
  private Uri seed;

  @Override public void onCreate(Bundle args) {
    super.onCreate(args);
    start();
  }

  @Override public void onStart() {
    Bundle report = new Bundle();
    report.putString("class", getClass().getName());
    report.putString("test", "chooseCropAndRecognizePublicFixture");
    report.putInt("numtests", 1);
    report.putInt("current", 1);
    sendStatus(1, report);
    try {
      target = getTargetContext();
      check(APP.equals(target.getPackageName()), "Wrong target package");
      ui = getUiAutomation();
      seedOnlyPublicFixture();
      runGallery();
      sendStatus(0, report);
    } catch (Exception | AssertionError err) {
      report.putString("stack", Log.getStackTraceString(err));
      sendStatus(-2, report);
    } finally {
      if (seed != null) {
        try { target.getContentResolver().delete(seed, null, null); }
        catch (RuntimeException err) { Log.w(REPORT, "Could not clean up the isolated fixture", err); }
      }
      finish(Activity.RESULT_OK, new Bundle());
    }
  }

  private void seedOnlyPublicFixture() throws Exception {
    byte[] bytes;
    try (InputStream in = getContext().getAssets().open(FIXTURE)) { bytes = in.readAllBytes(); }
    check(FIXTURE_SHA.equals(sha256(bytes)), "Fixture digest mismatch");
    ContentValues data = new ContentValues();
    data.put(MediaStore.Images.Media.DISPLAY_NAME, FIXTURE);
    data.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
    data.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/HoloHunterReleaseQA/");
    data.put(MediaStore.Images.Media.IS_PENDING, 1);
    seed = target.getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, data);
    check(seed != null, "MediaStore did not allocate fixture");
    try (OutputStream out = target.getContentResolver().openOutputStream(seed)) {
      check(out != null, "MediaStore image is not writable");
      out.write(bytes);
    }
    data.clear();
    data.put(MediaStore.Images.Media.IS_PENDING, 0);
    check(target.getContentResolver().update(seed, data, null, null) == 1, "MediaStore publish failed");
    try (InputStream in = target.getContentResolver().openInputStream(seed)) {
      check(in != null && FIXTURE_SHA.equals(sha256(in.readAllBytes())), "MediaStore readback did not match");
    }
    Log.i(REPORT, "MARK fixture_indexed_and_hash_verified");
  }

  private void runGallery() {
    Intent launch = target.getPackageManager().getLaunchIntentForPackage(APP);
    check(launch != null, "App launcher unavailable");
    target.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    AccessibilityNodeInfo entry = require("guest or scanner route", 35_000,
        n -> text(n).matches("以訪客身[份分]進入|掃描卡牌"));
    if (text(entry).startsWith("以訪客")) click(entry);
    if (!text(entry).equals("掃描卡牌")) {
      entry = require("scanner route", 25_000, n -> text(n).equals("掃描卡牌"));
    }
    click(entry);
    AccessibilityNodeInfo initial = require("gallery or camera permission", 25_000,
        n -> inApp(n) && (id(n,"scan-gallery-action") || id(n,"scan-permission-allow")));
    if (id(initial,"scan-permission-allow")) {
      click(initial);
      click(require("Android permission prompt", 12_000, n -> id(n,"permission_allow_foreground_only_button")));
    }
    click(require("gallery action", 18_000, n -> inApp(n) && id(n,"scan-gallery-action")));
    // This empty disposable app profile chooses only the explicitly seeded, public card.
    click(require("photo upload consent", 12_000, n -> inApp(n) && text(n).equals("同意並上傳")));
    AccessibilityNodeInfo photo = require("named seeded photo visible in the system picker", 25_000,
        n -> !inApp(n) && (text(n).contains(FIXTURE) || desc(n).contains(FIXTURE)));
    click(photo);
    Log.i(REPORT, "MARK named_public_fixture_selected");
    AccessibilityNodeInfo crop = require("native crop confirm", 20_000, n -> inApp(n) &&
        (id(n,"crop_image_menu_crop") || text(n).matches("Crop|裁剪|裁切") || desc(n).matches("Crop|裁剪|裁切")));
    Bitmap frame = ui.takeScreenshot();
    check(frame != null && frame.getWidth() > 0, "Native crop surface unavailable");
    click(crop);
    Log.i(REPORT, "MARK native_crop_visible_and_confirmed");
    // A remote/service error and local OCR eligibility are not allowed to pass as exact AI match.
    String exact = "hSD20-007";
    long until = SystemClock.uptimeMillis() + 55_000;
    while (SystemClock.uptimeMillis() < until) {
      AccessibilityNodeInfo root = ui.getRootInActiveWindow();
      if (find(root, n -> inApp(n) && (id(n,"scan-service-failure") || id(n,"scan-match-none"))) != null)
        throw new AssertionError("Crop returned to recognition but result was missing/service failure");
      AccessibilityNodeInfo sheet = find(root, n -> inApp(n) && id(n,"scan-match-best"));
      if (sheet != null) {
        check(find(sheet, n -> text(n).contains(exact)) != null, "Wrong card result");
        check(find(sheet, n -> text(n).matches(".*(本機|本地|OCR).*")) == null,
            "Result is local OCR fallback, not a provider match");
        check(find(sheet, n -> text(n).contains("卡號 " + exact + " 相符")) != null,
            "Expected provider match evidence is not visible");
        Log.i(REPORT, "MARK exact_gallery_result_visible_" + exact);
        return;
      }
      SystemClock.sleep(300);
    }
    throw new AssertionError("No exact-recognition sheet after native crop");
  }

  private AccessibilityNodeInfo require(String step, int ms, Predicate<AccessibilityNodeInfo> p) {
    long until = SystemClock.uptimeMillis() + ms;
    do {
      AccessibilityNodeInfo found = find(ui.getRootInActiveWindow(), p);
      if (found != null) return found;
      SystemClock.sleep(250);
    } while (SystemClock.uptimeMillis() < until);
    throw new AssertionError("Timed out verifying " + step);
  }

  private static AccessibilityNodeInfo find(AccessibilityNodeInfo n, Predicate<AccessibilityNodeInfo> p) {
    if (n == null) return null;
    if (n.isVisibleToUser() && p.test(n)) return n;
    for (int i = 0; i < n.getChildCount(); i++) {
      AccessibilityNodeInfo r = find(n.getChild(i), p);
      if (r != null) return r;
    }
    return null;
  }

  private static void click(AccessibilityNodeInfo n) {
    for (int depth = 0; n != null && depth < 7; depth++, n = n.getParent())
      if (n.isClickable() && n.isEnabled() && n.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
    throw new AssertionError("Visible control was not clickable");
  }

  private static String text(AccessibilityNodeInfo n) { return n.getText() == null ? "" : n.getText().toString(); }
  private static String desc(AccessibilityNodeInfo n) { return n.getContentDescription() == null ? "" : n.getContentDescription().toString(); }
  private static boolean inApp(AccessibilityNodeInfo n) { return APP.contentEquals(n.getPackageName() == null ? "" : n.getPackageName()); }
  private static boolean id(AccessibilityNodeInfo n, String id) {
    String t = n.getViewIdResourceName();
    return t != null && (t.equals(id) || t.endsWith(":id/" + id));
  }
  private static String sha256(byte[] bytes) throws Exception {
    StringBuilder s = new StringBuilder();
    for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) s.append(String.format("%02x", b & 0xff));
    return s.toString();
  }
  private static void check(boolean value, String failure) { if (!value) throw new AssertionError(failure); }
}
