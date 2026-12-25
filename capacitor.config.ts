import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.yinghes.theother',
  appName: 'The Other',
  webDir: 'dist',
  backgroundColor: '#09090b',
  android: {
    allowMixedContent: false,
    backgroundColor: '#09090b',
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DARK',
      backgroundColor: '#09090b',
    },
    LocalNotifications: {
      iconColor: '#7C6FF7',
    },
  },
};

export default config;
