package app.avisos.notas;

/* JADX INFO: loaded from: classes.dex */
public class PhotoProvider extends android.content.ContentProvider {
    @Override // android.content.ContentProvider
    public boolean onCreate() {
        return true;
    }

    boolean shared(android.net.Uri uri) {
        java.lang.String path = uri.getPath();
        return path != null && path.startsWith("/s/");
    }

    java.io.File fileOf(android.net.Uri uri) {
        return new java.io.File(getContext().getCacheDir(), (shared(uri) ? "share/" : "photos/") + uri.getLastPathSegment());
    }

    @Override // android.content.ContentProvider
    public android.os.ParcelFileDescriptor openFile(android.net.Uri uri, java.lang.String str) throws java.io.FileNotFoundException {
        java.io.File fileFileOf = fileOf(uri);
        if (!shared(uri)) {
            if (!fileFileOf.getParentFile().exists()) {
                fileFileOf.getParentFile().mkdirs();
            }
            return android.os.ParcelFileDescriptor.open(fileFileOf, str.contains("w") ? 1006632960 : 268435456);
        }
        if (str.contains("w") || !fileFileOf.exists()) {
            throw new java.io.FileNotFoundException();
        }
        return android.os.ParcelFileDescriptor.open(fileFileOf, 268435456);
    }

    @Override // android.content.ContentProvider
    public android.database.Cursor query(android.net.Uri uri, java.lang.String[] strArr, java.lang.String str, java.lang.String[] strArr2, java.lang.String str2) {
        if (!shared(uri)) {
            return null;
        }
        java.io.File fileFileOf = fileOf(uri);
        android.database.MatrixCursor matrixCursor = new android.database.MatrixCursor(new java.lang.String[]{"_display_name", "_size"});
        matrixCursor.addRow(new java.lang.Object[]{uri.getLastPathSegment(), java.lang.Long.valueOf(fileFileOf.length())});
        return matrixCursor;
    }

    @Override // android.content.ContentProvider
    public java.lang.String getType(android.net.Uri uri) {
        java.lang.String lowerCase = uri.getLastPathSegment() == null ? "" : uri.getLastPathSegment().toLowerCase();
        if (lowerCase.endsWith(".jpg") || lowerCase.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (lowerCase.endsWith(".png")) {
            return "image/png";
        }
        if (lowerCase.endsWith(".webp")) {
            return "image/webp";
        }
        if (lowerCase.endsWith(".gif")) {
            return "image/gif";
        }
        if (lowerCase.endsWith(".webm")) {
            return "audio/webm";
        }
        if (lowerCase.endsWith(".m4a") || lowerCase.endsWith(".mp4")) {
            return "audio/mp4";
        }
        if (lowerCase.endsWith(".ogg")) {
            return "audio/ogg";
        }
        if (lowerCase.endsWith(".mp3")) {
            return "audio/mpeg";
        }
        if (lowerCase.endsWith(".pdf")) {
            return "application/pdf";
        }
        if (lowerCase.endsWith(".txt")) {
            return "text/plain";
        }
        return shared(uri) ? "application/octet-stream" : "image/jpeg";
    }

    @Override // android.content.ContentProvider
    public android.net.Uri insert(android.net.Uri uri, android.content.ContentValues contentValues) {
        return null;
    }

    @Override // android.content.ContentProvider
    public int delete(android.net.Uri uri, java.lang.String str, java.lang.String[] strArr) {
        return 0;
    }

    @Override // android.content.ContentProvider
    public int update(android.net.Uri uri, android.content.ContentValues contentValues, java.lang.String str, java.lang.String[] strArr) {
        return 0;
    }
}
