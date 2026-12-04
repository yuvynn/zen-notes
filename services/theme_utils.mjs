/**
 * Pure color and WCAG contrast utilities for deriving Light/Dark Zen Notes
 * palettes from the active Zen Browser workspace theme.
 */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const clampByte = (n) => Math.round(clamp(n, 0, 255));

/** Parse `[r, g, b]`, `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, or `rgba(...)`. */
export function parseCssColor(value) {
  if (Array.isArray(value) && value.length >= 3) {
    const nums = value.slice(0, 3).map(Number);
    return nums.every(Number.isFinite) ? nums.map(clampByte) : null;
  }
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;

  const hex = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    const raw = hex[1];
    if (raw.length <= 4) {
      return [0, 1, 2].map((i) => parseInt(raw[i] + raw[i], 16));
    }
    return [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16));
  }

  const rgbMatch = s.match(/^rgba?\(\s*([^\)]+)\s*\)$/i);
  if (rgbMatch) {
    const parts = rgbMatch[1].replace(/\s*\/\s*[\d.]+%?\s*$/, "").split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const rgb = parts.slice(0, 3).map((part) => {
      if (part.endsWith("%")) {
        const pct = parseFloat(part);
        return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : NaN;
      }
      const num = parseFloat(part);
      return Number.isFinite(num) ? clampByte(num) : NaN;
    });
    return rgb.every(Number.isFinite) ? rgb : null;
  }

  return null;
}

export function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => clampByte(v).toString(16).padStart(2, "0")).join("")}`;
}

export function rgbToRgba([r, g, b], alpha) {
  return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${Number(alpha.toFixed(3))})`;
}

export function mixRgb(a, b, t) {
  const k = clamp(t, 0, 1);
  return [
    clampByte(a[0] + (b[0] - a[0]) * k),
    clampByte(a[1] + (b[1] - a[1]) * k),
    clampByte(a[2] + (b[2] - a[2]) * k),
  ];
}

export function rgbToHsl(r, g, b) {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h / 6) * 360, s, l };
}

export function hslToRgb(h, s, l) {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = clamp(s, 0, 1);
  const lit = clamp(l, 0, 1);
  if (sat === 0) {
    const v = clampByte(lit * 255);
    return [v, v, v];
  }
  const q = lit < 0.5 ? lit * (1 + sat) : lit + sat - lit * sat;
  const p = 2 * lit - q;
  const channel = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    clampByte(channel(hue + 1 / 3) * 255),
    clampByte(channel(hue) * 255),
    clampByte(channel(hue - 1 / 3) * 255),
  ];
}

/** Standard WCAG 2.1 sRGB relative luminance in [0, 1]. */
export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = clampByte(v) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Standard WCAG contrast ratio in [1, 21]. */
export function contrastRatio(fgRgb, bgRgb) {
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Adjust a color's lightness while keeping its hue/saturation intact so it
 * achieves at least `minRatio` contrast against `bgRgb`.
 */
export function ensureContrast(fgRgb, bgRgb, minRatio, preferLight) {
  if (contrastRatio(fgRgb, bgRgb) >= minRatio) return fgRgb;
  const { h, s, l } = rgbToHsl(...fgRgb);
  let lo = preferLight ? l : 0;
  let hi = preferLight ? 1 : l;
  let best = hslToRgb(h, s, preferLight ? 1 : 0);

  if (contrastRatio(best, bgRgb) < minRatio) {
    const black = [0, 0, 0];
    const white = [255, 255, 255];
    return contrastRatio(white, bgRgb) >= contrastRatio(black, bgRgb) ? white : black;
  }

  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const candidate = hslToRgb(h, s, mid);
    if (contrastRatio(candidate, bgRgb) >= minRatio) {
      best = candidate;
      if (preferLight) hi = mid;
      else lo = mid;
    } else if (preferLight) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best;
}

function stopQualityScore(rgb, centerWeight, isPrimary) {
  const { s, l } = rgbToHsl(...rgb);
  const lightnessScore = 1 - Math.min(1, Math.abs(l - 0.5) / 0.5);
  const satScore = Math.min(1, s / 0.45);
  const extremePenalty = l < 0.08 || l > 0.94 ? -0.8 : 0;
  const grayPenalty = s < 0.08 ? -0.5 : 0;
  return (
    satScore * 1.4 +
    lightnessScore * 1.0 +
    centerWeight * 0.65 +
    (isPrimary ? 0.85 : 0) +
    extremePenalty +
    grayPenalty
  );
}

/**
 * Pick the best dominant or middle color stop from a Zen theme or gradient.
 * Falls back to primaryColor / nativeAccent when gradientColors is empty.
 */
export function pickThemeBaseColor(themeInfo) {
  if (!themeInfo) return null;
  const rawStops = Array.isArray(themeInfo.gradientColors) ? themeInfo.gradientColors : [];
  const parsedStops = rawStops
    .map((entry, idx) => {
      const rgb = parseCssColor(entry?.c ?? entry);
      return rgb ? { rgb, isPrimary: Boolean(entry?.isPrimary), idx } : null;
    })
    .filter(Boolean);

  if (parsedStops.length === 1) {
    const { s, l } = rgbToHsl(...parsedStops[0].rgb);
    if (s >= 0.08 || (l >= 0.12 && l <= 0.9)) return parsedStops[0].rgb;
    return parseCssColor(themeInfo.primaryColor) || parsedStops[0].rgb;
  }

  if (parsedStops.length >= 2) {
    const primary = parsedStops.find((stop) => stop.isPrimary);
    if (primary) {
      const { s, l } = rgbToHsl(...primary.rgb);
      if (s >= 0.14 && l >= 0.14 && l <= 0.86) return primary.rgb;
    }

    const midPos = (parsedStops.length - 1) / 2;
    const candidates = parsedStops.map((stop, i) => ({
      rgb: stop.rgb,
      isPrimary: stop.isPrimary,
      centerWeight: 1 - Math.abs(i - midPos) / Math.max(1, midPos),
    }));

    // For multi-stop gradients with an even count (e.g. 2 stops), test a midpoint blend too,
    // skipping near-complementary muddy grays.
    if (parsedStops.length % 2 === 0) {
      const a = parsedStops[parsedStops.length / 2 - 1].rgb;
      const b = parsedStops[parsedStops.length / 2].rgb;
      const blend = mixRgb(a, b, 0.5);
      const { s, l } = rgbToHsl(...blend);
      if (s >= 0.18 && l >= 0.14 && l <= 0.86) {
        candidates.push({ rgb: blend, isPrimary: false, centerWeight: 1.05 });
      }
    }

    candidates.sort(
      (a, b) =>
        stopQualityScore(b.rgb, b.centerWeight, b.isPrimary) -
        stopQualityScore(a.rgb, a.centerWeight, a.isPrimary)
    );
    return candidates[0].rgb;
  }

  return parseCssColor(themeInfo.primaryColor) || parseCssColor(themeInfo.nativeAccent) || null;
}

/**
 * Build light and dark adaptive palettes from a base RGB color, guaranteeing
 * WCAG AA/AAA readability across editor, library, and popup surfaces.
 */
export function buildEditorPalettes(baseRgb) {
  const rgb = parseCssColor(baseRgb);
  if (!rgb) return null;

  const { h, s } = rgbToHsl(...rgb);
  const neutral = s < 0.08;

  // --- Light Mode ---
  const lightPaper = ensureContrast(
    neutral ? [247, 247, 249] : hslToRgb(h, clamp(s * 0.42, 0.16, 0.38), 0.96),
    [0, 0, 0],
    17.5,
    true
  );
  const lightInk = ensureContrast(
    neutral ? [34, 35, 42] : hslToRgb(h, Math.min(0.18, s * 0.25), 0.16),
    lightPaper,
    10.0,
    false
  );
  const lightTitle = ensureContrast(
    neutral ? [24, 25, 32] : hslToRgb(h, clamp(s * 0.88, 0.38, 0.72), 0.28),
    lightPaper,
    7.0,
    false
  );
  const lightLink = ensureContrast(
    neutral ? [58, 62, 78] : hslToRgb(h, clamp(s * 0.9, 0.45, 0.8), 0.39),
    lightPaper,
    5.0,
    false
  );
  const lightMuted = ensureContrast(
    neutral ? [102, 105, 118] : hslToRgb(h, Math.min(0.22, s * 0.28), 0.42),
    lightPaper,
    4.6,
    false
  );
  const lightSelectionBase = neutral
    ? [214, 217, 228]
    : hslToRgb(h, clamp(s * 0.7, 0.28, 0.72), 0.85);
  const lightSelection =
    contrastRatio(lightInk, lightSelectionBase) >= 7.0
      ? lightSelectionBase
      : ensureContrast(lightSelectionBase, lightInk, 7.0, true);
  const lightToolBg = neutral
    ? [255, 255, 255]
    : hslToRgb(h, Math.min(0.25, s * 0.3), 0.992);
  const lightToolInk = ensureContrast(
    neutral ? [90, 93, 106] : hslToRgb(h, Math.min(0.2, s * 0.25), 0.38),
    lightToolBg,
    5.2,
    false
  );
  const lightToolActive = ensureContrast(
    neutral ? [229, 231, 238] : hslToRgb(h, clamp(s * 0.55, 0.22, 0.52), 0.90),
    [0, 0, 0],
    12.0,
    true
  );
  const lightToolActiveInk = ensureContrast(lightTitle, lightToolActive, 7.0, false);
  const lightCard = mixRgb([255, 255, 255], lightPaper, 0.15);
  const lightCardHover = mixRgb([255, 255, 255], lightPaper, 0.38);
  const lightHover = neutral
    ? [235, 236, 242]
    : hslToRgb(h, clamp(s * 0.4, 0.16, 0.35), 0.90);
  const lightBtnInk = contrastRatio([255, 255, 255], lightTitle) >= 4.8 ? [255, 255, 255] : lightPaper;

  // --- Dark Mode ---
  const darkPaper = ensureContrast(
    neutral ? [28, 28, 32] : hslToRgb(h, clamp(s * 0.28, 0.1, 0.26), 0.125),
    [255, 255, 255],
    14.0,
    false
  );
  const darkInk = ensureContrast(
    neutral ? [232, 232, 236] : hslToRgb(h, Math.min(0.16, s * 0.18), 0.90),
    darkPaper,
    11.0,
    true
  );
  const darkTitle = ensureContrast(
    neutral ? [242, 242, 247] : hslToRgb(h, clamp(s * 0.85, 0.45, 0.85), 0.84),
    darkPaper,
    8.0,
    true
  );
  const darkLink = ensureContrast(
    neutral ? [196, 199, 212] : hslToRgb(h, clamp(s * 0.82, 0.45, 0.82), 0.77),
    darkPaper,
    6.0,
    true
  );
  const darkMuted = ensureContrast(
    neutral ? [154, 156, 168] : hslToRgb(h, Math.min(0.2, s * 0.22), 0.62),
    darkPaper,
    4.8,
    true
  );
  const darkSelectionBase = neutral
    ? [62, 64, 74]
    : hslToRgb(h, clamp(s * 0.55, 0.22, 0.52), 0.33);
  const darkSelection =
    contrastRatio(darkInk, darkSelectionBase) >= 6.5
      ? darkSelectionBase
      : ensureContrast(darkSelectionBase, darkInk, 6.5, false);
  const darkToolBg = ensureContrast(
    neutral ? [40, 40, 46] : hslToRgb(h, Math.min(0.24, s * 0.25), 0.185),
    [255, 255, 255],
    11.0,
    false
  );
  const darkToolInk = ensureContrast(
    neutral ? [178, 180, 190] : hslToRgb(h, Math.min(0.18, s * 0.2), 0.72),
    darkToolBg,
    5.2,
    true
  );
  const darkToolActive = ensureContrast(
    neutral ? [58, 60, 70] : hslToRgb(h, clamp(s * 0.5, 0.2, 0.48), 0.31),
    [255, 255, 255],
    8.5,
    false
  );
  const darkToolActiveInk = ensureContrast(
    neutral ? [242, 242, 247] : hslToRgb(h, clamp(s * 0.8, 0.4, 0.82), 0.91),
    darkToolActive,
    7.0,
    true
  );
  const darkCard = neutral
    ? [39, 40, 46]
    : hslToRgb(h, Math.min(0.24, s * 0.25), 0.17);
  const darkCardHover = neutral
    ? [48, 49, 56]
    : hslToRgb(h, Math.min(0.26, s * 0.28), 0.21);
  const darkHover = darkToolBg;
  const darkBtnBgRaw = neutral
    ? [98, 102, 118]
    : hslToRgb(h, clamp(s * 0.85, 0.45, 0.78), 0.52);
  const darkBtnBg = ensureContrast(darkBtnBgRaw, darkPaper, 3.0, true);
  const darkBtnInk =
    contrastRatio([255, 255, 255], darkBtnBg) >= contrastRatio([18, 18, 24], darkBtnBg)
      ? [255, 255, 255]
      : [18, 18, 24];

  return {
    baseHex: rgbToHex(rgb),
    light: {
      paper: rgbToHex(lightPaper),
      ink: rgbToHex(lightInk),
      title: rgbToHex(lightTitle),
      muted: rgbToHex(lightMuted),
      selection: rgbToHex(lightSelection),
      toolBg: rgbToHex(lightToolBg),
      toolInk: rgbToHex(lightToolInk),
      toolActive: rgbToHex(lightToolActive),
      toolActiveInk: rgbToHex(lightToolActiveInk),
      rule: rgbToRgba(lightInk, 0.11),
      link: rgbToHex(lightLink),
      codeBg: rgbToRgba(lightInk, 0.07),
      card: rgbToHex(lightCard),
      cardHover: rgbToHex(lightCardHover),
      field: rgbToRgba(lightInk, 0.06),
      accent: rgbToHex(lightTitle),
      hover: rgbToHex(lightHover),
      btnBg: rgbToHex(lightTitle),
      btnInk: rgbToHex(lightBtnInk),
    },
    dark: {
      paper: rgbToHex(darkPaper),
      ink: rgbToHex(darkInk),
      title: rgbToHex(darkTitle),
      muted: rgbToHex(darkMuted),
      selection: rgbToHex(darkSelection),
      toolBg: rgbToHex(darkToolBg),
      toolInk: rgbToHex(darkToolInk),
      toolActive: rgbToHex(darkToolActive),
      toolActiveInk: rgbToHex(darkToolActiveInk),
      rule: "rgba(255, 255, 255, 0.11)",
      link: rgbToHex(darkLink),
      codeBg: "rgba(255, 255, 255, 0.08)",
      card: rgbToHex(darkCard),
      cardHover: rgbToHex(darkCardHover),
      field: "rgba(255, 255, 255, 0.07)",
      accent: rgbToHex(darkTitle),
      hover: rgbToHex(darkHover),
      btnBg: rgbToHex(darkBtnBg),
      btnInk: rgbToHex(darkBtnInk),
    },
  };
}

const TOKEN_CSS_MAP = [
  ["paper", "paper"],
  ["ink", "ink"],
  ["title", "title"],
  ["muted", "muted"],
  ["selection", "selection"],
  ["toolBg", "tool-bg"],
  ["toolInk", "tool-ink"],
  ["toolActive", "tool-active"],
  ["toolActiveInk", "tool-active-ink"],
  ["rule", "rule"],
  ["link", "link"],
  ["codeBg", "code-bg"],
  ["card", "card"],
  ["cardHover", "card-hover"],
  ["field", "field"],
  ["accent", "accent"],
  ["hover", "hover"],
  ["btnBg", "btn-bg"],
  ["btnInk", "btn-ink"],
];

/** Convert a palette object from `buildEditorPalettes` into `--zn-light-*` / `--zn-dark-*` CSS vars. */
export function paletteToCssVars(palettes) {
  if (!palettes?.light || !palettes?.dark) return {};
  const vars = {};
  for (const [key, cssName] of TOKEN_CSS_MAP) {
    if (palettes.light[key]) vars[`--zn-light-${cssName}`] = palettes.light[key];
    if (palettes.dark[key]) vars[`--zn-dark-${cssName}`] = palettes.dark[key];
  }
  return vars;
}
