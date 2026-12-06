# Oferta do Bairro — API

Backend de busca e filtros para o front [`oferta-do-bairro`](https://github.com/hrocha85/oferta-do-bairro).
Node 22 + TypeScript + Fastify + Zod. Os dados vêm do **Postgres** (com `DATABASE_URL`) ou, sem ele, do seed em
memória (copiado do mock do front; escritas não persistem).

```bash
npm install
npm run dev      # http://localhost:3333 (seed em memória)
npm test         # inclui testes contra um Postgres real (PGlite), sem instalar nada
npm run build && npm start
```

### Banco de dados (Postgres)

```bash
docker compose up -d db                    # Postgres 16 local (docker-compose.yml)
export DATABASE_URL=postgres://oferta:oferta@localhost:5432/oferta   # PowerShell: $env:DATABASE_URL='...'
npm run db:semear                          # migrations + mercados/ofertas do seed (idempotente)
npm run importar:osm -- --db               # (opcional) atualiza os mercados do OSM direto no banco
npm run dev
```

O servidor aplica as migrations pendentes ao iniciar. Só SQL padrão (sem PostGIS): a busca por proximidade usa uma caixa
`lat/lng` indexada e o corte exato por distância é calculado em seguida. Reimportar o OSM **nunca sobrescreve** mercados
já verificados ou cadastrados à mão.

## Endpoints

| Rota | Descrição |
|---|---|
| `GET /health` | healthcheck: com MySQL roda `SELECT 1` e devolve `{ status, banco, bancoOk, bancoMs }` (503 `status: "erro"` se o banco não responde em 3 s) |
| `GET /api/catalogo` | mesmo formato do `Catalogo` do front (troca direta do mock) |
| `GET /api/ofertas` | busca + filtros + ordenação + paginação |
| `GET /api/ofertas/:id` | detalhe da oferta (com mercado e economia) |
| `GET /api/mercados` | mercados filtrados (mapa), com `totalOfertas` |
| `GET /api/mercados/:id` | mercado + suas ofertas |
| `GET /api/mercados/proximos?cep=` | **mercados de Santos perto de um CEP**, com cadastro e ofertas (veja abaixo) |
| `GET /api/cep/:cep` | CEP de Santos → endereço + coordenada + precisão |
| `GET /api/busca?q=` | busca unificada (ofertas + mercados) |
| `POST /api/lista/melhores-ofertas` | `{ itens: ["arroz", "café"] }` → menor preço por item |
| `POST /api/mercados` · `PATCH /api/mercados/:id` | **cadastro** de mercados (exige `x-api-key`) |
| `POST /api/ofertas` · `PATCH`/`DELETE /api/ofertas/:id` · `POST /api/ofertas/:id/confirmar` | **cadastro** de ofertas (exige `x-api-key`) |

### Joinhas ("Valeu!") contados entre todos
Anônimo: o app manda um `deviceId` (uuid guardado no aparelho). 1 joinha por oferta e dispositivo; repetir não soma.
O `ofertaId` é texto livre (`[A-Za-z0-9._:~-]`, até 120), pois as ofertas do app vêm de JSON estático. Tabela `joinhas` (migration `002_joinhas`, só com `DATABASE_URL`; sem ele, memória).

| Rota | Descrição |
|---|---|
| `POST /api/ofertas/:id/joinha` | corpo `{ deviceId, lat?, lng?, distanciaM?, perto? }` → `{ ofertaId, total, perto, votou: true }` |
| `DELETE /api/ofertas/:id/joinha` | `deviceId` no corpo ou em `?deviceId=` → `{ total, perto, votou: false }` |
| `GET /api/ofertas/:id/joinha?deviceId=` | contagem de uma oferta e se este dispositivo já votou |
| `GET /api/joinhas?ids=a,b,c&deviceId=` | em lote (até 200): `{ itens: {id: total}, perto: {id: n}, meus: [ids] }` |

Limite de escritas: 120/min por IP e 30/min por dispositivo (`429 MUITAS_REQUISICOES`). Atrás de proxy, use `TRUST_PROXY=1` para o IP real.
`lat/lng/distanciaM/perto` são opcionais e servem à futura confirmação "perto da loja"; `perto` conta à parte.

`GET /api/mercados/:id` também aceita mercados reais (OSM/cadastro): devolve o cadastro e as ofertas com `economia`.

### Filtros de `/api/ofertas`
`q`, `categoria` (hortifruti\|acougue\|limpeza\|mercearia), `mercadoId`, `ateM`, `abertoAgora`,
`precoMin`, `precoMax`, `abaixoDaMedia`, `destaque`,
`ordenar` (relevancia\|distancia\|preco\|confirmacoes\|economia), `limit` (≤100), `offset`.

### Busca por CEP (Santos/SP)

`GET /api/mercados/proximos?cep=11060-470&raioM=2000`

Fluxo: valida o CEP e a faixa de Santos (11000-000 a 11099-999) → ViaCEP (endereço; BrasilAPI de reserva) →
coordenada (Nominatim por CEP → AwesomeAPI → centro do bairro) → calcula a distância até cada mercado.
CEPs não mudam, então cada resultado fica em cache (memória + `.cache/cep.json`).

Parâmetros: `cep` (obrigatório), `raioM` (100–10000, padrão 2000), `comOfertas`, `categoria`, `q`, `abertoAgora`,
`apenasVigentes`, `incluirFicticios`, `limit` (≤50, padrão 20). `total` é quantos mercados casam; `itens` respeita o `limit`.

```jsonc
{
  "origem": { "cep": "11060-470", "bairro": "Gonzaga", "cidade": "Santos", "lat": -23.9647, "lng": -46.3302,
              "precisao": "cep",            // "cep" ou "bairro" (centro do bairro: menos preciso)
              "fonte": "nominatim-cep" },
  "raioM": 2000, "total": 11,
  "itens": [{
    "mercado": { "id": "osm-n123", "nome": "Carrefour", "endereco": "...", "lat": -23.97, "lng": -46.31,
                 "abertoAgora": true,       // null = horário desconhecido
                 "origem": "osm", "verificado": false, "ficticio": false, "contato": {} },
    "distanciaM": 777, "totalOfertas": 0, "ofertas": []
  }],
  "atribuicoes": ["Dados de mercados © OpenStreetMap contributors (ODbL), ..."]
}
```

Erros: `400 CEP_INVALIDO`, `404 CEP_NAO_ENCONTRADO`, `422 FORA_DA_REGIAO`, `503 PROVEDOR_INDISPONIVEL`.

**Dados de mercados.** `src/data/seed/mercados-osm-santos.json` vem do OpenStreetMap (`npm run importar:osm`; rode de vez em
quando, nunca no caminho de uma requisição). São dados **não verificados** (poucos têm horário/telefone) e **sem ofertas** —
as ofertas reais ainda dependem de cadastro pelos mercados ou contribuição da comunidade. Os 4 mercados de demonstração
(`ficticio: true`) ficam escondidos, a menos que `incluirFicticios=true`.

**Limites conhecidos.** A coordenada de um CEP tem precisão de rua, e pode errar algumas centenas de metros; em Santos isso
pesa. O Nominatim público limita a 1 requisição/s (o código respeita) e exige `GEOCODER_USER_AGENT` com contato real.
"Aberto agora" só é calculado quando o horário do OSM é simples (feriados não são considerados).

### Filtros de `/api/mercados`
`q`, `categoria`, `ateM`, `abertoAgora`, `comOfertas` (padrão `true`).

## Cadastro de mercados e ofertas (escrita)

Defina `API_KEY` no servidor (gere uma longa: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
e envie no header `x-api-key`. Sem `API_KEY` a escrita responde `503 ESCRITA_DESABILITADA`; chave errada, `401 NAO_AUTORIZADO`.
As consultas (`GET`) continuam públicas.

```bash
curl -X POST http://localhost:3333/api/mercados -H "x-api-key: $API_KEY" -H "content-type: application/json" \
  -d '{"nome":"Mercado Boa Praça","endereco":"Rua X, 10 - Gonzaga - Santos - SP","lat":-23.965,"lng":-46.33,"horario":"08:00-20:00"}'

curl -X POST http://localhost:3333/api/ofertas -H "x-api-key: $API_KEY" -H "content-type: application/json" \
  -d '{"mercadoId":"mercado-boa-praca-a1b2c3","nome":"Leite integral 1 L","preco":4.99,"mediaBairro":5.8,"categoria":"mercearia","validade":"2026-12-20"}'
```

| Operação | Regras |
|---|---|
| `POST /api/mercados` → 201 | `nome`, `endereco`, `lat`, `lng` obrigatórios; coordenadas precisam estar em Santos (senão 400). Nasce com `origem: "cadastro"` e `verificado: true`. |
| `PATCH /api/mercados/:id` | só os campos enviados mudam; `lat` e `lng` vêm juntos. Serve também para marcar um mercado do OSM como `verificado`. Mercados de demonstração: `409`. |
| `POST /api/ofertas` → 201 | `mercadoId` (404 se não existe), `nome`, `preco` (até 2 casas), `categoria`; opcionais `mediaBairro`, `fonte`, `foto`, `fotoUrl` (só URL http/https), `validade`, `destaque`. |
| `PATCH /api/ofertas/:id` | `null` apaga `validade` e `fotoUrl`. Mudar o `preco` registra um novo ponto no histórico e recalcula a média. |
| `DELETE /api/ofertas/:id` → 204 | 404 se já foi removida. |
| `POST /api/ofertas/:id/confirmar` | soma 1 em `confirmacoes`. |

**Validade.** Aceita `AAAA-MM-DD` ou `dd/mm`. Com o ano completo, a oferta **some de todas as buscas** depois do último dia
de validade (fuso de Santos). Datas passadas ou inexistentes (31/02) são rejeitadas. As ofertas antigas, só com `dd/mm`, seguem
como antes (`apenasVigentes` em `/api/mercados/proximos`).

**Média do bairro.** Cada preço informado entra no histórico (`precos_historico`). Com 3 ou mais preços do mesmo produto nos
últimos 30 dias (nome comparado sem acento/caixa, em qualquer mercado), `mediaBairro` é a média deles; com menos, vale o
`mediaBairro` enviado; sem nenhum dos dois, o próprio preço (economia zero). A resposta traz `mediaBairroOrigem`
(`historico`, `informada` ou `preco`).

**Compatibilidade com o front.** `/api/catalogo`, `/api/ofertas`, `/api/mercados` e a lista de compras continuam no contrato
antigo e só enxergam os mercados de demonstração. Mercados e ofertas cadastrados aparecem em `/api/mercados/proximos` e em
`/api/mercados/:id`.

## Testar os endpoints (collection)

`collections/oferta-do-bairro-api.postman_collection.json` tem 51 requisições com asserções (Postman v2.1). A pasta "Busca por CEP (Santos)" (12 requisições, variável `cepSantos`) consulta ViaCEP e Nominatim de verdade, então precisa de internet e a primeira chamada de cada CEP é mais lenta. A pasta "Cadastro (escrita)" (13 requisições) exige a variável `apiKey` (a mesma `API_KEY` do servidor) e grava dados: rode-a em ordem, de preferência contra um banco de desenvolvimento.

- **Postman / Insomnia:** importe o arquivo. A variável `baseUrl` aponta para `http://localhost:3333`; preencha `apiKey` para a pasta de cadastro.
- **Linha de comando (Newman):** com a API rodando (`API_KEY=minha-chave npm run dev`), execute:

```bash
npx newman run collections/oferta-do-bairro-api.postman_collection.json --env-var apiKey=minha-chave
```

## Ligar o front
Em `oferta-do-bairro/src/data/repository.ts`, crie um `CatalogoApi` com `fetch('<API>/api/catalogo')`.
Depois mova os filtros de `Home.tsx`/`Mapa.tsx` para `/api/ofertas` e `/api/mercados`.

## Próximos passos
- Busca tolerante a erro de digitação (`pg_trgm`) e, se a escala pedir, PostGIS no lugar da caixa `lat/lng`.
- Contribuições da comunidade (hoje a escrita é só por chave de administrador): login, moderação, joinhas, reportes, comentários.
- Upload de fotos de ofertas (hoje só `fotoUrl`).
- Fazer `/api/ofertas` e a lista de compras enxergarem também os mercados reais (hoje só os de demonstração).

## Deploy (produção)
Push na `main` → GitHub Actions (`deploy.yml`): testa, compila e envia por SSH para o mesmo servidor do WWork
(DirectAdmin + CloudLinux). A API roda no Passenger ("Setup Node.js App", Node 22) com app root em
`~/apps/oferta-do-bairro-api` (fora do `public_html`), entrada `start.cjs` (carrega o `.env` e importa `release/dist/server.js`).
O `.env` fica só no servidor (`~/apps/oferta-do-bairro-api/.env`, chmod 600) e é criado no primeiro deploy com uma `API_KEY` gerada lá.
URL: https://api.ofertadobairro.upbase.com.br

## Banco: MySQL/MariaDB (produção), Postgres ou memória
`DATABASE_URL` escolhe o armazenamento: `mysql://usuario:senha@localhost:3306/banco` (senha com `encodeURIComponent`),
`postgres://...` ou vazio (memória, não persiste). `/health` mostra `"banco": "mysql" | "postgres" | "memoria"`.
Com MySQL o servidor aplica as migrations ao iniciar (com `GET_LOCK`, seguro com vários processos) e, na primeira vez, carrega o seed.
`npm run db:migrar` / `npm run db:semear` funcionam com as duas URLs. Os testes de MySQL rodam com `MYSQL_TEST_URL`
(usuário com `CREATE DATABASE`, ex. `mysql://root:senha@127.0.0.1:3306`); sem ela são pulados. O CI roda a suíte contra MySQL 8 e MariaDB 10.11.

### Fonte da verdade das ofertas (só MySQL) — migration `003_fonte_da_verdade`
| Tabela | Papel |
|---|---|
| `mercados` | lojas (cadastro real = `origem='cadastro'`; + `rede`, `cidade_ibge`, `precisao_coordenada`, `fonte_endereco`, `observacao`, `logo_url`, `ativo`; `lat/lng` podem ser nulos) |
| `produtos` | catálogo que acumula: `chave` = marca+nome normalizados, ligada a todas as ofertas do mesmo produto |
| `ofertas_catalogo` | a oferta como em `public/dados/ofertas.json` (`preco`, `preco_de`, `media_bairro`, `preco_app`, `fonte`, `fonte_url`, `origem`, `validade_inicio/fim`, `unidade`, `marca`, `confianca`, `observacao`, `foto*`) + moderação (`status` pendente/aprovada/rejeitada, `motivo_rejeicao`, `revisado_por/em`) + `primeira_vez_em`, `coletado_em`, `coleta_id` |
| `ofertas_catalogo_lojas` | em quais lojas a oferta vale (`mercadoIds`) |
| `ofertas_catalogo_precos` | histórico de preço (um ponto quando aparece e a cada mudança) |
| `coletas` | log de cada pacote recebido (novas/atualizadas/sem mudança/ignoradas) |
| `usuarios` | contas do app (Google): `email`, `google_sub`, `nivel` usuario/lojista/admin, `pontos` |
| `joinhas` | 1 por (oferta, aparelho); `usuario_id` quando houver login |

Endpoints (com `x-api-key` = `API_KEY`):
- `POST /api/admin/importar` — pacote da coleta: `{ referencia, origem?, descricao?, coletadoEm?, autoAprovar?, lojas?: [lojas.json], ofertas: [ofertas.json] }`.
  Idempotente (reenviar não duplica). Ofertas novas entram `pendente` (ou `aprovada` com `autoAprovar`); as existentes têm preço/validade atualizados e
  **mantêm o status**. Ofertas sem nenhuma loja conhecida vêm em `ignoradas`. Tudo numa transação.
  **Uma importação por vez** (fila no processo + `GET_LOCK('odb_importar')`): quem não consegue a vez em alguns segundos recebe `423 IMPORTACAO_EM_ANDAMENTO`
  e pode tentar de novo (nada foi gravado). Com `completo: true` o pacote é a foto completa das lojas que ele traz: ofertas **vigentes** dessas lojas que
  não vieram saem da leitura pública (`removida_em`, migration 009; a linha e o histórico de preço ficam) e voltam sozinhas se reaparecerem. Lojas sem nenhuma
  oferta no pacote e ofertas vencidas não são tocadas. A resposta traz `removidas`.
- `GET /api/admin/ofertas?status=&q=&lojaId=&removida=sim|nao&limit=&offset=` — fila de aprovação, com contagem por status.
- `POST /api/admin/ofertas/status` — `{ ids: [...], status: aprovada|rejeitada|pendente, motivo?, por? }`.
- `GET /api/admin/coletas` — log dos últimos pacotes.
Públicos (só ofertas **aprovadas e vigentes**, mesmo formato de `public/dados`): `GET /api/v2/ofertas`, `/api/v2/lojas`, `/api/v2/meta`.
Sem MySQL essas rotas respondem `503 SEM_BANCO`.

**Erros 500** vão para `tmp/api-error.log` (pasta do app; `ERROR_LOG_FILE` troca o caminho): uma linha JSON por erro com data (UTC), método, rota (sem query string),
mensagem e stack, sem senhas/chaves; passa de 1 MB e vira `api-error.log.1`.

### Login, dados do usuário e comunidade (só MySQL) — migration `004_usuarios_dados`

**Login com Google.** O app manda o `credential` do botão do Google (ID token) para `POST /api/auth/google`.
O servidor valida a assinatura com as chaves públicas do Google (JWKS), o emissor, a audiência
(`GOOGLE_CLIENT_IDS`, padrão = client id do site), a validade e o e-mail verificado; cria/atualiza o usuário
(`usuarios`, por `google_sub`/e-mail) e devolve `{ token, expiraEm, usuario }`. O `token` é um JWT HS256 de 30 dias
assinado com `JWT_SECRET` (secret `JWT_SECRET_ODB`, gravado no `.env` pelo deploy). Envie `Authorization: Bearer <token>`.
E-mails em `ADMIN_EMAILS` (padrão `hrocha85@gmail.com`) entram como `admin`. Sem `JWT_SECRET` o login responde 503.
Token inválido/expirado => **401**. `POST /api/auth/sair-de-todos` invalida todos os tokens do usuário.

**Login com e-mail e senha** (migration `006_login_email_senha`; mesma sessão/JWT do Google).

| Rota | O que faz |
|---|---|
| `POST /api/auth/cadastro` `{nome, email, senha}` | cria a conta (senha ≥ 8, scrypt), manda e-mail de confirmação e devolve a sessão (`emailVerificado: false`). E-mail que já existe (inclusive do Google) => 409: nunca assume conta alheia |
| `POST /api/auth/entrar` `{email, senha}` | sessão; erro genérico `401` (senha errada, e-mail inexistente ou conta só Google); limite por IP+e-mail (429) |
| `GET/POST /api/auth/confirmar-email` `token` | confirma o e-mail (link vale 48 h, uso único; clique repetido não quebra) |
| `POST /api/auth/reenviar-confirmacao` | (logado) novo e-mail de confirmação |
| `POST /api/auth/esqueci-senha` `{email}` | sempre 200; manda link (1 h, uso único) se a conta existir. É também o jeito de quem só entrou pelo Google criar uma senha |
| `POST /api/auth/redefinir-senha` `{token, senha}` | define a senha, confirma o e-mail e derruba as sessões antigas; devolve a sessão nova |
| `POST /api/auth/trocar-senha` `{senhaAtual, senhaNova}` | (logado) troca a senha; outras sessões caem, a atual recebe token novo |

`usuario` ganhou `emailVerificado` e `temSenha`. Só o hash SHA-256 dos tokens fica no banco (`usuario_tokens`). Admin: o e-mail de
`ADMIN_EMAILS` só vira admin com e-mail comprovado (Google ou link). Se o dono entra pelo Google numa conta criada com senha e nunca
confirmada, a senha é apagada e as sessões caem (evita pré-sequestro).
**E-mail de saída:** `SMTP_URL` (ex. `smtps://usuario:senha@servidor:465`) se definida; senão o `sendmail` da hospedagem (`/usr/sbin/sendmail`,
ou `SENDMAIL_PATH`). `EMAIL_REMETENTE` (padrão `Ofertas do Bairro <ofertadobairro@upbase.com.br>`), `APP_URL` (padrão `https://ofertadobairro.upbase.com.br`, base dos links).

| Tabela | O que guarda |
|---|---|
| `usuarios` | conta (Google), nível (`cadastrado`/`colaborador`/`moderador`/`lojista`/`admin`), pontos, preferências (`dados` JSON: bairro, onboarding, visão da lista, perfil...) |
| `usuario_lista` | lista de compras: `id` do app, texto, feito, quantidade, ordem |
| `usuario_marcacoes` | salvos (`favorito`), `oferta_seguida`, `oferta_oculta`, `mercado_seguido`, `colaborador_seguido` |
| `usuario_atividades` | histórico de pontos (id do app; pontos = soma) |
| `reportes_oferta` | avisos "acabou / preço diferente" por usuário e oferta, com lat/lng/precisão |
| `comentarios` | comentários em ofertas (pendentes) |
| `postagens` | ofertas compartilhadas por usuários: produto, preço, loja, foto, lat/lng/precisão, distância calculada — `pendente` até aprovação |
| `fotos` | fotos enviadas (produto, fachada, logo, perfil): arquivo em `UPLOADS_DIR`, mime, bytes, sha256, quem enviou, lat/lng — `pendente` até aprovação |
| `solicitacoes` | sou lojista, contato, verificação de loja (logo), local de loja (nova/correção, com lat/lng) |
| `joinhas` | + `usuario_id` (quando logado), `precisao_m`, `mercado_id` |

**Endpoints do usuário** (Bearer obrigatório):
`GET /api/me` (tudo: usuário, lista, salvos, ocultas, seguidos, preferências, atividades, reportes, comentários, postagens) ·
`PATCH /api/me` `{nome?, preferencias?}` · `PUT /api/me/lista` `{itens}` (substitui) ·
`PUT /api/me/marcacoes/:tipo` `{ids}` / `POST|DELETE /api/me/marcacoes/:tipo/:id` — tipos `favoritos`, `ocultas`,
`ofertas-seguidas`, `mercados-seguidos`, `colaboradores-seguidos` · `POST /api/me/atividades` · `PUT|DELETE /api/me/reportes/:ofertaId` ·
`POST /api/me/comentarios` · `GET /api/me/postagens` ·
`POST /api/me/sincronizar` — junta os dados do aparelho no primeiro login; **idempotente** (união por id; em conflito o servidor ganha).

**Comunidade:** `POST /api/postagens` (Bearer; aceita `fotoUrl` data URL) · `POST /api/fotos` (Bearer; `{dataUrl, tipo, alvoTipo?, alvoId?, lat?, lng?, precisaoM?}`;
JPEG/PNG/WebP conferidos pelos bytes, até `FOTO_MAX_BYTES` = 5 MB, 30/h por usuário) · `GET /api/fotos/:id` (só aprovadas) ·
`GET /api/v2/postagens` (aprovadas, sem coordenadas, anônimas sem autor) · `POST /api/locais` (Bearer; loja nova ou correção, lat/lng obrigatórios, fachada opcional) ·
`POST /api/mercados/:id/verificacao` (Bearer; logo) · `POST /api/sou-lojista` e `POST /api/contato` (login opcional; 10/h por IP).

**Joinha perto da loja (LP-41):** mande `mercadoId`, `lat`, `lng`, `precisaoM` no joinha; com a loja conhecida o servidor
recalcula distância e `perto` (raio `PERTO_RAIO_M` = 300 m, descontando até 100 m de imprecisão; GPS pior que 500 m nunca conta).

**Moderação** (x-api-key ou Bearer de admin): `GET /api/admin/postagens|fotos|solicitacoes?status=pendente`,
`POST /api/admin/{postagens|fotos|solicitacoes}/status` `{ids, status, motivo?}`, `GET /api/admin/fotos/:id/arquivo`.
Aprovar uma postagem aprova a foto dela. As rotas `/api/admin/*` do catálogo também aceitam Bearer de admin.

### Painel de administração (só MySQL) — migration `005_painel_admin`

Sem senha: **admin = login com Google** de um e-mail em `ADMIN_EMAILS` (padrão `hrocha85@gmail.com`, `nivel = admin` em `usuarios`).
Todas as rotas abaixo aceitam `Authorization: Bearer <sessão de admin>` ou `x-api-key`. Usuário comum recebe 403; sem credencial, 401.
`GET /` redireciona (302) para o painel (`PAINEL_URL`, padrão `https://ofertadobairro.upbase.com.br/admin`).

| Rota | O que faz |
|---|---|
| `GET /api/admin/resumo` | contagens: usuários (por nível), ofertas (vigentes/pendentes), lojas (sem horário/coordenada), pendências (postagens, fotos, solicitações, avisos, comentários), joinhas, últimas importações |
| `GET /api/admin/usuarios?q=&nivel=&bloqueado=` · `PATCH /api/admin/usuarios/:id` `{nivel?, bloqueado?, motivo?}` | lista/busca; muda nível; bloqueia (encerra as sessões; o login volta 403). Não deixa rebaixar/bloquear a própria conta |
| `GET /api/admin/ofertas?status=&vigencia=vigentes\|vencidas&q=` · `PATCH /api/admin/ofertas/:id` `{preco?, precoDe?, validadeFim?, nome?, unidade?, status?, motivo?}` · `POST /api/admin/ofertas/status` | lista/busca; edita preço/validade; aprova/esconde (rejeitada) |
| `GET /api/admin/mercados?q=&estado=ativas\|ocultas\|sem-horario\|sem-coordenada\|ficticias` · `PATCH /api/admin/mercados/:id` `{ativo?, horario?, endereco?, nome?, lat?, lng?, contato?, observacao?}` | lojas do cadastro; as de demonstração ficam sempre ocultas (409 ao ativar) |
| `GET /api/admin/reportes` · `POST /api/admin/reportes/status` · `GET /api/admin/comentarios` · `POST /api/admin/comentarios/status` | denúncias ("acabou"/"preço diferente") e comentários dos usuários |
| `GET /api/admin/importacoes` | histórico das coletas com totais e datas (`/api/admin/coletas` segue igual) |
| `GET /api/admin/auditoria` | quem mudou o quê no painel (`admin_log`) |
| `/api/admin/postagens\|fotos\|solicitacoes` | aprovações (já existiam) |

`/api/catalogo` não devolve mais as lojas fictícias (nem as ofertas delas). Edições de preço/horário no painel valem até uma nova coleta trazer outro valor.
