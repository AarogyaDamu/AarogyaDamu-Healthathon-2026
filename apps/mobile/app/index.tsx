import React, { useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Animated,
  Image,
  Platform,
} from 'react-native';
import type { ImageStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { getMobileOnboardingCompleted } from '../src/api/client';
import { trackAppStartupTelemetry } from '../src/api/monitoring';
import { theme } from '../src/theme';

const brandMarkArtwork = require('../assets/brand/mark_primary_gradient_512.png');
const TOKEN_KEY = 'aarogyadamu_mobile_jwt';

const logoImageStyle: ImageStyle = {
  width: 88,
  height: 88,
};

export default function IndexScreen() {
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.95)).current;

  useEffect(() => {
    let cancelled = false;

    const animation = Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),

      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 8,
        tension: 70,
        useNativeDriver: true,
      }),
    ]);

    animation.start();

    const checkSessionAndRoute = async () => {
      try {
        const readToken = async (): Promise<string | null> => {
          if (Platform.OS === 'web') {
            return typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY) : null;
          }
          return SecureStore.getItemAsync(TOKEN_KEY);
        };

        const [token, onboardingCompleted] = await Promise.all([
          readToken(),
          getMobileOnboardingCompleted(),
        ]);

        if (cancelled) {
          return;
        }

        if (token) {
          router.replace('/session-router');
          return;
        }

        router.replace(onboardingCompleted ? '/(auth)/auth' : '/(auth)/welcome');
      } catch {
        if (!cancelled) {
          router.replace('/(auth)/welcome');
        }
      }
    };

    void trackAppStartupTelemetry();
    void checkSessionAndRoute();

    return () => {
      cancelled = true;
      animation.stop();
    };
  }, [fadeAnim, scaleAnim]);

  return (
    <SafeAreaView style={styles.container}>
      <Animated.View
        style={[
          styles.content,
          {
            opacity: fadeAnim,
            transform: [{ scale: scaleAnim }],
          },
        ]}
      >
        <View style={styles.logoBadge}>
          <Image
            source={brandMarkArtwork}
            style={logoImageStyle}
            resizeMode="contain"
            accessible
            accessibilityLabel="Diabetes Care logo"
          />
        </View>

        <Text style={styles.title}>Diabetes Care</Text>

        <Text style={styles.subtitle}>
          Your Personal Diabetes Management Companion
        </Text>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },

  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.spacing.xl,
  },

  logoBadge: {
    width: 120,
    height: 120,
    borderRadius: 32,
    backgroundColor: theme.colors.white,
    borderWidth: 1.5,
    borderColor: theme.colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.spacing.lg,
    ...theme.shadows.card,
  },

  title: {
    fontSize: 32,
    fontWeight: theme.typography.weights.bold,
    fontFamily: theme.typography.fonts.serif,
    color: theme.colors.text,
    letterSpacing: -0.5,
    marginBottom: theme.spacing.xs,
  },

  subtitle: {
    fontSize: theme.typography.sizes.body,
    fontFamily: theme.typography.fonts.sans,
    color: theme.colors.textMuted,
    textAlign: 'center',
    maxWidth: 290,
    lineHeight: theme.typography.lineHeights.body,
  },
});