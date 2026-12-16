import { DeviceEventEmitter, Platform } from 'react-native';

export interface RealtimeCareEvent {
  eventType:
    | 'APPOINTMENT_CONFIRMED'
    | 'APPOINTMENT_DECLINED'
    | 'APPOINTMENT_RESCHEDULED'
    | 'APPOINTMENT_CANCELLED'
    | 'PRESCRIPTION_ISSUED'
    | 'PRESCRIPTION_UPDATED'
    | 'PRESCRIPTION_CANCELLED'
    | 'CARE_NOTIFICATION';
  notificationId: string;
  category: string;
  title: string;
  message: string;
  link?: string | null;
  resourceId?: string | null;
  resourceType?: 'APPOINTMENT' | 'PRESCRIPTION' | null;
  status?: string | null;
  timestamp: string;
}

export const REALTIME_EVENT_TOPIC = 'AAROGYADAMU_REALTIME_EVENT';
export const UNREAD_COUNT_TOPIC = 'AAROGYADAMU_UNREAD_COUNT';

export function emitRealtimeCareEvent(evt: RealtimeCareEvent): void {
  DeviceEventEmitter.emit(REALTIME_EVENT_TOPIC, evt);
}

export function subscribeRealtimeCareEvents(
  handler: (evt: RealtimeCareEvent) => void,
): () => void {
  const sub = DeviceEventEmitter.addListener(REALTIME_EVENT_TOPIC, handler);
  return () => sub.remove();
}

export function emitUnreadCount(count: number): void {
  DeviceEventEmitter.emit(UNREAD_COUNT_TOPIC, count);
}

export async function registerWebServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export async function requestBrowserNotificationPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export async function showBrowserBackgroundNotification(evt: RealtimeCareEvent): Promise<void> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('Notification' in window)) {
    return;
  }
  if (Notification.permission !== 'granted') return;
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;

  const privacyBody =
    evt.resourceType === 'PRESCRIPTION'
      ? 'A new prescription is available in your Health Vault.'
      : evt.eventType === 'APPOINTMENT_CONFIRMED'
        ? 'Your appointment has been confirmed.'
        : 'You have a new appointment update.';

  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg && reg.showNotification) {
      await reg.showNotification(evt.title, {
        body: privacyBody,
        tag: evt.notificationId,
        data: { link: evt.link || '/' },
      });
      return;
    }
    new Notification(evt.title, { body: privacyBody, tag: evt.notificationId });
  } catch {
    // Ignore browser notification denial/restriction
  }
}

