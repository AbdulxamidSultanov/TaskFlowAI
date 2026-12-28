# План: фикс SQLITE_BUSY + чат, который реально меняет задачи (черновики из диалога)

## Context

1. **Баг:** «Применить всё» падает с `SQLITE_BUSY: database is locked`. Причина: `scripts/run.ts` запускает **два процесса** (next dev + notification-worker), каждый со своим соединением к SQLite; worker каждые 60с пишет напоминания (`db.transaction` в `deliverReminders`), publish держит свою транзакцию записи → конфликт двух writer'ов. `busy_timeout` не установлен нигде, поэтому конфликт убивает запрос мгновенно (500 INTERNAL_ERROR).
2. **Ожидание пользователя:** запрос в чате «разблокируй задачи / перенеси дедлайны на завтра» должен приводить к действию. Сейчас чат только отвечает текстом (говорит «у меня нет прав»), а черновики умеют менять только статусы — **перенос дедлайна вообще не поддержан**.

## Часть A. Фикс SQLITE_BUSY

1. **`src/db/index.ts`**: после `createClient` для `file:`-URL выполнить `PRAGMA busy_timeout = 5000` и `PRAGMA journal_mode = WAL` (idempotent; WAL уже включён — файлы -wal есть). Файр-энд-форжет `client.execute(...).catch(() => {})` — без top-level await.
2. **Новый helper `withDbRetry`** (в `src/db/index.ts`, экспорт): ловит `SQLITE_BUSY` (по `code` и по сообщению /database is locked/i), ретраит до 3 раз с бэкоффом 250/500/1000 мс. Применить:
   - `publishDrafts` (`src/lib/ai/task-drafts.ts`) — обернуть всю оркестрацию (повторный прогон безопасен: идемпотентность через `publishedTaskId`, no-op guard для статусов);
   - вызов `deliverReminders()` в `scripts/notification-worker.ts` (сейчас тик просто падает и ждёт следующего — ретрай делает тики устойчивыми).
3. **`src/lib/api/http.ts`**: `errorResponse` распознаёт SQLITE_BUSY → **503** `{code: "DATABASE_BUSY", message: "База данных занята; повторите через пару секунд"}` вместо 500.

## Часть B. Чат → черновики (в т.ч. новый тип `update_deadline`)

**Важно: миграция БД НЕ нужна** — `action_type` это plain text колонка (без CHECK в 0007), `suggested_deadline`/`target_task_id`/`suggested_reason` уже существуют. Работает и на локальной базе, и на Turso сразу.

1. **`src/db/schema.ts`**: только TS-enum `actionType` += `"update_deadline"` (без миграции).
2. **`src/lib/ai/task-generator.ts`**: новый `extractChatActions(context)` — тот же паттерн, что `generateStatusSuggestions` (config/retry/stripCodeFence/AiGenerationError, strict json_schema): вход = задачи пользователя в scope (до 30: id, title, status, requiresReview, dueDate) + последние ~10 сообщений диалога + today/timezone; выход `{actions: [{action: "update_status"|"update_deadline"|"create_task", taskId?, status?, deadline? "YYYY-MM-DD", reason?, newTask?: {title, description?, priority?, deadline?}}]}` (minItems 0 — пусто, если в сообщении нет намерения менять задачи). Mock/`AI_MOCK=1`/нет ключа → `{actions: []}`.
3. **`src/lib/ai/chat.ts`**: дополнить системный промпт — ассистент **умеет** предлагать изменения (статусы, сроки, новые задачи), которые станут карточками подтверждения; запрет говорить «у меня нет прав» — вместо этого подтверждать запрос и указывать на карточки.
4. **`src/lib/ai/task-drafts.ts`**: новый `proposeChatActions(user, {workspaceId, messages})`:
   - `requireWorkspaceMember(editableRoles)` → задачи через `taskScope` → `extractChatActions` → валидация: update_status — как в ревизии (proposable-статусы, no-op skip, requiresReview guard, blocked⇒reason); update_deadline — дата валидна (сегодня..+365 дней), `dateAtHour(date, tz)` 18:00, ≠текущего dueDate; create_task — title 2–240, дедуп по title, проект fallback (нет проектов → пропустить create-действия, не падать);
   - дедуп против существующих pending-предложений той же задачи+действия+значения; лимит 10 действий/сообщение; общий rate-limit 30/мин (pre-check);
   - вставка черновиков трёх типов; возврат `{batchId, mode, model, drafts}`.
5. **`publishDrafts`**: `applyStatusDraft` → `applyActionDraft` — новая ветка `update_deadline`: задача в scope/не в архиве → `updateTask(user, targetTaskId, {dueDate: ...})` (право `changeDeadline` проверится внутри), no-op при той же дате, пометка published + `publishedTaskId` (идемпотентно). API-форма ответа не меняется.
6. **`src/app/api/ai/conversations/[id]/messages/route.ts`**: после текстового ответа, если `getAiChatStatus().configured` и роль editable — `proposeChatActions(...).catch(() => ({drafts: []}))` → ответ `{userMessage, assistantMessage, model, mode, proposals}`. Чат никогда не ломается из-за extraction.
7. **Redux** (`types.ts`, `api.ts`): `AiTaskDraft.actionType` += `"update_deadline"`; `sendAiMessage` ответ += `proposals: AiTaskDraft[]`, `invalidatesTags` += `"AiTaskDraft"`.
8. **Чат UI** (`src/app/[locale]/(workspace)/ai-assistant/page.tsx`): под лентой сообщений блок «Предложения ИИ» из последнего ответа (`proposals` в локальном стейте): карточки «статус X → Y» / «дедлайн → дата» / «новая задача», кнопки «Применить» (`publish` одного черновика) / «Отклонить» (`reject`); после действия карточка исчезает (данные синхронно появляются в AI-воркспейсе — общий тег).
9. **i18n ×3** (`aiAssistant`): `proposalsTitle`, `proposalApply`, `proposalReject`, `proposalApplied`, `proposalRejected`, `deadlineLabel` — паритет ru/en/uz.
10. **Тесты** (`tests/integration.test.ts` + `tests/ai-chat.test.ts`):
    - `update_deadline`-черновик: publish меняет `dueDate`, идемпотентен, no-op при той же дате;
    - employee без права `changeDeadline` → ошибка прав;
    - нормализация действий: невалидный taskId/статус/дата отбрасываются, blocked без reason отбрасывается;
    - `AI_MOCK=1` → extraction возвращает пусто → чат отвечает, `proposals: []`;
    - BUSY-ретрай: unit `withDbRetry` на фейковом reject c SQLITE_BUSY.
11. **Docs**: раздел в `docs/ai-task-generator.md` (chat proposals + deadline drafts + BUSY behavior).

## Verification

1. `npm run typecheck`, `npm run lint`, `npm test` (40+новые), `npm run build`, `npm run test:production`.
2. E2E на disposable-БД (`AI_MOCK=1`): чат отвечает, proposals пусто; publish update_deadline-черновика меняет dueDate; идемпотентность.
3. На вашем живом сервере (`:3000`, локальная база — уже запущен): перезапуск не нужен (миграций нет), но код hot-reload подхватится; повторить ваш сценарий в чате: «разблокируй все блокированные задачи» → под ответом появятся карточки предложений → «Применить» → статус задачи реально меняется.
4. Проверка BUSY-фикса: параллельно «Применить всё» и тик worker'а — busy_timeout+ретраи; в ответах 503 DATABASE_BUSY вместо 500 при редком конфликте.

## Не делаю

- Turso не трогаю (миграций нет — чат-интеграция заработает на Turso при следующем деплое автоматически).
- Автономное применение без подтверждения — всё по-прежнему только через карточки «Применить».
