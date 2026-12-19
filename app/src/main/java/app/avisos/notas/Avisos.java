package app.avisos.notas;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * El perro guardian de Notas: los avisos que despiertan a la app cuando el
 * portal escribe.
 *
 * El servidor no manda notas ni la contrasena: manda un mensaje de datos que
 * solo dice "hay copia nueva". La app, al recibirlo, hace lo mismo que al
 * abrirse: preguntar al servidor y bajarse lo que falte.
 *
 * El identificador del telefono (el token de FCM) se guarda aqui. Sin
 * google-services.json no hay Firebase y todo esto se queda callado, sin
 * romper nada: la app funciona igual, solo que sin avisos.
 */
public final class Avisos {

    private static final String PREFS = "notas_avisos";
    private static final String TOKEN = "token_fcm";
    /** Tema propio de Notas, para no mezclarse con Clave ni Recordatorios. */
    public static final String TEMA = "notas";

    private Avisos() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static void guardarToken(Context c, String token) {
        if (token == null || token.isEmpty()) return;
        prefs(c).edit().putString(TOKEN, token).apply();
        android.util.Log.i("NotasAvisos", "token guardado (" + token.length() + " caracteres)");
    }

    public static String token(Context c) {
        return prefs(c).getString(TOKEN, "");
    }

    /**
     * Al abrir la app: suscribirse al tema y pedir el identificador. Se llama
     * siempre, porque el identificador puede existir de antes y Firebase no
     * vuelve a avisar.
     */
    public static void asegurarSuscripcion(final Context c) {
        try {
            final Context app = c.getApplicationContext();
            com.google.firebase.messaging.FirebaseMessaging fb =
                    com.google.firebase.messaging.FirebaseMessaging.getInstance();
            fb.subscribeToTopic(TEMA);
            fb.getToken().addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<String>() {
                @Override
                public void onSuccess(String t) {
                    guardarToken(app, t);
                }
            });
        } catch (Throwable e) {
            // Sin Firebase configurado no hay avisos: la app sigue como siempre.
            android.util.Log.i("NotasAvisos", "sin Firebase: " + e.getMessage());
        }
    }
}
