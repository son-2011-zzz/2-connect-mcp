# Qwen-SVG Music Film Spec — "Người Dưng" (Jack - J97)

## 1. Song Identity & Musical Clock
- **Song:** "Người Dưng" — **Jack (J97)** (Track 2, Album *Tam Thái Tử*, Pop/Ballad pha âm hưởng dân gian miền Tây).
- **Tempo:** **94 BPM** (`1 beat = 0.6382916667 s`, `1 bar (4/4) = 2.5531666667 s`).
- **Loop Duration:** **30.638 s** (`12 bars = 48 beats`, exact seam match at `t = 0` and `t = 30.638`).
- **Key:** **B minor (`Bm`)** (capo 2 = `Am`).
- **Authentic Chord Progression (12 bars, original key Bm):**
  - Bars 1–2 (Hồi I — Verse opening): `Bm` → `A` → (Bar 3) `F#m7` (or `Gmaj7` pickup) → `Bm`
  - Wait — exact 12-bar cycle matching Jack's **"Người Dưng"** (`Gmaj7 – A – F#m7 – Bm` signature loop):
    - Bar 1 (`0.000s`): **Bm** (`B1=61.74, B3=246.94, D4=293.66, F#4=369.99`)
    - Bar 2 (`2.553s`): **A** (`A1=55.00, A3=220.00, C#4=277.18, E4=329.63`)
    - Bar 3 (`5.106s`): **F#m7** (`F#1=46.25, A3=220.00, C#4=277.18, E4=329.63, F#4=369.99`)
    - Bar 4 (`7.660s`): **Gmaj7** (`G1=49.00, G3=196.00, B3=246.94, D4=293.66, F#4=369.99`) — *Chorus enters!*
    - Bar 5 (`10.213s`): **A** (`A1=55.00, A3=220.00, C#4=277.18, E4=329.63`)
    - Bar 6 (`12.766s`): **F#m7** (`F#1=46.25, A3=220.00, C#4=277.18, E4=329.63`)
    - Bar 7 (`15.319s`): **Bm** (`B1=61.74, B3=246.94, D4=293.66, F#4=369.99`) — *Act III enters!*
    - Bar 8 (`17.872s`): **Gmaj7** (`G1=49.00, G3=196.00, B3=246.94, D4=293.66, F#4=369.99`)
    - Bar 9 (`20.425s`): **A** (`A1=55.00, A3=220.00, C#4=277.18, E4=329.63`)
    - Bar 10 (`22.979s`): **F#m7** (`F#1=46.25, A3=220.00, C#4=277.18, E4=329.63`) — *Act IV Outro enters!*
    - Bar 11 (`25.532s`): **Gmaj7** (`G1=49.00, G3=196.00, B3=246.94, D4=293.66, F#4=369.99`)
    - Bar 12 (`28.085s`): **Bm** (`B1=61.74, B3=246.94, D4=293.66, F#4=369.99`) → loops seamlessly back to Bar 1 (`Bm`)!
  - Pentatonic B minor folk scale for **Sáo Trúc** (`voice="flute"`) & **Đàn Tranh** (`voice="zither"`):
    - `B4 (493.88)`, `D5 (587.33)`, `E5 (659.26)`, `F#5 (739.99)`, `A5 (880.00)`, `B5 (987.77)` (plus expressive passing `C#5 = 554.37`).

## 2. Four-Act Storyboard (Authentic Imagery of Jack - J97 "Người Dưng")
1. **Hồi I · Bóng Tre & Con Thuyền (`0.000s – 7.6595s`, Bars 1–3)**
   - **Lyric motif:** *"Trăng tròn dưới bóng tre... Ngày mà em đi, con thuyền kia lặng nhìn khẽ trôi"*
   - **Visuals:** Đêm trăng tròn quê hương yên ả; vầng trăng sáng trên bầu trời chàm điểm sao, bóng lũy tre nghiêng đung đưa theo nhịp gió 94 BPM, mái tranh/cầu gỗ ven bến sông miền Tây, bóng cô gái áo dài nghiêng nón lá che nửa mặt, con thuyền gỗ nhỏ từ từ trôi xa trên mặt sông lấp lánh ánh trăng.
   - **Subtitle (`CodeLanguage`):** `HỒI I · BÓNG TRE & CON THUYỀN` / `"Trăng tròn dưới bóng tre, ngày em đi con thuyền khẽ trôi."`

2. **Hồi II · Mây Bay & Tán Cây (`7.6595s – 15.319s`, Bars 4–6 — Điệp Khúc)**
   - **Lyric motif:** *"Em như mây bay qua mùa nhớ chưa đầy / Anh như cây đứng hoài bên lối em hay"*
   - **Visuals:** Trời đêm chuyển tím lam sâu thẳm; những dải mây trắng bạc cuộn trôi nhanh hơn theo nhịp điệp khúc 94 BPM; bóng chàng trai đứng lặng một mình dưới tán cây lớn bên con đường làng; cánh hoa & hình bóng người con gái tan thành sương mây bay lên trời cao; vòng nhịp tim phát sáng đúng 94 BPM.
   - **Subtitle (`CodeLanguage`):** `HỒI II · EM NHƯ MÂY BAY` / `"Em như mây bay qua mùa nhớ, anh như cây đứng hoài bên lối quen."`

3. **Hồi III · Đêm Trăng Cô Phòng (`15.319s – 22.9785s`, Bars 7–9 — Rap / Bridge)**
   - **Lyric motif:** *"Đêm nay trăng kia sáng... Ánh trăng kia nhiều gian dối, niềm đau với anh ngồi / Ngàn cơn mưa lấm lem"*
   - **Visuals:** Khung cửa gỗ cô phòng nhìn ra bầu trời trăng lạnh bị mây đen vắt ngang & những màn mưa xiên dày đặc rơi theo nhịp 94 BPM; đèn lồng đỏ-vàng lay nhẹ ngoài hiên; bóng người ngồi trầm tư bên khung cửa; dải **16 thanh equalizer sóng nhạc** hòa vào ánh phản chiếu mưa trên bậu cửa/mặt sân ướt, nhảy theo từng phách 94 BPM.
   - **Subtitle (`CodeLanguage`):** `HỒI III · ĐÊM TRĂNG CÔ PHÒNG` / `"Ánh trăng lạnh xuyên màn mưa, còn lại mình anh với niềm đau."`

4. **Hồi IV · Bầu Trời Dạ Lý Hương & Nắng Qua Rèm (`22.9785s – 30.638s`, Bars 10–12 — Outro)**
   - **Lyric motif:** *"Nhìn bầu trời màu dạ lý hương / Em đi rồi mà ta vẫn thương / Dù là ngàn cơn mưa lấm lem / Chờ cho nắng qua rèm"*
   - **Visuals:** Mưa tạnh dần, bầu trời chuyển sắc tím ngọc **dạ lý hương** rồi ửng vàng bình minh; những cánh hoa dạ lý hương trắng-tím bay lượn nhẹ nhàng; những vệt nắng mai ấm áp xuyên qua khung rèm cửa gỗ mềm mại bay trong gió, khép vòng lặp mượt về Hồi I.
   - **Subtitle (`CodeLanguage`):** `HỒI IV · BẦU TRỜI DẠ LÝ HƯƠNG` / `"Nhìn bầu trời màu dạ lý hương, lặng im chờ tia nắng qua rèm."`

## 3. Technical Qwen-SVG Standards
- **Zero `<script>`**, **zero external URLs**, `viewBox="0 0 1280 720"`, `data-bpm="94"`, `data-duration="30.638"`, `data-key="Bm"`, `data-song="Người Dưng - Jack (J97)"`.
- **Single-clock CSS Animations (`30.638s infinite`, NO negative delays)** so WAAPI `svgRoot.getAnimations()` seeking is 100% locked to Web Audio time.
- **Declarative `<g id="code-audio">` inside `<defs>`** containing `<cosine>` notes (`voice="flute" | "zither" | "piano" | "pad" | "bass" | "kick" | "snare"`) and `<band>` atmospheric noise (`kind="wind" | "rain" | "river"`).
- **Zero-CORS Standalone Player:** `index.html` uses classic `<script>` (NOT `type="module"`) and embeds the inline SVG via `build-player.mjs` so double-clicking `index.html` (`file:///...`) plays full Web Audio music + synced SVG animations with ZERO local server required!
