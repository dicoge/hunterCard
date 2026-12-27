package com.holohunter.playbilling

import android.os.Handler
import android.os.Looper
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Billing callbacks supply evidence, not entitlement: only the server verifies,
 * acknowledges and grants. No raw order/identity metadata leaves native.
 */
class HoloHunterPlayBillingModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var client: BillingClient? = null
  private var pending: PendingCheckout? = null
  private var connecting = false
  private val waiting = mutableListOf<Pair<Promise, (BillingClient) -> Unit>>()

  private class PendingCheckout(val product: String, val promise: Promise) {
    var cleanup: Runnable? = null
  }

  override fun definition() = ModuleDefinition {
    Name("HoloHunterPlayBilling")

    AsyncFunction("getMonthlyOffer") { product: String, basePlan: String, promise: Promise ->
      withClient(promise) { billing ->
        monthlyOffer(billing, product, basePlan, promise) { _, _, price ->
          promise.resolve(mapOf("formattedPrice" to price))
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("purchaseMonthly") {
      product: String, basePlan: String, accountId: String, promise: Promise ->
      if (pending != null) {
        reject(promise, "BUSY")
      } else if (!accountId.matches(Regex("[A-Za-z0-9_-]{1,64}"))) {
        reject(promise, "ACCOUNT")
      } else {
        // Re-query details at launch; Play advises not to cache ProductDetails.
        withClient(promise) { billing ->
          monthlyOffer(billing, product, basePlan, promise) { details, offer, _ ->
            val activity = appContext.currentActivity
            if (activity == null) {
              reject(promise, "NO_ACTIVITY")
            } else if (pending != null) {
              reject(promise, "BUSY")
            } else {
              val checkout = PendingCheckout(product, promise)
              pending = checkout
              checkout.cleanup = Runnable {
                if (pending === checkout) finishCheckout(checkout, mapOf("status" to "check_restore"))
              }.also { main.postDelayed(it, 3 * 60 * 1000L) }
              val params = BillingFlowParams.newBuilder()
                .setObfuscatedAccountId(accountId)
                .setProductDetailsParamsList(listOf(
                  BillingFlowParams.ProductDetailsParams.newBuilder()
                    .setProductDetails(details)
                    .setOfferToken(offer.offerToken)
                    .build()
                ))
                .build()
              val result = billing.launchBillingFlow(activity, params)
              if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                finishCheckout(checkout, outcome(result, null))
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("listPurchases") { product: String, promise: Promise ->
      withClient(promise) { billing ->
        val params = QueryPurchasesParams.newBuilder()
          .setProductType(BillingClient.ProductType.SUBS)
          .build()
        billing.queryPurchasesAsync(params) { result, purchases ->
          if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            reject(promise, "UNAVAILABLE")
          } else {
            promise.resolve(purchases.filter { product in it.products }.map { purchase ->
              if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED) {
                mapOf("status" to "purchased", "purchaseToken" to purchase.purchaseToken)
              } else {
                mapOf("status" to "pending")
              }
            })
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      main.post {
        val active = pending
        if (active != null) finishCheckout(active, mapOf("status" to "check_restore"))
        client?.endConnection()
        client = null
        while (waiting.isNotEmpty()) reject(waiting.removeAt(0).first, "UNAVAILABLE")
        connecting = false
      }
    }
  }

  private fun monthlyOffer(
    billing: BillingClient,
    product: String,
    basePlan: String,
    promise: Promise,
    onOffer: (ProductDetails, ProductDetails.SubscriptionOfferDetails, String) -> Unit,
  ) {
    val params = QueryProductDetailsParams.newBuilder()
      .setProductList(listOf(QueryProductDetailsParams.Product.newBuilder()
        .setProductId(product)
        .setProductType(BillingClient.ProductType.SUBS)
        .build()))
      .build()
    billing.queryProductDetailsAsync(params) { result, details ->
      main.post {
        val item = details.productDetailsList.singleOrNull { it.productId == product }
        // MVP is a single auto-renewing monthly base plan, not a discounted,
        // trial, prepaid or installment offer.
        val offer = item?.subscriptionOfferDetails?.singleOrNull {
          it.basePlanId == basePlan && it.offerId == null && it.installmentPlanDetails == null
        }
        val price = offer?.pricingPhases?.pricingPhaseList?.singleOrNull()
          ?.takeIf {
            it.billingPeriod == "P1M" &&
            it.recurrenceMode == ProductDetails.RecurrenceMode.INFINITE_RECURRING &&
            it.priceAmountMicros > 0L
          }
          ?.formattedPrice
        if (result.responseCode == BillingClient.BillingResponseCode.OK &&
          item != null && offer != null && !price.isNullOrBlank()
        ) {
          onOffer(item, offer, price)
        } else {
          reject(promise, "NO_MONTHLY_OFFER")
        }
      }
    }
  }

  private fun withClient(promise: Promise, work: (BillingClient) -> Unit) {
    val current = client
    if (current != null && current.isReady) {
      work(current)
      return
    }
    waiting.add(promise to work)
    if (connecting) return
    connecting = true
    val ctx = appContext.reactContext
    if (ctx == null) {
      drain(null)
      return
    }
    var candidate = current
    if (candidate == null) {
      candidate = BillingClient.newBuilder(ctx)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .enableAutoServiceReconnection()
        .setListener { result, purchases ->
          main.post {
            pending?.let { attempt ->
              finishCheckout(attempt, outcome(result, purchases?.singleOrNull { attempt.product in it.products }))
            }
          }
        }
        .build()
      client = candidate
    }
    val active = candidate
    active.startConnection(object : BillingClientStateListener {
      override fun onBillingSetupFinished(result: BillingResult) {
        main.post {
          if (client === active) {
            drain(active.takeIf { result.responseCode == BillingClient.BillingResponseCode.OK })
          }
        }
      }
      override fun onBillingServiceDisconnected() {
        main.post {
          if (client === active && connecting) drain(null)
        }
      }
    })
  }

  private fun drain(active: BillingClient?) {
    connecting = false
    val queued = waiting.toList()
    waiting.clear()
    queued.forEach { (promise, work) ->
      if (active == null) reject(promise, "UNAVAILABLE") else work(active)
    }
  }

  private fun outcome(result: BillingResult, purchase: Purchase?): Map<String, String> =
    when (result.responseCode) {
      BillingClient.BillingResponseCode.USER_CANCELED -> mapOf("status" to "cancelled")
      BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> mapOf("status" to "check_restore")
      BillingClient.BillingResponseCode.OK -> when (purchase?.purchaseState) {
        Purchase.PurchaseState.PURCHASED ->
          mapOf("status" to "purchased", "purchaseToken" to purchase.purchaseToken)
        Purchase.PurchaseState.PENDING -> mapOf("status" to "pending")
        else -> mapOf("status" to "check_restore")
      }
      else -> mapOf("status" to "unavailable")
    }

  private fun finishCheckout(attempt: PendingCheckout, result: Map<String, String>) {
    if (pending !== attempt) return
    pending = null
    attempt.cleanup?.let(main::removeCallbacks)
    attempt.promise.resolve(result)
  }

  private fun reject(promise: Promise, code: String) {
    promise.reject("ERR_BILLING_${code}", "Google Play Billing unavailable", null)
  }
}
