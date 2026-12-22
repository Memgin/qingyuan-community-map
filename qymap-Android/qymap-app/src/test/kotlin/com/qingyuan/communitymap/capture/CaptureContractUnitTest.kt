package com.qingyuan.communitymap.capture

import com.qingyuan.communitymap.security.WebSecurityPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * v3.6.1-rc2 JVM 单元测试：校验选图/降采样契约与扩展资源安全白名单（含新增 v35/review.js）。
 */
class CaptureContractUnitTest {

    @Test
    fun imageDownsamplerComputesPowerOfTwoSampleSize() {
        assertEquals(1, ImageDownsampler.sampleSizeFor(800, 600, 2048))
        assertEquals(2, ImageDownsampler.sampleSizeFor(4096, 3072, 2048))
        assertEquals(4, ImageDownsampler.sampleSizeFor(8192, 6144, 2048))
        assertEquals(1, ImageDownsampler.sampleSizeFor(0, 0, 2048))
    }

    @Test
    fun mediaPickerContractMatchesAllowedMimeTypesAndLimit() {
        assertTrue("image/jpeg" in MediaPickerContract.allowedTypes)
        assertTrue("image/png" in MediaPickerContract.allowedTypes)
        assertTrue("image/webp" in MediaPickerContract.allowedTypes)
        assertTrue("image/heic" in MediaPickerContract.allowedTypes)
        assertFalse("application/pdf" in MediaPickerContract.allowedTypes)
        assertEquals(12L * 1024L * 1024L, MediaPickerContract.MAX_BYTES)
        assertEquals(2048, MediaPickerContract.OCR_MAX_DIMENSION)
    }

    @Test
    fun webSecurityPolicyAllowsNewV35ReviewAssetAndBlocksTraversal() {
        val reviewKey = WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey(
            "/__lumina__/extensions/v35/review.js"
        )
        assertEquals("extensions/v35/review.js", reviewKey)

        val traversal = WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey(
            "/__lumina__/extensions/../www/app.js"
        )
        assertNull("目录穿越路径必须被拒绝", traversal)
    }
}
