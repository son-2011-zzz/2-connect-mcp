# Qwen-SVG Music Film Specification — "Người Dưng" (94 BPM · B Minor)

Based on the GitHub **Qwen-SVG** (`QwenLM/Qwen-SVG`) & **Code2Video / claude-svg** (`QwenLM/Qwen-MM-Plugins`, `SyedBahjat/claude-svg-skill`) 4-pillar architecture:
- **CodeImage** (layered vector cinematography)
- **CodeVideo** (one-property-per-`<g>`, parent pivot `translate(px,py)`, exact beat-locked timeline, WAAPI seekable)
- **CodeLanguage** (synced Vietnamese poetic title cards & subtitles)
- **CodeAudio** (declarative `<cosine>` harmonic + `<band>` rain/percussion score embedded inside `<defs><g id="code-audio">` and decoded in real time via Web Audio API)

## Musical Beat Grid (Strict Contract for BOTH Agents)
- **Tempo:** `94 BPM`
- **1 Beat (quarter note):** `60 / 94 = 0.63829787s` (`0.6383s`)
- **2 Beats (half note / slow pulse):** `1.2766s`
- **1 Bar (4 beats):** `2.5532s`
- **Total Film Loop:** `12 Bars = 48 Beats = 30.638s` (`30.638s` exact period for master timeline; seamless `0s === 30.638s`)
- **Key & Progression:** **B minor (`Bm`)** — melancholic Vietnamese Pop Ballad progression:
  - Bars 1–3 (Act I): `Bm → G → D` (gentle solo felt piano + soft autumn breeze)
  - Bars 4–6 (Act II): `A → Bm → Em` (piano arpeggio + subtle heartbeat kick on beats 1 & 3 + rising rain `<band>`)
  - Bars 7–9 (Act III — Chorus climax): `G → A → F#m → Bm` (expressive ballad lead melody + warm strings pad + full 94 BPM ballad beat + heavy rain)
  - Bars 10–12 (Act IV — Resolution): `Em → G → A → Bm` (drums fade out, tender solo piano + calm moonlight ripples + clean loop tail)

## 4-Act Visual Storyboard (`viewBox="0 0 1280 720"`)

| Act | Time Range | % Timeline | Visual Setting & Action | Beat-Synced Motion (`0.6383s` / `1.2766s`) | Poetic Vietnamese Subtitle (Original) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Hồi I · Lối Cũ** | `0.000s – 7.660s` | `0% – 25%` | Golden-amber dusk along a quiet Vietnamese lane, ancient tiled roof/arch, big spreading tree, falling amber leaves, warm sunset halo; two silhouettes standing close under the tree. | Soft golden sun breathing (`2.553s`), leaves drifting on `1.2766s` sway, subtle film-frame beat dot pulse (`0.6383s`). | *"Có một lối cũ chiều vàng, nơi hai bóng hình từng đứng cạnh nhau."* |
| **Hồi II · Mây Trôi** | `7.660s – 15.319s` | `25% – 50%` | Sky cools to slate-violet dusk, layered parallax clouds sweep across the horizon, diagonal rain begins; her silhouette walks slowly away down the lane while he remains standing still beside the tree. | Cloud parallax drift, rising raindrop streaks (`0.6383s`), gentle heartbeat ring pulsing around the lone tree (`1.2766s`). | *"Mây trôi ngang mùa nhớ chưa đầy, người đi xa để lại tán cây lặng im."* |
| **Hồi III · Người Dưng Giữa Mưa** | `15.319s – 22.979s` | `50% – 75%` | Deep indigo-teal rainy night city street, warm amber & cool cyan streetlamps reflecting in wet asphalt puddles, 94 BPM beat-reactive equalizer bars along the rain horizon; two silhouettes with umbrellas cross paths in opposite directions and pass as strangers. | Streetlamp halos + puddle ripples + 16-bar horizon visualizer pulsing sharply on every `0.6383s` beat; two umbrellas gliding past each other seamlessly. | *"Giữa phố mưa đèn vàng lấp lánh, ta lướt qua nhau như hai người dưng."* |
| **Hồi IV · Bình Yên Phía Trước** | `22.979s – 30.638s` | `75% – 100%` | Rain softens and clears, silver moon breaks through clouds over a tranquil mirror lake and distant lantern bridge; a single glowing paper boat / leaf floats gently across moonlight ripples, crossfading seamlessly back to golden dusk (`t = 0`). | Calm moon halo glow (`2.553s`), slow expanding water ripples (`1.2766s`), clean fade-in to Act I opening frame at `100%`. | *"Gửi lại cơn mưa một lời bình yên, rồi nắng mai lại lên trên lối cũ."* |

## Shared Technical Interface (`nguoi-dung-film.svg` ↔ Cinema Player)
- File path in repo: `demos/nguoi-dung-svg-film/nguoi-dung-film.svg`
- Root `<svg>` attributes: `id="nguoi-dung-film"`, `viewBox="0 0 1280 720"`, `data-bpm="94"`, `data-duration="30.638"`, `data-key="Bm"`
- Must include `<g id="code-audio" data-bpm="94" data-key="Bm" data-duration="30.638">` inside `<defs>` containing declarative `<cosine>` (melody/chord partials) and `<band>` (rain/wind noise envelopes) tags following Qwen-SVG's CodeAudio representation!
- Zero `<script>` inside `nguoi-dung-film.svg` (pure CSS `@keyframes` + SMIL so it works safely inside `<object>`, `<img>`, and inline `<svg>` in `index.html`, AND all CSS animations can be scrubbed cleanly via `document.getAnimations()` in the Cinema Player!).
- Zero external URLs (no CDN fonts, no external images).
