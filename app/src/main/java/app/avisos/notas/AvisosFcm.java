package app.avisos.notas;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * El servicio que despierta a Notas cuando el portal escribe.
 *
 * Si la app esta abierta, se le pide que sincronice en el acto, con el mismo
 * enganche que ya usa cuando vuelve la conexion. Si esta cerrada, se deja un
 * aviso en la barra: al abrirlo, la app se pone al dia sola.
 */
public class AvisosFcm extends FirebaseMessagingService {

    private static final String CANAL = "notas_avisos";

    @Override
    public void onNewToken(String token) {
        Avisos.guardarToken(this, token);
    }

    @Override
    public void onMessageReceived(RemoteMessage mensaje) {
        // El contenido no importa: el aviso solo dice "hay copia nueva".
        android.util.Log.i("NotasAvisos", "aviso recibido");
        final android.webkit.WebView wv = MainActivity.web();
        if (wv != null) {
            wv.post(new Runnable() {
                @Override
                public void run() {
                    wv.evaluateJavascript("window.netChanged&&window.netChanged()", null);
                }
            });
            return;
        }
        avisar();
    }

    /** Aviso en la barra, para cuando la app no esta abierta. */
    private void avisar() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(new NotificationChannel(
                        CANAL, "Copia nueva", NotificationManager.IMPORTANCE_DEFAULT));
            }
            Intent abrir = new Intent(this, MainActivity.class);
            abrir.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int banderas = PendingIntent.FLAG_UPDATE_CURRENT;
            if (android.os.Build.VERSION.SDK_INT >= 23) banderas |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 0, abrir, banderas);
            Notification.Builder b = android.os.Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, CANAL)
                    : new Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.stat_notify_sync)
                    .setContentTitle("Notas")
                    .setContentText("Hay copia nueva: abre para ponerte al dia")
                    .setContentIntent(pi)
                    .setAutoCancel(true);
            nm.notify(1, b.build());
        } catch (Throwable e) {
            android.util.Log.w("NotasAvisos", "no se pudo avisar", e);
        }
    }
}
