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
public final class CollectionAcceptanceTest extends Instrumentation {
  static final String APP="com.dicoge.holohunter", LOG="HoloHunterCollectionQA";
  static final String PUBLIC_CODE="X9552";
  private UiAutomation ui;
  @Override public void onCreate(Bundle args){super.onCreate(args);start();}
  @Override public void onStart(){
    Bundle report=new Bundle();report.putString("class",getClass().getName());report.putString("test","exactUnquotedOfficialPrintingOwnership");report.putInt("numtests",1);report.putInt("current",1);sendStatus(1,report);
    try {
      Context target=getTargetContext();check(APP.equals(target.getPackageName()),"wrong app");
      ui=getUiAutomation();AccessibilityServiceInfo info=ui.getServiceInfo();if(info!=null){info.flags|=AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS|AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;ui.setServiceInfo(info);}
      Intent launch=target.getPackageManager().getLaunchIntentForPackage(APP);check(launch!=null,"launcher unavailable");target.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
      Acceptance();
      sendStatus(0,report);
    }catch(Exception|AssertionError err){report.putString("stack",Log.getStackTraceString(err));sendStatus(-2,report);}
    finally{finish(Activity.RESULT_OK,new Bundle());}
  }
  static final String OLD="hSD06-005|PARALLEL/ベーシックPRパック VOL.8";
  static final String NEW="hSD06-005|PARALLEL/OFFICIAL/HPR/P/HPR/HSD06-005_P_02.PNG/HSD06-005_HPR_P_HSD06-005_P_02";
  private void Acceptance() throws Exception {
    AccessibilityNodeInfo start=require("guest or me tab",35000,n->guest(n)||id(n,"shell-bottom-tab-me"));
    if(guest(start)){click(start);start=require("me tab",25000,n->id(n,"shell-bottom-tab-me"));}
    click(start);
    click(require("collection route",15000,n->id(n,"me-segment-collection")));
    setText(require("collection search",25000,n->id(n,"collection-search")),"hSD06-005");
    SystemClock.sleep(1500);
    click(scrollFind("old exact P increase",n->id(n,"collection-inc-"+OLD),12));
    require("old P owned 1",10000,n->id(n,"collection-qty-"+OLD)&&txt(n).equals("1"));
    AccessibilityNodeInfo newInc=find(ui.getRootInActiveWindow(),n->id(n,"collection-inc-"+NEW));
    if(newInc==null){try{newInc=scrollFind("new exact P increase",n->id(n,"collection-inc-"+NEW),7);}catch(AssertionError e){newInc=scrollUpFind("new P increase up",n->id(n,"collection-inc-"+NEW),12);}}
    click(newInc);
    require("new P owned 1",10000,n->id(n,"collection-qty-"+NEW)&&txt(n).equals("1"));
    require("two owned",10000,n->id(n,"collection-owned-total")&&txt(n).contains("共 2 張"));
    require("value old P only",10000,n->txt(n).equals("¥420"));
    Log.i(LOG,"MARK native_separate_old_new_P_ownership_no_sibling_price");
    click(require("owned filter",10000,n->id(n,"collection-filter-owned")));
    click(scrollFind("new P exact detail",n->id(n,"collection-detail-"+NEW),8));
    require("canonical new P detail",15000,n->id(n,"card-detail-hero"));
    require("unquoted exact card",10000,n->txt(n).contains("暫無資料"));
    click(require("skills tab",10000,n->id(n,"card-detail-seg-skills")));
    click(scrollFind("traditional Chinese toggle",n->id(n,"card-detail-skill-language-zh"),8));
    scrollFind("correct translated skill",n->txt(n).contains("和風真出門")||txt(n).contains("秘密結社holoX"),10);
    Log.i(LOG,"MARK native_new_P_canonical_skill_and_unquoted_detail");
    ui.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
    require("return to collection",15000,n->id(n,"collection-search"));
    click(require("owned filter",10000,n->id(n,"collection-filter-owned")));
    click(scrollFind("new P decrement",n->id(n,"collection-dec-"+NEW),8));
    require("one owned (only old P)",10000,n->id(n,"collection-owned-total")&&txt(n).contains("共 1 張"));
    require("old P price unchanged",10000,n->txt(n).equals("¥420"));
    Log.i(LOG,"MARK native_new_P_removed_old_P_retained");
  }
  private AccessibilityNodeInfo scrollUpFind(String step,Predicate<AccessibilityNodeInfo> p,int times){
    for(int i=0;i<times;i++){
      AccessibilityNodeInfo n=find(ui.getRootInActiveWindow(),p);if(n!=null)return n;
      AccessibilityNodeInfo root=ui.getRootInActiveWindow();check(root!=null,"no foreground root");Rect b=new Rect();root.getBoundsInScreen(b);
      float x=b.centerX(),y0=b.top+b.height()*.35f,y1=b.top+b.height()*.80f;long t=SystemClock.uptimeMillis();
      event(t,t,MotionEvent.ACTION_DOWN,x,y0);
      for(int j=1;j<=12;j++){SystemClock.sleep(28);event(t,SystemClock.uptimeMillis(),MotionEvent.ACTION_MOVE,x,y0+(y1-y0)*j/12f);}
      event(t,SystemClock.uptimeMillis(),MotionEvent.ACTION_UP,x,y1);SystemClock.sleep(300);
    }
    return require(step,3000,p);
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
