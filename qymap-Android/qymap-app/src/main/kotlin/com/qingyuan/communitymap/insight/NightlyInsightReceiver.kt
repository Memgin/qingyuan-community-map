package com.qingyuan.communitymap.insight

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationManager
import android.os.Build

/**
 * 接收每日 23:00 定时分析闹钟、后台定位低功耗采样以及开机后任务恢复。
 */
class NightlyInsightReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val appCtx = context.applicationContext

        when (action) {
            Intent.ACTION_BOOT_COMPLETED -> {
                if (NightlyInsightManager.isEnabled(appCtx)) {
                    NightlyInsightManager.scheduleNextNightlyRun(appCtx)
                    NightlyInsightManager.startBackgroundLocationUpdatesIfPermitted(appCtx)
                }
            }
            NightlyInsightManager.ACTION_LOCATION_SAMPLE -> {
                if (!NightlyInsightManager.isEnabled(appCtx)) return
                val loc: Location? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(LocationManager.KEY_LOCATION_CHANGED, Location::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(LocationManager.KEY_LOCATION_CHANGED)
                }
                if (loc != null) {
                    NightlyInsightManager.recordLocationSample(
                        appCtx,
                        NightlyInsightAnalyzer.LocationSample(
                            lat = loc.latitude,
                            lng = loc.longitude,
                            timestampMs = if (loc.time > 0L) loc.time else System.currentTimeMillis(),
                            accuracyM = loc.accuracy,
                            source = loc.provider ?: "background"
                        )
                    )
                }
            }
            NightlyInsightManager.ACTION_NIGHTLY_ANALYSIS -> {
                if (!NightlyInsightManager.isEnabled(appCtx)) return
                val pending = goAsync()
                NightlyInsightManager.runAnalysisNow(appCtx) {
                    try {
                        pending.finish()
                    } catch (_: Exception) { }
                }
            }
        }
    }
}
