-- Выполнить один раз в Supabase: SQL Editor.
-- 1) Журнал отправленных уведомлений (чтобы не слать одно и то же дважды).
--    RLS включён без политик: читать и писать может только сервер (service role).
create table if not exists push_log (
  key text primary key,
  created_at timestamptz default now()
);
alter table push_log enable row level security;

-- 2) Запуск функции notify каждые 15 минут.
--    Предварительно включите расширения: Database -> Extensions -> pg_cron и pg_net.
--    Замените <PROJECT>, <CRON_KEY> (любая длинная случайная строка) и <ANON_KEY>.
select cron.schedule(
  'push-notify',
  '*/15 * * * *',
  $$ select net.http_post(
       url := 'https://<PROJECT>.supabase.co/functions/v1/notify',
       headers := '{"Content-Type":"application/json","x-cron-key":"<CRON_KEY>","Authorization":"Bearer <ANON_KEY>"}'::jsonb
     ) $$
);
