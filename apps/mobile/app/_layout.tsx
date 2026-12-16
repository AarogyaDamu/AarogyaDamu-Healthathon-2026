import React from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui/ToastProvider';

export default function RootLayout() {
  const isLocalPilot = process.env.EXPO_PUBLIC_LOCAL_PILOT === 'true';

  const content = (
    <SafeAreaProvider>
      <ToastProvider>
        <StatusBar style="dark" />
        {isLocalPilot && (
          <View style={styles.localPilotBanner}>
            <Text style={styles.localPilotText}>
              LOCAL PILOT / TEST DATA ONLY — Not for real patient records
            </Text>
          </View>
        )}
        <Stack
          screenOptions={{
            headerShown: false,
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="session-router" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="(caregiver)" />
        </Stack>
      </ToastProvider>
    </SafeAreaProvider>
  );

  if (Platform.OS === 'web') {
    return (
      <View style={styles.webContainer}>
        <View style={styles.webAppFrame}>
          {content}
        </View>
      </View>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  webContainer: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#191c20',
    alignItems: 'center',
    justifyContent: 'center',
  },
  webAppFrame: {
    flex: 1,
    width: '100%',
    maxWidth: 520,
    height: '100%',
    backgroundColor: '#f8f9fc',
    shadowColor: '#004D4D',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.15,
    shadowRadius: 24,
    elevation: 10,
    overflow: 'hidden',
  },
  localPilotBanner: {
    backgroundColor: '#f59e0b',
    paddingVertical: 5,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  localPilotText: {
    color: '#0f172a',
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
});
