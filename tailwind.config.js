/** @type {import('tailwindcss').Config} */

module.exports = {
  darkMode: "class",
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}"],
  theme: {
    // The palette of constants/Colors.ts, which this file cannot import. It
    // replaces the default colors, so a class outside it renders nothing.
    colors: {
      transparent: "transparent",
      white: "#FFFFFF",
      black: "#000000",
      primary: "#9334E9",
      "primary-dark": "#7e22ce",
      "primary-subtle": "rgba(147, 52, 233, 0.2)",
      accent: "#c084fc",
      foreground: "#ECEDEE",
      "foreground-soft": "rgba(255, 255, 255, 0.8)",
      "foreground-muted": "#9CA3AF",
      "foreground-disabled": "#737373",
      surface: "#171717",
      "surface-raised": "#262626",
      "surface-high": "#404040",
      "surface-translucent": "rgba(23, 23, 23, 0.9)",
      outline: "#404040",
      danger: "#ef4444",
      "danger-dark": "#dc2626",
      "danger-light": "#f87171",
      "danger-subtle": "rgba(239, 68, 68, 0.2)",
      success: "#22c55e",
      "success-light": "#4ade80",
      "success-subtle": "rgba(34, 197, 94, 0.2)",
      warning: "#f59e0b",
      "warning-light": "#fbbf24",
      "warning-subtle": "rgba(245, 158, 11, 0.2)",
      info: "#3b82f6",
      "info-light": "#60a5fa",
      "info-subtle": "rgba(59, 130, 246, 0.2)",
      favorite: "#ec4899",
    },
  },
  plugins: [],
};
