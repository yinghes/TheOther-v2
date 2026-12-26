package com.yinghes.theother;

import android.content.Context;
import android.content.Intent;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FocusNotification")
public class FocusNotificationPlugin extends Plugin implements FocusTimerService.ActionListener {
    private static final String TAG = "FocusNotificationPlugin";

    @Override
    public void load() {
        super.load();
        FocusTimerService.setActionListener(this);
    }

    @Override
    protected void handleOnDestroy() {
        FocusTimerService.clearActionListener(this);
        super.handleOnDestroy();
    }

    @Override
    public void onFocusAction(String action, long elapsedSecs) {
        JSObject payload = new JSObject();
        payload.put("action", action);
        payload.put("elapsedSecs", elapsedSecs);
        notifyListeners("focusAction", payload);
    }

    @PluginMethod
    public void start(PluginCall call) {
        FocusTimerService.setActionListener(this);
        String mode = call.getString("mode", "countdown");
        long totalSecs = getLongArg(call, "totalSecs", 0L);
        long elapsedSecs = getLongArg(call, "elapsedSecs", 0L);
        String targetTitle = call.getString("targetTitle", "");

        long seq = FocusTimerService.applyStartState(mode, totalSecs, elapsedSecs, targetTitle);

        Intent intent = new Intent(getContext(), FocusTimerService.class);
        intent.setAction(FocusTimerService.ACTION_START);
        intent.putExtra(FocusTimerService.EXTRA_MODE, mode);
        intent.putExtra(FocusTimerService.EXTRA_TOTAL_SECS, totalSecs);
        intent.putExtra(FocusTimerService.EXTRA_ELAPSED_SECS, elapsedSecs);
        intent.putExtra(FocusTimerService.EXTRA_TARGET_TITLE, targetTitle);
        intent.putExtra(FocusTimerService.EXTRA_STATE_SEQ, seq);

        startServiceSafely(intent);
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        FocusTimerService.setActionListener(this);
        String mode = call.getString("mode", null);
        Long totalSecs = getNullableLongArg(call, "totalSecs");
        Long elapsedSecs = getNullableLongArg(call, "elapsedSecs");
        String targetTitle = call.getString("targetTitle", null);

        long seq = FocusTimerService.applyPauseState(mode, totalSecs, elapsedSecs, targetTitle);
        FocusTimerService.LiveState state = FocusTimerService.getLiveState();

        Intent intent = new Intent(getContext(), FocusTimerService.class);
        intent.setAction(FocusTimerService.ACTION_PAUSE);
        intent.putExtra(FocusTimerService.EXTRA_MODE, state.mode);
        intent.putExtra(FocusTimerService.EXTRA_TOTAL_SECS, state.totalSecs);
        intent.putExtra(FocusTimerService.EXTRA_ELAPSED_SECS, state.elapsedSecs);
        intent.putExtra(FocusTimerService.EXTRA_TARGET_TITLE, state.targetTitle);
        intent.putExtra(FocusTimerService.EXTRA_STATE_SEQ, seq);

        startServiceSafely(intent);
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        FocusTimerService.setActionListener(this);
        String mode = call.getString("mode", null);
        Long totalSecs = getNullableLongArg(call, "totalSecs");
        Long elapsedSecs = getNullableLongArg(call, "elapsedSecs");
        String targetTitle = call.getString("targetTitle", null);

        long seq = FocusTimerService.applyResumeState(mode, totalSecs, elapsedSecs, targetTitle);
        FocusTimerService.LiveState state = FocusTimerService.getLiveState();

        Intent intent = new Intent(getContext(), FocusTimerService.class);
        intent.setAction(FocusTimerService.ACTION_RESUME);
        intent.putExtra(FocusTimerService.EXTRA_MODE, state.mode);
        intent.putExtra(FocusTimerService.EXTRA_TOTAL_SECS, state.totalSecs);
        intent.putExtra(FocusTimerService.EXTRA_ELAPSED_SECS, state.elapsedSecs);
        intent.putExtra(FocusTimerService.EXTRA_TARGET_TITLE, state.targetTitle);
        intent.putExtra(FocusTimerService.EXTRA_STATE_SEQ, seq);

        startServiceSafely(intent);
        call.resolve();
    }

    @PluginMethod
    public void updateTarget(PluginCall call) {
        String targetTitle = call.getString("targetTitle", "");
        FocusTimerService.applyUpdateTarget(targetTitle);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            FocusTimerService.clearStateAndStop(ctx);
        }
        call.resolve();
    }

    @PluginMethod
    public void getLiveState(PluginCall call) {
        FocusTimerService.setActionListener(this);
        FocusTimerService.LiveState state = FocusTimerService.getLiveState();
        JSObject ret = new JSObject();
        ret.put("active", state.active);
        ret.put("phase", state.phase);
        ret.put("mode", state.mode);
        ret.put("totalSecs", state.totalSecs);
        ret.put("elapsedSecs", state.elapsedSecs);
        ret.put("targetTitle", state.targetTitle);
        call.resolve(ret);
    }

    private void startServiceSafely(Intent intent) {
        Context ctx = getContext();
        if (ctx == null) {
            return;
        }
        try {
            ContextCompat.startForegroundService(ctx, intent);
        } catch (Throwable t) {
            Log.w(TAG, "startForegroundService failed, trying startService fallback", t);
            try {
                ctx.startService(intent);
            } catch (Throwable fallbackErr) {
                Log.w(TAG, "startService fallback also failed", fallbackErr);
            }
        }
    }

    private long getLongArg(PluginCall call, String key, long fallback) {
        Long value = getNullableLongArg(call, key);
        return value != null ? value : fallback;
    }

    private Long getNullableLongArg(PluginCall call, String key) {
        if (call == null || call.getData() == null || !call.getData().has(key) || call.getData().isNull(key)) {
            return null;
        }
        try {
            double val = call.getData().getDouble(key);
            if (Double.isNaN(val) || Double.isInfinite(val)) {
                return null;
            }
            return Math.max(0L, Math.round(val));
        } catch (Exception e) {
            Integer intVal = call.getInt(key);
            return intVal != null ? Math.max(0L, intVal.longValue()) : null;
        }
    }
}
