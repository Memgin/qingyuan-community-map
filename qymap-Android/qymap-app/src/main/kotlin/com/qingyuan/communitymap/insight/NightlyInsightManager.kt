package com.qingyuan.communitymap.insight

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * 运动健康（步数传感器）与后台定位本地采样 + 每日 23:00 定时分析管理器。
 *
 * 隐私边界：
 * - 默认关闭，仅在用户主动开启并授予对应运行时权限后才采集。
 * - 所有步数、位置样本与分析结论仅存放在应用私有 SharedPreferences，不上传云端。
 * - 用户可随时关闭开关或一键清空全部历史样本与报告。
 */
object NightlyInsightManager {

    private const val PREF_NAME = "qy_nightly_insight_v1"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_STEP_DATE = "step_date"
    private const val KEY_STEP_BASELINE = "step_baseline"
    private const val KEY_STEP_TODAY = "step_today"
    private const val KEY_STEP_SOURCE = "step_source"
    private const val KEY_LOC_SAMPLES = "loc_samples_json"
    private const val KEY_LAST_REPORT = "last_report_json"

    private const val REQ_CODE_NIGHTLY_ALARM = 43011
    private const val REQ_CODE_BG_LOCATION = 43012

    private const val BG_MIN_TIME_MS = 30L * 60L * 1000L // 30 分钟低功耗被动/网络间隔
    private const val BG_MIN_DISTANCE_M = 500f

    const val ACTION_NIGHTLY_ANALYSIS = "com.qingyuan.communitymap.action.NIGHTLY_INSIGHT_ANALYSIS"
    const val ACTION_LOCATION_SAMPLE = "com.qingyuan.communitymap.action.NIGHTLY_LOCATION_SAMPLE"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    @JvmStatic
    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

    @JvmStatic
    fun hasActivityPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
        return context.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) ==
            PackageManager.PERMISSION_GRANTED
    }

    @JvmStatic
    fun hasForegroundLocationPermission(context: Context): Boolean {
        val fine = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        val coarse = context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    @JvmStatic
    fun hasBackgroundLocationPermission(context: Context): Boolean {
        if (!hasForegroundLocationPermission(context)) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
        return context.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
    }

    @JvmStatic
    fun isStepSensorAvailable(context: Context): Boolean {
        val sm = context.applicationContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
            ?: return false
        return sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null
    }

    @JvmStatic
    fun setEnabled(context: Context, enabled: Boolean): JSONObject {
        val appCtx = context.applicationContext
        prefs(appCtx).edit().putBoolean(KEY_ENABLED, enabled).apply()
        if (enabled) {
            scheduleNextNightlyRun(appCtx)
            startBackgroundLocationUpdatesIfPermitted(appCtx)
            refreshForegroundSamples(appCtx, null)
        } else {
            cancelScheduledRun(appCtx)
            stopBackgroundLocationUpdates(appCtx)
        }
        return buildStatusJson(appCtx)
    }

    @JvmStatic
    fun scheduleNextNightlyRun(context: Context): Long {
        val appCtx = context.applicationContext
        val nextAt = NightlyInsightAnalyzer.computeNextRunMillis(
            System.currentTimeMillis(),
            TimeZone.getDefault(),
            NightlyInsightAnalyzer.DEFAULT_SCHEDULE_HOUR,
            NightlyInsightAnalyzer.DEFAULT_SCHEDULE_MINUTE
        )
        val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return nextAt
        val pi = nightlyAlarmPendingIntent(appCtx)
        try {
            am.cancel(pi)
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, nextAt, pi)
        } catch (_: SecurityException) {
            try {
                am.set(AlarmManager.RTC_WAKEUP, nextAt, pi)
            } catch (_: Exception) { }
        } catch (_: Exception) { }
        return nextAt
    }

    @JvmStatic
    fun cancelScheduledRun(context: Context) {
        val appCtx = context.applicationContext
        val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        try {
            am.cancel(nightlyAlarmPendingIntent(appCtx))
        } catch (_: Exception) { }
    }

    private fun nightlyAlarmPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, NightlyInsightReceiver::class.java).apply {
            action = ACTION_NIGHTLY_ANALYSIS
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(context, REQ_CODE_NIGHTLY_ALARM, intent, flags)
    }

    private fun bgLocationPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, NightlyInsightReceiver::class.java).apply {
            action = ACTION_LOCATION_SAMPLE
        }
        // LocationManager PendingIntent 需要可填充 Location extra（Android 12+ 使用 FLAG_MUTABLE，显式指定内部组件防止劫持）
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getBroadcast(context, REQ_CODE_BG_LOCATION, intent, flags)
    }

    @SuppressLint("MissingPermission")
    @JvmStatic
    fun startBackgroundLocationUpdatesIfPermitted(context: Context) {
        val appCtx = context.applicationContext
        if (!isEnabled(appCtx) || !hasBackgroundLocationPermission(appCtx)) return
        val lm = appCtx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        val pi = bgLocationPendingIntent(appCtx)
        try {
            lm.removeUpdates(pi)
            val provider = when {
                lm.isProviderEnabled(LocationManager.PASSIVE_PROVIDER) -> LocationManager.PASSIVE_PROVIDER
                lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
                else -> LocationManager.GPS_PROVIDER
            }
            lm.requestLocationUpdates(provider, BG_MIN_TIME_MS, BG_MIN_DISTANCE_M, pi)
        } catch (_: Exception) { }
    }

    @JvmStatic
    fun stopBackgroundLocationUpdates(context: Context) {
        val appCtx = context.applicationContext
        val lm = appCtx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        try {
            lm.removeUpdates(bgLocationPendingIntent(appCtx))
        } catch (_: Exception) { }
    }

    /**
     * 前台活跃或定时任务触发时，尝试读取最近一次系统缓存定位 + 硬件计步器快照。
     */
    @JvmStatic
    fun refreshForegroundSamples(context: Context, onDone: (() -> Unit)?) {
        val appCtx = context.applicationContext
        if (!isEnabled(appCtx)) {
            onDone?.invoke()
            return
        }
        captureLastKnownLocationIfPermitted(appCtx)
        captureStepCounterOnceIfPermitted(appCtx, onDone)
    }

    @SuppressLint("MissingPermission")
    @JvmStatic
    fun captureLastKnownLocationIfPermitted(context: Context) {
        val appCtx = context.applicationContext
        if (!hasForegroundLocationPermission(appCtx)) return
        val lm = appCtx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        val providers = listOf(
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            LocationManager.PASSIVE_PROVIDER
        )
        var best: Location? = null
        for (p in providers) {
            try {
                val loc = lm.getLastKnownLocation(p) ?: continue
                if (best == null || loc.time > best.time) {
                    best = loc
                }
            } catch (_: Exception) { }
        }
        if (best != null) {
            recordLocationSample(
                appCtx,
                NightlyInsightAnalyzer.LocationSample(
                    lat = best.latitude,
                    lng = best.longitude,
                    timestampMs = if (best.time > 0L) best.time else System.currentTimeMillis(),
                    accuracyM = best.accuracy,
                    source = best.provider ?: "last_known"
                )
            )
        }
    }

    @JvmStatic
    fun recordLocationSample(context: Context, sample: NightlyInsightAnalyzer.LocationSample) {
        val appCtx = context.applicationContext
        val list = loadLocationSamples(appCtx).toMutableList()
        // 避免短时间内完全相同坐标刷屏（5 分钟且距离 < 80m 合并）
        val last = list.lastOrNull()
        if (last != null) {
            val dt = kotlin.math.abs(sample.timestampMs - last.timestampMs)
            val distKm = NightlyInsightAnalyzer.haversineKm(last.lat, last.lng, sample.lat, sample.lng)
            if (dt < 5L * 60L * 1000L && distKm < 0.08) {
                return
            }
        }
        list.add(sample)
        while (list.size > NightlyInsightAnalyzer.MAX_LOCATION_SAMPLES) {
            list.removeAt(0)
        }
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        prefs(appCtx).edit().putString(KEY_LOC_SAMPLES, arr.toString()).apply()
    }

    private fun loadLocationSamples(context: Context): List<NightlyInsightAnalyzer.LocationSample> {
        val raw = prefs(context).getString(KEY_LOC_SAMPLES, null) ?: return emptyList()
        val out = mutableListOf<NightlyInsightAnalyzer.LocationSample>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                NightlyInsightAnalyzer.LocationSample.fromJson(arr.optJSONObject(i))?.let { out.add(it) }
            }
        } catch (_: Exception) { }
        return out
    }

    private fun todayKey(): String =
        SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

    private fun captureStepCounterOnceIfPermitted(context: Context, onDone: (() -> Unit)?) {
        val appCtx = context.applicationContext
        if (!hasActivityPermission(appCtx)) {
            onDone?.invoke()
            return
        }
        val sm = appCtx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        val sensor = sm?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
        if (sm == null || sensor == null) {
            onDone?.invoke()
            return
        }
        var finished = false
        val mainHandler = Handler(Looper.getMainLooper())
        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent?) {
                if (finished) return
                finished = true
                sm.unregisterListener(this)
                val totalSinceBoot = event?.values?.firstOrNull()?.toInt() ?: 0
                if (totalSinceBoot >= 0) {
                    updateDailyStepsFromHardwareCounter(appCtx, totalSinceBoot)
                }
                onDone?.invoke()
            }

            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
        }
        try {
            sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
            // 最多等待 1.5 秒，避免无硬件脉冲时阻塞 UI
            mainHandler.postDelayed({
                if (!finished) {
                    finished = true
                    try { sm.unregisterListener(listener) } catch (_: Exception) { }
                    onDone?.invoke()
                }
            }, 1500L)
        } catch (_: Exception) {
            onDone?.invoke()
        }
    }

    private fun updateDailyStepsFromHardwareCounter(context: Context, totalSinceBoot: Int) {
        val p = prefs(context)
        val today = todayKey()
        val savedDate = p.getString(KEY_STEP_DATE, "")
        var baseline = p.getInt(KEY_STEP_BASELINE, -1)
        if (savedDate != today || baseline < 0 || totalSinceBoot < baseline) {
            baseline = totalSinceBoot
        }
        val delta = (totalSinceBoot - baseline).coerceAtLeast(0)
        // 若刚首次绑定尚未产生增量但开机累计有步数，仍记录真实增量（不伪造）
        p.edit()
            .putString(KEY_STEP_DATE, today)
            .putInt(KEY_STEP_BASELINE, baseline)
            .putInt(KEY_STEP_TODAY, delta)
            .putString(KEY_STEP_SOURCE, "step_counter")
            .apply()
    }

    /**
     * 立即执行一次本地分析（23:00 定时任务与手动按钮共用同一套算法）。
     */
    @JvmStatic
    fun runAnalysisNow(context: Context, onComplete: ((JSONObject) -> Unit)? = null) {
        val appCtx = context.applicationContext
        captureLastKnownLocationIfPermitted(appCtx)
        captureStepCounterOnceIfPermitted(appCtx) {
            val p = prefs(appCtx)
            val steps = if (p.getString(KEY_STEP_DATE, "") == todayKey()) {
                p.getInt(KEY_STEP_TODAY, 0)
            } else {
                0
            }
            val stepSrc = p.getString(KEY_STEP_SOURCE, if (isStepSensorAvailable(appCtx)) "step_counter" else "unavailable")
                ?: "unavailable"
            val samples = loadLocationSamples(appCtx)
            val report = NightlyInsightAnalyzer.analyze(
                nowMs = System.currentTimeMillis(),
                dailySteps = steps,
                stepSource = stepSrc,
                samples = samples
            )
            p.edit().putString(KEY_LAST_REPORT, report.toJson().toString()).apply()
            if (isEnabled(appCtx)) {
                scheduleNextNightlyRun(appCtx)
            }
            onComplete?.invoke(buildStatusJson(appCtx))
        }
    }

    @JvmStatic
    fun clearAllData(context: Context): JSONObject {
        val appCtx = context.applicationContext
        cancelScheduledRun(appCtx)
        stopBackgroundLocationUpdates(appCtx)
        prefs(appCtx).edit().clear().apply()
        return buildStatusJson(appCtx)
    }

    @JvmStatic
    fun buildStatusJson(context: Context): JSONObject {
        val appCtx = context.applicationContext
        val p = prefs(appCtx)
        val enabled = isEnabled(appCtx)
        val nowMs = System.currentTimeMillis()
        val nextRunAt = NightlyInsightAnalyzer.computeNextRunMillis(nowMs)
        val samples = loadLocationSamples(appCtx)
        val lastReportRaw = p.getString(KEY_LAST_REPORT, null)
        val lastReportObj = try {
            if (!lastReportRaw.isNullOrBlank()) JSONObject(lastReportRaw) else null
        } catch (_: Exception) {
            null
        }
        val todaySteps = if (p.getString(KEY_STEP_DATE, "") == todayKey()) {
            p.getInt(KEY_STEP_TODAY, 0)
        } else {
            0
        }
        return JSONObject().apply {
            put("enabled", enabled)
            put("scheduleText", "每晚 23:00")
            put("nextRunAtMs", nextRunAt)
            put("activityGranted", hasActivityPermission(appCtx))
            put("fgLocationGranted", hasForegroundLocationPermission(appCtx))
            put("bgLocationGranted", hasBackgroundLocationPermission(appCtx))
            put("stepSensorAvailable", isStepSensorAvailable(appCtx))
            put("todaySteps", todaySteps)
            put("locationSampleCount", samples.size)
            if (lastReportObj != null) {
                put("lastReport", lastReportObj)
            }
        }
    }
}
