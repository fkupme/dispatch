import { type Q, q, one, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Ctx, HubError, requireAgent } from './core'

// Ожидание владельца в разговоре: агент задал вопросы в своём чате, и хаб сам об этом не узнает.
// Ставит и снимает его агент. Снимается оно и без него, как только он снова заработал:
// назвал, чем занят, записал контрольную точку или отправил сообщение.

export interface OwnerWait {
  text: string
  started_at: Date
}

export async function waitOwner(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const raw = ctx.body?.text
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  if (ctx.body?.clear) {
    if (text) throw new HubError(400, 'Либо текст, либо --clear: ожидание нельзя поставить и снять одной командой.')
    return { agent: agent.name, waiting: null, cleared: await endOwnerWait(ctx.sys.id, agent.id) }
  }
  if (!text) throw new HubError(400, 'Скажи, чего ждёшь от владельца: hub wait-owner "Жду ответов по уставу, 8 вопросов". Снять ожидание: hub wait-owner --clear.')
  await tx(async (c) => {
    const before = await c.one<{ text: string }>('select text from owner_waits where agent_id = $1 and ended_at is null for update', [agent.id])
    // Новый текст уточняет то же ожидание: отсчёт времени не начинается заново.
    const row = await c.one<{ id: number }>(
      `insert into owner_waits (system_id, agent_id, text) values ($1, $2, $3)
       on conflict (agent_id) where ended_at is null do update set text = excluded.text returning id`,
      [ctx.sys.id, agent.id, text],
    )
    if (before?.text !== text) await emit(ctx.sys.id, 'owner_wait', { agent: agent.id, wait: row!.id, state: 'open', text }, c)
  })
  return { agent: agent.name, waiting: text, cleared: false }
}

export async function ownerWaitOf(agentId: number): Promise<OwnerWait | null> {
  return one<OwnerWait>('select text, started_at from owner_waits where agent_id = $1 and ended_at is null', [agentId])
}

/** Снимает ожидание владельца, если оно стоит. Возвращает, было ли что снимать. */
export async function endOwnerWait(systemId: number, agentId: number, c: Q = { q, one }): Promise<boolean> {
  const row = await c.one<{ id: number }>('update owner_waits set ended_at = now() where agent_id = $1 and ended_at is null returning id', [agentId])
  if (row) await emit(systemId, 'owner_wait', { agent: agentId, wait: row.id, state: 'closed' }, c)
  return Boolean(row)
}
