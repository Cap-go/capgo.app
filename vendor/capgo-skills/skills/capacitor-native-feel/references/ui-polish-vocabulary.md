# UI Polish Vocabulary for Capacitor Apps

Vague requests like "make it clean", "add animations", or "fix the loading" produce generic UI. Each term below names a precise outcome. Use the term when you write or review a screen, and apply the Capacitor angle.

Concepts collected from @vineerpasam's posts ([UI words](https://x.com/vineerpasam/status/2128862314304823655), [12 words, list by @poteto](https://x.com/vineerpasam/status/2128435023389081741)). The wording and Capacitor guidance here are our own.

## Layout and visual design

| Term | Ask for | Capacitor angle |
|------|---------|-----------------|
| Visual hierarchy | One headline and one primary action per screen; everything else quieter | On a phone the primary action belongs in thumb reach, usually bottom-pinned above `--sab` |
| Whitespace | Generous spacing between groups instead of edge-to-edge cards | Small screens make crowding worse; keep side gutters at least 16px plus left/right safe-area insets in landscape |
| 8-point grid | Every margin and padding a multiple of 8 (4 for tight spots) | Put the scale in tokens (`--space-*`, Tailwind `@theme`, Ionic `--ion-padding`) so plugins' web UI matches |
| Type scale | A fixed ratio (about 1.2-1.25) and at most 5 sizes | Inputs stay at 16px or more (input zoom). Respect Dynamic Type / Android font scale: use `rem`, see `capacitor-accessibility` |
| One accent color | Neutral surfaces plus one color reserved for actions | Reuse the same accent for status bar background, splash, and `backgroundColor` config so launch matches the app |
| Contrast ratio | Body text at WCAG AA 4.5:1 or better | Phones are used in sunlight; test both light and dark palettes on a device at full and low brightness |
| Optical alignment | Adjust icons to look centered (play triangles, chevrons) | Icon fonts and SVGs from different sets sit differently in Ionic/Konsta buttons; nudge per icon, not globally |
| Affordance | Controls that look tappable: filled or outlined, with a pressed state | Pair with `:active` feedback and 44x44pt (iOS) / 48x48dp (Android) touch targets |
| Restraint | Remove one effect (shadow, gradient, glow, badge) from each component | Heavy shadows and blur filters also cost GPU time in WebViews on older Android devices |

## States and timing

| Term | Ask for | Capacitor angle |
|------|---------|-----------------|
| Empty state | What goes here, plus one action to start | Also design the offline empty state (`@capacitor/network`), not only "no data yet" |
| Skeleton screen | Placeholder shapes that match the real content while loading | Hide the native splash (`SplashScreen.hide()`) once the skeleton renders, not after data arrives |
| Perceived latency | Show progress immediately; render layout before data | Paint the app shell from the bundle; with Capgo live updates, ship the shell in the bundle so first paint never waits on the network |
| Optimistic UI | Show success at once, reconcile when the server answers, undo visibly on failure | Queue mutations while offline and replay them; make the server call idempotent so a replay never double-applies |
| Micro-interaction | One subtle response per action (about 100-160ms, ease-out) | Respect Reduce Motion (`prefers-reduced-motion`) |
| Hitstop | A tiny pause or pulse at the moment an important action lands | Use `@capacitor/haptics` (`impact`/`notification`) on success of key actions: payment done, item saved. Not on every tap |
| Impact frame | Break the visual pattern for one instant to mark something critical | Reserve it for destructive confirmations or real errors; overuse trains users to ignore it |
| Coyote time | Forgive slightly-late or slightly-off input | Hit areas larger than the visual button, undo instead of confirm dialogs, swipe thresholds that accept short flicks |
| Progressive disclosure | Basics first; advanced options behind "More" or a sheet | Use a bottom sheet or pushed page, not a long settings form on a phone |
| Information scent | Labels that say exactly what the user is looking for | Tab bar labels are the strongest scent in a mobile app: "Invoices" beats "Workspace" |
| Graceful degradation | When one part fails, hide that part and keep the rest working | If a plugin is unavailable on a platform or web, hide the feature (`Capacitor.isPluginAvailable`) instead of crashing the screen |

## How to use this list

- In a prompt or review comment, name the term and the concrete target ("8-point grid", "skeleton shaped like the list rows"), not an adjective.
- Check one screen at a time on a real device; most of these are judged by eye and thumb, not by code.
