import { one, q, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Ctx, HubError, agentByName, charterSections, checkCharterPatch, incarnationOf, knownSections, need, requireAgent } from './core'
import { charterText } from './charter'
import { refreshIrreversible } from './decisions'
import { stateCard } from './hooks'
import { checkLaunch, launchState, refuseOwnerSettings } from './launch'
import { endOwnerWait } from './waits'

const KINDS = ['orchestrator', 'lead', 'executor', 'service']

/** Список скиллов из строки «a,b» или массива: без пустых и повторов. */
function skillList(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : []
  return [...new Set(parts.map((s) => s.trim()).filter(Boolean))]
}

/**
 * Агент называет себя. Сессию к этому моменту уже записал хук старта,
 * поэтому идентификаторы сессии агент не передаёт.
 */
export async function join(ctx: Ctx) {
  if (!ctx.session) throw new HubError(400, 'Нет идентификатора сессии. Запускай команду через hub.py из сессии Claude Code.')
  const b = ctx.body ?? {}
  const name = need(b.name, 'имя (--name)')
  const kind = String(b.kind ?? 'executor')
  if (!KINDS.includes(kind)) throw new HubError(400, `Неизвестный вид «${kind}». Есть: ${KINDS.join(', ')}.`)
  const inherit = b.inherit ? String(b.inherit) : null
  if (inherit && !['fork', 'brief'].includes(inherit)) throw new HubError(400, 'Наследование: fork (с контекстом родителя) или brief (с чистым брифом).')
  // Скиллы из задания. Загруженные скиллы хаб видит сам по хукам, здесь только то, что агенту велено загрузить.
  const skills = b.skills === undefined || b.skills === null ? null : skillList(b.skills)

  const card = await tx(async (c) => {
    // Хук мог не успеть: тогда записываем сессию сами.
    const inc =
      (await incarnationOf(ctx, c)) ??
      (await c.one<any>(
        `insert into incarnations (system_id, cc_session_id, app_session_id, host) values ($1, $2, $3, $4) returning *`,
        [ctx.sys.id, ctx.session, ctx.appSession, ctx.host],
      ))
    if (inc.end_reason === 'replaced') throw new HubError(409, 'Это воплощение заменено новым и назвать себя заново не может.')

    const existing = await c.one<Agent>('select * from agents where system_id = $1 and lower(name) = lower($2)', [ctx.sys.id, name])
    if (inc.agent_id && (!existing || existing.id !== inc.agent_id)) {
      throw new HubError(409, 'Эта сессия уже работает под другим именем. Одна сессия исполняет одну запись агента.')
    }

    let agent: Agent
    if (existing) {
      if (existing.kind === 'owner') throw new HubError(409, 'Это имя владельца системы. Выбери другое.')
      const live = await c.q<{ id: number }>(
        "select id from incarnations where agent_id = $1 and state <> 'ended' and id <> $2",
        [existing.id, inc.id],
      )
      if (live.length && !b.resume) {
        throw new HubError(409, `Имя «${existing.name}» занято агентом с живой сессией. Если ты его новое воплощение, добавь --resume. Иначе выбери другое имя.`)
      }
      // Закрытая запись в потолок не входит, поэтому её возвращение — такой же запуск, как и новый агент.
      if (existing.status !== 'active') await checkLaunch(c, ctx.sys.id, existing.name, existing.kind)
      // Новое воплощение сменяет прежние: они теряют право писать от имени агента.
      if (live.length) {
        await c.q(
          "update incarnations set state = 'ended', ended_at = now(), end_reason = 'replaced' where id = any($1::int[])",
          [live.map((l) => l.id)],
        )
      }
      agent = (await c.one<Agent>(
        `update agents set status = 'active', retired_at = null, unreachable = false, role = coalesce(nullif($2, ''), role),
                required_skills = coalesce($3::text[], required_skills) where id = $1 returning *`,
        [existing.id, String(b.role ?? ''), skills],
      ))!
    } else {
      await checkLaunch(c, ctx.sys.id, name, kind as Agent['kind'])
      const parent = b.parent ? await agentByName(ctx.sys.id, String(b.parent), c) : null
      agent = (await c.one<Agent>(
        `insert into agents (system_id, name, role, kind, parent_id, inherit, required_skills) values ($1, $2, $3, $4, $5, $6, $7) returning *`,
        [ctx.sys.id, name, String(b.role ?? ''), kind, parent?.id ?? null, inherit ?? (parent ? 'brief' : null), skills ?? []],
      ))!
    }
    await c.q("update incarnations set agent_id = $2, state = 'working', last_seen_at = now() where id = $1", [inc.id, agent.id])
    await emit(ctx.sys.id, 'agent_joined', { agent: agent.id, incarnation: inc.id, resumed: Boolean(existing) }, c)
    return { ...inc, agent_id: agent.id }
  })
  return { text: await stateCard(ctx.sys, card) }
}

/**
 * Состав команды: кто есть, чем занят, какие скиллы реально загружены, какие разделы ведёт.
 * С ?section=<раздел> — только те, кто ведёт этот раздел: так агент находит, кому писать напрямую.
 */
export async function who(ctx: Ctx) {
  const rows = await roster(ctx.sys.id)
  const asked = ctx.query.section?.trim()
  if (!asked) return rows
  const allowed = charterSections(ctx.sys)
  if (allowed.length && !allowed.some((s) => s.toLowerCase() === asked.toLowerCase())) {
    throw new HubError(400, `Раздела «${asked}» нет в уставе. Разделы: ${allowed.join(', ')}.`)
  }
  return rows.filter((r: any) => (r.sections as string[]).some((s) => s.toLowerCase() === asked.toLowerCase()))
}

/** Сколько агентов есть, сколько можно и какая ступень запуска. */
export async function launch(ctx: Ctx) {
  return launchState(ctx, { q, one })
}

/** Агент называет разделы проекта, которые ведёт. Список заменяет прежний. */
export async function sections(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const raw = ctx.body?.sections
  const asked = (Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : []).map((s) => s.trim()).filter(Boolean)
  if (!asked.length && !ctx.body?.clear) {
    const allowed = charterSections(ctx.sys)
    throw new HubError(
      400,
      `Перечисли разделы, которые ведёшь: hub sections <раздел> [<раздел>...]. Чтобы очистить список, добавь --clear.${allowed.length ? ` Разделы из устава: ${allowed.join(', ')}.` : ''}`,
    )
  }
  const list = ctx.body?.clear && !asked.length ? [] : knownSections(ctx.sys, asked)
  await q('update agents set sections = $2 where id = $1', [agent.id, list])
  await emit(ctx.sys.id, 'agent_sections', { agent: agent.id, sections: list })
  return { agent: agent.name, sections: list }
}

export async function roster(systemId: number) {
  return q(
    `select a.id, a.name, a.role, a.kind, a.inherit, a.unreachable, a.required_skills, a.sections, p.name as parent,
            i.id as incarnation, i.state, i.compactions, i.context_tokens, i.model, i.host, i.doing,
            i.started_at, i.last_seen_at,
            (select count(*) from incarnations x where x.agent_id = a.id) as incarnations,
            (select w.text from owner_waits w where w.agent_id = a.id and w.ended_at is null) as waits_owner,
            -- Скилл засчитан и тогда, когда его загрузил помощник агента: тяжёлый скилл выгоднее держать там, где он работает.
            coalesce((select json_agg(distinct s.skill) from skill_loads s where s.incarnation_id = i.id), '[]') as skills,
            (select count(*) from deliveries d join messages m on m.id = d.message_id and m.cancelled_at is null
              where d.to_agent_id = a.id and d.state = 'pending') as undelivered
       from agents a
       left join agents p on p.id = a.parent_id
       left join lateral (
         select * from incarnations where agent_id = a.id and state <> 'ended' order by last_seen_at desc limit 1
       ) i on true
      where a.system_id = $1 and a.status = 'active'
      order by a.kind = 'owner' desc, a.kind = 'orchestrator' desc, a.id`,
    [systemId],
  )
}

export async function me(ctx: Ctx) {
  const inc = await incarnationOf(ctx)
  if (!inc) throw new HubError(409, 'Сессия хабу неизвестна. Назови себя команде: hub join.')
  return { text: await stateCard(ctx.sys, inc, { full: true }) }
}

/** Оркестратор или лид называет скиллы, которые агент обязан загрузить. Список заменяет прежний. */
export async function expect(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  if (agent.kind !== 'orchestrator' && agent.kind !== 'lead') {
    throw new HubError(403, 'Назначить скиллы из задания может оркестратор или лид. Попроси своего создателя.')
  }
  const target = await agentByName(ctx.sys.id, ctx.params.name!)
  if (target.kind === 'owner') throw new HubError(400, 'Владельцу скиллы не назначаются.')
  const skills = skillList(ctx.body?.skills)
  if (!skills.length && !ctx.body?.clear) {
    throw new HubError(400, 'Перечисли скиллы: hub expect <имя> <скилл> [<скилл>...]. Чтобы снять все, добавь --clear.')
  }
  await q('update agents set required_skills = $2 where id = $1', [target.id, skills])
  await emit(ctx.sys.id, 'agent_expect', { agent: target.id, by: agent.id, skills })
  const loaded = await q<{ skill: string }>(
    `select distinct s.skill from skill_loads s
      where s.incarnation_id = (
        select id from incarnations where agent_id = $1 order by state <> 'ended' desc, last_seen_at desc limit 1)`,
    [target.id],
  )
  return { agent: target.name, skills, missing: missingSkills(skills, loaded.map((l) => l.skill)) }
}

/** Скилл считается загруженным и под именем с приставкой плагина: «figma:figma-use» закрывает «figma-use». */
export function missingSkills(required: string[], loaded: string[]): string[] {
  const bare = (s: string) => s.toLowerCase().split(':').pop()!
  const have = new Set(loaded.flatMap((s) => [s.toLowerCase(), bare(s)]))
  return required.filter((s) => !have.has(s.toLowerCase()) && !have.has(bare(s)))
}

/** Одна строка «чем занят сейчас». Её видит владелец в карточке агента. */
export async function doing(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const text = need(ctx.body?.text, 'чем занят (текст)').replace(/\s+/g, ' ').slice(0, 200)
  await q('update incarnations set doing = $2, doing_at = now() where id = $1', [inc.id, text])
  await emit(ctx.sys.id, 'agent_doing', { agent: agent.id, incarnation: inc.id })
  return { agent: agent.name, doing: text, wait_cleared: await endOwnerWait(ctx.sys.id, agent.id) }
}

/** Расход недельного лимита подписки. Хаб его не знает: сообщает агент, который его видит. */
export async function usage(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const percent = Number(ctx.body?.percent)
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new HubError(400, 'Нужен процент израсходованного недельного лимита, число от 0 до 100: hub usage 63.')
  }
  let resets: Date | null = null
  if (ctx.body?.resets) {
    resets = new Date(String(ctx.body.resets))
    if (Number.isNaN(resets.getTime())) {
      throw new HubError(400, `Время сброса «${ctx.body.resets}» не разобрано. Нужен формат ISO 8601, например 2026-12-31T09:00:00+03:00.`)
    }
  }
  await q('insert into usage_reports (system_id, reported_by, weekly_percent, resets_at) values ($1, $2, $3, $4)', [
    ctx.sys.id,
    agent.id,
    Math.round(percent),
    resets,
  ])
  await emit(ctx.sys.id, 'usage', { by: agent.id, percent: Math.round(percent) })
  return { percent: Math.round(percent), resets_at: resets }
}

/** Оркестратор закрывает запись агента: его сессии перестают получать сообщения. */
export async function retire(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  if (agent.kind !== 'orchestrator') throw new HubError(403, 'Закрыть запись агента может только оркестратор.')
  const target = await agentByName(ctx.sys.id, ctx.params.name!)
  if (target.kind === 'owner') throw new HubError(400, 'Запись владельца не закрывается.')
  await tx(async (c) => {
    await c.q("update agents set status = 'retired', retired_at = now() where id = $1", [target.id])
    await c.q("update incarnations set state = 'ended', ended_at = now(), end_reason = 'retired' where agent_id = $1 and state <> 'ended'", [target.id])
    await c.q("update deliveries set state = 'cancelled' where to_agent_id = $1 and state = 'pending'", [target.id])
    await endOwnerWait(ctx.sys.id, target.id, c)
    await emit(ctx.sys.id, 'agent_retired', { agent: target.id }, c)
  })
  return { retired: target.name }
}

/** Устав системы: то, что оркестратор выяснил у владельца. Записывается частями. */
export async function charterSet(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  if (agent.kind !== 'orchestrator') throw new HubError(403, 'Устав ведёт оркестратор.')
  const patch = ctx.body?.charter
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HubError(400, 'Нужен объект charter с разделами устава.')
  checkCharterPatch(patch)
  // Раздел settings — пороги механики хаба (звонки, предел временных решений, порог пересоздания).
  // Он записывается и в настройки системы, чтобы хаб сразу начал по ним работать.
  const mechanics = patch.settings && typeof patch.settings === 'object' && !Array.isArray(patch.settings) ? patch.settings : {}
  refuseOwnerSettings(mechanics)
  const row = await tx(async (c) => {
    const updated = await c.one<{ charter: any }>(
      'update systems set charter = charter || $2::jsonb, settings = settings || $3::jsonb where id = $1 returning charter',
      [ctx.sys.id, JSON.stringify(patch), JSON.stringify(mechanics)],
    )
    // Виды действий могли поменяться: нерешённые карточки должны показывать обратимость по новому уставу.
    await refreshIrreversible(c, { ...ctx.sys, charter: updated!.charter })
    await emit(ctx.sys.id, 'charter', { by: agent.id, sections: Object.keys(patch) }, c)
    return updated
  })
  return { charter: row!.charter }
}

/** Устав: charter и settings как лежат в базе, text — действующие значения для агента. */
export async function charterGet(ctx: Ctx) {
  return { charter: ctx.sys.charter, settings: ctx.sys.settings, text: charterText(ctx.sys) }
}
