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
public final class CatalogAcceptanceTest extends Instrumentation {
  static final String APP="com.dicoge.holohunter", LOG="HoloHunterCatalogQA";
  static final String PUBLIC_CODE="X9552";
  private UiAutomation ui;
  @Override public void onCreate(Bundle args){super.onCreate(args);start();}
  @Override public void onStart(){
    Bundle report=new Bundle();report.putString("class",getClass().getName());report.putString("test","bilingualCatalogFilterSkillAndRuling");report.putInt("numtests",1);report.putInt("current",1);sendStatus(1,report);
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
    AccessibilityNodeInfo start=require("guest or search tab",35000,n->guest(n)||id(n,"shell-bottom-tab-search"));
    if(guest(start)){click(start);start=require("search tab",25000,n->id(n,"shell-bottom-tab-search"));}
    click(start);
    setText(require("catalog search",25000,n->id(n,"search-input")),"鷹嶺ルイ");
    click(require("submit Japanese member query",10000,n->id(n,"search-submit")));
    require("search results",25000,n->id(n,"search-results-count")&&txt(n).contains("找到"));
    click(require("catalog filter panel",12000,n->id(n,"search-results-filter-button")));
    click(scrollFind("choose hBP10",n->id(n,"search-results-filter-series-hBP10"),10));
    click(scrollFind("choose exact SR rarity",n->id(n,"search-results-filter-rarities-SR"),12));
    click(require("apply filters",12000,n->id(n,"search-results-filter-done")));
    require("unique exact Japanese result",15000,n->id(n,"search-results-count")&&txt(n).contains("找到 1 張卡牌"));
    require("series filter chip",10000,n->id(n,"search-results-chip-series-hBP10"));
    require("rarity filter chip",10000,n->id(n,"search-results-chip-rarities-SR"));
    Log.i(LOG,"MARK native_japanese_query_hBP10_SR_one_result");
    click(require("one exact matching card",10000,n->id(n,"search-card-tile")));
    require("hBP10-066 card detail",15000,n->txt(n).contains("hBP10-066"));
    click(require("skills tab",10000,n->id(n,"card-detail-seg-skills")));
    click(scrollFind("traditional Chinese skill language",n->id(n,"card-detail-skill-language-zh"),8));
    scrollFind("real translated Bloom effect",n->txt(n).contains("無視Bloom等級"),10);
    Log.i(LOG,"MARK native_latest_chinese_skill_visible");
    // The language switch is pinned just above the rules; scroll backwards if necessary.
    click(scrollUpFind("Japanese source skill toggle",n->id(n,"card-detail-skill-language-ja"),10));
    scrollFind("publisher Japanese skill",n->txt(n).contains("Bloomレベルを無視してBloom"),10);
    Log.i(LOG,"MARK native_original_Japanese_skill_visible");
    click(scrollUpFind("card ruling browser",n->id(n,"card-rulings-entry"),12));
    require("card ruling scope",10000,n->id(n,"card-rulings-browser"));
    setText(require("ruling search",10000,n->id(n,"card-rulings-search")),"Q795");
    require("one verified ruling",10000,n->id(n,"card-rulings-result-count")&&txt(n).contains("1 則摘要"));
    scrollFind("correct ruling text",n->txt(n).contains("剛放上舞台的成員仍不能 Bloom"),8);
    scrollFind("verified Q795 official link",n->id(n,"card-ruling-Q795-source"),8);
    Log.i(LOG,"MARK native_verified_Q795_and_official_link");
    click(require("close ruling",10000,n->id(n,"card-rulings-close")));
    require("returned card detail",10000,n->id(n,"card-detail-seg-skills"));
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
