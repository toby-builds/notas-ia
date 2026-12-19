package app.avisos.notas;

/* JADX INFO: loaded from: classes2.dex */
public class PdfKit {
    private static java.io.File archivo;
    private static android.graphics.pdf.PdfRenderer motor;
    private static android.os.ParcelFileDescriptor pfd;

    public static int open(java.lang.String str) {
        close();
        try {
            archivo = java.io.File.createTempFile("lector", ".pdf");
            java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(archivo);
            fileOutputStream.write(android.util.Base64.decode(str, 0));
            fileOutputStream.close();
            pfd = android.os.ParcelFileDescriptor.open(archivo, 268435456);
            motor = new android.graphics.pdf.PdfRenderer(pfd);
            return motor.getPageCount();
        } catch (java.lang.Throwable th) {
            close();
            return -1;
        }
    }

    public static java.lang.String page(int i, int i2) {
        if (motor == null) {
            return "";
        }
        try {
            int pageCount = motor.getPageCount();
            if (i >= 0 && i < pageCount) {
                android.graphics.pdf.PdfRenderer.Page pageOpenPage = motor.openPage(i);
                if (i2 <= 0) {
                    i2 = 1000;
                }
                android.graphics.Bitmap bitmapCreateBitmap = android.graphics.Bitmap.createBitmap(i2, (int) java.lang.Math.max(1L, java.lang.Math.round((((double) pageOpenPage.getHeight()) * ((double) i2)) / ((double) pageOpenPage.getWidth()))), android.graphics.Bitmap.Config.ARGB_8888);
                bitmapCreateBitmap.eraseColor(-1);
                pageOpenPage.render(bitmapCreateBitmap, null, null, 1);
                pageOpenPage.close();
                java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
                bitmapCreateBitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 90, byteArrayOutputStream);
                bitmapCreateBitmap.recycle();
                return android.util.Base64.encodeToString(byteArrayOutputStream.toByteArray(), 2);
            }
            return "";
        } catch (java.lang.Throwable th) {
            return "";
        }
    }

    public static void close() {
        try {
            if (motor != null) {
                motor.close();
            }
        } catch (java.lang.Throwable th) {
        }
        try {
            if (pfd != null) {
                pfd.close();
            }
        } catch (java.lang.Throwable th2) {
        }
        try {
            if (archivo != null) {
                archivo.delete();
            }
        } catch (java.lang.Throwable th3) {
        }
        motor = null;
        pfd = null;
        archivo = null;
    }
}
