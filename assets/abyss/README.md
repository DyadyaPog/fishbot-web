# «Бездна» — как устроена и где что менять

Сцена погружения батискафа на вкладке «Бездна» кабинета. Всё рисуется кодом:
внешних картинок и звуковых файлов нет. Модули без сборки, подключаются в
`index.html` по порядку и складывают части в общий объект `window.AbyssKit`.

## Файлы

| Файл | За что отвечает |
|---|---|
| `audio.js` | Звук: `AbyssAudio` и экземпляр `Kit.audio`. Тон давления, шум воды, реверб, гул винта, скрипы металла, толчок тени, звук скримера. |
| `textures.js` | Текстуры и модели: `createTextures(scene)`, `drawMidObject(gfx, type)`, `drawAbyssHorror(gfx)`. |
| `postfx.js` | Эффекты камеры: `AbyssCameraPostFX` — шейдер поверх готового кадра. |
| `scene.js` | Сама сцена `HorrorAbyssScene`: вся логика кадра и HUD. |
| `main.js` | Запуск: `Phaser.Game`, `window.Abyss`, вкладка, цикл кадров, сторож. |

Порядок подключения в `index.html`:
`audio.js` → `textures.js` → `postfx.js` → `scene.js` → `main.js`.

Рядом, но не в этой папке:
- `index.html` — разметка вкладки, `canvas#abyss-canvas`, теги `<script>` с `?v=`.
- `assets/style.css` — стили `#abyss`, `#abyss-canvas`, затемнение меню.
- `assets/modules/core.js` — переключение вкладок: вызывает `Abyss.setActive`.

## Процесс

1. Страница загружает модули. Каждый кладёт своё в `window.AbyssKit`; `main.js` создаёт `window.Abyss`.
2. Игрок открывает вкладку «Бездна». `core.js` ставит аквариум на паузу и вызывает `Abyss.setActive(true)`.
3. `main.js`: создаёт `Phaser.Game` (WebGL, иначе Canvas), шлёт сигнал включить звук, запускает сторож и цикл кадров.
4. Сцена `create()`: подключает PostFX (только WebGL), создаёт текстуры, собирает слои — фон, лучи, частицы, муть, конус прожектора, пятно, виньетка, HUD, шкала — и запускает «дыхание» зума.
5. Каждый кадр `update()` → `stepScene()`: скорость и глубина → звук → фон → дрейф камеры и разрыв кадра → параметры PostFX → свет, просадки, пятно и конус → скримеры → муть → частицы → лучи → обломки → силуэты → HUD и шкала.
6. PostFX каждый кадр получает параметры и искажает готовый кадр в шейдере.
7. Уход с вкладки: `Abyss.setActive(false)` — цикл засыпает, звук глохнет. Возврат — просыпается.

## Где что править

**`scene.js`**
- Скорость и глубина — `stepScene`, переменные `baseSpeed`, `depth`, рывки `surge`.
- Частицы: количество (цикл в `create`), физика и оттенки — `resetParticle`, движение и свет — цикл в `stepScene`.
- Прожектор: пятно, конус, просадки `dipTimer`, мигания `flickerTimer` — блок света в `stepScene`.
- Лучи сверху — `lightShafts` в `create` и `stepScene`.
- Обломки — `spawnMidObject`, `nextMidDepth`; силуэты — `spawnAbyssHorror`, `nextHorrorDepth`.
- Скримеры — `triggerBeamJumpscare`, `nextJumpscareDepth`.
- Разрыв кадра — блок `tear` в `stepScene` (сила, длительность, промежуток).
- Фон и муть — `updateAbyssBackground`, `murkyWater` в `stepScene`.
- HUD и шкала — `updateHorrorHUD`, `drawDepthGauge`, `garble`.
- Значения эффектов камеры каждый кадр — блок `if (this.camFX)` в `stepScene`.

**`postfx.js`** — сам шейдер: бочка, рябь, аберрация, помехи-строки, зерно, разрыв кадра, размытие к краям. Начальные значения свойств — в конструкторе.

**`textures.js`** — как выглядят частицы, виньетка, пятно, муть, конус прожектора, лучи, обломки, силуэт твари.

**`audio.js`** — все звуки. Общая громкость и заглушение — `updateVolumeState`, `setMuted`; зависимость от глубины — `update`; отдельные звуки — `playMetalCreak`, `playShadowThud`, `playJumpscare`.

**`main.js`** — запуск Phaser, `setActive`, `setMuted`, `__debug`, сторож цикла кадров, события видимости вкладки.

**`index.html` / `assets/style.css` / `assets/modules/core.js`** — вёрстка вкладки, стили и подключение вкладки в меню.

## Правило версий

После правки любого файла поднимите его `?v=` в `index.html`. Проверка:
`node scripts/check-versions.mjs` из `fishbot-web/`.

## Отладка

В консоли браузера: `Abyss.__debug()` — активность, рендерер, PostFX, глубина, объекты, состояние цикла кадров, число ошибок в кадре.
