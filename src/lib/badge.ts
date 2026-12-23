/**
 * Colours for solid badges and buttons, picked so the label stays readable
 * (WCAG AA, 4.5:1). White on the theme's amber (2.2:1) and green (2.3:1)
 * was too faint, and on its red, blue and purple only 3.7–4.0:1. Amber and
 * green keep their colour with dark text; the others use a slightly deeper
 * shade under white text.
 */
const SOLID: Record<string, { background: string; color: string }> = {
  "var(--warning)": { background: "var(--warning)", color: "#111827" },
  "var(--success)": { background: "var(--success)", color: "#111827" },
  "var(--book)": { background: "var(--book)", color: "#111827" },
  "var(--danger)": { background: "#dc2626", color: "#fff" },
  "var(--movie)": { background: "#dc2626", color: "#fff" },
  "var(--tv)": { background: "#2563eb", color: "#fff" },
  "var(--music)": { background: "#9333ea", color: "#fff" },
  "var(--accent)": { background: "#4f46e5", color: "#fff" },
};

/** Background and text colour for a solid badge in one of the theme's colours. */
export function solidBadge(color: string): { background: string; color: string } {
  return SOLID[color] ?? { background: color, color: "#fff" };
}
