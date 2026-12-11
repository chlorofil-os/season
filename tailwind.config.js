import forms from "@tailwindcss/forms";
import { chlorofilContent } from "@chlorofil-os/react/tailwind-preset";

/**
 * Season's own Tailwind theme (LLD §6.5). It does not use the ChloroFilOS preset: everything the
 * shell's classes need is declared here, and the token values live in `src/index.css`.
 *
 * `chlorofilContent` is only a scan path (the @chlorofil-os/react dist files), not theme config.
 * The shell ships no compiled CSS, so without it Tailwind never sees the shell's classes
 * (`sr-only`, layout and tile classes) and generates no rules for them.
 */

/** `ease-out-expo`: the shell's zoom and fade curve. */
const OUT_EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";

/**
 * `ms` times the shell motion scale (`--chlorofil-motion-scale`, set by `motionScale` in
 * src/config.ts; 1 when unset, 0 no motion). No spaces: Tailwind's `animation` parser splits a
 * value at spaces outside one level of parentheses.
 */
const scaled = (ms) => `calc(${ms}ms*var(--chlorofil-motion-scale,1))`;

/** The zoom's size change and the fade: 220 ms out-expo, scaled. */
const TRANSITION_STATE = `${scaled(220)} ${OUT_EXPO}`;

/** A shadcn/ui token as a colour: `hsl(var(--x))`. */
const token = (name) => `hsl(var(--${name}))`;

/**
 * A `--chlorofil-*` tone with its fallback, written with `<alpha-value>` so opacity modifiers
 * (`bg-chlorofil-success/10`) generate rules.
 */
const tone = (name, fallback) => `hsl(var(--chlorofil-${name}, var(--${fallback})) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  /** ChloroFilOS toggles `.dark` on <html> for the dark theme; the shell uses `dark:` variants. */
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}", ...chlorofilContent],
  theme: {
    extend: {
      colors: {
        border: token("border"),
        input: token("input"),
        ring: token("ring"),
        background: token("background"),
        foreground: token("foreground"),
        primary: { DEFAULT: token("primary"), foreground: token("primary-foreground") },
        secondary: { DEFAULT: token("secondary"), foreground: token("secondary-foreground") },
        destructive: { DEFAULT: token("destructive"), foreground: token("destructive-foreground") },
        muted: { DEFAULT: token("muted"), foreground: token("muted-foreground") },
        accent: { DEFAULT: token("accent"), foreground: token("accent-foreground") },
        popover: { DEFAULT: token("popover"), foreground: token("popover-foreground") },
        card: { DEFAULT: token("card"), foreground: token("card-foreground") },
        chlorofil: {
          desktop: tone("desktop", "background"),
          success: tone("success", "muted-foreground"),
          warning: tone("warning", "muted-foreground"),
          info: tone("info", "muted-foreground"),
        },
      },
      /** Radii follow `--radius` (the shell uses `rounded-sm` … `rounded-xl`). */
      borderRadius: {
        xl: "calc(var(--radius) + 4px)",
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      /** What preflight gives every element's border. */
      borderColor: {
        DEFAULT: token("border"),
      },
      /** System stacks; `--chlorofil-font-sans` / `-mono` can name a font later. */
      fontFamily: {
        sans: [
          "var(--chlorofil-font-sans, ui-sans-serif)",
          "system-ui",
          "-apple-system",
          '"Segoe UI"',
          "Roboto",
          '"Helvetica Neue"',
          "Arial",
          "sans-serif",
        ],
        mono: [
          "var(--chlorofil-font-mono, ui-monospace)",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          '"Liberation Mono"',
          '"Courier New"',
          "monospace",
        ],
      },
      /** Shell motion: these make `motionScale` reach CSS transitions too. */
      transitionTimingFunction: {
        "out-expo": OUT_EXPO,
      },
      transitionDuration: {
        DEFAULT: scaled(150),
        enter: scaled(150),
        state: scaled(220),
      },
      /** The shell's zoom and fade (`animate-zoom-in`, `animate-zoom-out`, `animate-fade-in`). */
      keyframes: {
        "chlorofil-zoom-in": { from: { opacity: "0", transform: "scale(0.96)" } },
        "chlorofil-zoom-out": { from: { opacity: "0", transform: "scale(1.04)" } },
        "chlorofil-fade-in": { from: { opacity: "0" } },
      },
      animation: {
        "zoom-in": `chlorofil-zoom-in ${TRANSITION_STATE}`,
        "zoom-out": `chlorofil-zoom-out ${TRANSITION_STATE}`,
        "fade-in": `chlorofil-fade-in ${TRANSITION_STATE}`,
      },
    },
  },
  /** `form-input` / `form-select` / `form-textarea` refinements used by the shell (class strategy only). */
  plugins: [forms({ strategy: "class" })],
};
