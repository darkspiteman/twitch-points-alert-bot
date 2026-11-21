# Политика конфиденциальности / Privacy Policy — Twitch Alert Bot

## Русский

Twitch Alert Bot — программа, которую стример запускает **на своём компьютере**. У бота нет своего сервера: всё работает
локально (адрес `127.0.0.1`), разработчик не получает никаких данных.

- **Что бот получает.** Через официальные API Twitch и YouTube (Google) — с разрешения самого стримера — бот получает
  сведения о его канале, награды за баллы, сообщения чата его трансляции и имена зрителей, которые в нём пишут.
- **Где хранится.** Ключи входа хранятся на компьютере стримера в зашифрованном виде (Windows DPAPI). Сообщения чата
  YouTube и Twitch хранятся **только в памяти** программы (последние 200) и исчезают при её закрытии. Журнал и статистика
  наград хранятся в локальной базе на компьютере стримера.
- **Кому передаётся.** Никому. Бот обращается только к Twitch и Google (YouTube Data API) и только чтобы показать чат,
  оповещения и отправить сообщения, которые написал сам стример.
- **Как отозвать доступ.** В боте — «Выйти». Для Google — также [myaccount.google.com/permissions](https://myaccount.google.com/permissions),
  для Twitch — [twitch.tv/settings/connections](https://www.twitch.tv/settings/connections).
- Использование YouTube регулируется [Условиями использования YouTube](https://www.youtube.com/t/terms) и
  [Политикой конфиденциальности Google](https://policies.google.com/privacy).

## English

Twitch Alert Bot is a program the streamer runs **on their own computer**. It has no server of its own: everything works
locally (`127.0.0.1`), and the developer receives no data.

- **What the bot receives.** Through the official Twitch and YouTube (Google) APIs, with the streamer's own permission:
  channel information, channel point rewards, chat messages of the streamer's broadcast and the names of viewers who write there.
- **Where it is stored.** Sign-in tokens are stored encrypted on the streamer's computer (Windows DPAPI). YouTube and Twitch
  chat messages are kept **in memory only** (the last 200) and disappear when the program closes. The reward log and
  statistics are kept in a local database on the streamer's computer.
- **Who it is shared with.** Nobody. The bot talks only to Twitch and Google (YouTube Data API), and only to show chat and
  alerts and to send messages the streamer typed.
- **How to revoke access.** In the bot, “Sign out”. For Google, also [myaccount.google.com/permissions](https://myaccount.google.com/permissions);
  for Twitch, [twitch.tv/settings/connections](https://www.twitch.tv/settings/connections).
- YouTube use is governed by the [YouTube Terms of Service](https://www.youtube.com/t/terms) and the
  [Google Privacy Policy](https://policies.google.com/privacy).
