# shift-tracker
A workforce scheduling application to manage 5x2 shift rotations, employee days off, and team availability.

## Configuração local
Copie `src/config.example.js` para `src/config.js` (ignorado pelo git), preencha `CALENDAR_ID` e `API_KEY` e abra `src/index.html`. Funcionários fixos e demais parâmetros ficam em `CONFIG` no `src/app.js`.

## Publicação no GitHub Pages
1. Em **Settings → Pages**, selecione **Source: GitHub Actions**.
2. Em **Settings → Secrets and variables → Actions**, crie os *secrets* `CALENDAR_ID` e `API_KEY` e, opcionalmente, a *variable* `COMPANY_NAME`.
3. Faça push na branch `main` (ou execute o workflow manualmente). O workflow `.github/workflows/pages.yml` roda os testes, gera `config.js` e publica a pasta `src`.

A chave de API fica visível no JavaScript publicado. No Google Cloud Console, restrinja-a à **Google Calendar API** e a referenciadores HTTP (`https://<usuario>.github.io/*`). O calendário precisa estar público para a chave funcionar.