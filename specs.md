# Especificação Técnica para Geração de Código — Painel de Escala Semanal

## 1. Objetivo e Escopo do Código
Gerar uma aplicação web estática em **HTML5, CSS3 e JavaScript puro (ES6+)** — preferencialmente em um único arquivo `index.html` auto-contido (ou `index.html` + `styles.css` + `app.js` claramente separados) — que exiba uma escala semanal de funcionários lida diretamente da **Google Calendar API v3**.

A especificação cobre exclusivamente o código, estrutura de dados, lógica de domínio, renderização, automações de tela e resiliência. Detalhes de infraestrutura, hospedagem ou configuração externa de dispositivo/nuvem estão fora do escopo, exceto a preparação para o GitHub Pages (seção 2.1).

---

## 2. Variáveis de Configuração Centralizadas
No topo do script principal, expor um objeto `CONFIG` claro e documentado para ajuste rápido:

```javascript
const CONFIG = {
  CALENDAR_ID: "SEU_CALENDAR_ID@group.calendar.google.com",
  API_KEY: "SUA_GOOGLE_CALENDAR_API_KEY",
  COMPANY_NAME: "Nome da Empresa", // Nome exibido no painel e na aba do navegador
  ROSTER: ["Iurick", "Raquel", "Erick", "Natalice"], // Funcionários fixos
  TIMEZONE: "America/Bahia",
  LOCALE: "pt-BR",
  POLL_INTERVAL_MS: 5 * 60 * 1000,   // Intervalo de consulta à API (5 minutos)
  SCROLL_SPEED_PX_PER_SEC: 24,       // Velocidade do scroll automático
  SCROLL_PAUSE_END_MS: 2000,         // Pausa ao atingir o fim antes de voltar ao topo
  SCROLL_PAUSE_START_MS: 1500,       // Pausa no topo antes de iniciar nova rolagem
  STORAGE_KEY_CACHE: "escala_painel_cache_v1"
};
```

Permitir sobrescrever parâmetros via `URLSearchParams` quando útil em testes (ex.: `?autoscroll=false`, `?speed=40`, `?date=2026-12-05` para simular outra data/hora).

### 2.1 Publicação no GitHub Pages
* A aplicação deve funcionar como site estático servido a partir de qualquer subcaminho (ex.: `https://usuario.github.io/shift-tracker/`): todos os recursos são referenciados por caminhos relativos (`./styles.css`, `./config.js`, `./app.js`).
* `CALENDAR_ID` e `API_KEY` não são versionados. O `CONFIG` mantém valores de exemplo, e o arquivo `config.js` (ignorado pelo git; modelo em `config.example.js`) define `window.APP_CONFIG`, cujas chaves sobrescrevem as de `CONFIG` (`Object.assign`). O `config.js` é carregado antes de `app.js`.
* O workflow `.github/workflows/pages.yml` (push na `main` ou execução manual) roda os testes, gera `config.js` a partir dos *secrets* `CALENDAR_ID` e `API_KEY` e da *variable* opcional `COMPANY_NAME`, e publica a pasta `src` via GitHub Actions.
* A chave de API fica visível no site publicado; deve ser restrita à Google Calendar API e a referenciadores HTTP do domínio do Pages, e o calendário deve ser público.

---

## 3. Contrato de Dados do Google Agenda e Parsing

### 3.1 Requisição HTTP
* Endpoint: `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CONFIG.CALENDAR_ID)}/events`
* Query params obrigatórios:
  * `key`: `CONFIG.API_KEY`
  * `singleEvents=true` (expande recorrências de 3 semanas e aplica exceções pontuais)
  * `orderBy=startTime`
  * `timeMin`: início do domingo da **semana atual** (`00:00:00.000` no fuso configurado, convertido para ISO-8601)
  * `timeMax`: início do domingo após a **próxima semana** (`00:00:00.000` no fuso configurado, limite exclusivo, convertido para ISO-8601)
* Consultar todas as páginas retornadas antes de considerar a escala completa.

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
* Considerar a semana iniciando no **Domingo** (`domingo` a `sábado`).
* **Semana Atual:** domingo `00:00:00` até sábado `23:59:59` da data de referência atual.
* **Próxima Semana:** exatamente `+7 dias` sobre o intervalo da semana atual.

### 4.2 Lógica de "Trabalhando Agora"
* Ignorar eventos de aviso (título iniciado pela tag `[Aviso]`, ver 4.4).
* Filtrar eventos que ocorram no dia de hoje onde:
  * `isAllDay === false`
  * Turno não seja ausência/folga (ex.: ignorar case-insensitive `folga`, `férias`, `ferias`, `atestado`, `ausente`)
  * `agora >= evento.startDate && agora <= evento.endDate`
* Ordenar por `startDate` ascendente e depois por `funcionario` alfabético.

### 4.3 Roster e folgas
* Comparar nomes dos eventos com `CONFIG.ROSTER`, ignorando diferenças de caixa e espaços excedentes.
* Para cada dia consultado, mostrar um card de **Folga** para cada funcionário fixo sem evento nesse dia. Eventos que abrangem mais de um dia contam em todos os dias abrangidos.
* Exibir eventos de pessoas fora do roster com cor diferenciada e identificação de **Temporário**.
* Não inferir folgas em dias sem cobertura de uma consulta concluída ou de cache com período de cobertura conhecido.

### 4.6 Férias e Atestado
* Eventos com título iniciado por `[Férias]` ou `[Atestado]` (sem distinção de maiúsculas/minúsculas e de acento) representam a ausência de um funcionário: `[Férias] Nome` ou `[Atestado] Nome | Cargo`. O nome do funcionário é o texto após a tag.
* Cada evento gera um card no dia (eventos de vários dias valem em todos os dias abrangidos), no lugar do card de folga, com cor própria: azul para **Férias** e vermelho para **Atestado**. O rótulo ("Férias" ou "Atestado") ocupa o lugar do horário de trabalho.
* Funcionários em férias ou atestado não aparecem em "Trabalhando agora" e não recebem card de folga adicional. Nomes fora do roster seguem as regras de temporário.

### 4.4 Avisos
* Um evento é um aviso quando o título começa com a tag `[Aviso]` (sem distinção de maiúsculas e minúsculas, ignorando espaços iniciais). O texto exibido é o restante do título, sem a tag e sem separadores iniciais (`:`, `-`, `–`, `|`).
* O painel de avisos exibe apenas os avisos que ocorrem no dia corrente (eventos de vários dias contam em todos os dias abrangidos), ordenados por início e depois por texto.
* Eventos de aviso não são considerados em "Trabalhando agora" nem nas grades semanais (inclusive para o cálculo de folgas).

### 4.5 Feriados
* Um evento é um feriado quando o título começa com a tag `[Feriado]` (sem distinção de maiúsculas e minúsculas). O nome exibido é o restante do título, sem a tag e sem separadores iniciais; se vazio, exibir `Feriado`.
* Nos dias abrangidos por um feriado, a coluna do dia mostra **somente** um card de feriado que ocupa todo o espaço do dia, com destaque de cor próprio. Nenhum turno, folga ou temporário é exibido nesse dia.
* Em dias de feriado, "Trabalhando agora" não lista funcionários. Eventos de feriado nunca são tratados como funcionários, avisos ou turnos.

---

## 5. Estrutura Visual e Layout do Painel

O layout deve ser projetado para visualização em monitor/TV em modo paisagem, alto contraste, tipografia legível à distância e sem necessidade de clique ou teclado.
* Aumentar em 25% os tamanhos de fonte de todos os elementos, exceto o título principal no topo da tela.

### 5.1 Cabeçalho Superior
* Exibir o título `Escala - ${CONFIG.COMPANY_NAME}` no painel e usar o mesmo texto como título da aba do navegador.
* Destacar o título no desktop sem aumentar a altura necessária para o cabeçalho.
* Não exibir ícone de marca, texto auxiliar de operação ou indicadores de ciclo em nenhum painel.
* **Relógio e data atual:** relógio em tempo real (`HH:MM:SS`) atualizado a cada `1000ms`, data completa em `pt-BR` e dia da semana com destaque tipográfico equivalente ao relógio.
* **Status de sincronização:** indicador discreto com horário da última atualização bem-sucedida e aviso visual sutil caso esteja exibindo dados em cache por falha de rede.
* No rodapé, oferecer um botão para entrar e sair da tela cheia mediante interação do usuário, quando suportado pelo navegador.

### 5.2 Seção "Trabalhando Agora"
* Dividir o painel horizontalmente em duas áreas: funcionários ativos à esquerda e avisos à direita.
* Exibir apenas os títulos "Trabalhando agora" e "Avisos", sem subtítulos auxiliares.
* A área esquerda mostra o título "Trabalhando agora" e os cards ou chips dos funcionários ativos no horário atual.
* Cada item deve exibir: **Nome**, **Cargo/Função**, **Turno** e **Horário de início e fim** (`horarioLabel`).
* Caso nenhum funcionário esteja ativo no momento, exibir mensagem clara de fallback (ex.: `Nenhum turno em andamento neste horário`).
* A área direita deve ter o título "Avisos" e listar os avisos do dia corrente (ver 4.4); se não houver nenhum, exibir um estado neutro discreto (`Nenhum aviso no momento`).
* No desktop, compactar as áreas superiores e seus itens para priorizar o espaço das escalas e exibir pelo menos quatro itens simultaneamente, com rolagem automática interna apenas quando houver mais de quatro. Exibir os avisos um por linha e preservar o layout móvel.

### 5.3 Grade Semanal — Duas Visões Empilhadas
Organizar a área principal em duas seções verticais:
* Não exibir subtítulos auxiliares nem números antes dos títulos das semanas.
* Em ambas as grades, exibir as datas em ordem cronológica de **Domingo** a **Sábado**, de acordo com os limites das semanas e as datas consultadas.
* No desktop (largura a partir de 901px), ajustar o painel completo à altura visível do navegador, inclusive quando houver barras do navegador, sem rolagem da página. Preservar a rolagem automática nas colunas com excesso de cards e permitir rolagem interna em "Trabalhando agora" e "Avisos" quando necessário.
* Com altura visível de até 650px no desktop, compactar os cards semanais, mantendo nome, horário ou ausência legíveis; cargo continua disponível quando informado.
* Em colunas estreitas, permitir que nome e identificação de temporário ocupem linhas separadas, evitando que o nome desapareça, e manter espaçamento entre cards.
* Manter espaçamento entre as seções do painel, entre as duas semanas e entre os grupos de cards de cada dia no desktop, inclusive no Chrome 75.

1. **Semana Atual (Superior):**
   * Maior destaque visual (borda/cabeçalho realçado, maior densidade de contraste).
   * 7 colunas: **Domingo**, **Segunda**, **Terça**, **Quarta**, **Quinta**, **Sexta**, **Sábado** (com a data `DD/MM`).
   * **Destaque do dia de hoje:** a coluna de hoje deve ser inconfundível à distância: cabeçalho com fundo sólido na cor de destaque (texto escuro) acompanhado do rótulo `· HOJE` após o nome do dia, borda de 3px na cor de destaque, brilho externo e fundo com tom mais forte.

2. **Próxima Semana (Visão Secundária — Inferior):**
   * Visual mais contido e compacto para não competir com a semana atual, mantendo legibilidade.
   * 7 colunas: **Domingo** a **Sábado** com respectivas datas `DD/MM`.

### 5.4 Card de Evento Dentro de Cada Coluna do Dia
Usar um layout compacto que exiba pelo menos **4 eventos completos por coluna sem rolagem** também em telas desktop de baixa resolução. Ajustar os cards ao espaço disponível e permitir rolagem automática somente nas colunas com mais de quatro eventos. Os cards mantêm os dados abaixo:
* **Nome do funcionário** (destaque principal do card)
* **Cargo/Função**
* **Horário de início e fim** (ex.: `08:00 – 14:00`)
* Não exibir o subtítulo de turno nos cards de trabalho; manter a cor de identificação por turno e os rótulos de outras ausências, como férias e atestado.
* Destacar os cards de folga com fundo de cor diferente; exibir `Folga` no lugar do horário, com a tipografia anteriormente usada para o turno.

---

## 6. Scroll Automático, Polling e Resiliência

### 6.1 Scroll Automático em Containers
* Implementar um controlador de auto-scroll reutilizável aplicado aos containers com overflow vertical (ex.: colunas dos dias e/ou seções da grade).
* Só rolar se `element.scrollHeight > element.clientHeight + 2`.
* Ao chegar ao final (`scrollTop + clientHeight >= scrollHeight - 1`): pausar por `CONFIG.SCROLL_PAUSE_END_MS`, resetar suavemente ou para `scrollTop = 0`, pausar por `CONFIG.SCROLL_PAUSE_START_MS` e repetir.
* Usar `requestAnimationFrame` calculando delta de tempo (`dt`) para velocidade constante independentemente da taxa de atualização do monitor.

### 6.2 Polling e Prevenção de Flicker
* Executar busca inicial imediata no `DOMContentLoaded` e repetir a cada `CONFIG.POLL_INTERVAL_MS`.
* Reutilizar formatadores de data e evitar cálculos de dia para turnos que não estejam em andamento, reduzindo o processamento periódico em dispositivos limitados.
* Comparar assinatura dos dados recebidos (ex.: hash/JSON normalizado dos eventos) com os dados atualmente renderizados; só atualizar o DOM quando houver mudança real ou mudança de dia/hora relevante para "Trabalhando agora".

### 6.3 Cache em `localStorage` e Tolerância a Falhas
* Após uma consulta completa e válida à Google Calendar API, salvar `{ timestamp: Date.now(), events: normalizedEvents, rangeStart, rangeEndExclusive }` em `CONFIG.STORAGE_KEY_CACHE`, registrando o período coberto.
* Se o `fetch` falhar (sem internet, timeout, erro HTTP):
  1. Tentar ler dados salvos no `localStorage`.
  2. Se existirem, renderizá-los normalmente e sinalizar modo offline/cache com a data/hora da última sincronização.
  3. Nunca limpar a tela ou exibir tela branca/erro fatal se houver dados anteriores disponíveis.

---

## 7. Critérios de Qualidade do Código Gerado
* Zero dependências externas obrigatórias (sem frameworks pesados ou CDNs de UI).
* Manter compatibilidade com Chrome 75 no Android, inclusive na inicialização, renderização, espaçamento e navegação móvel, com alternativas para recursos CSS indisponíveis nessa versão.
* Código modular em JavaScript bem estruturado (funções puras para datas, parsing de eventos e filtro de ativos; funções dedicadas de renderização e auto-scroll).
* CSS responsivo para Full HD (`1920x1080`) e resoluções próximas, com variáveis CSS (`:root`) para cores, fontes, espaçamentos e cores por turno.
* **Layout mobile (largura até 700px):** mostrar "Trabalhando agora" e "Avisos" antes da escala do dia. Exibir um dia por vez, com seletor de data e botões anterior/próximo para navegar pelos 14 dias da semana atual e da próxima; disponibilizar um botão para voltar a hoje. Não avançar automaticamente. Preservar a data escolhida durante as atualizações; na virada do dia, acompanhar hoje se ele estava selecionado e, caso a data escolhida saia do período, voltar a hoje. Ocultar as grades semanais apenas no mobile. Exibir cards legíveis sem rolagem horizontal ou interna; usar a rolagem normal da página.
* Tratamento seguro de strings ao inserir no DOM (`textContent` por padrão; escapar HTML se usar template strings).