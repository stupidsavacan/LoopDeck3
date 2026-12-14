package com.loopdeck3.app;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure rules for the in-app updater (no Android APIs, unit-tested).
 * Mirrors the release workflow: tag signed-apk-RUN-ATTEMPT, asset
 * LoopDeck3-signed-release-RUN-ATTEMPT.apk, versionCode 3000 + RUN * 100 + ATTEMPT
 * (scripts/android-version.mjs).
 */
final class UpdateRules {
    static final String REPOSITORY = "stupidsavacan/LoopDeck3";
    static final String LATEST_RELEASE_API = "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
    static final String SUMS_ASSET = "SHA256SUMS.txt";
    static final long MAX_APK_BYTES = 64L * 1024 * 1024;
    static final int MAX_SUMS_BYTES = 16 * 1024;

    private static final Pattern TAG = Pattern.compile("^signed-apk-([1-9][0-9]{0,6})-([1-9][0-9]?)$");
    private static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final String[] REDIRECT_HOSTS = {
            "github.com",
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com"
    };

    private UpdateRules() {
    }

    /** versionCode the release workflow gave the APK of this tag, or -1 if the tag is not a release tag. */
    static long versionCodeForTag(String tag) {
        if (tag == null) return -1;
        Matcher matcher = TAG.matcher(tag);
        if (!matcher.matches()) return -1;
        long run = Long.parseLong(matcher.group(1));
        long attempt = Long.parseLong(matcher.group(2));
        long code = 3000L + run * 100L + attempt;
        return code > 2_100_000_000L ? -1 : code;
    }

    static String apkAssetName(String tag) {
        return "LoopDeck3-signed-release-" + tag.substring("signed-apk-".length()) + ".apk";
    }

    static boolean isNewer(long remoteVersionCode, long installedVersionCode) {
        return remoteVersionCode > installedVersionCode;
    }

    /** Only the asset of this repository's release with exactly this tag and name. */
    static boolean isReleaseAssetUrl(String url, String tag, String assetName) {
        return url != null && url.equals("https://github.com/" + REPOSITORY + "/releases/download/" + tag + "/" + assetName);
    }

    /** github.com may redirect release downloads only to GitHub's asset hosts, over HTTPS. */
    static boolean isAllowedDownloadHop(String url) {
        try {
            URI uri = new URI(url);
            if (!"https".equals(uri.getScheme()) || uri.getUserInfo() != null) return false;
            if (uri.getPort() != -1 && uri.getPort() != 443) return false;
            String host = uri.getHost();
            if (host == null) return false;
            host = host.toLowerCase(Locale.ROOT);
            for (String allowed : REDIRECT_HOSTS) {
                if (allowed.equals(host)) return true;
            }
            return false;
        } catch (Exception error) {
            return false;
        }
    }

    /** SHA-256 (lowercase hex) for filename in sha256sum output, or null. */
    static String sha256For(String sums, String filename) {
        if (sums == null || filename == null) return null;
        String found = null;
        for (String rawLine : sums.split("\n")) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            String[] parts = line.split("\\s+", 2);
            if (parts.length != 2) continue;
            String name = parts[1].startsWith("*") ? parts[1].substring(1) : parts[1];
            if (!name.equals(filename)) continue;
            String hash = parts[0].toLowerCase(Locale.ROOT);
            if (!HEX64.matcher(hash).matches()) return null;
            if (found != null && !found.equals(hash)) return null;
            found = hash;
        }
        return found;
    }

    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }
}
