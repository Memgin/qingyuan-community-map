package com.qingyuan.communitymap.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpotDataNormalizerTest {

    @Test
    fun `verified Qingyuan landmarks match GCJ-02 coordinate bounds and order`() {
        // 三个有可靠来源的清远真实地点（来自 remote-seed.js 线上数据库快照，GCJ-02 坐标系）
        // 1. ID=92 燃野烤肉(杨巢围店): lat=23.743922, lng=113.105
        // 2. ID=88 清远长隆度假区: lat=23.574046, lng=113.161845
        // 3. ID=87 美林湖: lat=23.496971, lng=113.036209
        assertTrue(SpotDataNormalizer.isWithinQingyuanBounds(23.743922, 113.105))
        assertTrue(SpotDataNormalizer.isWithinQingyuanBounds(23.574046, 113.161845))
        assertTrue(SpotDataNormalizer.isWithinQingyuanBounds(23.496971, 113.036209))

        // 验证经纬度颠倒时（把经度 113 当作纬度）必须被拒绝
        assertFalse(SpotDataNormalizer.isValidCoordinate(113.105, 23.743922))
        assertFalse(SpotDataNormalizer.isWithinQingyuanBounds(22.543, 114.057)) // 深圳坐标不在清远提交范围内
    }

    @Test
    fun `parseTags handles null empty invalid and json array strings`() {
        assertEquals(emptyList<String>(), SpotDataNormalizer.parseTags(null))
        assertEquals(emptyList<String>(), SpotDataNormalizer.parseTags(""))
        assertEquals(emptyList<String>(), SpotDataNormalizer.parseTags("not-json"))
        assertEquals(
            listOf("早茶", "江景"),
            SpotDataNormalizer.parseTags("""["早茶", "江景", "早茶", " "]""")
        )
    }

    @Test
    fun `resolveImageUrl normalizes relative paths and null values`() {
        assertNull(SpotDataNormalizer.resolveImageUrl(null))
        assertNull(SpotDataNormalizer.resolveImageUrl(""))
        assertNull(SpotDataNormalizer.resolveImageUrl("null"))
        assertEquals(
            "https://qymap.pages.dev/api/images/abc.jpg",
            SpotDataNormalizer.resolveImageUrl("/api/images/abc.jpg")
        )
        assertEquals(
            "https://qymap.pages.dev/assets/first-map-v1.jpg",
            SpotDataNormalizer.resolveImageUrl("assets/first-map-v1.jpg")
        )
    }

    @Test
    fun `parseAndDedupeSpots deduplicates across pages and flags invalid coordinates`() {
        val page1 = """
            {
              "total": 3,
              "page": 1,
              "limit": 2,
              "data": [
                {"id": 92, "name": "燃野烤肉", "category": "food", "lat": 23.743922, "lng": 113.105, "tags": "[\"漂亮饭\"]", "image_url": "/api/images/92.jpg"},
                {"id": 88, "name": "清远长隆度假区", "category": "scenic", "lat": 23.574046, "lng": 113.161845, "tags": null}
              ]
            }
        """.trimIndent()
        val page2 = """
            {
              "total": 3,
              "page": 2,
              "limit": 2,
              "data": [
                {"id": 88, "name": "重复清远长隆", "category": "scenic", "lat": 23.574046, "lng": 113.161845},
                {"id": 999, "name": "坐标损坏点位", "category": "scenic", "lat": "invalid", "lng": 999}
              ]
            }
        """.trimIndent()
        val brokenPage = "<html>502 Bad Gateway</html>"

        val spots = SpotDataNormalizer.parseAndDedupeSpots(listOf(page1, page2, brokenPage))
        assertEquals(3, spots.size)

        assertEquals("92", spots[0].id)
        assertTrue(spots[0].locationVerified)
        assertEquals(listOf("漂亮饭"), spots[0].tags)
        assertEquals("https://qymap.pages.dev/api/images/92.jpg", spots[0].imageUrl)

        assertEquals("88", spots[1].id)
        assertEquals("清远长隆度假区", spots[1].name) // 保留首次出现的有效记录

        assertEquals("999", spots[2].id)
        assertFalse(spots[2].locationVerified)
        assertNull(spots[2].lat)
    }
}
