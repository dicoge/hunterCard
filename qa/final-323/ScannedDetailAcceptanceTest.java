package com.dicoge.holohunter.releaseqa;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.accessibilityservice.AccessibilityService;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Log;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Predicate;
import org.json.JSONArray;
import org.json.JSONObject;

/** Isolated QA package. Never include this source, assets or signing in the app AAB. */
public final class ScannedDetailAcceptanceTest extends Instrumentation {
  private static final String APP = "com.dicoge.holohunter";
  private static final String REPORT = "HoloHunterScannedDetailQA";
  private static final String FIXTURE = "HoloHunter-QA-hSD06-005-P-02-official.png";
  private static final String FIXTURE_SHA =
      "PROMO_FIXTURE_SHA256";
  private Context target;
  private UiAutomation ui;
  private Uri seed;
  private Bitmap reference;
  private Set<String> cacheBefore = new HashSet<>();

  @Override public void onCreate(Bundle args) {
    super.onCreate(args);
    start();
  }

  @Override public void onStart() {
    Bundle report = new Bundle();
    report.putString("class", getClass().getName());
    report.putString("test", "exactNewPromoScanDetail");
    report.putInt("numtests", 1);
    report.putInt("current", 1);
    sendStatus(1, report);
    try {
      target = getTargetContext();
      check(APP.equals(target.getPackageName()), "Wrong target package");
      ui = getUiAutomation();
      AccessibilityServiceInfo info = ui.getServiceInfo();
      if (info != null) {
        info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
        ui.setServiceInfo(info);
      }
      seedOnlyPublicFixture();
      // Virtual media provider can activate its picker on first use. Give it a
      // bounded indexing window before opening the real app picker.
      SystemClock.sleep(8000);
      runGallery();
      sendStatus(0, report);
    } catch (Exception | AssertionError err) {
      reportStructuredScanEvidence();
      report.putString("stack", Log.getStackTraceString(err));
      sendStatus(-2, report);
    } finally {
      if (seed != null) {
        try { target.getContentResolver().delete(seed, null, null); }
        catch (RuntimeException err) { Log.w(REPORT, "Could not clean up the isolated fixture", err); }
      }
      if (reference != null) reference.recycle();
      finish(Activity.RESULT_OK, new Bundle());
    }
  }

  private void seedOnlyPublicFixture() throws Exception {
    byte[] bytes;
    try (InputStream in = getContext().getAssets().open(FIXTURE)) { bytes = in.readAllBytes(); }
    check(FIXTURE_SHA.equals(sha256(bytes)), "Fixture digest mismatch");
    reference = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
    check(reference != null && reference.getWidth() == 100 && reference.getHeight() == 140, "Wrong clean fixture dimensions");
    ContentValues data = new ContentValues();
    data.put(MediaStore.Images.Media.DISPLAY_NAME, FIXTURE);
    data.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
    data.put(MediaStore.Images.Media.DATE_TAKEN, System.currentTimeMillis());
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
    snapshotPickerCache();
    AccessibilityNodeInfo entry = require("guest or scanner route", 35_000,
        n -> isGuest(n) || isScanner(n));
    if (isGuest(entry)) {
      click(entry);
      Log.i(REPORT, "MARK guest_entry_clicked");
      entry = require("scanner route", 25_000, ScannedDetailAcceptanceTest::isScanner);
    }
    click(entry);
    AccessibilityNodeInfo initial = require("gallery or camera permission", 25_000,
        n -> inApp(n) && (id(n,"scan-gallery-action") || id(n,"scan-permission-allow")));
    if (id(initial,"scan-permission-allow")) {
      click(initial);
      click(require("Android permission prompt", 12_000, n -> id(n,"permission_allow_foreground_only_button")));
    }
    SystemClock.sleep(1600);
    click(require("gallery action", 18_000, n -> inApp(n) && id(n,"scan-gallery-action")));
    // LOCAL-FIRST: no AI photo-upload consent may be requested for a gallery scan.
    try {
      AccessibilityNodeInfo photo = waitForFixture();
      click(photo);
      Log.i(REPORT, "MARK named_public_fixture_selected");
    } catch (AssertionError unavailable) {
      // The previous virtual device never displayed the MediaStore-verified
      // fixture. Record that limitation. On the isolated test device ONLY,
      // cancel the external picker, then supply the exact public URI via the
      // Android instrumentation ActivityResult. This tests the app's real
      // crop/recognition/session/detail flow, NOT its system-picker UI.
      AccessibilityNodeInfo foreground = ui.getRootInActiveWindow();
      check(foreground != null && isPicker(foreground),
          "Fixture unavailable outside system picker: " + (foreground==null?"none":foreground.getPackageName()));
      Log.i(REPORT, "MARK virtual_system_picker_fixture_not_visible");
      ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK);
      AccessibilityNodeInfo gallery = require("scanner gallery after picker cancel", 15000, n -> inApp(n) && id(n,"scan-gallery-action"));
      // Complete the cancelled first job before opening the next.
      SystemClock.sleep(1600);
      Intent exact = new Intent().setData(seed).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      ActivityResult result = new ActivityResult(Activity.RESULT_OK, exact);
      ActivityMonitor monitor;
      try {
        IntentFilter filter = new IntentFilter(MediaStore.ACTION_PICK_IMAGES);
        filter.addDataType("image/*");
        monitor = addMonitor(filter, result, true);
      } catch (IntentFilter.MalformedMimeTypeException err) { throw new AssertionError(err); }
      click(gallery);
      long deadline=SystemClock.uptimeMillis()+12000;
      while (monitor.getHits()==0 && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(200);
      removeMonitor(monitor);
      check(monitor.getHits()==1,"Verified fixture ActivityResult was not consumed by app picker");
      Log.i(REPORT,"MARK test_only_picker_result_exact_public_URI");
    }
    AccessibilityNodeInfo crop = require("native crop confirm", 20_000, n -> inApp(n) &&
        (id(n,"crop_image_menu_crop") || text(n).matches("Crop|裁剪|裁切") || desc(n).matches("Crop|裁剪|裁切")));
    Bitmap frame = ui.takeScreenshot();
    check(frame != null && frame.getWidth() > 0, "Native crop surface unavailable");
    click(crop);
    Log.i(REPORT, "MARK native_crop_visible_and_confirmed");
    final long start = SystemClock.uptimeMillis();
    AccessibilityNodeInfo choice = require("local result candidate entry", 35_000,
        n -> inApp(n) && (id(n,"scan-match-suggestions") || id(n,"scan-match-pick") ||
          id(n,"scan-service-failure") || text(n).equals("同意並上傳")));
    check(!id(choice,"scan-service-failure") && !text(choice).equals("同意並上傳"),
      "Local scan unexpectedly requested cloud or failed");
    Log.i(REPORT,"MARK local_candidate_entry_ms="+(SystemClock.uptimeMillis()-start));
    click(choice);
    AccessibilityNodeInfo promo = require("exact new unpriced P picker row", 20_000,
        n -> inApp(n) && text(n).contains("#hSD06-005") && text(n).contains(" · P") && text(n).contains("尚無交易"));
    click(promo);
    require("one added card", 12000, n -> inApp(n) && (text(n).contains("已掃描 1 張卡牌") || desc(n).contains("1 張")));
    require("quota still 50/50", 5000, n -> inApp(n) && (text(n).contains("50/50") || desc(n).contains("50/50")));
    Log.i(REPORT,"MARK native_new_P_confirmed_one_card_cloud_quota_unchanged");
    click(require("scan session entry",15000,n->inApp(n)&&id(n,"scan-session-entry")));
    click(require("session exact card detail",15000,n->inApp(n)&&id(n,"scan-session-open-0")));
    require("card detail hero",15000,n->inApp(n)&&id(n,"card-detail-hero"));
    require("no quote",12000,n->inApp(n)&&text(n).contains("暫無資料"));
    click(require("skills tab",12000,n->inApp(n)&&id(n,"card-detail-seg-skills")));
    click(require("traditional Chinese skill",12000,n->inApp(n)&&id(n,"card-detail-skill-language-zh")));
    require("canonical new P skills",12000,n->inApp(n)&&(text(n).contains("和風真出門")||text(n).contains("秘密結社holoX")));
    Log.i(REPORT,"MARK native_scan_session_new_P_exact_no_quote_canonical_zh_skill");
    verifyDownloadedPublicIndex();
  }

  private void waitCameraReady(String stage){
    final long until=SystemClock.uptimeMillis()+15000;
    do{
      AccessibilityNodeInfo root=ui.getRootInActiveWindow();
      if(root!=null&&find(root,n->inApp(n)&&(text(n).contains("相機初始化中")||id(n,"scan-camera-retry")))==null && find(root,n->inApp(n)&&id(n,"scan-primary-action"))!=null)return;
      SystemClock.sleep(250);
    }while(SystemClock.uptimeMillis()<until);
    throw new AssertionError("Camera did not reach ready state: "+stage);
  }
  /** Verify the disposable app's actual downloaded public index, not any user storage.
   * Native refresh is asynchronous; wait up to 25s without blocking camera input. */
  private void verifyDownloadedPublicIndex() {
    File file = new File(target.getCacheDir(),"holohunter-catalog/artwork-index/verified.json");
    long deadline = SystemClock.uptimeMillis()+25000;
    while (SystemClock.uptimeMillis()<deadline) {
      if (file.isFile() && file.length()>0 && file.length()<10*1024*1024) {
        try {
          JSONObject cache = new JSONObject(new String(java.nio.file.Files.readAllBytes(file.toPath()),java.nio.charset.StandardCharsets.UTF_8));
          JSONObject manifest = new JSONObject(cache.getString("manifestText"));
          String indexText=cache.getString("indexText");
          JSONObject asset=manifest.getJSONObject("assets").getJSONObject("artworkIndex");
          byte[] indexBytes=indexText.getBytes(java.nio.charset.StandardCharsets.UTF_8);
          check(asset.getString("sha256").equals(sha256(indexBytes)) && asset.getInt("bytes")==indexBytes.length,"Downloaded public artwork integrity mismatch");
          JSONArray refs=new JSONObject(indexText).getJSONArray("entries");
          boolean promo=false, newP=false;
          for(int i=0;i<refs.length();i++){
            JSONArray r=refs.getJSONArray(i);
            if(r.getString(0).equals("hBP10-036") && r.getString(1).endsWith("/hBP10-036_P.png")) promo=true;
            if(r.getString(0).equals("hSD06-005") && r.getString(1).endsWith("/hSD06-005_P_02.png")) newP=true;
          }
          check(refs.length()>=1505 && promo && newP,"Downloaded reference coverage missing");
          Log.i(REPORT,"MARK native_public_index_verified_sha="+asset.getString("sha256")+" refs="+refs.length());
          return;
        } catch (Exception pending) { /* possible partial write; wait for complete verified cache */ }
      }
      SystemClock.sleep(250);
    }
    throw new AssertionError("No verified published artwork index in native cache");
  }

  private File pickerCacheRoot() {
    return new File(target.getCacheDir(), "ImagePicker");
  }

  private void snapshotPickerCache() {
    File[] files = pickerCacheRoot().listFiles();
    if (files != null) for (File f : files) cacheBefore.add(f.getName());
  }

  /**
   * On this disposable device only: inspect dimensions/palette of its own seeded picker
   * cache, and the one already-sanitized gallery key. Never export images, filenames,
   * arbitrary DB records, model free text, raw response, tokens, or credentials.
   */
  private void reportStructuredScanEvidence() {
    if (target == null || seed == null) return;
    try {
      File[] files = pickerCacheRoot().listFiles();
      if (files != null) for (File f : files) {
        if (cacheBefore.contains(f.getName()) || !f.getName().matches("[a-fA-F0-9-]{32,40}\\.jpe?g")
            || f.length() == 0 || f.length() > 2_500_000) continue;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getPath(), o);
        int w=o.outWidth, h=o.outHeight;
        if (w<=0 || h<=0 || w>4096 || h>4096 || (long)w*h > 16_000_000) continue;
        o.inJustDecodeBounds = false;
        o.inSampleSize = 4;
        Bitmap img = BitmapFactory.decodeFile(f.getPath(), o);
        if (img == null) continue;
        int count = 0;
        for (int yi=0; yi<16; yi++) for (int xi=0; xi<16; xi++)
          if (magenta(img.getPixel((2*xi+1)*img.getWidth()/32,(2*yi+1)*img.getHeight()/32))) count++;
        Log.i(REPORT,"MARK crop_file_meta w=" + w + " h=" + h + " magenta_grid=" + count + "/256");
        img.recycle();
      }
      SystemClock.sleep(1000);
      File dbFile = target.getDatabasePath("RKStorage");
      if (!dbFile.isFile()) {
        Log.i(REPORT,"MARK gallery_diagnostic_storage_unavailable");
        return;
      }
      try (SQLiteDatabase db = SQLiteDatabase.openDatabase(dbFile.getPath(), null, SQLiteDatabase.OPEN_READONLY);
           Cursor c = db.rawQuery("SELECT value FROM catalystLocalStorage WHERE key = ?",
               new String[]{"holohunter-scan-diagnostics"})) {
        if (!c.moveToFirst()) return;
        JSONArray entries = new JSONObject(c.getString(0)).getJSONObject("state").getJSONArray("entries");
        for (int i=0; i<entries.length(); i++) {
          JSONObject entry = entries.optJSONObject(i);
          if (entry == null || !"gallery".equals(entry.optString("source"))) continue;
          JSONObject match = entry.optJSONObject("match");
          JSONObject trace = entry.optJSONObject("trace");
          JSONObject extracted = entry.optJSONObject("extracted");
          JSONObject verdict = trace == null ? null : trace.optJSONObject("serverVerdict");
          Log.i(REPORT,"MARK gallery_diagnostic model="+token(entry,"model")+" outcome="+token(entry,"outcome")
              +" match="+token(match,"status")+"/"+token(match,"reason")+" trace="+token(trace,"provenance")
              +" server="+token(verdict,"status")+"/"+token(verdict,"reason")+" rejection="+token(trace,"rejection")
              +" numberIsFixture="+(extracted!=null&&"heb01-014".equalsIgnoreCase(extracted.optString("number"))));
          return;
        }
      }
    } catch (Exception err) {
      Log.i(REPORT, "MARK gallery_diagnostic_unavailable " + err.getClass().getSimpleName());
    }
  }

  private static String token(JSONObject parent, String key) {
    String value = parent == null ? "" : parent.optString(key);
    return value.matches("[A-Za-z0-9_.-]{1,52}") ? value : "-";
  }

  // Android's photo picker can report a thumbnail's date rather than its filename.
  // Use the published photo's own pixels, with no markers in the picture.
  // A close, unique visual match is required; never pick the first item by position.
  private AccessibilityNodeInfo waitForFixture() {
    long until = SystemClock.uptimeMillis() + 30_000;
    while (SystemClock.uptimeMillis() < until) {
      AccessibilityNodeInfo root = ui.getRootInActiveWindow();
      if (root != null && isPicker(root)) {
        AccessibilityNodeInfo exact = find(root, n -> isPicker(n) &&
            (text(n).contains(FIXTURE) || desc(n).contains(FIXTURE) || text(n).contains(FIXTURE.replace(".png","")) || desc(n).contains(FIXTURE.replace(".png",""))));
        if (exact != null) return exact;
        Bitmap frame = ui.takeScreenshot();
        if (frame != null) {
          if (frame.getConfig() == Bitmap.Config.HARDWARE) {
            Bitmap safe = frame.copy(Bitmap.Config.ARGB_8888, false);
            frame.recycle();
            frame = safe;
          }
          if (frame == null) throw new AssertionError("System picker visual proof could not be read");
          Map<Rect, AccessibilityNodeInfo> matches = new LinkedHashMap<>();
          collectFixtureThumbnails(root, frame, matches);
          frame.recycle();
          if (matches.size() == 1) {
            Log.i(REPORT, "MARK unique_fixture_thumbnail_visual_pattern");
            return matches.values().iterator().next();
          }
        }
      }
      SystemClock.sleep(400);
    }
    AccessibilityNodeInfo terminal=ui.getRootInActiveWindow();
    Log.i(REPORT,"MARK picker_timeout_foreground="+(terminal==null?"none":terminal.getPackageName()));
    throw new AssertionError("Named or uniquely color-verified seeded image not visible in system picker");
  }

  private void collectFixtureThumbnails(AccessibilityNodeInfo n, Bitmap frame,
      Map<Rect, AccessibilityNodeInfo> matches) {
    if (n == null) return;
    if (n.isVisibleToUser() && n.isClickable() && isPicker(n)) {
      Rect r = new Rect();
      n.getBoundsInScreen(r);
      float aspect = r.width() / (float) Math.max(1, r.height());
      if (r.width() >= frame.getWidth() / 9 && r.width() < frame.getWidth() / 2
          && aspect > .70f && aspect < 1.35f
          && r.left >= 0 && r.top >= 0 && r.right <= frame.getWidth() && r.bottom <= frame.getHeight()) {
        if (thumbnailMatches(frame, r)) matches.putIfAbsent(r, n);
      }
    }
    for (int i=0; i<n.getChildCount(); i++) collectFixtureThumbnails(n.getChild(i),frame,matches);
  }

  private boolean thumbnailMatches(Bitmap frame, Rect tile) {
    // The system square center-crops JPEG thumbnails; sample only the tile interior
    // to avoid rounded corners and the disabled/selected overlay corners.
    double centerX = (reference.getWidth() - 1) / 2.0;
    double centerY = (reference.getHeight() - 1) / 2.0;
    double square = Math.min(reference.getWidth(), reference.getHeight()) / 2.0;
    for (double zoom : new double[]{0.88, 0.96, 1.00, 1.05}) {
      int distance = 0, nearby = 0, samples = 0;
      for (int yi=1; yi<=6; yi++) for (int xi=1; xi<=6; xi++) {
        double x = xi/7.0, y = yi/7.0;
        int observed = frame.getPixel(tile.left+(int)(x*tile.width()),tile.top+(int)(y*tile.height()));
        int ref = reference.getPixel((int)(centerX+square*(2*x-1)*zoom),(int)(centerY+square*(2*y-1)*zoom));
        int delta = (Math.abs(((observed>>16)&255)-((ref>>16)&255))
            + Math.abs(((observed>>8)&255)-((ref>>8)&255))
            + Math.abs((observed&255)-(ref&255)))/3;
        distance += delta;
        if (delta <= 36) nearby++;
        samples++;
      }
      if (distance <= 24*samples && nearby >= 29) return true;
    }
    return false;
  }

  private static boolean magenta(int color) {
    int r=(color>>16)&255, g=(color>>8)&255, b=color&255;
    return r>175 && g<55 && b>115 && b<210 && r-g>125;
  }

  private static boolean isPicker(AccessibilityNodeInfo n) {
    String p = String.valueOf(n.getPackageName());
    return p.contains("providers.media") || p.contains("photopicker") || p.contains("documentsui");
  }
  private static boolean isGuest(AccessibilityNodeInfo n) {
    return inApp(n) && (id(n,"login-guest") || id(n,"landing-cta-guest") || id(n,"landing-nav-guest")
        || text(n).matches("以訪客身[份分]進入( ›)?|以訪客登入(  →)?"));
  }
  private static boolean isScanner(AccessibilityNodeInfo n) {
    return inApp(n) && (id(n,"home-quick-scan") || text(n).equals("掃描卡牌") || desc(n).equals("掃描卡牌"));
  }

  private AccessibilityNodeInfo require(String step, int ms, Predicate<AccessibilityNodeInfo> p) {
    long until = SystemClock.uptimeMillis() + ms;
    do {
      AccessibilityNodeInfo found = find(ui.getRootInActiveWindow(), p);
      if (found != null) return found;
      SystemClock.sleep(250);
    } while (SystemClock.uptimeMillis() < until);
    AccessibilityNodeInfo root = ui.getRootInActiveWindow();
    String pkg = root == null ? "no active root" : String.valueOf(root.getPackageName());
    throw new AssertionError("Timed out verifying " + step + " (foreground package: " + pkg + ")");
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
