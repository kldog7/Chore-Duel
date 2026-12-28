package au.choreduel.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Asks the server what the partner has done since the last look, and shows a notification for each. */
public class PartnerAlertsWorker extends Worker {

    static final String NAME = "partner-alerts";
    private static final String CHANNEL = "partner-alerts";

    public PartnerAlertsWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("partner_alerts", Context.MODE_PRIVATE);
    }

    @NonNull
    @Override
    public Result doWork() {
        check(getApplicationContext());
        return Result.success();
    }

    /** Runs one check at a time, so a push and the regular check don't report the same chore twice. */
    static synchronized void check(Context context) {
        SharedPreferences prefs = prefs(context);
        String token = prefs.getString("token", null);
        if (token == null) return;
        try {
            String since = prefs.getString("since", null);
            Reply reply = post(prefs, "partner_alerts",
                new JSONObject().put("p_token", token).put("p_after", since == null ? JSONObject.NULL : since));
            if (reply.body.contains("BAD_TOKEN")) { // this player has moved to another phone
                prefs.edit().clear().apply();
                WorkManager.getInstance(context).cancelUniqueWork(NAME);
                return;
            }
            if (reply.status != 200) throw new IOException("HTTP " + reply.status);

            JSONObject news = new JSONObject(reply.body);
            show(context, news.getJSONArray("alerts"));
            prefs.edit().putString("since", news.getString("now")).putLong("checked", System.currentTimeMillis()).apply();
        } catch (IOException | JSONException e) {
            Log.w(NAME, "Check failed, will look again next time", e);
        }
    }

    static class Reply {
        final int status;
        final String body;

        Reply(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    /** Calls one of the server's functions. */
    static Reply post(SharedPreferences prefs, String function, JSONObject args) throws IOException {
        HttpURLConnection http = (HttpURLConnection) new URL(
            prefs.getString("url", "") + "/rest/v1/rpc/" + function
        ).openConnection();
        http.setConnectTimeout(8_000);
        http.setReadTimeout(8_000);
        http.setRequestMethod("POST");
        http.setRequestProperty("Content-Type", "application/json");
        http.setRequestProperty("apikey", prefs.getString("key", ""));
        http.setDoOutput(true);
        try (OutputStream out = http.getOutputStream()) {
            out.write(args.toString().getBytes(StandardCharsets.UTF_8));
        }
        int status = http.getResponseCode();
        return new Reply(status, read(status < 400 ? http.getInputStream() : http.getErrorStream()));
    }

    static void show(Context context, JSONArray alerts) throws JSONException {
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        manager.createNotificationChannel(
            new NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName("Partner's chores")
                .build()
        );
        PendingIntent open = PendingIntent.getActivity(
            context, 0,
            new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        for (int i = 0; i < alerts.length(); i++) {
            JSONObject alert = alerts.getJSONObject(i);
            manager.notify(alert.getString("id"), 100, new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_alert)
                .setColor(0xFFDE5B3B)
                .setContentTitle(alert.getString("title"))
                .setContentText(alert.getString("body"))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true) // the open app and the background check can both report one chore
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build());
        }
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int n; (n = stream.read(buffer)) > 0; ) out.write(buffer, 0, n);
            return out.toString("UTF-8");
        }
    }
}
