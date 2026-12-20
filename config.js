// Конфигурация страницы кабинета игрока.
// Значения ниже — публичные (anon key безопасно класть в статику, если RLS настроен).
// Пока поля пустые, работает только демо-режим.
//
// Канал здесь не указывается: после входа страница сама получает список каналов,
// на которых у игрока есть данные, и позволяет переключаться между ними.
window.FISHBOT_CONFIG = {
    // Версия кабинета для отображения в интерфейсе.
    appVersion: '0.7.0',
    supabaseUrl: '',
    supabaseAnonKey: '',
    // Провайдер входа в Supabase Auth. 'custom:twitch' — свой OAuth-провайдер
    // без почты (Custom OAuth в Supabase), 'twitch' — встроенный
    twitchAuthProvider: 'custom:twitch',
    // Адрес Edge Function, которая ведёт авторизацию бота для channel:bot:
    // https://<project-ref>.supabase.co/functions/v1/twitch-badge.
    // Публичный адрес: client_secret и service_role живут в Supabase secrets.
    twitchBadgeUrl: '',
    // Ник бота в Twitch (логин), который показывается в кабинете.
    // Задаётся repository variable TWITCH_BOT_LOGIN в GitHub (инжектится в CI).
    botLogin: '',
    // Версия схемы данных: 12 — предел и эндгейм-стоки жемчуга (шаги 77, 80, 81),
    // 13 — вход через свой Twitch-провайдер без почты (шаг 82),
    // 16 — непойманных рыб нет в items_public (шаг 90),
    // 17 — замок продажи рыбы в meta.sell_locked (rpc/sell_lock.sql),
    // 18 — коллекция через одну RPC my_collection (шаг 95),
    // 19 — диапазон цены min_price–max_price в коллекции (шаг 96),
    // 20 — непойманных сокровищ нет в items_public (шаг 97),
    // 21 — инвентарь одним RPC my_inventory (rpc/inventory.sql),
    // 22 — канал одним RPC my_channel и магазин my_shop (rpc/channel.sql, rpc/shop.sql),
    // 23 — в my_channel только нужные поля: предел в aquarium_state.limit, без лишних полей баффов и коллекции,
    // 24 — RPC действий аквариума возвращают готовое состояние аквариума (и инвентарь при переносе рыбы),
    // 25 — шансы после пересчёта приходят по Realtime (player_chances в публикации, шаг 98),
    // 26 — my_shop(null) отдаёт весь каталог магазина одним запросом,
    // 27 — расходники с ценой продаются в обычном магазине (шаг 102),
    // 28 — использование расходников на сайте через use_consumable (шаг 103).
    schemaVersion: 28,
    // Общая версия набора картинок рыб: при обновлении изображений поднимайте это число.
    imagesVersion: 9
};
