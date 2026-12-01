# Oferta do Bairro — API

Backend de busca e filtros para o front [`oferta-do-bairro`](https://github.com/hrocha85/oferta-do-bairro).
Node 22 + TypeScript + Fastify + Zod. Dados atuais: seed JSON em memória (copiado do mock do front).

```bash
npm install
npm run dev      # http://localhost:3333
npm test
npm run build && npm start
```

## Endpoints

| Rota | Descrição |
|---|---|
| `GET /health` | healthcheck |
| `GET /api/catalogo` | mesmo formato do `Catalogo` do front (troca direta do mock) |
| `GET /api/ofertas` | busca + filtros + ordenação + paginação |
| `GET /api/ofertas/:id` | detalhe da oferta (com mercado e economia) |
| `GET /api/mercados` | mercados filtrados (mapa), com `totalOfertas` |
| `GET /api/mercados/:id` | mercado + suas ofertas |
| `GET /api/busca?q=` | busca unificada (ofertas + mercados) |
| `POST /api/lista/melhores-ofertas` | `{ itens: ["arroz", "café"] }` → menor preço por item |

### Filtros de `/api/ofertas`
`q`, `categoria` (hortifruti\|acougue\|limpeza\|mercearia), `mercadoId`, `ateM`, `abertoAgora`,
`precoMin`, `precoMax`, `abaixoDaMedia`, `destaque`,
`ordenar` (relevancia\|distancia\|preco\|confirmacoes\|economia), `limit` (≤100), `offset`.

### Filtros de `/api/mercados`
`q`, `categoria`, `ateM`, `abertoAgora`, `comOfertas` (padrão `true`).

## Testar os endpoints (collection)

`collections/oferta-do-bairro-api.postman_collection.json` tem 26 requisições com asserções (Postman v2.1).

- **Postman / Insomnia:** importe o arquivo. A variável `baseUrl` aponta para `http://localhost:3333`.
- **Linha de comando (Newman):** com a API rodando, execute:

```bash
npx newman run collections/oferta-do-bairro-api.postman_collection.json
```

## Ligar o front
Em `oferta-do-bairro/src/data/repository.ts`, crie um `CatalogoApi` com `fetch('<API>/api/catalogo')`.
Depois mova os filtros de `Home.tsx`/`Mapa.tsx` para `/api/ofertas` e `/api/mercados`.

## Próximos passos
- Trocar `CatalogoEmMemoria` por Postgres (`pg_trgm` para busca tolerante a erro de digitação, PostGIS para distância real por lat/lng).
- Escrita: contribuições, joinhas, reportes, comentários (hoje ficam no localStorage do front).
- Autenticação e moderação de ofertas enviadas pela comunidade.
