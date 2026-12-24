-- Кривая уровня: единый источник — fishBot/src/config/constants.js
-- (LEVEL_XP_BASE = 100, LEVEL_XP_GROWTH = 1.14).
--
-- Шаг 05_players.sql считал по 1.15, из-за чего кабинет и админка показывали
-- уровень на единицу выше, чем бот в чате. Применённый шаг не переписываем:
-- тело функции живёт здесь и перечитывается при каждом npm run db:migrate.

create or replace function level_from_xp(p_xp integer)
returns integer
language sql
immutable
set search_path = public
as $$
    select floor(
        ln(greatest(coalesce(p_xp, 0), 0)::double precision / 100.0 + 1.0)
        / ln(1.14::double precision)
    )::integer + 1
$$;

create or replace function xp_for_level(p_level integer)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
    l integer := greatest(1, coalesce(p_level, 1));
    t integer;
begin
    if l = 1 then
        return 0;
    end if;

    t := greatest(0, round(100 * (power(1.14::numeric, l - 1) - 1))::integer);

    while t > 0 and level_from_xp(t - 1) >= l loop
        t := t - 1;
    end loop;
    while level_from_xp(t) < l loop
        t := t + 1;
    end loop;

    return t;
end $$;

comment on function level_from_xp(integer) is
    'Уровень по XP; кривая совпадает с levelFromXp() бота (база 100, рост 1.14).';
comment on function xp_for_level(integer) is
    'Порог XP уровня; совпадает с xpForLevel() бота.';
