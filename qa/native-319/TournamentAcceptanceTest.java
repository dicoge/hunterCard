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
public final class TournamentAcceptanceTest extends Instrumentation {
  static final String APP="com.dicoge.holohunter", LOG="HoloHunterTournamentQA";
  static final String PUBLIC_CODE="X9552";
  private UiAutomation ui;
  @Override public void onCreate(Bundle args){super.onCreate(args);start();}
  @Override public void onStart(){
    Bundle report=new Bundle();report.putString("class",getClass().getName());report.putString("test","tournamentImportAndOpeningHand");report.putInt("numtests",1);report.putInt("current",1);sendStatus(1,report);
    try {
      Context target=getTargetContext();check(APP.equals(target.getPackageName()),"wrong app");
      ui=getUiAutomation();AccessibilityServiceInfo info=ui.getServiceInfo();if(info!=null){info.flags|=AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS|AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;ui.setServiceInfo(info);}
      Intent launch=target.getPackageManager().getLaunchIntentForPackage(APP);check(launch!=null,"launcher unavailable");target.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
      Acceptance();
      sendStatus(0,report);
    }catch(Exception|AssertionError err){dumpPublicTournamentEvidence();report.putString("stack",Log.getStackTraceString(err));sendStatus(-2,report);}
    finally{finish(Activity.RESULT_OK,new Bundle());}
  }
  private void Acceptance() throws Exception {
    AccessibilityNodeInfo start=require("guest or home",35000,n->guest(n)||id(n,"shell-bottom-tab-home")||id(n,"home-quick-tournament"));
    if(guest(start)){click(start);start=require("home tournament action",25000,n->id(n,"home-quick-tournament")||id(n,"shell-bottom-tab-home"));}
    if(id(start,"shell-bottom-tab-home"))click(start);
    click(require("home tournament quick action",15000,n->id(n,"home-quick-tournament")));
    Log.i(LOG,"MARK tournament_route_opened");
    require("all scope coverage",45000,n->id(n,"tournament-coverage-totals")&&txt(n).contains("10 場")&&txt(n).contains("17 個不同牌組碼")&&txt(n).contains("17 副")&&txt(n).contains("29 筆"));
    Log.i(LOG,"MARK source_coverage_10_events_17_unique_codes_17_verified_29_ranked");
    AccessibilityNodeInfo query=require("tournament search",12000,n->id(n,"tournament-query"));setText(query,PUBLIC_CODE);
    require("filtered exact code coverage",15000,n->id(n,"tournament-coverage-totals")&&txt(n).contains("1 場")&&txt(n).contains("1 副"));
    Log.i(LOG,"MARK tournament_query_X9552_filtered");
    AccessibilityNodeInfo importButton=scrollFind("verified tournament import",n->id(n,"deck-import-decklog:X9552"),28);
    click(importButton);
    require("open imported deck",25000,n->id(n,"deck-mobile-appbar-overflow"));counts();
    Log.i(LOG,"MARK tournament_native_import_all_71_cards");
    click(require("deck overflow",10000,n->id(n,"deck-mobile-appbar-overflow")));
    click(require("opening hand action",10000,n->id(n,"deck-menu-opening-hand")));
    require("opening hand main 50",12000,n->id(n,"opening-hand-population")&&txt(n).contains("50 / 50"));
    click(require("draw starting hand",10000,n->id(n,"opening-hand-draw")));
    require("opening hand first draw",10000,n->id(n,"opening-hand-attempts")&&txt(n).contains("1"));
    scrollFind("opening hand seventh card",n->id(n,"opening-hand-card-6"),9);
    Log.i(LOG,"MARK native_opening_hand_7_drawn_from_50");
    AccessibilityNodeInfo p=scrollFind("exact debut probability",n->id(n,"opening-hand-probability")&&txt(n).contains("84.60%"),16);
    Log.i(LOG,"MARK native_debut_probability_84_60");
    click(require("two debut threshold",10000,n->id(n,"opening-threshold-2")));
    require("exact two debut probability",10000,n->id(n,"opening-hand-probability")&&txt(n).contains("48.67%"));
    Log.i(LOG,"MARK native_two_debut_probability_48_67");
    click(require("close opening hand",10000,n->id(n,"opening-hand-close")));
    require("returned to editor",10000,n->id(n,"deck-mobile-appbar-overflow"));
  }
  /** On the disposable guest test only, log visible public UI data/status,
   * never other-app nodes or hidden records. Helps separate load errors from
   * assertions and avoids claiming success when the actual UI differs. */
  private void dumpPublicTournamentEvidence(){
    if(ui==null)return;
    AccessibilityNodeInfo root=ui.getRootInActiveWindow();
    String[] ids={"tournament-coverage-totals","scope-error","scope-partial","opening-hand-population","opening-hand-probability","opening-hand-attempts","deck-mobile-appbar-title"};
    for(String key:ids){AccessibilityNodeInfo n=find(root,v->id(v,key));if(n!=null)Log.w(LOG,"UI "+key+"="+txt(n)+" "+desc(n));}
    AccessibilityNodeInfo error=find(root,n->txt(n).contains("尚無賽事")||txt(n).contains("無法載入")||txt(n).contains("暫無賽事")||txt(n).contains("載入失敗"));
    if(error!=null)Log.w(LOG,"UI public_report_load_status="+txt(error));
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
