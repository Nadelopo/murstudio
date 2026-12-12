# Мурстудия. Проверка MVP

Здесь сохранены исходные результаты локальной версии до появления подключения по QR. Дальнейшие проверки описаны в отчётах [об отдельном сайте](web-verification.md) и [об общей студии с OBS](studio-verification.md).

12 декабря 2026 года, Саратов. Windows, Node.js 24.13.1, pnpm 10.14.0, Vue 3.5.47, TypeScript 5.9.3, Vite 7.3.8, MediaPipe Tasks Vision 1.4.0. [Инструкция по запуску и OBS](../README.md) · [Этапы работы](../PLAN.md).

**Границы проверки.** Камера и микрофон пользователя не включались. Браузер получил синтетические MediaStream с изображением и звуком. Для проверки детектора браузер загрузил локальную модель и WASM. В отдельном тесте на синхронность пикселей и точек использовалась заранее известная разметка. Проверены зелёная сцена, фоновый процесс на подменённых устройствах и прозрачная страница в отдельном браузерном контексте. OBS не запускался, его настройки и настройки ОС не менялись.

## Воспроизведение

В корне проекта после установки пакетов выполните `pnpm check`. Команда последовательно запускает проверку типов, Vitest, сборку и Playwright. В Windows тесты по умолчанию используют Chrome. Если он не установлен, выбирается Edge. Для прогона в Edge с уже готовой сборкой откройте отдельное окно PowerShell в корне проекта. Переменная задаётся для текущей консоли.

```powershell
$env:BROWSER_CHANNEL = 'msedge'
pnpm test:e2e
```

| Проверка | Результат |
| --- | --- |
| `pnpm type-check` | `vue-tsc --noEmit` завершился без ошибок. Проверены приложение, локальный сервер, конфигурация и тесты. |
| `pnpm test` | 175 из 175 проверок в 12 файлах. Охвачены сессии, гонки, звук, геометрия, маски, демонстрация, настройки, устройства, счётчики, свежесть, локальные ресурсы и правила доступа к выводу. |
| `pnpm build` | Production-сборка прошла. Локальная модель скопирована без изменений. |
| `pnpm test:e2e` · Chrome 159.0.8154.58 | 37 из 37 сценариев пройдены в составе `pnpm check`. |
| `pnpm test:e2e` · Edge 158.0.4370.61 | 37 из 37 сценариев пройдены на той же сборке. |
| Чистая установка | В отдельной копии файлов Git выполнены `pnpm install --offline --frozen-lockfile`, проверка типов, 175 тестов и сборка. Использован локальный кэш 84 пакетов. SHA-256 всех 25 файлов сборки совпали с основной папкой. |
| `pnpm start` | Сборка заняла 4,38 с, терминал выдал код. Встроенный браузер открыл демо на localhost:4173 и показал в диалоге адрес `http://localhost:4173/obs`. Ошибок консоли не было. |

### Результаты по режимам

| Сценарий | Наблюдение |
| --- | --- |
| [Голос](screenshots/voice.png) | Тестовый генератор Web Audio подаёт тишину и три уровня сигнала. Измерена разная высота рта на тихом и громком звуке. Устойчивый крик даёт короткое движение с паузой. Тишина и обрыв закрывают рот. Проверены моргание, повторный вход, запрос только аудио, отсутствие выхода на динамики и запросов модели. |
| [Мимика](screenshots/avatar.png) | На коэффициентах проверены оба века, уголки улыбки, открытие рта и наклон. Реальный Face Landmarker в VIDEO распознал лицо, подмигивание, закрытие обоих глаз, улыбку, рот и поворот синтетического изображения. При смене зеркальности подмигнул другой глаз. В Avatar из Worker не вернулся ни один снимок, Canvas остался прозрачным. |
| [Живое лицо](screenshots/cutout.png) | Реальный детектор дал три непрозрачных центра и мягкие края. За границами масок нет исходного фона. На движущемся размеченном кадре с задержкой детектора 56 мс цвета и контрольные метки подтвердили совпадение снимка и разметки, однократное применение поворота и зеркала. Проверены размер и сдвиг отдельно для глаз и рта. |
| Потеря и возврат | Потеря лица, остановка и отключение сразу возвращают нейтральную сцену. При зависании потока вставки очищаются по таймеру. Устаревшие ответы отбрасываются. Таймер отсчитывает 300 мс от момента снимка. Свежий результат возобновляет отображение. Калибровка сбрасывает наклон, сохраняется между камерными режимами и снимается кнопкой сброса. |
| Переключение | Пройдены все шесть направлений без перезагрузки. В двух камерных режимах один запрос и один Worker. При выходе из Face Cutout все каналы Canvas очищены уже внутри обработчика клика. При смене типа устройства старые дорожки завершены, новый вход требует нажатия. Размер и положение контейнера сохранены. |
| Ошибки и настройки | Проверены отказы и отсутствие обоих устройств, отмена до выдачи разрешения, повторная попытка, сбой модели, остановка и уход со страницы. После перезагрузки восстановлены только настройки, открыт «Голос» с «Демо». |
| [Чистая сцена](screenshots/obs.png) | F и «Вывод в OBS → Зелёный фон» скрывают панели, декор, тень и индикаторы. Фон вычисляется как `rgb(0, 255, 0)`. Escape или повторное F возвращает управление. Проверено во всех режимах, с сохранением входа. |
| [Входы](screenshots/camera.png) | Выбор камеры, микрофона и четырёх запрашиваемых размеров, фактическое разрешение, FPS и задержка. Один клик на активной кнопке останавливает дорожку. Позднее разрешение после отмены безопасно освобождается. Уникальность устройств с одинаковой подписью и системные псевдонимы проверены отдельно. |
| [Галерея](screenshots/gallery.png) | Проверены 18 комбинаций персонажей и режимов, целостность ссылок SVG, сохранение выбора, мобильная галерея, смена при активной камере. Для [картошки](screenshots/potato-cutout.png) проверено 5760 точек после преобразования координат при размере 130% и смещениях ±30. Все внутри непрозрачной части кожуры. |
| Зависшая виртуальная камера | Тестовая дорожка продолжала выдавать одинаковые пиксели с меняющимися метками времени. В обоих камерных режимах сброс срабатывает и при переключении между ними. При возобновлении новых кадров лицо возвращается. Пиксельное сравнение не обнаружит остановившееся лицо за меняющимися часами или шумом. |

### Фоновая работа с OBS

- На тестовом сервере `MUR_E2E=1` включает подмену устройств также в отдельном фоновом процессе. Физических разрешений он не получает. Перед передачей входа сценарий проверяет заголовок тестового окружения. Временный профиль использует другие идентификаторы устройств. Проверены поиск по имени, отказ при пропадании выбранного входа и сохранение действующего входа при неверном коде.
- В [окне управления](screenshots/obs-output.png) проверены адрес, число подключений и запуск. На скриншоте порт тестового сервера 4713. Штатный адрес берётся из окна приложения. Фоновый процесс при наличии обоих браузеров запускает Chrome и использует Edge при недоступности Chrome. На [прозрачной странице](screenshots/transparent.png) нет элементов управления, исходной видеодорожки и фона. До включения и после остановки SVG скрыт целиком, в том числе глаза. Вставки не сохраняются после отключения. У изображения 1080×1080 все четыре угла прозрачны, пиксель в центре непрозрачен.
- Отдельная страница продолжала двигаться после закрытия панели. Новая панель подключалась без повторного запроса устройства. Проверены калибровка и сброс, переключение рисунка и вставок, остановка камеры одной кнопкой, смена типа входа и завершение после отключения всех подписчиков. В тесте ожидание последнего подписчика сокращено с пяти секунд до 1,25 с.
- При намеренной потере WebP валидность старого кадра не продлевается. С управляемыми часами проверены 299 и 300 мс от снимка, запоздалый `load`, очистка при ошибке соединения и явная остановка. Для синтетической фоновой камеры периодически повторяется неподвижный кадр в течение 1,4 с.
- Параллельные команды двух вкладок синхронизируют ползунки. Попытка остановки с идентификатором старой трансляции отклонена. При разрыве соединения панель помечает состояние как неизвестное, убирает вставки и показатели, подсказывает остановку через терминал. Влияние реального OBS и драйверов остаётся за пределами этих замеров.

### Локальные ресурсы и производительность

- Playwright 1.66.0 открывал собранный проект на `http://localhost:4713/` в новом изолированном контексте. Внешние запросы блокировались и считались ошибками. Разрешены только этот адрес и внутренние `data:` и `blob:`. Запросы к физическим устройствам перекрывались до старта приложения, дополнительно браузеру задано `--use-fake-device-for-media-stream`. Операционная система оставалась в обычном сетевом режиме.
- Реальные ответы сервера проверены для `/models/face_landmarker.task` и WASM. Размер модели 3 758 596 байт. SHA-256 равен `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` в исходнике и в сборке. WASM занимает 14 754 828 байт, хеш совпал с ожидаемым у локального JS-загрузчика. Подключены локальные шрифты. За время прогонов внешних запросов приложения не зафиксировано.
- При активном Face Cutout каждый браузер 62 секунды обрабатывал синтетическую видеодорожку с меняющимся углом. Измерялись изменения атрибута положения головы SVG и завершённые расчёты Worker за секунду. В финальном прогоне Chrome показал 29,3 и 14,7 соответственно, Edge — 29,2 и 14,7. В работу допускается один снимок. Результат зависит от компьютера, освещения, камеры и нагрузки OBS.

## Визуальная приёмка

В первой итерации во встроенном браузере при 1280×720 и повторно при 1242×1307 проверена цепочка **Голос → Мимика → Живое лицо → зелёный фон → Escape → Голос** в демо. Для воспроизводимой подмены медиа, контроля сети, точного размера окна и записи PNG использованы Playwright и установленные Chrome и Edge.

| Проверка | Итог | Доказательство |
| --- | --- | --- |
| Страница | Пройдена | Заголовок «Мурстудия · Аватар для OBS». |
| Содержимое | Пройдена | Видимый `svg#cat`, проверены габариты, веко, рот, вставки и переключение. |
| Ошибки загрузки | Пройдена | В DOM нет `vite-error-overlay`. Отдельно проверено восстановление после искусственного 404 модели. |
| Консоль | Пройдена | Нет неожиданных ошибок или необработанных исключений. В проверке учтены служебное сообщение TensorFlow Lite INFO и ожидаемые ответы на недоступную модель, неверный код, потерю устройства и просроченную команду. Предупреждение Node о цветах терминала касается запуска тестов. |
| Снимки | Пройдена | Четыре PNG без ретуши сняты из сборки на демо с управляемым временем. Дополнительно сняты галерея, камера на синтетических кадрах, окно подключения, картошка и прозрачный вывод. Файлы лежат в [screenshots](screenshots/). |
| Адаптивность | Пройдена | Все три режима при 19 размерах от 320×640 до 1920×1080. Нет горизонтальной прокрутки, обрезанных подписей или лишней прокрутки панели на проверенных десктопах от 1280 пикселей. |

### Сравнение с макетом

[Исходный макет](concept.png) и [снимок приложения](screenshots/voice.png) открыты в `view_image` в одном проходе, оба в родном размере 1586×992. Отдельно осмотрены два других режима, зелёная сцена, узкое окно и ноутбук.

| Элемент | Вывод |
| --- | --- |
| Шапка | Белая полоса высотой около 99 пикселей, слева фиолетовый кот со звуковой волной, справа тёмная кнопка «Вывод в OBS». Подсказка F теперь находится рядом с действием «Зелёный фон» в окне вывода. |
| Переключатель | Три сегмента в одной строке, контурные значки, выделен ровно один режим. |
| Сцена | Левый верхний угол около (26, 134), высота 822 пикселя. Ширина около 1040 пикселей, отличие от макета около 4 пикселей. Углы видоискателя, точки, искры, тень и статус на месте. |
| Персонаж | Уши, рыжие полосы, блики, гарнитура с лапками, микрофон, усы, светлая грудка и толстовка помещаются в кадр. Голова, веки, рот и передние детали двигаются независимо от корпуса. |
| Панель | Белая панель со скруглениями и тонкой обводкой, выпадающий список устройства, единая кнопка включения и выключения, разделитель, сброс, сегментный индикатор и два ползунка. |
| Текст | Кириллица Manrope читается на светлом и фиолетовом фоне. Сверены все статичные надписи первого экрана, порог −45 дБ и чувствительность 65 %. По запросу владельца добавлены «Микрофон», «По умолчанию», имя персонажа и счётчик FPS. Изменены расположение демо и действие остановки. Уровень звука зависит от текущего сэмпла. |

Изменения компоновки связаны с выбором персонажа, показателями и дополнительными входами. Контуры морды, блики и толщина линий немного отличаются из-за ручной отрисовки слоёв SVG. В интерфейсе использованы векторные значки Lucide. В «Живом лице» интервалы плотнее для управления масками. На телефоне переключатель переносится во вторую строку, панель располагается ниже кота, клавиатурная подсказка F скрывается.

### Что исправлено при проверке

- На 1366×768 и 1440×900 панель «Живого лица» прокручивалась на 10 и 2 пикселя. Подобраны отступы для этих высот, повторно проверены все размеры. Убрано кратковременное двойное выделение при быстрой смене кнопок.
- Исправлены загрузка подмножества шрифта при действующей CSP и порог видимого подмигивания на реальном детекторе.
- По итогам независимого ревью обработаны запоздалые ошибки при смене режима, края входного снимка, положение ушей при наклоне и нижняя граница Canvas при максимальном размере и сдвиге рта. Добавлены проверки крайних положений и просроченных кадров. Сглаживание движения отделено от частоты детектора.
- При независимом ревью доработаны границы времени жизни масок, очередь изменений и сопоставление устройств. Добавлена защита от устаревших команд предыдущего запуска. При остановке сервер ждёт завершения фонового процесса.
- В полном прогоне обнаружено, что ошибка пропавшего устройства из предыдущей сессии появлялась в свежей панели и увеличивала её высоту. Сообщение теперь адресовано только участникам завершившегося показа. Проверены повторное открытие и возврат в демо.

## Что требует физической проверки

Устройства пользователя и OBS не включались. Остаются реальные разрешения и имена драйверов, уровень шума, совместное использование микрофона с микшером, обрыв и восстановление DroidCam, размеры и частота на конкретном оборудовании, захват в отдельном профиле, прозрачность, задержка и переключение сцен в OBS Studio. Подробный список находится в [README](../README.md).

## Происхождение изображений

[Кот](../src/scene/cat.svg) нарисован как многослойный SVG с программным управлением. Другие рисунки и обвязка картошки находятся в [skins](../src/scene/skins). Встроенный ImageGen использован для [фотореалистичной текстуры клубня с альфа-каналом](../src/scene/potato.png), [эскиза интерфейса](concept.png) и [шести синтетических кадров одного вымышленного взрослого лица](../src/media/expressions.png). Макет не входит в production-сборку. Демо загружает кадры при первом входе в «Живое лицо».

<details>
<summary>Запрос для макета</summary>

```text
Use case: ui-mockup. Make a very high fidelity front-on desktop screenshot of a single polished modern Russian-language local VTuber studio web app, entire screen, wide 16:10 ratio, no browser/monitor frame. Native crisp typography, art-directed, restrained, sophisticated friendly style like a great creative tool, ready to implement with Vue CSS and animatable vector groups. No marketing page. Full primary Voice demo mode. Exact layout: warm-neutral almost white canvas, top 82px white bar thin bottom line. At left small distinctive solid vivid violet cat-head icon with ears and white audio wave bars within, adjacent bold dark rounded sans Russian wordmark "Мурстудия". Center top horizontal segmented switch on very soft gray lavender track with 3 equal compact buttons with line icons: microphone "Голос" (active violet fill and white glyph/text), front scan face "Мимика", scanned eyes "Живое лицо". Far right single charcoal nearly black rounded button monitor-play line icon "Вывод в OBS" and delicate F key outline. Main area below, consistent 28px margins and gap, two columns full height. 70% left is one large radius 26 artboard, soft light periwinkle lavender background, fine very quiet regular tiny dot grid, subtly brighter at center. Top-left inside artboard small white status pill with violet live dot and "Демо". Thin white viewfinder corner marks at the four corners, no other artboard controls. Hero centered and big with clean breathing room, a fully formed original adorable orange tabby streamer kitten bust wearing large premium black charcoal over-ear headphones with lavender insets, highlights, small paw print accent and a black boom mic curving near the side of muzzle. Facing straight at camera, huge round soft head, two pointy pink-interior ears, cheek tufts, ginger stripes, ivory white muzzle and white chest, glossy big expressive dark chocolate oval eyes with layered gold and white highlights, whiskers, rosy blush, tiny dark triangular nose and happy open smiling cat mouth with pink tongue, chunky dark espresso clean contours, dimensional cel shading. Small body in a deep violet oversized hoodie with hood folds, little white drawstrings, rounded bottom fully visible. Character occupies ~75% of canvas height. Thoughtfully drawn premium expressive vinyl sticker-quality illustration, precise flat vector shapes, not a 3D render. Several tiny violet and white four-point sparkle stars each side of the cat and soft oval lavender shadow under it, no other objects. Right column a single white settings panel with thin neutral border, 24 radius, roomy internal padding. At top medium bold title "Источник" and below it full-width soft lavender active "Демо" button with waves and checked circle on right; full-width outlined white secondary "Включить микрофон" with mic icon beneath; quiet "Остановить" with stop icon. Hairline divider. Heading "Настройки голоса" and right-aligned small reset icon, label "Уровень звука" with a slim row of segmented violet meter bars, labeled two violet filled range sliders with round white thumb violet outline for "Порог шума" showing "−45 дБ" and "Чувствительность" showing "65 %", bottom quiet inline shield-check icon "Обработка только на устройстве". Crisp readable near-black geometric Manrope Cyrillic type. Precise rhythm and hierarchy, professional scale, responsive practical single-screen design. No other tabs, navigation, extra cards, text, watermarks or fake features. All controls implementable natively, same control system for two other modes swapping settings; show just one complete screen.
```

</details>

<details>
<summary>Запрос для синтетических кадров</summary>

```text
Use case: photorealistic-natural. A technical contact sheet of SIX separate realistic studio video reference photographs for local computer vision validation, perfectly flush REGULAR 3 columns × 2 rows grid occupying entire 3:2 landscape image. Each tile is exactly square, entire tile filled edge-to-edge, no gaps, lines, text, watermarks or labels. Same fictional adult woman age 28 straight-on, Caucasian warm light complexion, beautiful expressive bright blue-green irises, dark upper eyelashes, natural pink lipstick, dark auburn hair swept back away from face, no glasses, no jewellery, looking directly into the camera, same even white frontal studio lighting, plain light gray background. Close-up passport head framing in each square: full face from just above hairline to just under the chin fills tile, both eyes and full lips sharp and clear. Photorealistic skin texture. Perfectly frontal pose with eyes level, centered in every photo in exactly the same position, changing ONLY expression. Top row left: eyes fully open lips together neutral. Top row center: eyes fully open, lips parted a little as if saying uh, friendly. Top row right: eyes open speaking open mouth as if saying ah. Bottom row left: both eyes gently shut blinking lids visible, lips together. Bottom row middle: winking one eye, the other open, with slight smile. Bottom row right: both eyes open warm wide toothy smile. No hands or objects. Sharp 3 by 2 sheet, visually consistent continuous sequence of the same single fictional subject across all 6 frames.
```

</details>

<details>
<summary>Описание генерации картошки</summary>

Один вытянутый сырой клубень, длинная ось вертикальна. Неровная золотисто-коричневая кожура с мелкими углублениями и светом сверху слева. Фотографический предметный ракурс, прозрачный фон, без лица, листьев, одежды, надписей и аксессуаров. Изображение не содержит движения. Поворот и смещение применяются ко всей SVG-группе. Рисованные глаза и рот анимируются отдельно, а в Face Cutout используется Canvas с тремя вырезами.

</details>
