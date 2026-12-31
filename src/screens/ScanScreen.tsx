import React, { useState, useEffect, useRef } from 'react';
import { 
  View, 
  Text, 
  StyleSheet, 
  TouchableOpacity, 
  Animated,
  useWindowDimensions,
  Alert,
  Platform,
  Linking,
  ScrollView,
  TextInput,
  Modal,
  LayoutChangeEvent,
  BackHandler,
  AppState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, CameraType } from 'expo-camera';
import WebCamera, { WebCameraHandle } from '../components/WebCamera';
import CameraPermissionDeniedView from '../components/CameraPermissionDeniedView';
import ScanSessionPanel from '../components/ScanSessionPanel';
import { nativeOcrProbe, nativeOcrRecognize } from '../services/nativeOcr';
import { FRAME_ANALYSIS_INTERVAL_MS, FRAME_SCANNER_STARTUP_TIMEOUT_MS, frameCropInFrame, loadNativeCardScannerView, visibleUprightRect, type FrameTextEvent } from '../services/nativeCardScanner';
import { useScanSessionStore } from '../stores/scanSessionStore';
import * as ImagePicker from 'expo-image-picker';
import { COLORS, convertPrice } from '../constants';
import { recognizeCard, recognizeCardFromOcr, recognizeCardFromImage, searchCards, candidateEvidence, consolidateCandidates, CardInfo, RecognizedCandidate } from '../services/cardRecognition';
import { classifyHttpFailure, isRecognitionInfrastructureFailure, RECOGNITION_REQUEST_TIMEOUT_MS, type RecognitionFailureKind } from '../services/recognitionOutcome';
import { chooseRecognitionPictureSize, validateRecognitionImages } from '../services/recognitionImagePolicy';
import { ensurePhotoUploadConsent, hasPhotoUploadConsent } from '../services/photoUploadDisclosure';
import { usePhotoUploadConsentStore } from '../store/photoUploadConsentStore';
import {
  bindScanLifecycleToNavigation,
  createScanLifecycle,
  guardForJob,
  type ScanJob,
} from '../services/scanLifecycle';
import { showAlert } from '../utils/platformAlert';
import {
  runWebCameraScan,
  runNativeCameraScan,
  isAmbiguousPrinting,
  decideRecognizedOutcome,
  type ScanFlowIo,
  type ScanFlowUi,
} from '../services/scanRecognitionFlow';
import { recognizeCardNumber, recognizeTextWeb } from '../services/webOcr';
import { loadAllCards, resolvePrintingByCardNumber } from '../services/cardRecognition';
import { recognizeLocalScan, collectLocalPrintingCandidates, previewLocalArtwork, LOCAL_ART_EVIDENCE, raceLocalEvidence } from '../services/localScan';
import { candidatePixels, matchLocalArtwork, suggestArtworkCandidates } from '../services/localArtwork';
import { LOCAL_FIRST_SCAN } from '../services/localScanMode';
import { subscribeCatalogRevision } from '../utils/staticData';
import ScanOverlay from '../components/ScanOverlay';
import ScanTopBar, { SCAN_TOP_BAR_HEIGHT, useScanTopInset } from '../components/ScanTopBar';
import { PALETTE, SEMANTIC, LAYOUT } from '../theme/tokensV2';
import ScanResultCard from '../components/ScanResultCard';
import ScanCandidateSelector from '../components/ScanCandidateSelector';
import ScanMatchSheet from '../components/ScanMatchSheet';
import {
  presentCandidates,
  presentLegacyDecision,
  presentMatch,
  type ScanPresentation,
} from '../services/scanPresentation';
import { CROP_PAD, defaultScanFrameRect, planNativeCrop } from '../utils/scanFrame';
import { cropProbeToFrame, deleteProbeFiles, nativeAutoCaptureAvailable, prepareNativeScanImages, PROBE_JPEG_QUALITY } from '../services/nativeScanCapture';
import { AUTO_CAPTURE_PROBE_INTERVAL_MS, CARD_REGION_AUTO_CAPTURE, CARD_REGION_TOKEN, DEFAULT_FRAME_REGION, createAutoCaptureMachine, observationsFromProbeText, type ProbeObservation } from '../services/autoCapture';
import { detectCardRegion } from '../utils/cardRegionDetector';
import { findCardNumberTokens } from '../utils/cardNumberToken';
import { useScanDiagnosticsStore } from '../store/scanDiagnosticsStore';
import { diagnosticsFromResult, type ScanOutcome } from '../services/scanDiagnostics';
import { analyzeFrame, analyzeFrameWithStability, sameStableAppearance, resetAutoScan, captureArtworkProbe } from '../services/autoScanService';
import { useSettingsStore } from '../store/settingsStore';
import { mapViewportRectToSource, Rect , chooseWebOverlayRect, previewCardBounds, recoverPaddedCardCrop } from '../utils/scanGeometry';
import { mapApiCardToCardInfo } from '../utils/apiCardMapper';
import { useAuthStore } from '../store/authStore';
import { useScanQuotaStore } from '../store/scanQuotaStore';
import { canScanWithRemaining } from '../services/permissionService';
import { stripDisabledCardFields } from '../utils/cardReleaseFilter';
import { scanQuoteProvenance } from '../utils/scanQuoteProvenance';
import { loadCanonicalCardIndex, type CardResult } from '../utils/canonicalCardRecord';
import { FEATURES, releaseCardFlags, STORE_MVP } from '../config/releaseFlags';
import { useTranslation, type TranslationKey } from '../i18n';

// iOS Safari: getUserMedia 需直接從使用者手勢觸發
// 所以 web 版跳過 expo-camera 的 useCameraPermissions，改用 WebCamera 直接管
const isWeb = Platform.OS === 'web';
const SCAN_COOLDOWN_MS = 3000; // Don't re-scan same card within 3s

// Confidence tiers for the scan result (avoid auto-adding wrong cards):
//  ≥ AUTO_ADD          → high: auto-add + show result card
//  MIN_CANDIDATE..AUTO → mid: show candidate picker, add only after user confirms
//  < MIN_CANDIDATE     → low: guidance + weak candidates, steer to re-shoot / manual
const CONFIDENCE_AUTO_ADD = 0.85;
const CONFIDENCE_MIN_CANDIDATE = 0.55;

/**
 * DIC-1409 CR fix — the EXACT native pre-camera surface ScanScreen ships
 * on Android/iOS, exported so the regression suite can render it directly
 * (react-native-web pins Platform.OS to 'web', so the platform branch
 * itself cannot be flipped in the harness). Both states carry the Pen
 * App/04 top action row (`x7iIL`): close works, flash is inert until the
 * camera is up. `permission === null` → loading; otherwise the denied
 * recovery surface (DIC-1286 contract preserved via
 * CameraPermissionDeniedView).
 */
export function ScanNativePermissionGate({
  permission,
  onClose,
  onRequestPermission,
  openSettingsImpl,
  refreshPermission,
  onPickGallery,
}: {
  permission: { granted: boolean; canAskAgain?: boolean } | null;
  onClose: () => void;
  onRequestPermission: () => void;
  openSettingsImpl: () => void;
  refreshPermission?: () => void;
  /** DIC-1336: denial must not become a dead end — the gallery scan path
      stays reachable from the denied surface. */
  onPickGallery?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.container} testID="scan-native-gate">
      <ScanTopBar onClose={onClose} flashDisabled />
      {!permission ? (
        <View style={styles.loadingContainer}>
          <Text style={styles.loadingText}>{t('scan_camera_loading')}</Text>
        </View>
      ) : (
        <CameraPermissionDeniedView
          permission={permission}
          onRequestPermission={onRequestPermission}
          openSettingsImpl={openSettingsImpl}
          refreshPermission={refreshPermission}
          onPickGallery={onPickGallery}
        />
      )}
    </View>
  );
}

/** Window-space rect of a mounted native view (null when it cannot be measured). */
function measureInWindow(ref: React.RefObject<View | null>): Promise<Rect | null> {
  return new Promise((resolve) => {
    const node: any = ref.current;
    if (!node || typeof node.measureInWindow !== 'function') { resolve(null); return; }
    try {
      node.measureInWindow((x: number, y: number, width: number, height: number) => {
        resolve(width > 0 && height > 0 ? { x, y, width, height } : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Resolves true once the app is in the foreground (immediately if it already is), false
 * if the scan job is cancelled first. The system gallery picker can hand its result back
 * while the app is still in the background (CR 1419441): nothing may be uploaded or
 * previewed until the user is back.
 */
function waitForForeground(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (AppState.currentState === 'active' || AppState.currentState == null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      sub.remove();
      signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => done(false);
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') done(!signal.aborted); });
    signal.addEventListener('abort', onAbort);
  });
}

/** The photo of a scan whose recognition hit a service failure, held for a manual retry. */
type RetryPayload = (
  | { mode: 'native'; ocrUri: string; base64?: string | null; cropBase64?: string | null }
  | { mode: 'web'; uri: string; images: string[]; cloudImages?:()=>string[]; localGuideImage?:()=>string|null }
  | { mode: 'gallery'; uri: string; base64?: string | null }
) & { rank?: (p:ScanPresentation)=>ScanPresentation };

// Bind a small, local-only pixel sample to this capture, not to the live
// view. A later cloud retry sees the same pixels and never makes another POST.
async function prepareRanking(photo:RetryPayload,job:ScanJob){
  if(photo.rank||!job.isCurrent())return;
  try{
    const uri=photo.mode==='native'?photo.ocrUri:photo.mode==='web'?(photo.images[1]||photo.uri):photo.uri;
    const image=await candidatePixels(uri,job.signal);
    if(!image||!job.isCurrent())return;
    const [{previewClosest},{candidateGrids}]=await Promise.all([
      import('../services/candidateArtwork'),import('../services/robustArtworkSuggestions'),
    ]);
    if(job.isCurrent())photo.rank=p=>previewClosest(p,image,candidateGrids);
  }catch{/* Missing pixels or index: preserve the existing chooser. */}
}

export default function ScanScreen({ navigation }: any) {
  const { t } = useTranslation();
  const viewport = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const topInset = useScanTopInset();
  const scanInsets = { top: topInset, bottom: insets.bottom, left: insets.left, right: insets.right };
  // iOS web 不用 expo-camera 權限系統（避免 getUserMedia 手勢鏈中斷）
  // DIC-1301 CR fix: also destructure the third element — expo-camera's
  // silent GETTER (get-without-prompting). Passed to
  // CameraPermissionDeniedView so it can re-query CAMERA on AppState
  // 'active' transitions after the user grants CAMERA in system settings,
  // without ever surfacing a duplicate OS prompt.
  const [permission, requestPermission, getCameraPermissions] = isWeb
    ? [null, null, null] as any
    : useCameraPermissions();
  const [webCameraStarted, setWebCameraStarted] = useState(false);
  // Everything this screen layers over the camera starts below the top bar, so the ✕
  // stays reachable while the camera initialises and after a card was added.
  const belowTopBar = { top: topInset + SCAN_TOP_BAR_HEIGHT };
  // Web 相簿上傳模式：相機無法使用（權限卡住/裝置無鏡頭）時的 fallback，不掛載 WebCamera
  const [webGalleryMode, setWebGalleryMode] = useState(false);
  // Card scanning always uses the rear camera; the flip control was removed from
  // the focused scan flow (DIC-1319), so this is a constant rather than state.
  const facing: CameraType = 'back';
  const cameraRef = useRef<CameraView>(null);
  const webCameraRef = useRef<WebCameraHandle>(null);
  const scanAreaViewportRef = useRef<Rect | null>(null);
  // Native crop: the camera preview box and the scan frame, both measured in window
  // coordinates at capture time (planNativeCrop maps the frame through cover-fit).
  const cameraBoxRef = useRef<View>(null);
  const scanFrameRef = useRef<View>(null);
  // React Native Web onLayout is not emitted for every transform/mode change.
  // Measure the actual visible guide at the instant a frame is probed or taken.
  const webFrameRect = (view: Rect, fallback: Rect): Rect => {
    if (!isWeb || typeof document === 'undefined') return scanAreaViewportRef.current ?? fallback;
    const ref = scanFrameRef.current as unknown as { getBoundingClientRect?: () => DOMRect } | null;
    const nodes = [...(ref?.getBoundingClientRect ? [ref] : []), ...Array.from(document.querySelectorAll('[data-testid="scan-frame"]'))];
    const measured = nodes.flatMap(n => {
      const r = n.getBoundingClientRect?.();
      return r ? [{ x:r.left, y:r.top, width:r.width, height:r.height }] : [];
    });
    return chooseWebOverlayRect(view, measured, scanAreaViewportRef.current ?? fallback);
  };

  // The recognition outcome on screen (best preview / identity / no match). Nothing is
  // added or charged until the user acts on it.
  const [matchSheet, setMatchSheet] = useState<ScanPresentation | null>(null);
  // Service failure (v39 user report 2026-10-16): the service could not answer, which is
  // never shown as a no-match. The photo already taken stays in memory for a manual
  // retry — the same bytes this scan was holding anyway, never written anywhere, and
  // dropped on a result, a new scan, close, blur or unmount. Retrying charges nothing:
  // only an explicit add commits (commitCard), once.
  const [serviceFailure, setServiceFailure] = useState<RecognitionFailureKind | null>(null);
  const retryRef = useRef<RetryPayload | null>(null);
  const clearRetry = () => { retryRef.current = null; setServiceFailure(null); };
  // Local diagnostic log (src/services/scanDiagnostics): one entry per scan, keyed by a
  // random correlation id; the preview / correction / add of that scan update the SAME
  // entry. Every call is best-effort and can never affect the scan or the quota.
  const diagIdRef = useRef<string | null>(null);
  const diagStartRef = useRef(0);
  const diagStart = (source: 'camera' | 'gallery') => {
    diagStartRef.current = Date.now();
    try {
      diagIdRef.current = useScanDiagnosticsStore.getState().start('scan', { source });
    } catch {
      diagIdRef.current = null;
    }
    return diagIdRef.current;
  };
  const diagUpdate = (id: string | null, patch: Record<string, any>) => {
    try { useScanDiagnosticsStore.getState().update(id, patch); } catch { /* best-effort */ }
  };
  const diagResult = (id: string | null, r: any) => {
    const d = diagnosticsFromResult(r);
    diagUpdate(id, { model: d.model, extracted: d.extracted as any, match: d.match as any, errors: d.errors, trace: d.trace });
  };
  const diagOutcome = (outcome: ScanOutcome, extra: Record<string, any> = {}) => {
    const id = diagIdRef.current;
    if (!id) return;
    diagUpdate(id, { outcome, ...extra, timeline: [{ e: outcome, t: Date.now() - diagStartRef.current }] });
    if (outcome !== 'no_match') diagIdRef.current = null;
  };
  // 在手勢鏈中取得的 stream，避免 iOS Safari 阻擋 getUserMedia
  const webStreamRef = useRef<MediaStream | null>(null);
  const webCameraRequestRef = useRef(0);
  // Scan jobs (src/services/scanLifecycle): leaving the screen — blur, close, unmount —
  // cancels the running scan and retires it, so a late result can never commit (or
  // charge) off-screen, and re-focusing never revives it.
  const mountedRef = useRef(true);
  const lifecycle = useRef(createScanLifecycle()).current;
  // Drawer routes stay mounted when hidden. Release both the parent handoff
  // stream and any stream started by WebCamera.retry; retire pending grants
  // so a delayed getUserMedia result cannot reopen a camera off-screen.
  const releaseWebCamera = (resetUi = true) => {
    if (!isWeb) return;
    webCameraRequestRef.current++;
    webCameraRef.current?.stop?.();
    webStreamRef.current?.getTracks().forEach(track => track.stop());
    webStreamRef.current = null;
    if (resetUi && mountedRef.current) {
      setWebCameraStarted(false);
      setWebGalleryMode(false);
      setIsCameraReady(false);
      setCameraError(null);
    }
  };
  // Native capture size chosen from the device's list so one JPEG fits the upload cap.
  const [nativePictureSize, setNativePictureSize] = useState<string | undefined>(undefined);
  const addCard = useScanSessionStore(s => s.addCard);
  const [lastScannedCard, setLastScannedCard] = useState<CardInfo | null>(null);
  useEffect(() => {
    if (!LOCAL_FIRST_SCAN) return;
    const refresh=(force=false)=>{void import('../services/robustArtworkSuggestions').then(m=>m.refreshArtworkIndex(force)).catch(()=>{})};
    refresh();
    return subscribeCatalogRevision(()=>refresh(true));
  }, []);
  
  // 相機狀態
  const [isCameraReady, setIsCameraReady] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [permissionJustGranted, setPermissionJustGranted] = useState<boolean>(false);
  
  // 辨識結果狀態
  const [recognizedText, setRecognizedText] = useState<string>('');
  const [isProcessingOCR, setIsProcessingOCR] = useState<boolean>(false);
  const [flash, setFlash] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanningStatus, setScanningStatus] = useState<string>('');
  const [scanProgress, setScanProgress] = useState<number>(0); // 0=none, 1=capturing, 2=processing, 3=ai, 4=done
  const [scanComplete, setScanComplete] = useState<boolean>(false);
  
  // 辨識結果狀態
  const [recognizedCard, setRecognizedCard] = useState<CardInfo | null>(null);
  const [suggestions, setSuggestions] = useState<CardInfo[]>([]);
  const [candidateReason, setCandidateReason] = useState<string>('');
  const [searchError, setSearchError] = useState<string | null>(null);
  
  // 掃描錯誤狀態
  const [scanError, setScanError] = useState<string | null>(null);

  // 已拍下的照片預覽 uri（OCR 失敗時顯示給使用者）
  const [capturedPhotoUri, setCapturedPhotoUri] = useState<string | null>(null);

  // 手動搜尋
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<CardInfo[]>([]);
  
  // 动画 refs
  const scanLineAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const borderAnim = useRef(new Animated.Value(0)).current;

	// Auto-scan refs. Auto-scan is a web-only frame-stability loop, so whether it
  // runs is decided by the platform, not by a user-facing mode switch — the
  // toggle that used to sit under the viewfinder did nothing on Android
  // (DIC-1319).
  // DIC-1427 Pen Cys7V: the mode pill is a REAL toggle on web (the only
  // platform running the frame-stability loop). Native keeps no pill at all.
  const [autoScanEnabled, setAutoScanEnabled] = useState(true);
  // v41: native has automatic capture too (src/services/autoCapture) when this build
  // carries the frame crop + on-device text reader; otherwise only the shutter.
  // v42: on Android the automatic scan reads PREVIEW FRAMES through the native
  // HoloHunterCardScanner view (src/services/nativeCardScanner) — no still photos while it
  // looks. Without that module (iOS, other builds) the v41 still-photo probes remain.
  const FrameScannerView = useRef(isWeb ? null : loadNativeCardScannerView()).current;
  // v43 (CR dee6f4b): on Android the automatic scan IS the frame scanner. If its view is
  // missing or failed to load, automatic detection is unavailable — the manual camera with a
  // short explanation, never the old periodic still-photo probes. iOS keeps those probes.
  const isAndroid = Platform.OS === 'android';
  const nativeAutoAvailable = useRef(!isWeb && (!!FrameScannerView || (!isAndroid && nativeAutoCaptureAvailable()))).current;
  const autoScanUnavailableOnAndroid = isAndroid && !FrameScannerView;
  const autoScanSupported = isWeb || nativeAutoAvailable;
  const autoScanActive = autoScanSupported && autoScanEnabled;
  const useFrameScanner = !isWeb && !!FrameScannerView && autoScanActive;
  const useFrameScannerRef = useRef(useFrameScanner);
  useFrameScannerRef.current = useFrameScanner;
  const frameScannerRef = useRef<any>(null);
  // The camera the next still comes from: the frame scanner while it is shown, else expo-camera.
  const nativeStillCamera = () => (useFrameScannerRef.current
    ? { takePictureAsync: (o: { quality?: number; base64?: boolean } = {}) => frameScannerRef.current?.takePicture(o.quality ?? 0.7, !!o.base64) }
    : cameraRef.current);
  // Re-evaluates the frame-analysis gate when focus / app state change (refs, not state).
  const [gateTick, setGateTick] = useState(0);
  const frameGeometryRef = useRef<{ preview: any; frame: any } | null>(null);
  // Analysis session (v42 CR fea33de): bumped whenever frame analysis turns on or off.
  // The native view tags every frame with the session it STARTED in; an event from any
  // other session (e.g. an ML Kit result from before background → foreground) is dropped,
  // and the "held still" streak is reset at every transition.
  const analysisSessionRef = useRef(0);
  const analysisOpenRef = useRef(false);
  // Explicit camera retry after a mount error remounts the native scanner (a fresh bind).
  const [scannerKey, setScannerKey] = useState(0);
  const autoMachine = useRef(createAutoCaptureMachine(FrameScannerView ? CARD_REGION_AUTO_CAPTURE : undefined)).current;
  const probeBusyRef = useRef(false);
  // Bumped whenever a probe in flight must not count any more (background, blur,
  // cancel, close, unmount): its late reading is dropped, never fed to the trigger.
  // The frame-analysis session is retired at the same moment, INSIDE the callback (CR
  // f7d8774): background → foreground delivered before the next render must still drop a
  // pre-background ML Kit result and the streak. The next render passes the new session on.
  const probeEpochRef = useRef(0);
  const invalidateProbes = () => {
    probeEpochRef.current += 1;
    analysisSessionRef.current += 1;
    autoMachine.resetStability();
  };
  const [autoPaused, setAutoPaused] = useState(false);
  // Web: after a round the frame must move (a card taken away / a new one) before the
  // next automatic capture — a card left still in front of the camera is not re-scanned.
  const webNeedMotionRef = useRef(false);
  const webCapturedSignature = useRef<number[] | undefined>(undefined);
  const webLatestSignature = useRef<number[] | undefined>(undefined);
  const webVisualCapture = useRef<string|undefined>(undefined);
  const webGeometryCapture=useRef<{box:{x:number;y:number;width:number;height:number};scene:number[];source:{x:number;y:number;width:number;height:number};at:number}|undefined>(undefined);
  const webVisualHeld = useRef(false);
  const webLatestSceneSignature=useRef<number[]|undefined>(undefined);
  const webCapturedSceneSignature=useRef<number[]|undefined>(undefined);
  const webMotionCount = useRef(0);
  // Re-renders when the disclosure is accepted (from the auto button, the shutter or the
  // gallery), so the hint never claims "automatic" while nothing can be captured.
  const consentVersion = usePhotoUploadConsentStore((st) => st.acceptedVersion);
  const autoScanNeedsConsent = !LOCAL_FIRST_SCAN && autoScanActive && !hasPhotoUploadConsent(consentVersion);
  const autoScanEnabledRef = useRef(autoScanEnabled);
  const setAutoScan = (on: boolean) => {
    // Android: automatic and manual use different camera views (frame scanner / expo-camera);
    // the new one reports readiness itself. A scan running on the old camera is cancelled:
    // its still may never arrive (the view is destroyed) and must not keep the screen busy.
    // Compared with the latest choice (a ref), and the camera view is always a fresh mount:
    // two switches before a render (manual → auto) must not leave a view that never
    // reports ready again (CR f7d8774).
    if (FrameScannerView && on !== autoScanEnabledRef.current) {
      invalidateProbes();
      if (lifecycle.cancel()) resetScanUi();
      setIsCameraReady(false);
      setScannerKey((k) => k + 1);
    }
    autoScanEnabledRef.current = on;
    setAutoScanEnabled(on);
    if (on) { autoMachine.resume(); setAutoPaused(false); }
  };
  // DIC-1427 Pen AQf9b: the 估值清單 count box asks the session panel to open.
  const [sessionExpanded, setSessionExpanded] = useState(false);
  const autoScanRef = useRef<number | null>(null);
  const lastScanTimeRef = useRef<number>(0);

  // Currency preference (from global settings)
  const { preferredCurrency, preferredLanguage } = useSettingsStore();
  const localizedError = (message: string | null | undefined, fallback: TranslationKey) =>
    preferredLanguage === 'ja' ? t(fallback) : (message || t(fallback));
  const incrementScan = useScanQuotaStore((s) => s.incrementScan);
  const getRemaining = useScanQuotaStore((s) => s.getRemaining);

  // Scan result card (floating overlay)
  const [resultCard, setResultCard] = useState<{
    visible: boolean;
    card: CardInfo | null;
    confidence: number;
  }>({ visible: false, card: null, confidence: 0 });

  // The explicit session sheet takes priority over the transient confirmation.
  // On short viewports the 5-second result toast can overlap its header; clear
  // it synchronously when opening so the header is immediately operable.
  const openScanSession = () => {
    setResultCard({ visible: false, card: null, confidence: 0 });
    setSessionExpanded(true);
  };

  // Candidate selector (mid/low confidence — user must confirm before adding)
  const [candidateSelector, setCandidateSelector] = useState<{
    visible: boolean;
    tier: 'mid' | 'low';
    candidates: RecognizedCandidate[];
    highlightFirst?: boolean;
  }>({ visible: false, tier: 'mid', candidates: [] });

  const roundUsesCloudCredit = useRef(!LOCAL_FIRST_SCAN);

  // Single point where a card is committed to the session. This is where a scan
  // quota should be charged in future — only confirmed/high-confidence adds count,
  // never error retries. Guards against recording the same card twice in one session.
  const commitCard = (card: CardInfo): boolean => {
    // Nothing is committed (or charged) while the screen is not focused — a result that
    // lands after the user left belongs to a cancelled scan.
    if (!mountedRef.current || !lifecycle.isFocused()) return false;
    const existing = useScanSessionStore.getState().cards;
    if (existing.some(c => c.id === card.id)) {
      Alert.alert(
        t('scan_duplicate_title'),
        t('scan_duplicate_body', { name: card.name || card.cardNumber }),
      );
      return false;
    }
    // Charge quota BEFORE recording; a denied credit must add nothing.
    if (roundUsesCloudCredit.current && !incrementScan()) {
      promptScanBlocked();
      return false;
    }
    addCard(card);
    setLastScannedCard(card);
    return true;
  };

  // Route a recognition result through the confidence tiers.
  //
  // The classification itself lives in `decideRecognizedOutcome` so a Node
  // harness can drive the SAME rules end-to-end without booting the screen
  // (DIC-1339). This wrapper handles the setState side effects only.
  //
  // Rules:
  //  - Unresolved printing → picker, never commit at ANY confidence (DIC-1325).
  //    The confidence describes how sure we are of the CARD; when a cardNumber
  //    carries several printings it says nothing about which one is in hand,
  //    and the result deliberately has no price. Auto-adding here is what put
  //    a priceless placeholder into the session instead of showing the chooser.
  //  - High confidence → auto-add and show the floating result card.
  //  - Mid/low → require explicit confirmation via the candidate picker.
  const handleRecognized = (
    card: CardInfo,
    confidence: number,
    candidates?: RecognizedCandidate[],
    ambiguousPrinting = false,
  ) => {
    setSearchResults([]);
    setSearchError(null);
    setSuggestions([]);
    setScanError(null);
    setCapturedPhotoUri(null);
    resetAutoScan();

    const decision = decideRecognizedOutcome(card, confidence, candidates, ambiguousPrinting, {
      autoAdd: CONFIDENCE_AUTO_ADD,
      minCandidate: CONFIDENCE_MIN_CANDIDATE,
    });

    // Scan best-match fix (2026-10-15): a decision is SHOWN, never committed or forced
    // into a picker. Commit (and the quota charge) only happens from the sheet's 加入
    // or from picking a correction — one explicit action, one charge.
    showPresentation(presentLegacyDecision(decision, undefined, candidates ?? []));
  };

  // Shows the result sheet for any recognition outcome.
  const showPresentation = (presentation: ScanPresentation, photo = retryRef.current) => {
    if (presentation.kind !== 'best' && photo?.rank) {
      try { presentation = photo.rank(presentation); } catch { /* retain original choices */ }
    }
    if (LOCAL_FIRST_SCAN && presentation.source === 'local_ocr') roundUsesCloudCredit.current = false;
    setSearchResults([]);
    setSearchError(null);
    setSuggestions([]);
    setScanError(null);
    resetAutoScan();
    clearRetry();
    setMatchSheet(presentation);
    diagUpdate(diagIdRef.current, {
      stagesMs: { total: Date.now() - diagStartRef.current },
      // The app's own decision, kept apart from the server verdict in `trace`.
      presentation: {
        kind: presentation.kind,
        reason: presentation.kind === 'none' ? presentation.reason
          : presentation.kind === 'identity' && presentation.numberCorrected ? 'number_name_conflict' : 'none',
        source: presentation.source ?? 'unknown',
      },
      timeline: [{ e: 'presented', t: Date.now() - diagStartRef.current }],
    });
    if (presentation.kind === 'none') diagOutcome('no_match');
  };

  const openCorrection = (candidates: RecognizedCandidate[], highlightFirst = true, preservePrintings = false) => {
    clearRetry();
    setMatchSheet(null);
    if (candidates.length === 0) { setShowSearch(true); return; }
    setCandidateSelector({ visible: true, tier: 'mid', candidates: preservePrintings ? candidates : candidates.slice(0, 8), highlightFirst });
  };

  const handleSheetAdd = (card: CardInfo) => {
    clearRetry();
    setMatchSheet(null);
    if (commitCard(card)) {
      diagOutcome('added', { correctedTo: card.id });
      setResultCard({ visible: true, card, confidence: 1 });
    }
  };
  const handleSheetCorrect = () => {
    if (!matchSheet) return;
    const choices = matchSheet.kind === 'best' ? matchSheet.alternatives
      : matchSheet.kind === 'identity' ? matchSheet.printings : matchSheet.suggestions;
    openCorrection(choices, !(LOCAL_FIRST_SCAN && matchSheet.source === 'local_ocr') ||
      !!choices[0]?.evidence?.includes(LOCAL_ART_EVIDENCE), matchSheet.kind === 'identity' || matchSheet.source === 'local_ocr' || (matchSheet.kind === 'best' && !!matchSheet.rankedPreview));
  };

  // Map a raw API card payload to CardInfo via the single shared mapper so the
  // scan → CardDetail path keeps buyPrice / priceHistory / ytStats (DIC-361 / DIC-856).
  const mapApiCard = (c: any): CardInfo => stripDisabledCardFields(mapApiCardToCardInfo(c), releaseCardFlags());

  const mapApiCandidates = (raw: any): RecognizedCandidate[] | undefined => {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const mapped: RecognizedCandidate[] = raw
      .filter((c: any) => c && c.cardNumber)
      .map((c: any) => ({
        card: mapApiCard(c),
        confidence: typeof c.confidence === 'number' ? c.confidence : 0,
        evidence: candidateEvidence(c.reason),
      }));
    // v44: rows proven to be one printing are one candidate (shared with cardRecognition).
    return consolidateCandidates(mapped);
  };

  const closeCandidateSelector = () =>
    setCandidateSelector({ visible: false, tier: 'mid', candidates: [] });

  const handleConfirmCandidate = (card: CardInfo) => {
    closeCandidateSelector();
    if (commitCard(card)) {
      diagOutcome('corrected', { correctedTo: card.id });
      setResultCard({ visible: true, card, confidence: 1 });
    }
  };

  // Clears the busy / progress UI of a scan that was cancelled by leaving the screen,
  // so coming back never shows a stuck spinner.
  const resetScanUi = () => {
    invalidateProbes();
    diagOutcome('cancelled');
    clearRetry();
    setMatchSheet(null);
    setIsProcessingOCR(false);
    setIsScanning(false);
    setScanningStatus('');
    setScanProgress(0);
    resetAutoScan();
  };

  useEffect(() => {
    mountedRef.current = true;
    const unbind = bindScanLifecycleToNavigation(navigation, lifecycle, () => {
      if (mountedRef.current) resetScanUi();
    });
    // A result preview / correction list belongs to the visit that produced it: leaving
    // the screen discards it, so nothing can be added later from a stale preview.
    const offBlur = typeof navigation?.addListener === 'function'
      ? navigation.addListener('blur', () => {
        if (!mountedRef.current) return;
        releaseWebCamera();
        invalidateProbes();
        diagOutcome('cancelled');
        clearRetry();
        setMatchSheet(null);
        setCandidateSelector({ visible: false, tier: 'mid', candidates: [] });
      })
      : undefined;
    return () => {
      if (typeof offBlur === 'function') offBlur();
      unbind();
      releaseWebCamera(false);
      retryRef.current = null;
      mountedRef.current = false;
      lifecycle.setFocused(false);
    };
  }, [navigation]);

  // CR 717c3fe P2 #2: leaving the app (inactive / background) usually keeps this route
  // focused, so navigation blur never fired. Treat it like leaving the screen: cancel the
  // running scan (its late result is dropped by the job guard, nothing previewed, added
  // or charged) and drop the held retry photo, the preview and the photo-derived text.
  // The system gallery picker backgrounds the app by itself — that is part of the scan,
  // not leaving it. Back in the foreground the scanner is ready for a fresh scan.
  const pickerOpenRef = useRef(false);
  useEffect(() => {
    if (!isWeb || typeof document === 'undefined') return;
    const hidden = () => {
      if (document.visibilityState !== 'hidden' || pickerOpenRef.current) return;
      releaseWebCamera();
      invalidateProbes();
      if (lifecycle.cancel()) resetScanUi();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' || pickerOpenRef.current || !mountedRef.current) return;
      invalidateProbes();
      lifecycle.cancel();
      resetScanUi();
      setCandidateSelector({ visible: false, tier: 'mid', candidates: [] });
      setCapturedPhotoUri(null);
      setRecognizedText('');
      setScanError(null);
      setSearchError(null);
      setSearchResults([]);
    });
    return () => sub.remove();
  }, []);

  // 显式请求相机权限 - 修复 Android/iOS 权限问题（web 版跳過，由 WebCamera 直接處理）
  useEffect(() => {
    if (isWeb) return;
    const requestPermissionExplicitly = async () => {
      if (!permission?.granted) {
        try {
          const { status } = await requestPermission();
          console.log('Camera permission status:', status);
        } catch (error) {
          console.error('Error requesting camera permission:', error);
        }
      }
    };
    requestPermissionExplicitly();
  }, []);

  // 扫描线动画
  useEffect(() => {
    const scanAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(scanLineAnim, {
          toValue: 1,
          duration: 2000,
          useNativeDriver: true,
        }),
        Animated.timing(scanLineAnim, {
          toValue: 0,
          duration: 2000,
          useNativeDriver: true,
        }),
      ])
    );
    scanAnimation.start();
    return () => scanAnimation.stop();
  }, [scanLineAnim]);

  // 边框脉冲动画
  useEffect(() => {
    const pulseAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.02,
          duration: 1000,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1000,
          useNativeDriver: true,
        }),
      ])
    );
    pulseAnimation.start();
    return () => pulseAnimation.stop();
  }, [pulseAnim]);

  // 边框颜色动画
  useEffect(() => {
    const borderAnimation = Animated.loop(
      Animated.sequence([
        Animated.timing(borderAnim, {
          toValue: 1,
          duration: 1500,
          useNativeDriver: false,
        }),
        Animated.timing(borderAnim, {
          toValue: 0,
          duration: 1500,
          useNativeDriver: false,
        }),
      ])
    );
    borderAnimation.start();
    return () => borderAnimation.stop();
  }, [borderAnim]);

  // CameraX binds its ViewPort once per native view. A resized/rotated window
  // needs a fresh binding, not a crop computed against the previous viewport.
  // Retire old frame/probe/still work before the remount (no stale result/charge).
  const previousViewport = useRef({ width: viewport.width, height: viewport.height });
  useEffect(() => {
    const previous = previousViewport.current;
    if (previous.width === viewport.width && previous.height === viewport.height) return;
    previousViewport.current = { width: viewport.width, height: viewport.height };
    scanAreaViewportRef.current = null;
    resetAutoScan();
    if (isWeb || !permission?.granted || !lifecycle.isFocused()) return;
    invalidateProbes();
    if (lifecycle.cancel()) resetScanUi();
    frameGeometryRef.current = null;
    setIsCameraReady(false);
    setCameraError(null);
    setScannerKey(k => k + 1);
  }, [viewport.width, viewport.height]);

  // Browser preview probes are capped at ~8 Hz with a small source pixel crop.
  // Hold the captured image signature across result-sheet/history resets; only
  // actual movement/removal/replacement re-arms, not "not yet stable".
  useEffect(() => {
    if (!isWeb || !autoScanActive || !isCameraReady || isScanning || isProcessingOCR
        || candidateSelector.visible || resultCard.visible || matchSheet || serviceFailure || scanError || showSearch || sessionExpanded) return;
    let mounted = true;
    let lastProbe = 0;
    let lastVisual=0,visualBusy=false,previousVisual:string|null=null;
    let previousVisualSignature:number[]|undefined;
    const loop = () => {
      if (!mounted) return;
      const now=Date.now();
      const video = document.querySelector('video') as HTMLVideoElement | null;
      if (document.visibilityState==='hidden') resetAutoScan();
      if (document.visibilityState!=='hidden' && now-lastProbe>=120 && video && video.readyState >= 2 && video.videoWidth && video.videoHeight && lifecycle.isFocused() && !lifecycle.hasLiveJob()) {
        lastProbe=now;
        const box=video.getBoundingClientRect();
        const view={x:box.left,y:box.top,width:box.width||viewport.width,height:box.height||viewport.height};
        const fallback=defaultScanFrameRect(viewport,scanInsets);
        const frame=webFrameRect(view,{...fallback,x:view.x+fallback.x,y:view.y+fallback.y});
        const source=mapViewportRectToSource(view,{width:video.videoWidth,height:video.videoHeight},frame,{padXRatio:.08,padYRatio:.08});
        const result=analyzeFrameWithStability(video,source);
        webLatestSignature.current=result.signature;
        webLatestSceneSignature.current=result.sceneSignature;
        if (webNeedMotionRef.current) {
          const moved=webVisualHeld.current
            ? !sameStableAppearance(result.sceneSignature,webCapturedSceneSignature.current)
            : result.signature && webCapturedSignature.current
              ? !result.hasCard || !sameStableAppearance(result.signature,webCapturedSignature.current)
              : !result.isStable; // legacy fixture / absent signature, no inferred match
          webMotionCount.current=moved?webMotionCount.current+1:0;
          if(webMotionCount.current>=2){webNeedMotionRef.current=false;webMotionCount.current=0;webVisualHeld.current=false;}
        }
        if(result.hasCard && result.isStable && !webNeedMotionRef.current && (LOCAL_FIRST_SCAN || canScanNow())) {
          if(now-lastScanTimeRef.current>(LOCAL_FIRST_SCAN?700:SCAN_COOLDOWN_MS)) {
            lastScanTimeRef.current=now;
            webNeedMotionRef.current=true;webCapturedSignature.current=result.signature;webMotionCount.current=0;
            webVisualCapture.current=undefined;webVisualHeld.current=false;
            webGeometryCapture.current=result.box&&result.sceneSignature?{box:result.box,scene:result.sceneSignature,source,at:now}:undefined;
            void captureAndRecognize();
          }
        } else if(LOCAL_FIRST_SCAN&&!webNeedMotionRef.current&&result.sceneStable&&!visualBusy&&now-lastVisual>=750
          && now-lastScanTimeRef.current>700){
          // Real artwork evidence is an alternative to the geometric shutter
          // gate, not a relaxed "anything with edges" rule. Two successive
          // locally matched, stable scenes must name the same card.
          lastVisual=now;
          const exact=mapViewportRectToSource(view,{width:video.videoWidth,height:video.videoHeight},frame,{});
          const art=captureArtworkProbe(video,exact);
          if(art){
            visualBusy=true;
            const sig=result.sceneSignature;
            void import('../services/robustArtworkSuggestions').then(({previewArtworkNumber})=>{
              if(!mounted||document.visibilityState==='hidden'||!lifecycle.isFocused()||lifecycle.hasLiveJob()||webNeedMotionRef.current)return;
              const number=previewArtworkNumber(art);
              if(number&&number===previousVisual&&sameStableAppearance(sig,previousVisualSignature)&&sameStableAppearance(sig,webLatestSceneSignature.current)){
                previousVisual=null;previousVisualSignature=undefined;
                lastScanTimeRef.current=Date.now();webNeedMotionRef.current=true;webMotionCount.current=0;
                webCapturedSceneSignature.current=sig;webVisualCapture.current=number;webVisualHeld.current=true;
                webGeometryCapture.current=undefined;
                console.info('[scan] stable local artwork preview triggered capture');
                void captureAndRecognize();
              }else{previousVisual=number;previousVisualSignature=sig;}
            }).catch(()=>{previousVisual=null;}).finally(()=>{visualBusy=false;});
          }
        } else if(!result.sceneStable){previousVisual=null;previousVisualSignature=undefined;}
      }
      autoScanRef.current=requestAnimationFrame(loop);
    };
    autoScanRef.current=requestAnimationFrame(loop);
    return()=>{mounted=false;if(autoScanRef.current)cancelAnimationFrame(autoScanRef.current);};
  }, [isCameraReady,autoScanActive,isScanning,isProcessingOCR,candidateSelector.visible,resultCard.visible,matchSheet,serviceFailure,scanError,showSearch,sessionExpanded,viewport.width,viewport.height,topInset,insets.bottom,insets.left,insets.right]);

  // Native automatic capture (v41, src/services/autoCapture): a silent low-res probe,
  // cropped to the frame and read ON THE DEVICE; only a card number held still in the
  // frame starts the normal scan (one recognition request). Probes never upload and
  // never run while anything is on screen, the app is in the background, the screen
  // is not focused, the photo disclosure is not accepted or the allowance is used up.
  const probeCardNumbers = async (): Promise<ProbeObservation[]> => {
    let shotUri: string | null = null;
    let cropUri: string | null = null;
    try {
      const shot = await cameraRef.current?.takePictureAsync({ quality: PROBE_JPEG_QUALITY, base64: false, shutterSound: false });
      if (!shot?.uri) return [];
      shotUri = shot.uri;
      const [preview, frameRect] = await Promise.all([measureInWindow(cameraBoxRef), measureInWindow(scanFrameRef)]);
      const plan = planNativeCrop(preview, frameRect, shot.width && shot.height ? { width: shot.width, height: shot.height } : null);
      const crop = await cropProbeToFrame(shot, plan);
      if (!crop) return [];
      cropUri = crop.uri;
      // Each readable card number with WHERE the number itself is (its element / line
      // box, normalised to the crop — v42), so the trigger can require it inside the frame
      // and held still (src/services/autoCapture).
      return observationsFromProbeText(await nativeOcrProbe(crop.uri), findCardNumberTokens, crop.width, crop.height);
    } finally {
      // Probe files are this probe's alone: delete them on every path (no accumulation).
      void deleteProbeFiles([shotUri, cropUri]);
    }
  };
  useEffect(() => {
    if (isWeb || !autoScanActive || !permission?.granted) return;
    if (useFrameScanner) return;   // v42: preview frames, not still probes
    if (!isCameraReady || isScanning || isProcessingOCR || autoPaused) return;
    if (candidateSelector.visible || resultCard.visible || matchSheet || serviceFailure || scanError || showSearch || sessionExpanded) return;
    let stopped = false;
    const probeAllowed = () => mountedRef.current && lifecycle.isFocused() && !lifecycle.hasLiveJob()
      && AppState.currentState === 'active' && (LOCAL_FIRST_SCAN || (canScanNow() && hasUploadConsent()));
    const tick = async () => {
      if (stopped || probeBusyRef.current) return;
      if (!probeAllowed()) return;
      probeBusyRef.current = true;
      const epoch = probeEpochRef.current;
      try {
        const observations = await probeCardNumbers();
        // Everything is re-checked AFTER the awaits: the app may have gone to the
        // background (no navigation blur), the screen may have lost focus, a scan may
        // have started — a late reading of a probe from before that never triggers.
        if (stopped || epoch !== probeEpochRef.current || !probeAllowed()) return;
        const decision = autoMachine.onProbe(observations);
        if (autoMachine.state().paused) setAutoPaused(true);
        if (decision === 'trigger') captureAndRecognize();
      } catch {
        // A failed probe is just "nothing readable"; the shutter always works.
      } finally {
        probeBusyRef.current = false;
      }
    };
    const id = setInterval(tick, AUTO_CAPTURE_PROBE_INTERVAL_MS);
    return () => { stopped = true; invalidateProbes(); clearInterval(id); };
  }, [autoScanActive, useFrameScanner, permission?.granted, isCameraReady, isScanning, isProcessingOCR, autoPaused, candidateSelector.visible, resultCard.visible, matchSheet, serviceFailure, scanError, showSearch, sessionExpanded]);

  // v42 Android: preview-frame analysis. The native view analyses frames only while this
  // gate is open, and every frame event is re-checked here (a late event after background,
  // blur, a scan starting or a result appearing is dropped). A card number held still
  // inside the frame starts ONE normal scan — the only still photo the automatic scan takes.
  const frameAnalysisOpen = () => useFrameScanner && !!permission?.granted && isCameraReady && !isScanning && !isProcessingOCR
    && !autoPaused && !candidateSelector.visible && !resultCard.visible && !matchSheet && !serviceFailure && !scanError
    && !showSearch && !sessionExpanded && lifecycle.isFocused() && !lifecycle.hasLiveJob() && AppState.currentState === 'active'
    && (LOCAL_FIRST_SCAN || (canScanNow() && hasUploadConsent()));
  // Evaluated at render: a gate change starts a new session and drops the streak.
  const frameAnalysisSession = () => {
    const open = frameAnalysisOpen();
    if (open !== analysisOpenRef.current) {
      analysisOpenRef.current = open;
      analysisSessionRef.current += 1;
      autoMachine.resetStability();
    }
    return { open, session: analysisSessionRef.current };
  };
  const refreshFrameGeometry = async () => {
    const [preview, frame] = await Promise.all([measureInWindow(cameraBoxRef), measureInWindow(scanFrameRef)]);
    if (preview && frame && mountedRef.current) frameGeometryRef.current = { preview, frame };
  };
  const handleFrameText = (event: FrameTextEvent | undefined) => {
    if (!event || !useFrameScannerRef.current || !frameAnalysisOpen()) return;
    if (event.session !== analysisSessionRef.current) return;   // started in another session
    if (!mountedRef.current || !lifecycle.isFocused() || lifecycle.hasLiveJob() || AppState.currentState !== 'active') return;
    const geometry = frameGeometryRef.current;
    void refreshFrameGeometry();
    if (!geometry) return;
    // The scan frame inside this analysed frame, through the shared CameraX view port.
    const plan = frameCropInFrame(geometry.preview, geometry.frame, event);
    if (!plan.ok) return;
    const { crop } = plan;
    // v44: the card itself, found in the preview pixels — no card number has to be readable
    // first (that is read from the one still). The luminance grid covers the visible frame.
    const observations: ProbeObservation[] = [];
    const grid = event.luma;
    const visible = visibleUprightRect(event);
    if (grid && grid.width > 0 && grid.height > 0 && visible.width > 0 && visible.height > 0) {
      const sx = grid.width / visible.width;
      const sy = grid.height / visible.height;
      const cropGrid = { x: (crop.x - visible.x) * sx, y: (crop.y - visible.y) * sy, width: crop.width * sx, height: crop.height * sy };
      const r = DEFAULT_FRAME_REGION;
      const frameGrid = { x: cropGrid.x + r.x * cropGrid.width, y: cropGrid.y + r.y * cropGrid.height, width: r.width * cropGrid.width, height: r.height * cropGrid.height };
      const region = detectCardRegion(grid, cropGrid, frameGrid);
      if (region.status === 'card' && region.box) observations.push({ token: CARD_REGION_TOKEN, box: region.box });
    }
    const decision = autoMachine.onProbe(observations);
    if (autoMachine.state().paused) setAutoPaused(true);
    if (decision === 'trigger') captureAndRecognize();
  };
  // v43 (user device: automatic scan showed no camera): the frame scanner reports ready only
  // once its preview STREAMS. A start failure, or no streaming preview within a bounded wait
  // while the screen is in front, becomes a short error with 重試 and 改用手動拍照 — never a
  // silent 「相機初始化中」 and never a capture (the timer only surfaces the failure).
  // A failure is terminal for THAT native view (CR c5acd45: also after it was streaming):
  // ownership is retired at once, a running scan is cancelled (0 charge), and a late
  // ready / frame from the same mount can neither clear the error nor take a photo. Only
  // 重試 (a new mount) or the manual camera leave it.
  const frameFailedKeyRef = useRef<number | null>(null);
  const frameReadyKeyRef = useRef<number | null>(null);
  const handleFrameScannerError = (nativeMessage?: string) => {
    if (!mountedRef.current) return;
    if (nativeMessage) console.warn('[scan] frame scanner failed:', nativeMessage);
    const wasStreaming = frameReadyKeyRef.current === scannerKey;
    frameFailedKeyRef.current = scannerKey;
    frameReadyKeyRef.current = null;
    invalidateProbes();
    if (lifecycle.cancel()) resetScanUi();
    setCameraError(t(wasStreaming ? 'scan_camera_stopped' : 'scan_camera_start_failed'));
    setIsCameraReady(false);
  };
  const handleFrameScannerReady = () => {
    if (frameFailedKeyRef.current === scannerKey) return;   // late ready from the failed view
    frameReadyKeyRef.current = scannerKey;
    handleCameraReady();
    void refreshFrameGeometry();
  };
  useEffect(() => {
    if (!useFrameScanner || !permission?.granted || isCameraReady || cameraError) return;
    if (!lifecycle.isFocused() || AppState.currentState !== 'active') return;
    const id = setTimeout(() => {
      if (!mountedRef.current || !lifecycle.isFocused() || AppState.currentState !== 'active') return;
      handleFrameScannerError('no streaming preview');
    }, FRAME_SCANNER_STARTUP_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [useFrameScanner, permission?.granted, isCameraReady, cameraError, scannerKey, gateTick]);
  useEffect(() => {
    if (!FrameScannerView) return;
    // Every app-state / focus change retires frame ownership now, not at the next render.
    const bump = () => { invalidateProbes(); setGateTick((n) => n + 1); };
    const sub = AppState.addEventListener('change', bump);
    const offFocus = typeof navigation?.addListener === 'function' ? navigation.addListener('focus', bump) : undefined;
    const offBlur = typeof navigation?.addListener === 'function' ? navigation.addListener('blur', bump) : undefined;
    return () => { sub.remove(); if (typeof offFocus === 'function') offFocus(); if (typeof offBlur === 'function') offBlur(); };
  }, [navigation]);

  const toggleFlash = () => {
    setFlash(current => !current);
  };

  const handleScanAreaLayout = (event: LayoutChangeEvent) => {
    if (!isWeb) return;
    const target: any = (event.nativeEvent as any).target;
    if (target && typeof target.getBoundingClientRect === 'function') {
      const rect = target.getBoundingClientRect();
      scanAreaViewportRef.current = {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
      return;
    }
    const { x, y, width, height } = event.nativeEvent.layout;
    scanAreaViewportRef.current = { x, y, width, height };
  };

  // Web 版無法使用 expo-ocr-kit，用 Tesseract.js 兜底。
  // Native branch delegates to nativeOcrRecognize (src/services/nativeOcr.ts)
  // so the require-throw / missing-export / recognizeText-throws /
  // recognizeText-rejects failure modes each resolve to '' from ONE tested
  // choke point. DIC-1289 CR called out that inline try/catch shape here
  // was not mutation-sensitive; the extracted module is covered by
  // behavioural tests in scripts/test-scan-screen-fail-safe.mjs that
  // invoke every branch through injected requireImpl mocks.
  const performOcr = async (uri: string): Promise<string> => {
    if (isWeb) {
      const result = await recognizeTextWeb(uri);
      return typeof result?.text === 'string' ? result.text : '';
    }
    return nativeOcrRecognize(uri);
  };

  const captureWebRecognitionImages = async (photoUri: string): Promise<string[]> => {
    const video = document.querySelector('video') as HTMLVideoElement | null;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return [photoUri];
    }

    const makeDataUrl = (
      sourceX: number,
      sourceY: number,
      sourceW: number,
      sourceH: number,
      maxDim: number,
    ) => {
      let w = sourceW;
      let h = sourceH;
      if (w > maxDim || h > maxDim) {
        if (w > h) { h = Math.round((h / w) * maxDim); w = maxDim; }
        else { w = Math.round((w / h) * maxDim); h = maxDim; }
      }
      const c = document.createElement('canvas');
      c.width = Math.round(w);
      c.height = Math.round(h);
      const ctx = c.getContext('2d');
      if (!ctx) return photoUri;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(video, sourceX, sourceY, sourceW, sourceH, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.92);
    };

    const fullImage = makeDataUrl(0, 0, video.videoWidth, video.videoHeight, 2048);
    const videoRect = video.getBoundingClientRect();
    // Same frame geometry as the overlay; the measured rect wins once onLayout ran.
    const fallbackFrame = defaultScanFrameRect({
      width: videoRect.width || viewport.width,
      height: videoRect.height || viewport.height,
    }, scanInsets);
    const overlayRect = webFrameRect(
      { x: videoRect.left, y: videoRect.top, width: videoRect.width || viewport.width, height: videoRect.height || viewport.height },
      { ...fallbackFrame, x: videoRect.left + fallbackFrame.x, y: videoRect.top + fallbackFrame.y },
    );
    const crop = mapViewportRectToSource(
      { x: videoRect.left, y: videoRect.top, width: videoRect.width || viewport.width, height: videoRect.height || viewport.height },
      { width: video.videoWidth, height: video.videoHeight },
      overlayRect,
      CROP_PAD,
    );
    const cropImage = makeDataUrl(crop.x, crop.y, crop.width, crop.height, 1536);
    return [fullImage, cropImage];
  };

  // Single role/quota gate, read from live store state (no stale closures — the
  // auto-scan rAF loop calls this outside the render cycle).
  const canScanNow = (): boolean => {
    // canScanWithRemaining applies effectiveRole (subscriber→free_user in Store
    // MVP, CR DIC-913 #2). Guests share the free users' monthly device allowance.
    return canScanWithRemaining(useAuthStore.getState().role, getRemaining());
  };

  // Only reached when the shared monthly allowance is used up. Guests get the same
  // quota prompt as free users — signing in does not add scans, so no login CTA.
  const promptScanBlocked = () => {
    // Store MVP 不賣訂閱，額度已滿時不露出升級/付費入口（DIC-908）。
    if (FEATURES.premium) {
      Alert.alert(t('scan_quota_title'), t('scan_quota_premium_body'), [
        { text: t('scan_later'), style: 'cancel' },
        { text: t('scan_upgrade'), onPress: () => {} },
      ]);
      return;
    }
    Alert.alert(t('scan_quota_title'), t(LOCAL_FIRST_SCAN ? 'scan_local_quota_body' : 'scan_quota_body'), [
      { text: t('scan_ok'), style: 'cancel' },
    ]);
  };

  // Prominent disclosure before any photo is uploaded (our backend → Google Gemini).
  // Uses the existing Alert (window.confirm on web via showAlert); declining uploads
  // nothing and charges nothing.
  const requestPhotoUploadConsent = () => ensurePhotoUploadConsent({
    acceptedVersion: () => usePhotoUploadConsentStore.getState().acceptedVersion,
    recordAcceptance: (version) => usePhotoUploadConsentStore.getState().accept(version),
    prompt: () => new Promise<boolean>((resolve) => {
      showAlert(t('scan_ai_disclosure_title'), t('scan_ai_disclosure_body'), [
        { text: t('scan_ai_disclosure_decline'), style: 'cancel', onPress: () => resolve(false) },
        { text: t('scan_ai_disclosure_accept'), onPress: () => resolve(true) },
      ]);
    }),
  });
  const hasUploadConsent = () => hasPhotoUploadConsent(usePhotoUploadConsentStore.getState().acceptedVersion);
  // First use of automatic mode: show the same disclosure the shutter shows — no
  // picture is taken here; probing starts only once the user accepted.
  const enableAutoScan = async () => {
    if (LOCAL_FIRST_SCAN || await requestPhotoUploadConsent()) {
      autoMachine.resume();
      setAutoPaused(false);
    }
  };


  // 相機辨識流程本身住在 scanRecognitionFlow，這兩個 adapter 只把 I/O 與 setState 接上，
  // 所以 Node 回歸能執行到與相機完全相同的分支。
  const buildScanFlowIo = (
    recognitionImages?: string[],
    scanInput?: { base64?: string | null; cropBase64?: string | null; signal?: AbortSignal; diagId?: string | null },
  ): ScanFlowIo => {
    const diagId = scanInput?.diagId ?? null;
    const timed = async <T,>(stage: 'request' | 'fallback', run: () => Promise<T>, record?: (v: T) => void): Promise<T> => {
      const t0 = Date.now();
      try {
        const v = await run();
        record?.(v);
        return v;
      } catch (e: any) {
        diagUpdate(diagId, { errors: [e?.name === 'AbortError' ? 'CANCELLED' : e?.name === 'TimeoutError' ? 'TIMEOUT' : stage === 'request' ? 'NETWORK_ERROR' : 'LOCAL_OCR_FAILED'] });
        throw e;
      } finally {
        diagUpdate(diagId, { stagesMs: { [stage]: Date.now() - t0 } });
      }
    };
    const io = buildScanFlowIoRaw(recognitionImages, scanInput);
    return {
      ...io,
      callRecognitionApi: () => timed('request', io.callRecognitionApi, (r) => {
        const failed = isRecognitionInfrastructureFailure(r.status, r.body);
        diagResult(diagId, {
          ...r.body,
          serviceUnavailable: failed,
          ...(failed ? { failure: classifyHttpFailure(r.status, r.body), httpStatus: r.status } : {}),
        });
      }),
      recognizeFromImage: (uri) => timed('request', () => io.recognizeFromImage(uri), (r) => diagResult(diagId, r)),
      ocrText: (uri) => timed('fallback', () => io.ocrText(uri)),
    };
  };

  const buildScanFlowIoRaw = (
    recognitionImages?: string[],
    scanInput?: { base64?: string | null; cropBase64?: string | null; signal?: AbortSignal },
  ): ScanFlowIo => ({
    callRecognitionApi: async () => {
      // Same rules the handler enforces; a frame that would be refused is not sent and
      // the flow takes its local-OCR fallback instead.
      if (!validateRecognitionImages(recognitionImages).ok) throw new Error('IMAGE_REJECTED');
      const controller = new AbortController();
      let timedOut = false;
      const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, RECOGNITION_REQUEST_TIMEOUT_MS);
      const forwardAbort = () => controller.abort();
      scanInput?.signal?.addEventListener('abort', forwardAbort);
      try {
        const resp = await fetch(window.location.origin + '/api/recognize-card', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: recognitionImages?.[0],
            images: recognitionImages,
            storeMvp: STORE_MVP,
          }),
          signal: controller.signal,
        });
        // A non-JSON error page (proxy / platform) still carries a real status.
        return { status: resp.status, body: await resp.json().catch(() => null) };
      } catch (e: any) {
        // Our own deadline is a timeout, not a network failure (recognitionOutcome).
        if (timedOut && !scanInput?.signal?.aborted) throw Object.assign(new Error('recognition timeout'), { name: 'TimeoutError' });
        throw e;
      } finally {
        clearTimeout(timeoutId);
        scanInput?.signal?.removeEventListener('abort', forwardAbort);
      }
    },
    recognizeFromImage: (uri) => recognizeCardFromImage(uri, {
      base64: scanInput?.base64,
      cropBase64: scanInput?.cropBase64,
      signal: scanInput?.signal,
    }),
    ocrText: (uri) => performOcr(uri),
    recognizeFromOcr: (text) => recognizeCardFromOcr(text),
    searchCards: (text, limit) => searchCards(text, limit),
    mapApiCard,
    mapApiCandidates,
  });

  // Every callback of a scan's flow is bound to that scan's job: once the job is
  // retired (screen left, new scan), late results are dropped before they reach state.
  const buildScanFlowUi = (job: ScanJob): ScanFlowUi => guardForJob<ScanFlowUi>(job, {
    setStatus: (label, progress) => {
      setScanningStatus(label);
      if (progress !== undefined) setScanProgress(progress);
    },
    setBusy: (busy) => {
      setIsProcessingOCR(busy);
      setIsScanning(busy);
    },
    setScanError: (message: string) => {
      setScanError(message);
      diagOutcome('failed');
    },
    setSearchError,
    setSearchResults,
    setSuggestions,
    setRecognizedText,
    setCandidateReason,
    // Preserve the server decision; only unresolved choices get a photo-based preview.
    showLowConfidenceCandidates: (candidates) => showPresentation(presentCandidates(candidates)),
    showPresentation,
    onRecognized: handleRecognized,
    onServiceFailure: (kind) => {
      setScanError(null);
      setServiceFailure(kind);
      diagOutcome('failed');
    },
    // Only reached for a backend without a match verdict: preview, not commit.
    onVisionRecognized: (card) => {
      setCapturedPhotoUri(null);
      showPresentation({ kind: 'best', card, evidence: [], alternatives: [] });
    },
  });

  // One local-first round for both shutter and album. No photo leaves the
  // browser/device; an unresolved number offers an explicit cloud action on the
  // SAME held photo. A known number with ambiguous art uses the printing picker.
  const tryLocalRound = async (uri: string, photo: RetryPayload, job: ScanJob, preview?: import('../services/robustArtworkSuggestions').PreviewArtworkGeometry): Promise<boolean> => {
    if (!LOCAL_FIRST_SCAN) {
      await prepareRanking(photo,job);
      return !job.isCurrent();
    }
    roundUsesCloudCredit.current = false;
    setScanningStatus(t('scan_local_recognizing'));
    const {presentation,matches,conflictingOcr}=await raceLocalEvidence(
      (ocrSignal)=>recognizeLocalScan(uri,{
        readNumber: async (image) => isWeb ? (await recognizeCardNumber(image, 'eng', ocrSignal, preview?.bounds)).rawText : performOcr(image),
        resolveNumber: async (number) => resolvePrintingByCardNumber(await loadAllCards(), number),
        matchArtwork: matchLocalArtwork,
      },ocrSignal),
      async()=>{
        const first=await suggestArtworkCandidates(uri,job.signal,preview);
        if(!isWeb||photo.mode!=='web'||job.signal.aborted||first.some(m=>m.recommendedArtUrl))return first;
        const guide=photo.localGuideImage?.();if(!guide)return first;
        // A partial/incorrect detected outline can leave a weak unrelated
        // regional suggestion. Prefer a strictly separated official-art
        // match from the independent same-frame guide view; never choose
        // between two competing exact-art recommendations on score alone.
        const second=await suggestArtworkCandidates(guide,job.signal,{visualNumber:preview?.visualNumber,manualCapture:true});
        if(second.length===1&&second[0].recommendedArtUrl)return second;
        if(!first.length)return second;
        return first;
      },
      job.signal,
    );
    if (!job.isCurrent()) return true;
    // The local ranker previously threw away a confident art recommendation
    // even when the complete sibling gallery identified one distinct image.
    // Show it directly as a suggested-print preview, not a confirmed addition.
    const all = matches.length ? await loadAllCards() : [];
    if (!job.isCurrent()) return true;
    const direct=isWeb&&presentation?.kind!=='best'?previewLocalArtwork(matches,number=>resolvePrintingByCardNumber(all,number),conflictingOcr):null;
    if (!direct && presentation?.kind !== 'best' && (presentation || matches.length)) {
      await prepareRanking(photo,job);
      if (!job.isCurrent()) return true;
    }
    if (direct || presentation) {
      setIsProcessingOCR(false);
      setIsScanning(false);
      setScanningStatus('');
      setScanProgress(0);
      showPresentation(direct ?? presentation!, photo);
      if (!direct && presentation?.kind === 'identity' && photo.rank) retryRef.current = photo;
      return true;
    }
    // Number OCR miss: historical, locally bundled thumbnail signatures can
    // propose choices, but never certify printing identity or auto-add a card.
    const suggestions=collectLocalPrintingCandidates(matches,number=>resolvePrintingByCardNumber(all,number),conflictingOcr);
    setIsProcessingOCR(false);
    setIsScanning(false);
    setScanningStatus('');
    setScanProgress(0);
    showPresentation({ kind: 'none', reason: conflictingOcr?'number_name_conflict':'no_card_number', suggestions, source: 'local_ocr' }, photo);
    // showPresentation clears old retries. Keep only the current in-memory photo.
    retryRef.current = photo;
    return true;
  };

  // OCR 識別功能（支援 web/native，自動降級）
  const captureAndRecognize = async () => {
    // Enforce the same role/quota gate as handleScan. Auto-scan and retry paths
    // funnel through here, so over-quota users (guest or free) can't trigger recognition.
    // Silent by design — auto-scan must not spam alerts; interactive callers
    // prompt via handleScan.
    if (!LOCAL_FIRST_SCAN && !canScanNow()) return;
    if (!LOCAL_FIRST_SCAN && !hasUploadConsent()) return;
    roundUsesCloudCredit.current = !LOCAL_FIRST_SCAN;
    if (isWeb) {
      if (!webCameraRef.current) {
        Alert.alert(t('scan_error_title'), t('scan_camera_not_ready'));
        return;
      }
    } else if (!(useFrameScannerRef.current ? frameScannerRef.current : cameraRef.current)) {
      // The camera that takes this still: the frame scanner in Android automatic mode.
      Alert.alert(t('scan_error_title'), t('scan_camera_not_ready'));
      return;
    }

    if (lifecycle.hasLiveJob()) return;
    const job = lifecycle.begin();
    if (!job) return;
    const { signal } = job;
    // One camera capture at a time: let a running probe finish first (bounded).
    for (let i = 0; i < 40 && probeBusyRef.current; i++) await new Promise((r) => setTimeout(r, 50));
    if (!job.isCurrent()) { lifecycle.end(job); return; }
    const diagId = diagStart('camera');
    let stageT0 = Date.now();

    try {
      setIsProcessingOCR(true);
      setIsScanning(true);
      setScanningStatus(t('scan_taking_photo'));
      setScanProgress(1);
      setScanError(null);
      setCapturedPhotoUri(null);
      clearRetry();

      // 拍攝照片
      let photo;
      let preview: import('../services/robustArtworkSuggestions').PreviewArtworkGeometry|undefined;
      if (isWeb) {
        // Encode one bounded source crop for local-first rather than the full
        // still plus a second live-video full frame and a third crop.
        const video=document.querySelector('video') as HTMLVideoElement|null;
        let crop: {x:number;y:number;width:number;height:number}|undefined;
        let cloudCrop: typeof crop;
        let guideCrop: typeof crop;
        if (LOCAL_FIRST_SCAN && video?.videoWidth && video.videoHeight) {
          const box=video.getBoundingClientRect();
          const view={x:box.left,y:box.top,width:box.width||viewport.width,height:box.height||viewport.height};
          const fallback=defaultScanFrameRect(viewport,scanInsets);
          const frame=webFrameRect(view,{...fallback,x:view.x+fallback.x,y:view.y+fallback.y});
          crop=mapViewportRectToSource(view,{width:video.videoWidth,height:video.videoHeight},frame,{});
          guideCrop=crop;
          cloudCrop=mapViewportRectToSource(view,{width:video.videoWidth,height:video.videoHeight},frame,CROP_PAD);
          const probe=mapViewportRectToSource(view,{width:video.videoWidth,height:video.videoHeight},frame,{padXRatio:.08,padYRatio:.08});
          const detected=analyzeFrame(video,probe);
          const visualNumber=webVisualCapture.current;webVisualCapture.current=undefined;
          const recent=webGeometryCapture.current;webGeometryCapture.current=undefined;
          // Auto exposure can obscure an edge between the stable trigger and
          // the still. Reuse only the just-validated outline from the SAME
          // source rectangle and matching scene (never on viewport change).
          const recentBox=recent&&Date.now()-recent.at<=500&&sameStableAppearance(detected.sceneSignature,recent.scene)&&
            (['x','y','width','height'] as const).every(k=>Math.abs(recent.source[k]-probe[k])<1)?recent.box:undefined;
          const validatedBox=detected.hasCard&&detected.box?detected.box:recentBox;
          const visualConsistent=visualNumber&&sameStableAppearance(detected.sceneSignature,webCapturedSceneSignature.current);
          webCapturedSignature.current=detected.signature??webCapturedSignature.current;
          webVisualHeld.current=!!visualConsistent||!detected.hasCard;
          webCapturedSceneSignature.current=detected.sceneSignature;
          if(validatedBox){
            const recovered=recoverPaddedCardCrop(probe,crop,validatedBox);
            if(recovered)crop=recovered;
            preview={hasCard:true,bounds:previewCardBounds(probe,crop,validatedBox),...(recovered?{recovered:true as const}:{})};
          }
          if(visualConsistent)preview={...preview,visualNumber};
          if(!autoScanActive)preview={...preview,manualCapture:true};
          webMotionCount.current=0;
        }
        // Let status update before JPEG encoding on the browser main thread.
        if(LOCAL_FIRST_SCAN) await new Promise<void>(resolve=>setTimeout(resolve,0));
        if(!job.isCurrent()) return;
        photo = await webCameraRef.current?.takePictureAsync({
          quality: 0.88, crop, maxDimension:LOCAL_FIRST_SCAN?1536:2048, cloudCrop, guideCrop,
        });
      } else {
        // The bytes come from the capture itself: the uri is a device-local path and is
        // never what gets uploaded (recognitionImagePolicy refuses it).
        photo = await nativeStillCamera()?.takePictureAsync({
          quality: 0.7,
          base64: true,
        });
      }

      if (!photo?.uri) {
        throw new Error(t('scan_capture_failed'));
      }

      // 儲存照片 uri 用於預覽
      setCapturedPhotoUri(photo.uri);
      diagUpdate(diagId, { stagesMs: { capture: Date.now() - stageT0 } });
      stageT0 = Date.now();

      if (isWeb) {
        setScanningStatus(t('scan_processing_image'));
        setScanProgress(2);
        const recognitionImages = LOCAL_FIRST_SCAN ? [photo.uri] : await captureWebRecognitionImages(photo.uri);
        diagUpdate(diagId, { stagesMs: { prepare: Date.now() - stageT0 } });
        if (!job.isCurrent()) return;
        const payload: RetryPayload = { mode: 'web', uri: photo.uri, images: recognitionImages, cloudImages: (photo as import('../services/webScanSnapshot').WebSnapshot).cloudImages, localGuideImage:(photo as import('../services/webScanSnapshot').WebSnapshot).localGuideImage };
        if (await tryLocalRound(recognitionImages[1] || photo.uri, payload, job, preview)) return;
        retryRef.current = payload;
        await runWebCameraScan(photo.uri, buildScanFlowIo(recognitionImages, { signal, diagId }), buildScanFlowUi(job));
      } else {
        setScanningStatus(t('scan_processing_image'));
        const shot = photo as { uri: string; width?: number; height?: number; base64?: string };
        const [preview, frameRect] = await Promise.all([measureInWindow(cameraBoxRef), measureInWindow(scanFrameRef)]);
        const plan = planNativeCrop(preview, frameRect, shot.width && shot.height ? { width: shot.width, height: shot.height } : null);
        const images = await prepareNativeScanImages(shot, plan);
        diagUpdate(diagId, {
          stagesMs: { prepare: Date.now() - stageT0 },
          errors: images.cropSkipped ? [`CROP_${images.cropSkipped.toUpperCase()}`] : [],
        });
        if (!job.isCurrent()) return;
        const payload: RetryPayload = { mode: 'native', ocrUri: images.cropUri || shot.uri, base64: images.base64, cropBase64: images.cropBase64 };
        if (await tryLocalRound(payload.ocrUri, payload, job)) return;
        retryRef.current = payload;
        await runNativeCameraScan(
          // Local OCR fallback reads the frame crop when there is one.
          images.cropUri || shot.uri,
          buildScanFlowIo(undefined, { base64: images.base64, cropBase64: images.cropBase64, signal, diagId }),
          buildScanFlowUi(job),
        );
      }
    } catch (error) {
      if (!job.isCurrent()) return;
      console.error(`OCR Error: ${(error as any)?.name || 'Error'}`);
      diagUpdate(diagId, { errors: ['SCAN_FAILED'] });
      diagOutcome('failed');
      setIsProcessingOCR(false);
      setIsScanning(false);
      setScanningStatus('');
      setScanProgress(0);

      setScanError(t('scan_failed_retry_manual'));
    } finally {
      lifecycle.end(job);
      // Reset auto-scan stability buffer on every exit (success or failure) so the
      // same still frame can't immediately re-trigger a scan. Combined with the
      // store-level dedup, this keeps a single card from being recorded twice.
      resetAutoScan();
    }
  };

  // 從相冊選擇圖片進行識別
  const pickFromGallery = async () => {
    if (!LOCAL_FIRST_SCAN && !canScanNow()) {
      promptScanBlocked();
      return;
    }
    if (!LOCAL_FIRST_SCAN && !(await requestPhotoUploadConsent())) return;
    if (lifecycle.hasLiveJob()) return;
    roundUsesCloudCredit.current = !LOCAL_FIRST_SCAN;
    const job = lifecycle.begin();
    if (!job) return;
    const { signal } = job;
    try {
      pickerOpenRef.current = true;
      let result: ImagePicker.ImagePickerResult;
      try {
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          quality: 0.7,
          // Native uploads these bytes; on web the picker already yields a data URL.
          base64: !isWeb,
        });
      } finally {
        pickerOpenRef.current = false;
      }
      if (!job.isCurrent()) return;

      if (!result.canceled && result.assets[0]?.uri) {
        // Back in the foreground first, and still the same live scan — a close, back,
        // blur or unmount meanwhile cancelled the job and the picked photo is dropped.
        if (!(await waitForForeground(signal)) || !job.isCurrent()) return;
        clearRetry();
        const payload = { mode: 'gallery' as const, uri: result.assets[0].uri, base64: result.assets[0].base64 };
        if (LOCAL_FIRST_SCAN) {
          setIsProcessingOCR(true);
          setIsScanning(true);
          setCapturedPhotoUri(payload.uri);
          diagStart('gallery');
          if (await tryLocalRound(payload.uri, payload, job)) return;
        }
        await recognizeGalleryPhoto(payload, job, signal);
      }
    } catch (error: any) {
      if (!job.isCurrent()) return;
      const code = typeof error?.code === 'string' && /^ERR_[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'UNKNOWN';
      console.error(`Gallery OCR Error: ${error?.name || 'Error'} (${code})`);
      setIsProcessingOCR(false);
      setIsScanning(false);
      setScanError(t('scan_image_failed'));
    } finally {
      lifecycle.end(job);
    }
  };

  // One gallery photo through recognition. Also the manual retry of a gallery photo
  // whose recognition hit a service failure (same bytes, still in memory).
  const recognizeGalleryPhoto = async (photo: Extract<RetryPayload, { mode: 'gallery' }>, job: ScanJob, signal: AbortSignal) => {
    const { uri } = photo;
    const recognizeOptions = { base64: photo.base64, signal };
    setIsProcessingOCR(true);
    setIsScanning(true);

    setScanError(null);
    setCapturedPhotoUri(uri);

    const galleryDiagId = diagStart('gallery');
    const galleryT0 = Date.now();
    await prepareRanking(photo,job);
    if (!job.isCurrent()) return;
    retryRef.current = photo;
    const galleryVisionResult = await recognizeCardFromImage(uri, recognizeOptions);
    diagUpdate(galleryDiagId, { stagesMs: { request: Date.now() - galleryT0 } });
    diagResult(galleryDiagId, galleryVisionResult);
    if (!job.isCurrent()) return;
    if (galleryVisionResult.cancelled) return;
    if (galleryVisionResult.serviceUnavailable) retryRef.current = photo;
    const galleryPresentation = presentMatch(galleryVisionResult);
    if (galleryPresentation) {
      setIsProcessingOCR(false);
      setIsScanning(false);
      if (galleryVisionResult.raw) setRecognizedText(galleryVisionResult.raw);
      showPresentation(galleryPresentation);
      return;
    }
    if (galleryVisionResult.success && galleryVisionResult.card) {
      setIsProcessingOCR(false);
      setIsScanning(false);
      // Route through handleRecognized rather than committing here. This
      // branch used to call commitCard directly, ahead of its own
      // lowConfidence check below, so an unresolved printing was auto-added
      // before anything could offer the picker (DIC-1325). handleRecognized
      // is the single place that decides commit-vs-confirm, and it already
      // clears the search/suggestion state this block used to reset by hand.
      handleRecognized(
        galleryVisionResult.card,
        galleryVisionResult.confidence ?? 0.9,
        galleryVisionResult.candidates,
        isAmbiguousPrinting(galleryVisionResult),
      );
      return;
    }
    if (galleryVisionResult.lowConfidence || galleryVisionResult.suggestions?.length) {
      setIsProcessingOCR(false);
      setIsScanning(false);
      // Route through handleRecognized so the exact-printing picker opens
      // and commitCard stays at zero until the user picks — same decision
      // point the success branch above uses (DIC-1325 / DIC-1339). The
      // typed candidates carry their own compound printing ids so
      // whichever the user picks resolves to an exact printing at commit.
      const typedCandidates = galleryVisionResult.candidates;
      if (typedCandidates && typedCandidates.length > 0) {
        const first = typedCandidates[0];
        handleRecognized(
          first.card,
          galleryVisionResult.confidence ?? first.confidence ?? 0,
          typedCandidates,
          isAmbiguousPrinting(galleryVisionResult),
        );
        return;
      }
      // The API always populates candidates alongside `lowConfidence`, so
      // this fallback only fires for legacy shapes (local-OCR suggestions
      // without a typed candidate list). Still no commit — surface the
      // suggestions in the search panel for manual selection.
      // No typed candidates (legacy local-OCR shape): an explicit no-match, the
      // suggestions are only offered as a correction. No score/percentage shown.
      if (galleryVisionResult.raw) setRecognizedText(galleryVisionResult.raw);
      showPresentation({
        kind: 'none',
        reason: 'low_evidence',
        suggestions: (galleryVisionResult.suggestions || []).map((card) => ({ card, confidence: 0 })),
      });
      return;
    }

    // When the recognition backend could not answer, the local OCR passes below are
    // only a best-effort fallback: a miss says nothing about the photo, so it ends in the
    // service-failure state with a manual retry — never 「找不到匹配的卡牌」 (v39 report).
    const serviceFailed = !!galleryVisionResult.serviceUnavailable;
    const failGallery = () => {
      setServiceFailure(galleryVisionResult.failure ?? 'unavailable');
      diagOutcome('failed');
    };

    // recognizeCardFromImage above already ran the card-number OCR pass on web; v37
    // called it a second time here, re-uploading the same photo.
    if (isWeb) {
      setIsProcessingOCR(false);
      setIsScanning(false);
    }
    // Fallback 到全圖 OCR
    let trimmedText: string;
    try {
      trimmedText = isWeb ? (await recognizeTextWeb(uri)).text.trim() : (await performOcr(uri)).trim();
    } catch (e) {
      // CR 717c3fe P2 #1: after a service failure a throwing OCR keeps the typed failure
      // and the retry of this photo instead of a generic image error.
      if (!serviceFailed) throw e;
      trimmedText = '';
    }
    if (!job.isCurrent()) return;
    setRecognizedText(trimmedText);
    setIsProcessingOCR(false);
    setIsScanning(false);

    if (trimmedText.length > 0) {
      let fallbackResult: Awaited<ReturnType<typeof recognizeCardFromOcr>>;
      try {
        fallbackResult = await recognizeCardFromOcr(trimmedText);
      } catch (e) {
        if (!serviceFailed) throw e;
        if (job.isCurrent()) failGallery();
        return;
      }
      if (!job.isCurrent()) return;
      if (fallbackResult.success && fallbackResult.card) {
        handleRecognized(fallbackResult.card, fallbackResult.confidence ?? 0.85, fallbackResult.candidates, isAmbiguousPrinting(fallbackResult));
        return;
      }
      if (serviceFailed) { failGallery(); return; }
      setSearchError(localizedError(fallbackResult.error, 'scan_no_match'));
      const searchResult = await searchCards(trimmedText, 10);
      if (!job.isCurrent()) return;
      setSearchResults(searchResult);
    } else if (serviceFailed) {
      failGallery();
    } else {
      setScanError(t('scan_no_text_guidance'));
    }
  };

  // Manual retry after a service failure: the same photo, never a new capture. One live
  // scan job at a time, so a double tap sends one request; nothing is charged here.
  const retryRecognition = async () => {
    const photo = retryRef.current;
    if (!photo || lifecycle.hasLiveJob()) return;
    if (!canScanNow()) {
      promptScanBlocked();
      return;
    }
    if (!hasUploadConsent() && !(await requestPhotoUploadConsent())) return;
    if (lifecycle.hasLiveJob() || !lifecycle.isFocused() || retryRef.current !== photo) return;
    if (!canScanNow()) { promptScanBlocked(); return; }
    const job = lifecycle.begin();
    if (!job) return;
    roundUsesCloudCredit.current = true;
    setMatchSheet(null);
    const { signal } = job;
    setServiceFailure(null);
    setScanError(null);
    try {
      if (photo.mode === 'gallery') {
        await recognizeGalleryPhoto(photo, job, signal);
        return;
      }
      const diagId = diagStart('camera');
      setIsProcessingOCR(true);
      setIsScanning(true);
      setScanningStatus(t('scan_processing_image'));
      await prepareRanking(photo,job);
      if (!job.isCurrent()) return;
      if (photo.mode === 'web') {
        await runWebCameraScan(photo.uri, buildScanFlowIo(photo.cloudImages?.() ?? photo.images, { signal, diagId }), buildScanFlowUi(job));
      } else {
        await runNativeCameraScan(
          photo.ocrUri,
          buildScanFlowIo(undefined, { base64: photo.base64, cropBase64: photo.cropBase64, signal, diagId }),
          buildScanFlowUi(job),
        );
      }
    } catch (error: any) {
      if (!job.isCurrent()) return;
      console.error(`Retry Error: ${error?.name || 'Error'}`);
      diagOutcome('failed');
      setIsProcessingOCR(false);
      setIsScanning(false);
      setScanningStatus('');
      setScanProgress(0);
      setScanError(t('scan_failed_retry_manual'));
    } finally {
      lifecycle.end(job);
    }
  };

  const handleScan = async () => {
    if (isScanning || isProcessingOCR || lifecycle.hasLiveJob()) return;
    // A manual round: automatic capture waits until the frame is empty again, and an
    // idle pause ends (the user is here).
    autoMachine.roundStarted(null);
    setAutoPaused(false);
    webNeedMotionRef.current = true;
    webCapturedSignature.current=webLatestSignature.current; webMotionCount.current=0;
    if (!LOCAL_FIRST_SCAN && !canScanNow()) {
      promptScanBlocked();
      return;
    }
    if (!LOCAL_FIRST_SCAN && !(await requestPhotoUploadConsent())) return;
    captureAndRecognize();
  };

  // 當權限被授予時，設置標記並等待相機準備
  useEffect(() => {
    if (permission?.granted && !permissionJustGranted) {
      setPermissionJustGranted(true);
      setIsCameraReady(false);
      setCameraError(null);
    }
  }, [permission?.granted]);

  // 相機準備好的回調
  const handleCameraReady = () => {
    setIsCameraReady(true);
    setCameraError(null);
    if (!isWeb && !nativePictureSize) {
      // Best effort: an unknown list keeps the device default, and the payload is
      // size-checked after capture either way.
      cameraRef.current?.getAvailablePictureSizesAsync?.()
        .then((sizes) => {
          const chosen = chooseRecognitionPictureSize(sizes);
          if (chosen && mountedRef.current) setNativePictureSize(chosen);
        })
        .catch(() => {});
    }
  };

  // 相機載入錯誤的回調
  const handleMountError = (error: { message?: string }) => {
    const errorMessage = preferredLanguage === 'ja'
      ? t('scan_camera_load_failed')
      : (error?.message || t('scan_camera_load_failed'));
    setCameraError(errorMessage);
    setIsCameraReady(false);
  };

  // Explicit camera retry on Android/iOS: a FRESH native camera view (new key → new bind),
  // for the automatic frame scanner and the manual camera alike. Clearing the error alone
  // keeps the failed view (black, and a failed mount never re-arms the startup wait).
  // Only on the user's tap — never automatically.
  const retryNativeCamera = () => {
    invalidateProbes();
    setCameraError(null);
    setIsCameraReady(false);
    frameGeometryRef.current = null;
    setScannerKey((k) => k + 1);
  };

  const handleRetry = () => {
    setCameraError(null);
    if (isWeb && webCameraRef.current) {
      webCameraRef.current.retry();
    } else {
      setIsCameraReady(false);
    }
  };
  
  // 演示識別功能
  const demoRecognition = async () => {
    const demoNames = ['博衣こより', '雪花ラミィ', 'ラプラス・ダークネス', '大空スバル'];
    const randomName = demoNames[Math.floor(Math.random() * demoNames.length)];
    
    const result = await recognizeCard(randomName);
    if (result.success && result.card) {
      setSearchResults([]);
      setSearchError(null);
      setRecognizedCard(result.card);
      setSuggestions(result.suggestions || []);
    } else {
      setSearchError(localizedError(result.error, 'scan_recognition_failed'));
    }
  };
  
  // 執行搜尋
  const handleSearch = async () => {
    if (!searchQuery.trim()) {
      Alert.alert(t('scan_input_required'));
      return;
    }
    
    const result = await recognizeCard(searchQuery);
    if (result.success && result.card) {
      setSearchResults([]);
      setSearchError(null);
      setRecognizedCard(result.card);
      setSuggestions(result.suggestions || []);
      setShowSearch(false);
      setSearchQuery('');
    } else {
      setSearchError(localizedError(result.error, 'scan_no_match'));
      // 顯示搜尋結果作為建議
      const searchResult = await searchCards(searchQuery, 5);
      setSearchResults(searchResult);
    }
  };
  
  // 選擇建議的卡牌（使用者已確認 → 加入，帶重複防護）
  const handleSelectSuggestion = (card: CardInfo) => {
    // Route through the single record choke point: selecting a search/OCR
    // suggestion records a card into the scan session.
    setSuggestions([]);
    setSearchResults([]);
    if (commitCard(card)) {
      setRecognizedCard(card);
      setResultCard({ visible: true, card, confidence: 1 });
    }
  };
  
  // 清除結果
  const clearResult = () => {
    setRecognizedCard(null);
    setSuggestions([]);
    setSearchError(null);
    setScanComplete(false);
  };

  // DIC-1286 CR fix: use RN's cross-platform Linking.openSettings() so the
  // "打開設定 / 設定を開く" button really opens the app settings screen on
  // Android too (Linking.openURL('app-settings:') is an iOS-only URL
  // scheme, and did nothing on Android — leaving users with
  // canAskAgain === false unable to recover). Wrapped in try/catch so a
  // rare native throw from a broken Linking module never bubbles out of
  // an event handler. Non-Android/iOS platforms (web) still fall through
  // via the iOS scheme for backwards compatibility.
  const openSettings = () => {
    try {
      if (Platform.OS === 'ios' || Platform.OS === 'android') {
        const maybe = Linking.openSettings();
        if (maybe && typeof (maybe as Promise<void>).catch === 'function') {
          (maybe as Promise<void>).catch((err) => {
            console.warn('[ScanScreen] Linking.openSettings rejected', err);
          });
        }
        return;
      }
      Linking.openURL('app-settings:');
    } catch (err) {
      console.warn('[ScanScreen] openSettings failed', err);
    }
  };

  // Pen `x7iIL` Close — dismisses the scan flow back to Home. Nested form
  // so it resolves regardless of which navigator owns the current screen.
  const handleSheetRetake = () => { diagOutcome('discarded'); clearRetry(); setMatchSheet(null); };
  // No-match 重試 (v41): end the failed round the same way, then start a new capture
  // through the normal shutter path (its live-job / quota / consent guards apply).
  const handleNoMatchRetry = () => { handleSheetRetake(); void handleScan(); };

  const handleClose = () => {
    // Cancel first: the drawer keeps this screen mounted, so the running scan must be
    // retired before navigating (the blur that follows is then a no-op).
    if (lifecycle.cancel()) resetScanUi();
    invalidateProbes();
    clearRetry();
    releaseWebCamera();
    navigation.navigate('MainDrawer', { screen: 'Home' });
  };

  // Android hardware back (v39 user report 2026-10-16): close what is on top first —
  // the correction list, the result preview (nothing added), the service-failure panel —
  // and otherwise leave exactly like ✕ (cancel the running scan, drop any held photo).
  // The drawer keeps this screen mounted, so an unfocused Scan never handles back.
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (!lifecycle.isFocused()) return false;
    if (candidateSelector.visible) { closeCandidateSelector(); return true; }
    if (matchSheet) { handleSheetRetake(); return true; }
    if (serviceFailure) { clearRetry(); return true; }
    handleClose();
    return true;
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => backRef.current());
    return () => sub.remove();
  }, []);

  // === Web 版：不用 expo-camera 權限，直接讓 WebCamera 處理 getUserMedia ===
  if (isWeb && !webCameraStarted) {
    return (
      <View style={styles.container}>
        {/* Pen App/04 top action row — present on the pre-camera state too */}
        <ScanTopBar onClose={handleClose} flashDisabled />
        <View style={styles.permissionContainer}>
          <Text style={styles.permissionIcon}>📷</Text>
          <Text style={styles.permissionTitle}>{t('scan_permission_title')}</Text>
          <Text style={styles.permissionText}>{t('scan_permission_web_body')}</Text>
          <TouchableOpacity 
            style={styles.permissionButton}
            testID="scan-permission-allow"
            onPress={async () => {
              // iOS Safari 的 getUserMedia 必須在點擊事件手勢鏈中直接呼叫
              // 先等 stream 拿到再 mount WebCamera，避免 timing 競爭
              const request = ++webCameraRequestRef.current;
              try {
                const stream = await navigator.mediaDevices.getUserMedia({
                  video: { facingMode: 'environment' },
                  audio: false,
                });
                if (request !== webCameraRequestRef.current || !mountedRef.current || !lifecycle.isFocused()) {
                  stream.getTracks().forEach(track => track.stop());
                  return;
                }
                webStreamRef.current?.getTracks().forEach(track => track.stop());
                webStreamRef.current = stream;
                setWebCameraStarted(true);
              } catch (e: any) {
                if (request !== webCameraRequestRef.current || !mountedRef.current || !lifecycle.isFocused()) return;
                setCameraError(preferredLanguage === 'ja' ? t('scan_camera_open_failed') : (e?.message || t('scan_camera_open_failed')));
                setIsCameraReady(false);
              }
            }}
            activeOpacity={0.7}
          >
            <Text style={styles.permissionButtonText}>{t('scan_permission_allow')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.settingsButton}
            onPress={openSettings}
            activeOpacity={0.7}
          >
            <Text style={styles.settingsButtonText}>{t('scan_open_settings')}</Text>
          </TouchableOpacity>
          {/* 相機權限卡住或裝置無鏡頭時的 fallback：改用相簿上傳 */}
          <TouchableOpacity
            style={styles.settingsButton}
            onPress={() => {
              setWebGalleryMode(true);
              setWebCameraStarted(true);
              pickFromGallery();
            }}
            activeOpacity={0.7}
          >
            <Text style={styles.settingsButtonText}>{t('scan_use_gallery')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // === Native 版：用 expo-camera 權限系統 ===
  if (!isWeb) {
    // DIC-1409 CR fix: both native pre-camera states render through the
    // exported ScanNativePermissionGate (Pen top bar + v2 chrome) so the
    // exact shipped surface is directly regression-testable.
    if (!permission || !permission.granted) {
      return (
        <ScanNativePermissionGate
          permission={permission}
          onClose={handleClose}
          onRequestPermission={requestPermission}
          openSettingsImpl={openSettings}
          refreshPermission={getCameraPermissions}
          onPickGallery={pickFromGallery}
        />
      );
    }
  }

  return (
    <View style={styles.container}>
      {/* Quota now rides the Pen top bar: inside ScanOverlay when the
          camera is up, and on the gallery surface's own top bar below. */}
      {/* 初始化中遮罩 — 相機在下面照常 mount，讓 getUserMedia 有機會啟動。WEB ONLY (v43 native
          FAIL 2026-10-18): on Android/iOS this full-screen layer sat ABOVE the camera and its
          ScanOverlay, hiding the real recovery panel (重試 that remounts + 改用手動拍照) behind
          a retry that never rebound the camera. Native cameras show ScanOverlay's own layer. */}
      {isWeb && !isCameraReady && !webGalleryMode && (
        <View style={[styles.loadingOverlay, belowTopBar]}>
          <View style={styles.loadingContainer}>
            <Text style={styles.loadingText}>{t('scan_camera_initializing')}</Text>
            {cameraError && (
              <View style={resultStyles.errorContainer}>
                <Text style={resultStyles.errorText}>❌ {cameraError}</Text>
                <TouchableOpacity 
                  style={resultStyles.retryButton}
                  onPress={() => {
                    setCameraError(null);
                    if (isWeb && webCameraRef.current) {
                      webCameraRef.current.retry();
                    } else {
                      setIsCameraReady(false);
                    }
                  }}
                >
                  <Text style={resultStyles.retryText}>{t('common_retry')}</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>
      )}
      {/* 相机预览 — 一定會 mount，不會被初始化中判斷擋住 */}
{isWeb && webGalleryMode ? (
        <View style={styles.camera}>
        <ScanTopBar onClose={handleClose} flashDisabled />
        <View style={[styles.camera, styles.galleryModeContainer]}>
          <Text style={styles.galleryModeIcon}>🖼️</Text>
          <Text style={styles.galleryModeTitle}>{t('scan_gallery_title')}</Text>
          <Text style={styles.galleryModeText}>{t('scan_gallery_body')}</Text>
          <TouchableOpacity
            style={styles.permissionButton}
            onPress={pickFromGallery}
            activeOpacity={0.7}
          >
            <Text style={styles.permissionButtonText}>{t('scan_choose_photo')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.settingsButton}
            onPress={() => {
              setWebGalleryMode(false);
              setWebCameraStarted(false);
            }}
            activeOpacity={0.7}
          >
            <Text style={styles.settingsButtonText}>{t('scan_back_to_camera')}</Text>
          </TouchableOpacity>
        </View>
        </View>
      ) : isWeb ? (
        <WebCamera
          ref={webCameraRef}
          style={styles.camera}
          facing={facing}
          initialStream={webStreamRef.current}
          onCameraReady={handleCameraReady}
          onMountError={handleMountError}
        >
          <ScanOverlay
            scanLineAnim={scanLineAnim}
            pulseAnim={pulseAnim}
            borderAnim={borderAnim}
            isScanning={isScanning}
            flash={flash}
            autoScanActive={autoScanActive}
            autoScanSupported={isWeb}
            onToggleAutoScan={setAutoScan}
            autoScanNeedsConsent={autoScanNeedsConsent}
            onEnableAutoScan={enableAutoScan}
            onOpenSession={openScanSession}
            isCameraReady={isCameraReady}
            cameraError={cameraError}
            onFlash={toggleFlash}
            onScan={handleScan}
            onGallery={pickFromGallery}
            onClose={handleClose}
            onScanAreaLayout={handleScanAreaLayout}
            scanAreaRef={scanFrameRef}
            onRetry={() => {
              setCameraError(null);
              if (webCameraRef.current) webCameraRef.current.retry();
              else setIsCameraReady(false);
            }}
          />
        </WebCamera>
      ) : (
        useFrameScanner ? (
        <View ref={cameraBoxRef} style={styles.camera} collapsable={false} testID="scan-camera-box">
          {/* v42 Android automatic mode: continuous preview, frames read on the device. */}
          <FrameScannerView
            ref={frameScannerRef}
            style={StyleSheet.absoluteFill}
            key={`frame-scanner-${scannerKey}`}
            active={frameAnalysisSession().open}
            session={frameAnalysisSession().session}
            torch={flash}
            analysisIntervalMs={FRAME_ANALYSIS_INTERVAL_MS}
            onCameraReady={handleFrameScannerReady}
            onMountError={(e: any) => handleFrameScannerError(e?.nativeEvent?.message)}
            onFrameText={(e: any) => handleFrameText(e?.nativeEvent)}
            testID="scan-frame-scanner"
          />
          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            <ScanOverlay
              scanLineAnim={scanLineAnim}
              pulseAnim={pulseAnim}
              borderAnim={borderAnim}
              isScanning={isScanning}
              flash={flash}
              autoScanActive={autoScanActive}
              autoScanSupported={nativeAutoAvailable}
              onToggleAutoScan={setAutoScan}
              autoScanNeedsConsent={autoScanNeedsConsent}
              onEnableAutoScan={enableAutoScan}
              autoScanPaused={autoPaused}
              // Native crop (CR 2026-10-15 P2_1): the frame is measured in window coords at
              // capture; without this ref every native capture fell back to the full photo.
              scanAreaRef={scanFrameRef}
              onOpenSession={openScanSession}
              isCameraReady={isCameraReady}
              cameraError={cameraError}
              onFlash={toggleFlash}
              onScan={handleScan}
              onGallery={pickFromGallery}
              onClose={handleClose}
              onRetry={retryNativeCamera}
              onManualCamera={() => { setCameraError(null); setAutoScan(false); }}
            />
          </View>
        </View>
        ) : (
        <View ref={cameraBoxRef} style={styles.camera} collapsable={false} testID="scan-camera-box">
        <CameraView
          key={`camera-${scannerKey}`}
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing={facing}
          // v42 (Android 41 "一直閃"): expo-camera paints the whole view white on every
          // capture unless animateShutter is false — with a silent probe every ~1.3 s that
          // was a constant flashing. No capture ever animates the shutter now.
          animateShutter={false}
          // In automatic mode the light is a continuous torch, never a per-capture flash,
          // so the silent probes cannot strobe the LED. Manual mode keeps the flash.
          flash={flash && !autoScanActive ? 'on' : 'off'}
          enableTorch={flash && autoScanActive}
          pictureSize={nativePictureSize}
          onCameraReady={handleCameraReady}
          onMountError={handleMountError}
        />
        {/* Expo CameraView does not support children. Keep touchable overlays in a
            sibling layer, as on the native frame scanner path. */}
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          <ScanOverlay
            scanLineAnim={scanLineAnim}
            pulseAnim={pulseAnim}
            borderAnim={borderAnim}
            isScanning={isScanning}
            flash={flash}
            autoScanActive={autoScanActive}
            autoScanSupported={nativeAutoAvailable}
            autoScanUnavailable={autoScanUnavailableOnAndroid}
            onToggleAutoScan={setAutoScan}
            autoScanNeedsConsent={autoScanNeedsConsent}
            onEnableAutoScan={enableAutoScan}
            autoScanPaused={autoPaused}
            // Native crop (CR 2026-10-15 P2_1): the frame is measured in window coords at
            // capture; without this ref every native capture fell back to the full photo.
            scanAreaRef={scanFrameRef}
            onOpenSession={openScanSession}
            isCameraReady={isCameraReady}
            cameraError={cameraError}
            onFlash={toggleFlash}
            onScan={handleScan}
            onGallery={pickFromGallery}
            onClose={handleClose}
            onRetry={retryNativeCamera}
          />
        </View>
        </View>
        )
      )}
      
      {/* Floating result card */}
      <ScanResultCard
        card={resultCard.card!}
        visible={resultCard.visible && !sessionExpanded}
        confidence={resultCard.confidence}
        preferredCurrency={preferredCurrency}
        preferredLanguage={preferredLanguage}
        top={belowTopBar.top + 4}
        onDismiss={() => { setResultCard({ visible: false, card: null, confidence: 0 }); }}
      />

      {/* 掃描結果（Pen B/C/D）：預設顯示最佳結果預覽，更正為次要動作 */}
      <ScanMatchSheet
        presentation={matchSheet}
        preferredCurrency={preferredCurrency}
        preferredLanguage={preferredLanguage}
        onAdd={handleSheetAdd}
        onCorrect={handleSheetCorrect}
        onPickPrinting={handleSheetCorrect}
        onManualSearch={() => { clearRetry(); setMatchSheet(null); setShowSearch(true); }}
        onRetake={handleSheetRetake}
        onRetry={handleNoMatchRetry}
        onCloudFallback={LOCAL_FIRST_SCAN && (matchSheet?.kind === 'none' || (matchSheet?.kind === 'best' && matchSheet.rankedPreview)) && !!retryRef.current ? retryRecognition : undefined}
      />

      {/* 更正：使用者主動開啟的候選清單 */}
      <ScanCandidateSelector
        visible={candidateSelector.visible}
        tier={candidateSelector.tier}
        candidates={candidateSelector.candidates}
        highlightFirst={candidateSelector.highlightFirst}
        preferredCurrency={preferredCurrency}
        preferredLanguage={preferredLanguage}
        onSelect={handleConfirmCandidate}
        onRescan={() => { closeCandidateSelector(); handleScan(); }}
        onManualSearch={() => { closeCandidateSelector(); setShowSearch(true); }}
        onDismiss={closeCandidateSelector}
      />

      {/* 最後掃描的卡牌確認提示 */}
      {lastScannedCard && (
        <View style={[resultStyles.toastContainer, { top: belowTopBar.top + 4 }]}>
          <View style={resultStyles.toast}>
            <View style={resultStyles.toastContent}>
              <Text style={resultStyles.toastIcon}>✅</Text>
              <View style={resultStyles.toastTextContainer}>
                <Text style={resultStyles.toastName} numberOfLines={1}>
                  {lastScannedCard.name}
                </Text>
                {/* 「最後掃描」toast 的售價 — Store MVP 也顯示 (DIC-1319)：這是
                    剛掃到那張卡自己的售價，掃描→查價的主路徑回饋。 */}
                {FEATURES.sellPrice && (
                  <Text style={resultStyles.toastPrice} testID="scan-toast-price">
                    {(() => {
                      if (lastScannedCard.sellPrice == null) return '—';
                      if (preferredCurrency === 'JPY') return `¥${lastScannedCard.sellPrice.toLocaleString()}`;
                      const { value, symbol } = convertPrice(lastScannedCard.sellPrice, preferredCurrency);
                      return `${symbol}${value?.toLocaleString() || '—'}`;
                    })()}
                  </Text>
                )}
              </View>
            </View>
            <TouchableOpacity
              style={resultStyles.toastAddBtn}
              onPress={() => {
                // Explicit "add one more of the same card" — bypasses dedup but
                // still costs one quota credit; blocked users get the prompt, no add.
                if (!LOCAL_FIRST_SCAN && !incrementScan()) {
                  promptScanBlocked();
                  return;
                }
                addCard(lastScannedCard, { force: true });
              }}
            >
              <Text style={resultStyles.toastAddText}>{t('scan_add_another')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setLastScannedCard(null)}
            >
              <Text style={resultStyles.toastClose}>✕</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
      
      {/* 錯誤提示（搜索失敗） */}
      {searchError && !recognizedCard && (
        <View style={resultStyles.errorContainer}>
          <Text style={resultStyles.errorText}>❌ {searchError}</Text>
          <View style={resultStyles.errorActions}>
            <TouchableOpacity
              style={resultStyles.retryButton}
              onPress={() => {
                setSearchError(null);
                setShowSearch(true);
              }}
            >
              <Text style={resultStyles.retryText}>{t('scan_manual_search')}</Text>
            </TouchableOpacity>
            {recognizedText ? (
              <TouchableOpacity
                style={resultStyles.debugButton}
                onPress={() => {
                  Alert.alert(t('scan_debug_title'), t('scan_debug_body', { text: recognizedText }));
                }}
              >
                <Text style={resultStyles.debugText}>{t('scan_view_debug')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      )}

      {/* 掃描進度面板 */}
      {isScanning && scanningStatus ? (
        <View style={progressStyles.container}>
          {/* 進度條 */}
          <View style={progressStyles.barTrack}>
            <View style={[progressStyles.barFill, { width: `${(scanProgress / 4) * 100}%` }]} />
          </View>
          {/* 步驟清單 */}
          <View style={progressStyles.stepsRow}>
            {[t('scan_step_capture'), t('scan_step_process'), t('scan_step_recognize'), t('scan_step_done')].map((label, i) => {
              const step = i + 1;
              const isActive = scanProgress === step;
              const isDone = scanProgress > step;
              return (
                <View key={i} style={progressStyles.stepItem}>
                  <View style={[
                    progressStyles.stepDot,
                    isActive && progressStyles.stepDotActive,
                    isDone && progressStyles.stepDotDone,
                  ]}>
                    {isDone ? <Text style={progressStyles.stepCheck}>✓</Text> : null}
                  </View>
                  <Text style={[
                    progressStyles.stepLabel,
                    (isActive || isDone) && progressStyles.stepLabelActive,
                  ]} numberOfLines={1}>{label}</Text>
                </View>
              );
            })}
          </View>
          <Text style={progressStyles.statusText}>{scanningStatus}</Text>
        </View>
      ) : null}

      {/* 辨識服務無法回應（v39）：不是「找不到卡」。簡短原因＋重試（同一張照片）／取消 */}
      {serviceFailure && !scanError && (
        <View style={resultStyles.errorContainer} testID="scan-service-failure">
          <Text style={resultStyles.errorText}>⚠️ {t(`scan_failure_${serviceFailure}` as TranslationKey)}</Text>
          <View style={resultStyles.errorActions}>
            {retryRef.current ? (
              <TouchableOpacity
                style={[resultStyles.retryButton, isScanning && { opacity: 0.5 }]}
                onPress={retryRecognition}
                disabled={isScanning}
                accessibilityRole="button"
                testID="scan-service-retry"
              >
                <Text style={resultStyles.retryText}>{t('scan_retry_recognition')}</Text>
              </TouchableOpacity>
            ) : null}
            {/* 取消：丟掉暫存的照片、收起面板，回到可掃描狀態（不上傳、不扣次）。 */}
            <TouchableOpacity
              style={resultStyles.retryButton}
              onPress={clearRetry}
              accessibilityRole="button"
              testID="scan-service-cancel"
            >
              <Text style={resultStyles.retryText}>{t('scan_service_cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 掃描失敗提示（OCR 回傳空） */}
      {/* 辨識失敗（v42）：辨識失敗，請再試一次＋重試（重新拍攝）／取消；手動搜尋保留為連結 */}
      {scanError && (
        <View style={resultStyles.errorContainer} testID="scan-error">
          <Text style={resultStyles.errorText}>⚠️ {scanError}</Text>
          <View style={resultStyles.errorActions}>
            <TouchableOpacity
              style={resultStyles.retryButton}
              onPress={() => { setScanError(null); void handleScan(); }}
              accessibilityRole="button"
              testID="scan-error-retry"
            >
              <Text style={resultStyles.retryText}>{t('scan_retry_recognition')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={resultStyles.retryButton}
              onPress={() => setScanError(null)}
              accessibilityRole="button"
              testID="scan-error-cancel"
            >
              <Text style={resultStyles.retryText}>{t('scan_service_cancel')}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity onPress={() => { setScanError(null); setShowSearch(true); }} testID="scan-error-manual">
            <Text style={resultStyles.retryText}>{t('scan_manual_search')}</Text>
          </TouchableOpacity>
        </View>
      )}
      
      {/* 搜尋建議列表 */}
      {searchResults.length > 0 && (
        <View style={resultStyles.suggestionsListContainer}>
          <Text style={resultStyles.suggestionsTitle}>{candidateReason || t('scan_results')}</Text>
          <ScrollView style={resultStyles.suggestionsList}>
            {searchResults.map((card, index) => (
              <TouchableOpacity 
                key={index}
                style={resultStyles.listItem}
                onPress={() => handleSelectSuggestion(card)}
              >
                <Text style={resultStyles.listItemName}>{card.name}</Text>
                <Text style={resultStyles.listItemMeta}>{card.cardNumber} · {card.rarity} · {card.series}</Text>
                {/* 手動搜尋建議列的售價 — Store MVP 也顯示 (DIC-1319)，與掃描
                    結果同一種單卡售價。 */}
                {FEATURES.sellPrice && (
                  <Text style={resultStyles.listItemPrice} testID="scan-search-suggestion-price">
                    ¥{card.sellPrice?.toLocaleString() || t('scan_no_trade')}
                  </Text>
                )}
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}
      
      {/* 手動搜尋 Modal */}
      <Modal
        visible={showSearch}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setShowSearch(false)}
      >
        <View style={modalStyles.modalOverlay}>
          <View style={modalStyles.modalContent}>
            <Text style={modalStyles.modalTitle}>{t('scan_search_modal')}</Text>
            <TextInput
              style={modalStyles.searchInput}
              placeholder={t('scan_search_placeholder')}
              placeholderTextColor="#999"
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus={true}
            />
            <View style={modalStyles.modalButtons}>
              <TouchableOpacity 
                style={modalStyles.searchButton}
                onPress={handleSearch}
              >
                <Text style={modalStyles.searchButtonText}>{t('common_search')}</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={modalStyles.cancelButton}
                onPress={() => {
                  setShowSearch(false);
                  setSearchQuery('');
                }}
              >
                <Text style={modalStyles.cancelText}>{t('common_cancel')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      
      {/* 掃描估值面板 */}
      <ScanSessionPanel
        preferredCurrency={preferredCurrency}
        expanded={sessionExpanded}
        onExpandedChange={setSessionExpanded}
        // Last-known price: the scanned printing's OWN quote time travels with it (never
        // the representative's); unknown provenance → null → 報價日期不明 on the detail page.
        onViewCard={async (card) => {
          // Keep the captured quote; only an exact catalog row+art match may
          // enrich this session item with canonical skills and ownership ID.
          const snapshot = { ...card, ...scanQuoteProvenance(card) };
          let detail: typeof snapshot | CardResult = snapshot;
          try {
            const index = await loadCanonicalCardIndex();
            const exact = index.resolveScannedRow(card);
            if (exact) detail = exact;
          } catch { /* The verified session snapshot remains available offline. */ }
          if (mountedRef.current && lifecycle.isFocused()) navigation?.navigate('CardDetail', { card: detail });
        }}
        onContinueScanning={() => {
          setLastScannedCard(null);
          setScanComplete(false);
        }}
      />
    </View>
  );
}

// DIC-1409 CR fix — the pre-camera surfaces (permission gate, gallery
// mode, loading) render on the Pen v2 tokens, matching the App/04 frame's
// dark full-bleed chrome instead of the legacy COLORS palette.
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: PALETTE.appBg,
  },
  camera: {
    flex: 1,
  },
  galleryModeContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 40,
    backgroundColor: PALETTE.appBg,
  },
  galleryModeIcon: {
    fontSize: 56,
    marginBottom: 20,
  },
  galleryModeTitle: {
    color: SEMANTIC.onBg,
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 12,
  },
  galleryModeText: {
    color: SEMANTIC.onBgMuted,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 30,
    maxWidth: 320,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10,
    backgroundColor: PALETTE.appBg,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    color: SEMANTIC.onBgMuted,
    fontSize: 16,
  },
  permissionContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 40,
  },
  permissionIcon: {
    fontSize: 56,
    marginBottom: 20,
  },
  permissionTitle: {
    color: SEMANTIC.onBg,
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 12,
  },
  permissionText: {
    color: SEMANTIC.onBgMuted,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 30,
    maxWidth: 320,
  },
  permissionButton: {
    backgroundColor: PALETTE.accent,
    paddingVertical: 14,
    paddingHorizontal: 40,
    borderRadius: 26,
    marginBottom: 12,
    minHeight: LAYOUT.minTouch,
    justifyContent: 'center',
  },
  permissionButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  settingsButton: {
    paddingVertical: 12,
    paddingHorizontal: 30,
    minHeight: LAYOUT.minTouch,
    justifyContent: 'center',
  },
  settingsButtonText: {
    color: SEMANTIC.onBgMuted,
    fontSize: 14,
  },
  overlay: {
    flex: 1,
  },
  overlayTop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  scanAreaContainer: {
    flexDirection: 'row',
  },
  overlaySide: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },

  scanLine: {
    position: 'absolute',
    left: 10,
    right: 10,
    height: 3,
    backgroundColor: COLORS.primary,
    borderRadius: 2,
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 4,
  },
  corner: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderColor: COLORS.primary,
  },
  topLeft: {
    top: -1,
    left: -1,
    borderTopWidth: 4,
    borderLeftWidth: 4,
    borderTopLeftRadius: 8,
  },
  topRight: {
    top: -1,
    right: -1,
    borderTopWidth: 4,
    borderRightWidth: 4,
    borderTopRightRadius: 8,
  },
  bottomLeft: {
    bottom: -1,
    left: -1,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
    borderBottomLeftRadius: 8,
  },
  bottomRight: {
    bottom: -1,
    right: -1,
    borderBottomWidth: 4,
    borderRightWidth: 4,
    borderBottomRightRadius: 8,
  },
  scanningIndicator: {
    position: 'absolute',
    bottom: 20,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  scanningText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '600',
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 15,
  },
  overlayBottom: {
    flex: 1.2,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    paddingTop: 30,
    alignItems: 'center',
  },
  hintText: {
    color: COLORS.text,
    fontSize: 16,
    marginBottom: 30,
    textShadowColor: 'rgba(0, 0, 0, 0.8)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    width: '100%',
    paddingHorizontal: 20,
  },
  controlBtn: {
    alignItems: 'center',
    padding: 10,
  },
  controlBtnActive: {
    opacity: 1,
  },
  controlIcon: {
    fontSize: 28,
    marginBottom: 6,
  },
  controlLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  scanButton: {
    alignItems: 'center',
  },
  scanButtonDisabled: {
    opacity: 0.6,
  },
  scanButtonInner: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: COLORS.primary,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 4,
    borderColor: '#fff',
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 8,
  },
  scanButtonIcon: {
    fontSize: 32,
  },
  scanButtonLabel: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 8,
  },
});

// 結果顯示樣式
const resultStyles = StyleSheet.create({
  resultContainer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 40,
  },
  resultCard: {
    alignItems: 'center',
  },
  resultTitle: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  cardInfo: {
    alignItems: 'center',
    marginBottom: 12,
  },
  cardName: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 4,
  },
  cardId: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  priceContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 8,
  },
  priceLabel: {
    color: COLORS.textSecondary,
    fontSize: 14,
    marginRight: 8,
  },
  priceValue: {
    color: '#00C853',
    fontSize: 28,
    fontWeight: 'bold',
  },
  timestamp: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 4,
  },
  suggestions: {
    marginTop: 16,
    width: '100%',
  },
  suggestionsTitle: {
    color: COLORS.textSecondary,
    fontSize: 14,
    marginBottom: 8,
  },
  suggestionCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 8,
    padding: 8,
    marginRight: 10,
    width: 100,
    alignItems: 'center',
  },
  suggestionName: {
    color: COLORS.text,
    fontSize: 11,
    textAlign: 'center',
    marginBottom: 4,
  },
  suggestionPrice: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  resultActions: {
    flexDirection: 'row',
    marginTop: 20,
    gap: 12,
  },
  actionButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
  },
  actionText: {
    color: COLORS.text,
    fontSize: 14,
  },
  closeButton: {
    backgroundColor: COLORS.primary,
  },
  closeText: {
    color: '#fff',
    fontSize: 14,
  },
  // Toast notification for last scanned card
  toastContainer: {
    position: 'absolute',
    top: 60,
    left: 20,
    right: 20,
    zIndex: 30,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  toastContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  toastIcon: {
    fontSize: 20,
  },
  toastTextContainer: {
    flex: 1,
  },
  toastName: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: '600',
  },
  toastPrice: {
    color: '#00C853',
    fontSize: 13,
    fontWeight: 'bold',
    marginTop: 2,
  },
  toastAddBtn: {
    backgroundColor: 'rgba(0, 200, 83, 0.2)',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginLeft: 8,
  },
  toastAddText: {
    color: '#00C853',
    fontSize: 12,
    fontWeight: '600',
  },
  toastClose: {
    color: COLORS.textSecondary,
    fontSize: 16,
    paddingLeft: 8,
  },
  errorContainer: {
    position: 'absolute',
    bottom: 100,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(255, 82, 82, 0.9)',
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
  },
  errorText: {
    color: '#fff',
    fontSize: 14,
    marginBottom: 10,
    textAlign: 'center',
  },
  errorActions: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  retryButton: {
    minHeight: 48,
    justifyContent: 'center',
    backgroundColor: '#fff',
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 16,
  },
  retryText: {
    color: '#B91C1C',
    fontSize: 14,
    fontWeight: '600',
  },
  debugButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 16,
  },
  debugText: {
    color: '#fff',
    fontSize: 14,
  },
  suggestionsListContainer: {
    position: 'absolute',
    bottom: 100,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(26, 26, 46, 0.95)',
    borderRadius: 12,
    padding: 16,
    maxHeight: 250,
  },
  suggestionsList: {
    maxHeight: 200,
  },
  listItem: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 255, 255, 0.1)',
  },
  listItemName: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: '600',
  },
  listItemMeta: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  listItemPrice: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 2,
  },
});

// Modal 樣式
const modalStyles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    backgroundColor: COLORS.background,
    borderRadius: 16,
    padding: 24,
    width: '85%',
    maxWidth: 520,
    alignItems: 'center',
  },
  modalTitle: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 20,
  },
  searchInput: {
    width: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: COLORS.text,
    fontSize: 16,
    marginBottom: 20,
  },
  modalButtons: {
    flexDirection: 'row',
    gap: 12,
  },
  searchButton: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 24,
  },
  searchButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  cancelButton: {
    paddingHorizontal: 32,
    paddingVertical: 12,
  },
  cancelText: {
    color: COLORS.textSecondary,
    fontSize: 16,
  },
});

// 掃描進度條樣式
const progressStyles = StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 110,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    borderRadius: 16,
    padding: 16,
    paddingBottom: 12,
    alignItems: 'center',
    zIndex: 20,
  },
  barTrack: {
    width: '100%',
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 2,
    marginBottom: 12,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: '#007AFF',
    borderRadius: 2,
  },
  stepsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
    marginBottom: 8,
  },
  stepItem: {
    alignItems: 'center',
    flex: 1,
  },
  stepDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stepDotActive: {
    backgroundColor: '#007AFF',
    transform: [{ scale: 1.15 }],
  },
  stepDotDone: {
    backgroundColor: '#34C759',
  },
  stepCheck: {
    color: '#fff',
    fontSize: 12,
    fontWeight: 'bold',
  },
  stepLabel: {
    color: 'rgba(255,255,255,0.4)',
    fontSize: 11,
    textAlign: 'center',
  },
  stepLabelActive: {
    color: '#fff',
    fontWeight: '600',
  },
  statusText: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 12,
    marginTop: 4,
  },
});
