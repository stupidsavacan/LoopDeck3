package com.loopdeck3.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

/**
 * In-app update from this repository's GitHub Releases (the release workflow's Latest).
 * Checks at most once a day on launch, or when the user taps 更新を確認 at the bottom of the
 * 教材 tab (through {@link Bridge}); downloads only when the user agrees; verifies
 * SHA256SUMS.txt, package name, versionCode and the signing certificate before handing
 * the APK to Android's installer (which checks the signature again).
 * Only the signed release app (com.loopdeck3.app) updates itself; debug and QA builds never do.
 */
final class AppUpdater {
    private static final String RELEASE_PACKAGE = "com.loopdeck3.app";
    private static final String PREFS = "loopdeck.updater";
    private static final String KEY_LAST_CHECK = "lastCheckMs";
    private static final long AUTO_CHECK_INTERVAL_MS = 24L * 60 * 60 * 1000;
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final int MAX_API_BYTES = 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final String USER_AGENT = "LoopDeck3-Android-Updater";
    private static final String UPDATE_DIR = "updates";
    private static final String APK_FILE = "loopdeck3-update.apk";

    private static final class Release {
        final String tag;
        final long versionCode;
        final String apkName;
        final String apkUrl;
        final long apkSize;
        final String sumsUrl;

        Release(String tag, long versionCode, String apkName, String apkUrl, long apkSize, String sumsUrl) {
            this.tag = tag;
            this.versionCode = versionCode;
            this.apkName = apkName;
            this.apkUrl = apkUrl;
            this.apkSize = apkSize;
            this.sumsUrl = sumsUrl;
        }
    }

    private interface Progress {
        void onPercent(int percent);
    }

    private final Activity activity;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean disposed = false;
    private boolean busy = false;
    private File readyApk;
    private boolean awaitingInstallPermission = false;

    AppUpdater(Activity activity) {
        this.activity = activity;
    }

    /** Exposed to the bundled page as window.LoopDeckUpdate (release app only). */
    final class Bridge {
        @JavascriptInterface
        public void checkForUpdate() {
            activity.runOnUiThread(() -> {
                if (alive()) check(true);
            });
        }

        @JavascriptInterface
        public String installedVersion() {
            try {
                PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
                return info.versionName == null ? "" : info.versionName;
            } catch (Exception error) {
                return "";
            }
        }
    }

    static boolean isSupported(Context context) {
        return !BuildConfig.DEBUG && RELEASE_PACKAGE.equals(context.getPackageName());
    }

    /** Called from onCreate: removes leftovers and checks GitHub at most once a day. */
    void checkOnLaunch() {
        if (!isSupported(activity)) return;
        deleteDownloads();
        SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        long last = prefs.getLong(KEY_LAST_CHECK, 0L);
        if (last <= now && now - last < AUTO_CHECK_INTERVAL_MS) return;
        check(false);
    }

    /** Called from onResume: continues the install after the user allowed installs from this app. */
    void onResume() {
        if (!awaitingInstallPermission || readyApk == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) return;
        awaitingInstallPermission = false;
        install(readyApk);
    }

    void dispose() {
        disposed = true;
        worker.shutdownNow();
        mainHandler.removeCallbacksAndMessages(null);
    }

    private boolean alive() {
        return !disposed && !activity.isFinishing() && !activity.isDestroyed();
    }

    private void onMain(Runnable action) {
        mainHandler.post(() -> {
            if (alive()) action.run();
        });
    }

    /** manual: the user asked, so say what happened (latest / failed); the launch check stays silent. */
    private void check(boolean manual) {
        if (busy) {
            if (manual) Toast.makeText(activity, "確認中です。しばらくお待ちください。", Toast.LENGTH_SHORT).show();
            return;
        }
        busy = true;
        if (manual) Toast.makeText(activity, "更新を確認しています…", Toast.LENGTH_SHORT).show();
        worker.execute(() -> {
            try {
                Release release = fetchLatestRelease();
                activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                        .edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply();
                long installed = installedVersionCode();
                onMain(() -> {
                    busy = false;
                    if (release != null && UpdateRules.isNewer(release.versionCode, installed)) {
                        offer(release);
                    } else if (manual) {
                        Toast.makeText(activity, "最新版です。", Toast.LENGTH_LONG).show();
                    }
                });
            } catch (Exception error) {
                // Offline or GitHub unavailable: the launch check tries again on a later day, silently.
                onMain(() -> {
                    busy = false;
                    if (manual) Toast.makeText(activity, "更新を確認できませんでした。通信環境を確認して、もう一度お試しください。", Toast.LENGTH_LONG).show();
                });
            }
        });
    }

    private void offer(Release release) {
        String build = release.tag.substring("signed-apk-".length()).replace('-', '.');
        new AlertDialog.Builder(activity)
                .setTitle("新しいバージョンがあります")
                .setMessage("LoopDeck3 build " + build + " が公開されています。今すぐ更新しますか？\n学習データと設定はそのまま残ります。")
                .setPositiveButton("更新する", (dialog, which) -> download(release))
                .setNegativeButton("あとで", null)
                .show();
    }

    private void download(Release release) {
        if (busy) return;
        busy = true;
        AlertDialog progress = new AlertDialog.Builder(activity)
                .setTitle("更新をダウンロード中")
                .setMessage("0%")
                .setCancelable(false)
                .show();
        worker.execute(() -> {
            try {
                String sums = new String(fetch(release.sumsUrl, UpdateRules.MAX_SUMS_BYTES), StandardCharsets.UTF_8);
                String expectedSha = UpdateRules.sha256For(sums, release.apkName);
                if (expectedSha == null) throw new IOException("SHA256SUMS.txt にAPKの記載がありません");
                File apk = downloadApk(release, percent -> onMain(() -> progress.setMessage(percent + "%")));
                String actualSha = sha256(apk);
                if (!expectedSha.equals(actualSha)) {
                    deleteQuietly(apk);
                    throw new IOException("ファイルのハッシュが一致しません");
                }
                verifyArchive(apk, release.versionCode);
                onMain(() -> {
                    busy = false;
                    progress.dismiss();
                    readyApk = apk;
                    install(apk);
                });
            } catch (Exception error) {
                deleteDownloads();
                String reason = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
                onMain(() -> {
                    busy = false;
                    progress.dismiss();
                    new AlertDialog.Builder(activity)
                            .setTitle("更新できませんでした")
                            .setMessage(reason + "\n通信環境を確認して、教材タブの一番下の「更新を確認」からもう一度お試しください。")
                            .setPositiveButton("OK", null)
                            .show();
                });
            }
        });
    }

    private void install(File apk) {
        if (!apk.isFile()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            // Android 6 cannot hand app-private files to the installer: open the release page instead.
            openReleasePage();
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(activity)
                    .setTitle("インストールの許可が必要です")
                    .setMessage("次の画面で「この提供元のアプリを許可」をオンにして、戻ってきてください。続けて更新が始まります。")
                    .setPositiveButton("設定を開く", (dialog, which) -> {
                        awaitingInstallPermission = true;
                        try {
                            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + activity.getPackageName())));
                        } catch (Exception error) {
                            awaitingInstallPermission = false;
                            Toast.makeText(activity, "設定を開けませんでした。", Toast.LENGTH_LONG).show();
                        }
                    })
                    .setNegativeButton("あとで", null)
                    .show();
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(intent);
        } catch (Exception error) {
            Toast.makeText(activity, "インストール画面を開けませんでした。", Toast.LENGTH_LONG).show();
        }
    }

    private void openReleasePage() {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://github.com/" + UpdateRules.REPOSITORY + "/releases/latest")));
        } catch (Exception error) {
            Toast.makeText(activity, "ブラウザを開けませんでした。", Toast.LENGTH_LONG).show();
        }
    }

    // ---- network (worker thread) ----

    private Release fetchLatestRelease() throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(UpdateRules.LATEST_RELEASE_API).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
        connection.setReadTimeout(READ_TIMEOUT_MS);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        connection.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
        connection.setRequestProperty("User-Agent", USER_AGENT);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode());
            JSONObject json = new JSONObject(new String(readLimited(connection.getInputStream(), MAX_API_BYTES), StandardCharsets.UTF_8));
            if (json.optBoolean("draft") || json.optBoolean("prerelease")) return null;
            String tag = json.optString("tag_name");
            long versionCode = UpdateRules.versionCodeForTag(tag);
            if (versionCode < 0) return null;
            String apkName = UpdateRules.apkAssetName(tag);
            String apkUrl = null;
            String sumsUrl = null;
            long apkSize = -1;
            JSONArray assets = json.optJSONArray("assets");
            for (int i = 0; assets != null && i < assets.length(); i++) {
                JSONObject asset = assets.getJSONObject(i);
                String name = asset.optString("name");
                String url = asset.optString("browser_download_url");
                if (apkName.equals(name) && UpdateRules.isReleaseAssetUrl(url, tag, name)) {
                    apkUrl = url;
                    apkSize = asset.optLong("size", -1);
                } else if (UpdateRules.SUMS_ASSET.equals(name) && UpdateRules.isReleaseAssetUrl(url, tag, name)) {
                    sumsUrl = url;
                }
            }
            if (apkUrl == null || sumsUrl == null || apkSize <= 0 || apkSize > UpdateRules.MAX_APK_BYTES) return null;
            return new Release(tag, versionCode, apkName, apkUrl, apkSize, sumsUrl);
        } finally {
            connection.disconnect();
        }
    }

    /** Opens a GitHub release download, following redirects only to GitHub's asset hosts. */
    private HttpURLConnection openDownload(String startUrl) throws IOException {
        String url = startUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!UpdateRules.isAllowedDownloadHop(url)) throw new IOException("許可されていない取得先です");
            HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestProperty("User-Agent", USER_AGENT);
            int code = connection.getResponseCode();
            if (code == 200) return connection;
            String location = connection.getHeaderField("Location");
            connection.disconnect();
            if (code < 300 || code > 399 || location == null) throw new IOException("HTTP " + code);
            try {
                url = new URI(url).resolve(location).toString();
            } catch (Exception error) {
                throw new IOException("転送先が不正です");
            }
        }
        throw new IOException("転送が多すぎます");
    }

    private byte[] fetch(String url, int maxBytes) throws IOException {
        HttpURLConnection connection = openDownload(url);
        try {
            return readLimited(connection.getInputStream(), maxBytes);
        } finally {
            connection.disconnect();
        }
    }

    private File downloadApk(Release release, Progress progress) throws IOException {
        File dir = new File(activity.getCacheDir(), UPDATE_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("保存先を作れませんでした");
        File apk = new File(dir, APK_FILE);
        HttpURLConnection connection = openDownload(release.apkUrl);
        long written = 0;
        int lastPercent = -1;
        try (InputStream input = connection.getInputStream(); OutputStream output = new FileOutputStream(apk)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                if (disposed) throw new IOException("中止しました");
                written += read;
                if (written > release.apkSize) throw new IOException("ファイルの大きさが一致しません");
                output.write(buffer, 0, read);
                int percent = (int) (written * 100 / release.apkSize);
                if (percent != lastPercent) {
                    lastPercent = percent;
                    progress.onPercent(percent);
                }
            }
        } catch (IOException error) {
            deleteQuietly(apk);
            throw error;
        } finally {
            connection.disconnect();
        }
        if (written != release.apkSize) {
            deleteQuietly(apk);
            throw new IOException("ダウンロードが途中で切れました");
        }
        return apk;
    }

    private static byte[] readLimited(InputStream input, int maxBytes) throws IOException {
        try (InputStream in = input) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (out.size() + read > maxBytes) throw new IOException("応答が大きすぎます");
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    // ---- verification ----

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new java.io.FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) digest.update(buffer, 0, read);
        }
        return UpdateRules.hex(digest.digest());
    }

    private long installedVersionCode() throws PackageManager.NameNotFoundException {
        PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        return versionCodeOf(info);
    }

    @SuppressWarnings("deprecation")
    private static long versionCodeOf(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    /** The downloaded APK must be this app, the advertised version, and signed with the installed app's key. */
    @SuppressWarnings("deprecation")
    private void verifyArchive(File apk, long expectedVersionCode) throws Exception {
        PackageManager pm = activity.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null) throw new IOException("APKを読み取れませんでした");
        if (!activity.getPackageName().equals(archive.packageName)) throw new IOException("別のアプリのAPKです");
        if (versionCodeOf(archive) != expectedVersionCode) throw new IOException("バージョン番号が一致しません");
        PackageInfo installed = pm.getPackageInfo(activity.getPackageName(), flags);
        Set<String> installedSigners = signerDigests(installed, true);
        Set<String> archiveSigners = signerDigests(archive, false);
        // Some Android versions return no certificates for an archive; Android's installer
        // still refuses an update signed with another key, so only compare when both are known.
        if (archiveSigners.isEmpty()) return;
        if (installedSigners.isEmpty() || !archiveSigners.containsAll(installedSigners)) {
            throw new IOException("署名が一致しません");
        }
    }

    /** SHA-256 of signing certificates. For the new APK, its rotation history counts too. */
    @SuppressWarnings("deprecation")
    private static Set<String> signerDigests(PackageInfo info, boolean currentOnly) throws Exception {
        Signature[] signatures;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            SigningInfo signing = info.signingInfo;
            if (signing == null) return new HashSet<>();
            if (signing.hasMultipleSigners()) {
                signatures = signing.getApkContentsSigners();
            } else {
                Signature[] history = signing.getSigningCertificateHistory();
                signatures = currentOnly && history != null && history.length > 0
                        ? new Signature[]{history[history.length - 1]}
                        : history;
            }
        } else {
            signatures = info.signatures;
        }
        Set<String> digests = new HashSet<>();
        if (signatures == null) return digests;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        for (Signature signature : signatures) {
            digests.add(UpdateRules.hex(digest.digest(signature.toByteArray())).toLowerCase(Locale.ROOT));
        }
        return digests;
    }

    // ---- files ----

    private void deleteDownloads() {
        File dir = new File(activity.getCacheDir(), UPDATE_DIR);
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) deleteQuietly(file);
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists() && !file.delete()) file.deleteOnExit();
    }
}
