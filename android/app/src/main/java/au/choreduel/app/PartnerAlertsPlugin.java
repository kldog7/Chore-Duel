package au.choreduel.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;

/** Lets the app tell the background check who is playing and what they have already seen. */
@CapacitorPlugin(name = "PartnerAlerts")
public class PartnerAlertsPlugin extends Plugin {

    private boolean scheduled = false;

    @PluginMethod
    public void configure(PluginCall call) {
        SharedPreferences prefs = PartnerAlertsWorker.prefs(getContext());
        prefs.edit()
            .putString("url", call.getString("url"))
            .putString("key", call.getString("key"))
            .putString("token", call.getString("token"))
            .putString("since", call.getString("seenUntil"))
            .apply();
        if (!scheduled) {
            // 15 minutes is the shortest repeat Android allows.
            PeriodicWorkRequest work = new PeriodicWorkRequest.Builder(PartnerAlertsWorker.class, 15, TimeUnit.MINUTES)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build();
            WorkManager.getInstance(getContext())
                .enqueueUniquePeriodicWork(PartnerAlertsWorker.NAME, ExistingPeriodicWorkPolicy.KEEP, work);
            scheduled = true;
        }
        PushService.register(getContext());
        call.resolve();
    }

    @PluginMethod
    public void show(PluginCall call) {
        try {
            PartnerAlertsWorker.show(getContext(), call.getArray("alerts"));
            call.resolve();
        } catch (JSONException e) {
            call.reject("Bad alert", e);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(new JSObject()
            .put("allowed", NotificationManagerCompat.from(getContext()).areNotificationsEnabled())
            .put("instant", PushService.ready(getContext()))
            .put("checked", PartnerAlertsWorker.prefs(getContext()).getLong("checked", 0)));
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        getContext().startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve();
    }
}
