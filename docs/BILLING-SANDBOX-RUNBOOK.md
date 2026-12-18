# HoloHunter 無限掃卡：付款分工與沙盒驗收

狀態：實作目標是 Android 內測，正式 v54、免費查卡／卡表及正式付款設定不變。不是已收款產品。Play Console 的「訂閱」頁目前明確要求先設定 Google Payments 商家帳戶，否則無法開出測試用商品／月方案。這次未註冊商家帳戶、未新增付費商品。  
基準：Google Play 已發布的 v54 使用 50 次／裝置／月，舊文件的 100 次不是目前實作。

## 分工與擴充

| 入口 | 付款方式 | 本階段 |
|---|---|---|
| Android Play 商店 | Google Play Billing，自動續訂月方案 | 真機沙盒先行；不導向綠界或其他外部付款 |
| iOS App Store | StoreKit 2，自動續訂；後端以 App Store Server API / Notifications V2 驗證 | 預留，未接 StoreKit、未開商品；加入 iOS 時以同等 IAP 與當時區域政策為準 |
| 獨立網頁 | 台灣首選綠界託管信用卡定期定額，藍新為備援 | 預留，未開商戶或真金流；不將網頁付款嵌入原生 App |

同一 HoloHunter 內部使用者 ID 共用無限掃卡權益，不能用 Email 當歸戶鍵。平台 SKU 映射同一功能，不共用訂單、付款介面或續訂取消流程。結帳顯示該商店金額／幣別／週期。App 設定顯示購買來源及相應管理方式；已有有效權益不再提示重複購買；不同平台的有效期獨立，一筆退款不撤掉另一筆有效訂閱。

共用契約：`VerifiedGrant {provider, environment, active, expiresAt}`，後端聚合有效權益。Android 購買時帶伺服器產生的 64 字元 `obfuscatedAccountId`；Apple 未來使用 `appAccountToken`，Web 使用商戶訂單號及伺服器驗簽。每個 provider 先獨立驗證，再寫同一權益形狀。正式前增加 provider 交易與事件索引（含 app/merchant 和 sandbox/live 範圍）、通知重送去重與人工補對帳。綠界不要信瀏覽器付款返回值：驗證首扣／續扣回呼、查詢各期付款及停止扣款；扣款總期數有上限，不把它宣稱為永久。正式費率、商家資格、發票與退款流程都還沒確認。

## Android 沙盒環境

1. **商店**：獨立沙盒測試目錄／帳戶，使用既有 app 的 Play 內部測試發行和核准測試人員；依 Google 文件再將該帳戶加入 **License Testing**（只在內測名單不代表不扣款）。Play Billing Lab 不啟用真付費模式。結帳畫面不是 Google 測試付款工具就停止，不刷真卡。
2. **後端**：獨立 staging/Preview 域名、OAuth/KV 與 session，不共用正式資料；前端只打此 Preview。開關 `HOLO_BILLING_MODE=google_test` 只在 Vercel Preview 或非 Vercel 本機 development 生效；正式部署即便誤設也回 404。配置下列伺服器變數，勿把服務帳號憑證或私鑰放 App、CI 輸出或 Git：
   - `HOLO_BILLING_GOOGLE_PRODUCT`、`HOLO_BILLING_GOOGLE_BASE_PLAN`：已設定給測試使用的 Play 商品／月方案。
   - `HOLO_BILLING_PLAY_EMAIL`、`HOLO_BILLING_PLAY_KEY`：Play Android Publisher API 最小必要權限的服務帳號；私鑰只用受保護的伺服器環境。
   - `HOLO_BILLING_TEST_UIDS`：允許測試的 App **內部 ID**，逗號分隔。
   - `HOLO_BILLING_KV_URL`、`HOLO_BILLING_KV_TOKEN`：獨立測試 KV；`HOLO_BILLING_TEST_KEY`：32-byte 隨機金鑰（64 位十六進位），加密測試 purchase token 及產生帳號綁定值，不在測試中途更換。
3. **App**：只在 Android 沙盒 build 開啟 `EXPO_PUBLIC_BILLING_SANDBOX=1`；`EXPO_PUBLIC_BILLING_SANDBOX_API_URL`、`EXPO_PUBLIC_API_BASE_URL` 指向同一個隔離 HTTPS 沙盒服務的完整 `/api` URL；既有正式網域不可用。確認兩個網址與測試服務就緒後，才用 `eas build --platform android --profile billing-sandbox`，不加 `--auto-submit`，僅把驗證後 AAB 放在內部測試，不進正式 track。`billing-sandbox` 會取得新的 Android 內測版號，不改 v54。Play 簽署內測包用於合測 Google 登入與購買；不得以 debug 簽章測通就宣稱正式簽章測通。
4. **驗證**：後端向 Google Publisher 查狀態，拒絕沒有 `testPurchase` 的訂單、其他 SKU、其他 App 帳號的 token 及未驗證的會員權益。API 先保存測試交易再 acknowledge，若重試則用同一筆，不重複開通。測試環境用即時查詢更新狀態；RTDN、事件去重與定期對帳是正式收費門檻，不假裝已接。

## 驗收表

本機模擬：`npm run test:billing-sandbox`。模擬結果不是 Play 簽署真機付款證明。

- 原本 v54／開關關閉：看不到訂閱入口，掃卡規則、免費功能和遠端新卡同步不受影響。
- 測試真機：登入 → 看到 Play 測試卡 → 買月方案 → 立即顯示無限 → 相機、相簿、自動掃描均能跨過原先上限 → 關閉重開／重裝 → 同一帳號還原。
- 付款延遲／取消、扣款失敗、寬限期、暫停、到期、退款／撤銷：不得因一次回呼跳過狀態。取消續訂在已付期間內仍可用；訂閱無效不覆寫其他有效平台權益。
- 對帳與隱私：重送、網路中斷、錯誤商品、真實付款 token、錯誤 Play/HoloHunter 帳號、帳號切換、付費時申請刪帳，都要有預期結果；正式前提供續扣管理、退款／取消與支援路徑。
- 首次真實收費前：確認 Vercel 商用方案／主機、卡圖／卡文／品牌素材權利、商戶申請與稅務、續訂對帳通知、免費／訪客額度的正式遷移策略及可量測的辨識成本。測試可先用自製卡片。先可控部署，不直接關掉給 v54 與網頁用的舊辨識 API。

## 官方文件

- [Google Play License Testing / Billing Lab](https://developer.android.com/google/play/billing/test/setup) · [訂閱生命週期](https://developer.android.com/google/play/billing/lifecycle/subscriptions) · [Play 支付規範](https://support.google.com/googleplay/android-developer/answer/9858738?hl=zh-Hant)
- [Apple App Review 3.1](https://developer.apple.com/app-store/review/guidelines/#payments) · [StoreKit 沙盒](https://developer.apple.com/documentation/storekit/testing-in-app-purchases-with-sandbox)
- [綠界定期定額](https://developers.ecpay.com.tw/2868/) · [藍新 API](https://www.newebpay.com/website/Page/content/download_api)
