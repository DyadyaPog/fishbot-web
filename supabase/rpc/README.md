# Тела SQL-функций

Каждый файл здесь — один или несколько `create or replace function`. Они
применяются повторно при каждом `node scripts/migrate.mjs` (после номерных шагов),
поэтому правка функции не требует нового номера миграции.

`aquarium_00_trophy_types.sql` — сгенерированный файл из
`fishBot/src/config/aquarium-trophy-types.js` (`npm run contract:export` в
`fishBot`); руками его не правят. Префикс имени ставит его раньше
`aquarium_progression.sql`, который вызывает `aquarium_aq_trophy_pearl_base`.

- DDL (таблицы, колонки, индексы, гранты, RLS) — только в `supabase/NN_*.sql`.
- Функция может быть `security definer`: владелец и `search_path` задаются в
  самом файле, как в шагах.
- Уже применённые `NN_*.sql` не переписываются; их содержимое остаётся
  историей. Если функция меняется — новая версия кладётся сюда.
