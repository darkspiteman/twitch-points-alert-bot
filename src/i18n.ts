/**
 * Перевод сообщений сервера для панели (1.4.0).
 *
 * Внутри бота все сообщения остаются русскими: они хранятся в базе (журнал, статусы медиа и погашений),
 * и код местами проверяет их текст. Поэтому перевод делается «на выходе» — когда данные уходят в панель
 * (HTTP-ответы и WebSocket). Так переводятся и события, записанные до смены языка.
 *
 * Словарь — пары «русский шаблон → английский шаблон». {имя} — подставляемая часть (имя файла, число, вложенное
 * сообщение); подставляемые части тоже переводятся, если сами являются известными сообщениями.
 * Технический лог (файлы в data\logs) не переводится.
 */

export type Lang = 'ru' | 'en';
export const LANGUAGES: readonly Lang[] = ['ru', 'en'];

/** Язык из настроек: '' (ещё не выбран) и неизвестные значения — русский. */
export function effectiveLang(v: unknown): Lang {
  return v === 'en' ? 'en' : 'ru';
}

const CYR = /[А-Яа-яЁё]/;

// ---------------------------------------------------------------------------------------------
// Словарь. Названия разделов и кнопок совпадают с английской панелью (public/panel/i18n.js).
// ---------------------------------------------------------------------------------------------
const EN: Array<[string, string]> = [
  ['Проверьте переводчик в панели на компьютере в разделе «Чат → Площадки».', 'Check the translator in the desktop panel under Chat → Platforms.'],
  ['Локальный перевод не удался. Проверьте установку по инструкции docs/LOCAL-TRANSLATION.md.', 'Local translation failed. Check the setup in docs/LOCAL-TRANSLATION.md.'],
  ['Переводчик занят. Попробуйте чуть позже.', 'Translator busy. Try again shortly.'],
  ['Введите черновик на русском или английском до 500 символов.', 'Enter a Russian or English draft (up to 500 characters).'],
  ['Перевод пуст или слишком длинный.', 'Translation is empty or too long.'],
  ['[RU перевод] ', '[RU translation] '],
  ['[Перевод скрыт фильтром]', '[Translation hidden by filter]'],
  ['Телефон', 'Phone'],
  ['Телефон стримера', 'Streamer phone'],
  ['Нет такого метода', 'No such method'],
  ['Неверный адрес', 'Invalid address'],
  ['Слишком много неверных попыток. Подождите и попробуйте снова.', 'Too many wrong attempts. Wait a while and try again.'],
  ['Нужна ссылка пульта: откройте её заново', 'The remote link is required: open it again'],
  ['Ссылка пульта недействительна или отключена', 'The remote link is invalid or has been turned off'],
  ['Слишком большой запрос', 'Request is too large'],
  ['Неверное значение: wifiOn', 'Invalid value: wifiOn'],
  ['Неверный сетевой адрес', 'Invalid network address'],
  ['Неизвестная роль', 'Unknown role'],
  ['Слишком много устройств: отключите ненужные', 'Too many devices: disconnect the ones you don’t need'],
  ['Этого сетевого адреса нет на компьютере', 'This network address isn’t on this computer'],
  ['Сначала включите «Пульт по Wi-Fi»', 'Turn on “Wi-Fi remote” first'],
  ['Пульт по Wi-Fi не запущен', 'The Wi-Fi remote isn’t running'],
  ['Не найден адрес компьютера в домашней сети. Проверьте, что компьютер подключён к роутеру.', 'Couldn’t find this computer’s address on the home network. Check that the computer is connected to the router.'],
  ['Устройство не найдено', 'Device not found'],
  ['Порт пульта {p} занят другой программой. Закройте её или измените порт бота: пульт использует следующий за ним порт.', 'Remote port {p} is used by another program. Close it or change the bot port: the remote uses the port right after it.'],
  ['Адрес {ip} не найден на этом компьютере. Выберите другой адрес или «Авто».', 'Address {ip} isn’t on this computer. Pick another address or “Auto”.'],
  ['Пульт не запущен: {m}', 'The remote didn’t start: {m}'],
  ['Пульт по Wi-Fi включён (порт {p})', 'Wi-Fi remote is on (port {p})'],
  ['Пульт по Wi-Fi выключен', 'Wi-Fi remote is off'],
  ['Пульт: слишком много неверных ключей с адреса {ip} — адрес заблокирован на 15 минут', 'Remote: too many wrong keys from {ip} — the address is blocked for 15 minutes'],
  ['Создана ссылка пульта для стримера', 'Remote link created for the streamer'],
  ['Создана ссылка пульта для стримера (прежняя ссылка отключена)', 'Remote link created for the streamer (the previous link was turned off)'],
  ['При остановке бота возвращены баллы за {n} неотыгранных погашений', 'On shutdown, points were refunded for {n} unplayed redemptions'],
  ['После перезапуска возвращены баллы за {n} неотыгранных погашений', 'After restart, points were refunded for {n} unplayed redemptions'],
  // ---- общие ----
  ['оповещение', 'alert'],
  ['ошибка', 'error'],
  ['зритель', 'viewer'],
  ['Тест', 'Test'],
  ['Klipy и Freesound', 'Klipy and Freesound'],
  ['Требуется подтверждение', 'Confirmation required'],
  ['Требуется подтверждение удаления', 'Deletion must be confirmed'],
  ['Требуется подтверждение замены', 'Replacement must be confirmed'],
  ['Ошибка', 'Error'],
  ['Ошибка теста', 'Test failed'],
  ['Внутренняя ошибка', 'Internal error'],
  ['Сначала войдите в Twitch', 'Sign in to Twitch first'],
  ['Не выполнен вход в Twitch', 'Not signed in to Twitch'],
  ['Награда не найдена', 'Reward not found'],
  ['код {c}: {m} ({r})', 'code {c}: {m} ({r})'],
  ['код {c}: {m}', 'code {c}: {m}'],
  ['код {c} ({r})', 'code {c} ({r})'],
  ['код {c}', 'code {c}'],

  // ---- озвучка, награды только в эфире, метки (1.7.0) ----
  ['{user} пишет: {text}', '{user} says: {text}'],
  ['В шаблоне озвучки должно быть {text} — текст зрителя', 'The voice template must contain {text} — the viewer’s text'],
  ['Неверный голос озвучки', 'Invalid voice'],
  ['Список запрещённых слов слишком длинный', 'The banned words list is too long'],
  ['Шаблон озвучки слишком длинный', 'The voice template is too long'],
  ['Бот не вошёл в Twitch', 'The bot isn’t signed in to Twitch'],
  ['Метку можно поставить только во время эфира (и если на Twitch включено сохранение трансляций)', 'A marker can only be added while live (and if past broadcasts are stored on Twitch)'],
  ['Нет разрешения ставить метки: «Настройки» → «Войти заново»', 'No permission to add markers: “Settings” → “Sign in again”'],
  ['Награды бота сняты с паузы ({n})', 'Bot rewards unpaused ({n})'],
  ['Эфир начался — награды бота снова доступны ({n})', 'Stream started — bot rewards are available again ({n})'],
  ['Эфира нет — награды бота на паузе в Twitch ({n})', 'Offline — bot rewards are paused on Twitch ({n})'],
  ['Нечего озвучивать', 'Nothing to read out'],
  ['Проверка озвучки', 'Voice test'],
  ['Это проверка озвучки текста зрителя', 'This is a test of reading viewer text aloud'],
  ['Зритель не написал текст для озвучки, а медиафайл для награды не выбран', 'The viewer wrote no text to read out, and no media file is set for the reward'],
  ['«{t}»: {m} — только озвучка', '“{t}”: {m} — voice only'],
  ['файл недоступен', 'file unavailable'],
  ['«{t}»: не удалось включить ввод текста в Twitch: {m}', '“{t}”: couldn’t turn on text input on Twitch: {m}'],
  ['Не удалось озвучить текст: {m}', 'Couldn’t read the text aloud: {m}'],
  ['Озвучка работает только в Windows', 'Voice reading works only on Windows'],

  ['Шаутаут {n}: {m}', 'Shoutout {n}: {m}'],
  ['Шаутаут: {n}', 'Shoutout: {n}'],
  ['Неизвестный канал', 'Unknown channel'],
  ['Нет разрешения на шаутаут: «Настройки» → «Войти заново»', 'No permission to send shoutouts: “Settings” → “Sign in again”'],
  ['Twitch разрешает шаутаут не чаще раза в 2 минуты и одному каналу — раз в час. Попробуйте позже.', 'Twitch allows a shoutout once every 2 minutes, and once an hour per channel. Try again later.'],
  ['Шаутаут работает только во время эфира', 'Shoutouts work only while live'],

  ['{user} says: {text}', '{user} says: {text}'],
  ['Озвучка выключена, а медиафайл для награды не выбран', 'Voice reading is off, and no media file is set for the reward'],
  ['🗣 Скажи голосом', '🗣 Say it aloud'],
  ['Напишите текст — бот прочитает его вслух. Голос можно выбрать: [Павел] или [Ирина] в начале. Без мата, ссылок и оскорблений.', 'Write a message — the bot will read it aloud. Pick a voice with [Pavel] or [Irina] at the start. No swearing, links or insults.'],

  ['Голоса Piper не установлены: {m}', 'Piper voices were not installed: {m}'],
  ['Голоса Piper установлены: выберите голос Piper в «Настройках» → «Озвучка текста зрителя»', 'Piper voices installed: choose a Piper voice in “Settings” → “Reading viewer text aloud”'],
  ['Голоса Piper установлены: выберите голос Piper в разделе «Озвучка»', 'Piper voices installed: choose a Piper voice in the “Voice” section'],
  ['Дмитрий', 'Dmitri'],
  ['Денис', 'Denis'],
  ['Скачиваю программу Piper…', 'Downloading Piper…'],
  ['Распаковываю Piper…', 'Unpacking Piper…'],
  ['Скачиваю голос «{n}»…', 'Downloading voice “{n}”…'],
  ['Голоса Piper работают только в Windows', 'Piper voices work only on Windows'],
  ['Файл Piper не совпадает с ожидаемым — установка отменена', 'The Piper file doesn’t match the expected one — installation cancelled'],
  ['В архиве Piper нет piper.exe', 'piper.exe is missing from the Piper archive'],
  ['Настройки голоса «{n}» не совпадают с ожидаемыми — установка отменена', 'Settings of voice “{n}” don’t match the expected ones — installation cancelled'],
  ['Файл голоса «{n}» не совпадает с ожидаемым — установка отменена', 'The file of voice “{n}” doesn’t match the expected one — installation cancelled'],
  ['Идёт установка — подождите', 'Installation in progress — please wait'],

  ['Сайт с голосами (Hugging Face) недоступен — возможно, его блокирует провайдер. Включите VPN и нажмите «Скачать» ещё раз или скачайте файлы вручную (ссылки ниже).', 'The voice site (Hugging Face) is unreachable — your provider may be blocking it. Turn on a VPN and click “Download” again, or download the files manually (links below).'],

  // ---- статистика (1.5.0) ----
  ['{m}. Проверьте пароль в «Статистика» → «Подключение к OBS».', '{m}. Check the password in “Stats” → “Connecting to OBS”.'],
  ['{m}. Проверьте пароль в «OBS / Streamlabs» → «Подключение к OBS».', '{m}. Check the password in “OBS / Streamlabs” → “Connecting to OBS”.'],
  ['{m}. Проверьте токен в «OBS / Streamlabs» → «Подключение к Streamlabs».', '{m}. Check the token in “OBS / Streamlabs” → “Connecting to Streamlabs”.'],
  ['Не удалось расшифровать пароль OBS WebSocket (например, база перенесена с другого компьютера) — введите его заново в «Статистика» → «Подключение к OBS».', 'Couldn’t decrypt the OBS WebSocket password (for example, the database was moved from another computer) — enter it again in “Stats” → “Connecting to OBS”.'],
  ['Не удалось расшифровать пароль OBS WebSocket (например, база перенесена с другого компьютера) — введите его заново в «OBS / Streamlabs» → «Подключение к OBS».', 'Couldn’t decrypt the OBS WebSocket password (for example, the database was moved from another computer) — enter it again in “OBS / Streamlabs” → “Connecting to OBS”.'],
  ['Не удалось расшифровать токен Streamlabs (например, база перенесена с другого компьютера) — введите его заново в «OBS / Streamlabs» → «Подключение к Streamlabs».', 'Couldn’t decrypt the Streamlabs token (for example, the database was moved from another computer) — enter it again in “OBS / Streamlabs” → “Connecting to Streamlabs”.'],
  ['Токен Streamlabs выглядит неверно', 'The Streamlabs token looks invalid'],
  ['Токен Streamlabs сохранён.', 'Streamlabs token saved.'],
  ['Токен Streamlabs удалён — бот будет подключаться по локальному каналу.', 'Streamlabs token removed — the bot will connect over the local pipe.'],
  ['Streamlabs не принял токен удалённого управления', 'Streamlabs rejected the remote control token'],
  ['Связь со Streamlabs потеряна', 'Connection to Streamlabs lost'],
  ['Streamlabs Desktop не запущен или удалённое управление недоступно', 'Streamlabs Desktop isn’t running or Remote Control is unavailable'],
  ['Нет связи со Streamlabs', 'No connection to Streamlabs'],
  ['нет связи со Streamlabs', 'no connection to Streamlabs'],
  ['Streamlabs не ответил', 'Streamlabs didn’t respond'],
  ['Неподдерживаемый запрос Streamlabs: {q}', 'Unsupported Streamlabs request: {q}'],
  ['сцена «{s}» не найдена', 'scene “{s}” not found'],
  ['источник «{s}» не найден в сцене «{sc}»', 'source “{s}” not found in scene “{sc}”'],
  ['элемент сцены #{n} не найден', 'scene item #{n} not found'],
  ['источник «{s}» не найден', 'source “{s}” not found'],
  ['источник звука «{s}» не найден', 'audio source “{s}” not found'],
  ['фильтр «{s}» не найден', 'filter “{s}” not found'],
  ['Пароль OBS WebSocket выглядит неверно', 'The OBS WebSocket password looks wrong'],
  ['Неизвестный показатель overlay статистики', 'Unknown stats overlay field'],
  ['Неверное расположение overlay статистики', 'Invalid stats overlay layout'],
  ['Неверный стиль overlay статистики', 'Invalid stats overlay style'],
  ['В OBS выключен сервер WebSocket', 'The WebSocket server is turned off in OBS'],
  ['OBS требует пароль WebSocket, а он не найден', 'OBS requires a WebSocket password, but none was found'],
  ['OBS не принял пароль WebSocket', 'OBS rejected the WebSocket password'],
  ['Связь с OBS потеряна', 'Lost connection to OBS'],
  ['OBS не запущен или сервер WebSocket недоступен', 'OBS isn’t running or its WebSocket server is unavailable'],
  ['Нет связи с OBS', 'No connection to OBS'],
  ['OBS не ответил', 'OBS did not respond'],
  ['Пароль OBS WebSocket сохранён.', 'OBS WebSocket password saved.'],
  ['Пароль OBS WebSocket удалён — бот возьмёт его из настроек OBS.', 'OBS WebSocket password removed — the bot will take it from the OBS settings.'],

  // ---- app.ts ----
  ['После перезапуска отменено незавершённых оповещений: {n} (старые награды не воспроизводятся)', 'Unfinished alerts cancelled after restart: {n} (old rewards are not played)'],
  ['«{t}»: онлайн-медиа не загрузилось в {app} ({m}) — сыграл запасной звук', '“{t}”: online media failed to load in {app} ({m}) — the fallback sound played'],
  ['{reason} Браузер панели тоже не может его прочитать — перекодируйте файл бесплатной программой HandBrake в MP4 (H.264 + AAC) и загрузите заново.', '{reason} The panel browser can’t read it either — convert the file with the free HandBrake app to MP4 (H.264 + AAC) and upload it again.'],
  ['Браузер не может воспроизвести файл: {m}', 'The browser can’t play the file: {m}'],
  ['браузер читает из файла только звук, картинку — нет (видеокодек не поддерживается)', 'the browser reads only the sound from the file, not the picture (video codec not supported)'],
  ['неизвестная длительность', 'unknown duration'],
  ['превышено время проверки', 'check timed out'],
  ['Требуется повторный вход в Twitch: события наград не принимаются', 'Sign in to Twitch again: reward events are not being received'],
  ['Выполнен выход из Twitch', 'Signed out of Twitch'],
  ['доступ приложения отозван в настройках Twitch', 'app access was revoked in Twitch settings'],
  ['пользователь удалён или заблокирован', 'the user was deleted or banned'],
  ['версия подписки больше не поддерживается Twitch', 'this subscription version is no longer supported by Twitch'],
  ['Twitch отменил подписку на награды: {r}. Переподключаюсь.', 'Twitch revoked the reward subscription: {r}. Reconnecting.'],
  ['Соединение с Twitch EventSub потеряно, переподключаюсь…', 'Connection to Twitch EventSub lost, reconnecting…'],
  ['Соединение с Twitch EventSub восстановлено', 'Connection to Twitch EventSub restored'],
  ['Подключено к Twitch EventSub', 'Connected to Twitch EventSub'],
  ['Подписка на события невозможна: {e}', 'Can’t subscribe to events: {e}'],
  ['Бот запущен (версия {v})', 'Bot started (version {v})'],
  ['Twitch: баллы канала доступны только компаньонам и партнёрам', 'Twitch: channel points are only available to Affiliates and Partners'],
  ['Нет права управлять наградами. Включите его в настройках и войдите в Twitch заново.', 'No permission to manage rewards. Turn it on in Settings and sign in to Twitch again.'],
  ['Создана копия награды «{a}» → «{b}» (на паузе)', 'Copy of reward “{a}” created → “{b}” (paused)'],
  ['Название награды: от 1 до 45 символов', 'Reward title: 1 to 45 characters'],
  ['Стоимость должна быть целым числом от 1', 'Cost must be a whole number, at least 1'],
  ['Создана награда «{t}» ({c} баллов)', 'Reward “{t}” created ({c} points)'],
  ['Эту награду создало другое приложение (например, Sound Alerts) — Twitch запрещает её изменять. Измените её на сайте Twitch или в Sound Alerts.', 'This reward was created by another app (for example, Sound Alerts) — Twitch doesn’t allow changing it. Change it on the Twitch website or in Sound Alerts.'],
  ['Название: от 1 до 45 символов', 'Title: 1 to 45 characters'],
  ['Резервная копия сцен {app} ({n} файлов): {dir}', '{app} scene backup ({n} files): {dir}'],
  ['Отменено: бот остановлен', 'Cancelled: the bot was stopped'],
  ['Отменено: приложение было перезапущено', 'Cancelled: the app was restarted'],

  // ---- autostart.ts, main.ts ----
  ['Лаунчер TwitchAlertBot.exe не найден. Запустите установку (install.cmd).', 'Launcher TwitchAlertBot.exe not found. Run the installer (install.cmd).'],
  ['Не удалось включить автозапуск', 'Couldn’t turn on autostart'],
  ['Порт {p} занят другой программой. Измените порт в настройках (или переменной TAB_PORT).', 'Port {p} is used by another program. Change the port in Settings (or the TAB_PORT variable).'],

  // ---- config.ts ----
  ['Значение «{k}» должно быть числом от {a} до {b}', 'Value “{k}” must be a number from {a} to {b}'],
  ['Неизвестная настройка: {k}', 'Unknown setting: {k}'],
  ['Неверный режим работы', 'Invalid mode'],
  ['Неверное положение overlay', 'Invalid overlay position'],
  ['Client ID выглядит неверно: ожидается 30 латинских букв и цифр из dev.twitch.tv/console', 'The Client ID looks wrong: expected 30 Latin letters and digits from dev.twitch.tv/console'],
  ['Ключ API выглядит неверно: ожидаются латинские буквы и цифры без пробелов. Скопируйте его ещё раз.', 'The API key looks wrong: expected Latin letters and digits without spaces. Copy it again.'],
  ['Неверный уровень фильтра контента', 'Invalid content filter level'],
  ['Шаблон подписи слишком длинный', 'Caption template is too long'],
  ['Неверная программа для стрима: выберите OBS Studio или Streamlabs Desktop', 'Invalid streaming app: choose OBS Studio or Streamlabs Desktop'],
  ['Слишком длинный путь', 'Path is too long'],
  ['Неверный язык: выберите русский или английский', 'Invalid language: choose Russian or English'],
  ['Не удалось расшифровать ключ {k} (например, база перенесена с другого компьютера) — вставьте его заново в «Настройки» → «Поиск медиа».', 'Couldn’t decrypt the {k} key (for example, the database was moved from another computer) — paste it again in “Settings” → “Media search”.'],
  ['Не удалось расшифровать ключ {k} (например, база перенесена с другого компьютера) — вставьте его заново в «Настройки» → «Ключи сервисов».', 'Couldn’t decrypt the {k} key (for example, the database was moved from another computer) — paste it again in “Settings” → “Service keys”.'],

  // ---- db.ts ----

  // ---- find.ts ----
  ['CC0 (без ограничений)', 'CC0 (no restrictions)'],
  ['CC BY-NC (только некоммерческое, указать автора)', 'CC BY-NC (non-commercial only, credit the author)'],
  ['CC BY (указать автора)', 'CC BY (credit the author)'],
  ['лицензия не указана', 'license not specified'],
  ['автор неизвестен', 'unknown author'],
  ['«{n}» — {u}, Freesound, {l}', '“{n}” by {u}, Freesound, {l}'],
  ['Сначала вставьте ключ Klipy: «Настройки» → «Поиск медиа».', 'Paste your Klipy key first: “Settings” → “Media search”.'],
  ['Сначала вставьте ключ Klipy: «Настройки» → «Ключи сервисов».', 'Paste your Klipy key first: “Settings” → “Service keys”.'],
  ['Нет связи с Klipy. Проверьте интернет и попробуйте ещё раз.', 'Can’t reach Klipy. Check your internet connection and try again.'],
  ['Klipy не принял ключ. Проверьте ключ в «Настройки» → «Поиск медиа».', 'Klipy rejected the key. Check the key in “Settings” → “Media search”.'],
  ['Klipy не принял ключ. Проверьте ключ в «Настройки» → «Ключи сервисов».', 'Klipy rejected the key. Check the key in “Settings” → “Service keys”.'],
  ['Превышен лимит запросов Klipy (тестовый ключ — 100 в час). Подождите немного или запросите production-доступ в Partner Panel Klipy.', 'Klipy request limit exceeded (test key: 100 per hour). Wait a bit or request production access in the Klipy Partner Panel.'],
  ['Сервис Klipy временно недоступен (ошибка {s}). Попробуйте позже.', 'Klipy is temporarily unavailable (error {s}). Try again later.'],
  ['Klipy вернул непонятный ответ', 'Klipy returned an unexpected response'],
  ['Неизвестный раздел Klipy', 'Unknown Klipy section'],
  ['Этот мем больше недоступен в Klipy (удалён или скрыт)', 'This meme is no longer available on Klipy (deleted or hidden)'],
  ['Неверный идентификатор мема', 'Invalid meme ID'],
  ['Добавлен онлайн-мем Klipy «{n}» (файл не скачивается, показывается с сервера Klipy)', 'Added online Klipy meme “{n}” (not downloaded, shown from the Klipy server)'],
  ['Неверная ссылка на онлайн-медиа', 'Invalid online media link'],
  ['«{t}»: Klipy недоступен ({w}) — сыграл запасной звук', '“{t}”: Klipy is unavailable ({w}) — the fallback sound played'],
  ['онлайн-медиа недоступно: {w}. Назначьте награде «Звук (основной файл)» — он сыграет при сбое Klipy.', 'online media unavailable: {w}. Set “Sound (main file)” for the reward — it plays if Klipy fails.'],
  ['Сначала вставьте ключ Freesound: «Настройки» → «Поиск медиа».', 'Paste your Freesound key first: “Settings” → “Media search”.'],
  ['Сначала вставьте ключ Freesound: «Настройки» → «Ключи сервисов».', 'Paste your Freesound key first: “Settings” → “Service keys”.'],
  ['Нет связи с Freesound. Проверьте интернет и попробуйте ещё раз.', 'Can’t reach Freesound. Check your internet connection and try again.'],
  ['Freesound не принял ключ. Проверьте ключ в «Настройки» → «Поиск медиа».', 'Freesound rejected the key. Check the key in “Settings” → “Media search”.'],
  ['Freesound не принял ключ. Проверьте ключ в «Настройки» → «Ключи сервисов».', 'Freesound rejected the key. Check the key in “Settings” → “Service keys”.'],
  ['Звук не найден на Freesound', 'Sound not found on Freesound'],
  ['Превышен лимит запросов Freesound (60 в минуту, 2000 в день). Подождите немного.', 'Freesound request limit exceeded (60 per minute, 2000 per day). Wait a bit.'],
  ['Сервис Freesound временно недоступен (ошибка {s}). Попробуйте позже.', 'Freesound is temporarily unavailable (error {s}). Try again later.'],
  ['Freesound вернул непонятный ответ', 'Freesound returned an unexpected response'],
  ['Введите, что искать (например: «applause», «fail», «laugh»)', 'Type what to search for (for example: “applause”, “fail”, “laugh”)'],
  ['Неверный идентификатор звука', 'Invalid sound ID'],
  ['У этого звука нет файла для скачивания', 'This sound has no file to download'],
  ['Добавлен звук Freesound «{n}» ({l}) — лицензия запрещает коммерческое использование', 'Added Freesound sound “{n}” ({l}) — the license forbids commercial use'],
  ['Добавлен звук Freesound «{n}» ({l})', 'Added Freesound sound “{n}” ({l})'],
  ['Правила {name} запрещают сохранять их файлы.', '{name} rules don’t allow saving their files.'],
  ['Найдите этот мем во вкладке «Klipy» — он будет показываться онлайн.', 'Find this meme in the “Klipy” tab — it will be shown online.'],
  ['Добавлен файл по ссылке «{n}» ({h})', 'Added file from link “{n}” ({h})'],

  // ---- media.ts, media-codecs.ts ----
  ['В файле {parts} — {verdict}. Нажмите «Перекодировать» (раздел «Медиа») или сохраните файл как MP4 (H.264 + AAC).', 'This file has {parts} — {verdict}. Click “Convert” (Media section) or save the file as MP4 (H.264 + AAC).'],
  ['В файле {parts} — {verdict}. Нажмите «Перекодировать» (раздел «Медиатека») или сохраните файл как MP4 (H.264 + AAC).', 'This file has {parts} — {verdict}. Click “Convert” (Media library section) or save the file as MP4 (H.264 + AAC).'],
  ['В файле {parts} — {verdict}.', 'This file has {parts} — {verdict}.'],
  ['видео в кодеке {v} и звук в формате {a}', 'video in {v} and audio in {a}'],
  ['видео в кодеке {v}', 'video in {v}'],
  ['звук в формате {a}', 'audio in {a}'],
  ['может не воспроизводиться в OBS и Streamlabs', 'it may not play in OBS and Streamlabs'],
  ['не воспроизводится в OBS и Streamlabs', 'it won’t play in OBS and Streamlabs'],
  ['не воспроизводится со звуком в OBS и Streamlabs', 'it won’t play with sound in OBS and Streamlabs'],
  ['Не найден индекс MP4 (moov) — файл может быть повреждён или не дозаписан.', 'MP4 index (moov) not found — the file may be damaged or incomplete.'],
  ['Не удалось определить видеокодек WebM.', 'Couldn’t detect the WebM video codec.'],
  ['Файл пустой', 'The file is empty'],
  ['Файл больше {n} МБ', 'The file is larger than {n} MB'],
  ['Формат .{e} не поддерживается. Допустимы: MP3, WAV, OGG, M4A, WebM, MP4, GIF, PNG, JPG, WebP', 'The .{e} format isn’t supported. Allowed: MP3, WAV, OGG, M4A, WebM, MP4, GIF, PNG, JPG, WebP'],
  ['Содержимое файла не распознано: файл повреждён или это не медиафайл', 'File content not recognized: the file is damaged or isn’t a media file'],
  ['Содержимое файла не распознано: это не аудио, видео или картинка поддерживаемого формата', 'File content not recognized: it isn’t audio, video or an image in a supported format'],
  ['Файл не найден', 'File not found'],
  ['Файл используется наградами: {l}', 'The file is used by rewards: {l}'],
  ['Файл отсутствует на диске', 'The file is missing from the disk'],
  ['Файл повреждён: формат не распознан', 'The file is damaged: format not recognized'],

  // ---- queue.ts ----
  ['Очередь переполнена (максимум {n})', 'The queue is full (maximum {n})'],
  ['Пропущено вручную', 'Skipped manually'],
  ['Очередь очищена', 'Queue cleared'],
  ['Удалено из очереди', 'Removed from the queue'],
  ['ошибка воспроизведения', 'playback error'],
  ['Ошибка воспроизведения: {e}', 'Playback error: {e}'],
  ['Overlay отключился во время воспроизведения', 'The overlay disconnected during playback'],
  ['Устарело: ждало дольше {n} с', 'Expired: waited longer than {n} s'],
  ['Завершено по таймауту', 'Finished by timeout'],
  ['Не удалось отправить в overlay', 'Couldn’t send to the overlay'],

  // ---- ошибки overlay (overlay.js присылает их по-русски) ----
  ['неизвестная ошибка воспроизведения', 'unknown playback error'],
  ['воспроизведение прервано', 'playback aborted'],
  ['ошибка сети при загрузке файла', 'network error while loading the file'],
  ['не удалось декодировать файл (повреждён или неподдерживаемый кодек)', 'couldn’t decode the file (damaged or unsupported codec)'],
  ['кодек или формат файла не поддерживается программой для стрима (MEDIA_ERR_SRC_NOT_SUPPORTED)', 'the codec or file format isn’t supported by the streaming app (MEDIA_ERR_SRC_NOT_SUPPORTED)'],
  ['код ошибки {c}', 'error code {c}'],
  ['не удалось загрузить изображение (файл повреждён?)', 'couldn’t load the image (is the file damaged?)'],
  ['браузер запретил автозапуск звука (в OBS и Streamlabs этого не происходит)', 'the browser blocked sound autoplay (this doesn’t happen in OBS and Streamlabs)'],
  ['не удалось начать воспроизведение: {e}', 'couldn’t start playback: {e}'],
  ['файл не начал воспроизводиться за 10 секунд', 'the file didn’t start playing within 10 seconds'],

  // ---- router.ts ----
  ['Файл «{n}» не воспроизводится: {m}', 'File “{n}” doesn’t play: {m}'],
  ['Файл «{n}» отсутствует на диске', 'File “{n}” is missing from the disk'],
  ['Новая награда «{t}» добавлена в список. Настройте её в разделе «Награды».', 'New reward “{t}” added to the list. Set it up in the “Rewards” section.'],
  ['Погашение устарело (старше {n} с) — не воспроизводится', 'Redemption expired (older than {n} s) — not played'],
  ['Не воспроизведено (устарело): «{t}» от {u}', 'Not played (expired): “{t}” from {u}'],
  ['Награда выключена в боте', 'The reward is turned off in the bot'],
  ['«{t}» от {u} — награда выключена в боте', '“{t}” from {u} — the reward is turned off in the bot'],
  ['Режим наблюдения: без воспроизведения', 'Observe mode: not played'],
  ['«{t}» от {u} (режим наблюдения)', '“{t}” from {u} (observe mode)'],
  ['Антиспам: {u} активировал(а) награду менее {n} с назад', 'Anti-spam: {u} redeemed this reward less than {n} s ago'],
  ['«{t}» от {u} пропущено (антиспам)', '“{t}” from {u} skipped (anti-spam)'],
  ['«{t}» от {u} (восстановлено после разрыва)', '“{t}” from {u} (recovered after a disconnect)'],
  ['«{t}» от {u}: {r}', '“{t}” from {u}: {r}'],
  ['«{t}» от {u}', '“{t}” from {u}'],
  ['«{t}»: {e} — воспроизводится только звук', '“{t}”: {e} — playing sound only'],
  ['«{t}»: {e}', '“{t}”: {e}'],
  ['Тест: «{t}»', 'Test: “{t}”'],
  ['Встроенный тест', 'Built-in test'],
  ['Тест: оверлей работает!', 'Test: the overlay works!'],
  ['Встроенный тест оповещения', 'Built-in alert test'],
  ['Файл: {n}', 'File: {n}'],
  ['Для награды не выбран медиафайл', 'No media file selected for the reward'],
  ['Основной файл удалён(о) из медиатеки', 'The main file was removed from the media library'],
  ['Видео удалён(о) из медиатеки', 'The video was removed from the media library'],
  ['Дополнительный звук удалён(о) из медиатеки', 'The extra sound was removed from the media library'],
  ['Нет подходящего файла для выбранного режима', 'No suitable file for the selected mode'],
  ['Не воспроизводится в программе для стрима: {m}. Нажмите «Перекодировать» у файла в разделе «Медиа».', 'Doesn’t play in the streaming app: {m}. Click “Convert” on the file in the “Media” section.'],
  ['Не воспроизводится в программе для стрима: {m}. Нажмите «Перекодировать» у файла в разделе «Медиатека».', 'Doesn’t play in the streaming app: {m}. Click “Convert” on the file in the “Media library” section.'],
  ['Не воспроизводится в программе для стрима: {m}.', 'Doesn’t play in the streaming app: {m}.'],
  ['«{n}» не воспроизводится в программе для стрима. Нажмите «Перекодировать» у файла в разделе «Медиа».', '“{n}” doesn’t play in the streaming app. Click “Convert” on the file in the “Media” section.'],
  ['«{n}» не воспроизводится в программе для стрима. Нажмите «Перекодировать» у файла в разделе «Медиатека».', '“{n}” doesn’t play in the streaming app. Click “Convert” on the file in the “Media library” section.'],
  ['Баллы за «{t}» возвращены зрителю', 'Points for “{t}” were refunded to the viewer'],
  ['Связь с Twitch EventSub отсутствовала с {a} по {b} ({s} с).', 'There was no connection to Twitch EventSub from {a} to {b} ({s} s).'],
  ['Найдено и обработано пропущенных погашений: {n}.', 'Missed redemptions found and processed: {n}.'],
  ['Погашения наград других приложений за это время восстановить невозможно (ограничение Twitch): {l}.', 'Redemptions of other apps’ rewards during this time can’t be recovered (Twitch limitation): {l}.'],

  // ---- stream-app.ts ----
  ['Папка сцен {app} не найдена: {p}. Проверьте «Папку настроек» в разделе «Настройки».', '{app} scenes folder not found: {p}. Check the “Settings folder” in the “Settings” section.'],
  ['В папке {p} нет файлов сцен {app}', 'No {app} scene files in the folder {p}'],

  // ---- update.ts ----
  ['неверный формат списка изменений', 'invalid changelog format'],
  ['Скачивание новой версии…', 'Downloading the new version…'],
  ['Проверка архива…', 'Checking the archive…'],
  ['Установка файлов…', 'Installing files…'],
  ['Установка зависимостей…', 'Installing dependencies…'],
  ['Обновление лаунчера…', 'Updating the launcher…'],
  ['Перезапуск бота…', 'Restarting the bot…'],
  ['Эта копия бота — рабочая папка разработчика (git). Обновляйте её через git, автоматическая установка отключена.', 'This copy of the bot is a developer working folder (git). Update it with git; automatic installation is turned off.'],
  ['Автоматическое обновление работает только в Windows.', 'Automatic updates only work on Windows.'],
  ['Нет связи с GitHub — проверьте интернет', 'Can’t reach GitHub — check your internet connection'],
  ['GitHub ответил ошибкой {s}', 'GitHub responded with error {s}'],
  ['Не удалось прочитать список изменений', 'Couldn’t read the changelog'],
  ['Список изменений пуст', 'The changelog is empty'],
  ['Обновление уже устанавливается', 'The update is already being installed'],
  ['Новой версии нет — установлена последняя', 'No new version — you have the latest'],
  ['Новой версии нет', 'No new version'],
  ['Не удалось скачать обновление: {e}', 'Couldn’t download the update: {e}'],
  ['Не удалось скачать обновление', 'Couldn’t download the update'],
  ['Архив обновления повреждён', 'The update archive is damaged'],
  ['В архиве обновления нет корректного package.json', 'The update archive has no valid package.json'],
  ['Архив обновления не похож на Twitch Alert Bot', 'The update archive doesn’t look like Twitch Alert Bot'],
  ['В архиве версия {a}, а ожидалась {b}. Попробуйте позже.', 'The archive has version {a}, but {b} was expected. Try again later.'],
  ['В архиве обновления нет файла {f}', 'The update archive has no file {f}'],
  ['Недопустимый путь в архиве', 'Invalid path in the archive'],
  ['Не удалось установить зависимости ({l}). Запустите install.cmd вручную.', 'Couldn’t install dependencies ({l}). Run install.cmd manually.'],
  ['Не установлены зависимости: {l}. Запустите install.cmd вручную.', 'Dependencies not installed: {l}. Run install.cmd manually.'],
  ['Лаунчер не обновлён ({e}). Он продолжит работать; при желании запустите install.cmd.', 'The launcher wasn’t updated ({e}). It keeps working; run install.cmd if you like.'],
  ['Обновление до {v} не установлено: {e} Прежняя версия восстановлена.', 'Update to {v} wasn’t installed: {e} The previous version was restored.'],
  ['Обновление до {v} не установлено: {e}', 'Update to {v} wasn’t installed: {e}'],
  ['Установлена версия {v} (была {f}). Резервная копия прежних файлов: {d}', 'Version {v} installed (was {f}). Backup of the previous files: {d}'],
  ['файл не создан', 'file not created'],
  ['Обновление не подписано автором — установка отменена ради безопасности.', 'The update isn’t signed by the author — installation cancelled for safety.'],
  ['Подпись обновления повреждена — установка отменена.', 'The update signature is damaged — installation cancelled.'],
  ['Подпись обновления не прошла проверку — архив мог быть подменён. Установка отменена.', 'The update signature check failed — the archive may have been tampered with. Installation cancelled.'],
  ['В архиве обновления лишний файл {f}, которого нет в подписи, — установка отменена.', 'The update archive has an extra file {f} that isn’t in the signature — installation cancelled.'],
  ['Файл {f} в архиве обновления не совпадает с подписанным — установка отменена.', 'File {f} in the update archive doesn’t match the signed one — installation cancelled.'],
  ['В архиве обновления не хватает файла {f} из подписи — установка отменена.', 'The update archive is missing the signed file {f} — installation cancelled.'],
  ['Подпись выдана для версии {a}, а в архиве {b} — установка отменена.', 'The signature is for version {a}, but the archive has {b} — installation cancelled.'],

  // ---- net/safe-download.ts ----
  ['Ссылка слишком длинная', 'The link is too long'],
  ['Это не похоже на ссылку. Скопируйте адрес целиком, начиная с https://', 'This doesn’t look like a link. Copy the whole address starting with https://'],
  ['Поддерживаются только ссылки https://', 'Only https:// links are supported'],
  ['Ссылки с логином и паролем не поддерживаются', 'Links with a login and password aren’t supported'],
  ['Ссылки с нестандартным портом не поддерживаются', 'Links with a non-standard port aren’t supported'],
  ['Скачивание с этого компьютера и из локальной сети запрещено', 'Downloading from this computer and the local network isn’t allowed'],
  ['Адрес сайта указан неверно', 'The site address is wrong'],
  ['Скачивание с сайта {h} здесь не разрешено', 'Downloading from {h} isn’t allowed here'],
  ['Адрес не найден', 'Address not found'],
  ['Ссылка ведёт на этот компьютер или в локальную сеть — скачивание запрещено', 'The link points to this computer or the local network — downloading isn’t allowed'],
  ['Сайт отвечает слишком долго — попробуйте позже', 'The site is taking too long to respond — try again later'],
  ['Не удалось подключиться к сайту. Проверьте интернет и ссылку.', 'Couldn’t connect to the site. Check your internet connection and the link.'],
  ['Сайт вернул перенаправление без адреса', 'The site returned a redirect without an address'],
  ['Слишком много перенаправлений', 'Too many redirects'],
  ['файл не найден (404)', 'file not found (404)'],
  ['доступ к файлу закрыт', 'access to the file is denied'],
  ['ошибка {s}', 'error {s}'],
  ['Сайт не отдал файл: {t}', 'The site didn’t return the file: {t}'],
  ['Файл слишком большой ({a}, максимум {b})', 'The file is too large ({a}, maximum {b})'],
  ['Файл слишком большой (максимум {b})', 'The file is too large (maximum {b})'],
  ['{n} МБ', '{n} MB'],
  ['Скачивание заняло слишком много времени', 'The download took too long'],
  ['Связь оборвалась во время скачивания', 'The connection dropped during the download'],

  // ---- net/zip.ts ----
  ['Архив повреждён: не найден каталог ZIP', 'The archive is damaged: ZIP directory not found'],
  ['В архиве слишком много файлов', 'The archive has too many files'],
  ['Архив повреждён: неверный каталог', 'The archive is damaged: invalid directory'],
  ['Зашифрованные архивы не поддерживаются', 'Encrypted archives aren’t supported'],
  ['Недопустимый путь в архиве: {p}', 'Invalid path in the archive: {p}'],
  ['Архив слишком большой после распаковки', 'The archive is too large after unpacking'],
  ['Архив повреждён: неверный заголовок файла', 'The archive is damaged: invalid file header'],
  ['Архив повреждён: файл обрезан', 'The archive is damaged: a file is truncated'],
  ['Архив повреждён: не удалось распаковать {f}', 'The archive is damaged: couldn’t unpack {f}'],
  ['Неподдерживаемый метод сжатия в архиве ({m})', 'Unsupported compression method in the archive ({m})'],
  ['Архив повреждён: контрольная сумма не совпала ({f})', 'The archive is damaged: checksum mismatch ({f})'],

  // ---- server/http.ts ----
  ['Client ID сохранён. Теперь нажмите «Войти через Twitch».', 'Client ID saved. Now click “Sign in with Twitch”.'],
  ['Права изменены — войдите в Twitch заново, чтобы применить.', 'Permissions changed — sign in to Twitch again to apply them.'],
  ['Новый порт начнёт работать после перезапуска бота. Не забудьте изменить адрес в Browser Source (OBS или Streamlabs).', 'The new port starts working after the bot restarts. Don’t forget to change the address in the Browser Source (OBS or Streamlabs).'],
  ['Включён режим наблюдения: оповещения не воспроизводятся', 'Observe mode on: alerts are not played'],
  ['Включён активный режим: оповещения воспроизводятся', 'Active mode on: alerts are played'],
  ['Ключ {w} сохранён.', '{w} key saved.'],
  ['Ключ {w} удалён.', '{w} key deleted.'],
  ['Язык панели: русский', 'Panel language: Russian'],
  ['Язык панели: английский', 'Panel language: English'],
  ['Тестовая награда', 'Test reward'],
  ['Неверное значение {k}: допустимо от {a} до {b}', 'Invalid value {k}: allowed from {a} to {b}'],
  ['Неверный режим воспроизведения', 'Invalid playback mode'],
  ['Выбранный файл не найден', 'The selected file wasn’t found'],
  ['Дополнительный звук должен быть аудиофайлом', 'The extra sound must be an audio file'],
  ['В поле «Видео» выберите видео, GIF или картинку', 'In the “Video” field, choose a video, GIF or image'],
  ['Награда «{t}» включена в боте. Если Sound Alerts всё ещё обрабатывает её — оповещение прозвучит дважды. Уберите источник Sound Alerts из OBS (или Streamlabs).', 'Reward “{t}” turned on in the bot. If Sound Alerts still handles it, the alert will play twice. Remove the Sound Alerts source from OBS (or Streamlabs).'],
  ['Неверный статус', 'Invalid status'],
  ['Неверное имя файла', 'Invalid file name'],
  ['Добавлен файл «{n}» (предупреждение: {w})', 'Added file “{n}” (warning: {w})'],
  ['Добавлен файл «{n}»', 'Added file “{n}”'],
  ['Не удалось удалить', 'Couldn’t delete'],
  ['Удалён файл «{n}»', 'Deleted file “{n}”'],
  ['Неверный файл', 'Invalid file'],
  ['«{a}» перекодирован в WebM: исходный файл заменён, наград переключено: {n}', '“{a}” converted to WebM: original file replaced, rewards switched: {n}'],
  ['«{a}» перекодирован в WebM: исходный файл заменён', '“{a}” converted to WebM: original file replaced'],
  ['«{a}» перекодирован в WebM — новый файл «{b}»', '“{a}” converted to WebM — new file “{b}”'],
  ['Пустое имя', 'Empty name'],
  ['Онлайн-медиа не найдено', 'Online media not found'],
  ['Неизвестная папка', 'Unknown folder'],
  ['Доступ запрещён: неверный заголовок Host', 'Access denied: invalid Host header'],
  ['Нет такого метода API', 'No such API method'],
  ['Неверный JSON', 'Invalid JSON'],
  ['Метод не поддерживается', 'Method not supported'],
  ['Страница не найдена', 'Page not found'],
  ['Запрос отклонён (защита от подделки запросов)', 'Request rejected (request forgery protection)'],
  ['Запрос с чужого сайта отклонён', 'Request from another site rejected'],
  ['Слишком большой файл (максимум {n} МБ)', 'The file is too large (maximum {n} MB)'],
  ['Streamlabs Desktop не найден. Укажите путь к «Streamlabs OBS.exe» или «Streamlabs Desktop.exe» в «Настройки → Программа для стрима».', 'Streamlabs Desktop not found. Set the path to “Streamlabs OBS.exe” or “Streamlabs Desktop.exe” in “Settings → Streaming app”.'],
  ['Streamlabs Desktop не найден. Укажите путь к «Streamlabs OBS.exe» в «Настройки → Программа для стрима».', 'Streamlabs Desktop not found. Set the path to “Streamlabs OBS.exe” in “Settings → Streaming app”.'],
  ['Запускать можно только «Streamlabs OBS.exe» или «Streamlabs Desktop.exe» — проверьте путь в «Настройки → Программа для стрима».', 'Only “Streamlabs OBS.exe” or “Streamlabs Desktop.exe” can be started — check the path in “Settings → Streaming app”.'],
  ['OBS не найден по указанному пути. Проверьте путь в «Настройки → Программа для стрима».', 'OBS wasn’t found at the specified path. Check the path in “Settings → Streaming app”.'],
  ['Не удалось запустить {app}: {e}', 'Couldn’t start {app}: {e}'],
  ['Запускать можно только {exe} — проверьте путь в «Настройки → Программа для стрима».', 'Only {exe} can be started — check the path in “Settings → Streaming app”.'],
  ['Запускать программу для стрима можно только из Program Files или из вашей папки пользователя. Перенесите программу или запускайте её сами.', 'The streaming app can only be started from Program Files or your user folder. Move the app or start it yourself.'],

  // ---- twitch/auth.ts ----
  ['Подключено как {login}', 'Connected as {login}'],
  ['Укажите Client ID приложения Twitch в настройках', 'Enter the Twitch app Client ID in Settings'],
  ['Сохранённый вход повреждён — войдите в Twitch снова', 'The saved sign-in is damaged — sign in to Twitch again'],
  ['Client ID изменён — войдите в Twitch снова', 'The Client ID changed — sign in to Twitch again'],
  ['Недостаточно прав ({m}). Нажмите «Войти через Twitch» ещё раз.', 'Not enough permissions ({m}). Click “Sign in with Twitch” again.'],
  ['Нет связи с Twitch при обновлении токена: {e}', 'Can’t reach Twitch while refreshing the token: {e}'],
  ['Срок входа истёк или доступ отозван — войдите в Twitch снова', 'The sign-in expired or access was revoked — sign in to Twitch again'],
  ['Приложение Twitch создано с типом «Конфиденциальный» (Confidential) — из-за этого вход сбрасывается каждые 3–4 часа. Откройте dev.twitch.tv/console → Управление → переключите Тип клиента на «Общедоступный» (Public), сохраните и войдите снова.', 'Your Twitch app is set to “Confidential” — this causes sign-in to reset every 3–4 hours. Open dev.twitch.tv/console → Manage → switch Client Type to “Public”, save, and sign in again.'],
  ['Twitch вернул ошибку при обновлении токена: HTTP {s}', 'Twitch returned an error while refreshing the token: HTTP {s}'],
  ['Сначала укажите Client ID в настройках', 'Enter the Client ID in Settings first'],
  ['Проверьте Client ID.', 'Check the Client ID.'],
  ['Убедитесь, что тип клиента приложения — «Public» (Общедоступный).', 'Make sure the app client type is “Public”.'],
  ['Twitch отклонил запрос входа (HTTP {s}).', 'Twitch rejected the sign-in request (HTTP {s}).'],
  ['Подтвердите вход на сайте Twitch', 'Confirm the sign-in on the Twitch website'],
  ['Время на подтверждение входа истекло. Нажмите «Войти через Twitch» ещё раз.', 'Time to confirm the sign-in ran out. Click “Sign in with Twitch” again.'],
  ['Вход отклонён на сайте Twitch', 'Sign-in was declined on the Twitch website'],
  ['Код входа недействителен или истёк. Попробуйте ещё раз.', 'The sign-in code is invalid or expired. Try again.'],
  ['Вы вышли из Twitch', 'You signed out of Twitch'],

  // ---- twitch/eventsub.ts, helix.ts ----
  ['Ошибка соединения: {e}', 'Connection error: {e}'],
  ['Не удалось подписаться на события: {e}', 'Couldn’t subscribe to events: {e}'],
  ['обрыв сети', 'network dropped'],
  ['внутренняя ошибка сервера Twitch', 'Twitch server internal error'],
  ['клиент отправил лишние данные', 'the client sent unexpected data'],
  ['не отвечен ping', 'ping not answered'],
  ['не создана подписка вовремя', 'subscription not created in time'],
  ['истекло время на переподключение', 'reconnect time ran out'],
  ['сетевой таймаут', 'network timeout'],
  ['сетевая ошибка', 'network error'],
  ['неверный адрес переподключения', 'invalid reconnect address'],
  ['Нет связи с Twitch API: {e}', 'Can’t reach the Twitch API: {e}'],

  // ---- 1.9.0: проверка текста перед озвучкой ----
  ['Ждёт проверки текста', 'Text awaiting review'],
  ['«{r}» от {u}: текст ждёт проверки — «Озвучить» или «Отклонить» в доке или на главной', '“{r}” from {u}: text awaiting review — “Read” or “Reject” in the dock or on the Home page'],
  ['«{r}» от {u}: текст ждёт проверки — «Озвучить» или «Отклонить» в доке или на Пульте', '“{r}” from {u}: text awaiting review — “Read” or “Reject” in the dock or on the Control page'],
  ['Слишком много текстов ждут проверки (максимум {n})', 'Too many texts awaiting review (maximum {n})'],
  ['Этого текста уже нет в списке проверки', 'This text is no longer awaiting review'],
  ['Текст отклонён стримером', 'Text rejected by the streamer'],
  ['Без озвучки (решение стримера)', 'Without voice (streamer’s decision)'],
  ['Текст от {u} отклонён', 'Text from {u} rejected'],
  ['Текст от {u} одобрен — будет озвучен', 'Text from {u} approved — it will be read aloud'],
  ['«{r}» от {u} — без озвучки', '“{r}” from {u} — without voice'],
  ['Неверный режим проверки текста', 'Invalid text review mode'],
  ['Неверная палитра панели', 'Invalid panel palette'],
  ['Неизвестное действие', 'Unknown action'],

  // ---- 1.9.0: счётчики ----
  ['Счётчиков не больше {n}', 'No more than {n} counters'],
  ['Счётчик не найден', 'Counter not found'],
  ['Введите название счётчика', 'Enter a counter name'],
  ['Значение счётчика должно быть числом', 'The counter value must be a number'],
  ['Неверный стиль счётчиков', 'Invalid counter style'],

  // ---- 1.9.0: итоги в Telegram ----
  ['Сначала вставьте токен бота и выберите чат', 'Paste the bot token and choose a chat first'],
  ['Сначала вставьте токен бота', 'Paste the bot token first'],
  ['Итоги стрима не отправлены в Telegram: не указан токен бота или чат', 'Stream summary not sent to Telegram: no bot token or chat'],
  ['Итоги стрима отправлены в Telegram', 'Stream summary sent to Telegram'],
  ['Итоги стрима не отправлены в Telegram: {e}', 'Stream summary not sent to Telegram: {e}'],
  ['✅ Twitch Alert Bot подключён: итоги будут приходить сюда после каждого стрима.', '✅ Twitch Alert Bot is connected: the summary will arrive here after every stream.'],
  ['Не удалось расшифровать токен бота Telegram (например, база перенесена с другого компьютера) — вставьте его заново в «Статистика» → «Итоги в Telegram».', 'Couldn’t decrypt the Telegram bot token (e.g. the database was moved from another computer) — paste it again in “Stats” → “Stream summary in Telegram”.'],
  ['Не удалось расшифровать токен бота Telegram (например, база перенесена с другого компьютера) — вставьте его заново в «Стрим» → «Telegram».', 'Couldn’t decrypt the Telegram bot token (e.g. the database was moved from another computer) — paste it again in “Stream” → “Telegram”.'],
  ['Токен бота Telegram выглядит неверно: он похож на 123456789:AAH… — скопируйте его из сообщения @BotFather целиком', 'The Telegram bot token looks wrong: it looks like 123456789:AAH… — copy the whole token from the @BotFather message'],
  ['Чат Telegram: число (например, 123456789) или @имя_канала', 'Telegram chat: a number (e.g. 123456789) or @channel_name'],
  ['Токен бота Telegram сохранён.', 'Telegram bot token saved.'],
  ['Токен бота Telegram удалён.', 'Telegram bot token removed.'],
  ['Не указан токен бота Telegram', 'No Telegram bot token'],
  ['Не удалось подключиться к Telegram (api.telegram.org). Проверьте интернет; если Telegram недоступен у провайдера — включите VPN.', 'Couldn’t connect to Telegram (api.telegram.org). Check the internet; if your provider blocks Telegram, turn on a VPN.'],
  ['Telegram не принял токен бота — скопируйте его из @BotFather заново', 'Telegram rejected the bot token — copy it from @BotFather again'],
  ['Чат не найден. Напишите своему боту любое сообщение в Telegram и нажмите «Найти чат».', 'Chat not found. Send any message to your bot in Telegram and click “Find chat”.'],
  ['Бот не может писать в этот чат: откройте бота в Telegram и нажмите «Запустить», а для канала — добавьте бота в администраторы.', 'The bot can’t post to this chat: open the bot in Telegram and press “Start”; for a channel, make the bot an administrator.'],
  ['У этого бота Telegram уже настроена другая программа (webhook) — создайте у @BotFather отдельного бота для Twitch Alert Bot', 'Another program (webhook) already uses this Telegram bot — create a separate bot for Twitch Alert Bot at @BotFather'],
  ['Telegram просит подождать — попробуйте через минуту', 'Telegram asks to wait — try again in a minute'],
  ['Ошибка Telegram: код {c} ({d})', 'Telegram error: code {c} ({d})'],
  ['Ошибка Telegram: код {c}', 'Telegram error: code {c}'],
  ['и ещё {n}', 'and {n} more'],
  ['📺 Итоги стрима · {d} · {t}', '📺 Stream summary · {d} · {t}'],
  ['👁 Зрители: в среднем {a}, пик {p}', '👁 Viewers: average {a}, peak {p}'],
  ['👁 Зрители: пик {p}', '👁 Viewers: peak {p}'],
  ['❤ Новые фолловеры: +{n}', '❤ New followers: +{n}'],
  ['⭐ Подписки: +{n}', '⭐ Subs: +{n}'],
  [', продлений {n}', ', {n} resubs'],
  [', подарено {n}', ', {n} gifted'],
  ['💬 В чате было: {n}, впервые: {k}', '💬 In chat: {n}, first time: {k}'],
  ['🚀 Рейды: {l}', '🚀 Raids: {l}'],
  ['🎁 Награды за баллы: {n}', '🎁 Channel point rewards: {n}'],
  ['Чаще всего: {l}', 'Most redeemed: {l}'],
  ['Больше всех потратили баллов: {l}', 'Spent the most points: {l}'],
  ['📍 Метки в записи: {l}', '📍 Stream markers: {l}'],

  // ---- 1.9.0: резервная копия ----
  ['Резервная копия создана: {n} ({s} МБ, медиафайлов: {m})', 'Backup created: {n} ({s} MB, media files: {m})'],
  ['Перед восстановлением сохранена копия текущих данных: {n}', 'Current data saved before restoring: {n}'],
  ['Данные восстановлены из резервной копии от {d} (версия {v}, медиафайлов: {m}). Прежние данные сохранены в папке restore-previous.', 'Data restored from the backup of {d} (version {v}, media files: {m}). The previous data is kept in the restore-previous folder.'],
  ['Медиафайлов слишком много для одной копии (больше 3,9 ГБ). Удалите ненужные файлы в разделе «Медиа».', 'Too many media files for one backup (over 3.9 GB). Delete unneeded files in “Media”.'],
  ['Медиафайлов слишком много для одной копии (больше 3,9 ГБ). Удалите ненужные файлы в разделе «Медиатека».', 'Too many media files for one backup (over 3.9 GB). Delete unneeded files in “Media library”.'],
  ['Слишком много файлов для одной копии', 'Too many files for one backup'],
  ['Файл изменился во время копирования: {f}', 'A file changed while copying: {f}'],
  ['Файл повреждён или это не ZIP-архив', 'The file is damaged or not a ZIP archive'],
  ['Архив повреждён: {f}', 'The archive is damaged: {f}'],
  ['Архив обрезан: {f}', 'The archive is truncated: {f}'],
  ['Слишком большой сжатый файл в архиве: {f}', 'A compressed file in the archive is too large: {f}'],
  ['Неподдерживаемое сжатие в архиве: {f}', 'Unsupported compression in the archive: {f}'],
  ['Архив повреждён (контрольная сумма): {f}', 'The archive is damaged (checksum): {f}'],
  ['Это не резервная копия Twitch Alert Bot', 'This is not a Twitch Alert Bot backup'],
  ['Копия сделана более новой версией бота ({v}) — сначала обновите бота', 'The backup was made by a newer bot version ({v}) — update the bot first'],
  ['База данных в копии повреждена', 'The database in the backup is damaged'],
  ['Резервная копия не создана: {e}', 'Backup not created: {e}'],
  ['Восстановление уже идёт', 'A restore is already in progress'],
  ['Не удалось сохранить текущие данные перед восстановлением: {e}', 'Couldn’t save the current data before restoring: {e}'],
  ['Восстановление из копии от {d}: бот перезапускается', 'Restoring from the backup of {d}: the bot is restarting'],
  ['Слишком большой файл (максимум {n} ГБ)', 'The file is too large (maximum {n} GB)'],
  ['Пустой файл', 'Empty file'],

  // ---- 2.1.0: общий чат ----
  ['Пустое сообщение', 'Empty message'],
  ['Сообщение длиннее 500 символов', 'The message is longer than 500 characters'],
  ['Выберите, куда отправить сообщение', 'Choose where to send the message'],
  ['В Twitch не отправлено: ссылки на другие площадки в чате Twitch запрещены правилами одновременной трансляции', 'Not sent to Twitch: links to other platforms in Twitch chat are against the simulcasting rules'],
  ['Нет права писать в чат Twitch — войдите в Twitch заново', 'No permission to write to Twitch chat — sign in to Twitch again'],
  ['Twitch не принял сообщение: {e}', 'Twitch didn’t accept the message: {e}'],
  ['причина не указана', 'no reason given'],
  ['Чат YouTube не подключён', 'YouTube chat isn’t connected'],
  ['Введите имя канала или ссылку на его страницу.', 'Enter the channel name or a link to its page.'],
  ['Некорректное имя канала Kick', 'Invalid Kick channel name'],
  ['Kick: тайм-аут соединения', 'Kick connection timed out'],
  ['Kick: соединение закрыто', 'Kick connection closed'],
  ['Некорректное имя канала VK', 'Invalid VK channel name'],
  ['Неизвестный формат истории VK', 'Unrecognized VK chat history format'],
  ['Ошибка подключения VK', 'VK connection failed'],
  ['Чат YouTube: вход выполнен ({c})', 'YouTube chat: signed in ({c})'],
  ['Не удалось расшифровать Client secret Google (например, база перенесена с другого компьютера) — вставьте его заново в «Чат» → «Площадки».', 'Couldn’t decrypt the Google Client secret (for example, the database was moved from another computer) — paste it again in “Chat” → “Platforms”.'],
  ['Неверный режим чата на экране', 'Invalid on-screen chat mode'],
  ['Неверный стиль чата на экране', 'Invalid on-screen chat style'],
  ['Client ID Google выглядит неверно: он похож на 123456789012-abc….apps.googleusercontent.com', 'The Google Client ID looks wrong: it looks like 123456789012-abc….apps.googleusercontent.com'],
  ['Client secret Google выглядит неверно: он похож на GOCSPX-… — скопируйте его целиком', 'The Google Client secret looks wrong: it looks like GOCSPX-… — copy all of it'],
  ['Выполнен выход из YouTube', 'Signed out of YouTube'],
  ['Client secret Google сохранён.', 'Google Client secret saved.'],
  ['Client secret Google удалён.', 'Google Client secret deleted.'],
  ['Включён общий чат на экране стрима: при одновременной трансляции на Twitch и другие площадки это нарушает правила Twitch', 'The combined chat is now shown on stream: when simulcasting to Twitch and other platforms, this breaks Twitch rules'],
  ['Чат YouTube не настроен', 'YouTube chat isn’t set up'],
  ['Сохранённый вход в YouTube не читается — войдите снова', 'The saved YouTube sign-in can’t be read — sign in again'],
  ['Не выполнен вход в YouTube', 'Not signed in to YouTube'],
  ['Client ID Google изменён — войдите в YouTube снова', 'The Google Client ID has changed — sign in to YouTube again'],
  ['Подключено: {c}', 'Connected: {c}'],
  ['Сначала укажите Client ID и Client secret Google', 'Enter the Google Client ID and Client secret first'],
  ['Нет связи с Google: {e}', 'No connection to Google: {e}'],
  ['Google не принял Client ID. Проверьте, что тип клиента — «TVs and Limited Input devices» (Телевизоры и устройства с ограниченным вводом).', 'Google didn’t accept the Client ID. Make sure the client type is “TVs and Limited Input devices”.'],
  ['Google отклонил запрос входа (HTTP {s}): {e}', 'Google rejected the sign-in request (HTTP {s}): {e}'],
  ['Ожидаю подтверждения входа в Google', 'Waiting for Google sign-in confirmation'],
  ['Код входа в YouTube истёк — нажмите «Войти» ещё раз', 'The YouTube sign-in code has expired — click “Sign in” again'],
  ['Вход в YouTube отклонён', 'YouTube sign-in was declined'],
  ['Google не принял Client secret — скопируйте его ещё раз', 'Google didn’t accept the Client secret — copy it again'],
  ['Ошибка входа в YouTube: {e}', 'YouTube sign-in error: {e}'],
  ['У этого аккаунта Google нет канала YouTube', 'This Google account has no YouTube channel'],
  ['Вход в YouTube истёк — войдите снова. Чтобы он не истекал каждые 7 дней, в Google Cloud на странице «OAuth consent screen» нажмите «Publish app».', 'The YouTube sign-in has expired — sign in again. To stop it expiring every 7 days, click “Publish app” on the “OAuth consent screen” page in Google Cloud.'],
  ['Нет связи с YouTube: {e}', 'No connection to YouTube: {e}'],
  ['Чат YouTube на паузе: не открыт ни док, ни экран чата, ни страница «Чат» в панели', 'YouTube chat is paused: neither the chat dock, the chat overlay nor the “Chat” page in the panel is open'],
  ['Эфир на YouTube не найден — проверяю раз в минуту', 'No YouTube stream found — checking once a minute'],
  ['Чат YouTube подключён', 'YouTube chat connected'],
  ['Эфир на YouTube закончился', 'The YouTube stream has ended'],
  ['Дневной лимит YouTube API исчерпан — чат YouTube вернётся после 10:00–11:00 по Москве (полночь в Калифорнии)', 'The daily YouTube API quota is used up — YouTube chat will return after midnight Pacific Time'],
  ['Чат в эфире YouTube выключен', 'Chat is turned off for the YouTube stream'],
  ['Ошибка YouTube: {e}', 'YouTube error: {e}'],
  ['Эфир на YouTube не найден', 'No YouTube stream found'],
  ['В чат YouTube — не длиннее 200 символов', 'YouTube chat allows up to 200 characters'],

  // ---- 2.3.0: моменты и шортсы ----
  ['Распознавание речи не установлено: {e}', 'Speech recognition isn’t installed: {e}'],
  ['Распознавание речи установлено — субтитры в редакторе шортса', 'Speech recognition installed — subtitles are in the short editor'],
  ['Не установлено распознавание речи: «Моменты» → «Как ловить моменты»', 'Speech recognition isn’t installed: “Moments” → “How to catch moments”'],
  ['Неверный список субтитров', 'Invalid list of subtitles'],
  ['Уже идёт распознавание речи — подождите', 'Speech recognition is already running — please wait'],
  ['В архиве нет whisper-cli.exe', 'There is no whisper-cli.exe in the archive'],
  ['Модель не скачалась', 'The model wasn’t downloaded'],
  ['Распознавание речи не удалось: {e}', 'Speech recognition failed: {e}'],
  ['Распознавание речи работает слишком долго — остановлено', 'Speech recognition took too long — stopped'],
  ['Распознавание речи работает только в Windows', 'Speech recognition works only on Windows'],
  ['Распознавание речи: не прочитан результат ({e})', 'Speech recognition: the result couldn’t be read ({e})'],
  ['Сайт с моделью (Hugging Face) недоступен — возможно, его блокирует провайдер.', 'The model site (Hugging Face) is unavailable — your provider may be blocking it.'],
  ['Включите VPN и нажмите «Установить» ещё раз.', 'Turn on a VPN and click “Install” again.'],
  ['Скачиваю модель речи (≈ {n} МБ)…', 'Downloading the speech model (≈ {n} MB)…'],
  ['Скачиваю программу распознавания речи…', 'Downloading the speech recognition program…'],
  ['Файл модели речи не совпадает с ожидаемым — установка отменена', 'The speech model file doesn’t match the expected one — installation cancelled'],
  ['Файл программы распознавания речи не совпадает с ожидаемым — установка отменена', 'The speech recognition program file doesn’t match the expected one — installation cancelled'],
  ['Twitch не вернул клип', 'Twitch didn’t return a clip'],
  ['ffmpeg не установлен: {e}', 'ffmpeg isn’t installed: {e}'],
  ['клип можно сделать только во время эфира', 'a clip can be made only while you’re live'],
  ['нет разрешения создавать клипы — «Настройки» → «Войти заново»', 'no permission to create clips — “Settings” → “Sign in again”'],
  ['нет разрешения ставить метки', 'no permission to place markers'],
  ['ffmpeg не справился: {e}', 'ffmpeg failed: {e}'],
  ['ffmpeg работает слишком долго — остановлено', 'ffmpeg took too long — stopped'],
  ['В архиве нет ffmpeg.exe', 'There is no ffmpeg.exe in the archive'],
  ['Не установлен ffmpeg: «Моменты» → «Как ловить моменты» → «Установить ffmpeg»', 'ffmpeg isn’t installed: “Moments” → “How to catch moments” → “Install ffmpeg”'],
  ['Распаковываю ffmpeg…', 'Unpacking ffmpeg…'],
  ['Скачиваю ffmpeg…', 'Downloading ffmpeg…'],
  ['Файл ffmpeg не совпадает с ожидаемым — установка отменена', 'The ffmpeg file doesn’t match the expected one — installation cancelled'],
  ['!клип', '!clip'],
  ['!момент', '!moment'],
  ['OBS не сообщил, куда сохранил видео', 'OBS didn’t report where it saved the video'],
  ['Streamlabs не сообщил, куда сохранил видео', 'Streamlabs didn’t report where it saved the video'],
  ['Бот был закрыт, пока сохранялось видео', 'The bot was closed while the video was being saved'],
  ['Буфер повтора OBS включён — бот сохраняет видео моментов', 'The OBS Replay Buffer is on — the bot saves moment videos'],
  ['Буфер повтора Streamlabs включён — бот сохраняет видео моментов', 'The Streamlabs Replay Buffer is on — the bot saves moment videos'],
  ['В OBS не включён буфер повтора', 'The Replay Buffer isn’t on in OBS'],
  ['В Streamlabs не включён буфер повтора', 'The Replay Buffer isn’t on in Streamlabs'],
  ['Видео моментов сохраняется только в OBS Studio', 'Moment videos are saved only in OBS Studio'],
  ['Клип не создан: {e}', 'Clip not created: {e}'],
  ['Кнопка «Момент!» выключена в настройках моментов', 'The “Moment!” button is turned off in the moment settings'],
  ['Момент не найден', 'Moment not found'],
  ['Момент: {r} ({u})', 'Moment: {r} ({u})'],
  ['Момент: {r}', 'Moment: {r}'],
  ['Не удалось включить буфер повтора OBS: {e}', 'Couldn’t turn on the OBS Replay Buffer: {e}'],
  ['Не удалось включить буфер повтора Streamlabs: {e}', 'Couldn’t turn on the Streamlabs Replay Buffer: {e}'],
  ['Включите его в OBS: «Настройки» → «Вывод» → «Буфер повтора».', 'Turn it on in OBS: “Settings” → “Output” → “Replay Buffer”.'],
  ['Включите его в Streamlabs: «Настройки» → «Вывод» → «Буфер повтора».', 'Turn it on in Streamlabs: “Settings” → “Output” → “Replay Buffer”.'],
  ['Неверный список наград', 'Invalid list of rewards'],
  ['Нет связи с OBS — видео не сохранено', 'No connection to OBS — the video wasn’t saved'],
  ['Нет связи со Streamlabs — видео не сохранено', 'No connection to Streamlabs — the video wasn’t saved'],
  ['У этого момента нет видео', 'This moment has no video'],
  ['Уже делается другой шортс — подождите', 'Another short is being made — please wait'],
  ['Шортс готов: {f}', 'Short ready: {f}'],
  ['Шортс не получился: {e}', 'The short failed: {e}'],
  ['Шортс — не длиннее 3 минут', 'A short can be no longer than 3 minutes'],
  ['вручную', 'manual'],
  ['всплеск чата', 'chat spike'],
  ['донат', 'donation'],
  ['команда !момент', '!moment command'],
  ['подарочные подписки', 'gift subs'],
  ['рейд', 'raid'],
  ['награда', 'reward'],

  // ---- 2.2.0: действия в OBS ----
  ['Неизвестный шаг действия', 'Unknown action step'],
  ['Шаг «{l}»: выберите сцену', 'Step “{l}”: choose a scene'],
  ['Шаг «{l}»: выберите источник', 'Step “{l}”: choose a source'],
  ['Шаг «{l}»: выберите фильтр', 'Step “{l}”: choose a filter'],
  ['Шаг «Сообщение в чат»: напишите текст', 'Step “Chat message”: write the text'],
  ['Шаг «Сообщение в чат»: текст не может начинаться с «!»', 'Step “Chat message”: the text can’t start with “!”'],
  ['Шаг «Звук бота»: выберите файл', 'Step “Bot sound”: choose a file'],
  ['Сменить сцену', 'Switch scene'],
  ['Показать источник', 'Show source'],
  ['Скрыть источник', 'Hide source'],
  ['Включить фильтр', 'Turn filter on'],
  ['Выключить фильтр', 'Turn filter off'],
  ['Выключить звук', 'Mute'],
  ['Включить звук', 'Unmute'],
  ['Громкость', 'Volume'],
  ['Сменить текст', 'Change text'],
  ['Видео-источник с начала', 'Restart media source'],
  ['Сообщение в чат', 'Chat message'],
  ['Звук бота', 'Bot sound'],
  ['Сохранить повтор', 'Save replay'],
  ['Подождать', 'Wait'],
  ['Перевернуть или отразить источник', 'Flip or mirror source'],
  ['положение «{s}»', 'the position of “{s}”'],
  ['Введите название действия', 'Enter the action name'],
  ['Неверный список шагов', 'Invalid list of steps'],
  ['Шагов не больше {n}', 'No more than {n} steps'],
  ['Введите команду, например «!флип»', 'Enter a command, for example “!flip”'],
  ['Неверный список сцен', 'Invalid list of scenes'],
  ['Действие', 'Action'],
  ['Действий не больше {n}', 'No more than {n} actions'],
  ['Новое действие', 'New action'],
  ['Действие не найдено', 'Action not found'],
  ['Команда {c} уже есть у другого действия', 'Another action already uses the command {c}'],
  ['Действие «{a}» выключено', 'The action “{a}” is turned off'],
  ['У действия «{a}» нет шагов', 'The action “{a}” has no steps'],
  ['Действия в OBS работают только с OBS Studio', 'OBS actions work only with OBS Studio'],
  ['Действие «{a}» работает только в эфире', 'The action “{a}” works only while you’re live'],
  ['Действие «{a}» уже идёт', 'The action “{a}” is already running'],
  ['Очередь действий переполнена', 'The action queue is full'],
  ['тест', 'test'],
  ['кнопка', 'button'],
  ['шаг {n} «{s}»: {e}', 'step {n} “{s}”: {e}'],
  ['Действие «{a}» ({w}): {e}', 'Action “{a}” ({w}): {e}'],
  ['Действие «{a}» остановлено — всё вернули как было', 'Action “{a}” stopped — everything is back as it was'],
  ['Действие «{a}» ({w})', 'Action “{a}” ({w})'],
  ['Не удалось вернуть {x}: {e}', 'Couldn’t restore {x}: {e}'],
  ['нужен OBS Studio', 'OBS Studio is required'],
  ['нет связи с OBS', 'no connection to OBS'],
  ['Нет связи с OBS', 'No connection to OBS'],
  ['звук не воспроизведён', 'the sound wasn’t played'],
  ['«{a}»: сцена не сменена — сейчас защищённая сцена «{s}»', '“{a}”: the scene wasn’t switched — the protected scene “{s}” is on now'],
  ['сцену «{s}»', 'the scene “{s}”'],
  ['источник «{s}»', 'the source “{s}”'],
  ['фильтр «{s}»', 'the filter “{s}”'],
  ['звук «{s}»', 'the audio of “{s}”'],
  ['громкость «{s}»', 'the volume of “{s}”'],
  ['текст «{s}»', 'the text of “{s}”'],
  ['в OBS не запущен «Буфер повтора» (Replay Buffer)', 'the Replay Buffer isn’t running in OBS'],
  ['в Streamlabs не запущен «Буфер повтора» (Replay Buffer)', 'the Replay Buffer isn’t running in Streamlabs'],
  ['убрано из очереди', 'removed from the queue'],
  ['очередь очищена', 'queue cleared'],
  ['Файл удалён из медиатеки', 'The file was deleted from the media library'],
  ['Действие ждёт очереди', 'The action is waiting in the queue'],
  ['Действие запущено', 'The action has started'],
  ['«{r}» от {u} — действие ждёт очереди', '“{r}” from {u} — the action is waiting in the queue'],
  ['«{r}» от {u} — действие', '“{r}” from {u} — action'],
  ['Тест: «{r}» (действие)', 'Test: “{r}” (action)'],

];

/** Слова и фразы, которые переводятся внутри подставленных частей (названия кодеков, пометки). */
const GLOSSARY: Array<[string, string]> = [
  ['может не воспроизводиться в OBS и Streamlabs', 'it may not play in OBS and Streamlabs'],
  ['не воспроизводится со звуком в OBS и Streamlabs', 'it won’t play with sound in OBS and Streamlabs'],
  ['не воспроизводится в OBS и Streamlabs', 'it won’t play in OBS and Streamlabs'],
  ['может не воспроизводиться', 'may not play'],
  ['несжатое видео', 'uncompressed video'],
  ['неизвестный кодек', 'unknown codec'],
  ['10 бит', '10-bit'],
];

// ---------------------------------------------------------------------------------------------

interface Template { re: RegExp; names: string[]; en: string; weight: number }

const exact = new Map<string, string>();
const templates: Template[] = [];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const [ru, en] of EN) {
  if (!/\{\w+\}/.test(ru)) { exact.set(ru, en); continue; }
  const names: string[] = [];
  let src = '^';
  let weight = 0;
  for (const part of ru.split(/(\{\w+\})/)) {
    const m = /^\{(\w+)\}$/.exec(part);
    if (m) { names.push(m[1]); src += '([\\s\\S]*?)'; } else { src += escapeRe(part); weight += part.length; }
  }
  templates.push({ re: new RegExp(src + '$'), names, en, weight });
}
// Сначала — самые конкретные шаблоны (больше постоянного текста).
templates.sort((a, b) => b.weight - a.weight);
const glossary = [...GLOSSARY].sort((a, b) => b[0].length - a[0].length);

function applyGlossary(s: string): string {
  if (!CYR.test(s)) return s;
  for (const [ru, en] of glossary) if (s.includes(ru)) s = s.split(ru).join(en);
  return s;
}

function translateWhole(text: string, depth: number): string | null {
  const e = exact.get(text);
  if (e !== undefined) return e;
  if (depth > 4) return null;
  for (const t of templates) {
    const m = t.re.exec(text);
    if (!m) continue;
    const values = new Map<string, string>();
    t.names.forEach((n, i) => values.set(n, m[i + 1]));
    return t.en.replace(/\{(\w+)\}/g, (_, n: string) => translateText(values.get(n) ?? '', depth + 1));
  }
  return null;
}

const cyrCount = (s: string) => (s.match(/[А-Яа-яЁё]/g) ?? []).length;

function translateText(text: string, depth: number): string {
  if (!text || !CYR.test(text)) return text;
  const whole = translateWhole(text, depth);
  if (whole !== null && !CYR.test(whole)) return whole;
  // Сообщение из нескольких предложений (например, «основное. Дополнение.») — переводим по предложениям.
  // Шаблон с подстановкой в конце мог «захватить» следующие предложения — берём вариант, где меньше русского текста.
  const parts = text.split(/(?<=[.!?…])\s+(?=[«“"(A-ZА-ЯЁ])/);
  const bySentence = parts.length > 1 ? parts.map((p) => translateWhole(p, depth) ?? applyGlossary(p)).join(' ') : null;
  const candidates = [whole, bySentence, applyGlossary(text)].filter((c): c is string => c !== null);
  return candidates.reduce((best, c) => (cyrCount(c) < cyrCount(best) ? c : best));
}

/** Переводит сообщение сервера на язык панели. Неизвестный текст (названия наград, имена файлов) не меняется. */
export function tr(text: string, lang: Lang): string {
  if (lang === 'ru' || typeof text !== 'string') return text;
  return translateText(text, 0);
}

/** Поля с текстом сообщений, которые переводятся в ответах панели. Названия наград и файлов не трогаются. */
const MESSAGE_KEYS = new Set(['error', 'message', 'note', 'reason', 'stepText', 'status_msg', 'detail', 'lastError', 'licenseLabel', 'attribution']);

/**
 * Перевод ответа для панели: копия объекта, в которой переведены поля-сообщения
 * (и выбран английский список изменений `changes_en`, если он есть).
 */
export function localize<T>(data: T, lang: Lang): T {
  if (lang === 'ru') return data;
  return walk(data, lang, 0) as T;
}

function walk(v: unknown, lang: Lang, depth: number): unknown {
  if (depth > 12 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => walk(x, lang, depth + 1));
  const src = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(src)) {
    if (typeof val === 'string' && MESSAGE_KEYS.has(k)) out[k] = tr(val, lang);
    else if (k === 'changes' && Array.isArray(src.changes_en) && src.changes_en.length) out[k] = src.changes_en;
    else if (k === 'changes_en') continue;
    else out[k] = walk(val, lang, depth + 1);
  }
  return out;
}
