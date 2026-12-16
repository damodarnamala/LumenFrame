# LumenFrame Design System

Apple TV–inspired, built for a 10-foot screen at 1920×1080. The photo is the hero.
The interface should disappear until the remote asks for it.

## Principles
1. **Content first.** Photos fill the screen. Chrome is glass, small, and temporary.
2. **Focus is the language.** A focused item lifts and scales. It does not glow or get a thick border.
3. **Calm motion.** Long, soft curves (`--ease-emphasis`). Nothing bounces or flashes.
4. **Readable from the couch.** Minimum label size 24px. Body 30px. Titles 44–96px.
5. **Overscan-safe.** Keep content inside 96px horizontal and 64px vertical margins.

## Tokens
Source: `app/src/design/tokens.css`. Use `var(--token)` only. Never hard-code colors or sizes.

| Group | Tokens |
|---|---|
| Color | `--color-canvas` #000, `--color-surface` glass 72%, `--color-text-primary` #F5F5F7, `--color-text-secondary` 62% |
| Accent | `--color-accent` #F5F5F7 (primary action is white), `--color-danger` #FF453A |
| Type | `--font-size-display` 96, `--font-size-title` 44, `--font-size-headline` 34, `--font-size-body` 30, `--font-size-label` 24 |
| Space | 8pt grid: `--space-1` 8 … `--space-6` 64; `--safe-x` 96, `--safe-y` 64 |
| Shape | `--radius-m` 20 (tiles), `--radius-l` 28 (cards), `--radius-pill` |
| Elevation | `--shadow-rest`, `--shadow-focus` |
| Motion | `--ease-emphasis`, `--duration-focus` 320ms, `--duration-screen` 520ms |
| Focus | `--focus-scale` 1.06, `--focus-lift` −6px |

## Components
- **Tab bar** (`TabBar.jsx`): top pill, selected tab is solid white.
- **Control dock** (`ControlDock.jsx`): bottom transport pill, appears on Up/Down/Menu.
- **Buttons** (`.btn`, `.btn--primary`, `.btn--danger`): pill, 64px tall minimum.
- **Pill** (`.pill`): small metadata (slot count, EXIF date, clock date).
- **Tiles** (`.thumb`): 16:10 artwork with 20px radius. Focus lifts it.
- **Glass** (`.glass`): blurred translucent surface for cards and the dock.
- **HUD** (`AmbientHUD.jsx`): now-playing style title at lower left, clock at lower right.
- **Modal** (`.modal`): confirmation sheet over a dimmed, blurred canvas.

## Focus rules
- Every focusable element gets `data-focusable`. Focus styles come from `styles.css`.
- Focus = translate up 6px, scale 1.06, `--shadow-focus`.
- Never rely on hover. The Magic Remote pointer uses the same focus state.

## Accessibility
- Text contrast on glass: at least WCAG AA against `#000`.
- `prefers-reduced-motion` sets all durations to 0.
- Do not use color alone to show state. Pressed buttons also change their label or background.

## Changing the system
1. Change a token in `tokens.css`, not in a component.
2. If a new value is needed, add a token first and name it by role.
3. Update this file in the same change.
