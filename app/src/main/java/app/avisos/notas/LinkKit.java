package app.avisos.notas;

/* JADX INFO: loaded from: classes2.dex */
public class LinkKit {
    public static java.lang.String meta(java.lang.String str) {
        if (str == null || str.length() == 0) {
            return "{}";
        }
        java.net.HttpURLConnection httpURLConnection = null;
        try {
            java.net.URL url = new java.net.URL(str);
            java.lang.String protocol = url.getProtocol();
            if (!"http".equals(protocol) && !"https".equals(protocol)) {
                return "{}";
            }
            java.net.HttpURLConnection httpURLConnection2 = (java.net.HttpURLConnection) url.openConnection();
            try {
                httpURLConnection2.setConnectTimeout(2500);
                httpURLConnection2.setReadTimeout(3000);
                httpURLConnection2.setInstanceFollowRedirects(true);
                httpURLConnection2.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) Notas");
                httpURLConnection2.setRequestProperty("Accept", "text/html,application/xhtml+xml");
                if (httpURLConnection2.getResponseCode() / 100 != 2) {
                    if (httpURLConnection2 != null) {
                        try {
                            httpURLConnection2.disconnect();
                        } catch (java.lang.Throwable th) {
                        }
                    }
                    return "{}";
                }
                java.io.InputStream inputStream = httpURLConnection2.getInputStream();
                java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
                byte[] bArr = new byte[8192];
                int i = 0;
                do {
                    int i2 = inputStream.read(bArr);
                    if (i2 <= 0) {
                        break;
                    }
                    byteArrayOutputStream.write(bArr, 0, i2);
                    i += i2;
                } while (i <= 200000);
                inputStream.close();
                java.lang.String string = byteArrayOutputStream.toString("UTF-8");
                java.lang.String strMetaContent = metaContent(string, "og:title");
                if (vacio(strMetaContent)) {
                    strMetaContent = metaContent(string, "twitter:title");
                }
                if (vacio(strMetaContent)) {
                    java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("<title[^>]*>([^<]{1,300})</title>", 34).matcher(string);
                    if (matcher.find()) {
                        strMetaContent = matcher.group(1);
                    }
                }
                java.lang.String strMetaContent2 = metaContent(string, "og:image");
                if (vacio(strMetaContent2)) {
                    strMetaContent2 = metaContent(string, "og:image:url");
                }
                if (vacio(strMetaContent2)) {
                    strMetaContent2 = metaContent(string, "twitter:image");
                }
                java.lang.String str2 = "{\"title\":" + js(strMetaContent) + ",\"image\":" + js(strMetaContent2) + ",\"site\":" + js(metaContent(string, "og:site_name")) + "}";
                if (httpURLConnection2 != null) {
                    try {
                        httpURLConnection2.disconnect();
                    } catch (java.lang.Throwable th2) {
                    }
                }
                return str2;
            } catch (java.lang.Throwable th3) {
                httpURLConnection = httpURLConnection2;
            }
        } catch (java.lang.Throwable th4) {
        }
        if (httpURLConnection != null) {
            try {
                httpURLConnection.disconnect();
            } catch (java.lang.Throwable th5) {
            }
        }
        return "{}";
    }

    private static boolean vacio(java.lang.String str) {
        return str == null || str.trim().length() == 0;
    }

    private static java.lang.String metaContent(java.lang.String str, java.lang.String str2) {
        java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("<meta[^>]*>", 2).matcher(str);
        java.lang.String lowerCase = str2.toLowerCase();
        while (matcher.find()) {
            java.lang.String strGroup = matcher.group();
            if (strGroup.toLowerCase().contains(lowerCase)) {
                java.lang.String strAttr = attr(strGroup, "content");
                if (!vacio(strAttr)) {
                    return strAttr;
                }
            }
        }
        return null;
    }

    private static java.lang.String attr(java.lang.String str, java.lang.String str2) {
        java.util.regex.Matcher matcher = java.util.regex.Pattern.compile(str2 + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", 2).matcher(str);
        if (matcher.find()) {
            return matcher.group(2) != null ? matcher.group(2) : matcher.group(3);
        }
        return null;
    }

    private static java.lang.String js(java.lang.String str) {
        if (str == null) {
            return "null";
        }
        java.lang.StringBuilder sb = new java.lang.StringBuilder("\"");
        for (int i = 0; i < str.length(); i++) {
            char cCharAt = str.charAt(i);
            if (cCharAt == '\"' || cCharAt == '\\') {
                sb.append('\\').append(cCharAt);
            } else if (cCharAt == '\n') {
                sb.append("\\n");
            } else if (cCharAt == '\r') {
                sb.append("\\r");
            } else if (cCharAt == '\t') {
                sb.append("\\t");
            } else if (cCharAt < ' ') {
                sb.append(' ');
            } else {
                sb.append(cCharAt);
            }
        }
        return sb.append('\"').toString();
    }
}
