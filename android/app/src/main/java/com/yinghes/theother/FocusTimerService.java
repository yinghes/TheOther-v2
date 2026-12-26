package com.yinghes.theother;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import java.lang.ref.WeakReference;
import java.util.Locale;

/**
 * Android 6-15 (API 23-35) foreground service that maintains authoritative wall-clock
 * focus timer state and renders a live countdown/stopwatch notification with inline controls.
 */
public class FocusTimerService extends Service {
    private static final String TAG = "FocusTimerService";

    public static final String CHANNEL_LIVE = "theother_focus_live";
    public static final String CHANNEL_DONE = "theother_focus_done";

    public static final int NOTIF_ID_LIVE = 4101;
    public static final int NOTIF_ID_DONE = 4102;

    public static final String ACTION_START = "com.yinghes.theother.focus.ACTION_START";
    public static final String ACTION_PAUSE = "com.yinghes.theother.focus.ACTION_PAUSE";
    public static final String ACTION_RESUME = "com.yinghes.theother.focus.ACTION_RESUME";
    public static final String ACTION_UPDATE_TARGET = "com.yinghes.theother.focus.ACTION_UPDATE_TARGET";
    public static final String ACTION_STOP = "com.yinghes.theother.focus.ACTION_STOP";

    public static final String ACTION_TOGGLE_PAUSE = "com.yinghes.theother.focus.ACTION_TOGGLE_PAUSE";
    public static final String ACTION_COMPLETE = "com.yinghes.theother.focus.ACTION_COMPLETE";
    public static final String ACTION_CANCEL = "com.yinghes.theother.focus.ACTION_CANCEL";

    public static final String EXTRA_MODE = "mode";
    public static final String EXTRA_TOTAL_SECS = "totalSecs";
    public static final String EXTRA_ELAPSED_SECS = "elapsedSecs";
    public static final String EXTRA_TARGET_TITLE = "targetTitle";
    public static final String EXTRA_STATE_SEQ = "stateSeq";

    private static final int REQ_CONTENT = 4100;
    private static final int REQ_TOGGLE_PAUSE = 4111;
    private static final int REQ_COMPLETE = 4112;
    private static final int REQ_CANCEL = 4113;
    private static final int REQ_DONE_CONTENT = 4120;

    public interface ActionListener {
        void onFocusAction(String action, long elapsedSecs);
    }

    public static final class LiveState {
        public final boolean active;
        public final String phase; // "idle" | "running" | "paused" | "finished"
        public final String mode;  // "countdown" | "stopwatch" | "break"
        public final long totalSecs;
        public final long elapsedSecs;
        public final String targetTitle;

        public LiveState(
                boolean active,
                String phase,
                String mode,
                long totalSecs,
                long elapsedSecs,
                String targetTitle
        ) {
            this.active = active;
            this.phase = phase;
            this.mode = mode;
            this.totalSecs = totalSecs;
            this.elapsedSecs = elapsedSecs;
            this.targetTitle = targetTitle;
        }
    }

    // Authoritative wall-clock timing state shared safely with FocusNotificationPlugin.
    private static final Object STATE_LOCK = new Object();
    private static volatile boolean sActive = false;
    private static volatile String sPhase = "idle";
    private static volatile String sMode = "countdown";
    private static volatile long sTotalSecs = 0L;
    private static volatile long sAccumulatedSecs = 0L;
    private static volatile long sStartedAtMs = 0L;
    private static volatile String sTargetTitle = "自由专注";
    private static long sStateSeq = 0L;

    private static volatile WeakReference<ActionListener> sActionListenerRef = new WeakReference<>(null);
    private static volatile WeakReference<FocusTimerService> sRunningInstanceRef = new WeakReference<>(null);

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean isForeground = false;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            final LiveState snapshot;
            final boolean shouldFinish;
            final long startedAtSnapshot;
            synchronized (STATE_LOCK) {
                if (!sActive || !"running".equals(sPhase)) {
                    return;
                }
                long elapsed = computeElapsedSecsLocked();
                shouldFinish = !"stopwatch".equals(sMode) && sTotalSecs > 0L && elapsed >= sTotalSecs;
                startedAtSnapshot = sStartedAtMs;
                snapshot = new LiveState(sActive, sPhase, sMode, sTotalSecs, elapsed, sTargetTitle);
            }

            if (shouldFinish) {
                handleFinish();
                return;
            }

            updateLiveNotification(snapshot);
            scheduleNextTick(startedAtSnapshot);
        }
    };

    // --- Static bridge API for FocusNotificationPlugin ---

    public static void setActionListener(@Nullable ActionListener listener) {
        sActionListenerRef = new WeakReference<>(listener);
    }

    public static void clearActionListener(@Nullable ActionListener listener) {
        WeakReference<ActionListener> ref = sActionListenerRef;
        if (ref != null && ref.get() == listener) {
            sActionListenerRef = new WeakReference<>(null);
        }
    }

    public static LiveState getLiveState() {
        synchronized (STATE_LOCK) {
            long elapsed = computeElapsedSecsLocked();
            String phase = sPhase;
            boolean active = sActive;
            if (active
                    && "running".equals(phase)
                    && !"stopwatch".equals(sMode)
                    && sTotalSecs > 0L
                    && elapsed >= sTotalSecs) {
                active = false;
                phase = "finished";
                elapsed = sTotalSecs;
            }
            return new LiveState(active, phase, sMode, sTotalSecs, elapsed, sTargetTitle);
        }
    }

    public static long applyStartState(String mode, long totalSecs, long elapsedSecs, String targetTitle) {
        synchronized (STATE_LOCK) {
            sMode = normalizeMode(mode);
            sTotalSecs = Math.max(0L, totalSecs);
            long clampedElapsed = Math.max(0L, elapsedSecs);
            if (!"stopwatch".equals(sMode) && sTotalSecs > 0L && clampedElapsed > sTotalSecs) {
                clampedElapsed = sTotalSecs;
            }
            sAccumulatedSecs = clampedElapsed;
            sStartedAtMs = SystemClock.elapsedRealtime();
            sTargetTitle = normalizeTargetTitle(targetTitle, sMode);
            sActive = true;
            sPhase = "running";
            return ++sStateSeq;
        }
    }

    public static long applyPauseState(
            @Nullable String mode,
            @Nullable Long totalSecs,
            @Nullable Long elapsedSecs,
            @Nullable String targetTitle
    ) {
        synchronized (STATE_LOCK) {
            if (mode != null && !mode.trim().isEmpty()) {
                sMode = normalizeMode(mode);
            }
            if (totalSecs != null) {
                sTotalSecs = Math.max(0L, totalSecs);
            }
            long currentElapsed = elapsedSecs != null ? Math.max(0L, elapsedSecs) : computeElapsedSecsLocked();
            if (!"stopwatch".equals(sMode) && sTotalSecs > 0L && currentElapsed > sTotalSecs) {
                currentElapsed = sTotalSecs;
            }
            sAccumulatedSecs = currentElapsed;
            sStartedAtMs = 0L;
            if (targetTitle != null && !targetTitle.trim().isEmpty()) {
                sTargetTitle = targetTitle.trim();
            } else if (sTargetTitle == null || sTargetTitle.isEmpty()) {
                sTargetTitle = defaultTitleForMode(sMode);
            }
            sActive = true;
            sPhase = "paused";
            return ++sStateSeq;
        }
    }

    public static long applyResumeState(
            @Nullable String mode,
            @Nullable Long totalSecs,
            @Nullable Long elapsedSecs,
            @Nullable String targetTitle
    ) {
        synchronized (STATE_LOCK) {
            if (mode != null && !mode.trim().isEmpty()) {
                sMode = normalizeMode(mode);
            }
            if (totalSecs != null) {
                sTotalSecs = Math.max(0L, totalSecs);
            }
            long currentElapsed = elapsedSecs != null ? Math.max(0L, elapsedSecs) : computeElapsedSecsLocked();
            if (!"stopwatch".equals(sMode) && sTotalSecs > 0L && currentElapsed > sTotalSecs) {
                currentElapsed = sTotalSecs;
            }
            sAccumulatedSecs = currentElapsed;
            sStartedAtMs = SystemClock.elapsedRealtime();
            if (targetTitle != null && !targetTitle.trim().isEmpty()) {
                sTargetTitle = targetTitle.trim();
            } else if (sTargetTitle == null || sTargetTitle.isEmpty()) {
                sTargetTitle = defaultTitleForMode(sMode);
            }
            sActive = true;
            sPhase = "running";
            return ++sStateSeq;
        }
    }

    public static void applyUpdateTarget(@Nullable String targetTitle) {
        final boolean activeNow;
        synchronized (STATE_LOCK) {
            sTargetTitle = normalizeTargetTitle(targetTitle, sMode);
            activeNow = sActive;
            sStateSeq++;
        }
        if (activeNow) {
            FocusTimerService instance = sRunningInstanceRef.get();
            if (instance != null) {
                instance.postRefreshFromState();
            }
        }
    }

    public static void clearStateAndStop(Context context) {
        synchronized (STATE_LOCK) {
            resetStateLocked();
            sStateSeq++;
        }
        FocusTimerService instance = sRunningInstanceRef.get();
        if (instance != null) {
            instance.mainHandler.post(instance::shutdownServiceCleanly);
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIF_ID_LIVE);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to cancel live notification on stop", t);
        }
        try {
            context.stopService(new Intent(context, FocusTimerService.class));
        } catch (Throwable t) {
            Log.w(TAG, "Failed to stop FocusTimerService", t);
        }
    }

    // --- Service lifecycle ---

    @Override
    public void onCreate() {
        super.onCreate();
        sRunningInstanceRef = new WeakReference<>(this);
        ensureNotificationChannels();
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        sRunningInstanceRef = new WeakReference<>(this);
        ensureNotificationChannels();

        String action = intent != null ? intent.getAction() : null;

        if (ACTION_TOGGLE_PAUSE.equals(action)) {
            handleTogglePauseAction();
            return START_NOT_STICKY;
        }
        if (ACTION_COMPLETE.equals(action)) {
            handleCompleteAction();
            return START_NOT_STICKY;
        }
        if (ACTION_CANCEL.equals(action)) {
            handleCancelAction();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            synchronized (STATE_LOCK) {
                resetStateLocked();
                sStateSeq++;
            }
            shutdownServiceCleanly();
            return START_NOT_STICKY;
        }
        if (ACTION_UPDATE_TARGET.equals(action)) {
            if (intent != null && intent.hasExtra(EXTRA_TARGET_TITLE)) {
                String title = intent.getStringExtra(EXTRA_TARGET_TITLE);
                synchronized (STATE_LOCK) {
                    sTargetTitle = normalizeTargetTitle(title, sMode);
                }
            }
            syncRunningServiceToState(false);
            return START_NOT_STICKY;
        }

        // Plugin-initiated START / PAUSE / RESUME (possibly via startForegroundService).
        boolean calledViaFgs = ACTION_START.equals(action)
                || ACTION_PAUSE.equals(action)
                || ACTION_RESUME.equals(action);

        if (intent != null && calledViaFgs) {
            long intentSeq = intent.getLongExtra(EXTRA_STATE_SEQ, -1L);
            synchronized (STATE_LOCK) {
                // Only apply intent extras if state wasn't already advanced synchronously.
                if (intentSeq < 0L || intentSeq > sStateSeq) {
                    String mode = intent.getStringExtra(EXTRA_MODE);
                    long totalSecs = intent.getLongExtra(EXTRA_TOTAL_SECS, sTotalSecs);
                    long elapsedSecs = intent.getLongExtra(EXTRA_ELAPSED_SECS, computeElapsedSecsLocked());
                    String title = intent.getStringExtra(EXTRA_TARGET_TITLE);
                    if (ACTION_START.equals(action)) {
                        applyStartState(mode, totalSecs, elapsedSecs, title);
                    } else if (ACTION_PAUSE.equals(action)) {
                        applyPauseState(mode, totalSecs, elapsedSecs, title);
                    } else if (ACTION_RESUME.equals(action)) {
                        applyResumeState(mode, totalSecs, elapsedSecs, title);
                    }
                }
            }
            if (ACTION_START.equals(action)) {
                cancelNotificationSafe(NOTIF_ID_DONE);
            }
        }

        syncRunningServiceToState(calledViaFgs);
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        stopTicker();
        WeakReference<FocusTimerService> ref = sRunningInstanceRef;
        if (ref != null && ref.get() == this) {
            sRunningInstanceRef = new WeakReference<>(null);
        }
        stopForegroundCompat();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // --- Core state synchronization & action handlers ---

    private void postRefreshFromState() {
        mainHandler.post(() -> {
            LiveState state = readRawState();
            if (state.active) {
                updateLiveNotification(state);
            }
        });
    }

    private void syncRunningServiceToState(boolean mustHonorStartForegroundContract) {
        final LiveState state;
        final boolean shouldFinish;
        final long startedAtSnapshot;
        synchronized (STATE_LOCK) {
            long elapsed = computeElapsedSecsLocked();
            state = new LiveState(sActive, sPhase, sMode, sTotalSecs, elapsed, sTargetTitle);
            shouldFinish = sActive
                    && "running".equals(sPhase)
                    && !"stopwatch".equals(sMode)
                    && sTotalSecs > 0L
                    && elapsed >= sTotalSecs;
            startedAtSnapshot = sStartedAtMs;
        }

        if (!state.active) {
            // If launched via startForegroundService() right before stop(), call startForeground
            // briefly before stopping so Android 8+ never throws ForegroundServiceDidNotStartInTimeException.
            if (mustHonorStartForegroundContract && !isForeground) {
                promoteToForeground(buildLiveNotification(state));
            }
            shutdownServiceCleanly();
            return;
        }

        if (shouldFinish) {
            if (mustHonorStartForegroundContract && !isForeground) {
                promoteToForeground(buildLiveNotification(state));
            }
            handleFinish();
            return;
        }

        Notification notification = buildLiveNotification(state);
        if (!isForeground || mustHonorStartForegroundContract) {
            promoteToForeground(notification);
        } else {
            notifySafe(NOTIF_ID_LIVE, notification);
        }

        stopTicker();
        if ("running".equals(state.phase)) {
            scheduleNextTick(startedAtSnapshot);
        }
    }

    private void handleTogglePauseAction() {
        final String emittedAction;
        final long currentElapsed;
        final LiveState updatedState;
        final boolean shouldFinish;
        final long startedAtSnapshot;

        synchronized (STATE_LOCK) {
            if (!sActive) {
                shutdownServiceCleanly();
                return;
            }
            currentElapsed = computeElapsedSecsLocked();
            if ("running".equals(sPhase)) {
                sAccumulatedSecs = currentElapsed;
                sStartedAtMs = 0L;
                sPhase = "paused";
                sStateSeq++;
                emittedAction = "pause";
            } else if ("paused".equals(sPhase)) {
                sAccumulatedSecs = currentElapsed;
                sStartedAtMs = SystemClock.elapsedRealtime();
                sPhase = "running";
                sStateSeq++;
                emittedAction = "resume";
            } else {
                return;
            }
            startedAtSnapshot = sStartedAtMs;
            shouldFinish = "running".equals(sPhase)
                    && !"stopwatch".equals(sMode)
                    && sTotalSecs > 0L
                    && currentElapsed >= sTotalSecs;
            updatedState = new LiveState(sActive, sPhase, sMode, sTotalSecs, currentElapsed, sTargetTitle);
        }

        if (shouldFinish) {
            handleFinish();
            return;
        }

        stopTicker();
        if (!isForeground) {
            promoteToForeground(buildLiveNotification(updatedState));
        } else {
            updateLiveNotification(updatedState);
        }
        if ("running".equals(updatedState.phase)) {
            scheduleNextTick(startedAtSnapshot);
        }

        notifyPlugin(emittedAction, currentElapsed);
    }

    private void handleCompleteAction() {
        final long currentElapsed;
        synchronized (STATE_LOCK) {
            currentElapsed = computeElapsedSecsLocked();
            resetStateLocked();
            sStateSeq++;
        }
        shutdownServiceCleanly();
        notifyPlugin("complete", currentElapsed);
    }

    private void handleCancelAction() {
        synchronized (STATE_LOCK) {
            resetStateLocked();
            sStateSeq++;
        }
        shutdownServiceCleanly();
        notifyPlugin("cancel", 0L);
    }

    private void handleFinish() {
        final long finalTotalSecs;
        final String finalMode;
        final String finalTitle;
        synchronized (STATE_LOCK) {
            if (!sActive || !"running".equals(sPhase)) {
                return;
            }
            finalTotalSecs = sTotalSecs;
            finalMode = sMode;
            finalTitle = sTargetTitle;
            sActive = false;
            sPhase = "finished";
            sAccumulatedSecs = sTotalSecs;
            sStartedAtMs = 0L;
            sStateSeq++;
        }

        stopTicker();
        stopForegroundCompat();
        cancelNotificationSafe(NOTIF_ID_LIVE);
        postCompletionNotification(finalMode, finalTitle, finalTotalSecs);
        notifyPlugin("finished", finalTotalSecs);
        stopSelf();
    }

    private void shutdownServiceCleanly() {
        stopTicker();
        stopForegroundCompat();
        cancelNotificationSafe(NOTIF_ID_LIVE);
        stopSelf();
    }

    // --- Ticker helpers ---

    private void stopTicker() {
        mainHandler.removeCallbacks(tickRunnable);
    }

    private void scheduleNextTick(long startedAtMs) {
        stopTicker();
        long delayMs = 1000L;
        if (startedAtMs > 0L) {
            long elapsedMs = Math.max(0L, SystemClock.elapsedRealtime() - startedAtMs);
            delayMs = (1000L - (elapsedMs % 1000L)) + 25L;
        }
        mainHandler.postDelayed(tickRunnable, delayMs);
    }

    // --- Notification builders & compat helpers ---

    private void ensureNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                return;
            }
            NotificationChannel liveChannel = new NotificationChannel(
                    CHANNEL_LIVE,
                    "专注倒计时",
                    NotificationManager.IMPORTANCE_LOW
            );
            liveChannel.setDescription("显示实时专注倒计时、正计时与快捷操作按钮");
            liveChannel.setSound(null, null);
            liveChannel.enableVibration(false);
            liveChannel.enableLights(false);
            liveChannel.setShowBadge(false);
            liveChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(liveChannel);

            NotificationChannel doneChannel = new NotificationChannel(
                    CHANNEL_DONE,
                    "专注完成提醒",
                    NotificationManager.IMPORTANCE_HIGH
            );
            doneChannel.setDescription("专注或短休倒计时结束时的完成提醒");
            doneChannel.enableVibration(true);
            doneChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(doneChannel);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to create notification channels", t);
        }
    }

    private Notification buildLiveNotification(LiveState state) {
        boolean isPaused = "paused".equals(state.phase);
        boolean isStopwatch = "stopwatch".equals(state.mode);
        boolean isBreak = "break".equals(state.mode);

        long displaySecs = isStopwatch
                ? Math.max(0L, state.elapsedSecs)
                : Math.max(0L, state.totalSecs - state.elapsedSecs);

        String prefix;
        if (isPaused) {
            prefix = "已暂停";
        } else if (isBreak) {
            prefix = "短休中";
        } else if (isStopwatch) {
            prefix = "正计时";
        } else {
            prefix = "专注中";
        }
        String title = prefix + " · " + formatTime(displaySecs);
        String contentText = (state.targetTitle != null && !state.targetTitle.trim().isEmpty())
                ? state.targetTitle.trim()
                : defaultTitleForMode(state.mode);

        PendingIntent contentIntent = buildMainActivityPendingIntent(REQ_CONTENT);
        PendingIntent toggleIntent = buildServiceActionPendingIntent(ACTION_TOGGLE_PAUSE, REQ_TOGGLE_PAUSE);
        PendingIntent completeIntent = buildServiceActionPendingIntent(ACTION_COMPLETE, REQ_COMPLETE);
        PendingIntent cancelIntent = buildServiceActionPendingIntent(ACTION_CANCEL, REQ_CANCEL);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_LIVE)
                .setSmallIcon(R.drawable.ic_stat_focus)
                .setColor(ContextCompat.getColor(this, R.color.colorAccent))
                .setContentTitle(title)
                .setContentText(contentText)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(contentIntent)
                .addAction(0, isPaused ? "继续" : "暂停", toggleIntent)
                .addAction(0, "结算", completeIntent)
                .addAction(0, "放弃", cancelIntent);

        if (!isStopwatch && state.totalSecs > 0L) {
            int max = (int) Math.min(Integer.MAX_VALUE, state.totalSecs);
            int progress = (int) Math.min(max, Math.max(0L, state.elapsedSecs));
            builder.setProgress(max, progress, false);
        }

        return builder.build();
    }

    private void postCompletionNotification(String mode, String targetTitle, long totalSecs) {
        boolean isBreak = "break".equals(mode);
        String safeTitle = (targetTitle != null && !targetTitle.trim().isEmpty())
                ? targetTitle.trim()
                : defaultTitleForMode(mode);

        String title = isBreak ? "短休结束" : "专注完成";
        String body;
        if (isBreak) {
            body = "休息好了，准备开始下一轮专注吧";
        } else if (totalSecs >= 60L) {
            long mins = Math.max(1L, totalSecs / 60L);
            body = "已完成专注「" + safeTitle + "」(" + mins + " 分钟)";
        } else {
            body = "已完成专注「" + safeTitle + "」";
        }

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_DONE)
                .setSmallIcon(R.drawable.ic_stat_focus)
                .setColor(ContextCompat.getColor(this, R.color.colorAccent))
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(buildMainActivityPendingIntent(REQ_DONE_CONTENT))
                .build();

        notifySafe(NOTIF_ID_DONE, notification);
    }

    private PendingIntent buildMainActivityPendingIntent(int requestCode) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, requestCode, launchIntent, flags);
    }

    private PendingIntent buildServiceActionPendingIntent(String action, int requestCode) {
        Intent actionIntent = new Intent(this, FocusTimerService.class);
        actionIntent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, actionIntent, flags);
    }

    private void promoteToForeground(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID_LIVE, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIF_ID_LIVE, notification);
            }
            isForeground = true;
        } catch (Throwable t) {
            Log.w(TAG, "Failed to enter foreground mode", t);
            // Fall back to posting notification directly if foreground promotion fails.
            notifySafe(NOTIF_ID_LIVE, notification);
        }
    }

    private void stopForegroundCompat() {
        if (!isForeground) {
            return;
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to stop foreground cleanly", t);
        } finally {
            isForeground = false;
        }
    }

    private void updateLiveNotification(LiveState state) {
        notifySafe(NOTIF_ID_LIVE, buildLiveNotification(state));
    }

    private void notifySafe(int id, Notification notification) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(id, notification);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to post notification id=" + id, t);
        }
    }

    private void cancelNotificationSafe(int id) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(id);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to cancel notification id=" + id, t);
        }
    }

    private void notifyPlugin(String action, long elapsedSecs) {
        WeakReference<ActionListener> ref = sActionListenerRef;
        ActionListener listener = ref != null ? ref.get() : null;
        if (listener == null) {
            return;
        }
        try {
            listener.onFocusAction(action, Math.max(0L, elapsedSecs));
        } catch (Throwable t) {
            Log.w(TAG, "Failed to dispatch focusAction=" + action + " to plugin", t);
        }
    }

    // --- State math & formatting utilities ---

    private static LiveState readRawState() {
        synchronized (STATE_LOCK) {
            long elapsed = computeElapsedSecsLocked();
            return new LiveState(sActive, sPhase, sMode, sTotalSecs, elapsed, sTargetTitle);
        }
    }

    private static long computeElapsedSecsLocked() {
        long elapsed = sAccumulatedSecs;
        if ("running".equals(sPhase) && sStartedAtMs > 0L) {
            long deltaMs = Math.max(0L, SystemClock.elapsedRealtime() - sStartedAtMs);
            elapsed += deltaMs / 1000L;
        }
        if (!"stopwatch".equals(sMode) && sTotalSecs > 0L && elapsed > sTotalSecs) {
            elapsed = sTotalSecs;
        }
        return Math.max(0L, elapsed);
    }

    private static void resetStateLocked() {
        sActive = false;
        sPhase = "idle";
        sMode = "countdown";
        sTotalSecs = 0L;
        sAccumulatedSecs = 0L;
        sStartedAtMs = 0L;
        sTargetTitle = "自由专注";
    }

    private static String normalizeMode(@Nullable String mode) {
        if ("stopwatch".equals(mode) || "break".equals(mode) || "countdown".equals(mode)) {
            return mode;
        }
        return "countdown";
    }

    private static String defaultTitleForMode(String mode) {
        return "break".equals(mode) ? "短休放松" : "自由专注";
    }

    private static String normalizeTargetTitle(@Nullable String title, String mode) {
        if (title == null) {
            return defaultTitleForMode(mode);
        }
        String trimmed = title.trim();
        return trimmed.isEmpty() ? defaultTitleForMode(mode) : trimmed;
    }

    private static String formatTime(long rawSecs) {
        long secs = Math.max(0L, rawSecs);
        long hours = secs / 3600L;
        long mins = (secs % 3600L) / 60L;
        long rem = secs % 60L;
        if (hours > 0L) {
            return String.format(Locale.US, "%d:%02d:%02d", hours, mins, rem);
        }
        return String.format(Locale.US, "%02d:%02d", mins, rem);
    }
}
