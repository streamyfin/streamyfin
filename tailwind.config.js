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
      primary: {
        DEFAULT: "#9334E9",
        dark: "#7e22ce",
        subtle: "rgba(147, 52, 233, 0.2)",
      },
      accent: "#c084fc",
      foreground: {
        DEFAULT: "#FFFFFF",
        muted: "#a3a3a3",
        disabled: "#737373",
      },
      surface: {
        DEFAULT: "#171717",
        raised: "#262626",
        high: "#404040",
        translucent: "rgba(23, 23, 23, 0.9)",
      },
      outline: "#404040",
      danger: {
        DEFAULT: "#ef4444",
        dark: "#dc2626",
        light: "#f87171",
        subtle: "rgba(239, 68, 68, 0.2)",
      },
      success: {
        DEFAULT: "#22c55e",
        light: "#4ade80",
        subtle: "rgba(34, 197, 94, 0.2)",
      },
      warning: {
        DEFAULT: "#f59e0b",
        light: "#fbbf24",
        subtle: "rgba(245, 158, 11, 0.2)",
      },
      info: {
        DEFAULT: "#3b82f6",
        light: "#60a5fa",
        subtle: "rgba(59, 130, 246, 0.2)",
      },
      favorite: "#ec4899",
    },
  },
  plugins: [],
};
