package ph.thesisbridge;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Thesis Bridge: a small native shell around a local web UI (assets/index.html).
 * The native side does what a web page cannot: talk to api.zotero.org without CORS limits,
 * read and write the Logseq graph folder (Storage Access Framework), copy and share text.
 */
public class MainActivity extends Activity {

    private static final int REQ_TREE = 41;

    private WebView web;
    private SharedPreferences prefs;
    private final ExecutorService net = Executors.newFixedThreadPool(4);
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private int pendingPickCb = -1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("bridge", MODE_PRIVATE);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("file".equals(u.getScheme())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onDestroy() {
        net.shutdown();
        files.shutdown();
        super.onDestroy();
    }

    // ---------- helpers ----------

    private static void put(JSONObject o, String k, Object v) {
        try {
            o.put(k, v);
        } catch (JSONException ignored) {
        }
    }

    private static JSONObject fail(Exception e) {
        JSONObject o = new JSONObject();
        put(o, "ok", false);
        String m = e.getMessage();
        put(o, "error", m == null ? e.getClass().getSimpleName() : m);
        return o;
    }

    private void reply(int id, JSONObject o) {
        final String js = "window.__cb(" + id + "," + JSONObject.quote(o.toString()) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close();
        return new String(bo.toByteArray(), StandardCharsets.UTF_8);
    }

    private Uri tree() {
        String s = prefs.getString("treeUri", "");
        return s.isEmpty() ? null : Uri.parse(s);
    }

    private static String label(Uri tree) {
        try {
            return DocumentsContract.getTreeDocumentId(tree);
        } catch (Exception e) {
            return tree.toString();
        }
    }

    /** Returns the document id of the child called name, or null. */
    private String findChild(Uri tree, String parentId, String name) {
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME};
        try (Cursor c = getContentResolver().query(kids, cols, null, null, null)) {
            if (c == null) return null;
            while (c.moveToNext()) {
                if (name.equals(c.getString(1))) return c.getString(0);
            }
        }
        return null;
    }

    /** Walks a relative path ("pages/x.md") inside the picked folder; optionally creates what is missing. */
    private String resolve(String rel, boolean create, boolean lastIsFile) throws Exception {
        Uri t = tree();
        if (t == null) throw new Exception("Choose your Logseq folder first (Setup).");
        String id = DocumentsContract.getTreeDocumentId(t);
        String[] parts = rel.split("/");
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i];
            if (p.isEmpty()) continue;
            String child = findChild(t, id, p);
            if (child == null) {
                if (!create) return null;
                boolean isFile = lastIsFile && i == parts.length - 1;
                Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(t, id);
                String mime = isFile ? "application/octet-stream" : DocumentsContract.Document.MIME_TYPE_DIR;
                Uri made = DocumentsContract.createDocument(getContentResolver(), parentUri, mime, p);
                if (made == null) throw new Exception("Could not create " + p);
                child = DocumentsContract.getDocumentId(made);
            }
            id = child;
        }
        return id;
    }

    private static String safeName(String n) {
        return n.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_TREE) return;
        JSONObject o = new JSONObject();
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            Uri t = data.getData();
            try {
                getContentResolver().takePersistableUriPermission(t,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) {
            }
            prefs.edit().putString("treeUri", t.toString()).apply();
            put(o, "ok", true);
            put(o, "name", label(t));
        } else {
            put(o, "ok", false);
            put(o, "error", "No folder chosen.");
        }
        if (pendingPickCb >= 0) reply(pendingPickCb, o);
        pendingPickCb = -1;
    }

    // ---------- bridge exposed to JavaScript as window.Native ----------

    class Bridge {

        @JavascriptInterface
        public String getPref(String k) {
            return prefs.getString(k, "");
        }

        @JavascriptInterface
        public void setPref(String k, String v) {
            prefs.edit().putString(k, v).apply();
        }

        @JavascriptInterface
        public String loadData(String name) {
            File f = new File(getFilesDir(), safeName(name));
            if (!f.exists()) return "";
            try {
                return readAll(new FileInputStream(f));
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean saveData(String name, String text) {
            File f = new File(getFilesDir(), safeName(name));
            try (FileOutputStream fo = new FileOutputStream(f)) {
                fo.write(text.getBytes(StandardCharsets.UTF_8));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String folderName() {
            Uri t = tree();
            return t == null ? "" : label(t);
        }

        @JavascriptInterface
        public void http(String url, String headersJson, int cb) {
            net.execute(() -> {
                JSONObject out = new JSONObject();
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(60000);
                    JSONObject h = new JSONObject(headersJson);
                    Iterator<String> it = h.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        c.setRequestProperty(k, h.getString(k));
                    }
                    int code = c.getResponseCode();
                    InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                    String body = in == null ? "" : readAll(in);
                    JSONObject rh = new JSONObject();
                    String[] names = {"Last-Modified-Version", "Total-Results", "Backoff", "Retry-After"};
                    for (String n : names) {
                        String v = c.getHeaderField(n);
                        if (v != null) put(rh, n, v);
                    }
                    put(out, "ok", true);
                    put(out, "status", code);
                    put(out, "headers", rh);
                    put(out, "body", body);
                } catch (Exception e) {
                    out = fail(e);
                } finally {
                    if (c != null) c.disconnect();
                }
                reply(cb, out);
            });
        }

        @JavascriptInterface
        public void pickFolder(int cb) {
            pendingPickCb = cb;
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try {
                    startActivityForResult(i, REQ_TREE);
                } catch (Exception e) {
                    pendingPickCb = -1;
                    reply(cb, fail(new Exception("This tablet has no folder picker.")));
                }
            });
        }

        /** Lists a folder: [{name, dir}] */
        @JavascriptInterface
        public void listDir(String rel, int cb) {
            files.execute(() -> {
                JSONObject o = new JSONObject();
                try {
                    String id = resolve(rel, false, false);
                    JSONArray arr = new JSONArray();
                    if (id != null) {
                        Uri t = tree();
                        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(t, id);
                        String[] cols = {DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE};
                        try (Cursor c = getContentResolver().query(kids, cols, null, null, null)) {
                            while (c != null && c.moveToNext()) {
                                JSONObject e = new JSONObject();
                                put(e, "name", c.getString(0));
                                put(e, "dir", DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(1)));
                                arr.put(e);
                            }
                        }
                    }
                    put(o, "ok", true);
                    put(o, "exists", id != null);
                    put(o, "items", arr);
                } catch (Exception e) {
                    o = fail(e);
                }
                reply(cb, o);
            });
        }

        /** Reads every .md file in a folder: [{name, text}] */
        @JavascriptInterface
        public void readDir(String rel, int cb) {
            files.execute(() -> {
                JSONObject o = new JSONObject();
                try {
                    String id = resolve(rel, false, false);
                    JSONArray arr = new JSONArray();
                    if (id != null) {
                        Uri t = tree();
                        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(t, id);
                        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME};
                        try (Cursor c = getContentResolver().query(kids, cols, null, null, null)) {
                            while (c != null && c.moveToNext()) {
                                String name = c.getString(1);
                                if (name == null || !name.toLowerCase().endsWith(".md")) continue;
                                Uri doc = DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0));
                                InputStream in = getContentResolver().openInputStream(doc);
                                if (in == null) continue;
                                JSONObject e = new JSONObject();
                                put(e, "name", name);
                                put(e, "text", readAll(in));
                                arr.put(e);
                            }
                        }
                    }
                    put(o, "ok", true);
                    put(o, "files", arr);
                } catch (Exception e) {
                    o = fail(e);
                }
                reply(cb, o);
            });
        }

        @JavascriptInterface
        public void writeFile(String rel, String content, int cb) {
            files.execute(() -> {
                JSONObject o = new JSONObject();
                try {
                    String id = resolve(rel, true, true);
                    Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree(), id);
                    try (OutputStream os = getContentResolver().openOutputStream(doc, "wt")) {
                        if (os == null) throw new Exception("Could not open " + rel);
                        os.write(content.getBytes(StandardCharsets.UTF_8));
                    }
                    put(o, "ok", true);
                } catch (Exception e) {
                    o = fail(e);
                }
                reply(cb, o);
            });
        }

        @JavascriptInterface
        public void copy(String text, String html) {
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cm == null) return;
                ClipData cd = (html == null || html.isEmpty())
                        ? ClipData.newPlainText("Thesis Bridge", text)
                        : ClipData.newHtmlText("Thesis Bridge", text, html);
                cm.setPrimaryClip(cd);
            });
        }

        @JavascriptInterface
        public void share(String subject, String text) {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_SUBJECT, subject);
                i.putExtra(Intent.EXTRA_TEXT, text);
                try {
                    startActivity(Intent.createChooser(i, "Send to…"));
                } catch (Exception ignored) {
                }
            });
        }
    }
}
