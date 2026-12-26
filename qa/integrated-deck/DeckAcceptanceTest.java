package com.dicoge.holohunter.releaseqa;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.Context;
import android.content.Intent;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.function.Predicate;
import org.json.JSONArray;
import org.json.JSONObject;

/** Disposable guest-device acceptance. No Google account, cloud recognition,
 * personal collection, purchase, subscription, or production signing. */
public final class DeckAcceptanceTest extends Instrumentation {
  static final String APP="com.dicoge.holohunter", LOG="HoloHunterDeckQA";
  static final String PUBLIC_CODE="X9552";
  private UiAutomation ui;
  @Override public void onCreate(Bundle args){super.onCreate(args);start();}
  @Override public void onStart(){
    Bundle report=new Bundle();report.putString("class",getClass().getName());report.putString("test","publicDeckLogGapAndShareRoundtrip");report.putInt("numtests",1);report.putInt("current",1);sendStatus(1,report);
    try {
      Context target=getTargetContext();check(APP.equals(target.getPackageName()),"wrong app");
      ui=getUiAutomation();AccessibilityServiceInfo info=ui.getServiceInfo();if(info!=null){info.flags|=AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS|AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;ui.setServiceInfo(info);}
      Intent launch=target.getPackageManager().getLaunchIntentForPackage(APP);check(launch!=null,"launcher unavailable");target.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
      Acceptance();
      sendStatus(0,report);
    }catch(Exception|AssertionError err){report.putString("stack",Log.getStackTraceString(err));sendStatus(-2,report);}
    finally{finish(Activity.RESULT_OK,new Bundle());}
  }
  private void Acceptance() throws Exception {
    AccessibilityNodeInfo start=require("guest or deck route",35000,n->guest(n)||deckTab(n));
    if(guest(start)){click(start);Log.i(LOG,"MARK guest_entry");start=require("deck tab",25000,DeckAcceptanceTest::deckTab);}
    click(start);
    click(require("open import",30000,n->id(n,"deck-transfer-open-import")||txt(n).equals("匯入牌組")));
    setText(require("public Deck Log code input",10000,n->id(n,"deck-transfer-input")),PUBLIC_CODE);
    click(require("preview public Deck Log",10000,n->id(n,"deck-transfer-preview")&&n.isEnabled()));
    require("actual official public Deck Log result 1/50/20",30000,n->txt(n).contains("1/1")&&txt(n).contains("50/50")&&txt(n).contains("20/20"));
    Log.i(LOG,"MARK live_public_decklog_X9552_preview_1_50_20");
    click(require("confirm official deck",10000,n->id(n,"deck-transfer-confirm")));
    require("opened deck editor",20000,n->id(n,"deck-mobile-appbar-overflow"));
    counts();
    Log.i(LOG,"MARK native_public_decklog_opened_all_71_cards");
    click(require("mobile shortage panel",10000,n->id(n,"deck-mobile-panel-shortage")));
    require("planning-only pricing disclaimer",10000,n->id(n,"deck-gap-planning-default-warning")||txt(n).contains("規劃版本參考售價"));
    require("real priced shortage row",10000,n->txt(n).matches(".*[1-9][0-9,]* JPY.*"));
    AccessibilityNodeInfo total=scrollFind("JPY subtotal excluding unknown printings",n->id(n,"gap-subtotal-JPY")||txt(n).contains("缺卡預估小計"),8);
    check(txt(total).matches(".*[1-9][0-9,]* JPY.*"),"positive subtotal unavailable");
    Log.i(LOG,"MARK native_reference_price_gap_subtotal_visible");
    scrollFind("unpriced shortage label",n->txt(n).contains("未計價項目"),3);
    Log.i(LOG,"MARK unknown_price_excluded_and_disclosed");
    click(require("deck actions",10000,n->id(n,"deck-mobile-appbar-overflow")));
    click(require("share deck",10000,n->id(n,"deck-menu-share")));
    AccessibilityNodeInfo code=require("portable share text",10000,n->id(n,"deck-transfer-share-code"));
    String portable=txt(code);check(portable.startsWith("{"),"portable share text missing");
    JSONObject json=new JSONObject(portable);check("holohunter.deck.v1".equals(json.optString("schema")),"wrong portable schema");
    check(sum(json.getJSONArray("oshi"))==1&&sum(json.getJSONArray("main"))==50&&sum(json.getJSONArray("yell"))==20,"portable counts");
    Log.i(LOG,"MARK native_share_json_1_50_20");
    click(require("show QR",10000,n->id(n,"deck-transfer-qr-toggle")));
    require("rendered QR image",10000,n->id(n,"deck-transfer-qr-image"));
    Log.i(LOG,"MARK native_qr_image_rendered");
    click(require("close share",10000,n->id(n,"deck-transfer-close")));
    click(require("back to deck library",10000,n->id(n,"deck-mobile-appbar-back")));
    click(require("import portable",10000,n->id(n,"deck-transfer-open-import")));
    setText(require("portable import input",10000,n->id(n,"deck-transfer-input")),portable);
    click(require("preview portable",10000,n->id(n,"deck-transfer-preview")&&n.isEnabled()));
    require("roundtripped preview counts",10000,n->txt(n).contains("1/1")&&txt(n).contains("50/50")&&txt(n).contains("20/20"));
    click(require("confirm independent deck",10000,n->id(n,"deck-transfer-confirm")));
    counts();
    Log.i(LOG,"MARK native_share_roundtrip_71_cards");
  }
  private void counts(){
    require("main 50/50",15000,n->id(n,"deck-mobile-panel-main-count")&&txt(n).contains("50/50")||txt(n).equals("50/50"));
    require("yell 20/20",10000,n->id(n,"deck-mobile-panel-yell-count")&&txt(n).contains("20/20")||txt(n).equals("20/20"));
    require("oshi 1/1",10000,n->id(n,"deck-mobile-panel-oshi-count")&&txt(n).contains("1/1")||txt(n).equals("1/1"));
  }
  private static int sum(JSONArray rows)throws Exception{int qty=0;for(int i=0;i<rows.length();i++)qty+=rows.getJSONObject(i).getInt("qty");return qty;}
  private AccessibilityNodeInfo scrollFind(String step,Predicate<AccessibilityNodeInfo> p,int times){
    for(int i=0;i<times;i++){
      AccessibilityNodeInfo n=find(ui.getRootInActiveWindow(),p);if(n!=null)return n;
      AccessibilityNodeInfo root=ui.getRootInActiveWindow();check(root!=null,"no foreground root");Rect b=new Rect();root.getBoundsInScreen(b);
      float x=b.centerX(),y0=b.top+b.height()*.80f,y1=b.top+b.height()*.35f;long t=SystemClock.uptimeMillis();
      event(t,t,MotionEvent.ACTION_DOWN,x,y0);
      for(int j=1;j<=12;j++){SystemClock.sleep(28);event(t,SystemClock.uptimeMillis(),MotionEvent.ACTION_MOVE,x,y0+(y1-y0)*j/12f);}
      event(t,SystemClock.uptimeMillis(),MotionEvent.ACTION_UP,x,y1);SystemClock.sleep(300);
    }
    return require(step,3000,p);
  }
  private void event(long start,long now,int action,float x,float y){MotionEvent e=MotionEvent.obtain(start,now,action,x,y,0);e.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);ui.injectInputEvent(e,true);e.recycle();}
  private void setText(AccessibilityNodeInfo n,String value){Bundle b=new Bundle();b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,value);check(n.isEnabled()&&n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,b),"set input failed");SystemClock.sleep(350);}
  private AccessibilityNodeInfo require(String step,int ms,Predicate<AccessibilityNodeInfo> p){
    long until=SystemClock.uptimeMillis()+ms;do{AccessibilityNodeInfo n=find(ui.getRootInActiveWindow(),p);if(n!=null)return n;SystemClock.sleep(200);}while(SystemClock.uptimeMillis()<until);
    throw new AssertionError("timed out: "+step);
  }
  private static AccessibilityNodeInfo find(AccessibilityNodeInfo n,Predicate<AccessibilityNodeInfo> p){
    if(n==null)return null;
    if(n.isVisibleToUser()&&inApp(n)&&p.test(n))return n;
    for(int i=0;i<n.getChildCount();i++){AccessibilityNodeInfo x=find(n.getChild(i),p);if(x!=null)return x;}
    return null;
  }
  private static boolean guest(AccessibilityNodeInfo n){return id(n,"login-guest")||id(n,"landing-cta-guest")||txt(n).matches("以訪客身[份分]進入( ›)?|以訪客登入(  →)?");}
  private static boolean deckTab(AccessibilityNodeInfo n){return id(n,"shell-bottom-tab-deck")||txt(n).equals("牌組")||desc(n).equals("牌組")||desc(n).equals("牌組編輯器");}
  private static void click(AccessibilityNodeInfo n){for(int i=0;n!=null&&i<7;i++,n=n.getParent())if(n.isClickable()&&n.isEnabled()&&n.performAction(AccessibilityNodeInfo.ACTION_CLICK))return;throw new AssertionError("visible control cannot click");}
  private static boolean id(AccessibilityNodeInfo n,String id){String t=n.getViewIdResourceName();return t!=null&&(t.equals(id)||t.endsWith(":id/"+id));}
  private static String txt(AccessibilityNodeInfo n){return n.getText()==null?"":n.getText().toString();}
  private static String desc(AccessibilityNodeInfo n){return n.getContentDescription()==null?"":n.getContentDescription().toString();}
  private static boolean inApp(AccessibilityNodeInfo n){return APP.contentEquals(n.getPackageName()==null?"":n.getPackageName());}
  private static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
}
