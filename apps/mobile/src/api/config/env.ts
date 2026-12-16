/**
 * Mobile Environment Configuration
 * The API endpoint is injected by the selected Expo/EAS environment.
 */
export const ENV = {
  API_URL: process.env.EXPO_PUBLIC_API_URL || '',
  APP_ENV: process.env.NODE_ENV || 'development',
  ENABLE_ANALYTICS: false,
};

export default ENV;
