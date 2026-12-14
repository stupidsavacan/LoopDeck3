package com.loopdeck3.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UpdateRulesTest {
    private static final String HASH = times('a');
    private static final String OTHER_HASH = times('b');

    private static String times(char c) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < 64; i++) out.append(c);
        return out.toString();
    }

    @Test
    public void versionCodeMatchesReleaseWorkflow() {
        // scripts/android-version.mjs: 3000 + run * 100 + attempt
        assertEquals(8001, UpdateRules.versionCodeForTag("signed-apk-50-1"));
        assertEquals(3000 + 123 * 100 + 12, UpdateRules.versionCodeForTag("signed-apk-123-12"));
    }

    @Test
    public void rejectsOtherTags() {
        assertEquals(-1, UpdateRules.versionCodeForTag(null));
        assertEquals(-1, UpdateRules.versionCodeForTag("v1.0"));
        assertEquals(-1, UpdateRules.versionCodeForTag("signed-apk-0-1"));
        assertEquals(-1, UpdateRules.versionCodeForTag("signed-apk-5-0"));
        assertEquals(-1, UpdateRules.versionCodeForTag("signed-apk-5-100"));
        assertEquals(-1, UpdateRules.versionCodeForTag("signed-apk-5-1-x"));
        assertEquals(-1, UpdateRules.versionCodeForTag("signed-apk-99999999-1"));
    }

    @Test
    public void apkAssetNameMatchesReleaseWorkflow() {
        assertEquals("LoopDeck3-signed-release-50-1.apk", UpdateRules.apkAssetName("signed-apk-50-1"));
    }

    @Test
    public void newerOnlyWhenGreater() {
        assertTrue(UpdateRules.isNewer(8101, 8001));
        assertFalse(UpdateRules.isNewer(8001, 8001));
        assertFalse(UpdateRules.isNewer(7901, 8001));
    }

    @Test
    public void releaseAssetUrlMustBeThisRepositoryAndTag() {
        String tag = "signed-apk-50-1";
        String name = "LoopDeck3-signed-release-50-1.apk";
        assertTrue(UpdateRules.isReleaseAssetUrl(
                "https://github.com/stupidsavacan/LoopDeck3/releases/download/signed-apk-50-1/LoopDeck3-signed-release-50-1.apk", tag, name));
        assertFalse(UpdateRules.isReleaseAssetUrl(
                "https://github.com/someone/LoopDeck3/releases/download/signed-apk-50-1/LoopDeck3-signed-release-50-1.apk", tag, name));
        assertFalse(UpdateRules.isReleaseAssetUrl(
                "https://github.com/stupidsavacan/LoopDeck3/releases/download/signed-apk-49-1/LoopDeck3-signed-release-50-1.apk", tag, name));
        assertFalse(UpdateRules.isReleaseAssetUrl(
                "http://github.com/stupidsavacan/LoopDeck3/releases/download/signed-apk-50-1/LoopDeck3-signed-release-50-1.apk", tag, name));
        assertFalse(UpdateRules.isReleaseAssetUrl(null, tag, name));
    }

    @Test
    public void downloadsStayOnGitHubOverHttps() {
        assertTrue(UpdateRules.isAllowedDownloadHop("https://github.com/stupidsavacan/LoopDeck3/releases/download/x/y.apk"));
        assertTrue(UpdateRules.isAllowedDownloadHop("https://release-assets.githubusercontent.com/github-production-release-asset/1?sig=abc"));
        assertTrue(UpdateRules.isAllowedDownloadHop("https://objects.githubusercontent.com/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("http://github.com/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("https://evil.example/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("https://github.com.evil.example/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("https://user@github.com/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("https://github.com:8443/x"));
        assertFalse(UpdateRules.isAllowedDownloadHop("not a url"));
    }

    @Test
    public void readsSha256SumsOutput() {
        String sums = HASH + "  LoopDeck3-signed-release-50-1.apk\n"
                + OTHER_HASH + "  LoopDeck3-single-50-1.html\n";
        assertEquals(HASH, UpdateRules.sha256For(sums, "LoopDeck3-signed-release-50-1.apk"));
        assertEquals(HASH, UpdateRules.sha256For(HASH.toUpperCase() + " *app.apk\r\n", "app.apk"));
        assertNull(UpdateRules.sha256For(sums, "other.apk"));
        assertNull(UpdateRules.sha256For("short  app.apk\n", "app.apk"));
        assertNull(UpdateRules.sha256For(HASH + "  app.apk\n" + OTHER_HASH + "  app.apk\n", "app.apk"));
        assertNull(UpdateRules.sha256For(null, "app.apk"));
    }

    @Test
    public void hexIsLowercase() {
        assertEquals("00ff10", UpdateRules.hex(new byte[]{0, (byte) 0xff, 0x10}));
    }
}
