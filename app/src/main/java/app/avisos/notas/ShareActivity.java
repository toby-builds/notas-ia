package app.avisos.notas;

/* JADX INFO: loaded from: classes.dex */
public class ShareActivity extends android.app.Activity {
    static final long MAX = 20971520;

    @Override // android.app.Activity
    protected void onCreate(android.os.Bundle bundle) {
        java.lang.String strSave;
        super.onCreate(bundle);
        final android.content.Intent intent = getIntent();
        final java.util.ArrayList arrayList = new java.util.ArrayList();
        try {
            if ("android.intent.action.SEND_MULTIPLE".equals(intent.getAction())) {
                java.util.ArrayList parcelableArrayListExtra = intent.getParcelableArrayListExtra("android.intent.extra.STREAM");
                if (parcelableArrayListExtra != null) {
                    arrayList.addAll(parcelableArrayListExtra);
                }
            } else {
                android.net.Uri uri = (android.net.Uri) intent.getParcelableExtra("android.intent.extra.STREAM");
                if (uri != null) {
                    arrayList.add(uri);
                }
            }
        } catch (java.lang.Throwable th) {
        }
        if (!arrayList.isEmpty()) {
            android.widget.Toast.makeText(this, "Guardando en Notas...", 0).show();
            new java.lang.Thread(new java.lang.Runnable() { // from class: app.avisos.notas.ShareActivity$$ExternalSyntheticLambda1
                @Override // java.lang.Runnable
                public final void run() {
                    m9lambda$onCreate$1$appavisosnotasShareActivity(intent, arrayList);
                }
            }).start();
        } else {
            try {
                strSave = save(intent, null);
            } catch (java.lang.Throwable th2) {
                strSave = "No se pudo guardar";
            }
            done(strSave, false);
        }
    }

    /* JADX INFO: renamed from: lambda$onCreate$0$app-avisos-notas-ShareActivity, reason: not valid java name */
    /* synthetic */ void m8lambda$onCreate$0$appavisosnotasShareActivity(java.lang.String str, boolean z) {
        done(str, z);
    }

    /* JADX INFO: renamed from: lambda$onCreate$1$app-avisos-notas-ShareActivity, reason: not valid java name */
    /* synthetic */ void m9lambda$onCreate$1$appavisosnotasShareActivity(android.content.Intent intent, java.util.ArrayList arrayList) {
        java.lang.String texto;
        boolean bien;
        try {
            texto = save(intent, arrayList);
            bien = texto.startsWith("Guardado");
        } catch (java.lang.Throwable th) {
            texto = "No se pudo guardar: " + th;
            bien = false;
        }
        final java.lang.String strSave = texto;
        final boolean zStartsWith = bien;
        runOnUiThread(new java.lang.Runnable() { // from class: app.avisos.notas.ShareActivity$$ExternalSyntheticLambda0
            @Override // java.lang.Runnable
            public final void run() {
                m8lambda$onCreate$0$appavisosnotasShareActivity(strSave, zStartsWith);
            }
        });
    }

    void done(java.lang.String str, boolean z) {
        android.widget.Toast.makeText(this, str, 1).show();
        if (z) {
            try {
                android.content.Intent intent = new android.content.Intent(this, (java.lang.Class<?>) app.avisos.notas.MainActivity.class);
                intent.addFlags(805306368);
                startActivity(intent);
            } catch (java.lang.Throwable th) {
            }
        }
        finish();
    }

    java.lang.String nameOf(android.net.Uri uri, int i) {
        java.lang.String lastPathSegment = null;
        try {
            android.database.Cursor cursorQuery = getContentResolver().query(uri, new java.lang.String[]{"_display_name"}, null, null, null);
            if (cursorQuery != null) {
                try {
                    if (cursorQuery.moveToFirst()) {
                        lastPathSegment = cursorQuery.getString(0);
                    }
                } catch (java.lang.Throwable th) {
                    if (cursorQuery != null) {
                        try {
                            cursorQuery.close();
                        } catch (java.lang.Throwable th2) {
                            th.addSuppressed(th2);
                        }
                    }
                    throw th;
                }
            }
            if (cursorQuery != null) {
                cursorQuery.close();
            }
        } catch (java.lang.Throwable th3) {
        }
        if ((lastPathSegment == null || lastPathSegment.isEmpty()) && ((lastPathSegment = uri.getLastPathSegment()) == null || lastPathSegment.isEmpty())) {
            lastPathSegment = "archivo-" + (i + 1);
        }
        return lastPathSegment.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    java.lang.String save(android.content.Intent intent, java.util.ArrayList<android.net.Uri> arrayList) throws java.lang.Exception {
        int i;
        java.util.ArrayList<android.net.Uri> arrayList2 = arrayList;
        java.lang.String stringExtra = intent.getStringExtra("android.intent.extra.TEXT");
        java.lang.String stringExtra2 = intent.getStringExtra("android.intent.extra.SUBJECT");
        if (stringExtra2 == null) {
            stringExtra2 = intent.getStringExtra("android.intent.extra.TITLE");
        }
        java.lang.String string = getSharedPreferences("share", 0).getString("pub", "");
        int i2 = 1;
        boolean z = (arrayList2 == null || arrayList.isEmpty()) ? false : true;
        if (!z && (stringExtra == null || stringExtra.trim().isEmpty())) {
            return "No hay nada que guardar";
        }
        if (stringExtra != null && stringExtra.length() > 200000) {
            return "Es demasiado grande para guardarlo";
        }
        if (string.isEmpty()) {
            return "Abre Notas una vez para activar Compartir";
        }
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        if (stringExtra2 == null) {
            stringExtra2 = "";
        }
        jSONObject.put("t", stringExtra2);
        if (stringExtra == null) {
            stringExtra = "";
        }
        jSONObject.put("x", stringExtra);
        jSONObject.put("ts", java.lang.System.currentTimeMillis());
        if (!z) {
            i = 0;
        } else {
            org.json.JSONArray jSONArray = new org.json.JSONArray();
            long j = 0;
            int i3 = 0;
            int i4 = 0;
            while (i3 < arrayList.size()) {
                android.net.Uri uri = arrayList2.get(i3);
                java.lang.String type = getContentResolver().getType(uri);
                if (type == null) {
                    type = "application/octet-stream";
                }
                java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
                java.io.InputStream inputStreamOpenInputStream = getContentResolver().openInputStream(uri);
                if (inputStreamOpenInputStream == null) {
                    return "No pude leer el archivo " + (i3 + i2);
                }
                byte[] bArr = new byte[65536];
                while (true) {
                    int i5 = inputStreamOpenInputStream.read(bArr);
                    if (i5 > 0) {
                        byteArrayOutputStream.write(bArr, 0, i5);
                        org.json.JSONArray jSONArray2 = jSONArray;
                        j += (long) i5;
                        if (j > 20971520) {
                            inputStreamOpenInputStream.close();
                            return "Demasiado grande (máximo 20 MB en total). No se guardó nada";
                        }
                        jSONArray = jSONArray2;
                    } else {
                        break;
                    }
                }
                inputStreamOpenInputStream.close();
                org.json.JSONObject jSONObject2 = new org.json.JSONObject();
                jSONObject2.put("n", nameOf(uri, i3));
                jSONObject2.put("m", type);
                jSONObject2.put("d", app.avisos.notas.ShareCrypto.b64(byteArrayOutputStream.toByteArray()));
                jSONArray.put(jSONObject2);
                i4++;
                i3++;
                arrayList2 = arrayList;
                i2 = 1;
            }
            jSONObject.put("f", jSONArray);
            i = i4;
        }
        java.lang.String strSeal = app.avisos.notas.ShareCrypto.seal(string, jSONObject.toString().getBytes("UTF-8"));
        java.io.File file = new java.io.File(getFilesDir(), "inbox");
        file.mkdirs();
        java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(new java.io.File(file, java.lang.System.currentTimeMillis() + "-" + ((int) (java.lang.Math.random() * 100000.0d)) + ".json"));
        fileOutputStream.write(strSeal.getBytes("UTF-8"));
        fileOutputStream.close();
        if (z) {
            return "Guardado en Notas: " + i + (i > 1 ? " archivos" : " archivo");
        }
        return "Guardado en Notas (Rápidas)";
    }
}
