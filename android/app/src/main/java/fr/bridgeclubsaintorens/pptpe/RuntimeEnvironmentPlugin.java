package fr.bridgeclubsaintorens.pptpe;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "RuntimeEnvironment")
public class RuntimeEnvironmentPlugin extends Plugin {
    private static final String PREFERENCES = "ppbcsto_environment";
    private static final String KEY = "mode";

    @PluginMethod
    public void getMode(PluginCall call) {
        String mode = getContext().getSharedPreferences(PREFERENCES, 0).getString(KEY, "test");
        JSObject result = new JSObject();
        result.put("mode", mode);
        call.resolve(result);
    }

    @PluginMethod
    public void getBuildInfo(PluginCall call) {
        JSObject result = new JSObject();
        try {
            var packageManager = getContext().getPackageManager();
            var packageInfo = packageManager.getPackageInfo(getContext().getPackageName(), 0);
            long versionCode = packageInfo.getLongVersionCode();
            String buildType = getContext().getPackageName().endsWith(".debug") ? "debug" : "release";
            result.put("version", packageInfo.versionName);
            result.put("versionCode", versionCode);
            result.put("buildType", buildType);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Version ppBCSTO indisponible.", error);
        }
    }

    @PluginMethod
    public void selectModeAndExit(PluginCall call) {
        String mode = call.getString("mode");
        if (!"test".equals(mode) && !"production".equals(mode)) {
            call.reject("Environnement invalide.");
            return;
        }
        SharedPreferences preferences = getContext().getSharedPreferences(PREFERENCES, 0);
        if (!preferences.edit().putString(KEY, mode).commit()) {
            call.reject("Impossible d’enregistrer l’environnement.");
            return;
        }
        call.resolve();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            getActivity().finishAndRemoveTask();
            Process.killProcess(Process.myPid());
        }, 500);
    }
}
