import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  AppState,
  Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Bell, CalendarCheck, FileCheck2, X } from 'lucide-react-native';
import * as Notifications from 'expo-notifications';
import { getMobileToken, mobileApiFetch, resolveApiBaseUrl } from '../api/client';
import { acquireAndRegisterExpoPushToken } from '../api/services/notificationService';
import {
  emitRealtimeCareEvent,
  emitUnreadCount,
  RealtimeCareEvent,
  registerWebServiceWorker,
  showBrowserBackgroundNotification,
} from '../services/realtimeEvents';
import { theme } from '../theme';

function mapNotificationTypeToEventType(type: string): RealtimeCareEvent['eventType'] {
  if (
    type === 'APPOINTMENT_CONFIRMED' ||
    type === 'APPOINTMENT_DECLINED' ||
    type === 'APPOINTMENT_RESCHEDULED' ||
    type === 'APPOINTMENT_CANCELLED' ||
    type === 'PRESCRIPTION_ISSUED' ||
    type === 'PRESCRIPTION_UPDATED' ||
    type === 'PRESCRIPTION_CANCELLED'
  ) {
    return type;
  }
  return 'CARE_NOTIFICATION';
}

export default function RealtimeNotificationOverlay() {
  const router = useRouter();
  const [activePopup, setActivePopup] = useState<RealtimeCareEvent | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  const presentEvent = useCallback((evt: RealtimeCareEvent, isInitialLoad = false) => {
    if (!evt.notificationId || seenIdsRef.current.has(evt.notificationId)) {
      return;
    }
    seenIdsRef.current.add(evt.notificationId);
    if (isInitialLoad) return;

    emitRealtimeCareEvent(evt);
    setActivePopup(evt);
    void showBrowserBackgroundNotification(evt);
  }, []);

  const syncUnreadNotifications = useCallback(async (isInitialLoad = false) => {
    try {
      const token = await getMobileToken();
      if (!token) return;
      const res = await mobileApiFetch<{
        notifications: Array<{
          id: string;
          type: string;
          category: string;
          title: string;
          message: string;
          link?: string | null;
          metadata?: any;
          createdAt: string;
        }>;
        unreadCount: number;
      }>('/notifications?isRead=false&limit=10');

      emitUnreadCount(res.unreadCount ?? 0);

      const list = Array.isArray(res.notifications) ? res.notifications : [];
      // Oldest-first so the newest notification ends up on top if multiple arrive
      for (const n of [...list].reverse()) {
        const eventType = mapNotificationTypeToEventType(n.type);
        const resourceType =
          n.category === 'MEDICATION' || eventType.startsWith('PRESCRIPTION_')
            ? 'PRESCRIPTION'
            : n.category === 'APPOINTMENT' || eventType.startsWith('APPOINTMENT_')
              ? 'APPOINTMENT'
              : null;
        presentEvent(
          {
            eventType,
            notificationId: n.id,
            category: n.category,
            title: n.title,
            message: n.message,
            link: n.link,
            resourceId: n.metadata?.prescriptionId || n.metadata?.appointmentId || null,
            resourceType,
            status: n.metadata?.status || null,
            timestamp: n.createdAt,
          },
          isInitialLoad,
        );
      }
    } catch {
      // Best-effort sync; retry on next interval or SSE event
    }
  }, [presentEvent]);

  useEffect(() => {
    void registerWebServiceWorker();
    if (Platform.OS !== 'web') {
      void acquireAndRegisterExpoPushToken({ promptIfNotDetermined: false });
    }
    let cancelled = false;
    let sseController: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempts = 0;

    const init = async () => {
      await syncUnreadNotifications(!initializedRef.current);
      initializedRef.current = true;
    };
    void init();

    const connectSse = async () => {
      if (cancelled || Platform.OS !== 'web' || typeof fetch === 'undefined') return;
      const token = await getMobileToken();
      if (!token || cancelled) return;

      sseController = new AbortController();
      try {
        const resp = await fetch(`${resolveApiBaseUrl()}/notifications/stream`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: sseController.signal,
        });

        if (!resp.ok || !resp.body) {
          throw new Error(`SSE status ${resp.status}`);
        }

        reconnectAttempts = 0;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';

          for (const frame of frames) {
            const dataLine = frame
              .split('\n')
              .find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const parsed = JSON.parse(dataLine.slice(6));
              if (parsed?.notificationId && parsed?.title) {
                presentEvent(parsed as RealtimeCareEvent, false);
                void syncUnreadNotifications(false);
              }
            } catch {
              // ignore non-notification frames (connected/heartbeat)
            }
          }
        }
      } catch {
        // Reconnect with bounded exponential backoff
      }

      if (!cancelled) {
        reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
        const delayMs = Math.min(2000 * Math.pow(2, reconnectAttempts), 30000);
        reconnectTimer = setTimeout(() => void connectSse(), delayMs);
      }
    };

    void connectSse();

    const pollInterval = setInterval(() => {
      void syncUnreadNotifications(false);
    }, 15000);

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void syncUnreadNotifications(false);
      }
    });

    const swMessageHandler = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICK' && typeof event.data.link === 'string') {
        if (event.data.link.includes('PRESCRIPTION') || event.data.link.includes('MEDICAL_REPORTS')) {
          router.push('/(tabs)/health?tab=MEDICAL_REPORTS&category=PRESCRIPTION' as any);
        } else if (event.data.link.includes('appointments')) {
          router.push('/(tabs)/appointments' as any);
        }
      }
    };
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener?.('message', swMessageHandler);
    }

    const routeFromPushData = (data: Record<string, any> | undefined) => {
      if (!data) return;
      const link = typeof data.link === 'string' ? data.link : '';
      const type = typeof data.type === 'string' ? data.type : '';
      if (type.startsWith('PRESCRIPTION_') || link.includes('MEDICAL_REPORTS') || link.includes('PRESCRIPTION')) {
        router.push('/(tabs)/health?tab=MEDICAL_REPORTS&category=PRESCRIPTION' as any);
      } else if (type.startsWith('APPOINTMENT_') || link.includes('appointments')) {
        router.push('/(tabs)/appointments' as any);
      }
      void syncUnreadNotifications(false);
    };

    let fgSub: Notifications.EventSubscription | null = null;
    let respSub: Notifications.EventSubscription | null = null;
    if (Platform.OS !== 'web') {
      fgSub = Notifications.addNotificationReceivedListener((notification) => {
        const data = (notification.request.content.data || {}) as Record<string, any>;
        const notifId = typeof data.notificationId === 'string' ? data.notificationId : notification.request.identifier;
        const type = typeof data.type === 'string' ? data.type : 'CARE_NOTIFICATION';
        const eventType = mapNotificationTypeToEventType(type);
        presentEvent(
          {
            eventType,
            notificationId: notifId,
            category: eventType.startsWith('PRESCRIPTION_') ? 'MEDICATION' : 'APPOINTMENT',
            title: notification.request.content.title || 'AarogyaDamu Update',
            message: notification.request.content.body || 'You have a new care update.',
            link: typeof data.link === 'string' ? data.link : null,
            resourceType: eventType.startsWith('PRESCRIPTION_') ? 'PRESCRIPTION' : 'APPOINTMENT',
            timestamp: new Date().toISOString(),
          },
          false,
        );
        void syncUnreadNotifications(false);
      });

      respSub = Notifications.addNotificationResponseReceivedListener((response) => {
        const data = (response.notification.request.content.data || {}) as Record<string, any>;
        routeFromPushData(data);
      });

      void Notifications.getLastNotificationResponseAsync().then((lastResp) => {
        if (lastResp) {
          const data = (lastResp.notification.request.content.data || {}) as Record<string, any>;
          routeFromPushData(data);
        }
      }).catch(() => {});
    }

    return () => {
      cancelled = true;
      sseController?.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pollInterval);
      appStateSub.remove();
      fgSub?.remove();
      respSub?.remove();
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener?.('message', swMessageHandler);
      }
    };
  }, [presentEvent, router, syncUnreadNotifications]);

  const handleDismiss = async () => {
    const current = activePopup;
    setActivePopup(null);
    if (current?.notificationId) {
      try {
        await mobileApiFetch(`/notifications/${current.notificationId}/read`, { method: 'PATCH' });
      } catch {
        // ignore
      }
    }
  };

  const handleAction = async () => {
    const current = activePopup;
    setActivePopup(null);
    if (!current) return;
    try {
      await mobileApiFetch(`/notifications/${current.notificationId}/read`, { method: 'PATCH' });
    } catch {
      // ignore
    }

    const isRx =
      current.resourceType === 'PRESCRIPTION' ||
      current.eventType.startsWith('PRESCRIPTION_') ||
      current.link?.includes('MEDICAL_REPORTS');

    if (isRx) {
      router.push('/(tabs)/health?tab=MEDICAL_REPORTS&category=PRESCRIPTION' as any);
    } else {
      router.push('/(tabs)/appointments' as any);
    }
  };

  if (!activePopup) return null;

  const isPrescription =
    activePopup.resourceType === 'PRESCRIPTION' ||
    activePopup.eventType.startsWith('PRESCRIPTION_');
  const isAppointment =
    activePopup.resourceType === 'APPOINTMENT' ||
    activePopup.eventType.startsWith('APPOINTMENT_');

  const actionLabel = isPrescription
    ? 'View Prescription'
    : isAppointment
      ? 'View Appointment'
      : 'View Update';

  return (
    <View style={styles.overlayWrap} pointerEvents="box-none" accessibilityRole="alert">
      <View style={styles.popupCard}>
        <View style={styles.headerRow}>
          <View style={styles.iconBadge}>
            {isPrescription ? (
              <FileCheck2 color={theme.colors.primary} size={20} />
            ) : isAppointment ? (
              <CalendarCheck color={theme.colors.primary} size={20} />
            ) : (
              <Bell color={theme.colors.primary} size={20} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.popupTitle}>{activePopup.title}</Text>
            <Text style={styles.popupMessage}>{activePopup.message}</Text>
          </View>
          <TouchableOpacity
            onPress={() => void handleDismiss()}
            style={styles.closeBtn}
            accessibilityLabel="Dismiss notification"
          >
            <X color={theme.colors.textMuted} size={18} />
          </TouchableOpacity>
        </View>
        <View style={styles.actionsRow}>
          <TouchableOpacity
            onPress={() => void handleAction()}
            style={styles.primaryBtn}
            activeOpacity={0.85}
          >
            <Text style={styles.primaryBtnText}>{actionLabel}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => void handleDismiss()}
            style={styles.dismissBtn}
          >
            <Text style={styles.dismissBtnText}>Dismiss</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlayWrap: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    zIndex: 9999,
  },
  popupCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1.5,
    borderColor: '#0D9488',
    shadowColor: '#004D4D',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  popupMessage: {
    marginTop: 2,
    fontSize: 13,
    lineHeight: 18,
    color: '#334155',
  },
  closeBtn: {
    padding: 4,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: '#0F766E',
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  dismissBtn: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
  },
  dismissBtnText: {
    color: '#475569',
    fontSize: 13,
    fontWeight: '600',
  },
});

