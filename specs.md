# Especificação Técnica para Geração de Código — Painel de Escala Semanal

## 1. Objetivo e Escopo do Código
Gerar uma aplicação web estática em **HTML5, CSS3 e JavaScript puro (ES6+)** — preferencialmente em um único arquivo `index.html` auto-contido (ou `index.html` + `styles.css` + `app.js` claramente separados) — que exiba uma escala semanal de funcionários lida diretamente da **Google Calendar API v3**.

A especificação cobre exclusivamente o código, estrutura de dados, lógica de domínio, renderização, automações de tela e resiliência. Detalhes de infraestrutura, hospedagem ou configuração externa de dispositivo/nuvem estão fora do escopo.

---

## 2. Variáveis de Configuração Centralizadas
No topo do script principal, expor um objeto `CONFIG` claro e documentado para ajuste rápido:

```javascript
const CONFIG = {
  CALENDAR_ID: "SEU_CALENDAR_ID@group.calendar.google.com",
  API_KEY: "SUA_GOOGLE_CALENDAR_API_KEY",
  TIMEZONE: "America/Bahia",
  LOCALE: "pt-BR",
  CYCLE_ANCHOR_MONDAY: "2026-11-30", // Segunda-feira inicial da Semana 1 do ciclo de 3 semanas
  POLL_INTERVAL_MS: 5 * 60 * 1000,   // Intervalo de consulta à API (5 minutos)
  SCROLL_SPEED_PX_PER_SEC: 24,       // Velocidade do scroll automático
  SCROLL_PAUSE_END_MS: 2000,         // Pausa ao atingir o fim antes de voltar ao topo
  SCROLL_PAUSE_START_MS: 1500,       // Pausa no topo antes de iniciar nova rolagem
  STORAGE_KEY_CACHE: "escala_painel_cache_v1",
  AVISOS_GERAIS: [
    // Array de strings curtas para avisos operacionais na tela
  ]
};
```

Permitir sobrescrever parâmetros via `URLSearchParams` quando útil em testes (ex.: `?autoscroll=false`, `?speed=40`, `?date=2026-12-05` para simular outra data/hora).

---

## 3. Contrato de Dados do Google Agenda e Parsing

### 3.1 Requisição HTTP
* Endpoint: `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CONFIG.CALENDAR_ID)}/events`
* Query params obrigatórios:
  * `key`: `CONFIG.API_KEY`
  * `singleEvents=true` (expande recorrências de 3 semanas e aplica exceções pontuais)
  * `orderBy=startTime`
  * `timeMin`: início da segunda-feira da **semana atual** (`00:00:00.000` no fuso configurado, convertido para ISO-8601)
  * `timeMax`: fim do domingo da **próxima semana** (`23:59:59.999` no fuso configurado, convertido para ISO-8601)

### 3.2 Formato Esperado do Título (`event.summary`)
* Padrão principal: `TURNO | Nome do Funcionário | Cargo/Função`
* Implementar parser tolerante a variações:
  * Dividir `summary` por `|`, fazendo `.trim()` em cada parte.
  * `turno`: parte 0 (se ausente, usar `"Turno"` ou `"Dia Todo"` quando for evento all-day).
  * `funcionario`: parte 1 (se ausente, usar `summary` completo).
  * `cargo`: parte 2 (se ausente, string vazia `""`).

### 3.3 Modelo Interno Normalizado (`EventoEscala`)
Cada evento retornado pela API deve ser normalizado para:

```javascript
{
  id: String,
  turno: String,          // Ex.: "Manhã", "Tarde", "Noite", "Folga"
  funcionario: String,    // Ex.: "Ana Souza"
  cargo: String,          // Ex.: "Atendimento"
  isAllDay: Boolean,      // true se event.start.date existir
  startDate: Date,        // Início do evento
  endDate: Date,          // Fim do evento
  horarioLabel: String,   // Ex.: "08:00 – 14:00" ou "Dia todo"
  dataChave: String,      // "YYYY-MM-DD" no fuso configurado
  rawSummary: String
}
```

---

## 4. Regras de Datas, Ciclo de 3 Semanas e "Trabalhando Agora"

### 4.1 Limites das Semanas
* Considerar a semana iniciando na **Segunda-feira** (`segunda` a `domingo`).
* **Semana Atual:** segunda-feira `00:00:00` até domingo `23:59:59` da data de referência atual.
* **Próxima Semana:** exatamente `+7 dias` sobre o intervalo da semana atual.

### 4.2 Cálculo do Ciclo de 3 Semanas
* Calcular a diferença em semanas inteiras entre a segunda-feira da semana exibida e a segunda-feira de `CONFIG.CYCLE_ANCHOR_MONDAY`.
* Fórmula: `((semanasDiff % 3) + 3) % 3` -> mapeia para `1`, `2` ou `3` (`Semana 1 de 3`, `Semana 2 de 3`, `Semana 3 de 3`).
* Exibir o número da semana do ciclo tanto para a Semana Atual quanto para a Próxima Semana.

### 4.3 Lógica de "Trabalhando Agora"
* Filtrar eventos do dia de hoje (`dataChave === hojeChave`) onde:
  * `isAllDay === false`
  * Turno não seja ausência/folga (ex.: ignorar case-insensitive `folga`, `férias`, `ferias`, `atestado`, `ausente`)
  * `agora >= evento.startDate && agora <= evento.endDate`
* Ordenar por `startDate` ascendente e depois por `funcionario` alfabético.

---

## 5. Estrutura Visual e Layout do Painel

O layout deve ser projetado para visualização em monitor/TV em modo paisagem, alto contraste, tipografia legível à distância e sem necessidade de clique ou teclado.

### 5.1 Cabeçalho Superior
* **Relógio e data atual:** data completa/curta em `pt-BR` + relógio em tempo real (`HH:MM:SS`) atualizado a cada `1000ms`.
* **Indicador de ciclo:** badge exibindo o ciclo da semana atual (ex.: `Ciclo: Semana 1 de 3`).
* **Avisos gerais:** renderizar `CONFIG.AVISOS_GERAIS` quando houver itens; se vazio, ocultar ou exibir estado neutro discreto.
* **Status de sincronização:** indicador discreto com horário da última atualização bem-sucedida e aviso visual sutil caso esteja exibindo dados em cache por falha de rede.

### 5.2 Seção "Trabalhando Agora"
* Barra/bloco de destaque mostrando os cards ou chips dos funcionários ativos no horário atual.
* Cada item deve exibir: **Nome**, **Cargo/Função**, **Turno** e **Horário de início e fim** (`horarioLabel`).
* Caso nenhum funcionário esteja ativo no momento, exibir mensagem clara de fallback (ex.: `Nenhum turno em andamento neste horário`).

### 5.3 Grade Semanal — Duas Visões Empilhadas
Organizar a área principal em duas seções verticais:

1. **Semana Atual (Destaque Principal — Superior):**
   * Maior destaque visual (borda/cabeçalho realçado, maior densidade de contraste).
   * 7 colunas: **Segunda**, **Terça**, **Quarta**, **Quinta**, **Sexta**, **Sábado**, **Domingo** (com a data `DD/MM` e destaque especial na coluna correspondente ao dia de hoje).

2. **Próxima Semana (Visão Secundária — Inferior):**
   * Visual mais contido e compacto para não competir com a semana atual, mantendo legibilidade.
   * 7 colunas: **Segunda** a **Domingo** com respectivas datas `DD/MM` e indicação do ciclo (`Ciclo: Semana X de 3`).

### 5.4 Card de Evento Dentro de Cada Coluna do Dia
Dimensionado para acomodar confortavelmente **4 a 6 eventos por coluna** com scroll automático quando exceder a altura da coluna:
* **Nome do funcionário** (destaque principal do card)
* **Cargo/Função**
* **Turno** (com estilização/cor distinta por turno via mapa de cores configurável, ex.: Manhã, Tarde, Noite, Folga)
* **Horário de início e fim** (ex.: `08:00 – 14:00`)

---

## 6. Scroll Automático, Polling e Resiliência

### 6.1 Scroll Automático em Containers
* Implementar um controlador de auto-scroll reutilizável aplicado aos containers com overflow vertical (ex.: colunas dos dias e/ou seções da grade).
* Só rolar se `element.scrollHeight > element.clientHeight + 2`.
* Ao chegar ao final (`scrollTop + clientHeight >= scrollHeight - 1`): pausar por `CONFIG.SCROLL_PAUSE_END_MS`, resetar suavemente ou para `scrollTop = 0`, pausar por `CONFIG.SCROLL_PAUSE_START_MS` e repetir.
* Usar `requestAnimationFrame` calculando delta de tempo (`dt`) para velocidade constante independentemente da taxa de atualização do monitor.

### 6.2 Polling e Prevenção de Flicker
* Executar busca inicial imediata no `DOMContentLoaded` e repetir a cada `CONFIG.POLL_INTERVAL_MS`.
* Comparar assinatura dos dados recebidos (ex.: hash/JSON normalizado dos eventos) com os dados atualmente renderizados; só atualizar o DOM quando houver mudança real ou mudança de dia/hora relevante para "Trabalhando agora".

### 6.3 Cache em `localStorage` e Tolerância a Falhas
* Sempre que a chamada à Google Calendar API retornar `200 OK` com dados válidos, salvar `{ timestamp: Date.now(), events: normalizedEvents }` em `CONFIG.STORAGE_KEY_CACHE`.
* Se o `fetch` falhar (sem internet, timeout, erro HTTP):
  1. Tentar ler dados salvos no `localStorage`.
  2. Se existirem, renderizá-los normalmente e sinalizar modo offline/cache com a data/hora da última sincronização.
  3. Nunca limpar a tela ou exibir tela branca/erro fatal se houver dados anteriores disponíveis.

---

## 7. Critérios de Qualidade do Código Gerado
* Zero dependências externas obrigatórias (sem frameworks pesados ou CDNs de UI).
* Código modular em JavaScript bem estruturado (funções puras para datas, ciclo de 3 semanas, parsing de eventos e filtro de ativos; funções dedicadas de renderização e auto-scroll).
* CSS responsivo para Full HD (`1920x1080`) e resoluções próximas, com variáveis CSS (`:root`) para cores, fontes, espaçamentos e cores por turno.
* Tratamento seguro de strings ao inserir no DOM (`textContent` por padrão; escapar HTML se usar template strings).