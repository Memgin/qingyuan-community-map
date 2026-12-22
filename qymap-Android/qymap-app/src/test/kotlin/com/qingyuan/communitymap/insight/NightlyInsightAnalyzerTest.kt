package com.qingyuan.communitymap.insight

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class NightlyInsightAnalyzerTest {

    private val tz = TimeZone.getTimeZone("Asia/Shanghai")

    @Test
    fun computeNextRunMillis_before23h_schedulesToday2300() {
        val cal = Calendar.getInstance(tz).apply {
            set(2026, Calendar.DECEMBER, 22, 15, 30, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val next = NightlyInsightAnalyzer.computeNextRunMillis(cal.timeInMillis, tz)
        val out = Calendar.getInstance(tz).apply { timeInMillis = next }
        assertEquals(2026, out.get(Calendar.YEAR))
        assertEquals(Calendar.DECEMBER, out.get(Calendar.MONTH))
        assertEquals(22, out.get(Calendar.DAY_OF_MONTH))
        assertEquals(23, out.get(Calendar.HOUR_OF_DAY))
        assertEquals(0, out.get(Calendar.MINUTE))
    }

    @Test
    fun computeNextRunMillis_atOrAfter23h_schedulesTomorrow2300() {
        val cal = Calendar.getInstance(tz).apply {
            set(2026, Calendar.DECEMBER, 22, 23, 0, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val next = NightlyInsightAnalyzer.computeNextRunMillis(cal.timeInMillis, tz)
        val out = Calendar.getInstance(tz).apply { timeInMillis = next }
        assertEquals(23, out.get(Calendar.DAY_OF_MONTH))
        assertEquals(23, out.get(Calendar.HOUR_OF_DAY))
        assertEquals(0, out.get(Calendar.MINUTE))
    }

    @Test
    fun analyze_lowStepsAndBeijiangSamples_infersLessWalkAndJiangjing() {
        val sampleTime = Calendar.getInstance(tz).apply {
            set(2026, Calendar.DECEMBER, 22, 15, 0, 0)
        }.timeInMillis
        val samples = listOf(
            NightlyInsightAnalyzer.LocationSample(23.6861, 113.0592, sampleTime, 15f, "passive"),
            NightlyInsightAnalyzer.LocationSample(23.6858, 113.0588, sampleTime + 600_000, 12f, "passive"),
            NightlyInsightAnalyzer.LocationSample(23.6865, 113.0595, sampleTime + 1_200_000, 18f, "passive")
        )
        val report = NightlyInsightAnalyzer.analyze(
            nowMs = sampleTime + 3_600_000,
            dailySteps = 2100,
            stepSource = "step_counter",
            samples = samples,
            timeZone = tz
        )
        assertEquals("轻松漫步", report.walkingStyle)
        assertEquals("北江沿岸", report.topAreaName)
        assertEquals("午后出行较多", report.activePeriod)
        assertEquals(3, report.locationSampleCount)
        assertTrue(report.suggestions.any { it.tag == "少走路" && it.category == "health" })
        assertTrue(report.suggestions.any { it.tag == "江景" && it.category == "geo" })

        val roundTrip = NightlyInsightAnalyzer.NightlyAnalysisReport.fromJson(report.toJson())
        assertNotNull(roundTrip)
        assertEquals(report.topAreaName, roundTrip!!.topAreaName)
        assertEquals(report.suggestions.size, roundTrip.suggestions.size)
    }

    @Test
    fun analyze_highStepsAndNoSamples_honestlyReportsNoLocationSamples() {
        val now = Calendar.getInstance(tz).apply {
            set(2026, Calendar.DECEMBER, 22, 23, 0, 0)
        }.timeInMillis
        val report = NightlyInsightAnalyzer.analyze(
            nowMs = now,
            dailySteps = 11200,
            stepSource = "step_counter",
            samples = emptyList(),
            timeZone = tz
        )
        assertEquals("热爱徒步", report.walkingStyle)
        assertEquals(0, report.locationSampleCount)
        assertEquals("暂无位置样本", report.topAreaName)
        assertTrue(report.suggestions.any { it.tag == "爬山" && it.category == "health" })
    }
}
