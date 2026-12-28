# Локальный запуск TaskFlowAI

Инструкция для запуска проекта на своей машине. Для работы нужны Node.js и npm.

## Требования

- Node.js 20 или новее (рекомендуется 22)
- npm 10+
- Git

## 1. Клонирование

```bash
git clone https://github.com/AbdulxamidSultanov/TaskFlowAI.git
cd TaskFlowAI
git switch perf/taskflow-queries
```

## 2. Установка зависимостей

```bash
npm install
```

## 3. Переменные окружения

```bash
cp -n .env.example .env.local
```

Для локальной файловой базы дополнительные переменные не нужны. При желании задайте
свой секрет для подписи сессионных cookie:

```env
AUTH_SECRET=любая-длинная-случайная-строка
```

Сгенерировать секрет:

```bash
openssl rand -hex 32
```

Для AI Task Generator добавьте серверный ключ OpenAI-совместимого провайдера:

```env
AI_API_KEY=<ключ>
AI_BASE_URL=https://openrouter.ai/api/v1
AI_MODEL=openai/gpt-4.1-mini
```

Без ключа генератор работает в помеченном демо-режиме на mock-ответах. Подробнее:
[`ai-task-generator.md`](ai-task-generator.md).

## 4. База данных

Для разработки укажите в `.env.local` локальный файл и уберите из этого файла `DATABASE_AUTH_TOKEN`.

```env
DATABASE_URL=file:./.data/taskflow.db
```

После выгрузки переменных из Vercel проверьте адрес заново. Переменные терминала имеют приоритет над файлами. Из корня проекта выполните проверку без вывода удалённого адреса или токена.

```bash
node --env-file=.env.local -e "console.log(process.env.DATABASE_URL === 'file:./.data/taskflow.db' ? 'OK' : 'STOP')"
```

При `STOP` исправьте окружение. При `OK` в том же терминале выполните `npm run db:migrate`. Для существующего локального файла миграция создаёт резервную копию в `.data/backups/`. Перезапустите dev-сервер после смены базы.

Только для пустой тестовой базы выполните `npm run db:seed`, если нужны демоаккаунты. **Команды `db:seed`, `db:setup` и `db:reset` удаляют данные.** Для обновления схемы достаточно миграции.

## 5. Запуск

```bash
npm run dev -- --port 3000
```

Откройте [http://localhost:3000](http://localhost:3000). Корень сразу перенаправит на
страницу входа, а после авторизации — на dashboard.

## Демо-доступ

| Роль | Email | Пароль |
|---|---|---|
| Администратор / владелец workspace | `demo@taskflow.ai` | `Demo1234!` |
| Сотрудники отделов | например, `timur.aliev@mayak.example` | `Password123!` |

[Все аккаунты веб-студии «Маяк»](test-accounts.md).

## Полезные команды

```bash
npm run dev            # dev-сервер
npm run build          # production-сборка
npm run start          # запуск production-сборки
npm run lint           # ESLint
npm run typecheck      # проверка TypeScript
npm run db:generate    # миграция из изменений схемы
npm run db:migrate     # применить миграции
npm run db:seed        # пересоздать демо-данные
npm run db:studio      # Drizzle Studio
```

## Подключение удалённой Turso-базы (опционально)

Локально можно работать не с файлом, а с удалённой libSQL/Turso-базой:

```env
DATABASE_URL=libsql://<database>-<account>.turso.io
DATABASE_AUTH_TOKEN=<token>
```

Перед миграцией проверьте целевую базу и создайте её снимок. В Bash задайте подтверждение только для одного запуска `CONFIRM_REMOTE_MIGRATION=1 npm run db:migrate`. Не запускайте демо-заполнение на рабочей базе. В Vercel разделяйте переменные Preview и Production.

## Проверка перед коммитом

```bash
npm run typecheck
npm run lint
npm run build
```

## Частые проблемы

### Порт 3000 занят

```bash
npm run dev -- --port 3001
```

### После `npm run build` dev-сервер ведёт себя странно

Остановите dev-сервер, удалите `.next` и запустите снова:

```bash
rm -rf .next
npm run dev -- --port 3000
```

### База повреждена или нужна чистая

Сначала сохраните копию. Сброс удаляет `.data/taskflow.db`. Проверьте, что выбран именно этот локальный файл.

```bash
npm run db:reset
```

### Не работает вход после смены `AUTH_SECRET`

Старые cookie подписаны прежним секретом. Очистите cookie сайта или войдите в другом
приватном окне.

## Структура окружения

- `.env.local` — локальные секреты, в Git не попадает.
- `.env.example` — шаблон переменных.
- `.data/` — локальная SQLite-база, в Git не попадает.
- `drizzle/` — SQL-миграции, коммитятся в репозиторий.

## Фоновый процесс и production

`npm run dev` запускает веб-приложение и обработчик напоминаний. Остановка команды завершает оба процесса. `npm run start` делает то же для production-сборки и требует AUTH_SECRET длиной минимум 32 символа. DATABASE_URL одинаков для runtime, seed и CLI. Для удалённых миграций сначала сделайте snapshot у провайдера, затем задайте CONFIRM_REMOTE_MIGRATION=1.

Вложения требуют постоянного каталога FILE_STORAGE_PATH (по умолчанию `.data/uploads`); резервируйте его вместе с БД при остановленной записи. Worker должен работать с той же базой, что и приложение. На serverless его запускают отдельным сервисом.

См. [time-management.md](time-management.md) для сценариев и ограничений.
