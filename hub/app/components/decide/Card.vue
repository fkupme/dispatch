<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { dur, minutesBetween, when } from '~/utils/format'
import { capital, firstWord, uid, useDecide, yesText } from './-useDecide'

// Карточка решения. У неё четыре вида: выбор варианта, «да» на названное действие, подтверждение допущения
// и временное решение команды. После ответа вместо кнопок показан путь ответа.
const props = defineProps<{ decision: BoardDecision }>()
const { sys, offline, name, systemName, assumption } = useBoard()
const { now, sure, busy, orchName, applied, choice, primary, yes, cancel } = useDecide()

const d = computed(() => props.decision)
const temp = computed(() => d.value.kind === 'temp')
const returned = computed(() => d.value.status === 'returned')
const waitsOwner = computed(() => d.value.status === 'open' || d.value.status === 'provisional')
const orch = computed(() => orchName(d.value))
// Пока исход просьбы об отмене неизвестен, сервер новых ответов по решению не принимает.
const locked = computed(() => offline.value || busy.value || d.value.cancel === 'sent')

const asker = computed(() => (temp.value ? `решение ${name(d.value.from)}, ${when(d.value.at, now.value)}` : `спрашивает ${name(d.value.from)}`))

/** Карточка подтверждает допущение верхней ступени: у неё свои тексты, а вместо фактов — что придётся переделать. */
const assumes = computed(() => d.value.assumption !== null)
const assumed = computed(() => assumption(d.value.assumption))

const picked = computed(() => choice(d.value))
const primaryLabel = computed(() => {
  const k = picked.value
  if (temp.value) return k && k !== applied(d.value) ? `Переиграть на «${k}»` : 'Оставить как есть'
  return `${returned.value ? 'Всё равно утвердить' : 'Утвердить'}${k ? ` «${k}»` : ''}`
})

const yesLabel = computed(() => yesText(d.value))
/** Подпись главной кнопки «да»: перед необратимым второй вопрос («Точно удалить? Вернуть нельзя»), после возврата — «Всё равно влить». */
const yesButton = computed(() => {
  if (sure.value === uid(d.value)) return `Точно ${firstWord(yesLabel.value).toLowerCase()}? ${capital(d.value.undoNote ?? 'вернуть нельзя')}`
  return returned.value ? `Всё равно ${yesLabel.value.toLowerCase()}` : yesLabel.value
})
</script>

<template>
  <div class="dc">
    <header class="dh">
      <p class="dm">
        <!-- В шапке карточки система названа полностью, короткое название — для тесных строк очереди. -->
        <span v-if="sys === 'all'" class="sysn">{{ systemName(d.system) }}</span><span>{{ d.key }}</span><UiRefLink v-if="d.task" :id="d.task" :system="d.system" /><span>{{ asker }}</span>
        <span v-if="d.kind === 'ask' && waitsOwner" class="wt">ждёт {{ dur(minutesBetween(d.at, now)) }}</span>
      </p>
      <h1 tabindex="-1">{{ d.question }}</h1>
      <p v-if="d.context" class="ctx">{{ d.context }}</p>
    </header>

    <template v-if="d.status === 'approved'">
      <DecideRoad :decision="d" />
      <DecideChain :decision="d" />
    </template>

    <!-- Карточку закрыли вместе с допущением: отвечать не на что, кнопок нет. -->
    <div v-else-if="d.status === 'withdrawn'" class="solved bk">
      <UiIc name="cancel" />
      <div>
        <b>Отозвано, отвечать не нужно</b>
        <p>Допущение записали по ошибке. Причина: {{ d.note }}</p>
      </div>
    </div>

    <template v-else>
      <div v-if="returned" class="solved bk">
        <UiIc name="wait" />
        <!-- Отзыв доставленного уточнения сервер проводит просьбой об отмене, в макете этого шага нет. -->
        <div v-if="d.cancel === 'sent'">
          <b>Отмена отправлена</b>
          <p>{{ orch }} ответит, удалось ли остановить.</p>
        </div>
        <div v-else>
          <b>{{ assumes ? 'Вы ответили, как правильно' : 'Вернули на уточнение' }}</b>
          <p v-if="d.note">«{{ d.note }}»</p>
        </div>
        <button v-if="d.cancel !== 'sent'" class="bt" type="button" data-k="cx" :disabled="locked" @click="cancel([d])"><UiIc name="undo" />Отозвать</button>
      </div>

      <template v-if="assumes">
        <p v-if="!returned && d.ifSilent" class="tmp"><UiIc name="wait" />{{ d.ifSilent }}</p>
        <DecideHits v-if="assumed?.touches.length" :assumption="assumed" />
        <DecideBar :decision="d">
          <button class="bt big you" type="button" data-k="ap" :disabled="locked" @click="yes(d)">{{ returned ? 'Всё-таки подтвердить' : 'Подтвердить' }}</button>
        </DecideBar>
      </template>

      <template v-else-if="d.kind === 'yes'">
        <dl class="facts">
          <div v-for="(f, i) in d.facts" :key="i">
            <dt>{{ f.label }}</dt>
            <dd>{{ f.value }}</dd>
          </div>
          <div>
            <dt>Вид действия</dt>
            <dd v-if="d.action">{{ d.action }}, <b v-if="d.irreversible">необратимо</b><template v-else>обратимо</template> по уставу системы</dd>
            <dd v-else><b v-if="d.irreversible">Необратимо</b><template v-else>Обратимо</template> по уставу системы</dd>
          </div>
          <div v-if="d.undoNote">
            <dt>Если передумаете</dt>
            <dd :class="{ hardt: d.irreversible }">{{ d.undoNote }}</dd>
          </div>
          <div>
            <dt>Выполнит</dt>
            <dd>{{ orch }}, после вашего «да»</dd>
          </div>
        </dl>
        <DecideBar :decision="d">
          <button class="bt big" :class="d.irreversible ? 'hard' : 'you'" type="button" :data-k="`yy-${uid(d)}`" :disabled="locked" @click="yes(d)">
            {{ yesButton }}
          </button>
        </DecideBar>
      </template>

      <template v-else>
        <p v-if="d.ifSilent" class="tmp"><UiIc v-if="!temp" name="wait" />{{ d.ifSilent }}</p>
        <DecideOptions :decision="d" />
        <DecideBar :decision="d">
          <button class="bt big you" type="button" data-k="ap" :disabled="locked || !picked" @click="primary(d)">{{ primaryLabel }}</button>
        </DecideBar>
        <DecideChain :decision="d" />
      </template>
    </template>
  </div>
</template>
