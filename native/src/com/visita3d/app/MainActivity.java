package com.visita3d.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Range;
import android.util.Size;
import android.util.SizeF;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import org.json.JSONArray;
import org.json.JSONObject;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.StrictMode;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/** Contenedor mínimo: sirve la app web desde assets/www en un origen https propio. */
public class MainActivity extends Activity {
    private static final String HOST = "visita3d.app.local";
    private static final String ORIGIN = "https://" + HOST + "/";
    private static final int PICK_FILES = 41;
    private static final int REQ_CAMERA = 42;
    private PermissionRequest pendingPermission;

    private WebView web;
    private ValueCallback<Uri[]> pendingPick;
    private OutputStream exportOut;
    private Uri exportUri;
    private String exportMime;
    private String exportLabel;

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html");
        MIME.put("js", "text/javascript");
        MIME.put("css", "text/css");
        MIME.put("json", "application/json");
        MIME.put("png", "image/png");
        MIME.put("jpg", "image/jpeg");
        MIME.put("svg", "image/svg+xml");
        MIME.put("woff2", "font/woff2");
        MIME.put("wasm", "application/wasm");
        MIME.put("tflite", "application/octet-stream");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath();
                if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                try {
                    InputStream in = getAssets().open("www" + path, AssetManager.ACCESS_STREAMING);
                    String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
                    String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
                    WebResourceResponse r = new WebResourceResponse(mime, "UTF-8", in);
                    Map<String, String> h = new HashMap<>();
                    h.put("Access-Control-Allow-Origin", "*");
                    r.setResponseHeaders(h);
                    return r;
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean wantsCamera = false;
                    for (String r : request.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsCamera = true;
                    if (!wantsCamera || !HOST.equals(request.getOrigin().getHost())) { request.deny(); return; }
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        if (pendingPermission != null) pendingPermission.deny();
                        pendingPermission = request;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pendingPick != null) pendingPick.onReceiveValue(null);
                pendingPick = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                boolean wantsZip = false;
                String[] accept = p.getAcceptTypes();
                if (accept != null) for (String a : accept) if (a != null && a.contains("zip")) wantsZip = true;
                if (wantsZip) {
                    // Avatares de Infinito Avatares: .zip (algunos gestores no le ponen tipo) o imágenes/vídeos
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/x-zip-compressed",
                            "application/octet-stream", "image/*", "video/*"});
                } else {
                    i.setType("image/*");
                }
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(Intent.createChooser(i, wantsZip ? "Elige el avatar (.zip)" : "Elige las fotos 360°"), PICK_FILES);
                } catch (Exception e) {
                    pendingPick = null;
                    return false;
                }
                return true;
            }
        });
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(ORIGIN + "index.html");
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != PICK_FILES || pendingPick == null) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                result = new Uri[n];
                for (int k = 0; k < n; k++) result[k] = data.getClipData().getItemAt(k).getUri();
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        pendingPick.onReceiveValue(result);
        pendingPick = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode != REQ_CAMERA || pendingPermission == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
            pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else {
            pendingPermission.deny();
            Toast.makeText(this, "Sin permiso de cámara no se puede capturar", Toast.LENGTH_LONG).show();
        }
        pendingPermission = null;
    }

    /** Campo de visión real de cada cámara (Camera2), para que la IA elija lente y calcule las tomas. */
    private String cameraInfoJson() {
        JSONArray arr = new JSONArray();
        try {
            CameraManager cm = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
            for (String id : cm.getCameraIdList()) {
                try {
                    CameraCharacteristics c = cm.getCameraCharacteristics(id);
                    JSONObject o = describe(c);
                    if (o == null) continue;
                    o.put("id", id);
                    Integer facing = c.get(CameraCharacteristics.LENS_FACING);
                    o.put("facing", facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT ? "front"
                            : facing != null && facing == CameraCharacteristics.LENS_FACING_BACK ? "back" : "external");
                    if (Build.VERSION.SDK_INT >= 30) {
                        Range<Float> zr = c.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
                        if (zr != null) { o.put("zoomMin", zr.getLower()); o.put("zoomMax", zr.getUpper()); }
                    }
                    if (Build.VERSION.SDK_INT >= 28) {
                        JSONArray phys = new JSONArray();
                        for (String pid : c.getPhysicalCameraIds()) {
                            JSONObject p = describe(cm.getCameraCharacteristics(pid));
                            if (p != null) { p.put("id", pid); phys.put(p); }
                        }
                        if (phys.length() > 0) o.put("physical", phys);
                    }
                    int[] af = c.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
                    o.put("autofocus", af != null && af.length > 1);
                    arr.put(o);
                } catch (Exception ignored) { }
            }
        } catch (Exception ignored) { }
        return arr.toString();
    }

    private static JSONObject describe(CameraCharacteristics c) throws Exception {
        float[] fl = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        SizeF phys = c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
        if (fl == null || fl.length == 0 || phys == null) return null;
        Size px = c.get(CameraCharacteristics.SENSOR_INFO_PIXEL_ARRAY_SIZE);
        Rect act = c.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
        double w = phys.getWidth(), h = phys.getHeight();
        if (px != null && act != null && px.getWidth() > 0 && px.getHeight() > 0) {
            w *= (double) act.width() / px.getWidth();
            h *= (double) act.height() / px.getHeight();
        }
        double f = fl[0];
        JSONObject o = new JSONObject();
        o.put("focal", f);
        o.put("fovLong", Math.toDegrees(2 * Math.atan(Math.max(w, h) / (2 * f))));
        o.put("fovShort", Math.toDegrees(2 * Math.atan(Math.min(w, h) / (2 * f))));
        Float minFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
        o.put("minFocus", minFocus == null ? 0 : minFocus);
        return o;
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.__onBack && window.__onBack()) ? 1 : 0", value -> {
            if (!"1".equals(value)) finish();
        });
    }

    /** API expuesta a JavaScript para guardar y compartir la visita exportada. */
    private class Bridge {
        @JavascriptInterface
        public boolean isNative() { return true; }

        @JavascriptInterface
        public String cameraInfo() { return cameraInfoJson(); }

        @JavascriptInterface
        public void setPortrait(final boolean on) {
            runOnUiThread(() -> setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                    : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED));
        }

        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public boolean vibrate(int ms) {
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null) v.vibrate(VibrationEffect.createOneShot(Math.max(1, ms), VibrationEffect.DEFAULT_AMPLITUDE));
                return true;
            } catch (Exception ignored) { }
            return false;
        }

        @JavascriptInterface
        public String begin(String filename, String mime) {
            try {
                closeQuietly();
                exportMime = mime;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
                    cv.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Visita3D");
                    exportUri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    exportOut = getContentResolver().openOutputStream(exportUri);
                    exportLabel = "Descargas/Visita3D/" + filename;
                } else {
                    File dir = new File(getExternalFilesDir(null), "Visita3D");
                    dir.mkdirs();
                    File f = new File(dir, filename);
                    exportOut = new FileOutputStream(f);
                    exportUri = Uri.fromFile(f);
                    exportLabel = f.getAbsolutePath();
                }
                return "";
            } catch (Exception e) {
                return "Error: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public String append(String base64) {
            try {
                exportOut.write(Base64.decode(base64, Base64.DEFAULT));
                return "";
            } catch (Exception e) {
                return "Error: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public String finish(String title) {
            try {
                exportOut.close();
                exportOut = null;
                final Uri uri = exportUri;
                final String label = exportLabel;
                runOnUiThread(() -> {
                    Toast.makeText(MainActivity.this, "Guardado en " + label, Toast.LENGTH_LONG).show();
                    if (Build.VERSION.SDK_INT < 24 || !"file".equals(uri.getScheme())) share(uri, title);
                    else {
                        StrictMode.setVmPolicy(new StrictMode.VmPolicy.Builder().build());
                        share(uri, title);
                    }
                });
                return label;
            } catch (Exception e) {
                return "Error: " + e.getMessage();
            }
        }
    }

    private void share(Uri uri, String title) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(exportMime);
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.putExtra(Intent.EXTRA_TEXT, "Visita virtual: " + title);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(Intent.createChooser(send, "Compartir visita"));
        } catch (Exception ignored) { }
    }

    private void closeQuietly() {
        try { if (exportOut != null) exportOut.close(); } catch (Exception ignored) { }
        exportOut = null;
    }
}
