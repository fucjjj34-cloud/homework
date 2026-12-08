// Edge Function: рассылает пуш-напоминания. Запускается по расписанию (см. setup-push.sql).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'
import webpush from 'npm:web-push@3.6.7'

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT')!, Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!)
const TZ = Deno.env.get('APP_TZ') || 'Europe/Moscow' // часовой пояс группы
const HOUR = 3600e3

const local = (ms: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms).replace(' ', 'T')
const toUtc = (s: string) => { const u = Date.parse(s.slice(0, 16) + ':00Z'); return u - (Date.parse(local(u) + ':00Z') - u) }
const addDay = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10)
const plural = (n: number) => n === 1 ? 'пара' : n < 5 ? 'пары' : 'пар'
const dm = (d: string) => d.slice(8, 10) + '.' + d.slice(5, 7)

Deno.serve(async (req) => {
  if (req.headers.get('x-cron-key') !== Deno.env.get('CRON_KEY')) return new Response('forbidden', { status: 403 })
  const { data: rows, error } = await sb.from('docs').select('id,coll,data').in('coll', ['pushsubs', 'lessons', 'subjects', 'announcements', 'users']).range(0, 9999)
  if (error) return new Response(error.message, { status: 500 })
  const by = (c: string) => rows!.filter((r) => r.coll === c).map((r) => ({ ...r.data, _id: r.id }))
  const subs = by('pushsubs'), lessons = by('lessons'), anns = by('announcements')
  const names = new Map(by('subjects').map((s) => [s._id, s.name]))
  const done = new Map(by('users').map((u) => [u._id, new Set<string>(u.doneIds || [])]))
  const now = Date.now(), nl = local(now), today = nl.slice(0, 10), tomorrow = addDay(today, 1)
  const nm = (l: any) => names.get(l.subjectId) || l.subjectName || 'Предмет'
  let sent = 0

  for (const s of subs) {
    const p = s.prefs || {}
    const wantSt = p.st !== false
    const wantAn = p.an !== false
    const wantDl = !!p.dl
    const wantTom = !!p.tom
    const out: any[] = []

    if (wantDl) for (const l of lessons) {
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(l.deadline || '')) continue
      const rem = toUtc(l.deadline) - now
      if (rem <= 0 || rem > 24 * HOUR || done.get(s.userId)?.has(l._id)) continue
      const soon = rem <= 3 * HOUR
      out.push({ key: (soon ? 'dl3:' : 'dl24:') + l._id, title: soon ? 'Скоро дедлайн' : 'Дедлайн в ближайшие сутки',
        body: `${nm(l)}: сдать до ${l.deadline.slice(11, 16)}${l.deadline.slice(0, 10) === today ? '' : ' (' + dm(l.deadline) + ')'}` })
    }
    if (wantTom && nl.slice(11, 13) === '20' && +nl.slice(14, 16) < 15) {
      const ls = lessons.filter((l) => l.date === tomorrow && l.status !== 'cancelled').sort((a, b) => (a.start || '').localeCompare(b.start || ''))
      if (ls.length) {
        const ex = ls.find((l) => l.kind === 'exam' || l.kind === 'credit'), f = ls[0]
        out.push({ key: 'tom:' + tomorrow, title: ex ? `Завтра ${ex.kind === 'exam' ? 'экзамен' : 'зачёт'}` : 'Завтра в расписании',
          body: `${ls.length} ${plural(ls.length)}, первая в ${f.start || '—'}: ${nm(f)}` })
      }
    }
    if (wantSt) for (const l of lessons) if (l.date >= today && (l.status === 'cancelled' || l.status === 'changed'))
      out.push({ key: `st:${l._id}:${l.status}`, title: l.status === 'cancelled' ? 'Пара отменена' : 'Замена или перенос',
        body: `${nm(l)}, ${dm(l.date)} ${l.start || ''}${l.statusNote ? ': ' + l.statusNote : ''}` })
    if (wantAn) for (const a of anns) if (a.createdAt > now - 48 * HOUR && a.createdAt > (s.createdAt || 0))
      out.push({ key: 'an:' + a._id, title: a.tag === 'urgent' ? 'Важно: ' + a.title : a.title, body: String(a.text || '').slice(0, 120) })

    for (const m of out) {
      const { error } = await sb.from('push_log').insert({ key: `${s._id}:${m.key}` })
      if (error) continue // уже отправляли
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...m, tag: m.key, url: './' }), { TTL: 6 * 3600 })
        sent++
      } catch (e: any) {
        if (e.statusCode === 404 || e.statusCode === 410) { await sb.from('docs').delete().eq('id', s._id); break } // подписка устарела
      }
    }
  }
  return Response.json({ subs: subs.length, sent })
})
