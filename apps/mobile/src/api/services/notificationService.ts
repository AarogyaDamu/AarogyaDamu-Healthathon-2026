import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { notificationsApi } from '../notifications';

const REGISTERED_TOKEN_KEY = '@aarogyadamu/registered_expo_push_token';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync('care-reminders', {
    name: 'Care Reminders & Clinical Updates',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#0f766e',
    sound: 'default',
  });

  await Notifications.setNotificationChannelAsync('clinical-updates', {
    name: 'Appointments & Prescriptions',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#0f766e',
    sound: 'default',
  });
}

export function isValidExpoPushToken(token: string | null | undefined): token is string {
  if (!token || typeof token !== 'string') return false;
  return (
    (token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken[')) &&
    token.endsWith(']') &&
    token.length > 22
  );
}

export async function acquireAndRegisterExpoPushToken(options?: {
  promptIfNotDetermined?: boolean;
}): Promise<{ granted: boolean; token: string | null; registered: boolean }> {
  if (Platform.OS === 'web') {
    return { granted: false, token: null, registered: false };
  }

  await ensureAndroidNotificationChannels();

  const perm = (await Notifications.getPermissionsAsync()) as any;
  let finalStatus = perm?.status;

  if (finalStatus !== 'granted' && options?.promptIfNotDetermined !== false) {
    const req = (await Notifications.requestPermissionsAsync()) as any;
    finalStatus = req?.status;
  }

  if (finalStatus !== 'granted') {
    return { granted: false, token: null, registered: false };
  }

  try {
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ||
      Constants.easConfig?.projectId ||
      '1d1256b8-eb40-475e-9937-3c2357755396';

    const tokenResult = await Notifications.getExpoPushTokenAsync({ projectId });
    const expoToken = tokenResult?.data;
    if (!isValidExpoPushToken(expoToken)) {
      return { granted: true, token: null, registered: false };
    }

    const deviceInfo = `${Platform.OS}-${String(Platform.Version)}`;
    const registered = await notificationsApi.registerPushToken(expoToken, 'EXPO', deviceInfo);
    if (registered) {
      await AsyncStorage.setItem(REGISTERED_TOKEN_KEY, expoToken).catch(() => {});
    }
    return { granted: true, token: expoToken, registered };
  } catch {
    return { granted: true, token: null, registered: false };
  }
}

export async function unregisterStoredPushToken(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const stored = await AsyncStorage.getItem(REGISTERED_TOKEN_KEY);
    if (stored) {
      await notificationsApi.unregisterPushToken(stored);
      await AsyncStorage.removeItem(REGISTERED_TOKEN_KEY);
    }
  } catch {
    // Best-effort cleanup on logout
  }
}

export async function registerForPushNotifications(): Promise<boolean> {
  const result = await acquireAndRegisterExpoPushToken({ promptIfNotDetermined: true });
  return result.granted;
}

export async function scheduleTaskReminder(
  taskId: string,
  title: string,
  triggerDate: Date
): Promise<string | null> {
  if (Platform.OS === 'web') {
    return null;
  }

  try {
    const now = new Date();
    if (triggerDate <= now) return null;

    const identifier = await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Diabetes Care Reminder',
        body: title,
        data: { taskId },
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
      },
    });
    return identifier;
  } catch (error) {
    console.warn('Failed to schedule local notification:', error);
    return null;
  }
}

export async function cancelScheduledReminder(notificationId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  try {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
  } catch (error) {
    console.warn('Failed to cancel notification:', error);
  }
}
