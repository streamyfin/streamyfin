/** @type {import('tailwindcss').Config} */

module.exports = {
  darkMode: "class",
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}"],
  theme: {
    extend: {
      // bg-purple-600 is Colors.primary to the digit. The light one, purple-400,
      // already is Colors.primaryLightRGB.
      colors: { purple: { 600: "#9334E9" } },
    },
  },
  plugins: [],
};
