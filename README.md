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
| `GET /api/mercados/proximos?cep=` | **mercados de Santos perto de um CEP**, com cadastro e ofertas (veja abaixo) |
| `GET /api/cep/:cep` | CEP de Santos → endereço + coordenada + precisão |
| `GET /api/busca?q=` | busca unificada (ofertas + mercados) |
| `POST /api/lista/melhores-ofertas` | `{ itens: ["arroz", "café"] }` → menor preço por item |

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

## Testar os endpoints (collection)

`collections/oferta-do-bairro-api.postman_collection.json` tem 38 requisições com asserções (Postman v2.1). A pasta "Busca por CEP (Santos)" (12 requisições, variável `cepSantos`) consulta ViaCEP e Nominatim de verdade, então precisa de internet e a primeira chamada de cada CEP é mais lenta.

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
