# Cloudflare Pages через GitHub Actions

GitHub Actions устанавливает зависимости, собирает сайт и проверяет библиотеку и приложение. Cloudflare Pages получает готовый артефакт без повторной сборки. Разбор Markdown, карточки и связи выполняются в браузере.

В публикацию входит только демонстрационный workspace из `workspaces/notes/sample/`. Остальные локальные заметки в Git и `dist/` не входят.

## Настройка

1. Создайте проект Cloudflare Pages с именем `smdn-cards` в режиме Direct Upload. Если проект уже подключён к Git, отключите автоматические production- и preview-сборки в Cloudflare, чтобы публикация выполнялась одним pipeline.
2. В GitHub → Settings → Secrets and variables → Actions добавьте:

   | Secret | Значение |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | Токен Cloudflare с разрешением `Account / Cloudflare Pages / Edit` для нужного аккаунта |
   | `CLOUDFLARE_ACCOUNT_ID` | ID аккаунта Cloudflare |

3. Для подключения Google Drive добавьте в **Variables** переменную репозитория `GOOGLE_CLIENT_ID` с публичным OAuth Web Client ID из tasklens. Также поддерживается `VITE_GOOGLE_CLIENT_ID`. В проекте Google включите Drive API, разрешите scope Drive и добавьте `https://smdn-cards.pages.dev` (либо свой домен) в Authorized JavaScript origins этого клиента; подробности — в [README](README.md#google-drive). Переменная нужна на этапе сборки в GitHub, задавать её в Cloudflare не требуется. Без неё опубликованный пример продолжает работать, кнопка подключения отключена.
4. Отправьте изменения в `master` или запустите workflow **Cards checks and deployment** вручную из этой ветки.

Исходная ветка GitHub — `master`. Команда Wrangler публикует в ветку Pages `main`, указанную при первоначальной настройке проекта: имена этих веток независимы. Проект Pages должен использовать `main` как production-ветку; параметр `--branch=main` в workflow относится к Cloudflare, а не к GitHub.

Проект и выходная папка `examples/cards/dist` заданы в корневом `wrangler.jsonc`. Если выбрано другое имя проекта, измените его там и в команде публикации `.github/workflows/cards.yml`.

Команду сборки в Cloudflare задавать не требуется: публикация выполняется через Wrangler из GitHub Actions. Node.js 22 задан в `.node-version`, версии Actions и Wrangler закреплены в workflow.

## Pipeline

- Pull request запускает сборку, проверки типов и тесты. Секреты Cloudflare ему не передаются; preview-публикация для PR не настроена.
- Изменения `master` запускают те же проверки, затем отдельное задание скачивает прошедший проверки артефакт `cards-dist` и публикует его в Pages.
- Ручной запуск также проверяет выбранную ветку, а публикация разрешена только для `master`.

Workflow реагирует на изменения библиотеки, приложения и файлов сборки. В `build` нет секретов Cloudflare; они используются только в `deploy`. Сборка не зависит от GitHub Actions — её можно запустить локально:

```sh
node scripts/build-pages.mjs
```

Скрипт устанавливает зависимости и собирает сначала `smdn-lib`, затем `cards`. Для выполнения проверок:

```sh
npm --prefix smdn-lib run check
npm --prefix examples/cards run check
```

## Работа опубликованного приложения

Главная страница автоматически открывает `cards.md`. Прямая ссылка имеет вид `/index.html?file=cards.md#Имя%20карточки`; серверные маршруты для документов не требуются. `_headers` задаёт политику загрузки ресурсов и кэширования.

`storage.json` выбирает `StaticFileStore`: файлы и их версии перечислены в `workspace/manifest.json`, содержимое загружается обычными HTTP GET. Опубликованный пример доступен только для чтения; вкладка Markdown позволяет читать и копировать исходник. Сохранение отключено.

Локальный запуск `npm start` выбирает `HttpFileStore` и поддерживает редактирование, проверку конфликтов и обновление внешних изменений. Код интерфейса в обоих случаях одинаковый.

Кнопка «Google Drive» подключает личный workspace с чтением и сохранением прямо из браузера. Выбранная папка и её файлы не входят в опубликованный артефакт. Настройки OAuth берутся из `google.json`, созданного при сборке; краткоживущий токен сохраняется в `sessionStorage` текущей вкладки до истечения срока или отключения Drive. Приватные фото не требуют публичных ссылок. Сохранённый адрес с `drive=<ID>` автоматически открывается при действующей сессии; иначе пользователь сначала входит в Google.

После сборки сайт можно проверить любым статическим HTTP-сервером:

```sh
python3 -m http.server 4188 --directory examples/cards/dist
```
