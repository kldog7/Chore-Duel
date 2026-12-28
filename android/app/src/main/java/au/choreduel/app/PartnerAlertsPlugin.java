package au.choreduel.app;

import android.content.SharedPreferences;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.TimeUnit;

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
        call.resolve();
    }
}
