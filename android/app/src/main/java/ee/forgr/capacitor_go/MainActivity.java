package ee.forgr.capacitor_go;

import android.content.DialogInterface;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import androidx.appcompat.app.AlertDialog;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String NATIVE_CONFIRMED_PREVIEW_PARAM = "nativeConfirmedPreview";
    private static final String PREVIEW_BUNDLE_PATH = "/preview/bundle";
    private static final String PREVIEW_CHANNEL_PATH = "/preview/channel";

    private boolean previewConfirmationVisible = false;
    private Intent pendingPreviewIntent;
    private Intent dialogPreviewIntent;
    private AlertDialog previewConfirmationDialog;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Intent launchIntent = getIntent();
        if (isPreviewDeepLinkIntent(launchIntent)) {
            pendingPreviewIntent = new Intent(launchIntent);
            setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER));
        } else {
            setIntent(stripUntrustedNativeConfirmedPreview(launchIntent));
        }

        super.onCreate(savedInstanceState);

        if (pendingPreviewIntent != null) {
            showPreviewConfirmation(pendingPreviewIntent);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (isPreviewDeepLinkIntent(intent)) {
            if (previewConfirmationVisible) {
                return;
            }

            pendingPreviewIntent = new Intent(intent);
            showPreviewConfirmation(pendingPreviewIntent);
            return;
        }

        super.onNewIntent(stripUntrustedNativeConfirmedPreview(intent));
    }

    @Override
    public void onDestroy() {
        dismissPreviewConfirmationDialog();
        super.onDestroy();
    }

    private void showPreviewConfirmation(Intent intent) {
        if (previewConfirmationVisible) {
            return;
        }

        previewConfirmationVisible = true;
        dialogPreviewIntent = new Intent(intent);
        final Intent confirmationIntent = dialogPreviewIntent;
        runOnUiThread(() -> {
            Uri previewUri = confirmationIntent.getData();
            previewConfirmationDialog = new AlertDialog.Builder(this)
                .setTitle("Load preview?")
                .setMessage(previewConfirmationMessage(previewUri))
                .setNegativeButton("No", null)
                .setPositiveButton("Load preview", this::confirmPreviewFromDialog)
                .setOnCancelListener(this::onPreviewDialogCancelled)
                .setOnDismissListener(this::onPreviewDialogDismissed)
                .create();
            previewConfirmationDialog.show();
        });
    }

    private void confirmPreviewFromDialog(DialogInterface dialog, int which) {
        if (dialog == null && which != DialogInterface.BUTTON_POSITIVE) {
            return;
        }

        confirmPreviewIntent(dialogPreviewIntent);
    }

    private void onPreviewDialogCancelled(DialogInterface dialog) {
        if (dialog == null && !previewConfirmationVisible) {
            return;
        }

        cancelPreviewConfirmation();
    }

    private void onPreviewDialogDismissed(DialogInterface dialog) {
        if (dialog == null && !previewConfirmationVisible) {
            return;
        }

        cancelPreviewConfirmation();
    }

    private void dismissPreviewConfirmationDialog() {
        AlertDialog dialog = previewConfirmationDialog;
        previewConfirmationDialog = null;
        if (dialog != null && dialog.isShowing()) {
            dialog.dismiss();
        }
    }

    private void cancelPreviewConfirmation() {
        dismissPreviewConfirmationDialog();
        pendingPreviewIntent = null;
        dialogPreviewIntent = null;
        previewConfirmationVisible = false;
    }

    private void confirmPreviewIntent(Intent intent) {
        dismissPreviewConfirmationDialog();
        pendingPreviewIntent = null;
        dialogPreviewIntent = null;
        previewConfirmationVisible = false;
        if (intent == null) {
            return;
        }

        Intent confirmedIntent = withNativeConfirmedPreview(intent);
        setIntent(confirmedIntent);
        super.onNewIntent(confirmedIntent);
    }

    private Intent withNativeConfirmedPreview(Intent intent) {
        Intent confirmedIntent = new Intent(intent);
        Uri previewUri = canonicalizePreviewUri(confirmedIntent.getData());
        if (previewUri != null) {
            Uri.Builder builder = previewUri.buildUpon().clearQuery();
            for (String name : previewUri.getQueryParameterNames()) {
                if (NATIVE_CONFIRMED_PREVIEW_PARAM.equals(name)) {
                    continue;
                }
                for (String value : previewUri.getQueryParameters(name)) {
                    builder.appendQueryParameter(name, value);
                }
            }
            confirmedIntent.setData(builder.appendQueryParameter(NATIVE_CONFIRMED_PREVIEW_PARAM, "1").build());
        }
        return confirmedIntent;
    }

    private boolean isPreviewDeepLinkIntent(Intent intent) {
        return intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && isPreviewDeepLink(intent.getData());
    }

    private boolean isPreviewDeepLink(Uri uri) {
        if (uri == null) {
            return false;
        }

        String path = previewPath(uri);
        return path != null
            && (PREVIEW_BUNDLE_PATH.equals(path) || PREVIEW_CHANNEL_PATH.equals(path));
    }

    private String previewPath(Uri uri) {
        if (uri == null) {
            return null;
        }

        if ("capgo".equals(uri.getScheme())) {
            CapgoAuthorityPath authorityPath = rawCapgoAuthorityPath(uri.toString());
            if (authorityPath == null) {
                String host = uri.getHost() == null ? "" : uri.getHost();
                String path = uri.getPath() == null ? "" : uri.getPath();
                return normalizePreviewPath("/" + host + path);
            }

            String host = (authorityPath.host.contains(":") || authorityPath.host.contains("@")) && uri.getHost() != null
                ? uri.getHost()
                : authorityPath.host;
            String hostPath = host.isEmpty()
                ? (authorityPath.path.isEmpty() ? "/" : authorityPath.path)
                : "/" + host + authorityPath.path;
            return normalizePreviewPath(hostPath);
        }

        String rawPath = rawHttpPathname(uri.toString());
        String path = uri.getPath() == null ? "" : uri.getPath();
        return normalizePreviewPath(rawPath != null && !rawPath.isEmpty() ? rawPath : path);
    }

    private String stripNativeConfirmedPreviewFromUrl(String url) {
        if (url == null) {
            return url;
        }

        int hashStart = url.indexOf('#');
        int queryStart = url.indexOf('?');
        if (queryStart < 0) {
            return url;
        }

        if (hashStart >= 0 && hashStart < queryStart) {
            return url;
        }

        String base = url.substring(0, queryStart);
        String query = url.substring(queryStart + 1, hashStart < 0 ? url.length() : hashStart);
        String hash = hashStart < 0 ? "" : url.substring(hashStart);

        StringBuilder rebuiltQuery = new StringBuilder();
        boolean removedConfirmationParam = false;
        for (String part : query.split("&", -1)) {
            if (part.isEmpty()) {
                if (rebuiltQuery.length() > 0) {
                    rebuiltQuery.append('&');
                }
                rebuiltQuery.append(part);
                continue;
            }

            int equalsIndex = part.indexOf('=');
            String rawName = equalsIndex < 0 ? part : part.substring(0, equalsIndex);
            if (NATIVE_CONFIRMED_PREVIEW_PARAM.equals(decodePreviewPathSegment(rawName))) {
                removedConfirmationParam = true;
                continue;
            }

            if (rebuiltQuery.length() > 0) {
                rebuiltQuery.append('&');
            }
            rebuiltQuery.append(part);
        }

        if (!removedConfirmationParam) {
            return url;
        }

        if (rebuiltQuery.length() == 0) {
            return base + hash;
        }

        return base + '?' + rebuiltQuery + hash;
    }

    private String rawHttpPathname(String value) {
        if (value == null) {
            return null;
        }

        String trimmed = value.trim();
        java.util.regex.Matcher match = java.util.regex.Pattern
            .compile("^[a-z][a-z\\d+.-]*://[^/?#]*", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(trimmed);
        if (!match.find()) {
            return null;
        }

        String rest = trimmed.substring(match.end());
        int query = rest.indexOf('?');
        int hash = rest.indexOf('#');
        int end = rest.length();
        if (query >= 0) {
            end = Math.min(end, query);
        }
        if (hash >= 0) {
            end = Math.min(end, hash);
        }
        return rest.substring(0, end);
    }

    private Intent stripUntrustedNativeConfirmedPreview(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return intent;
        }

        Uri data = intent.getData();
        if (data == null) {
            return intent;
        }

        if (data.isOpaque()) {
            if (isPreviewDeepLink(data)) {
                return intent;
            }

            String strippedUrl = stripNativeConfirmedPreviewFromUrl(data.toString());
            if (strippedUrl.equals(data.toString())) {
                return intent;
            }

            Intent strippedIntent = new Intent(intent);
            strippedIntent.setData(Uri.parse(strippedUrl));
            return strippedIntent;
        }

        if (data.getQueryParameter(NATIVE_CONFIRMED_PREVIEW_PARAM) == null) {
            return intent;
        }

        Uri.Builder builder = data.buildUpon().clearQuery();
        for (String name : data.getQueryParameterNames()) {
            if (NATIVE_CONFIRMED_PREVIEW_PARAM.equals(name)) {
                continue;
            }
            for (String value : data.getQueryParameters(name)) {
                builder.appendQueryParameter(name, value);
            }
        }

        Intent strippedIntent = new Intent(intent);
        strippedIntent.setData(builder.build());
        return strippedIntent;
    }

    private static final class CapgoAuthorityPath {
        private final String host;
        private final String path;

        private CapgoAuthorityPath(String host, String path) {
            this.host = host;
            this.path = path;
        }
    }

    private CapgoAuthorityPath rawCapgoAuthorityPath(String value) {
        if (value == null) {
            return null;
        }

        String trimmed = value.trim();
        java.util.regex.Matcher standardMatch = java.util.regex.Pattern
            .compile("^capgo://([^/?#]*)([^?#]*)", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(trimmed);
        if (standardMatch.find()) {
            return new CapgoAuthorityPath(
                standardMatch.group(1) == null ? "" : standardMatch.group(1),
                standardMatch.group(2) == null ? "" : standardMatch.group(2)
            );
        }

        java.util.regex.Matcher slashMatch = java.util.regex.Pattern
            .compile("^capgo:/([^?#]+)", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(trimmed);
        if (!slashMatch.find()) {
            return null;
        }

        String authorityPath = slashMatch.group(1) == null ? "" : slashMatch.group(1);
        int slashIndex = authorityPath.indexOf('/');
        if (slashIndex == -1) {
            return new CapgoAuthorityPath(authorityPath, "");
        }

        return new CapgoAuthorityPath(
            authorityPath.substring(0, slashIndex),
            authorityPath.substring(slashIndex)
        );
    }

    private String normalizePreviewPath(String rawPath) {
        if (rawPath == null || rawPath.isEmpty()) {
            return "/";
        }

        String collapsed = rawPath.replaceAll("[/\\\\]+", "/").replaceAll("/+", "/");
        boolean trailingSlash = collapsed.length() > 1 && collapsed.endsWith("/");
        String[] parts = collapsed.split("/");
        java.util.ArrayList<String> resolved = new java.util.ArrayList<>();

        for (String part : parts) {
            if (part.isEmpty()) {
                continue;
            }

            String decoded = decodePreviewPathSegment(part);
            String[] expanded = decoded.split("[/\\\\]+");
            for (String segment : expanded) {
                if (segment.isEmpty()) {
                    continue;
                }

                if (".".equals(segment)) {
                    continue;
                }

                if ("..".equals(segment)) {
                    if (resolved.isEmpty()) {
                        return null;
                    }
                    resolved.remove(resolved.size() - 1);
                    continue;
                }

                resolved.add(segment);
            }
        }

        StringBuilder normalized = new StringBuilder("/");
        for (int index = 0; index < resolved.size(); index++) {
            if (index > 0) {
                normalized.append('/');
            }
            normalized.append(resolved.get(index));
        }

        if (trailingSlash && normalized.length() > 1) {
            normalized.append('/');
        }

        return normalized.length() == 0 ? "/" : normalized.toString();
    }

    private Uri canonicalizePreviewUri(Uri uri) {
        if (uri == null) {
            return null;
        }

        String normalized = previewPath(uri);
        String pathSuffix = null;
        if (PREVIEW_BUNDLE_PATH.equals(normalized)) {
            pathSuffix = "/bundle";
        } else if (PREVIEW_CHANNEL_PATH.equals(normalized)) {
            pathSuffix = "/channel";
        }

        if (pathSuffix == null) {
            return uri;
        }

        if ("capgo".equals(uri.getScheme())) {
            return uri.buildUpon()
                .scheme("capgo")
                .authority("preview")
                .path(pathSuffix)
                .build();
        }

        return uri.buildUpon().path(normalized).build();
    }

    private String decodePreviewPathSegment(String segment) {
        try {
            return java.net.URLDecoder.decode(segment, java.nio.charset.StandardCharsets.UTF_8.name());
        } catch (IllegalArgumentException | java.io.UnsupportedEncodingException exception) {
            return segment;
        }
    }

    private String previewConfirmationMessage(Uri uri) {
        String appLabel = firstQueryValue(uri, "appId", "app");
        if (appLabel == null || appLabel.isEmpty()) {
            appLabel = "Unknown app";
        }

        String target = previewTargetLabel(uri);
        return "A preview link wants to load:\n\nApp: " + appLabel + "\nTarget: " + target;
    }

    private String previewTargetLabel(Uri uri) {
        String path = previewPath(uri);
        if (PREVIEW_CHANNEL_PATH.equals(path)) {
            String channel = firstQueryValue(uri, "channel", "channelName");
            return channel == null || channel.isEmpty() ? "Channel preview" : "Channel " + channel;
        }

        String version = firstQueryValue(uri, "versionId", "bundleId");
        return version == null || version.isEmpty() ? "Bundle preview" : "Bundle " + version;
    }

    private String firstQueryValue(Uri uri, String... names) {
        if (uri == null) {
            return null;
        }

        for (String name : names) {
            String value = uri.getQueryParameter(name);
            if (value != null && !value.trim().isEmpty()) {
                return value.trim();
            }
        }

        return null;
    }
}
