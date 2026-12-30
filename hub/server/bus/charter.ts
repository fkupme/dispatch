import { type Sys, LAUNCH_STAGE, OWNER_SETTINGS, SETTINGS, charterSections, charterShort, setting } from './core'
import { launchStage } from './launch'

/**
 * Действующий устав для агента: сначала все настройки механики с пометкой, откуда значение,
 * потом JSON в том виде, в каком его принимает hub charter set. В JSON попадают только заданные
 * настройки: иначе после отправки обратно умолчания стали бы считаться заданными. Настроек владельца в JSON нет:
 * оркестратор их не меняет, и хаб отклонил бы такой устав.
 */
export function charterText(sys: Sys): string {
  const stored = Object.entries(sys.settings ?? {}).filter(([, v]) => v !== null)
  const lines = ['Настройки механики, действующие значения:']
  for (const [key, { about }] of Object.entries(SETTINGS)) {
    const raw = sys.settings?.[key]
    const value = setting(sys, key)
    const given = raw !== undefined && raw !== null
    const valid = given && Number(raw) === value
    const mark = valid ? (OWNER_SETTINGS.includes(key) ? 'задано владельцем' : 'задано уставом') : given ? `умолчание: заданное ${JSON.stringify(raw)} не годится, нужно число больше нуля` : 'умолчание'
    lines.push(`- ${key} = ${value} (${mark}) — ${about}`)
  }
  lines.push(
    `- ${LAUNCH_STAGE} = ${launchStage(sys)} (${sys.settings?.[LAUNCH_STAGE] ? 'задано владельцем' : 'умолчание'}) — кто может назвать себя команде: leads — оркестратор, лиды и служебные, all — все; меняет только владелец`,
  )
  const unknown = stored.map(([key]) => key).filter((key) => !(key in SETTINGS) && key !== LAUNCH_STAGE)
  if (unknown.length) lines.push(`Хаб таких настроек не знает и не использует: ${unknown.join(', ')}.`)

  const { short: _short, sections, actions: rawActions, settings: _settings, ...rest } = sys.charter ?? {}
  const actions = rawActions && typeof rawActions === 'object' && !Array.isArray(rawActions) ? rawActions : {}
  lines.push('')
  if (!charterShort(sys)) lines.push('Короткого имени нет: дашборд показывает полное название системы.')
  if (!charterSections(sys).length) lines.push('Разделы не заданы: хаб принимает любые названия.')
  if (!Object.keys(actions).length) lines.push('Виды действий не заданы: любое действие в карточке «да» считается необратимым.')
  lines.push(
    'Устав. Поправь и отправь обратно: hub charter set \'<JSON>\'. Можно прислать только изменённые части; sections и actions заменяются целиком.',
    'Чтобы задать настройку, впиши её в settings, чтобы вернуть умолчание, впиши null.',
    `Настройки ${OWNER_SETTINGS.join(' и ')} через устав не меняются: попроси владельца командой hub launch-request.`,
    JSON.stringify(
      { short: charterShort(sys), sections: Array.isArray(sections) ? sections : [], actions, settings: Object.fromEntries(stored.filter(([key]) => !OWNER_SETTINGS.includes(key))), ...rest },
      null,
      2,
    ),
  )
  return lines.join('\n')
}
