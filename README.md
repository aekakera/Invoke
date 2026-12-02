# Invoke

Голосовой ассистент для Windows. Вызывается по имени, читает файлы и помогает с задачами в браузере.

![Окно Invoke](docs/widget.png)

## Подключение

1. Запустите `Invoke-Setup-1.9.0.exe`. При обновлении установщик сохраняет профиль.
2. В **Настройки → API** выберите **Cloud.ru · GigaChat 4** и вставьте ключ Foundation Models. [Как получить ключ](https://cloud.ru/docs/foundation-models/ug/topics/api-ref__authentication)
3. В **Настройки → Голос** задайте имя и выберите Fish Audio или GigaASR. Для GigaASR нужен доступ к модели по тому же ключу Cloud.ru. Озвучку выполняет Fish Audio.

При активации по имени выбранный сервис получает речевые фрагменты до распознавания обращения. Ключи из настроек шифрует Windows.

## Примеры

- «Инвок, открой Блокнот и напечатай там Привет». Сочетание Ctrl + Alt + Space открывает микрофон из другого окна.
- Приложите через **+** PDF, Word, текст или изображение и задайте вопрос. У скана PDF обрабатывается первая страница.
- Включите **Агент** и попросите найти инструкцию на сайте. Invoke открывает страницы и добавляет прочитанные источники к ответу. Esc прерывает задачу.

В автоматическом режиме локальная Qwen обрабатывает изображения и выбранные файлы, если модель установлена. Положите `Qwen3.5-4B.gguf`, `mmproj.gguf` и папку `runtime` с `llama-server.exe` в папку локальной модели из настроек API. [Qwen 3.5 4B](https://huggingface.co/Qwen/Qwen3.5-4B) · [llama.cpp для Windows](https://github.com/ggml-org/llama.cpp/releases/tag/b11387)

## Сборка

Нужны Node.js 24 и pnpm 11.25.

```powershell
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm start
pnpm test
pnpm test:desktop
pnpm package:win
```

Установщик появится в папке `release`.
