-- Сгенерировано fishBot/scripts/export-contract.mjs — не редактировать вручную.
-- Источник: fishBot/src/config/aquarium-trophy-types.js.
-- Перечитывается при каждом db:migrate; имя файла ставит его раньше aquarium_progression.sql.
-- Проверка свежести: npm run contract:check в fishBot.

create or replace function public.aquarium_aq_trophy_types()
returns text[]
language sql
immutable
set search_path = public
as $$
    select array['trophy_midwater', 'trophy_bottom']::text[];
$$;

comment on function public.aquarium_aq_trophy_types() is
    'Список трофейных типов из fishBot/src/config/aquarium-trophy-types.js.';

create or replace function public.aquarium_aq_trophy_pearl_base(p_type text)
returns numeric
language sql
immutable
set search_path = public
as $$
    select case lower(btrim(coalesce(p_type, '')))
        when 'trophy_midwater' then 100
        when 'trophy_bottom' then 100
        else 100
    end;
$$;

comment on function public.aquarium_aq_trophy_pearl_base(text) is
    'База жемчуга трофея по типу: trophy_midwater 100, trophy_bottom 100; остальные — 100.';

revoke all on function public.aquarium_aq_trophy_types() from public, anon, authenticated;
revoke all on function public.aquarium_aq_trophy_pearl_base(text) from public, anon, authenticated;
