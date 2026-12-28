package au.choreduel.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import androidx.annotation.NonNull;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** Wakes the partner check the moment the server says there is something to see. */
public class PushService extends FirebaseMessagingService {

    private static final ExecutorService BACKGROUND = Executors.newSingleThreadExecutor();

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        PartnerAlertsWorker.check(this); // already off the main thread, with time for one request
    }

    @Override
    public void onNewToken(@NonNull String push) {
        register(this, push);
    }

    /** Builds without Firebase set up have no push, and rely on the regular check. */
    static boolean available(Context context) {
        return !FirebaseApp.getApps(context).isEmpty();
    }

    /** Tells the server where to reach this phone. Does nothing if it already knows. */
    static void register(Context context) {
        if (!available(context)) return;
        Context app = context.getApplicationContext();
        FirebaseMessaging.getInstance().getToken()
            .addOnSuccessListener(BACKGROUND, (push) -> register(app, push))
            .addOnFailureListener((e) -> Log.w(PartnerAlertsWorker.NAME, "No push address yet", e));
    }

    private static synchronized void register(Context context, String push) {
        SharedPreferences prefs = PartnerAlertsWorker.prefs(context);
        String token = prefs.getString("token", null);
        if (token == null || isRegistered(prefs, token, push)) return;
        try {
            PartnerAlertsWorker.Reply reply = PartnerAlertsWorker.post(
                prefs, "set_push_token", new JSONObject().put("p_token", token).put("p_push", push)
            );
            if (reply.status >= 300) throw new IOException("HTTP " + reply.status);
            prefs.edit().putString("registered", token + " " + push).apply();
        } catch (IOException | JSONException e) {
            Log.w(PartnerAlertsWorker.NAME, "Couldn't register for push, will try again", e);
        }
    }

    private static boolean isRegistered(SharedPreferences prefs, String token, String push) {
        return (token + " " + push).equals(prefs.getString("registered", null));
    }

    /** Whether the server can reach this phone straight away. */
    static boolean ready(Context context) {
        SharedPreferences prefs = PartnerAlertsWorker.prefs(context);
        return available(context) && prefs.getString("registered", "").startsWith(prefs.getString("token", "none") + " ");
    }
}
