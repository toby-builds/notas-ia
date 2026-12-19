package app.avisos.notas;

/* JADX INFO: loaded from: classes.dex */
public class MainActivity extends android.app.Activity {
    static final int REQ_FILE = 1;
    static final int REQ_PERM = 2;
    android.net.Uri camUri;
    android.webkit.ValueCallback<android.net.Uri[]> chooser;
    android.webkit.PermissionRequest pendingPerm;
    android.webkit.WebView wv;
    /* La web viva, para que el servicio de avisos pueda pedirle que sincronice. */
    static java.lang.ref.WeakReference<android.webkit.WebView> viva;

    static android.webkit.WebView web() {
        return viva == null ? null : viva.get();
    }

    @Override // android.app.Activity
    protected void onCreate(android.os.Bundle bundle) {
        super.onCreate(bundle);
        getWindow().setSoftInputMode(16);
        boolean z = (getResources().getConfiguration().uiMode & 48) == 32;
        int i = z ? -16777216 : -855305;
        getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(i));
        getWindow().setStatusBarColor(i);
        getWindow().setNavigationBarColor(i);
        int systemUiVisibility = getWindow().getDecorView().getSystemUiVisibility();
        getWindow().getDecorView().setSystemUiVisibility(z ? systemUiVisibility & (-8193) : systemUiVisibility | 8192);
        android.webkit.WebView webView = new android.webkit.WebView(this);
        this.wv = webView;
        webView.setBackgroundColor(i);
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            this.wv.setImportantForAutofill(8);
            getWindow().getDecorView().setImportantForAutofill(8);
        }
        setContentView(this.wv);
        viva = new java.lang.ref.WeakReference<>(this.wv);
        app.avisos.notas.Avisos.asegurarSuscripcion(this);
        android.webkit.WebSettings settings = this.wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        this.wv.addJavascriptInterface(new app.avisos.notas.MainActivity.Bridge(), "AndroidBridge");
        this.wv.setWebViewClient(new android.webkit.WebViewClient() { // from class: app.avisos.notas.MainActivity.1
            @Override // android.webkit.WebViewClient
            public android.webkit.WebResourceResponse shouldInterceptRequest(android.webkit.WebView webView2, android.webkit.WebResourceRequest webResourceRequest) {
                android.net.Uri url = webResourceRequest.getUrl();
                if (!"appassets.androidplatform.net".equals(url.getHost())) {
                    return null;
                }
                java.lang.String path = url.getPath();
                if (path == null || path.equals("/") || path.isEmpty()) {
                    path = "/index.html";
                }
                java.lang.String strSubstring = path.substring(1);
                try {
                    java.io.InputStream inputStreamOpen = app.avisos.notas.MainActivity.this.getAssets().open("web/" + strSubstring);
                    java.lang.String strMimeOf = app.avisos.notas.MainActivity.mimeOf(strSubstring);
                    android.webkit.WebResourceResponse webResourceResponse = new android.webkit.WebResourceResponse(strMimeOf, (strMimeOf.startsWith("text/") || strMimeOf.contains("javascript")) ? "utf-8" : null, inputStreamOpen);
                    java.util.HashMap map = new java.util.HashMap();
                    map.put("Access-Control-Allow-Origin", "*");
                    webResourceResponse.setResponseHeaders(map);
                    return webResourceResponse;
                } catch (java.io.IOException e) {
                    return new android.webkit.WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new java.io.ByteArrayInputStream(new byte[0]));
                }
            }

            @Override // android.webkit.WebViewClient
            public boolean shouldOverrideUrlLoading(android.webkit.WebView webView2, android.webkit.WebResourceRequest webResourceRequest) {
                android.net.Uri url = webResourceRequest.getUrl();
                if ("appassets.androidplatform.net".equals(url.getHost())) {
                    return false;
                }
                try {
                    app.avisos.notas.MainActivity.this.startActivity(new android.content.Intent("android.intent.action.VIEW", url));
                    return true;
                } catch (java.lang.Exception e) {
                    return true;
                }
            }
        });
        this.wv.setWebChromeClient(new app.avisos.notas.MainActivity.AnonymousClass2());
        watchNet();
        this.wv.loadUrl("https://appassets.androidplatform.net/index.html");
    }

    /* JADX INFO: renamed from: app.avisos.notas.MainActivity$2, reason: invalid class name */
    class AnonymousClass2 extends android.webkit.WebChromeClient {
        AnonymousClass2() {
        }

        @Override // android.webkit.WebChromeClient
        public void onPermissionRequest(final android.webkit.PermissionRequest permissionRequest) {
            app.avisos.notas.MainActivity.this.runOnUiThread(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$2$$ExternalSyntheticLambda0
                @Override // java.lang.Runnable
                public final void run() {
                    m1lambda$onPermissionRequest$0$appavisosnotasMainActivity$2(permissionRequest);
                }
            });
        }

        /* JADX INFO: renamed from: lambda$onPermissionRequest$0$app-avisos-notas-MainActivity$2, reason: not valid java name */
        /* synthetic */ void m1lambda$onPermissionRequest$0$appavisosnotasMainActivity$2(android.webkit.PermissionRequest permissionRequest) {
            java.util.ArrayList arrayList = new java.util.ArrayList();
            for (java.lang.String str : permissionRequest.getResources()) {
                if (str.equals("android.webkit.resource.AUDIO_CAPTURE") && app.avisos.notas.MainActivity.this.checkSelfPermission("android.permission.RECORD_AUDIO") != 0) {
                    arrayList.add("android.permission.RECORD_AUDIO");
                }
            }
            if (arrayList.isEmpty()) {
                permissionRequest.grant(permissionRequest.getResources());
            } else {
                app.avisos.notas.MainActivity.this.pendingPerm = permissionRequest;
                app.avisos.notas.MainActivity.this.requestPermissions((java.lang.String[]) arrayList.toArray(new java.lang.String[0]), 2);
            }
        }

        @Override // android.webkit.WebChromeClient
        public boolean onShowFileChooser(android.webkit.WebView webView, android.webkit.ValueCallback<android.net.Uri[]> valueCallback, android.webkit.WebChromeClient.FileChooserParams fileChooserParams) {
            if (app.avisos.notas.MainActivity.this.chooser != null) {
                app.avisos.notas.MainActivity.this.chooser.onReceiveValue(null);
            }
            app.avisos.notas.MainActivity.this.chooser = valueCallback;
            try {
                if (fileChooserParams.isCaptureEnabled() && app.avisos.notas.MainActivity.this.checkSelfPermission("android.permission.CAMERA") != 0) {
                    app.avisos.notas.MainActivity.this.requestPermissions(new java.lang.String[]{"android.permission.CAMERA"}, 3);
                    app.avisos.notas.MainActivity.this.chooser.onReceiveValue(null);
                    app.avisos.notas.MainActivity.this.chooser = null;
                    return true;
                }
                if (fileChooserParams.isCaptureEnabled()) {
                    app.avisos.notas.MainActivity.this.camUri = android.net.Uri.parse("content://com.toby.notas.ia.photos/p/foto" + java.lang.System.currentTimeMillis() + ".jpg");
                    android.content.Intent intent = new android.content.Intent("android.media.action.IMAGE_CAPTURE");
                    intent.putExtra("output", app.avisos.notas.MainActivity.this.camUri);
                    intent.addFlags(3);
                    intent.setClipData(android.content.ClipData.newRawUri("foto", app.avisos.notas.MainActivity.this.camUri));
                    app.avisos.notas.MainActivity.this.startActivityForResult(intent, 1);
                } else {
                    app.avisos.notas.MainActivity.this.startActivityForResult(fileChooserParams.createIntent(), 1);
                }
                return true;
            } catch (java.lang.Exception e) {
                app.avisos.notas.MainActivity.this.chooser.onReceiveValue(null);
                app.avisos.notas.MainActivity.this.chooser = null;
                return false;
            }
        }
    }

    static java.lang.String mimeOf(java.lang.String str) {
        if (str.endsWith(".html")) {
            return "text/html";
        }
        if (str.endsWith(".js")) {
            return "text/javascript";
        }
        if (str.endsWith(".css")) {
            return "text/css";
        }
        if (str.endsWith(".ttf")) {
            return "font/ttf";
        }
        if (str.endsWith(".png")) {
            return "image/png";
        }
        if (str.endsWith(".gz")) {
            return "application/gzip";
        }
        return str.endsWith(".json") ? "application/json" : "application/octet-stream";
    }

    /* JADX WARN: Code duplicated, block: B:24:0x004b  */
    @Override // android.app.Activity
    protected void onActivityResult(int i, int i2, android.content.Intent intent) {
        android.net.Uri[] uriArr = null;
        android.net.Uri data = null;
        if (i != 1 || this.chooser == null) {
            return;
        }
        if (i2 != -1) {
            uriArr = null;
        } else {
            if (intent != null && intent.getData() != null) {
                data = intent.getData();
            } else if (intent == null || intent.getClipData() == null) {
                data = this.camUri;
                if (data == null) {
                    uriArr = null;
                }
            } else {
                int itemCount = intent.getClipData().getItemCount();
                android.net.Uri[] uriArr2 = new android.net.Uri[itemCount];
                for (int i3 = 0; i3 < itemCount; i3++) {
                    uriArr2[i3] = intent.getClipData().getItemAt(i3).getUri();
                }
                uriArr = uriArr2;
            }
            if (uriArr == null && data != null) {
                uriArr = new android.net.Uri[]{data};
            }
        }
        this.chooser.onReceiveValue(uriArr);
        this.chooser = null;
        this.camUri = null;
    }

    @Override // android.app.Activity
    public void onRequestPermissionsResult(int i, java.lang.String[] strArr, int[] iArr) {
        android.webkit.PermissionRequest permissionRequest;
        if (i != 2 || (permissionRequest = this.pendingPerm) == null) {
            return;
        }
        boolean z = false;
        if (iArr.length > 0 && iArr[0] == 0) {
            z = true;
        }
        if (z) {
            permissionRequest.grant(permissionRequest.getResources());
        } else {
            permissionRequest.deny();
        }
        this.pendingPerm = null;
    }

    /* JADX INFO: renamed from: lambda$onKeyDown$0$app-avisos-notas-MainActivity, reason: not valid java name */
    /* synthetic */ void m0lambda$onKeyDown$0$appavisosnotasMainActivity(java.lang.String str) {
        if ("true".equals(str)) {
            return;
        }
        finish();
    }

    @Override // android.app.Activity, android.view.KeyEvent.Callback
    public boolean onKeyDown(int i, android.view.KeyEvent keyEvent) {
        if (i != 4) {
            return super.onKeyDown(i, keyEvent);
        }
        this.wv.evaluateJavascript("(window.notasBack?window.notasBack():false)", new android.webkit.ValueCallback() { // from class: app.avisos.notas.MainActivity$$ExternalSyntheticLambda0
            @Override // android.webkit.ValueCallback
            public final void onReceiveValue(java.lang.Object obj) {
                m0lambda$onKeyDown$0$appavisosnotasMainActivity((java.lang.String) obj);
            }
        });
        return true;
    }

    @Override // android.app.Activity, android.content.ComponentCallbacks
    public void onConfigurationChanged(android.content.res.Configuration configuration) {
        super.onConfigurationChanged(configuration);
        android.webkit.WebView webView = this.wv;
        if (webView != null) {
            webView.evaluateJavascript("window.themeChanged&&window.themeChanged()", null);
        }
    }

    boolean netOk() {
        try {
            android.net.ConnectivityManager connectivityManager = (android.net.ConnectivityManager) getSystemService("connectivity");
            android.net.Network activeNetwork = connectivityManager.getActiveNetwork();
            if (activeNetwork == null) {
                return false;
            }
            android.net.NetworkCapabilities networkCapabilities = connectivityManager.getNetworkCapabilities(activeNetwork);
            return networkCapabilities != null && networkCapabilities.hasCapability(12) && networkCapabilities.hasCapability(16);
        } catch (java.lang.Throwable th) {
            return true;
        }
    }

    /* JADX INFO: renamed from: app.avisos.notas.MainActivity$3, reason: invalid class name */
    class AnonymousClass3 extends android.net.ConnectivityManager.NetworkCallback {
        AnonymousClass3() {
        }

        /* JADX INFO: renamed from: lambda$ping$0$app-avisos-notas-MainActivity$3, reason: not valid java name */
        /* synthetic */ void m2lambda$ping$0$appavisosnotasMainActivity$3() {
            app.avisos.notas.MainActivity.this.wv.evaluateJavascript("window.netChanged&&window.netChanged()", null);
        }

        void ping() {
            if (app.avisos.notas.MainActivity.this.wv != null) {
                app.avisos.notas.MainActivity.this.wv.post(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$3$$ExternalSyntheticLambda0
                    @Override // java.lang.Runnable
                    public final void run() {
                        m2lambda$ping$0$appavisosnotasMainActivity$3();
                    }
                });
            }
        }

        @Override // android.net.ConnectivityManager.NetworkCallback
        public void onAvailable(android.net.Network network) {
            ping();
        }

        @Override // android.net.ConnectivityManager.NetworkCallback
        public void onLost(android.net.Network network) {
            ping();
        }

        @Override // android.net.ConnectivityManager.NetworkCallback
        public void onCapabilitiesChanged(android.net.Network network, android.net.NetworkCapabilities networkCapabilities) {
            ping();
        }
    }

    void watchNet() {
        try {
            ((android.net.ConnectivityManager) getSystemService("connectivity")).registerDefaultNetworkCallback(new app.avisos.notas.MainActivity.AnonymousClass3());
        } catch (java.lang.Throwable th) {
        }
    }

    class Bridge {
        @android.webkit.JavascriptInterface
        public void bars(java.lang.String str, java.lang.String str2) {
            int color;
            try {
                color = android.graphics.Color.parseColor(str);
            } catch (java.lang.IllegalArgumentException unused) {
                color = -16777216;
            }
            app.avisos.notas.MainActivity.this.getWindow().setStatusBarColor(color);
            app.avisos.notas.MainActivity.this.getWindow().setNavigationBarColor(color);
            android.view.View decorView = app.avisos.notas.MainActivity.this.getWindow().getDecorView();
            int systemUiVisibility = decorView.getSystemUiVisibility() & (-8209);
            if ("l".equals(str2)) {
                systemUiVisibility |= 8208;
            }
            decorView.setSystemUiVisibility(systemUiVisibility);
        }

        /* Solo para la copia de prueba: entrega un audio ya grabado, para poder probar
           la transcripcion en el emulador, que no tiene microfono. Busca primero el
           audio metido en la app (voz-prueba.mp3, solo lo mete la compilacion de
           prueba) y despues un archivo en la carpeta de la app. Si no hay nada,
           devuelve "?" y el motivo, que la app muestra en su linea de diagnostico.
           En la app de verdad no devuelve nada. */
        @android.webkit.JavascriptInterface
        public java.lang.String audioPrueba() {
            try {
                String paquete = app.avisos.notas.MainActivity.this.getPackageName();
                if (!(paquete.endsWith(".prueba") || paquete.endsWith(".ia"))) {
                    return "";
                }
                byte[] b = null;
                try {
                    java.io.InputStream in = app.avisos.notas.MainActivity.this.getAssets().open("voz-prueba.mp3");
                    java.io.ByteArrayOutputStream ac = new java.io.ByteArrayOutputStream();
                    byte[] trozo = new byte[8192];
                    int n;
                    while ((n = in.read(trozo)) > 0) { ac.write(trozo, 0, n); }
                    in.close();
                    b = ac.toByteArray();
                } catch (java.lang.Throwable th) { b = null; }
                if (b == null || b.length == 0) {
                    java.io.File f = new java.io.File(app.avisos.notas.MainActivity.this.getExternalFilesDir(null), "nota-prueba");
                    if (!f.exists() || f.length() <= 0) {
                        f = new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "nota-prueba");
                    }
                    if (f.exists() && f.length() > 0 && f.length() <= 26214400) {
                        b = new byte[(int) f.length()];
                        java.io.FileInputStream in = new java.io.FileInputStream(f);
                        int o = 0;
                        while (o < b.length) {
                            int r = in.read(b, o, b.length - o);
                            if (r < 0) { break; }
                            o += r;
                        }
                        in.close();
                    }
                }
                if (b == null || b.length == 0) {
                    return "?sin audio en " + paquete + " ext=" + app.avisos.notas.MainActivity.this.getExternalFilesDir(null);
                }
                return android.util.Base64.encodeToString(b, 0);
            } catch (java.lang.Throwable th) {
                return "?error " + th;
            }
        }

        @android.webkit.JavascriptInterface
        public java.lang.String linkMeta(java.lang.String str) {
            return app.avisos.notas.LinkKit.meta(str);
        }

        @android.webkit.JavascriptInterface
        public void pdfClose() {
            app.avisos.notas.PdfKit.close();
        }

        @android.webkit.JavascriptInterface
        public int pdfOpen(java.lang.String str) {
            return app.avisos.notas.PdfKit.open(str);
        }

        @android.webkit.JavascriptInterface
        public java.lang.String pdfPage(int i, int i2) {
            return app.avisos.notas.PdfKit.page(i, i2);
        }

        Bridge() {
        }

        android.content.SharedPreferences sp() {
            return app.avisos.notas.MainActivity.this.getSharedPreferences("bio", 0);
        }

        void js(final java.lang.String str) {
            app.avisos.notas.MainActivity.this.runOnUiThread(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$Bridge$$ExternalSyntheticLambda4
                @Override // java.lang.Runnable
                public final void run() {
                    m3lambda$js$0$appavisosnotasMainActivity$Bridge(str);
                }
            });
        }

        /* JADX INFO: renamed from: lambda$js$0$app-avisos-notas-MainActivity$Bridge, reason: not valid java name */
        /* synthetic */ void m3lambda$js$0$appavisosnotasMainActivity$Bridge(java.lang.String str) {
            app.avisos.notas.MainActivity.this.wv.evaluateJavascript(str, null);
        }

        void res(boolean z, java.lang.String str) {
            js("window.bioResult&&window.bioResult(" + z + "," + org.json.JSONObject.quote(str) + ")");
        }

        @android.webkit.JavascriptInterface
        public boolean bioAvailable() {
            try {
                if (android.os.Build.VERSION.SDK_INT < 29) {
                    return false;
                }
                android.hardware.biometrics.BiometricManager biometricManager = (android.hardware.biometrics.BiometricManager) app.avisos.notas.MainActivity.this.getSystemService(android.hardware.biometrics.BiometricManager.class);
                return (android.os.Build.VERSION.SDK_INT >= 30 ? biometricManager.canAuthenticate(15) : biometricManager.canAuthenticate()) == 0;
            } catch (java.lang.Throwable th) {
                return false;
            }
        }

        android.content.SharedPreferences rp() {
            return app.avisos.notas.MainActivity.this.getSharedPreferences("rem", 0);
        }

        @android.webkit.JavascriptInterface
        public boolean isDark() {
            return (app.avisos.notas.MainActivity.this.getResources().getConfiguration().uiMode & 48) == 32;
        }

        @android.webkit.JavascriptInterface
        public boolean remAvail() {
            return true;
        }

        @android.webkit.JavascriptInterface
        public boolean remOn() {
            return rp().contains("ct") && rp().contains("iv");
        }

        @android.webkit.JavascriptInterface
        public void remClear() {
            rp().edit().clear().apply();
            try {
                java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
                keyStore.load(null);
                keyStore.deleteEntry("notas_dev");
            } catch (java.lang.Throwable th) {
            }
        }

        @android.webkit.JavascriptInterface
        public boolean remSave(java.lang.String str) {
            try {
                java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
                keyStore.load(null);
                if (!keyStore.containsAlias("notas_dev")) {
                    javax.crypto.KeyGenerator keyGenerator = javax.crypto.KeyGenerator.getInstance("AES", "AndroidKeyStore");
                    keyGenerator.init(new android.security.keystore.KeyGenParameterSpec.Builder("notas_dev", 3).setBlockModes("GCM").setEncryptionPaddings("NoPadding").setKeySize(256).build());
                    keyGenerator.generateKey();
                }
                javax.crypto.SecretKey secretKey = (javax.crypto.SecretKey) keyStore.getKey("notas_dev", null);
                javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(1, secretKey);
                rp().edit().putString("ct", android.util.Base64.encodeToString(cipher.doFinal(str.getBytes("UTF-8")), 2)).putString("iv", android.util.Base64.encodeToString(cipher.getIV(), 2)).apply();
                return true;
            } catch (java.lang.Throwable th) {
                return false;
            }
        }

        @android.webkit.JavascriptInterface
        public java.lang.String remGet() {
            try {
                if (!remOn()) {
                    return "";
                }
                java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
                keyStore.load(null);
                javax.crypto.SecretKey secretKey = (javax.crypto.SecretKey) keyStore.getKey("notas_dev", null);
                if (secretKey == null) {
                    return "";
                }
                javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(2, secretKey, new javax.crypto.spec.GCMParameterSpec(128, android.util.Base64.decode(rp().getString("iv", ""), 2)));
                return new java.lang.String(cipher.doFinal(android.util.Base64.decode(rp().getString("ct", ""), 2)), "UTF-8");
            } catch (java.lang.Throwable th) {
                return "";
            }
        }

        @android.webkit.JavascriptInterface
        public void sharePub(java.lang.String str) {
            app.avisos.notas.MainActivity.this.getSharedPreferences("share", 0).edit().putString("pub", str).apply();
        }

        @android.webkit.JavascriptInterface
        public java.lang.String inboxList() {
            try {
                org.json.JSONArray jSONArray = new org.json.JSONArray();
                java.io.File[] fileArrListFiles = new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "inbox").listFiles();
                if (fileArrListFiles == null) {
                    return "[]";
                }
                java.util.Arrays.sort(fileArrListFiles);
                int length = fileArrListFiles.length;
                int i = 0;
                int i2 = 0;
                while (i < length) {
                    java.io.File file = fileArrListFiles[i];
                    int i3 = i2 + 1;
                    if (i2 >= 200) {
                        break;
                    }
                    java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
                    java.io.FileInputStream fileInputStream = new java.io.FileInputStream(file);
                    byte[] bArr = new byte[8192];
                    while (true) {
                        int i4 = fileInputStream.read(bArr);
                        if (i4 > 0) {
                            byteArrayOutputStream.write(bArr, 0, i4);
                        } else {
                            break;
                        }
                    }
                    fileInputStream.close();
                    org.json.JSONObject jSONObject = new org.json.JSONObject();
                    jSONObject.put("n", file.getName());
                    jSONObject.put("d", byteArrayOutputStream.toString("UTF-8"));
                    jSONArray.put(jSONObject);
                    i++;
                    i2 = i3;
                }
                return jSONArray.toString();
            } catch (java.lang.Throwable th) {
                return "[]";
            }
        }

        @android.webkit.JavascriptInterface
        public java.lang.String inboxNames() {
            try {
                org.json.JSONArray jSONArray = new org.json.JSONArray();
                java.io.File[] fileArrListFiles = new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "inbox").listFiles();
                if (fileArrListFiles == null) {
                    return "[]";
                }
                java.util.Arrays.sort(fileArrListFiles);
                int length = fileArrListFiles.length;
                int i = 0;
                int i2 = 0;
                while (i < length) {
                    java.io.File file = fileArrListFiles[i];
                    int i3 = i2 + 1;
                    if (i2 >= 200) {
                        break;
                    }
                    jSONArray.put(file.getName());
                    i++;
                    i2 = i3;
                }
                return jSONArray.toString();
            } catch (java.lang.Throwable th) {
                return "[]";
            }
        }

        @android.webkit.JavascriptInterface
        public java.lang.String inboxGet(java.lang.String str) {
            try {
                if (!str.contains("/") && !str.contains("..")) {
                    java.io.File file = new java.io.File(new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "inbox"), str);
                    java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
                    java.io.FileInputStream fileInputStream = new java.io.FileInputStream(file);
                    byte[] bArr = new byte[65536];
                    while (true) {
                        int i = fileInputStream.read(bArr);
                        if (i <= 0) {
                            fileInputStream.close();
                            return byteArrayOutputStream.toString("UTF-8");
                        }
                        byteArrayOutputStream.write(bArr, 0, i);
                    }
                }
                return "";
            } catch (java.lang.Throwable th) {
                return "";
            }
        }

        @android.webkit.JavascriptInterface
        public void inboxDel(java.lang.String str) {
            try {
                if (!str.contains("/") && !str.contains("..")) {
                    new java.io.File(new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "inbox"), str).delete();
                }
            } catch (java.lang.Throwable th) {
            }
        }

        @android.webkit.JavascriptInterface
        public void inboxClear() {
            try {
                java.io.File[] fileArrListFiles = new java.io.File(app.avisos.notas.MainActivity.this.getFilesDir(), "inbox").listFiles();
                if (fileArrListFiles != null) {
                    for (java.io.File file : fileArrListFiles) {
                        file.delete();
                    }
                }
                app.avisos.notas.MainActivity.this.getSharedPreferences("share", 0).edit().clear().apply();
            } catch (java.lang.Throwable th) {
            }
        }

        void delTree(java.io.File file) {
            try {
                java.io.File[] fileArrListFiles = file.listFiles();
                if (fileArrListFiles != null) {
                    for (java.io.File file2 : fileArrListFiles) {
                        file2.delete();
                    }
                }
                file.delete();
            } catch (java.lang.Throwable th) {
            }
        }

        @android.webkit.JavascriptInterface
        public void shareClean() {
            delTree(new java.io.File(app.avisos.notas.MainActivity.this.getCacheDir(), "share"));
        }

        @android.webkit.JavascriptInterface
        public java.lang.String shareOut(java.lang.String str, java.lang.String str2, java.lang.String str3) {
            final android.content.Intent intent;
            try {
                java.io.File file = new java.io.File(app.avisos.notas.MainActivity.this.getCacheDir(), "share");
                delTree(file);
                file.mkdirs();
                org.json.JSONArray jSONArray = new org.json.JSONArray(str3);
                java.util.ArrayList<android.os.Parcelable> arrayList = new java.util.ArrayList<>();
                java.util.ArrayList arrayList2 = new java.util.ArrayList();
                java.lang.StringBuilder sb = new java.lang.StringBuilder();
                long length = 0;
                int i = 0;
                while (i < jSONArray.length()) {
                    org.json.JSONObject jSONObject = jSONArray.getJSONObject(i);
                    java.lang.String strReplaceAll = jSONObject.getString("n").replaceAll("[^A-Za-z0-9._-]", "_");
                    if (strReplaceAll.isEmpty() || strReplaceAll.startsWith(".")) {
                        strReplaceAll = "archivo" + i;
                    }
                    byte[] bArrDecode = android.util.Base64.decode(jSONObject.getString("d"), 0);
                    java.io.File file2 = new java.io.File(file, strReplaceAll);
                    org.json.JSONArray jSONArray2 = jSONArray;
                    java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(file2);
                    fileOutputStream.write(bArrDecode);
                    fileOutputStream.close();
                    java.io.File file3 = file;
                    if (file2.length() != bArrDecode.length) {
                        return "ERR|No se pudo escribir " + strReplaceAll + " (" + file2.length() + " de " + bArrDecode.length + " bytes)";
                    }
                    android.net.Uri uri = android.net.Uri.parse("content://com.toby.notas.ia.photos/s/" + android.net.Uri.encode(strReplaceAll));
                    try {
                        java.io.InputStream inputStreamOpenInputStream = app.avisos.notas.MainActivity.this.getContentResolver().openInputStream(uri);
                        int i2 = inputStreamOpenInputStream.read();
                        inputStreamOpenInputStream.close();
                        if (i2 < 0 && bArrDecode.length > 0) {
                            return "ERR|El proveedor devolvió un archivo vacío: " + strReplaceAll;
                        }
                        arrayList.add(uri);
                        arrayList2.add(jSONObject.optString("m", "application/octet-stream"));
                        length += (long) bArrDecode.length;
                        sb.append(strReplaceAll).append(" ").append(bArrDecode.length / 1024).append(" KB; ");
                        i++;
                        jSONArray = jSONArray2;
                        file = file3;
                    } catch (java.lang.Throwable th) {
                        return "ERR|El proveedor no puede leer " + strReplaceAll + ": " + th;
                    }
                }
                final java.io.File file4 = file;
                if (arrayList.isEmpty()) {
                    intent = new android.content.Intent("android.intent.action.SEND");
                    intent.setType("text/plain");
                    intent.putExtra("android.intent.extra.TEXT", str2);
                    if (!str.isEmpty()) {
                        intent.putExtra("android.intent.extra.SUBJECT", str);
                    }
                } else {
                    if (arrayList.size() == 1) {
                        intent = new android.content.Intent("android.intent.action.SEND");
                        intent.setType((java.lang.String) arrayList2.get(0));
                        intent.putExtra("android.intent.extra.STREAM", arrayList.get(0));
                    } else {
                        android.content.Intent intent2 = new android.content.Intent("android.intent.action.SEND_MULTIPLE");
                        java.lang.String str4 = ((java.lang.String) arrayList2.get(0)).split("/")[0];
                        java.util.Iterator it = arrayList2.iterator();
                        boolean z = true;
                        while (it.hasNext()) {
                            if (!((java.lang.String) it.next()).startsWith(str4 + "/")) {
                                z = false;
                            }
                        }
                        intent2.setType(z ? str4 + "/*" : "*/*");
                        intent2.putParcelableArrayListExtra("android.intent.extra.STREAM", arrayList);
                        intent = intent2;
                    }
                    if (!str.isEmpty()) {
                        intent.putExtra("android.intent.extra.SUBJECT", str);
                    }
                    android.content.ClipData clipDataNewRawUri = android.content.ClipData.newRawUri("nota", (android.net.Uri) arrayList.get(0));
                    for (int i3 = 1; i3 < arrayList.size(); i3++) {
                        clipDataNewRawUri.addItem(new android.content.ClipData.Item((android.net.Uri) arrayList.get(i3)));
                    }
                    intent.setClipData(clipDataNewRawUri);
                    intent.addFlags(1);
                }
                app.avisos.notas.MainActivity.this.runOnUiThread(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$Bridge$$ExternalSyntheticLambda0
                    @Override // java.lang.Runnable
                    public final void run() {
                        m6lambda$shareOut$1$appavisosnotasMainActivity$Bridge(intent);
                    }
                });
                new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$Bridge$$ExternalSyntheticLambda1
                    @Override // java.lang.Runnable
                    public final void run() {
                        m7lambda$shareOut$2$appavisosnotasMainActivity$Bridge(file4);
                    }
                }, 600000L);
                return "OK|" + arrayList.size() + "|" + (length / 1024) + "|" + ((java.lang.Object) sb) + "tipo " + intent.getType();
            } catch (java.lang.Throwable th2) {
                return "ERR|" + th2;
            }
        }

        /* JADX INFO: renamed from: lambda$shareOut$1$app-avisos-notas-MainActivity$Bridge, reason: not valid java name */
        /* synthetic */ void m6lambda$shareOut$1$appavisosnotasMainActivity$Bridge(android.content.Intent intent) {
            try {
                app.avisos.notas.MainActivity.this.startActivity(android.content.Intent.createChooser(intent, "Compartir nota"));
            } catch (java.lang.Throwable th) {
                app.avisos.notas.MainActivity.this.wv.evaluateJavascript("window.shareErr&&window.shareErr('" + java.lang.String.valueOf(th).replace("\\", "/").replace("'", " ").replace("\n", " ") + "')", null);
            }
        }

        /* JADX INFO: renamed from: lambda$shareOut$2$app-avisos-notas-MainActivity$Bridge, reason: not valid java name */
        /* synthetic */ void m7lambda$shareOut$2$appavisosnotasMainActivity$Bridge(java.io.File file) {
            delTree(file);
        }

        @android.webkit.JavascriptInterface
        public boolean netOnline() {
            return app.avisos.notas.MainActivity.this.netOk();
        }

        @android.webkit.JavascriptInterface
        public boolean bioEnrolled() {
            return sp().contains("ct") && sp().contains("iv");
        }

        @android.webkit.JavascriptInterface
        public void bioClear() {
            sp().edit().clear().apply();
            try {
                java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
                keyStore.load(null);
                keyStore.deleteEntry("notas_bio");
            } catch (java.lang.Throwable th) {
            }
        }

        void prompt(final javax.crypto.Cipher cipher, final boolean z, final java.lang.String str) {
            app.avisos.notas.MainActivity.this.runOnUiThread(new java.lang.Runnable() { // from class: app.avisos.notas.MainActivity$Bridge$$ExternalSyntheticLambda3
                @Override // java.lang.Runnable
                public final void run() {
                    m5lambda$prompt$4$appavisosnotasMainActivity$Bridge(z, cipher, str);
                }
            });
        }

        /* JADX INFO: renamed from: lambda$prompt$4$app-avisos-notas-MainActivity$Bridge, reason: not valid java name */
        /* synthetic */ void m5lambda$prompt$4$appavisosnotasMainActivity$Bridge(final boolean z, javax.crypto.Cipher cipher, final java.lang.String str) {
            try {
                android.hardware.biometrics.BiometricPrompt.Builder subtitle = new android.hardware.biometrics.BiometricPrompt.Builder(app.avisos.notas.MainActivity.this).setTitle("Notas").setSubtitle(z ? "Activa la huella" : "Desbloquear con huella");
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    subtitle.setAllowedAuthenticators(15);
                }
                subtitle.setNegativeButton("Usar contraseña", app.avisos.notas.MainActivity.this.getMainExecutor(), new android.content.DialogInterface.OnClickListener() { // from class: app.avisos.notas.MainActivity$Bridge$$ExternalSyntheticLambda2
                    @Override // android.content.DialogInterface.OnClickListener
                    public final void onClick(android.content.DialogInterface dialogInterface, int i) {
                        m4lambda$prompt$3$appavisosnotasMainActivity$Bridge(dialogInterface, i);
                    }
                });
                subtitle.build().authenticate(new android.hardware.biometrics.BiometricPrompt.CryptoObject(cipher), new android.os.CancellationSignal(), app.avisos.notas.MainActivity.this.getMainExecutor(), new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() { // from class: app.avisos.notas.MainActivity.Bridge.1
                    @Override // android.hardware.biometrics.BiometricPrompt.AuthenticationCallback
                    public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult authenticationResult) {
                        try {
                            javax.crypto.Cipher cipher2 = authenticationResult.getCryptoObject().getCipher();
                            if (z) {
                                app.avisos.notas.MainActivity.Bridge.this.sp().edit().putString("ct", android.util.Base64.encodeToString(cipher2.doFinal(str.getBytes("UTF-8")), 2)).putString("iv", android.util.Base64.encodeToString(cipher2.getIV(), 2)).apply();
                                app.avisos.notas.MainActivity.Bridge.this.res(true, "");
                            } else {
                                app.avisos.notas.MainActivity.Bridge.this.res(true, new java.lang.String(cipher2.doFinal(android.util.Base64.decode(app.avisos.notas.MainActivity.Bridge.this.sp().getString("ct", ""), 2)), "UTF-8"));
                            }
                        } catch (java.lang.Throwable th) {
                            app.avisos.notas.MainActivity.Bridge.this.res(false, "dec: " + th);
                        }
                    }

                    @Override // android.hardware.biometrics.BiometricPrompt.AuthenticationCallback
                    public void onAuthenticationError(int i, java.lang.CharSequence charSequence) {
                        app.avisos.notas.MainActivity.Bridge.this.res(false, (i == 10 || i == 13) ? "cancel" : "e" + i + ": " + ((java.lang.Object) charSequence));
                    }

                    @Override // android.hardware.biometrics.BiometricPrompt.AuthenticationCallback
                    public void onAuthenticationFailed() {
                    }
                });
            } catch (java.lang.Throwable th) {
                res(false, "prompt: " + th);
            }
        }

        /* JADX INFO: renamed from: lambda$prompt$3$app-avisos-notas-MainActivity$Bridge, reason: not valid java name */
        /* synthetic */ void m4lambda$prompt$3$appavisosnotasMainActivity$Bridge(android.content.DialogInterface dialogInterface, int i) {
            res(false, "cancel");
        }

        @android.webkit.JavascriptInterface
        public void bioEnroll(java.lang.String str) {
            try {
                bioClear();
                javax.crypto.KeyGenerator keyGenerator = javax.crypto.KeyGenerator.getInstance("AES", "AndroidKeyStore");
                android.security.keystore.KeyGenParameterSpec.Builder invalidatedByBiometricEnrollment = new android.security.keystore.KeyGenParameterSpec.Builder("notas_bio", 3).setBlockModes("GCM").setEncryptionPaddings("NoPadding").setKeySize(256).setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true);
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    invalidatedByBiometricEnrollment.setUserAuthenticationParameters(0, 2);
                }
                keyGenerator.init(invalidatedByBiometricEnrollment.build());
                javax.crypto.SecretKey secretKeyGenerateKey = keyGenerator.generateKey();
                javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(1, secretKeyGenerateKey);
                prompt(cipher, true, str);
            } catch (java.lang.Throwable th) {
                res(false, "enroll: " + th);
            }
        }

        @android.webkit.JavascriptInterface
        public void bioUnlock() {
            java.lang.String str;
            try {
                java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
                keyStore.load(null);
                javax.crypto.SecretKey secretKey = (javax.crypto.SecretKey) keyStore.getKey("notas_bio", null);
                byte[] bArrDecode = android.util.Base64.decode(sp().getString("iv", ""), 2);
                javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(2, secretKey, new javax.crypto.spec.GCMParameterSpec(128, bArrDecode));
                prompt(cipher, false, null);
            } catch (android.security.keystore.KeyPermanentlyInvalidatedException e) {
                str = "invalid";
                res(false, str);
            } catch (java.lang.Throwable th) {
                str = "key: " + th;
                res(false, str);
            }
        }

        @android.webkit.JavascriptInterface
        public void copyText(java.lang.String str) {
            ((android.content.ClipboardManager) app.avisos.notas.MainActivity.this.getSystemService("clipboard")).setPrimaryClip(android.content.ClipData.newPlainText("Notas", str));
        }

        @android.webkit.JavascriptInterface
        public void openUrl(java.lang.String str) {
            try {
                app.avisos.notas.MainActivity.this.startActivity(new android.content.Intent("android.intent.action.VIEW", android.net.Uri.parse(str)));
            } catch (java.lang.Exception e) {
            }
        }

        @android.webkit.JavascriptInterface
        public boolean saveFile(java.lang.String str, java.lang.String str2, java.lang.String str3) {
            try {
                byte[] bArrDecode = android.util.Base64.decode(str3, 0);
                android.content.ContentValues contentValues = new android.content.ContentValues();
                contentValues.put("_display_name", str);
                contentValues.put("mime_type", str2);
                if (android.os.Build.VERSION.SDK_INT < 29) {
                    java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(new java.io.File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS), str));
                    fileOutputStream.write(bArrDecode);
                    fileOutputStream.close();
                    return true;
                }
                contentValues.put("relative_path", android.os.Environment.DIRECTORY_DOWNLOADS);
                java.io.OutputStream outputStreamOpenOutputStream = app.avisos.notas.MainActivity.this.getContentResolver().openOutputStream(app.avisos.notas.MainActivity.this.getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, contentValues));
                outputStreamOpenOutputStream.write(bArrDecode);
                outputStreamOpenOutputStream.close();
                return true;
            } catch (java.lang.Exception e) {
                return false;
            }
        }
    }
}
