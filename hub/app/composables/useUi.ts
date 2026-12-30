/** Мелкое общее состояние интерфейса: раскрытые оригиналы сообщений и всплывающее уведомление. */
export function useUi() {
  /** Какие оригиналы сообщений раскрыты: номер сообщения → да. */
  const openOriginals = useState<Record<number, boolean>>('openOriginals', () => ({}))
  const toast = useState<{ text: string; undo: boolean } | null>('toast', () => null)

  // Действие отмены не кладём в общее состояние: функции в нём не сериализуются.
  const holder = useUndoHolder()

  /** Показывает уведомление. undo — что сделать по кнопке «Отменить». */
  function showToast(text: string, undo?: () => unknown): void {
    holder.fn = undo ?? null
    if (holder.timer) clearTimeout(holder.timer)
    toast.value = { text, undo: Boolean(undo) }
    holder.timer = setTimeout(() => (toast.value = null), undo ? 9000 : 4000)
  }

  async function runUndo(): Promise<void> {
    const fn = holder.fn
    holder.fn = null
    toast.value = null
    if (fn) await fn()
  }

  const hideToast = () => (toast.value = null)

  return { openOriginals, toast, showToast, runUndo, hideToast }
}

const undoHolder: { fn: (() => unknown) | null; timer: ReturnType<typeof setTimeout> | null } = { fn: null, timer: null }
const useUndoHolder = () => undoHolder
