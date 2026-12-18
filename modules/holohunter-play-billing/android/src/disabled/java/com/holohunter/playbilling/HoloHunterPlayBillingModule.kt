package com.holohunter.playbilling

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Normal builds autolink a no-op stub: no Play Billing dependency or permission. */
class HoloHunterPlayBillingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HoloHunterPlayBilling")
  }
}
