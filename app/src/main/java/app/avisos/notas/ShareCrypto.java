package app.avisos.notas;

/* JADX INFO: loaded from: classes.dex */
public class ShareCrypto {
    static final java.lang.String AL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    static java.lang.String b64(byte[] bArr) {
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        for (int i = 0; i < bArr.length; i += 3) {
            int i2 = i + 1;
            int i3 = i + 2;
            int i4 = ((bArr[i] & 255) << 16) | (i2 < bArr.length ? (bArr[i2] & 255) << 8 : 0) | (i3 < bArr.length ? bArr[i3] & 255 : 0);
            char cCharAt = '=';
            java.lang.StringBuilder sbAppend = sb.append("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charAt((i4 >> 18) & 63)).append("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charAt((i4 >> 12) & 63)).append(i2 < bArr.length ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charAt((i4 >> 6) & 63) : '=');
            if (i3 < bArr.length) {
                cCharAt = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charAt(i4 & 63);
            }
            sbAppend.append(cCharAt);
        }
        return sb.toString();
    }

    static byte[] unb64(java.lang.String str) {
        java.lang.String strReplaceAll = str.replaceAll("[^A-Za-z0-9+/]", "");
        java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
        int iIndexOf = 0;
        int i = 0;
        for (int i2 = 0; i2 < strReplaceAll.length(); i2++) {
            iIndexOf = (iIndexOf << 6) | "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(strReplaceAll.charAt(i2));
            i += 6;
            if (i >= 8) {
                i -= 8;
                byteArrayOutputStream.write((iIndexOf >> i) & 255);
            }
        }
        return byteArrayOutputStream.toByteArray();
    }

    public static java.lang.String seal(java.lang.String str, byte[] bArr) throws java.lang.Exception {
        java.security.PublicKey publicKeyGeneratePublic = java.security.KeyFactory.getInstance("RSA").generatePublic(new java.security.spec.X509EncodedKeySpec(unb64(str)));
        byte[] bArr2 = new byte[32];
        byte[] bArr3 = new byte[12];
        java.security.SecureRandom secureRandom = new java.security.SecureRandom();
        secureRandom.nextBytes(bArr2);
        secureRandom.nextBytes(bArr3);
        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(1, new javax.crypto.spec.SecretKeySpec(bArr2, "AES"), new javax.crypto.spec.GCMParameterSpec(128, bArr3));
        byte[] bArrDoFinal = cipher.doFinal(bArr);
        javax.crypto.Cipher cipher2 = javax.crypto.Cipher.getInstance("RSA/ECB/OAEPPadding");
        cipher2.init(1, publicKeyGeneratePublic, new javax.crypto.spec.OAEPParameterSpec("SHA-256", "MGF1", java.security.spec.MGF1ParameterSpec.SHA256, javax.crypto.spec.PSource.PSpecified.DEFAULT));
        return "{\"k\":\"" + b64(cipher2.doFinal(bArr2)) + "\",\"iv\":\"" + b64(bArr3) + "\",\"ct\":\"" + b64(bArrDoFinal) + "\"}";
    }
}
